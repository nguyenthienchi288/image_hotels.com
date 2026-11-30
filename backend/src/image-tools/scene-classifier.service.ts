import {
  BadRequestException,
  Injectable,
  Logger,
  Optional,
} from '@nestjs/common';
import * as fs from 'fs';
import * as path from 'path';
import sharp from 'sharp';
import { ActivityLogService } from '../activity-log/activity-log.service';
import { GeminiClientService } from './gemini-client.service';
import { SceneClassifierGateway } from './scene-classifier.gateway';
import {
  ClassifiedImageItem,
  SCENE_ANCHOR_PROMPTS,
  SCENE_CATEGORIES,
  SCENE_CATEGORY_MAP,
  SceneCategoryKey,
  SceneClassifyApplyRequest,
  SceneClassifyApplyResponse,
  SceneClassifyScanRequest,
  SceneClassifyScanResponse,
} from './scene-classifier.types';

const SUPPORTED_IMAGE_EXTS = new Set(['.jpg', '.jpeg', '.png', '.webp']);
const PRIMARY_MODEL_ID = 'Xenova/siglip-base-patch16-224';
const FALLBACK_MODEL_ID = 'Xenova/clip-vit-base-patch32';

const GENERIC_SOURCE_FOLDERS = new Set([
  'all_photos',
  'all photos',
  'all_images',
  'main_photos',
  'main photos',
  'other',
  'khac',
  'exterior',
  'bedroom',
  'living_room',
  'living room',
  'living_area',
  'living area',
  'bathroom',
  'kitchen',
  'dining_area',
  'dining area',
  'dining_food',
  'dining',
  'recreation',
  'pool',
  'fitness',
  'spa',
  'business',
  'family',
  'public_areas',
  'lobby',
  'lobby_interior',
  'common_areas_facilities',
  'common areas',
  'amenities',
  'surrounding_views',
  'views',
  'view',
  'parking',
  'uncategorized',
]);

// Bắt buộc dùng dynamicImport để NestJS CommonJS nạp thư viện ESM @huggingface/transformers mà không gặp ERR_REQUIRE_ESM
const dynamicImport = new Function(
  'specifier',
  'return import(specifier);',
) as (specifier: string) => Promise<any>;

interface PromptSlot {
  category: SceneCategoryKey;
  text: string;
}

const FLATTENED_PROMPTS: PromptSlot[] = [];
for (const cat of SCENE_CATEGORIES) {
  for (const text of SCENE_ANCHOR_PROMPTS[cat.key]) {
    FLATTENED_PROMPTS.push({ category: cat.key, text });
  }
}

export interface SceneDecisionResult {
  category: SceneCategoryKey;
  confidence: number;
  runnerUpCategory: SceneCategoryKey;
  runnerUpConfidence: number;
  needsReview: boolean;
}

function clamp01(val: number): number {
  if (!Number.isFinite(val)) return 0;
  return Math.max(0, Math.min(1, val));
}

function softmaxScores(
  raw: Record<SceneCategoryKey, number>,
): Record<SceneCategoryKey, number> {
  const keys = SCENE_CATEGORIES.map((c) => c.key);
  let maxVal = -Infinity;
  for (const k of keys) {
    if (raw[k] > maxVal) maxVal = raw[k];
  }
  const exps: Record<SceneCategoryKey, number> = {} as Record<
    SceneCategoryKey,
    number
  >;
  let sumExp = 0;
  for (const k of keys) {
    const e = Math.exp((raw[k] - maxVal) * 8);
    exps[k] = e;
    sumExp += e;
  }
  const out: Record<SceneCategoryKey, number> = {} as Record<
    SceneCategoryKey,
    number
  >;
  for (const k of keys) {
    out[k] = sumExp > 0 ? exps[k] / sumExp : 0;
  }
  return out;
}

export function detectContextBonusCategory(
  sourceFolder: string,
): SceneCategoryKey | null {
  const lower = (sourceFolder || '')
    .normalize('NFC')
    .toLowerCase()
    .replace(/[_-]+/g, ' ')
    .trim();
  if (!lower) return null;
  if (
    lower === 'all photos' ||
    lower === 'main photos' ||
    lower === 'all images'
  ) {
    return null;
  }

  if (/\b(exterior|facade|building)\b|외관|건물/i.test(lower)) return 'exterior';
  if (/\b(lobby|hallway|corridor|reception|public)\b|로비|복도/i.test(lower))
    return 'public_areas';
  if (/\b(bathroom|washroom|bath|toilet)\b|욕실|화장실/i.test(lower))
    return 'bathroom';
  if (/\b(kitchen|kitchenette)\b|주방/i.test(lower)) return 'kitchen';
  if (/\b(living room|living area)\b|거실/i.test(lower)) return 'living_room';
  if (/\b(dining area)\b/i.test(lower)) return 'dining_area';
  if (/\b(restaurant|breakfast|dining|bar|cafe)\b|레스토랑|조식/i.test(lower))
    return 'dining_food';
  if (/\b(pool|gym|fitness|spa|sauna|recreation)\b|수영장|피트니스|스파/i.test(lower))
    return 'recreation';
  if (/\b(business|meeting|conference)\b|비즈니스|회의/i.test(lower))
    return 'business';
  if (/\b(family|kids|playground)\b|키즈|어린이/i.test(lower)) return 'family';
  if (/\b(views?|scenery|surroundings?)\b|전망/i.test(lower)) {
    if (!/\b(room|suite|deluxe|twin|double|king|queen|studio)\b/i.test(lower)) {
      return 'surrounding_views';
    }
  }
  return null;
}

/**
 * Hàm quyết định nhãn thuần túy kết hợp Dual-Crop Spatial Dominance,
 * Context Bonus và quy tắc chống nhầm lẫn căn hộ Studio/Residence.
 */
