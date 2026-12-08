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
import { AiHubService } from '../ai-hub/ai-hub.service';
import { runInBatches } from '../common/concurrency.util';
import { resolveWorkspaceOutputDir } from '../common/workspace-paths.util';
import { FolderOpsService } from '../folder-ops/folder-ops.service';
import {
  FolderOutputMode,
  RestructureEntryInput,
  VirtualTreeEntry,
} from '../folder-ops/folder-ops.types';
import { ZipStreamerService } from '../folder-ops/zip-streamer.service';
import { OvernightModeService } from '../overnight-mode/overnight-mode.service';
import { AsyncJobService } from '../queue/async-job.service';
import { GeminiClientService } from './gemini-client.service';
import { SceneClassifierGateway } from './scene-classifier.gateway';
import {
  COMPACT_CATEGORY_KEYS,
  ClassifiedImageItem,
  SCENE_ANCHOR_PROMPTS,
  SCENE_CATEGORIES,
  SCENE_CATEGORY_MAP,
  SCENE_REJECT_ANCHOR_PROMPTS,
  SceneCategoryKey,
  SceneClassifyApplyRequest,
  SceneClassifyApplyResponse,
  SceneClassifyScanRequest,
  SceneClassifyScanResponse,
  SceneRejectCounts,
  SceneRejectReason,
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

type LocalRejectKey = Exclude<SceneRejectReason, 'junk_other'>;

const REJECT_KEYS: LocalRejectKey[] = [
  'detail_object',
  'decoration',
  'has_text',
];

interface RejectPromptSlot {
  reason: LocalRejectKey;
  text: string;
}

const REJECT_FLATTENED_PROMPTS: RejectPromptSlot[] = [];
for (const rk of REJECT_KEYS) {
  for (const text of SCENE_REJECT_ANCHOR_PROMPTS[rk]) {
    REJECT_FLATTENED_PROMPTS.push({ reason: rk, text });
  }
}

const WIDE_SHOT_PROMPTS = [
  'wide-angle architectural photograph of a building exterior facade or entire room interior showing full space',
  'wide interior photograph of a cafe, restaurant, bar, or hotel lounge showing multiple tables, seating, and architecture',
  'panoramic wide outdoor landmark, street, or scenic view',
];

const CLOSEUP_VENUE_PROMPTS = [
  'close-up photograph of plated food, grilled meat, noodles, dessert, coffee cup, cocktail glass, or bottle',
  'close-up menu card, price board, Korean text poster, promotional flyer, or person selfie portrait',
];

const COMBINED_LOCAL_PROMPTS: Array<{
  kind: 'cat' | 'reject';
  key: SceneCategoryKey | LocalRejectKey;
  text: string;
}> = [
  ...FLATTENED_PROMPTS.map((p) => ({
    kind: 'cat' as const,
    key: p.category,
    text: p.text,
  })),
  ...REJECT_FLATTENED_PROMPTS.map((p) => ({
    kind: 'reject' as const,
    key: p.reason,
    text: p.text,
  })),
];

export interface SceneDecisionResult {
  category: SceneCategoryKey;
  confidence: number;
  runnerUpCategory: SceneCategoryKey;
  runnerUpConfidence: number;
  needsReview: boolean;
  isRejected?: boolean;
  rejectReason?: SceneRejectReason;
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

export function buildUltraCompactPrompt(imageCount: number): string {
  return (
    `Classify hotel images 0..${Math.max(0, imageCount - 1)}. Map c: ` +
    `0:exterior,1:bedroom(bed),2:living_room(sofa/TV,no bed),3:bathroom,4:kitchen(stove/sink/fridge),` +
    `5:dining_area(in-room table),6:dining_food(restaurant/bar/food),7:recreation(pool/gym/spa),` +
    `8:business(meeting/desk),9:family(kids),10:public_areas(lobby/hallway/laundry),` +
    `11:surrounding_views(sea/city/street outside),12:other.\n` +
    `REJECT CODE r (STRICT!):\n` +
    `r=0: Clean wide room/building/exterior view, NO overlaid text, NOT a close-up object, NOT focused on decor.\n` +
    `r=1: Close-up/detail of small object, single amenity, or food/drink (kettle, hairdryer, slippers, toiletries, cup, faucet, remote, plated food, drink glass).\n` +
    `r=2: Photo focused on decorative items (flowers, floral vase, plant pot, framed wall painting/artwork, candle, figurine, plush toy).\n` +
    `r=3: Image containing text inside frame (Korean/English/Vietnamese overlaid text, OTA promo banner, notice/rules board, menu/price list, floor map with labels, collage with title, text watermark).\n` +
    `Always keep best-guess c (0..12) AND set r (0|1|2|3).\n` +
    `Output ONLY JSON array: [{"i":0,"c":1,"k":95,"r":0}] (i=index,c=0..12,k=conf 0..100,r=0|1|2|3).`
  );
}

export interface CompactDecodedRow {
  cat: SceneCategoryKey;
  conf: number;
  isJunk: boolean;
  isRejected: boolean;
  rejectReason?: SceneRejectReason;
}

export function decodeCompactGeminiRows(
  rawJson: unknown,
  maxItems: number,
): Map<number, CompactDecodedRow> {
  const result = new Map<number, CompactDecodedRow>();
  if (!Array.isArray(rawJson)) return result;

  for (const row of rawJson) {
    const r = row as Record<string, unknown>;
    const iVal = Number(r?.i ?? r?.index);
    if (!Number.isInteger(iVal) || iVal < 0 || iVal >= maxItems) continue;

    let cat: SceneCategoryKey | undefined;
    if (r?.c !== undefined && r?.c !== null && Number.isInteger(Number(r.c))) {
      cat = COMPACT_CATEGORY_KEYS[Number(r.c)];
    }
    if (!cat) {
      const strCat = String(r?.cat ?? r?.category ?? '').trim() as SceneCategoryKey;
      if (SCENE_CATEGORY_MAP[strCat]) {
        cat = strCat;
      }
    }
    if (!cat) continue;

    const rawK = Number(r?.k ?? r?.conf ?? r?.confidence ?? 85);
    const conf = clamp01(rawK > 1 ? rawK / 100 : rawK);

    let rejectReason: SceneRejectReason | undefined;
    const rawR = r?.r;
    if (rawR !== undefined && rawR !== null && rawR !== '') {
      const rNum = Number(rawR);
      if (rNum === 1) rejectReason = 'detail_object';
      else if (rNum === 2) rejectReason = 'decoration';
      else if (rNum === 3) rejectReason = 'has_text';
      else if (rNum === 4) rejectReason = 'junk_other';
    }

    if (!rejectReason) {
      const legacyJunk =
        r?.j === 1 || r?.j === true || r?.isJunk === true || r?.isJunk === 1;
      if (legacyJunk) {
        rejectReason = 'junk_other';
      }
    }

    const isRejected = Boolean(rejectReason);

    result.set(iVal, {
      cat: rejectReason === 'junk_other' ? 'other' : cat,
      conf,
      isJunk: isRejected,
      isRejected,
      rejectReason,
    });
  }

  return result;
}

export function resolveLocalRejectDecision(params: {
  fullCategoryScores: Record<SceneCategoryKey, number>;
  fullRejectScores: Record<LocalRejectKey, number>;
  centerRejectScores?: Record<LocalRejectKey, number> | null;
  textHeuristicScore: number;
  predictedCategory: SceneCategoryKey;
}): { isRejected: boolean; rejectReason?: SceneRejectReason } {
  const bestCatScore = Math.max(
    ...Object.values(params.fullCategoryScores).filter((v) =>
      Number.isFinite(v),
    ),
    0,
  );

  const combined: Record<LocalRejectKey, number> = {
    detail_object: params.centerRejectScores
      ? 0.55 * params.fullRejectScores.detail_object +
        0.45 * params.centerRejectScores.detail_object
      : params.fullRejectScores.detail_object,
    decoration: params.centerRejectScores
      ? 0.55 * params.fullRejectScores.decoration +
        0.45 * params.centerRejectScores.decoration
      : params.fullRejectScores.decoration,
    has_text: clamp01(
      params.fullRejectScores.has_text + params.textHeuristicScore * 0.28,
    ),
  };

  // Kiểm tra ảnh chứa chữ (banner Yanolja / bảng chữ / menu / poster)
  if (
    combined.has_text >= 0.42 ||
    (params.textHeuristicScore >= 0.62 && combined.has_text >= 0.25)
  ) {
    return { isRejected: true, rejectReason: 'has_text' };
  }

  // Kiểm tra ảnh đồ trang trí (hoa, tranh treo tường, decor)
  if (
    combined.decoration >= 0.45 &&
    combined.decoration >= bestCatScore - 0.04
  ) {
    return { isRejected: true, rejectReason: 'decoration' };
  }

  // Kiểm tra ảnh cận cảnh đồ vật chi tiết / tiện ích lẻ
  if (
    (combined.detail_object >= 0.46 &&
      combined.detail_object >= bestCatScore - 0.03) ||
    (params.predictedCategory === 'other' && combined.detail_object >= 0.36)
  ) {
    return { isRejected: true, rejectReason: 'detail_object' };
  }

  return { isRejected: false };
}

@Injectable()
export class SceneClassifierService {
  private readonly logger = new Logger(SceneClassifierService.name);
  get downloadsRoot(): string {
    return resolveWorkspaceOutputDir(false);
  }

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
    rejectEmbeds: Float32Array[];
    wideShotEmbeds: Float32Array[];
    closeupVenueEmbeds: Float32Array[];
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
    @Optional() private readonly aiHub?: AiHubService,
    @Optional() private readonly overnightMode?: OvernightModeService,
    @Optional() private readonly asyncJob?: AsyncJobService,
    @Optional() private readonly folderOps?: FolderOpsService,
    @Optional() private readonly zipStreamer?: ZipStreamerService,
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

  private resolveModelsCacheDir(ensureExists = false): string {
    const cwd = process.cwd();
    const backendDir =
      path.basename(cwd).toLowerCase() === 'backend'
        ? cwd
        : path.join(cwd, 'backend');
    const cacheDir = path.resolve(backendDir, '.models-cache');
    if (ensureExists) {
      fs.mkdirSync(cacheDir, { recursive: true });
    }
    return cacheDir;
  }

  resetLoadedModelCache(): void {
    this.activePipeline = null;
    this.activeModelId = null;
    this.cachedRawImageCtor = null;
    this.cachedTextFeatures = null;
    this.modelLoadingPromise = null;
  }

  private async ensureModelLoaded(
    scanId: string,
    allowRemoteDownload = false,
  ): Promise<{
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

    const cacheDirCheck = this.resolveModelsCacheDir(allowRemoteDownload);
    if (!allowRemoteDownload && !fs.existsSync(cacheDirCheck)) {
      throw new BadRequestException(
        'Model AI Local chưa được tải xuống (đang tiết kiệm dung lượng ổ đĩa). Hãy bật Gemini API hoặc chạy quét Offline để tải model theo yêu cầu.',
      );
    }

    this.modelLoadingPromise = (async () => {
      const transformers = await dynamicImport('@huggingface/transformers');
      const { env, pipeline, RawImage } = transformers;
      this.cachedRawImageCtor = RawImage;

      const cacheDir = this.resolveModelsCacheDir(true);
      env.cacheDir = cacheDir;
      env.allowLocalModels = true;
      env.allowRemoteModels = allowRemoteDownload;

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
   * Tiền xử lý và cache vector Text Embeddings cho toàn bộ câu neo phân loại + lọc rác
   * một lần duy nhất khi khởi tạo model để tăng tốc quét hàng trăm ảnh.
   */
  private async encodeTextBatch(
    model: any,
    tokenizer: any,
    modelType: string,
    rawPrompts: string[],
  ): Promise<{ embeds: Float32Array[]; dim: number } | null> {
    const texts = rawPrompts.map((p) => `This is a photo of ${p}`);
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
      return null;
    }

    const count = rawTensor.dims[0];
    const dim = rawTensor.dims[1];
    if (!count || !dim || count !== texts.length) return null;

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

    return { embeds, dim };
  }

  private async precomputePromptEmbeddings(pipe: any, modelId: string) {
    try {
      const model = pipe?.model;
      const tokenizer = pipe?.tokenizer;
      if (!model || !tokenizer) return;

      const modelType = String(model?.config?.model_type || 'clip').toLowerCase();
      const catBatch = await this.encodeTextBatch(
        model,
        tokenizer,
        modelType,
        FLATTENED_PROMPTS.map((p) => p.text),
      );
      if (!catBatch) return;

      const rejectBatch = await this.encodeTextBatch(
        model,
        tokenizer,
        modelType,
        REJECT_FLATTENED_PROMPTS.map((p) => p.text),
      );
      const wideBatch = await this.encodeTextBatch(
        model,
        tokenizer,
        modelType,
        WIDE_SHOT_PROMPTS,
      );
      const closeupBatch = await this.encodeTextBatch(
        model,
        tokenizer,
        modelType,
        CLOSEUP_VENUE_PROMPTS,
      );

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
        embeds: catBatch.embeds,
        rejectEmbeds: rejectBatch?.embeds ?? [],
        wideShotEmbeds: wideBatch?.embeds ?? [],
        closeupVenueEmbeds: closeupBatch?.embeds ?? [],
        dim: catBatch.dim,
        logitScale: Number.isFinite(logitScale) && logitScale > 0 ? logitScale : 15,
        logitBias: Number.isFinite(logitBias) ? logitBias : 0,
      };
      this.logger.log(
        `Đã cache ${catBatch.embeds.length} Category + ${rejectBatch?.embeds.length ?? 0} Reject Text Embeddings (${catBatch.dim}d) cho model ${modelId}`,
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
  ): Promise<{
    categoryScores: Record<SceneCategoryKey, number>;
    rejectScores: Record<LocalRejectKey, number>;
  }> {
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

    const rSums: Record<LocalRejectKey, number> = {
      detail_object: 0,
      decoration: 0,
      has_text: 0,
    };
    const rCounts: Record<LocalRejectKey, number> = {
      detail_object: 0,
      decoration: 0,
      has_text: 0,
    };

    const calcProb = (imgData: Float32Array, invNorm: number, textVec: Float32Array, dim: number) => {
      let dot = 0;
      for (let d = 0; d < dim; d++) {
        dot += imgData[d] * invNorm * textVec[d];
      }
      if (!this.cachedTextFeatures) return dot;
      const logit =
        dot * this.cachedTextFeatures.logitScale +
        this.cachedTextFeatures.logitBias;
      return this.cachedTextFeatures.modelType === 'siglip'
        ? 1 / (1 + Math.exp(-logit))
        : dot;
    };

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
            const prob = calcProb(imgData, invNorm, this.cachedTextFeatures.embeds[i], dim);
            const cat = FLATTENED_PROMPTS[i].category;
            sums[cat] += prob;
            counts[cat] += 1;
          }

          if (
            this.cachedTextFeatures.rejectEmbeds.length ===
            REJECT_FLATTENED_PROMPTS.length
          ) {
            for (let i = 0; i < REJECT_FLATTENED_PROMPTS.length; i++) {
              const prob = calcProb(
                imgData,
                invNorm,
                this.cachedTextFeatures.rejectEmbeds[i],
                dim,
              );
              const reason = REJECT_FLATTENED_PROMPTS[i].reason;
              rSums[reason] += prob;
              rCounts[reason] += 1;
            }
          }

          const avgCat: Record<SceneCategoryKey, number> = {} as Record<
            SceneCategoryKey,
            number
          >;
          for (const c of SCENE_CATEGORIES) {
            avgCat[c.key] = counts[c.key] > 0 ? sums[c.key] / counts[c.key] : 0;
          }
          const avgReject: Record<LocalRejectKey, number> = {
            detail_object:
              rCounts.detail_object > 0
                ? rSums.detail_object / rCounts.detail_object
                : 0,
            decoration:
              rCounts.decoration > 0
                ? rSums.decoration / rCounts.decoration
                : 0,
            has_text:
              rCounts.has_text > 0 ? rSums.has_text / rCounts.has_text : 0,
          };
          return { categoryScores: avgCat, rejectScores: avgReject };
        }
      } catch {
        // Fallback sang gọi pipeline chuẩn
      }
    }

    const promptTexts = COMBINED_LOCAL_PROMPTS.map((p) => p.text);
    const results: Array<{ label: string; score: number }> = await pipe(
      rawImage,
      promptTexts,
    );
    const scoreByPrompt = new Map<string, number>();
    for (const r of results) {
      scoreByPrompt.set(r.label, r.score);
    }
    for (const slot of COMBINED_LOCAL_PROMPTS) {
      const s = scoreByPrompt.get(slot.text) ?? 0;
      if (slot.kind === 'cat') {
        const ck = slot.key as SceneCategoryKey;
        sums[ck] += s;
        counts[ck] += 1;
      } else {
        const rk = slot.key as LocalRejectKey;
        rSums[rk] += s;
        rCounts[rk] += 1;
      }
    }
    const avgCat: Record<SceneCategoryKey, number> = {} as Record<
      SceneCategoryKey,
      number
    >;
    for (const c of SCENE_CATEGORIES) {
      avgCat[c.key] = counts[c.key] > 0 ? sums[c.key] / counts[c.key] : 0;
    }
    const avgReject: Record<LocalRejectKey, number> = {
      detail_object:
        rCounts.detail_object > 0
          ? rSums.detail_object / rCounts.detail_object
          : 0,
      decoration:
        rCounts.decoration > 0 ? rSums.decoration / rCounts.decoration : 0,
      has_text: rCounts.has_text > 0 ? rSums.has_text / rCounts.has_text : 0,
    };
    return { categoryScores: avgCat, rejectScores: avgReject };
  }

  /**
   * Kiểm tra nhanh bằng sharp phát hiện dải banner viền cứng / mật độ cạnh nét chữ
   * tương phản cao đặc trưng của ảnh quảng cáo/bảng thông báo có chữ (Yanolja/OTA).
   */
  private async detectTextBannerHeuristic(filePath: string): Promise<number> {
    try {
      const { data, info } = await sharp(filePath)
        .rotate()
        .greyscale()
        .resize(320, 320, { fit: 'inside', withoutEnlargement: true })
        .raw()
        .toBuffer({ resolveWithObject: true });

      const w = info.width;
      const h = info.height;
      if (w < 64 || h < 64) return 0;

      const bandRows = Math.max(8, Math.floor(h * 0.16));
      const computeBandStats = (yStart: number, yEnd: number) => {
        let sum = 0;
        let sumSq = 0;
        let pxCount = 0;
        let sharpTransitions = 0;
        for (let y = yStart; y < yEnd; y++) {
          const rowOff = y * w;
          for (let x = 1; x < w; x++) {
            const cur = data[rowOff + x];
            const prev = data[rowOff + x - 1];
            sum += cur;
            sumSq += cur * cur;
            pxCount += 1;
            if (Math.abs(cur - prev) >= 42) {
              sharpTransitions += 1;
            }
          }
        }
        const mean = pxCount > 0 ? sum / pxCount : 0;
        const variance = pxCount > 0 ? sumSq / pxCount - mean * mean : 0;
        const edgeDensity = pxCount > 0 ? sharpTransitions / pxCount : 0;
        return { variance, edgeDensity };
      };

      const topBand = computeBandStats(0, bandRows);
      const bottomBand = computeBandStats(h - bandRows, h);

      // Phát hiện đường kẻ ngang phân tách dải banner ở top/bottom
      let strongHorizontalSeam = false;
      for (const yRow of [bandRows, h - bandRows]) {
        if (yRow <= 1 || yRow >= h - 1) continue;
        let seamDiff = 0;
        for (let x = 0; x < w; x++) {
          seamDiff += Math.abs(data[yRow * w + x] - data[(yRow - 1) * w + x]);
        }
        if (seamDiff / w >= 24) {
          strongHorizontalSeam = true;
          break;
        }
      }

      // Đếm khối 8x8 có mật độ nét cao đặc trưng chữ viết
      let textLikeBlocks = 0;
      let totalBlocks = 0;
      for (let by = 0; by + 8 <= h; by += 8) {
        for (let bx = 0; bx + 8 <= w; bx += 8) {
          totalBlocks += 1;
          let highEdges = 0;
          for (let dy = 0; dy < 8; dy++) {
            const off = (by + dy) * w + bx;
            for (let dx = 1; dx < 8; dx++) {
              if (Math.abs(data[off + dx] - data[off + dx - 1]) >= 45) {
                highEdges += 1;
              }
            }
          }
          if (highEdges >= 10 && highEdges <= 38) {
            textLikeBlocks += 1;
          }
        }
      }
      const blockRatio = totalBlocks > 0 ? textLikeBlocks / totalBlocks : 0;

      let score = 0;
      const topBannerHit =
        topBand.edgeDensity >= 0.06 &&
        topBand.edgeDensity <= 0.24 &&
        topBand.variance < 2200;
      const bottomBannerHit =
        bottomBand.edgeDensity >= 0.06 &&
        bottomBand.edgeDensity <= 0.24 &&
        bottomBand.variance < 2200;

      if (strongHorizontalSeam && (topBannerHit || bottomBannerHit)) {
        score += 0.52;
      } else if (topBannerHit || bottomBannerHit) {
        score += 0.3;
      }
      if (blockRatio >= 0.22) {
        score += 0.35;
      } else if (blockRatio >= 0.14) {
        score += 0.18;
      }

      return clamp01(score);
    } catch {
      return 0;
    }
  }

  /**
   * Offline SigLIP/CLIP helper cho WideShotVenueFilter (Naver Map / Pinterest) khi
   * không có Gemini API Key.
   */
  async scoreImageBufferForWideShot(
    buffer: Buffer,
  ): Promise<{ keep: boolean; score: number; reason: string } | null> {
    try {
      const { pipe, RawImage } = await this.ensureModelLoaded(
        'wideshot_probe',
        false,
      );
      const rawRes = await sharp(buffer)
        .rotate()
        .toColorspace('srgb')
        .flatten({ background: '#ffffff' })
        .removeAlpha()
        .resize(384, 384, { fit: 'inside', withoutEnlargement: true })
        .raw()
        .toBuffer({ resolveWithObject: true });

      const rawImg = new RawImage(
        new Uint8ClampedArray(rawRes.data),
        rawRes.info.width,
        rawRes.info.height,
        rawRes.info.channels,
      );

      if (
        this.cachedTextFeatures &&
        this.cachedTextFeatures.wideShotEmbeds.length > 0 &&
        this.cachedTextFeatures.closeupVenueEmbeds.length > 0 &&
        pipe?.processor &&
        typeof pipe?.model?.get_image_features === 'function'
      ) {
        const { pixel_values } = await pipe.processor([rawImg]);
        const imgOut = await pipe.model.get_image_features({ pixel_values });
        const imgTensor = imgOut?.image_embeds || imgOut?.pooler_output || imgOut;
        const imgData = imgTensor?.data as Float32Array | undefined;
        const dim = this.cachedTextFeatures.dim;

        if (imgData && imgData.length >= dim) {
          let normSq = 0;
          for (let d = 0; d < dim; d++) normSq += imgData[d] * imgData[d];
          const invNorm = normSq > 0 ? 1 / Math.sqrt(normSq) : 1;

          const avgEmbedList = (vecs: Float32Array[]) => {
            let sum = 0;
            for (const v of vecs) {
              let dot = 0;
              for (let d = 0; d < dim; d++) dot += imgData[d] * invNorm * v[d];
              const logit =
                dot * this.cachedTextFeatures!.logitScale +
                this.cachedTextFeatures!.logitBias;
              sum +=
                this.cachedTextFeatures!.modelType === 'siglip'
                  ? 1 / (1 + Math.exp(-logit))
                  : dot;
            }
            return vecs.length > 0 ? sum / vecs.length : 0;
          };

          const wideScore = avgEmbedList(this.cachedTextFeatures.wideShotEmbeds);
          const closeScore = avgEmbedList(
            this.cachedTextFeatures.closeupVenueEmbeds,
          );
          const keep = wideScore >= closeScore - 0.02;
          return {
            keep,
            score: Math.round(clamp01(wideScore) * 100),
            reason: keep ? 'siglip_wide' : 'siglip_closeup_reject',
          };
        }
      }

      const prompts = [...WIDE_SHOT_PROMPTS, ...CLOSEUP_VENUE_PROMPTS];
      const out: Array<{ label: string; score: number }> = await pipe(
        rawImg,
        prompts,
      );
      const wideAvg =
        out
          .filter((o) => WIDE_SHOT_PROMPTS.includes(o.label))
          .reduce((s, o) => s + o.score, 0) / WIDE_SHOT_PROMPTS.length;
      const closeAvg =
        out
          .filter((o) => CLOSEUP_VENUE_PROMPTS.includes(o.label))
          .reduce((s, o) => s + o.score, 0) / CLOSEUP_VENUE_PROMPTS.length;
      const keep = wideAvg >= closeAvg;
      return {
        keep,
        score: Math.round(clamp01(wideAvg) * 100),
        reason: keep ? 'clip_wide' : 'clip_closeup_reject',
      };
    } catch {
      return null;
    }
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
    const fileBuf = await fs.promises.readFile(filePath);
    const baseSharp = sharp(fileBuf, { failOn: 'none' })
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
    const apiWorkflowEnabled = this.aiHub
      ? this.aiHub.isWorkflowEnabled('step2_scene_classify', explicitKey)
      : this.geminiClient.hasAnyActiveKey(explicitKey);

    this.isScanning = true;
    this.activeScanId = scanId;
    this.cancelRequested = false;

    const startedAt = Date.now();
    const rootFolderName = path.basename(resolvedRoot);
    this.overnightMode?.registerActiveJob(
      `scene_${scanId}`,
      `Phân loại không gian: ${rootFolderName}`,
    );

    try {
      const imagePaths = await this.collectImageFiles(resolvedRoot);
      if (imagePaths.length === 0) {
        throw new BadRequestException(
          'Không tìm thấy file ảnh (.jpg, .jpeg, .png, .webp) nào trong thư mục này.',
        );
      }

      this.asyncJob?.startJob('scene_classifier', imagePaths.length, {
        scanId,
        rootFolderName,
        useGeminiTurbo,
        useCenterCrop,
      });

      if (useGeminiTurbo && apiWorkflowEnabled) {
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

      if (useGeminiTurbo && !apiWorkflowEnabled) {
        this.gateway.emitProgress({
          scanId,
          phase: 'loading_model',
          modelName: PRIMARY_MODEL_ID,
          processed: 0,
          total: imagePaths.length,
          percent: 5,
          imagesPerSecond: 0,
          message:
            'Công tắc Gemini API đang TẮT cho Phân loại, tự động chuyển sang AI Local Offline 0 Token...',
        });
      }

      const { pipe, modelId, RawImage } = await this.ensureModelLoaded(
        scanId,
        true,
      );
      const items: ClassifiedImageItem[] = [];
      const scanLoopStart = Date.now();
      let finishedEarly = false;

      for (let i = 0; i < imagePaths.length; i++) {
        if (this.asyncJob?.isFinishEarlyRequested('scene_classifier')) {
          finishedEarly = true;
          break;
        }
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
        const cachedDecision = this.asyncJob?.getCachedFileResult<
          Partial<ClassifiedImageItem> & { category: SceneCategoryKey }
        >('scene_classify_v1', filePath);
        if (cachedDecision && cachedDecision.category) {
          const relCached = path
            .relative(resolvedRoot, filePath)
            .split(path.sep)
            .join('/');
          const partsCached = relCached.split('/');
          const fileNameCached = partsCached[partsCached.length - 1];
          const sourceFolderCached =
            partsCached.length > 1
              ? partsCached[partsCached.length - 2]
              : rootFolderName;
          items.push({
            id: `cls_img_${i}_${Buffer.from(relCached).toString('base64url').slice(0, 16)}`,
            filePath,
            relativePath: relCached,
            fileName: fileNameCached,
            sourceFolder: sourceFolderCached,
            sizeBytes: cachedDecision.sizeBytes ?? 0,
            width: cachedDecision.width ?? 0,
            height: cachedDecision.height ?? 0,
            category: cachedDecision.category,
            confidence: cachedDecision.confidence ?? 0.9,
            runnerUpCategory: cachedDecision.runnerUpCategory ?? 'other',
            runnerUpConfidence: cachedDecision.runnerUpConfidence ?? 0.1,
            needsReview: Boolean(cachedDecision.needsReview),
            isJunk: Boolean(cachedDecision.isRejected),
            isRejected: Boolean(cachedDecision.isRejected),
            rejectReason: cachedDecision.rejectReason,
            engine: cachedDecision.engine ?? 'local',
            previewUrl: `/api/image-tools/thumb?path=${encodeURIComponent(filePath)}&w=280`,
          });
          if ((i + 1) % 10 === 0 || i + 1 === imagePaths.length) {
            this.asyncJob?.updateCheckpoint('scene_classifier', i + 1, {
              processed: i + 1,
              total: imagePaths.length,
              itemsCount: items.length,
            });
          }
          continue;
        }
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

          const fullRes = await this.scoreRawImage(pipe, prepared.fullImage);
          const centerRes = prepared.centerImage
            ? await this.scoreRawImage(pipe, prepared.centerImage)
            : null;
          const textHeuristic = await this.detectTextBannerHeuristic(filePath);

          const baseDecision = resolveSceneDecision({
            fullCategoryScores: fullRes.categoryScores,
            centerCategoryScores: centerRes?.categoryScores ?? null,
            sourceFolder,
          });
          const rejectRes = resolveLocalRejectDecision({
            fullCategoryScores: fullRes.categoryScores,
            fullRejectScores: fullRes.rejectScores,
            centerRejectScores: centerRes?.rejectScores ?? null,
            textHeuristicScore: textHeuristic,
            predictedCategory: baseDecision.category,
          });
          decision = {
            ...baseDecision,
            isRejected: rejectRes.isRejected,
            rejectReason: rejectRes.rejectReason,
          };
        } catch (err) {
          this.logger.warn(
            `Lỗi phân tích ảnh ${fileName}: ${
              err instanceof Error ? err.message : String(err)
            }`,
          );
        }

        const classifiedItem: ClassifiedImageItem = {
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
          needsReview: decision.needsReview || Boolean(decision.isRejected),
          isJunk: Boolean(decision.isRejected),
          isRejected: Boolean(decision.isRejected),
          rejectReason: decision.rejectReason,
          engine: 'local',
          previewUrl: `/api/image-tools/thumb?path=${encodeURIComponent(filePath)}&w=280`,
        };
        items.push(classifiedItem);
        this.asyncJob?.setCachedFileResult(
          'scene_classify_v1',
          filePath,
          classifiedItem,
        );
        if ((i + 1) % 10 === 0 || i + 1 === imagePaths.length) {
          this.asyncJob?.updateCheckpoint('scene_classifier', i + 1, {
            processed: i + 1,
            total: imagePaths.length,
            itemsCount: items.length,
          });
        }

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
        await this.overnightMode?.maybeFlushMemory(i + 1);
      }

      let usedGeminiFallback = false;
      const wantsGeminiFallback =
        req.useGeminiFallback !== undefined
          ? req.useGeminiFallback
          : req.geminiApiKey !== undefined ||
            Boolean(this.aiHub) ||
            this.geminiClient.hasAnyActiveKey();
      if (
        wantsGeminiFallback &&
        apiWorkflowEnabled &&
        (this.aiHub || this.geminiClient.hasAnyActiveKey(explicitKey || geminiApiKey))
      ) {
        const hardItems = items.filter((it) => it.needsReview);
        if (hardItems.length > 0) {
          usedGeminiFallback = await this.refineHardItemsWithGemini(
            scanId,
            modelId,
            hardItems,
            explicitKey || geminiApiKey,
          );
        }
      }

      const countsByCategory = this.computeCounts(items);
      const rejectCounts = this.computeRejectCounts(items);
      const needsReviewCount = items.filter((it) => it.needsReview).length;
      const junkCount = rejectCounts.total;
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
        message: `Hoàn tất phân loại ${items.length} ảnh (${rejectCounts.total} ảnh lọc bỏ: đồ vật ${rejectCounts.detail_object} • trang trí ${rejectCounts.decoration} • có chữ ${rejectCounts.has_text}).`,
      });

      this.activityLog?.record({
        step: 'step2',
        toolName: 'Phân loại Không gian & OTA',
        targetName: rootFolderName,
        inputSummary: `${items.length} ảnh • ${usedGeminiFallback ? 'Local AI + Gemini' : 'Local AI'}`,
        outputDir: resolvedRoot,
        statsText: `${items.length} ảnh • Lọc bỏ ${rejectCounts.total} (vật:${rejectCounts.detail_object}, decor:${rejectCounts.decoration}, chữ:${rejectCounts.has_text})`,
        durationSec: durationMs / 1000,
        status: 'success',
      });

      const scanResp: SceneClassifyScanResponse = {
        scanId,
        rootDirPath: resolvedRoot,
        rootFolderName,
        modelUsed: modelId,
        usedCenterCrop: useCenterCrop,
        usedGeminiFallback,
        usedGeminiTurbo: false,
        junkCount,
        rejectedCount: rejectCounts.total,
        rejectCounts,
        totalScanned: items.length,
        needsReviewCount,
        durationMs,
        countsByCategory,
        items,
      };
      this.asyncJob?.completeJob(
        'scene_classifier',
        scanResp,
        items.length,
        finishedEarly ? 'finished_early' : 'completed',
      );
      return scanResp;
    } catch (err) {
      this.asyncJob?.failJob(
        'scene_classifier',
        err instanceof Error ? err.message : String(err),
      );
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
      this.overnightMode?.unregisterActiveJob(`scene_${scanId}`);
      this.isScanning = false;
      this.activeScanId = '';
      this.cancelRequested = false;
    }
  }

  /**
   * ⚡ Lọc nhanh bằng Gemini Turbo (Token Diet + Multi-Model Router):
   * - Bỏ qua model ONNX CPU, nén 320px JPEG q68 mozjpeg trên RAM (~10-14KB/ảnh)
   * - Đóng gói 16 ảnh / request, xoay vòng đa model Tầng 1 -> Tầng 2, concurrency = 3
   * - Tự đánh dấu ảnh rác/quảng cáo (j=1) & fallback riêng từng lô lỗi sang Local AI
   */
  private async compressForGemini(
    filePath: string,
    maxPx = 320,
    quality = 68,
  ): Promise<{
    width: number;
    height: number;
    jpegBuffer: Buffer;
  }> {
    const meta = await sharp(filePath).metadata();
    const swapped = (meta.orientation ?? 1) >= 5;
    const width = (swapped ? meta.height : meta.width) || 0;
    const height = (swapped ? meta.width : meta.height) || 0;
    const jpegBuffer = await sharp(filePath)
      .rotate()
      .toColorspace('srgb')
      .flatten({ background: '#ffffff' })
      .removeAlpha()
      .resize(maxPx, maxPx, { fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality, mozjpeg: true })
      .toBuffer();
    return { width, height, jpegBuffer };
  }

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

    if (!this.geminiClient.hasAnyActiveKey(geminiApiKey)) {
      throw new BadRequestException(
        'Chưa có API Key Gemini nào được kích hoạt trong Pool 6 Keys hoặc ô nhập để chạy chế độ Gemini Turbo.',
      );
    }

    const total = imagePaths.length;
    const deepProfile = this.overnightMode?.getDeepProfile();
    const isOvernight = Boolean(deepProfile?.enabled);
    const batchSize = isOvernight ? deepProfile!.sceneBatchSize : 16;
    const concurrency = isOvernight ? deepProfile!.geminiConcurrency : 3;
    const resizePx = isOvernight ? deepProfile!.sceneResizePx : 320;
    const jpegQ = isOvernight ? deepProfile!.sceneJpegQuality : 68;
    const batches: Array<{ startIdx: number; paths: string[] }> = [];
    for (let i = 0; i < total; i += batchSize) {
      batches.push({ startIdx: i, paths: imagePaths.slice(i, i + batchSize) });
    }

    const resultsByIdx = new Array<ClassifiedImageItem>(total);
    const primaryModelByIdx = new Array<string>(total);
    let processedCount = 0;
    let congestionSwitchCount = 0;
    const usedShortLabels = new Set<string>();
    const loopStart = Date.now();

    const buildRotatingLabel = (): string =>
      usedShortLabels.size > 0
        ? `Gemini Router (${Array.from(usedShortLabels).join(', ')})`
        : 'Gemini Multi-Model Router';

    this.gateway.emitProgress({
      scanId,
      phase: 'scanning',
      modelName: buildRotatingLabel(),
      activeModels: [],
      congestionCount: 0,
      processed: 0,
      total,
      percent: 0,
      imagesPerSecond: 0,
      message: `⚡ Đang khởi chạy Gemini Turbo (${total} ảnh • ${batches.length} lô × 16 ảnh • Xoay vòng đa model)...`,
    });

    const processBatch = async (batch: { startIdx: number; paths: string[] }) => {
      if (
        this.cancelRequested ||
        this.asyncJob?.isFinishEarlyRequested('scene_classifier')
      ) {
        return;
      }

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
          const compressed = await this.compressForGemini(
            filePath,
            resizePx,
            jpegQ,
          );
          width = compressed.width;
          height = compressed.height;
          jpegBuffer = compressed.jpegBuffer;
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

      let parsedMap = new Map<number, CompactDecodedRow>();
      let batchModelId = '';

      if (validForGemini.length > 0) {
        const parts: unknown[] = [
          { text: buildUltraCompactPrompt(preparedEntries.length) },
        ];
        for (const { entry, localIdx } of validForGemini) {
          parts.push({ text: `[${localIdx}]` });
          parts.push({
            inlineData: {
              mimeType: 'image/jpeg',
              data: entry.jpegBuffer!.toString('base64'),
            },
          });
        }

        try {
          const resp = this.aiHub
            ? await this.aiHub.generateJsonForWorkflow(
                'step2_scene_classify',
                parts,
                {
                  profile: 'vision_bulk',
                  apiKey: geminiApiKey || undefined,
                  timeoutMs: 18_000,
                  maxAttempts: 12,
                  temperature: 0,
                  maxOutputTokens: 600,
                  disableThinking: true,
                  onCongestion: () => {
                    congestionSwitchCount += 1;
                  },
                },
              )
            : await this.geminiClient.generateJsonContent(parts, {
                apiKey: geminiApiKey || undefined,
                timeoutMs: 18_000,
                maxAttempts: 12,
                temperature: 0,
                maxOutputTokens: 600,
                disableThinking: true,
                onCongestion: () => {
                  congestionSwitchCount += 1;
                },
              });
          usedShortLabels.add(resp.shortLabel || resp.model);
          batchModelId = resp.model;
          parsedMap = decodeCompactGeminiRows(resp.json, preparedEntries.length);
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
          primaryModelByIdx[entry.globalIdx] = batchModelId;
          const runnerUp: SceneCategoryKey =
            geminiHit.cat === 'other' ? 'public_areas' : 'other';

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
              geminiHit.isRejected ||
              geminiHit.cat === 'other' ||
              geminiHit.conf < 0.6,
            refinedByGemini: true,
            isJunk: geminiHit.isRejected,
            isRejected: geminiHit.isRejected,
            rejectReason: geminiHit.rejectReason,
            engine: 'gemini_turbo',
            previewUrl: `/api/image-tools/thumb?path=${encodeURIComponent(entry.filePath)}&w=280`,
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
            const { pipe, RawImage } = await this.ensureModelLoaded(
              scanId,
              false,
            );
            const prep = await this.prepareDualCropRawImages(
              entry.filePath,
              RawImage,
              useCenterCrop,
            );
            const [fullRes, centerRes, textHeuristic] = await Promise.all([
              this.scoreRawImage(pipe, prep.fullImage),
              prep.centerImage
                ? this.scoreRawImage(pipe, prep.centerImage)
                : Promise.resolve(null),
              this.detectTextBannerHeuristic(entry.filePath),
            ]);
            const baseDecision = resolveSceneDecision({
              fullCategoryScores: fullRes.categoryScores,
              centerCategoryScores: centerRes?.categoryScores ?? null,
              sourceFolder: entry.sourceFolder,
            });
            const rejectRes = resolveLocalRejectDecision({
              fullCategoryScores: fullRes.categoryScores,
              fullRejectScores: fullRes.rejectScores,
              centerRejectScores: centerRes?.rejectScores ?? null,
              textHeuristicScore: textHeuristic,
              predictedCategory: baseDecision.category,
            });
            decision = {
              ...baseDecision,
              isRejected: rejectRes.isRejected,
              rejectReason: rejectRes.rejectReason,
            };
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
            needsReview: decision.needsReview || Boolean(decision.isRejected),
            isJunk: Boolean(decision.isRejected),
            isRejected: Boolean(decision.isRejected),
            rejectReason: decision.rejectReason,
            engine: 'local',
            previewUrl: `/api/image-tools/thumb?path=${encodeURIComponent(entry.filePath)}&w=280`,
          };
        }

        processedCount += 1;
        await this.overnightMode?.maybeFlushMemory(processedCount);
        const elapsedSec = Math.max(0.1, (Date.now() - loopStart) / 1000);
        const speed = Number((processedCount / elapsedSec).toFixed(1));
        // Dual-Model Consensus trong Chế độ Chạy Kỹ Xuyên Đêm:
    // Kiểm chứng chéo bằng Model thứ 2 độc lập cho ảnh độ tự tin < 0.90 hoặc nghi vấn rác/chữ/decor
    if (
      isOvernight &&
      deepProfile?.dualModelConsensus &&
      !this.cancelRequested &&
      (this.aiHub || this.geminiClient.hasAnyActiveKey(geminiApiKey))
    ) {
      const suspectIndices: number[] = [];
      for (let idx = 0; idx < resultsByIdx.length; idx++) {
        const it = resultsByIdx[idx];
        if (!it) continue;
        if (
          it.confidence < deepProfile.dualModelConfidenceThreshold ||
          it.isRejected ||
          Boolean(it.rejectReason) ||
          it.category === 'other'
        ) {
          suspectIndices.push(idx);
        }
      }

      if (suspectIndices.length > 0) {
        this.gateway.emitProgress({
          scanId,
          phase: 'gemini_refining',
          modelName: buildRotatingLabel(),
          activeModels: Array.from(usedShortLabels),
          congestionCount: congestionSwitchCount,
          processed: total,
          total,
          percent: 98,
          imagesPerSecond: 0,
          message: `🔎 [Xuyên Đêm • Dual-Model Consensus] Đang kiểm chứng chéo ${suspectIndices.length} ảnh nghi vấn/confidence <90% bằng Model #2 @ 640px...`,
        });

        for (let i = 0; i < suspectIndices.length; i += 3) {
          if (this.cancelRequested) break;
          const chunkIndices = suspectIndices.slice(i, i + 3);
          const excludeSet = new Set<string>();
          const buffers: Array<{ globalIdx: number; jpegBuffer: Buffer }> = [];
          for (const gIdx of chunkIndices) {
            const it = resultsByIdx[gIdx];
            if (!it) continue;
            if (primaryModelByIdx[gIdx]) excludeSet.add(primaryModelByIdx[gIdx]);
            try {
              const comp = await this.compressForGemini(it.filePath, 640, 85);
              buffers.push({ globalIdx: gIdx, jpegBuffer: comp.jpegBuffer });
            } catch {
              // ignore
            }
          }
          if (buffers.length === 0) continue;

          const cParts: unknown[] = [
            { text: buildUltraCompactPrompt(buffers.length) },
          ];
          buffers.forEach((b, lIdx) => {
            cParts.push({ text: `[${lIdx}]` });
            cParts.push({
              inlineData: {
                mimeType: 'image/jpeg',
                data: b.jpegBuffer.toString('base64'),
              },
            });
          });

          try {
            const resp2 = this.aiHub
              ? await this.aiHub.generateJsonForWorkflow(
                  'step2_scene_classify',
                  cParts,
                  {
                    profile: 'vision_precision',
                    preferTier: 2,
                    excludeModels: Array.from(excludeSet),
                    apiKey: geminiApiKey || undefined,
                    timeoutMs: 25_000,
                    maxAttempts: 10,
                    temperature: 0,
                    maxOutputTokens: 600,
                    disableThinking: true,
                  },
                )
              : await this.geminiClient.generateJsonContent(cParts, {
                  preferTier: 2,
                  excludeModels: Array.from(excludeSet),
                  apiKey: geminiApiKey || undefined,
                  timeoutMs: 25_000,
                  maxAttempts: 10,
                  temperature: 0,
                  maxOutputTokens: 600,
                  disableThinking: true,
                });
            usedShortLabels.add(`${resp2.shortLabel || resp2.model}(V2)`);
            const map2 = decodeCompactGeminiRows(resp2.json, buffers.length);
            buffers.forEach((b, lIdx) => {
              const hit2 = map2.get(lIdx);
              const target = resultsByIdx[b.globalIdx];
              if (!hit2 || !target) return;
              // Đồng thuận 2 model:
              // - Nếu Model 1 & Model 2 đồng ý loại hoặc giữ -> tăng confidence & đồng bộ category
              // - Nếu Model 1 loại nhầm (conf < 0.85) nhưng Model 2 chấm phòng sạch rõ ràng (conf >= 0.85) -> cứu ảnh lại & đánh dấu needsReview
              if (target.isRejected && !hit2.isRejected && hit2.conf >= 0.85) {
                target.isRejected = false;
                target.isJunk = false;
                target.rejectReason = undefined;
                target.category = hit2.cat;
                target.confidence = Number(((target.confidence + hit2.conf) / 2).toFixed(4));
                target.needsReview = true;
                target.engine = 'local_plus_gemini';
              } else if (!target.isRejected && hit2.isRejected && hit2.conf >= 0.88) {
                target.isRejected = true;
                target.isJunk = true;
                target.rejectReason = hit2.rejectReason;
                target.needsReview = true;
                target.engine = 'local_plus_gemini';
              } else if (!target.isRejected && !hit2.isRejected && hit2.conf > target.confidence) {
                target.category = hit2.cat;
                target.confidence = Number(((target.confidence + hit2.conf) / 2).toFixed(4));
              }
            });
          } catch (err2) {
            this.logger.debug(
              `Dual-Model Consensus batch skipped: ${
                err2 instanceof Error ? err2.message : String(err2)
              }`,
            );
          }
          await this.overnightMode?.maybeFlushMemory(i + 1);
        }
      }
    }

    const activeList = Array.from(usedShortLabels);
        const rotatingText =
          activeList.length > 0 ? activeList.join(', ') : 'Đang phân bổ';

        this.gateway.emitProgress({
          scanId,
          phase: 'scanning',
          modelName: buildRotatingLabel(),
          activeModels: activeList,
          congestionCount: congestionSwitchCount,
          processed: processedCount,
          total,
          percent: Math.round((processedCount / total) * 100),
          imagesPerSecond: speed,
          currentFileName: entry.fileName,
          message: `⚡ Đang lọc Gemini Turbo: ${processedCount}/${total} ảnh • Xoay vòng: ${rotatingText} (${congestionSwitchCount} lỗi nghẽn)`,
        });
      }
    };

    let nextBatchCursor = 0;
    const workers = Array.from(
      { length: Math.min(concurrency, batches.length) },
      async () => {
        while (true) {
          if (
            this.cancelRequested ||
            this.asyncJob?.isFinishEarlyRequested('scene_classifier')
          ) {
            return;
          }
          const idx = nextBatchCursor++;
          if (idx >= batches.length) return;
          await processBatch(batches[idx]);
          this.asyncJob?.updateCheckpoint(
            'scene_classifier',
            processedCount,
            {
              processed: processedCount,
              total,
              itemsCount: resultsByIdx.filter(Boolean).length,
            },
          );
        }
      },
    );
    await Promise.all(workers);

    // Dual-Model Consensus trong Chế độ Chạy Kỹ Xuyên Đêm:
    // Kiểm chứng chéo bằng Model thứ 2 độc lập cho ảnh độ tự tin < 0.90 hoặc nghi vấn rác/chữ/decor
    if (
      isOvernight &&
      deepProfile?.dualModelConsensus &&
      !this.cancelRequested &&
      (this.aiHub || this.geminiClient.hasAnyActiveKey(geminiApiKey))
    ) {
      const suspectIndices: number[] = [];
      for (let idx = 0; idx < resultsByIdx.length; idx++) {
        const it = resultsByIdx[idx];
        if (!it) continue;
        if (
          it.confidence < deepProfile.dualModelConfidenceThreshold ||
          it.isRejected ||
          Boolean(it.rejectReason) ||
          it.category === 'other'
        ) {
          suspectIndices.push(idx);
        }
      }

      if (suspectIndices.length > 0) {
        this.gateway.emitProgress({
          scanId,
          phase: 'gemini_refining',
          modelName: buildRotatingLabel(),
          activeModels: Array.from(usedShortLabels),
          congestionCount: congestionSwitchCount,
          processed: total,
          total,
          percent: 98,
          imagesPerSecond: 0,
          message: `🔎 [Xuyên Đêm • Dual-Model Consensus] Đang kiểm chứng chéo ${suspectIndices.length} ảnh nghi vấn/confidence <90% bằng Model #2 @ 640px...`,
        });

        for (let i = 0; i < suspectIndices.length; i += 3) {
          if (this.cancelRequested) break;
          const chunkIndices = suspectIndices.slice(i, i + 3);
          const excludeSet = new Set<string>();
          const buffers: Array<{ globalIdx: number; jpegBuffer: Buffer }> = [];
          for (const gIdx of chunkIndices) {
            const it = resultsByIdx[gIdx];
            if (!it) continue;
            if (primaryModelByIdx[gIdx]) excludeSet.add(primaryModelByIdx[gIdx]);
            try {
              const comp = await this.compressForGemini(it.filePath, 640, 85);
              buffers.push({ globalIdx: gIdx, jpegBuffer: comp.jpegBuffer });
            } catch {
              // ignore
            }
          }
          if (buffers.length === 0) continue;

          const cParts: unknown[] = [
            { text: buildUltraCompactPrompt(buffers.length) },
          ];
          buffers.forEach((b, lIdx) => {
            cParts.push({ text: `[${lIdx}]` });
            cParts.push({
              inlineData: {
                mimeType: 'image/jpeg',
                data: b.jpegBuffer.toString('base64'),
              },
            });
          });

          try {
            const resp2 = this.aiHub
              ? await this.aiHub.generateJsonForWorkflow(
                  'step2_scene_classify',
                  cParts,
                  {
                    profile: 'vision_precision',
                    preferTier: 2,
                    excludeModels: Array.from(excludeSet),
                    apiKey: geminiApiKey || undefined,
                    timeoutMs: 25_000,
                    maxAttempts: 10,
                    temperature: 0,
                    maxOutputTokens: 600,
                    disableThinking: true,
                  },
                )
              : await this.geminiClient.generateJsonContent(cParts, {
                  preferTier: 2,
                  excludeModels: Array.from(excludeSet),
                  apiKey: geminiApiKey || undefined,
                  timeoutMs: 25_000,
                  maxAttempts: 10,
                  temperature: 0,
                  maxOutputTokens: 600,
                  disableThinking: true,
                });
            usedShortLabels.add(`${resp2.shortLabel || resp2.model}(V2)`);
            const map2 = decodeCompactGeminiRows(resp2.json, buffers.length);
            buffers.forEach((b, lIdx) => {
              const hit2 = map2.get(lIdx);
              const target = resultsByIdx[b.globalIdx];
              if (!hit2 || !target) return;
              // Đồng thuận 2 model:
              // - Nếu Model 1 & Model 2 đồng ý loại hoặc giữ -> tăng confidence & đồng bộ category
              // - Nếu Model 1 loại nhầm (conf < 0.85) nhưng Model 2 chấm phòng sạch rõ ràng (conf >= 0.85) -> cứu ảnh lại & đánh dấu needsReview
              if (target.isRejected && !hit2.isRejected && hit2.conf >= 0.85) {
                target.isRejected = false;
                target.isJunk = false;
                target.rejectReason = undefined;
                target.category = hit2.cat;
                target.confidence = Number(((target.confidence + hit2.conf) / 2).toFixed(4));
                target.needsReview = true;
                target.engine = 'local_plus_gemini';
              } else if (!target.isRejected && hit2.isRejected && hit2.conf >= 0.88) {
                target.isRejected = true;
                target.isJunk = true;
                target.rejectReason = hit2.rejectReason;
                target.needsReview = true;
                target.engine = 'local_plus_gemini';
              } else if (!target.isRejected && !hit2.isRejected && hit2.conf > target.confidence) {
                target.category = hit2.cat;
                target.confidence = Number(((target.confidence + hit2.conf) / 2).toFixed(4));
              }
            });
          } catch (err2) {
            this.logger.debug(
              `Dual-Model Consensus batch skipped: ${
                err2 instanceof Error ? err2.message : String(err2)
              }`,
            );
          }
          await this.overnightMode?.maybeFlushMemory(i + 1);
        }
      }
    }

    const activeList = Array.from(usedShortLabels);
    const rotatingSummary =
      activeList.length > 0 ? activeList.join(', ') : 'Local AI Fallback';
    const finalModelLabel = buildRotatingLabel();

    if (this.cancelRequested) {
      this.gateway.emitProgress({
        scanId,
        phase: 'cancelled',
        modelName: finalModelLabel,
        activeModels: activeList,
        congestionCount: congestionSwitchCount,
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
    const rejectCounts = this.computeRejectCounts(items);
    const needsReviewCount = items.filter((it) => it.needsReview).length;
    const junkCount = rejectCounts.total;
    const durationMs = Date.now() - startedAt;
    const finalSpeed = Number(
      (items.length / Math.max(0.1, durationMs / 1000)).toFixed(1),
    );

    this.gateway.emitProgress({
      scanId,
      phase: 'completed',
      modelName: finalModelLabel,
      activeModels: activeList,
      congestionCount: congestionSwitchCount,
      processed: items.length,
      total: items.length,
      percent: 100,
      imagesPerSecond: finalSpeed,
      message: `⚡ Hoàn tất Gemini Turbo: ${items.length} ảnh (~${finalSpeed} ảnh/giây • Lọc bỏ ${rejectCounts.total}: đồ vật ${rejectCounts.detail_object}, trang trí ${rejectCounts.decoration}, có chữ ${rejectCounts.has_text})`,
    });

    this.activityLog?.record({
      step: 'step2',
      toolName: 'Phân loại Gemini Turbo',
      targetName: rootFolderName,
      inputSummary: `${items.length} ảnh • Xoay vòng: ${rotatingSummary}`,
      outputDir: resolvedRoot,
      statsText: `${items.length} ảnh • Lọc bỏ ${rejectCounts.total} (vật:${rejectCounts.detail_object}, decor:${rejectCounts.decoration}, chữ:${rejectCounts.has_text}) • ${(durationMs / 1000).toFixed(1)}s`,
      durationSec: durationMs / 1000,
      status: 'success',
    });

    const turboFinishedEarly = Boolean(
      this.asyncJob?.isFinishEarlyRequested('scene_classifier'),
    );
    const turboResp: SceneClassifyScanResponse = {
      scanId,
      rootDirPath: resolvedRoot,
      rootFolderName,
      modelUsed: finalModelLabel,
      usedCenterCrop: useCenterCrop,
      usedGeminiFallback: true,
      usedGeminiTurbo: true,
      junkCount,
      rejectedCount: rejectCounts.total,
      rejectCounts,
      totalScanned: items.length,
      needsReviewCount,
      durationMs,
      countsByCategory,
      items,
    };
    this.asyncJob?.completeJob(
      'scene_classifier',
      turboResp,
      items.length,
      turboFinishedEarly ? 'finished_early' : 'completed',
    );
    return turboResp;
  }

  private async refineHardItemsWithGemini(
    scanId: string,
    modelId: string,
    hardItems: ClassifiedImageItem[],
    apiKey: string,
  ): Promise<boolean> {
    let refinedAny = false;
    const batchSize = 12;

    for (let i = 0; i < hardItems.length; i += batchSize) {
      if (this.cancelRequested) break;
      const slice = hardItems.slice(i, i + batchSize);

      this.gateway.emitProgress({
        scanId,
        phase: 'gemini_refining',
        modelName: `${modelId} + Gemini Router`,
        processed: Math.min(i + slice.length, hardItems.length),
        total: hardItems.length,
        percent: Math.round(
          (Math.min(i + slice.length, hardItems.length) / hardItems.length) *
            100,
        ),
        imagesPerSecond: 0,
        message: `Gemini Router đang kiểm tra lại ${Math.min(i + slice.length, hardItems.length)}/${hardItems.length} ảnh khó...`,
      });

      try {
        const parts: unknown[] = [{ text: buildUltraCompactPrompt(slice.length) }];

        for (let j = 0; j < slice.length; j++) {
          const item = slice[j];
          const { jpegBuffer } = await this.compressForGemini(item.filePath);
          parts.push({ text: `[${j}]` });
          parts.push({
            inlineData: {
              mimeType: 'image/jpeg',
              data: jpegBuffer.toString('base64'),
            },
          });
        }

        const resp = this.aiHub
          ? await this.aiHub.generateJsonForWorkflow(
              'step2_scene_classify',
              parts,
              {
                profile: 'vision_bulk',
                apiKey: apiKey || undefined,
                timeoutMs: 18_000,
                maxAttempts: 12,
                temperature: 0,
                maxOutputTokens: 600,
                disableThinking: true,
              },
            )
          : await this.geminiClient.generateJsonContent(parts, {
              apiKey: apiKey || undefined,
              timeoutMs: 18_000,
              maxAttempts: 12,
              temperature: 0,
              maxOutputTokens: 600,
              disableThinking: true,
            });

        const parsedMap = decodeCompactGeminiRows(resp.json, slice.length);
        for (const [idx, hit] of parsedMap.entries()) {
          const target = slice[idx];
          if (!target) continue;
          if (target.category !== hit.cat) {
            target.runnerUpCategory = target.category;
            target.runnerUpConfidence = target.confidence;
          }
          target.category = hit.cat;
          target.confidence = Number(hit.conf.toFixed(4));
          target.refinedByGemini = true;
          target.isJunk = hit.isRejected;
          target.isRejected = hit.isRejected;
          target.rejectReason = hit.rejectReason;
          target.engine = 'local_plus_gemini';
          target.needsReview =
            hit.isRejected || hit.cat === 'other' || hit.conf < 0.6;
          refinedAny = true;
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

  private computeRejectCounts(items: ClassifiedImageItem[]): SceneRejectCounts {
    const counts: SceneRejectCounts = {
      total: 0,
      detail_object: 0,
      decoration: 0,
      has_text: 0,
      junk_other: 0,
    };
    for (const it of items) {
      if (it.isRejected || it.isJunk) {
        counts.total += 1;
        const reason = it.rejectReason || 'junk_other';
        counts[reason] = (counts[reason] || 0) + 1;
      }
    }
    return counts;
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
    const createdDirs = new Set<string>();
    const folderCounts: Record<string, number> = {};
    const copyJobs: Array<{
      resolvedSrc: string;
      destPath: string;
      relSubFolder: string;
    }> = [];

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
      if (!createdDirs.has(targetSubDir)) {
        await fs.promises.mkdir(targetSubDir, { recursive: true });
        createdDirs.add(targetSubDir);
      }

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
      copyJobs.push({ resolvedSrc, destPath, relSubFolder });
    }

    await runInBatches(copyJobs, 50, 6, async (job) => {
      if (operationMode === 'move') {
        try {
          await fs.promises.rename(job.resolvedSrc, job.destPath);
        } catch {
          await fs.promises.copyFile(job.resolvedSrc, job.destPath);
          await fs.promises.unlink(job.resolvedSrc);
        }
      } else {
        await fs.promises.copyFile(job.resolvedSrc, job.destPath);
      }

      totalProcessed += 1;
      folderCounts[job.relSubFolder] =
        (folderCounts[job.relSubFolder] || 0) + 1;
    });

    if (totalProcessed === 0) {
      throw new BadRequestException(
        'Không có file ảnh hợp lệ nào tồn tại trên ổ cứng để xuất.',
      );
    }

    const rejStats = req.filteredOutStats;
    const rejText =
      rejStats && rejStats.total > 0
        ? ` • Đã lọc bỏ ${rejStats.total} (vật:${rejStats.detail_object}, decor:${rejStats.decoration}, chữ:${rejStats.has_text})`
        : '';

    this.activityLog?.record({
      step: 'step2',
      toolName: 'Xuất phân loại OTA',
      targetName: rootFolderName,
      inputSummary: `${structureMode === 'flat_space' ? 'Thư mục phẳng' : 'Cây OTA'} (${operationMode})`,
      outputDir,
      statsText: `${totalProcessed} ảnh sạch vào ${Object.keys(folderCounts).length} thư mục${rejText}`,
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

  async executeClassificationDual(
    req: SceneClassifyApplyRequest & {
      mode: FolderOutputMode;
      zipFileName?: string;
    },
    res?: import('express').Response,
  ) {
    const resolvedRoot = this.resolveDirectoryPath(req.rootDirPath);
    if (!Array.isArray(req.items) || req.items.length === 0) {
      throw new BadRequestException(
        'Chưa có ảnh nào trong danh sách để phân loại và xuất kết quả.',
      );
    }

    const structureMode =
      req.structureMode === 'flat_space' ? 'flat_space' : 'ota_tree';
    const keepRoomFolderPrefix = req.keepRoomFolderPrefix ?? true;
    const rootFolderName = path.basename(resolvedRoot);

    const seqBySubDir = new Map<string, number>();
    const reservedBySubDir = new Map<string, Set<string>>();
    const folderCounts: Record<string, number> = {};
    const planned: Array<{
      resolvedSrc: string;
      targetRelPath: string;
      relSubFolder: string;
    }> = [];
    let skippedMissing = 0;

    for (const item of req.items) {
      const resolvedSrc = path.resolve(item.filePath || '');
      const rootWithSep = resolvedRoot.endsWith(path.sep)
        ? resolvedRoot
        : resolvedRoot + path.sep;
      const isInside =
        process.platform === 'win32'
          ? resolvedSrc.toLowerCase().startsWith(rootWithSep.toLowerCase())
          : resolvedSrc.startsWith(rootWithSep);
      if (!isInside || !fs.existsSync(resolvedSrc)) {
        skippedMissing += 1;
        continue;
      }

      const catMeta =
        SCENE_CATEGORY_MAP[item.category] || SCENE_CATEGORY_MAP.other;
      const relSubFolder =
        structureMode === 'flat_space'
          ? catMeta.flatFolderPath
          : catMeta.otaFolderPath;

      if (!seqBySubDir.has(relSubFolder)) {
        seqBySubDir.set(relSubFolder, 1);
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
      while (reservedSet.has(fileName.toLowerCase())) {
        seq += 1;
        fileName = `${basePrefix}_${String(seq).padStart(3, '0')}${ext}`;
      }
      reservedSet.add(fileName.toLowerCase());
      seqBySubDir.set(relSubFolder, seq + 1);

      const targetRelPath = `${relSubFolder}/${fileName}`;
      planned.push({ resolvedSrc, targetRelPath, relSubFolder });
      folderCounts[relSubFolder] = (folderCounts[relSubFolder] || 0) + 1;
    }

    if (planned.length === 0) {
      throw new BadRequestException(
        'Không có ảnh hợp lệ nào trên ổ cứng để xử lý phân loại.',
      );
    }

    if (req.mode === 'zip') {
      if (!this.zipStreamer || !res) {
        throw new BadRequestException('Dịch vụ xuất .ZIP chưa sẵn sàng.');
      }
      const virtualEntries: VirtualTreeEntry[] = planned.map((p) => ({
        archiveRelativePath: `${rootFolderName}/${p.targetRelPath}`,
        sourcePath: p.resolvedSrc,
        transform: 'none',
      }));
      const zipName =
        req.zipFileName || `${rootFolderName}_Classified.zip`;
      return this.zipStreamer.streamVirtualEntriesToResponse(
        res,
        virtualEntries,
        zipName,
      );
    }

    if (!this.folderOps) {
      throw new BadRequestException('Dịch vụ thao tác thư mục gốc chưa sẵn sàng.');
    }

    const restructureEntries: RestructureEntryInput[] = planned.map((p) => ({
      sourceAbsolutePath: p.resolvedSrc,
      targetRelativePath: p.targetRelPath,
    }));

    const inPlaceRes = await this.folderOps.restructureTreeInPlace(
      resolvedRoot,
      restructureEntries,
      {
        deleteUnlistedFiles: true,
        toolName: 'Phân loại & lọc rác trực tiếp thư mục gốc',
      },
    );

    this.activityLog?.record({
      step: 'step2',
      toolName: 'Phân loại trực tiếp thư mục gốc',
      targetName: rootFolderName,
      inputSummary: structureMode === 'flat_space' ? 'Thư mục phẳng' : 'Cây OTA',
      outputDir: resolvedRoot,
      statsText: `${inPlaceRes.processedCount} ảnh sạch, xóa ${inPlaceRes.deletedCount} ảnh loại bỏ, snapshot ${inPlaceRes.snapshotId}`,
      durationSec: 0,
      status: 'success',
    });

    return {
      success: true,
      mode: 'inplace' as const,
      snapshotId: inPlaceRes.snapshotId,
      outputDir: resolvedRoot,
      structureMode,
      operationMode: 'move' as const,
      totalProcessed: inPlaceRes.processedCount,
      deletedJunkCount: inPlaceRes.deletedCount,
      removedEmptyDirs: inPlaceRes.removedEmptyDirs,
      skippedMissing,
      folderCounts,
      message: inPlaceRes.message,
    };
  }
}
