import { Injectable, Logger, Optional } from '@nestjs/common';
import * as fs from 'fs';
import * as path from 'path';
import sharp from 'sharp';
import { pLimit } from '../common/concurrency.util';
import { ImageWorkerPoolService } from '../workers/image-worker-pool.service';
import {
  BeddingAuditStatus,
  BeddingDefectZone,
} from './bedding-auditor.types';
import { severityForStatus } from './bedding-auditor.utils';

const dynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<any>;

export interface OfflineBeddingVerdict {
  hasBed: boolean;
  status: BeddingAuditStatus;
  severityLevel: -1 | 0 | 1 | 2;
  flatnessScore: number;
  zones: BeddingDefectZone[];
  issueVi: string;
  dogWrinkleEnergy: number;
  siglipFlatProb?: number;
  engine: 'offline_siglip_dog' | 'offline_dog_only';
}

const BEDROOM_ANCHOR =
  'a hotel bedroom with a clearly visible bed, mattress, bedsheets, duvet, and sleeping pillows';
const NON_BEDROOM_ANCHORS = [
  'a hotel bathroom with shower, toilet, bathtub, or sink',
  'a kitchen counter, stove, refrigerator, or washing machine with no bed',
  'a living room sofa, dining table, or hallway with no bed',
  'an exterior building facade, balcony view, or swimming pool with no bed',
];

const FLAT_ANCHOR =
  'a luxury 5-star hotel bed with perfectly smooth, taut, freshly ironed flat bedsheets and neat pillows';
const WAVY_ANCHOR =
  'a hotel bed with slightly uneven, loose, or wavy undulating duvet surface';
const WRINKLED_ANCHOR =
  'a hotel bed with visibly wrinkled, crumpled, messy, creased bedsheets and unmade bedding';