export function resolveSceneDecision(params: {
  fullCategoryScores: Record<SceneCategoryKey, number>;
  centerCategoryScores?: Record<SceneCategoryKey, number> | null;
  sourceFolder?: string;
}): SceneDecisionResult {
  const keys = SCENE_CATEGORIES.map((c) => c.key);
  const fullNorm = softmaxScores(params.fullCategoryScores);
  const centerNorm = params.centerCategoryScores
    ? softmaxScores(params.centerCategoryScores)
    : fullNorm;

  const finalScores: Record<SceneCategoryKey, number> = {} as Record<
    SceneCategoryKey,
    number
  >;
  for (const k of keys) {
    finalScores[k] = params.centerCategoryScores
      ? 0.6 * fullNorm[k] + 0.4 * centerNorm[k]
      : fullNorm[k];
  }

  // Cộng điểm thưởng ngữ cảnh nhỏ (+0.05) nếu tên thư mục cha gốc khớp rõ ràng
  const contextCat = detectContextBonusCategory(params.sourceFolder || '');
  if (contextCat) {
    finalScores[contextCat] = clamp01(finalScores[contextCat] + 0.05);
  }

  const sorted = keys
    .map((k) => ({ key: k, score: finalScores[k] }))
    .sort((a, b) => b.score - a.score);

  let top1 = sorted[0];
  let top2 = sorted[1];
  let predicted: SceneCategoryKey = top1.key;
  let runnerUp: SceneCategoryKey = top2.key;
  let runnerUpScore = top2.score;

  // Quy tắc chống nhầm lẫn 1: Phòng tắm đạt điểm vượt trội (> 0.40) -> chốt bathroom
  if (finalScores.bathroom > 0.4) {
    predicted = 'bathroom';
    if (top1.key !== 'bathroom') {
      runnerUp = top1.key;
      runnerUpScore = top1.score;
    }
  } else {
    // Quy tắc chống nhầm lẫn 2: Căn hộ Studio/Residence có giường ngủ + bếp/khách
    const bedScore = finalScores.bedroom;
    const kitchenScore = finalScores.kitchen;
    const livingScore = finalScores.living_room;
    const maxRival =
      kitchenScore >= livingScore
        ? { key: 'kitchen' as SceneCategoryKey, score: kitchenScore }
        : { key: 'living_room' as SceneCategoryKey, score: livingScore };

    const studioConflict =
      (predicted === 'bedroom' ||
        predicted === 'kitchen' ||
        predicted === 'living_room') &&
      bedScore >= 0.18 &&
      maxRival.score >= 0.18 &&
      (top1.key === 'bedroom' ||
        top2.key === 'bedroom' ||
        top1.key === maxRival.key ||
        top2.key === maxRival.key);

    if (studioConflict) {
      const centerBed = centerNorm.bedroom;
      const centerRival = centerNorm[maxRival.key];
      if (centerBed >= centerRival - 0.04) {
        predicted = 'bedroom';
        runnerUp = maxRival.key;
        runnerUpScore = maxRival.score;
      } else {
        predicted = maxRival.key;
        runnerUp = 'bedroom';
        runnerUpScore = bedScore;
      }
    }
  }

  let confidence = clamp01(finalScores[predicted]);

  if (top1.score < 0.26 && confidence < 0.26) {
    runnerUp = predicted !== 'other' ? predicted : top2.key;
    runnerUpScore = predicted !== 'other' ? confidence : top2.score;
    predicted = 'other';
    confidence = clamp01(Math.max(finalScores.other, top1.score));
  }

  const margin = confidence - runnerUpScore;
  const needsReview =
    predicted === 'other' || confidence < 0.48 || margin < 0.06;

  return {
    category: predicted,
    confidence: Number(confidence.toFixed(4)),
    runnerUpCategory: runnerUp,
    runnerUpConfidence: Number(clamp01(runnerUpScore).toFixed(4)),
    needsReview,
  };
}

@Injectable()
export class SceneClassifierService {
  private readonly logger = new Logger(SceneClassifierService.name);
  readonly downloadsRoot = path.resolve(process.cwd(), 'downloads');

  private activePipeline: any = null;
  private activeModelId: string | null = null;
  private modelLoadingPromise: Promise<{ pipe: any; modelId: string }> | null =
    null;
  private cachedRawImageCtor: any = null;

  // Cache vector text embeddings nếu model hỗ trợ trực tiếp get_text_features / text_model
  private cachedTextFeatures: {
    modelId: string;
    modelType: string;
    embeds: Float32Array[];
    dim: number;
    logitScale: number;
    logitBias: number;
  } | null = null;

  private isScanning = false;
  private activeScanId = '';
  private cancelRequested = false;

  constructor(
    private readonly gateway: SceneClassifierGateway,
    private readonly geminiClient: GeminiClientService,
    @Optional() private readonly activityLog?: ActivityLogService,
  ) {}

  getStatus() {
    return {
      isScanning: this.isScanning,
      activeScanId: this.activeScanId,
      modelLoaded: Boolean(this.activePipeline),
      modelName: this.activeModelId || PRIMARY_MODEL_ID,
      cacheDir: this.resolveModelsCacheDir(),
    };
  }

  cancelScan(scanId?: string): { cancelled: boolean; message: string } {
    if (!this.isScanning) {
      return { cancelled: false, message: 'Không có tiến trình quét AI nào đang chạy.' };
    }
    if (scanId && this.activeScanId && scanId !== this.activeScanId) {
      return { cancelled: false, message: 'Scan ID không khớp tiến trình hiện tại.' };
    }
    this.cancelRequested = true;
    return { cancelled: true, message: 'Đang dừng quét phân loại AI...' };
  }

  private resolveModelsCacheDir(): string {
    const cwd = process.cwd();
    const backendDir = path.basename(cwd).toLowerCase() === 'backend'
      ? cwd
      : path.join(cwd, 'backend');
    const cacheDir = path.resolve(backendDir, '.models-cache');
    fs.mkdirSync(cacheDir, { recursive: true });
    return cacheDir;
  }

  private async ensureModelLoaded(scanId: string): Promise<{
    pipe: any;
    modelId: string;
    RawImage: any;
  }> {
    if (this.activePipeline && this.activeModelId && this.cachedRawImageCtor) {
      return {
        pipe: this.activePipeline,
        modelId: this.activeModelId,
        RawImage: this.cachedRawImageCtor,
      };
    }

    if (this.modelLoadingPromise) {
      const loaded = await this.modelLoadingPromise;
      return { ...loaded, RawImage: this.cachedRawImageCtor };
    }

    this.modelLoadingPromise = (async () => {
      const transformers = await dynamicImport('@huggingface/transformers');
      const { env, pipeline, RawImage } = transformers;
      this.cachedRawImageCtor = RawImage;

      const cacheDir = this.resolveModelsCacheDir();
      env.cacheDir = cacheDir;
      env.allowLocalModels = true;
      env.allowRemoteModels = true;

      let lastEmit = 0;
      const onModelProgress = (modelName: string) => (info: any) => {
        const now = Date.now();
        if (now - lastEmit < 250 && info?.status !== 'ready') return;
        lastEmit = now;

        const pct =
          typeof info?.progress === 'number'
            ? Math.round(info.progress)
            : undefined;
        const fileLabel = info?.file ? ` (${info.file})` : '';
        this.gateway.emitProgress({
          scanId,
          phase: 'loading_model',
          modelName,
          modelProgress: pct,
          processed: 0,
          total: 0,
          percent: pct ?? 0,
          imagesPerSecond: 0,
          message:
            pct !== undefined
              ? `Đang nạp model AI local ${modelName}${fileLabel}: ${pct}%`
              : `Đang khởi tạo model AI local ${modelName}...`,
        });
      };

      const loadSingleModel = async (modelId: string) => {
        this.gateway.emitProgress({
          scanId,
          phase: 'loading_model',
          modelName: modelId,
          modelProgress: 0,
          processed: 0,
          total: 0,
          percent: 0,
          imagesPerSecond: 0,
          message: `Đang nạp model AI local ${modelId} (cache: ${cacheDir})...`,
        });

        const pipe = await pipeline('zero-shot-image-classification', modelId, {
          cache_dir: cacheDir,
          progress_callback: onModelProgress(modelId),
        });
        return pipe;
      };

      let pipe: any;
      let usedModelId = PRIMARY_MODEL_ID;
      try {
        pipe = await loadSingleModel(PRIMARY_MODEL_ID);
      } catch (primaryErr) {
        this.logger.warn(
          `Không nạp được ${PRIMARY_MODEL_ID}, tự động fallback sang ${FALLBACK_MODEL_ID}: ${
            primaryErr instanceof Error ? primaryErr.message : String(primaryErr)
          }`,
        );
        usedModelId = FALLBACK_MODEL_ID;
        pipe = await loadSingleModel(FALLBACK_MODEL_ID);
      }

      this.activePipeline = pipe;
      this.activeModelId = usedModelId;
      await this.precomputePromptEmbeddings(pipe, usedModelId);

      return { pipe, modelId: usedModelId };
    })();

    try {
      const loaded = await this.modelLoadingPromise;
      return { ...loaded, RawImage: this.cachedRawImageCtor };
    } finally {
      this.modelLoadingPromise = null;
    }
  }

  /**
   * Tiền xử lý và cache vector Text Embeddings cho toàn bộ ~50 câu neo một lần duy nhất
   * khi khởi tạo model để tăng tốc quét hàng trăm ảnh.
   */
  private async precomputePromptEmbeddings(pipe: any, modelId: string) {
    try {
      const model = pipe?.model;
      const tokenizer = pipe?.tokenizer;
      if (!model || !tokenizer) return;

      const modelType = String(model?.config?.model_type || 'clip').toLowerCase();
      const texts = FLATTENED_PROMPTS.map((p) => `This is a photo of ${p.text}`);
      const textInputs = tokenizer(texts, {
        padding: modelType === 'siglip' ? 'max_length' : true,
        truncation: true,
      });

      let textOut: any = null;
      if (typeof model.get_text_features === 'function') {
        textOut = await model.get_text_features(textInputs);
      } else if (model.text_model && typeof model.text_model === 'function') {
        textOut = await model.text_model(textInputs);
      }

      const rawTensor =
        textOut?.text_embeds || textOut?.pooler_output || textOut;
      if (!rawTensor?.data || !Array.isArray(rawTensor?.dims)) {
        return;
      }

      const count = rawTensor.dims[0];
      const dim = rawTensor.dims[1];
      if (!count || !dim || count !== texts.length) return;

      const data = rawTensor.data as Float32Array;
      const embeds: Float32Array[] = [];
      for (let i = 0; i < count; i++) {
        const vec = new Float32Array(dim);
        let normSq = 0;
        const offset = i * dim;
        for (let d = 0; d < dim; d++) {
          const v = data[offset + d];
          vec[d] = v;
          normSq += v * v;
        }
        const invNorm = normSq > 0 ? 1 / Math.sqrt(normSq) : 1;
        for (let d = 0; d < dim; d++) {
          vec[d] *= invNorm;
        }
        embeds.push(vec);
      }

      // Đọc logit_scale nếu model có
      let logitScale = modelType === 'siglip' ? 12.0 : 20.0;
      let logitBias = 0;
      try {
        if (model.logit_scale?.data?.[0] !== undefined) {
          logitScale = Math.exp(Number(model.logit_scale.data[0]));
        }
        if (model.logit_bias?.data?.[0] !== undefined) {
          logitBias = Number(model.logit_bias.data[0]);
        }
      } catch {
        // giữ mặc định
      }

      this.cachedTextFeatures = {
        modelId,
        modelType,
        embeds,
        dim,
        logitScale: Number.isFinite(logitScale) && logitScale > 0 ? logitScale : 15,
        logitBias: Number.isFinite(logitBias) ? logitBias : 0,
      };
      this.logger.log(
        `Đã cache ${embeds.length} Text Embeddings (${dim}d) cho model ${modelId}`,
      );
    } catch (err) {
      this.cachedTextFeatures = null;
      this.logger.debug(
        `Chuyển sang chạy pipeline chuẩn (không cache text_embeds rời): ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }

  private async scoreRawImage(
    pipe: any,
    rawImage: any,
  ): Promise<Record<SceneCategoryKey, number>> {
    const sums: Record<SceneCategoryKey, number> = {} as Record<
      SceneCategoryKey,
      number
    >;
    const counts: Record<SceneCategoryKey, number> = {} as Record<
      SceneCategoryKey,
      number
    >;
    for (const c of SCENE_CATEGORIES) {
      sums[c.key] = 0;
      counts[c.key] = 0;
    }

    // Nhánh tối ưu tốc độ: chỉ chạy Vision Encoder rồi nhân với cached text_embeds
    if (
      this.cachedTextFeatures &&
      this.cachedTextFeatures.modelId === this.activeModelId &&
      pipe?.processor &&
      typeof pipe?.model?.get_image_features === 'function'
    ) {
      try {
        const { pixel_values } = await pipe.processor([rawImage]);
        const imgOut = await pipe.model.get_image_features({ pixel_values });
        const imgTensor = imgOut?.image_embeds || imgOut?.pooler_output || imgOut;
        const imgData = imgTensor?.data as Float32Array | undefined;
        const dim = this.cachedTextFeatures.dim;

        if (imgData && imgData.length >= dim) {
          let normSq = 0;
          for (let d = 0; d < dim; d++) normSq += imgData[d] * imgData[d];
          const invNorm = normSq > 0 ? 1 / Math.sqrt(normSq) : 1;

          for (let i = 0; i < FLATTENED_PROMPTS.length; i++) {
            const textVec = this.cachedTextFeatures.embeds[i];
            let dot = 0;
            for (let d = 0; d < dim; d++) {
              dot += (imgData[d] * invNorm) * textVec[d];
            }
            const logit =
              dot * this.cachedTextFeatures.logitScale +
              this.cachedTextFeatures.logitBias;
            const prob =
              this.cachedTextFeatures.modelType === 'siglip'
                ? 1 / (1 + Math.exp(-logit))
                : dot;

            const cat = FLATTENED_PROMPTS[i].category;
            sums[cat] += prob;
            counts[cat] += 1;
          }

          const avg: Record<SceneCategoryKey, number> = {} as Record<
            SceneCategoryKey,
            number
          >;
          for (const c of SCENE_CATEGORIES) {
            avg[c.key] = counts[c.key] > 0 ? sums[c.key] / counts[c.key] : 0;
          }
          return avg;
        }
      } catch {
        // Fallback sang gọi pipeline chuẩn
      }
    }

    const promptTexts = FLATTENED_PROMPTS.map((p) => p.text);
    const results: Array<{ label: string; score: number }> = await pipe(
      rawImage,
      promptTexts,
    );
    const scoreByPrompt = new Map<string, number>();
    for (const r of results) {
      scoreByPrompt.set(r.label, r.score);
    }
    for (const slot of FLATTENED_PROMPTS) {
      const s = scoreByPrompt.get(slot.text) ?? 0;
      sums[slot.category] += s;
      counts[slot.category] += 1;
    }
    const avg: Record<SceneCategoryKey, number> = {} as Record<
      SceneCategoryKey,
      number
    >;
    for (const c of SCENE_CATEGORIES) {
      avg[c.key] = counts[c.key] > 0 ? sums[c.key] / counts[c.key] : 0;
    }
    return avg;
  }

  private async prepareDualCropRawImages(
    filePath: string,
    RawImage: any,
    useCenterCrop: boolean,
  ): Promise<{
    fullImage: any;
    centerImage: any | null;
    width: number;
    height: number;
  }> {
    const baseSharp = sharp(filePath)
      .rotate()
      .toColorspace('srgb')
      .flatten({ background: '#ffffff' })
      .removeAlpha();

    const rotatedBuffer = await baseSharp.png().toBuffer();
    const meta = await sharp(rotatedBuffer).metadata();
    const width = meta.width || 0;
    const height = meta.height || 0;

    const fullRes = await sharp(rotatedBuffer)
      .resize(384, 384, { fit: 'inside', withoutEnlargement: true })
      .raw()
      .toBuffer({ resolveWithObject: true });

    const fullImage = new RawImage(
      new Uint8ClampedArray(fullRes.data),
      fullRes.info.width,
      fullRes.info.height,
      fullRes.info.channels,
    );

    let centerImage: any = null;
    if (useCenterCrop && width >= 40 && height >= 40) {
      const cropW = Math.max(16, Math.round(width * 0.7));
      const cropH = Math.max(16, Math.round(height * 0.7));
      const left = Math.max(0, Math.floor((width - cropW) / 2));
      const top = Math.max(0, Math.floor((height - cropH) / 2));

      const centerRes = await sharp(rotatedBuffer)
        .extract({ left, top, width: cropW, height: cropH })
        .resize(384, 384, { fit: 'inside', withoutEnlargement: true })
        .raw()
        .toBuffer({ resolveWithObject: true });

      centerImage = new RawImage(
        new Uint8ClampedArray(centerRes.data),
        centerRes.info.width,
        centerRes.info.height,
        centerRes.info.channels,
      );
    }

    return { fullImage, centerImage, width, height };
  }

  private async collectImageFiles(rootDir: string): Promise<string[]> {
    const results: string[] = [];
    const walk = async (dir: string) => {
      const entries = await fs.promises.readdir(dir, { withFileTypes: true });
      for (const entry of entries) {
        if (entry.name.startsWith('.')) continue;
        if (
          entry.isDirectory() &&
          (entry.name === '_Duplicates_Backup' ||
            entry.name.endsWith('_Classified'))
        ) {
          continue;
        }
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          await walk(full);
        } else if (
          entry.isFile() &&
          SUPPORTED_IMAGE_EXTS.has(path.extname(entry.name).toLowerCase())
        ) {
          results.push(full);
        }
      }
    };
    await walk(rootDir);
    return results.sort((a, b) => a.localeCompare(b));
  }

  private resolveDirectoryPath(rawPath: string): string {
    const trimmed = (rawPath || '').trim();
    if (!trimmed) {
      throw new BadRequestException('Vui lòng nhập đường dẫn thư mục ảnh.');
    }

    let resolved: string;
    if (path.isAbsolute(trimmed)) {
      resolved = path.resolve(trimmed);
    } else {
      const inDownloads = path.resolve(this.downloadsRoot, trimmed);
      resolved = fs.existsSync(inDownloads)
        ? inDownloads
        : path.resolve(trimmed);
    }

    if (!fs.existsSync(resolved)) {
      throw new BadRequestException(`Không tìm thấy thư mục: ${resolved}`);
    }
    if (!fs.statSync(resolved).isDirectory()) {
      throw new BadRequestException(`Đường dẫn không phải thư mục: ${resolved}`);
    }
    return resolved;
  }

  async scanFolder(
    req: SceneClassifyScanRequest,
  ): Promise<SceneClassifyScanResponse> {
    if (this.isScanning) {
      throw new BadRequestException(
        'Đang có một tiến trình phân loại AI chạy. Vui lòng chờ hoàn tất hoặc bấm Dừng.',
      );
    }

    const resolvedRoot = this.resolveDirectoryPath(req.rootDirPath);
    const useCenterCrop = req.useCenterCrop ?? true;
    const explicitKey = (req.geminiApiKey || '').trim();
    const geminiApiKey = this.geminiClient.resolveEffectiveKey(explicitKey);
    const useGeminiTurbo = Boolean(req.geminiTurbo);
    const scanId = `cls_${Date.now()}`;

    this.isScanning = true;
    this.activeScanId = scanId;
    this.cancelRequested = false;

    const startedAt = Date.now();
    const rootFolderName = path.basename(resolvedRoot);

    try {
      const imagePaths = await this.collectImageFiles(resolvedRoot);
      if (imagePaths.length === 0) {
        throw new BadRequestException(
          'Không tìm thấy file ảnh (.jpg, .jpeg, .png, .webp) nào trong thư mục này.',
        );
      }

      if (useGeminiTurbo) {
        return await this.scanWithGeminiTurbo({
          scanId,
          resolvedRoot,
          rootFolderName,
          imagePaths,
          useCenterCrop,
          geminiApiKey,
          startedAt,
        });
      }

      const { pipe, modelId, RawImage } = await this.ensureModelLoaded(scanId);
      const items: ClassifiedImageItem[] = [];
      const scanLoopStart = Date.now();

      for (let i = 0; i < imagePaths.length; i++) {
        if (this.cancelRequested) {
          this.gateway.emitProgress({
            scanId,
            phase: 'cancelled',
            modelName: modelId,
            processed: i,
            total: imagePaths.length,
            percent: Math.round((i / imagePaths.length) * 100),
            imagesPerSecond: 0,
            message: 'Đã hủy tiến trình quét phân loại AI.',
          });
          throw new BadRequestException('Đã hủy tiến trình quét phân loại AI.');
        }

        const filePath = imagePaths[i];
        const rel = path
          .relative(resolvedRoot, filePath)
          .split(path.sep)
          .join('/');
        const parts = rel.split('/');
        const fileName = parts[parts.length - 1];
        const sourceFolder =
          parts.length > 1 ? parts[parts.length - 2] : rootFolderName;

        let width = 0;
        let height = 0;
        let sizeBytes = 0;
        let decision: SceneDecisionResult = {
          category: 'other',
          confidence: 0.2,
          runnerUpCategory: 'public_areas',
          runnerUpConfidence: 0.15,
          needsReview: true,
        };

        try {
          const stat = await fs.promises.stat(filePath);
          sizeBytes = stat.size;

          const prepared = await this.prepareDualCropRawImages(
            filePath,
            RawImage,
            useCenterCrop,
          );
          width = prepared.width;
          height = prepared.height;

          const fullScores = await this.scoreRawImage(pipe, prepared.fullImage);
          const centerScores = prepared.centerImage
            ? await this.scoreRawImage(pipe, prepared.centerImage)
            : null;

          decision = resolveSceneDecision({
            fullCategoryScores: fullScores,
            centerCategoryScores: centerScores,
            sourceFolder,
          });
        } catch (err) {
          this.logger.warn(
            `Lỗi phân tích ảnh ${fileName}: ${
              err instanceof Error ? err.message : String(err)
            }`,
          );
        }

        items.push({
          id: `cls_img_${i}_${Buffer.from(rel).toString('base64url').slice(0, 16)}`,
          filePath,
          relativePath: rel,
          fileName,
          sourceFolder,
          sizeBytes,
          width,
          height,
          category: decision.category,
          confidence: decision.confidence,
          runnerUpCategory: decision.runnerUpCategory,
          runnerUpConfidence: decision.runnerUpConfidence,
          needsReview: decision.needsReview,
          engine: 'local',
          previewUrl: `/api/image-tools/preview?path=${encodeURIComponent(filePath)}&w=360`,
        });

        const elapsedSec = Math.max(0.1, (Date.now() - scanLoopStart) / 1000);
        const speed = Number(((i + 1) / elapsedSec).toFixed(2));
        this.gateway.emitProgress({
          scanId,
          phase: 'scanning',
          modelName: modelId,
          processed: i + 1,
          total: imagePaths.length,
          percent: Math.round(((i + 1) / imagePaths.length) * 100),
          imagesPerSecond: speed,
          currentFileName: fileName,
          message: `Đang phân tích ${i + 1}/${imagePaths.length}: ${fileName}`,
        });
      }

      let usedGeminiFallback = false;
      if (geminiApiKey && req.geminiApiKey !== undefined) {
        const hardItems = items.filter((it) => it.needsReview);
        if (hardItems.length > 0) {
          usedGeminiFallback = await this.refineHardItemsWithGemini(
            scanId,
            modelId,
            hardItems,
            geminiApiKey,
          );
        }
      }

      const countsByCategory = this.computeCounts(items);
      const needsReviewCount = items.filter((it) => it.needsReview).length;
      const junkCount = items.filter((it) => it.isJunk).length;
      const durationMs = Date.now() - startedAt;

      this.gateway.emitProgress({
        scanId,
        phase: 'completed',
        modelName: modelId,
        processed: items.length,
        total: items.length,
        percent: 100,
        imagesPerSecond: Number(
          (items.length / Math.max(0.1, durationMs / 1000)).toFixed(2),
        ),
        message: `Hoàn tất phân loại ${items.length} ảnh (${needsReviewCount} ảnh cần kiểm tra).`,
      });

      this.activityLog?.record({
        step: 'step2',
        toolName: 'Phân loại Không gian & OTA',
        targetName: rootFolderName,
        inputSummary: `${items.length} ảnh • ${usedGeminiFallback ? 'Local AI + Gemini' : 'Local AI'}`,
        outputDir: resolvedRoot,
        statsText: `${items.length} ảnh (${needsReviewCount} cần kiểm tra) • ${usedGeminiFallback ? 'Local+Gemini' : 'Local AI'}`,
        durationSec: durationMs / 1000,
        status: 'success',
      });

      return {
        scanId,
        rootDirPath: resolvedRoot,
        rootFolderName,
        modelUsed: modelId,
        usedCenterCrop: useCenterCrop,
        usedGeminiFallback,
        usedGeminiTurbo: false,
        junkCount,
        totalScanned: items.length,
        needsReviewCount,
        durationMs,
        countsByCategory,
        items,
      };
    } catch (err) {
      const durationSec = (Date.now() - startedAt) / 1000;
      if (this.cancelRequested) {
        this.activityLog?.record({
          step: 'step2',
          toolName: useGeminiTurbo
            ? 'Phân loại Gemini Turbo'
            : 'Phân loại Không gian & OTA',
          targetName: rootFolderName,
          outputDir: resolvedRoot,
          statsText: 'Đã dừng theo yêu cầu',
          durationSec,
          status: 'stopped',
        });
      } else {
        const msg =
          err instanceof Error
            ? err.message
            : 'Lỗi không xác định khi phân loại ảnh.';
        this.gateway.emitProgress({
          scanId,
          phase: 'error',
          modelName: useGeminiTurbo
            ? 'Gemini Flash Turbo'
            : this.activeModelId || PRIMARY_MODEL_ID,
          processed: 0,
          total: 0,
          percent: 0,
          imagesPerSecond: 0,
          message: msg,
        });
        this.activityLog?.record({
          step: 'step2',
          toolName: useGeminiTurbo
            ? 'Phân loại Gemini Turbo'
            : 'Phân loại Không gian & OTA',
          targetName: rootFolderName,
          outputDir: resolvedRoot,
          statsText: `Lỗi: ${msg}`,
          durationSec,
          status: 'error',
        });
      }
      throw err;
    } finally {
      this.isScanning = false;
      this.activeScanId = '';
      this.cancelRequested = false;
    }
  }

  /**
   * ⚡ Lọc nhanh bằng Gemini Turbo:
   * - Bỏ qua model ONNX CPU, nén 384px JPEG q72 trên RAM (~15-20KB/ảnh)
   * - Đóng gói 10 ảnh / request, chạy song song 4 lô (concurrency = 4)
   * - Tự đánh dấu ảnh rác/quảng cáo (isJunk) & fallback riêng từng lô lỗi sang Local AI
   */
  private async scanWithGeminiTurbo(params: {
    scanId: string;
    resolvedRoot: string;
    rootFolderName: string;
    imagePaths: string[];
    useCenterCrop: boolean;
    geminiApiKey: string;
    startedAt: number;
  }): Promise<SceneClassifyScanResponse> {
    const {
      scanId,
      resolvedRoot,
      rootFolderName,
      imagePaths,
      useCenterCrop,
      geminiApiKey,
      startedAt,
    } = params;

    if (!geminiApiKey) {
      throw new BadRequestException(
        'Chưa có Gemini API Key (trong .env hoặc ô nhập) để chạy chế độ Gemini Turbo.',
      );
    }

    const total = imagePaths.length;
    const batchSize = 10;
    const concurrency = 4;
    const batches: Array<{ startIdx: number; paths: string[] }> = [];
    for (let i = 0; i < total; i += batchSize) {
      batches.push({ startIdx: i, paths: imagePaths.slice(i, i + batchSize) });
    }

    const resultsByIdx = new Array<ClassifiedImageItem>(total);
    const validKeysList = SCENE_CATEGORIES.map((c) => c.key).join(', ');
    let processedCount = 0;
    let usedModelLabel = 'Gemini Flash Turbo';
    const loopStart = Date.now();

    this.gateway.emitProgress({
      scanId,
      phase: 'scanning',
      modelName: usedModelLabel,
      processed: 0,
      total,
      percent: 0,
      imagesPerSecond: 0,
      message: `⚡ Đang khởi chạy Gemini Turbo (${total} ảnh • ${batches.length} lô song song)...`,
    });

    const processBatch = async (batch: { startIdx: number; paths: string[] }) => {
      if (this.cancelRequested) return;

      const preparedEntries: Array<{
        globalIdx: number;
        filePath: string;
        rel: string;
        fileName: string;
        sourceFolder: string;
        width: number;
        height: number;
        sizeBytes: number;
        jpegBuffer: Buffer | null;
      }> = [];

      for (let localIdx = 0; localIdx < batch.paths.length; localIdx++) {
        const globalIdx = batch.startIdx + localIdx;
        const filePath = batch.paths[localIdx];
        const rel = path
          .relative(resolvedRoot, filePath)
          .split(path.sep)
          .join('/');
        const parts = rel.split('/');
        const fileName = parts[parts.length - 1];
        const sourceFolder =
          parts.length > 1 ? parts[parts.length - 2] : rootFolderName;

        let width = 0;
        let height = 0;
        let sizeBytes = 0;
        let jpegBuffer: Buffer | null = null;

        try {
          const stat = await fs.promises.stat(filePath);
          sizeBytes = stat.size;
          const rotated = await sharp(filePath)
            .rotate()
            .toColorspace('srgb')
            .flatten({ background: '#ffffff' })
            .removeAlpha()
            .png()
            .toBuffer();
          const meta = await sharp(rotated).metadata();
          width = meta.width || 0;
          height = meta.height || 0;

          jpegBuffer = await sharp(rotated)
            .resize(384, 384, { fit: 'inside', withoutEnlargement: true })
            .jpeg({ quality: 72 })
            .toBuffer();
        } catch (err) {
          this.logger.warn(
            `Lỗi nén ảnh Gemini Turbo (${fileName}): ${
              err instanceof Error ? err.message : String(err)
            }`,
          );
        }

        preparedEntries.push({
          globalIdx,
          filePath,
          rel,
          fileName,
          sourceFolder,
          width,
          height,
          sizeBytes,
          jpegBuffer,
        });
      }

      if (this.cancelRequested) return;

      const validForGemini = preparedEntries
        .map((entry, idx) => ({ entry, localIdx: idx }))
        .filter((x) => x.entry.jpegBuffer !== null);

      const parsedMap = new Map<
        number,
        {
          cat: SceneCategoryKey;
          conf: number;
          alt?: SceneCategoryKey;
          isJunk: boolean;
        }
      >();

      if (validForGemini.length > 0) {
        const promptText =
          `You are a hotel OTA photo classifier. Classify each numbered image [IMAGE_0]..[IMAGE_${validForGemini.length - 1}] into EXACTLY ONE category key from: ${validKeysList}.\n` +
          `Rules:\n` +
          `- bedroom: sleeping room with prominent bed/mattress.\n` +
          `- living_room: sofa/couch/TV seating without bed.\n` +
          `- bathroom: toilet/sink/shower/bathtub.\n` +
          `- kitchen: cooking stove/sink/microwave/fridge/cabinets.\n` +
          `- dining_area: in-room/apartment dining table & chairs.\n` +
          `- dining_food: hotel restaurant/breakfast buffet/bar/plated food.\n` +
          `- exterior: hotel building outside/facade/entrance.\n` +
          `- surrounding_views: ocean/beach/city skyline/street/scenery outside.\n` +
          `- public_areas: lobby/reception/hallway/elevator/shared laundry.\n` +
          `- recreation: pool/gym/fitness/spa/sauna.\n` +
          `- business: meeting/conference/work room.\n` +
          `- family: kids playroom/playground.\n` +
          `- other: small amenity detail, or junk.\n` +
          `Set "isJunk": true if the image is a promotional flyer/poster, Korean text price table, map screenshot, QR code, or severely blurry/corrupted (and set cat="other").\n` +
          `Return ONLY a JSON array: [{"i":0,"cat":"bedroom","conf":0.94,"alt":"living_room","isJunk":false}]`;

        const parts: unknown[] = [{ text: promptText }];
        for (const { entry, localIdx } of validForGemini) {
          parts.push({
            text: `[IMAGE_${localIdx}] (folder: "${entry.sourceFolder}", file: "${entry.fileName}")`,
          });
          parts.push({
            inlineData: {
              mimeType: 'image/jpeg',
              data: entry.jpegBuffer!.toString('base64'),
            },
          });
        }

        try {
          const resp = await this.geminiClient.generateJsonContent(parts, {
            apiKey: geminiApiKey,
            timeoutMs: 45000,
          });
          usedModelLabel = `Gemini Turbo (${resp.model})`;
          if (Array.isArray(resp.json)) {
            for (const row of resp.json) {
              const r = row as Record<string, unknown>;
              const iVal = Number(r?.i ?? r?.index);
              const catRaw = String(
                r?.cat ?? r?.category ?? '',
              ).trim() as SceneCategoryKey;
              const altRaw = String(
                r?.alt ?? r?.runnerUp ?? '',
              ).trim() as SceneCategoryKey;
              const confVal = clamp01(Number(r?.conf ?? r?.confidence ?? 0.85));
              const isJunk = Boolean(r?.isJunk);
              if (Number.isInteger(iVal) && SCENE_CATEGORY_MAP[catRaw]) {
                parsedMap.set(iVal, {
                  cat: isJunk ? 'other' : catRaw,
                  conf: confVal,
                  alt: SCENE_CATEGORY_MAP[altRaw] ? altRaw : undefined,
                  isJunk,
                });
              }
            }
          }
        } catch (err) {
          this.logger.warn(
            `Lô Gemini Turbo (${batch.startIdx + 1}..${batch.startIdx + batch.paths.length}) lỗi -> fallback riêng lô này sang Local AI: ${
              err instanceof Error ? err.message : String(err)
            }`,
          );
        }
      }

      // Điền kết quả hoặc fallback riêng những ảnh thiếu sang Local AI
      for (let localIdx = 0; localIdx < preparedEntries.length; localIdx++) {
        if (this.cancelRequested) return;
        const entry = preparedEntries[localIdx];
        const geminiHit = parsedMap.get(localIdx);

        if (geminiHit) {
          const runnerUp =
            geminiHit.alt && geminiHit.alt !== geminiHit.cat
              ? geminiHit.alt
              : geminiHit.cat === 'other'
                ? 'public_areas'
                : 'other';

          resultsByIdx[entry.globalIdx] = {
            id: `cls_img_${entry.globalIdx}_${Buffer.from(entry.rel).toString('base64url').slice(0, 16)}`,
            filePath: entry.filePath,
            relativePath: entry.rel,
            fileName: entry.fileName,
            sourceFolder: entry.sourceFolder,
            sizeBytes: entry.sizeBytes,
            width: entry.width,
            height: entry.height,
            category: geminiHit.cat,
            confidence: Number(geminiHit.conf.toFixed(4)),
            runnerUpCategory: runnerUp,
            runnerUpConfidence: Number(
              Math.max(0.05, Math.min(0.4, 1 - geminiHit.conf)).toFixed(4),
            ),
            needsReview:
              geminiHit.isJunk ||
              geminiHit.cat === 'other' ||
              geminiHit.conf < 0.6,
            refinedByGemini: true,
            isJunk: geminiHit.isJunk,
            engine: 'gemini_turbo',
            previewUrl: `/api/image-tools/preview?path=${encodeURIComponent(entry.filePath)}&w=360`,
          };
        } else {
          // Fallback riêng ảnh chưa có kết quả về Local SigLIP/CLIP
          let decision: SceneDecisionResult = {
            category: 'other',
            confidence: 0.2,
            runnerUpCategory: 'public_areas',
            runnerUpConfidence: 0.15,
            needsReview: true,
          };
          try {
            const { pipe, RawImage } = await this.ensureModelLoaded(scanId);
            const prep = await this.prepareDualCropRawImages(
              entry.filePath,
              RawImage,
              useCenterCrop,
            );
            const fullScores = await this.scoreRawImage(pipe, prep.fullImage);
            const centerScores = prep.centerImage
              ? await this.scoreRawImage(pipe, prep.centerImage)
              : null;
            decision = resolveSceneDecision({
              fullCategoryScores: fullScores,
              centerCategoryScores: centerScores,
              sourceFolder: entry.sourceFolder,
            });
          } catch {
            // giữ fallback mặc định other
          }

          resultsByIdx[entry.globalIdx] = {
            id: `cls_img_${entry.globalIdx}_${Buffer.from(entry.rel).toString('base64url').slice(0, 16)}`,
            filePath: entry.filePath,
            relativePath: entry.rel,
            fileName: entry.fileName,
            sourceFolder: entry.sourceFolder,
            sizeBytes: entry.sizeBytes,
            width: entry.width,
            height: entry.height,
            category: decision.category,
            confidence: decision.confidence,
            runnerUpCategory: decision.runnerUpCategory,
            runnerUpConfidence: decision.runnerUpConfidence,
            needsReview: decision.needsReview,
            engine: 'local',
            previewUrl: `/api/image-tools/preview?path=${encodeURIComponent(entry.filePath)}&w=360`,
          };
        }

        processedCount += 1;
        const elapsedSec = Math.max(0.1, (Date.now() - loopStart) / 1000);
        const speed = Number((processedCount / elapsedSec).toFixed(1));
        this.gateway.emitProgress({
          scanId,
          phase: 'scanning',
          modelName: usedModelLabel,
          processed: processedCount,
          total,
          percent: Math.round((processedCount / total) * 100),
          imagesPerSecond: speed,
          currentFileName: entry.fileName,
          message: `⚡ Đang lọc Gemini Turbo: ${processedCount}/${total} ảnh • Tốc độ ~${speed} ảnh/giây`,
        });
      }
    };

    let nextBatchCursor = 0;
    const workers = Array.from(
      { length: Math.min(concurrency, batches.length) },
      async () => {
        while (true) {
          if (this.cancelRequested) return;
          const idx = nextBatchCursor++;
          if (idx >= batches.length) return;
          await processBatch(batches[idx]);
        }
      },
    );
    await Promise.all(workers);

    if (this.cancelRequested) {
      this.gateway.emitProgress({
        scanId,
        phase: 'cancelled',
        modelName: usedModelLabel,
        processed: processedCount,
        total,
        percent: Math.round((processedCount / total) * 100),
        imagesPerSecond: 0,
        message: 'Đã dừng quét Gemini Turbo theo yêu cầu.',
      });
      throw new BadRequestException('Đã dừng quét phân loại Gemini Turbo.');
    }

    const items = resultsByIdx.filter(Boolean);
    const countsByCategory = this.computeCounts(items);
    const needsReviewCount = items.filter((it) => it.needsReview).length;
    const junkCount = items.filter((it) => it.isJunk).length;
    const durationMs = Date.now() - startedAt;
    const finalSpeed = Number(
      (items.length / Math.max(0.1, durationMs / 1000)).toFixed(1),
    );

    this.gateway.emitProgress({
      scanId,
      phase: 'completed',
      modelName: usedModelLabel,
      processed: items.length,
      total: items.length,
      percent: 100,
      imagesPerSecond: finalSpeed,
      message: `⚡ Hoàn tất Gemini Turbo: ${items.length} ảnh (~${finalSpeed} ảnh/giây • ${junkCount} ảnh rác/QC).`,
    });

    this.activityLog?.record({
      step: 'step2',
      toolName: 'Phân loại Gemini Turbo',
      targetName: rootFolderName,
      inputSummary: `${items.length} ảnh • ${usedModelLabel}`,
      outputDir: resolvedRoot,
      statsText: `${items.length} ảnh • Gemini Turbo • ${junkCount} ảnh rác • ${(durationMs / 1000).toFixed(1)}s`,
      durationSec: durationMs / 1000,
      status: 'success',
    });

    return {
      scanId,
      rootDirPath: resolvedRoot,
      rootFolderName,
      modelUsed: usedModelLabel,
      usedCenterCrop: useCenterCrop,
      usedGeminiFallback: true,
      usedGeminiTurbo: true,
      junkCount,
      totalScanned: items.length,
      needsReviewCount,
      durationMs,
      countsByCategory,
      items,
    };
  }

  private async refineHardItemsWithGemini(
    scanId: string,
    modelId: string,
    hardItems: ClassifiedImageItem[],
    apiKey: string,
  ): Promise<boolean> {
    const validKeysList = SCENE_CATEGORIES.map((c) => c.key).join(', ');
    let refinedAny = false;
    const batchSize = 6;

    for (let i = 0; i < hardItems.length; i += batchSize) {
      if (this.cancelRequested) break;
      const slice = hardItems.slice(i, i + batchSize);

      this.gateway.emitProgress({
        scanId,
        phase: 'gemini_refining',
        modelName: `${modelId} + Gemini Flash`,
        processed: Math.min(i + slice.length, hardItems.length),
        total: hardItems.length,
        percent: Math.round(
          (Math.min(i + slice.length, hardItems.length) / hardItems.length) *
            100,
        ),
        imagesPerSecond: 0,
        message: `Gemini Vision đang kiểm tra lại ${Math.min(i + slice.length, hardItems.length)}/${hardItems.length} ảnh khó...`,
      });

      try {
        const parts: any[] = [
          {
            text:
              `Classify each numbered hotel image into EXACTLY ONE of these category keys: ${validKeysList}. ` +
              `Return ONLY a JSON array of objects: [{"index": 0, "category": "<key>", "confidence": 0.92}]. ` +
              `Rules: bedroom must show a bed; living_room has sofa/TV without bed; kitchen has cooking stove/sink/fridge; dining_area is in-room dining table; dining_food is restaurant/buffet/food; surrounding_views is ocean/city/street scenery outside.`,
          },
        ];

        for (let j = 0; j < slice.length; j++) {
          const item = slice[j];
          const thumbBuf = await sharp(item.filePath)
            .rotate()
            .resize(512, 512, { fit: 'inside', withoutEnlargement: true })
            .jpeg({ quality: 75 })
            .toBuffer();

          parts.push({
            text: `Image index ${j} (source folder: "${item.sourceFolder}"):`,
          });
          parts.push({
            inlineData: {
              mimeType: 'image/jpeg',
              data: thumbBuf.toString('base64'),
            },
          });
        }

        const resp = await this.geminiClient.generateJsonContent(parts, {
          apiKey,
          timeoutMs: 35000,
        });

        const parsed = resp.json;
        if (Array.isArray(parsed)) {
          for (const entry of parsed) {
            const idx = Number(entry?.index);
            const cat = String(entry?.category || '').trim() as SceneCategoryKey;
            const conf = clamp01(Number(entry?.confidence ?? 0.85));
            if (
              Number.isInteger(idx) &&
              idx >= 0 &&
              idx < slice.length &&
              SCENE_CATEGORY_MAP[cat]
            ) {
              const target = slice[idx];
              if (target.category !== cat) {
                target.runnerUpCategory = target.category;
                target.runnerUpConfidence = target.confidence;
              }
              target.category = cat;
              target.confidence = Number(conf.toFixed(4));
              target.refinedByGemini = true;
              target.engine = 'local_plus_gemini';
              target.needsReview = cat === 'other' || conf < 0.6;
              refinedAny = true;
            }
          }
        }
      } catch (err) {
        this.logger.warn(
          `Gemini fallback batch lỗi (giữ nguyên kết quả Local AI): ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      }
    }

    return refinedAny;
  }