function resolveLocalModelsCacheDir(): string {
  const candidates = [
    path.resolve(process.cwd(), 'backend', '.models-cache'),
    path.resolve(process.cwd(), '.models-cache'),
    path.resolve(__dirname, '..', '..', '.models-cache'),
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return candidates[1];
}

@Injectable()
export class OfflineBeddingAnalyzer {
  private readonly logger = new Logger(OfflineBeddingAnalyzer.name);
  private readonly siglipInferLimit = pLimit(1);
  private pipePromise: Promise<{ pipe: any; RawImage: any } | null> | null =
    null;
  private cachedPipe: { pipe: any; RawImage: any } | null = null;

  constructor(
    @Optional() private readonly workerPool?: ImageWorkerPoolService,
  ) {}

  /**
   * Computes bandpass Difference-of-Gaussians (DoG) wrinkle energy on the lower-center
   * linen region of the room photo. Smooth lamp illumination gradients vary slowly
   * and cancel out under `blur(1.2) - blur(4.5)`, isolating physical folds/creases.
   */
  async computeDoGWrinkleMetrics(
    jpegBuffer: Buffer,
  ): Promise<{ dogEnergy: number; creaseRatio: number; brightRatio: number }> {
    if (this.workerPool?.isWorkerScriptAvailable()) {
      try {
        return await this.workerPool.computeDogWrinkle(
          { jpegBase64: jpegBuffer.toString('base64') },
          'normal',
        );
      } catch {
        // fallback to inline Sharp computation below
      }
    }
    const baseW = 320;
    const baseRaw = await sharp(jpegBuffer)
      .rotate()
      .resize(baseW, baseW, { fit: 'inside', withoutEnlargement: true })
      .greyscale()
      .raw()
      .toBuffer({ resolveWithObject: true });

    const w = baseRaw.info.width;
    const h = baseRaw.info.height;
    const cropLeft = Math.max(0, Math.floor(w * 0.1));
    const cropTop = Math.max(0, Math.floor(h * 0.34));
    const cropW = Math.max(16, Math.floor(w * 0.8));
    const cropH = Math.max(16, Math.floor(h * 0.6));

    const roiImg = sharp(baseRaw.data, {
      raw: { width: w, height: h, channels: 1 },
    }).extract({
      left: cropLeft,
      top: cropTop,
      width: Math.min(cropW, w - cropLeft),
      height: Math.min(cropH, h - cropTop),
    });

    const roiBuf = await roiImg.clone().raw().toBuffer();
    const [fineBuf, coarseBuf] = await Promise.all([
      sharp(roiBuf, {
        raw: {
          width: Math.min(cropW, w - cropLeft),
          height: Math.min(cropH, h - cropTop),
          channels: 1,
        },
      })
        .blur(1.2)
        .raw()
        .toBuffer(),
      sharp(roiBuf, {
        raw: {
          width: Math.min(cropW, w - cropLeft),
          height: Math.min(cropH, h - cropTop),
          channels: 1,
        },
      })
        .blur(4.5)
        .raw()
        .toBuffer(),
    ]);

    let brightCount = 0;
    let sumAbsDiff = 0;
    let highCreaseCount = 0;
    const len = Math.min(roiBuf.length, fineBuf.length, coarseBuf.length);

    for (let i = 0; i < len; i++) {
      const lum = roiBuf[i];
      if (lum < 95) continue;
      brightCount += 1;
      const diff = Math.abs(fineBuf[i] - coarseBuf[i]);
      sumAbsDiff += diff;
      if (diff >= 10) {
        highCreaseCount += 1;
      }
    }

    const safeBright = Math.max(1, brightCount);
    return {
      dogEnergy: sumAbsDiff / safeBright,
      creaseRatio: highCreaseCount / safeBright,
      brightRatio: len > 0 ? brightCount / len : 0,
    };
  }

  private async ensureSiglipLoaded(): Promise<{
    pipe: any;
    RawImage: any;
  } | null> {
    if (this.cachedPipe) return this.cachedPipe;
    if (this.pipePromise) return this.pipePromise;

    this.pipePromise = (async () => {
      try {
        const cacheDir = resolveLocalModelsCacheDir();
        if (!fs.existsSync(cacheDir)) {
          return null;
        }
        const transformers = await dynamicImport('@huggingface/transformers');
        const { env, pipeline, RawImage } = transformers;
        env.cacheDir = cacheDir;
        env.allowLocalModels = true;
        env.allowRemoteModels = false;

        const pipe = await pipeline(
          'zero-shot-image-classification',
          'Xenova/siglip-base-patch16-224',
          { cache_dir: cacheDir },
        );
        this.cachedPipe = { pipe, RawImage };
        return this.cachedPipe;
      } catch (err) {
        this.logger.warn(
          `Offline SigLIP không nạp được cục bộ, chạy bằng DoG filter thuần túy: ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
        return null;
      } finally {
        this.pipePromise = null;
      }
    })();

    return this.pipePromise;
  }

  /**
   * 100% Offline, 0-Token bedding & non-bedroom analyzer using local SigLIP + Sharp DoG.
   */
  async analyzeBufferOffline(
    jpegBuffer: Buffer,
    opts?: { skipSiglipIfUnavailable?: boolean },
  ): Promise<OfflineBeddingVerdict> {
    const dog = await this.computeDoGWrinkleMetrics(jpegBuffer).catch(() => ({
      dogEnergy: 3.5,
      creaseRatio: 0.03,
      brightRatio: 0.4,
    }));

    const loaded = opts?.skipSiglipIfUnavailable
      ? null
      : await this.ensureSiglipLoaded();

    if (loaded) {
      const siglipResult = await this.siglipInferLimit(async () => {
        try {
          const blob = new Blob([new Uint8Array(jpegBuffer)], {
            type: 'image/jpeg',
          });
          const rawImg = await loaded.RawImage.fromBlob(blob);

          // Step 1: Space detection (Bedroom vs Kitchen / Bathroom / Living / Exterior)
          const spaceLabels = [BEDROOM_ANCHOR, ...NON_BEDROOM_ANCHORS];
          const spaceScores = (await loaded.pipe(rawImg, spaceLabels)) as Array<{
            label: string;
            score: number;
          }>;

          const bedScore =
            spaceScores.find((r) => r.label === BEDROOM_ANCHOR)?.score ?? 0;
          const topOtherScore = Math.max(
            ...spaceScores
              .filter((r) => r.label !== BEDROOM_ANCHOR)
              .map((r) => r.score),
          );

          if (bedScore < 0.25 && topOtherScore > bedScore * 1.15) {
            return {
              hasBed: false,
              status: 'not_bedroom' as const,
              severityLevel: -1 as const,
              flatnessScore: 100,
              zones: [],
              issueVi: 'Không thấy giường ngủ (Lọc Offline SigLIP)',
              dogWrinkleEnergy: Number(dog.dogEnergy.toFixed(2)),
              engine: 'offline_siglip_dog' as const,
            };
          }

          // Step 2: Bedding flatness scoring combining SigLIP + DoG texture
          const flatnessScores = (await loaded.pipe(rawImg, [
            FLAT_ANCHOR,
            WAVY_ANCHOR,
            WRINKLED_ANCHOR,
          ])) as Array<{ label: string; score: number }>;

          const flatP =
            flatnessScores.find((r) => r.label === FLAT_ANCHOR)?.score ?? 0.5;
          const wavyP =
            flatnessScores.find((r) => r.label === WAVY_ANCHOR)?.score ?? 0.25;
          const wrkP =
            flatnessScores.find((r) => r.label === WRINKLED_ANCHOR)?.score ?? 0.2;
          const denom = Math.max(0.01, flatP + wavyP + wrkP);
          const normFlat = flatP / denom;
          const normWrk = wrkP / denom;

          // Weighted fusion: SigLIP semantic smoothness (65%) + Sharp DoG crease smoothness (35%)
          const dogSmooth = Math.max(
            0,
            Math.min(1, 1 - Math.max(0, dog.dogEnergy - 2.6) / 6.5 - dog.creaseRatio * 1.6),
          );
          const rawComposite = Math.round(
            (normFlat * 0.65 + dogSmooth * 0.35 - normWrk * 0.18) * 100,
          );
          const flatnessScore = Math.max(15, Math.min(99, rawComposite));

          let status: BeddingAuditStatus = 'pass_flat';
          let zones: BeddingDefectZone[] = [];
          let issueVi = 'Giường phẳng gọn đạt chuẩn (Offline SigLIP+DoG)';

          if (flatnessScore < 62) {
            status = 'fail_wrinkled';
            zones = ['sheet', 'duvet'];
            issueVi = 'Phát hiện nếp nhăn ga/chăn rõ (Offline)';
          } else if (flatnessScore < 85) {
            status = 'warn_wavy';
            zones = ['duvet'];
            issueVi = 'Bề mặt chăn hơi gợn sóng nhẹ (Offline)';
          }

          return {
            hasBed: true,
            status,
            severityLevel: severityForStatus(status),
            flatnessScore,
            zones,
            issueVi,
            dogWrinkleEnergy: Number(dog.dogEnergy.toFixed(2)),
            siglipFlatProb: Number(normFlat.toFixed(3)),
            engine: 'offline_siglip_dog' as const,
          };
        } catch (err) {
          this.logger.debug(
            `SigLIP inference failed cleanly, falling back to DoG: ${
              err instanceof Error ? err.message : String(err)
            }`,
          );
          return null;
        }
      });
      if (siglipResult) return siglipResult;
    }

    // Pure Sharp DoG fallback (when SigLIP ONNX cache is absent)
    const dogPenalty =
      Math.max(0, dog.dogEnergy - 3.0) * 6.5 + dog.creaseRatio * 120;
    const flatnessScore = Math.max(20, Math.min(96, Math.round(95 - dogPenalty)));
    let status: BeddingAuditStatus = 'pass_flat';
    let zones: BeddingDefectZone[] = [];
    let issueVi = 'Bề mặt sáng phẳng gọn (Offline DoG)';

    if (flatnessScore < 62) {
      status = 'fail_wrinkled';
      zones = ['sheet', 'duvet'];
      issueVi = 'Mật độ nếp gấp ga cao (Offline DoG)';
    } else if (flatnessScore < 85) {
      status = 'warn_wavy';
      zones = ['duvet'];
      issueVi = 'Bề mặt chăn hơi gợn sóng (Offline DoG)';
    }

    return {
      hasBed: true,
      status,
      severityLevel: severityForStatus(status),
      flatnessScore,
      zones,
      issueVi,
      dogWrinkleEnergy: Number(dog.dogEnergy.toFixed(2)),
      engine: 'offline_dog_only',
    };
  }
}