  private computeCounts(
    items: ClassifiedImageItem[],
  ): Record<SceneCategoryKey, number> {
    const counts: Record<SceneCategoryKey, number> = {} as Record<
      SceneCategoryKey,
      number
    >;
    for (const c of SCENE_CATEGORIES) {
      counts[c.key] = 0;
    }
    for (const it of items) {
      counts[it.category] = (counts[it.category] || 0) + 1;
    }
    return counts;
  }

  private isSpecificRoomSourceFolder(
    sourceFolder: string,
    rootFolderName: string,
  ): boolean {
    const clean = (sourceFolder || '').trim();
    if (!clean) return false;
    if (clean.toLowerCase() === (rootFolderName || '').toLowerCase()) {
      return false;
    }
    const lowerNorm = clean
      .toLowerCase()
      .replace(/[_-]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    const underscoreNorm = lowerNorm.replace(/\s+/g, '_');
    return (
      !GENERIC_SOURCE_FOLDERS.has(lowerNorm) &&
      !GENERIC_SOURCE_FOLDERS.has(underscoreNorm)
    );
  }

  private sanitizeFilenameSegment(raw: string): string {
    return (raw || '')
      .normalize('NFC')
      .replace(/đ/g, 'd')
      .replace(/Đ/g, 'D')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-zA-Z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 50);
  }

  private getNextSequenceInDir(dirPath: string): number {
    if (!fs.existsSync(dirPath)) return 1;
    try {
      const entries = fs.readdirSync(dirPath, { withFileTypes: true });
      let maxSeq = 0;
      let count = 0;
      for (const entry of entries) {
        if (!entry.isFile() || entry.name.startsWith('.')) continue;
        count += 1;
        const m = entry.name.match(/(\d{1,6})\.[a-z0-9]{2,5}$/i);
        if (m) {
          const n = Number(m[1]);
          if (Number.isFinite(n) && n > maxSeq) maxSeq = n;
        }
      }
      return Math.max(maxSeq, count) + 1;
    } catch {
      return 1;
    }
  }

  async applyClassification(
    req: SceneClassifyApplyRequest,
  ): Promise<SceneClassifyApplyResponse> {
    const resolvedRoot = this.resolveDirectoryPath(req.rootDirPath);
    if (!Array.isArray(req.items) || req.items.length === 0) {
      throw new BadRequestException(
        'Chưa có ảnh nào trong danh sách để xuất phân loại.',
      );
    }

    const structureMode =
      req.structureMode === 'flat_space' ? 'flat_space' : 'ota_tree';
    const operationMode = req.operationMode === 'move' ? 'move' : 'copy';
    const keepRoomFolderPrefix = req.keepRoomFolderPrefix ?? true;

    const rawOut = (req.outputDirPath || '').trim();
    const outputDir = rawOut
      ? path.isAbsolute(rawOut)
        ? path.resolve(rawOut)
        : path.resolve(path.dirname(resolvedRoot), rawOut)
      : `${resolvedRoot}_Classified`;

    if (operationMode === 'copy' && outputDir === resolvedRoot) {
      throw new BadRequestException(
        'Thư mục đích không được trùng thư mục gốc khi ở chế độ Copy.',
      );
    }

    await fs.promises.mkdir(outputDir, { recursive: true });

    const rootFolderName = path.basename(resolvedRoot);
    const seqBySubDir = new Map<string, number>();
    const reservedBySubDir = new Map<string, Set<string>>();
    const folderCounts: Record<string, number> = {};

    let totalProcessed = 0;
    let skippedMissing = 0;

    for (const item of req.items) {
      const resolvedSrc = path.resolve(item.filePath || '');
      if (
        !resolvedSrc.startsWith(resolvedRoot + path.sep) ||
        !fs.existsSync(resolvedSrc)
      ) {
        skippedMissing += 1;
        continue;
      }

      const catMeta =
        SCENE_CATEGORY_MAP[item.category] || SCENE_CATEGORY_MAP.other;
      const relSubFolder =
        structureMode === 'flat_space'
          ? catMeta.flatFolderPath
          : catMeta.otaFolderPath;

      const targetSubDir = path.join(outputDir, ...relSubFolder.split('/'));
      await fs.promises.mkdir(targetSubDir, { recursive: true });

      if (!seqBySubDir.has(relSubFolder)) {
        seqBySubDir.set(relSubFolder, this.getNextSequenceInDir(targetSubDir));
      }
      if (!reservedBySubDir.has(relSubFolder)) {
        reservedBySubDir.set(relSubFolder, new Set<string>());
      }

      const reservedSet = reservedBySubDir.get(relSubFolder)!;
      const ext = path.extname(resolvedSrc).toLowerCase() || '.jpg';

      const usePrefix =
        keepRoomFolderPrefix &&
        this.isSpecificRoomSourceFolder(item.sourceFolder, rootFolderName);
      const roomPrefix = usePrefix
        ? this.sanitizeFilenameSegment(item.sourceFolder)
        : '';

      const basePrefix = roomPrefix
        ? `${roomPrefix}_${catMeta.fileSlug}`
        : catMeta.fileSlug;

      let seq = seqBySubDir.get(relSubFolder)!;
      let fileName = `${basePrefix}_${String(seq).padStart(3, '0')}${ext}`;
      while (
        reservedSet.has(fileName.toLowerCase()) ||
        fs.existsSync(path.join(targetSubDir, fileName))
      ) {
        seq += 1;
        fileName = `${basePrefix}_${String(seq).padStart(3, '0')}${ext}`;
      }
      reservedSet.add(fileName.toLowerCase());
      seqBySubDir.set(relSubFolder, seq + 1);

      const destPath = path.join(targetSubDir, fileName);

      if (operationMode === 'move') {
        try {
          await fs.promises.rename(resolvedSrc, destPath);
        } catch {
          await fs.promises.copyFile(resolvedSrc, destPath);
          await fs.promises.unlink(resolvedSrc);
        }
      } else {
        await fs.promises.copyFile(resolvedSrc, destPath);
      }

      totalProcessed += 1;
      folderCounts[relSubFolder] = (folderCounts[relSubFolder] || 0) + 1;
    }

    if (totalProcessed === 0) {
      throw new BadRequestException(
        'Không có file ảnh hợp lệ nào tồn tại trên ổ cứng để xuất.',
      );
    }

    this.activityLog?.record({
      step: 'step2',
      toolName: 'Xuất phân loại OTA',
      targetName: rootFolderName,
      inputSummary: `${structureMode === 'flat_space' ? 'Thư mục phẳng' : 'Cây OTA'} (${operationMode})`,
      outputDir,
      statsText: `${totalProcessed} ảnh vào ${Object.keys(folderCounts).length} thư mục`,
      durationSec: 0,
      status: 'success',
    });

    return {
      success: true,
      outputDir,
      structureMode,
      operationMode,
      totalProcessed,
      skippedMissing,
      folderCounts,
    };
  }
}
