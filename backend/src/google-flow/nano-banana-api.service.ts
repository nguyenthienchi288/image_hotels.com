import {
  BadRequestException,
  Injectable,
  Logger,
  Optional,
} from '@nestjs/common';
import axios from 'axios';
import * as fs from 'fs';
import * as path from 'path';
import sharp from 'sharp';
import { ActivityLogService } from '../activity-log/activity-log.service';
import { AiHubService } from '../ai-hub/ai-hub.service';
import { resolveWorkspaceOutputDir } from '../common/workspace-paths.util';
import { FolderOpsService } from '../folder-ops/folder-ops.service';
import { InPlaceBackupService } from '../folder-ops/inplace-backup.service';
import { OvernightModeService } from '../overnight-mode/overnight-mode.service';
import {
  GeminiClientService,
  GeminiProviderType,
} from '../image-tools/gemini-client.service';
import {
  SCENE_CATEGORIES,
  SCENE_CATEGORY_MAP,
  SceneCategoryKey,
} from '../image-tools/scene-classifier.types';
import { GoogleFlowGateway } from './google-flow.gateway';
import {
  BananaManifestRecord,
  BananaRoutingMode,
  BananaSlot,
  DEFAULT_STUDIO_GENERATION_CONFIG,
  NanoBananaJobState,
  NanoBananaLogEntry,
  NanoBananaQuotaCheckResponse,
  NanoBananaSlotQuotaStatus,
  ScanStudioFoldersResponse,
  ScannedStudioFolder,
  StartNanoBananaBatchRequest,
  StudioAspectRatio,
  StudioFolderRunItem,
  StudioGenerationConfig,
  StudioLightingPreset,
  StudioOutputResolution,
  StudioSaveMode,
} from './nano-banana-api.types';
import {
  ESSENTIAL_ONLY_PRESERVATION_RULE,
  MINIMALIST_DECLUTTER_RULE,
  PRO_CORE_CATEGORIES,
  PROMPT_PRESET_VERSION,
  applyLightingPresetToPrompt,
  applyMinimalistDeclutterToPrompt,
  detectCategoryFromFolderPath,
  resolveTargetDimensions,
  syncPromptAspectRatio,
} from './nano-banana-prompts';
import { PromptLibraryService } from './prompt-library.service';

const SUPPORTED_IMAGE_EXTS = new Set(['.jpg', '.jpeg', '.png', '.webp']);
const MANIFEST_FILENAME = '.banana-2k-manifest.json';

const BANANA_3_CANDIDATES = [
  'gemini-3.5-pro-image-preview',
  'nano-banana-3-preview',
  'nano-banana-3',
  'gemini-3-pro-image-preview',
  'nano-banana-pro',
];

const BANANA_PRO_CANDIDATES = [
  'gemini-3-pro-image-preview',
  'nano-banana-pro-preview',
  'nano-banana-pro',
  'gemini-3-pro-image',
];

const BANANA_2_1_CANDIDATES = [
  'gemini-nano-banana-2.1',
  'nano-banana-2.1',
  'gemini-3.1-flash-image-preview',
  'gemini-3.1-flash-image',
  'gemini-3.1-flash-lite-image',
  'gemini-3.1-flash-lite-image-preview',
  'gemini-2.5-flash-image-preview',
  'gemini-2.5-flash-image',
];

interface ModelCompatFlags {
  disableImageSize: boolean;
  disableThinkingConfig: boolean;
  disableAspectRatio: boolean;
  requireTextAndImageModalities: boolean;
}

interface ImageModelKeyCache {
  syncedModels: boolean;
  knownModels: Set<string>;
  disabledProviders: Set<GeminiProviderType>;
  preferredProvider?: GeminiProviderType;
  banana3ModelsOrder: string[];
  proModelsOrder: string[];
  eco21ModelsOrder: string[];
  unsupportedModels: Set<string>;
  compatByModel: Map<string, ModelCompatFlags>;
}

interface QueuedStudioTask {
  sourcePath: string;
  relativePath: string;
  fileName: string;
  folderRelPath: string;
  folderConfig: StudioFolderRunItem;
  prompt: string;
  aspectRatio: StudioAspectRatio;
}

@Injectable()
export class NanoBananaApiService {
  private readonly logger = new Logger(NanoBananaApiService.name);
  private get downloadsRoot(): string {
    return resolveWorkspaceOutputDir(false);
  }

  private readonly keyCaches = new Map<string, ImageModelKeyCache>();
  private slotCooldownUntil: Record<BananaSlot, number> = {
    banana_3: 0,
    banana_pro: 0,
    banana_2_1: 0,
  };

  private stopRequested = false;
  private activeAbortController: AbortController | null = null;
  private manifestWriteQueue: Promise<void> = Promise.resolve();

  private state: NanoBananaJobState = this.createIdleState();

  constructor(
    private readonly geminiClient: GeminiClientService,
    private readonly gateway: GoogleFlowGateway,
    private readonly promptLibrary: PromptLibraryService,
    @Optional() private readonly activityLog?: ActivityLogService,
    @Optional() private readonly aiHub?: AiHubService,
    @Optional() private readonly overnightMode?: OvernightModeService,
    @Optional() private readonly folderOps?: FolderOpsService,
    @Optional() private readonly backupService?: InPlaceBackupService,
  ) {
    this.gateway.registerApiStudioStateProvider(() => this.getState());
  }

  private async inferUnlabeledFolderCategoryWithAi(
    imagePaths: string[],
  ): Promise<SceneCategoryKey> {
    if (
      imagePaths.length === 0 ||
      !this.aiHub?.isWorkflowEnabled('step3_flow_smart_match')
    ) {
      return 'other';
    }
    try {
      const validKeys = new Set<SceneCategoryKey>(
        SCENE_CATEGORIES.map((c) => c.key),
      );
      const parts: unknown[] = [
        {
          text:
            `Classify this hotel photo folder into ONE key from: ${Array.from(validKeys).join(', ')}. ` +
            `Reply ONLY JSON: {"category":"bedroom"}`,
        },
      ];
      for (const filePath of imagePaths.slice(0, 2)) {
        const rawBuf = await fs.promises.readFile(filePath);
        const buf = await sharp(rawBuf, { failOn: 'none' })
          .rotate()
          .resize(320, 320, { fit: 'inside', withoutEnlargement: true })
          .jpeg({ quality: 68 })
          .toBuffer();
        parts.push({
          inlineData: { mimeType: 'image/jpeg', data: buf.toString('base64') },
        });
      }
      const res = await this.aiHub.generateJsonForWorkflow(
        'step3_flow_smart_match',
        parts,
        {
          profile: 'vision_bulk',
          timeoutMs: 14_000,
          temperature: 0,
          maxOutputTokens: 80,
          disableThinking: true,
        },
      );
      const cat = String(
        (res.json as { category?: string } | null)?.category || '',
      ).trim() as SceneCategoryKey;
      if (validKeys.has(cat)) return cat;
    } catch {
      // fall back silently
    }
    return 'other';
  }

  private createIdleState(): NanoBananaJobState {
    return {
      jobId: '',
      status: 'idle',
      rootDirPath: '',
      outputRootDir: '',
      saveMode: 'in_place_backup',
      routingMode: 'banana_3_all',
      config: { ...DEFAULT_STUDIO_GENERATION_CONFIG },
      total: 0,
      processed: 0,
      succeeded: 0,
      skipped: 0,
      failed: 0,
      proCount: 0,
      eco21Count: 0,
      usedTokens: 0,
      promptTokens: 0,
      candidatesTokens: 0,
      thoughtsTokens: 0,
      maxTokenBudget: null,
      budgetDowngraded: false,
      budgetStopped: false,
      currentFileName: '',
      currentFolder: '',
      currentModel: '',
      step: 'Sẵn sàng xử lý hàng loạt theo thư mục bằng Nano Banana API.',
      latestPreview: null,
      logs: [],
      startedAt: 0,
    };
  }

  getState(): NanoBananaJobState {
    return {
      ...this.state,
      config: { ...this.state.config },
      logs: [...this.state.logs],
      latestPreview: this.state.latestPreview
        ? { ...this.state.latestPreview }
        : null,
    };
  }

  getPresets() {
    return {
      version: PROMPT_PRESET_VERSION,
      defaultConfig: { ...DEFAULT_STUDIO_GENERATION_CONFIG },
      minimalistDeclutterRule: MINIMALIST_DECLUTTER_RULE,
      essentialPreservationRule: ESSENTIAL_ONLY_PRESERVATION_RULE,
      roomPresets: this.promptLibrary.getEffectiveRoomPresetsMap(),
      singleFlowPresets: this.promptLibrary.getEffectiveSingleFlowPresets(),
    };
  }

  private emitState(): void {
    this.gateway.emitApiStudioState(this.getState());
  }

  private addLog(
    level: NanoBananaLogEntry['level'],
    message: string,
  ): void {
    const entry: NanoBananaLogEntry = {
      timestamp: new Date().toLocaleTimeString('vi-VN', { hour12: false }),
      level,
      message,
    };
    this.state.logs = [entry, ...this.state.logs].slice(0, 180);
    this.gateway.emitApiStudioLog(entry);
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
    if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
      throw new BadRequestException(`Không tìm thấy thư mục: ${resolved}`);
    }
    return resolved;
  }

  private mergeConfig(
    partial?: Partial<StudioGenerationConfig>,
  ): StudioGenerationConfig {
    const c = partial ?? {};
    const validRatios: StudioAspectRatio[] = [
      '16:9',
      '4:3',
      '3:2',
      '1:1',
      '9:16',
      '3:4',
      'original',
    ];
    const validRes: StudioOutputResolution[] = ['1K', '2K', '4K'];
    const validPresets: StudioLightingPreset[] = [
      'default',
      'morning_sun',
      'warm_sunset',
      'blue_hour',
      'spa_warm_3200k',
    ];

    return {
      aspectRatio: validRatios.includes(c.aspectRatio as StudioAspectRatio)
        ? (c.aspectRatio as StudioAspectRatio)
        : DEFAULT_STUDIO_GENERATION_CONFIG.aspectRatio,
      syncAspectRatioToPrompt:
        c.syncAspectRatioToPrompt ??
        DEFAULT_STUDIO_GENERATION_CONFIG.syncAspectRatioToPrompt,
      minimalistDeclutter:
        c.minimalistDeclutter ??
        DEFAULT_STUDIO_GENERATION_CONFIG.minimalistDeclutter,
      outputResolution: validRes.includes(
        c.outputResolution as StudioOutputResolution,
      )
        ? (c.outputResolution as StudioOutputResolution)
        : DEFAULT_STUDIO_GENERATION_CONFIG.outputResolution,
      thinkingLevel:
        c.thinkingLevel === 'low' ||
        c.thinkingLevel === 'medium' ||
        c.thinkingLevel === 'high'
          ? c.thinkingLevel
          : DEFAULT_STUDIO_GENERATION_CONFIG.thinkingLevel,
      globalLightingPreset: validPresets.includes(
        c.globalLightingPreset as StudioLightingPreset,
      )
        ? (c.globalLightingPreset as StudioLightingPreset)
        : DEFAULT_STUDIO_GENERATION_CONFIG.globalLightingPreset,
      timeOfDayMode:
        c.timeOfDayMode === 'morning_sun' ||
        c.timeOfDayMode === 'twilight_dusk' ||
        c.timeOfDayMode === 'blue_hour_night' ||
        c.timeOfDayMode === 'per_folder'
          ? c.timeOfDayMode
          : DEFAULT_STUDIO_GENERATION_CONFIG.timeOfDayMode,
      keepBathroomWarm3200k:
        c.keepBathroomWarm3200k ??
        DEFAULT_STUDIO_GENERATION_CONFIG.keepBathroomWarm3200k,
      jpegQuality: Math.min(
        100,
        Math.max(
          80,
          Number(c.jpegQuality ?? DEFAULT_STUDIO_GENERATION_CONFIG.jpegQuality),
        ),
      ),
      concurrency: Math.min(
        4,
        Math.max(
          1,
          Math.round(
            Number(
              c.concurrency ?? DEFAULT_STUDIO_GENERATION_CONFIG.concurrency,
            ),
          ),
        ),
      ),
      delayBetweenRequestsMs: Math.min(
        5000,
        Math.max(
          0,
          Math.round(
            Number(
              c.delayBetweenRequestsMs ??
                DEFAULT_STUDIO_GENERATION_CONFIG.delayBetweenRequestsMs,
            ),
          ),
        ),
      ),
      temperature: Math.min(
        1,
        Math.max(
          0,
          Number(c.temperature ?? DEFAULT_STUDIO_GENERATION_CONFIG.temperature),
        ),
      ),
    };
  }

  private getOrCreateKeyCache(apiKey: string): ImageModelKeyCache {
    const projectNumber = this.geminiClient.getDefaultProjectNumber();
    const hash = this.geminiClient.getKeyCacheHash(apiKey, projectNumber);
    let cache = this.keyCaches.get(hash);
    if (!cache) {
      cache = {
        syncedModels: false,
        knownModels: new Set<string>(),
        disabledProviders: new Set<GeminiProviderType>(),
        banana3ModelsOrder: [...BANANA_3_CANDIDATES],
        proModelsOrder: [...BANANA_PRO_CANDIDATES],
        eco21ModelsOrder: [...BANANA_2_1_CANDIDATES],
        unsupportedModels: new Set<string>(),
        compatByModel: new Map<string, ModelCompatFlags>(),
      };
      this.keyCaches.set(hash, cache);
    }
    return cache;
  }

  private getModelCompat(
    cache: ImageModelKeyCache,
    modelId: string,
  ): ModelCompatFlags {
    let flags = cache.compatByModel.get(modelId);
    if (!flags) {
      flags = {
        disableImageSize: false,
        disableThinkingConfig: false,
        disableAspectRatio: false,
        requireTextAndImageModalities: false,
      };
      cache.compatByModel.set(modelId, flags);
    }
    return flags;
  }

  private async syncAvailableImageModels(apiKey: string): Promise<void> {
    const cache = this.getOrCreateKeyCache(apiKey);
    if (cache.syncedModels || !apiKey) return;
    try {
      const res = await axios.get<{ models?: Array<{ name?: string }> }>(
        `https://generativelanguage.googleapis.com/v1beta/models?pageSize=200&key=${encodeURIComponent(apiKey)}`,
        { timeout: 5000 },
      );
      const list = res.data?.models;
      if (Array.isArray(list) && list.length > 0) {
        for (const m of list) {
          const id = String(m?.name || '')
            .replace(/^models\//, '')
            .trim();
          if (id) cache.knownModels.add(id);
        }
        const reorder = (base: string[]) => {
          const present = base.filter((m) => cache.knownModels.has(m));
          const absent = base.filter((m) => !cache.knownModels.has(m));
          return [...present, ...absent];
        };
        cache.banana3ModelsOrder = reorder(BANANA_3_CANDIDATES);
        cache.proModelsOrder = reorder(BANANA_PRO_CANDIDATES);
        cache.eco21ModelsOrder = reorder(BANANA_2_1_CANDIDATES);
      }
    } catch {
      // Bỏ qua nếu endpoint không hỗ trợ models.list
    } finally {
      cache.syncedModels = true;
    }
  }

  private buildProviderOrder(
    apiKey: string,
    cache: ImageModelKeyCache,
  ): GeminiProviderType[] {
    const base: GeminiProviderType[] = apiKey.startsWith('AQ.')
      ? ['vertex-express', 'vertex-project', 'generativelanguage']
      : ['generativelanguage', 'vertex-express'];
    const filtered = base.filter((p) => !cache.disabledProviders.has(p));
    const list = filtered.length > 0 ? filtered : base;
    if (
      cache.preferredProvider &&
      !cache.disabledProviders.has(cache.preferredProvider)
    ) {
      return [
        cache.preferredProvider,
        ...list.filter((p) => p !== cache.preferredProvider),
      ];
    }
    return list;
  }

  private buildImageModelUrl(
    provider: GeminiProviderType,
    modelId: string,
    apiKey: string,
    projectNumber: string,
  ): string | null {
    const encodedKey = encodeURIComponent(apiKey);
    if (provider === 'vertex-express') {
      return `https://aiplatform.googleapis.com/v1/publishers/google/models/${modelId}:generateContent?key=${encodedKey}`;
    }
    if (provider === 'vertex-project') {
      if (!projectNumber) return null;
      return `https://aiplatform.googleapis.com/v1beta1/projects/${encodeURIComponent(projectNumber)}/locations/global/publishers/google/models/${modelId}:generateContent?key=${encodedKey}`;
    }
    return `https://generativelanguage.googleapis.com/v1beta/models/${modelId}:generateContent?key=${encodedKey}`;
  }

  private buildImagePayload(params: {
    base64Jpeg?: string;
    promptText: string;
    temperature: number;
    apiAspectRatio?: string;
    imageSize: StudioOutputResolution;
    compat: ModelCompatFlags;
  }) {
    const parts: unknown[] = [];
    if (params.base64Jpeg) {
      parts.push({
        inlineData: {
          mimeType: 'image/jpeg',
          data: params.base64Jpeg,
        },
      });
    }
    parts.push({ text: params.promptText });

    const generationConfig: Record<string, unknown> = {
      temperature: params.temperature,
      responseModalities: params.compat.requireTextAndImageModalities
        ? ['TEXT', 'IMAGE']
        : ['IMAGE'],
    };

    const imageConfig: Record<string, string> = {};
    if (!params.compat.disableAspectRatio && params.apiAspectRatio) {
      imageConfig.aspectRatio = params.apiAspectRatio;
    }
    if (!params.compat.disableImageSize && params.imageSize) {
      imageConfig.imageSize = params.imageSize;
    }
    if (Object.keys(imageConfig).length > 0) {
      generationConfig.imageConfig = imageConfig;
    }

    if (!params.compat.disableThinkingConfig) {
      generationConfig.thinkingConfig = { thinkingBudget: 0 };
    }

    return {
      contents: [{ role: 'user', parts }],
      generationConfig,
    };
  }

  private extractImageFromResponse(data: unknown): {
    buffer: Buffer;
    mimeType: string;
  } | null {
    const candidates = (
      data as {
        candidates?: Array<{
          content?: {
            parts?: Array<{
              inlineData?: { mimeType?: string; data?: string };
              inline_data?: { mime_type?: string; data?: string };
            }>;
          };
        }>;
      }
    )?.candidates;
    if (!Array.isArray(candidates)) return null;

    for (const cand of candidates) {
      const parts = cand?.content?.parts;
      if (!Array.isArray(parts)) continue;
      for (const p of parts) {
        const b64 = p?.inlineData?.data || p?.inline_data?.data;
        const mime =
          p?.inlineData?.mimeType || p?.inline_data?.mime_type || 'image/png';
        if (b64 && mime.startsWith('image/')) {
          return {
            buffer: Buffer.from(b64, 'base64'),
            mimeType: mime,
          };
        }
      }
    }
    return null;
  }

  private extractUsageTokens(data: unknown): {
    promptTokens: number;
    candidatesTokens: number;
    thoughtsTokens: number;
    totalTokens: number;
  } {
    const u = (
      data as {
        usageMetadata?: {
          promptTokenCount?: number;
          candidatesTokenCount?: number;
          thoughtsTokenCount?: number;
          totalTokenCount?: number;
        };
      }
    )?.usageMetadata;
    const promptTokens = Number(u?.promptTokenCount || 0);
    const candidatesTokens = Number(u?.candidatesTokenCount || 0);
    const thoughtsTokens = Number(u?.thoughtsTokenCount || 0);
    const totalTokens = Number(
      u?.totalTokenCount || promptTokens + candidatesTokens + thoughtsTokens,
    );
    return { promptTokens, candidatesTokens, thoughtsTokens, totalTokens };
  }

  private extractAxiosErr(err: unknown): {
    status?: number;
    message: string;
    isTimeout: boolean;
    isQuotaZero: boolean;
    isCongestion: boolean;
  } {
    const axErr = err as {
      code?: string;
      name?: string;
      response?: {
        status?: number;
        data?: { error?: { message?: string }; message?: string };
      };
      message?: string;
    };
    const status = axErr?.response?.status;
    const message =
      axErr?.response?.data?.error?.message ||
      axErr?.response?.data?.message ||
      axErr?.message ||
      String(err);

    const isTimeout =
      axErr?.code === 'ECONNABORTED' ||
      axErr?.code === 'ERR_CANCELED' ||
      axErr?.code === 'ETIMEDOUT' ||
      axErr?.name === 'AbortError' ||
      /timeout|aborted|canceled/i.test(message);

    const isQuotaZero =
      status === 429 &&
      /limit:\s*0|free_tier|quota exceeded/i.test(message) &&
      /limit:\s*0/i.test(message);

    const isCongestion =
      status === 429 ||
      status === 409 ||
      status === 500 ||
      status === 503 ||
      isTimeout;

    return { status, message, isTimeout, isQuotaZero, isCongestion };
  }

  private applyCompatFromBadRequest(
    compat: ModelCompatFlags,
    message: string,
  ): boolean {
    let changed = false;
    if (!compat.requireTextAndImageModalities && /modalit|TEXT|IMAGE/i.test(message)) {
      compat.requireTextAndImageModalities = true;
      changed = true;
    }
    if (!compat.disableImageSize && /imageSize|image_size/i.test(message)) {
      compat.disableImageSize = true;
      changed = true;
    }
    if (!compat.disableAspectRatio && /aspectRatio|aspect_ratio/i.test(message)) {
      compat.disableAspectRatio = true;
      changed = true;
    }
    if (
      !compat.disableThinkingConfig &&
      /thinking|invalid argument|unknown name|unsupported/i.test(message)
    ) {
      compat.disableThinkingConfig = true;
      changed = true;
    }
    return changed;
  }

  /**
   * Executes one image generation/edit call against the given slot (`banana_pro` or `banana_2_1`),
   * handling model ID fallback, 400 payload compatibility stripping, and timeouts.
   */
  private async callImageSlot(params: {
    slot: BananaSlot;
    apiKey: string;
    base64Jpeg?: string;
    promptText: string;
    temperature: number;
    apiAspectRatio?: string;
    imageSize: StudioOutputResolution;
    timeoutMs: number;
    outerSignal?: AbortSignal;
  }): Promise<{
    imageBuffer: Buffer;
    modelUsed: string;
    provider: GeminiProviderType;
    usage: {
      promptTokens: number;
      candidatesTokens: number;
      thoughtsTokens: number;
      totalTokens: number;
    };
  }> {
    const projectNumber = this.geminiClient.getDefaultProjectNumber();
    const cache = this.getOrCreateKeyCache(params.apiKey);
    await this.syncAvailableImageModels(params.apiKey);

    const candidates =
      params.slot === 'banana_3'
        ? cache.banana3ModelsOrder
        : params.slot === 'banana_pro'
          ? cache.proModelsOrder
          : cache.eco21ModelsOrder;
    const providers = this.buildProviderOrder(params.apiKey, cache);
    const errors: string[] = [];
    let sawFreeTierZero = false;

    for (const modelId of candidates) {
      if (cache.unsupportedModels.has(modelId)) continue;
      if (params.outerSignal?.aborted) {
        throw new Error('Đã dừng theo yêu cầu.');
      }

      const compat = this.getModelCompat(cache, modelId);

      for (const provider of providers) {
        if (cache.disabledProviders.has(provider)) continue;

        for (let subTry = 0; subTry < 3; subTry++) {
          const url = this.buildImageModelUrl(
            provider,
            modelId,
            params.apiKey,
            projectNumber,
          );
          if (!url) break;

          const controller = new AbortController();
          const onOuterAbort = () => controller.abort();
          if (params.outerSignal) {
            if (params.outerSignal.aborted) controller.abort();
            else
              params.outerSignal.addEventListener('abort', onOuterAbort, {
                once: true,
              });
          }
          const timer = setTimeout(() => controller.abort(), params.timeoutMs);

          try {
            const payload = this.buildImagePayload({
              base64Jpeg: params.base64Jpeg,
              promptText: params.promptText,
              temperature: params.temperature,
              apiAspectRatio: params.apiAspectRatio,
              imageSize: params.imageSize,
              compat,
            });
            const res = await axios.post(url, payload, {
              timeout: params.timeoutMs,
              signal: controller.signal,
              headers: { 'Content-Type': 'application/json' },
            });
            const img = this.extractImageFromResponse(res.data);
            if (!img) {
              throw new Error(
                `Model ${modelId} trả về thành công nhưng không có dữ liệu ảnh.`,
              );
            }
            cache.preferredProvider = provider;
            const usage = this.extractUsageTokens(res.data);
            return {
              imageBuffer: img.buffer,
              modelUsed: modelId,
              provider,
              usage,
            };
          } catch (err) {
            const info = this.extractAxiosErr(err);
            const shortMsg = info.message.replace(/\s+/g, ' ').trim().slice(0, 180);
            const note = `${provider}/${modelId}${info.status ? ` (HTTP ${info.status})` : ''}: ${shortMsg}`;
            if (!errors.includes(note)) errors.push(note);

            if (info.isQuotaZero) {
              sawFreeTierZero = true;
            }

            if (
              info.status === 403 &&
              /not been used|disabled|service_blocked/i.test(info.message)
            ) {
              cache.disabledProviders.add(provider);
              break;
            }

            if (
              info.status === 400 &&
              this.applyCompatFromBadRequest(compat, info.message)
            ) {
              continue;
            }

            if (info.status === 404) {
              const otherProviders = providers.filter(
                (p) => p !== provider && !cache.disabledProviders.has(p),
              );
              if (otherProviders.length === 0 || provider === cache.preferredProvider) {
                cache.unsupportedModels.add(modelId);
              }
              break;
            }

            // Nếu hết quota 0/0 trên model hiện tại, thử tiếp model candidate khác trong slot
            if (info.isQuotaZero) {
              break;
            }

            // Các lỗi nghẽn tạm thời -> ném ra ngoài để Router xử lý failover Pro -> 2.1 hoặc báo quota
            if (info.isCongestion) {
              const wrapped = new Error(note) as Error & {
                isCongestion?: boolean;
                isQuotaZero?: boolean;
                status?: number;
              };
              wrapped.isCongestion = true;
              wrapped.isQuotaZero = info.isQuotaZero;
              wrapped.status = info.status;
              throw wrapped;
            }

            break;
          } finally {
            clearTimeout(timer);
            if (params.outerSignal) {
              params.outerSignal.removeEventListener('abort', onOuterAbort);
            }
          }
        }
      }
    }

    const finalErr = new Error(
      errors.length > 0
        ? errors.slice(0, 3).join(' | ')
        : `Không có model khả dụng cho slot ${params.slot}.`,
    ) as Error & { isQuotaZero?: boolean; isCongestion?: boolean };
    finalErr.isQuotaZero = sawFreeTierZero;
    finalErr.isCongestion = sawFreeTierZero;
    throw finalErr;
  }

  /**
   * Probes both `banana_2_1` and `banana_pro` image generation endpoints so the user
   * knows immediately whether Billing / Ultra image quota is active on their key.
   */
  async checkQuota(overrideKey?: string): Promise<NanoBananaQuotaCheckResponse> {
    const apiKey = this.geminiClient.resolveEffectiveKey(overrideKey);
    const maskedKey = this.geminiClient.maskKey(apiKey);
    if (!apiKey) {
      throw new BadRequestException(
        'Chưa có GEMINI_API_KEY trong backend/.env hoặc ô nhập key tùy chỉnh.',
      );
    }

    // Tạo một ảnh JPEG nhỏ 128x72 làm mẫu test image-to-image cực nhẹ
    const sampleBuf = await sharp({
      create: {
        width: 128,
        height: 72,
        channels: 3,
        background: { r: 220, g: 225, b: 230 },
      },
    })
      .jpeg({ quality: 70 })
      .toBuffer();
    const base64Jpeg = sampleBuf.toString('base64');

    const probeSlot = async (
      slot: BananaSlot,
    ): Promise<NanoBananaSlotQuotaStatus> => {
      const t0 = Date.now();
      try {
        const res = await this.callImageSlot({
          slot,
          apiKey,
          base64Jpeg,
          promptText: 'Return an authentic horizontal 16:9 neutral gray wall photo.',
          temperature: 0,
          apiAspectRatio: '16:9',
          imageSize: '1K',
          timeoutMs: 25_000,
        });
        return {
          slot,
          ok: true,
          model: res.modelUsed,
          provider: res.provider,
          latencyMs: Date.now() - t0,
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        const isZero =
          Boolean((err as { isQuotaZero?: boolean })?.isQuotaZero) ||
          /limit:\s*0|429|quota exceeded|resource_exhausted/i.test(msg);
        return {
          slot,
          ok: false,
          latencyMs: Date.now() - t0,
          freeTierBlocked: isZero,
          error: msg,
        };
      }
    };

    const [banana3, banana21, bananaPro] = await Promise.all([
      probeSlot('banana_3'),
      probeSlot('banana_2_1'),
      probeSlot('banana_pro'),
    ]);

    const freeTierBlocked =
      !banana3.ok &&
      Boolean(banana3.freeTierBlocked) &&
      !banana21.ok &&
      Boolean(banana21.freeTierBlocked) &&
      !bananaPro.ok &&
      Boolean(bananaPro.freeTierBlocked);

    const warningMessage = freeTierBlocked
      ? 'Tài khoản Gemini hiện đang ở gói Free Tier (hạn mức 0/0 RPM cho model tạo ảnh Gemini Image / Nano Banana). Vui lòng bật Pay-as-you-go Billing / kích hoạt gói tín dụng trên Google AI Studio hoặc chuyển sang Tab 2 để chạy qua trình duyệt Google Flow ULTRA (Port 9222).'
      : !banana3.ok && !banana21.ok && !bananaPro.ok
        ? 'Không thể gọi các model tạo ảnh Nano Banana 3, Nano Banana 2.1 và Nano Banana Pro. Kiểm tra lại kết nối, Billing hoặc chuyển sang Tab 2 (Chrome Port 9222).'
        : undefined;

    return {
      checkedAt: Date.now(),
      maskedKey,
      freeTierBlocked,
      warningMessage,
      banana3,
      banana21,
      bananaPro,
    };
  }

  private getManifestPath(rootDir: string, saveMode: StudioSaveMode): string {
    const outRoot =
      saveMode === 'parallel_2k_flow' ? `${rootDir}_2K_Flow` : rootDir;
    return path.join(outRoot, MANIFEST_FILENAME);
  }

  private readManifest(manifestPath: string): Record<string, BananaManifestRecord> {
    try {
      if (!fs.existsSync(manifestPath)) return {};
      const raw = fs.readFileSync(manifestPath, 'utf-8');
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      return {};
    }
  }

  private async writeManifestRecord(
    manifestPath: string,
    relPath: string,
    rec: BananaManifestRecord,
  ): Promise<void> {
    this.manifestWriteQueue = this.manifestWriteQueue
      .then(async () => {
        const current = this.readManifest(manifestPath);
        current[relPath] = rec;
        await fs.promises.mkdir(path.dirname(manifestPath), { recursive: true });
        await fs.promises.writeFile(
          manifestPath,
          JSON.stringify(current, null, 2),
          'utf-8',
        );
      })
      .catch(() => undefined);
    await this.manifestWriteQueue;
  }

  private async collectFolderImages(rootDir: string): Promise<
    Map<
      string,
      Array<{ filePath: string; relPath: string; fileName: string }>
    >
  > {
    const groups = new Map<
      string,
      Array<{ filePath: string; relPath: string; fileName: string }>
    >();

    const walk = async (dir: string) => {
      const entries = await fs.promises.readdir(dir, { withFileTypes: true });
      entries.sort((a, b) => a.name.localeCompare(b.name));
      for (const entry of entries) {
        if (entry.name.startsWith('.') || entry.name === '_raw_backup') {
          continue;
        }
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          await walk(full);
        } else if (
          entry.isFile() &&
          SUPPORTED_IMAGE_EXTS.has(path.extname(entry.name).toLowerCase())
        ) {
          const relPath = path.relative(rootDir, full).split(path.sep).join('/');
          const folderRel =
            path.dirname(relPath) === '.'
              ? '.'
              : path.dirname(relPath).split(path.sep).join('/');
          const list = groups.get(folderRel) ?? [];
          list.push({ filePath: full, relPath, fileName: entry.name });
          groups.set(folderRel, list);
        }
      }
    };

    await walk(rootDir);
    return groups;
  }

  /**
   * Scans the chosen root folder recursively and maps each subfolder to one of
   * the 13 specialized prompts synced to the active aspect ratio (16:9 default).
   */
  async scanFolders(params: {
    rootDirPath: string;
    aspectRatio?: StudioAspectRatio;
    saveMode?: StudioSaveMode;
    outputResolution?: StudioOutputResolution;
  }): Promise<ScanStudioFoldersResponse> {
    const resolvedRoot = this.resolveDirectoryPath(params.rootDirPath);
    const ratio = params.aspectRatio || '16:9';
    const saveMode = params.saveMode || 'in_place_backup';
    const resTarget = params.outputResolution || '2K';

    const groups = await this.collectFolderImages(resolvedRoot);
    const manifestInPlace = this.readManifest(
      this.getManifestPath(resolvedRoot, 'in_place_backup'),
    );
    const manifestParallel = this.readManifest(
      this.getManifestPath(resolvedRoot, 'parallel_2k_flow'),
    );
    const activeManifest =
      saveMode === 'parallel_2k_flow' ? manifestParallel : manifestInPlace;

    const folders: ScannedStudioFolder[] = [];
    let totalImages = 0;
    let totalCompletedInManifest = 0;

    for (const [folderRel, imgs] of groups.entries()) {
      let category = detectCategoryFromFolderPath(
        folderRel === '.' ? path.basename(resolvedRoot) : folderRel,
      );
      if (category === 'other') {
        category = await this.inferUnlabeledFolderCategoryWithAi(
          imgs.map((x) => x.filePath),
        );
      }
      const effectivePrompt = this.promptLibrary.getEffectivePromptByCategory(category);
      const recommendedSlot: BananaSlot = PRO_CORE_CATEGORIES.has(category)
        ? 'banana_3'
        : 'banana_2_1';

      let completedCount = 0;
      for (const img of imgs) {
        const m = activeManifest[img.relPath];
        if (
          m &&
          m.aspectRatio === ratio &&
          m.outputResolution === resTarget
        ) {
          completedCount += 1;
        }
      }

      totalImages += imgs.length;
      totalCompletedInManifest += completedCount;

      const sampleUrl = imgs[0]
        ? `/api/image-tools/preview?path=${encodeURIComponent(imgs[0].filePath)}&w=320`
        : undefined;

      folders.push({
        relativePath: folderRel,
        displayName: folderRel === '.' ? path.basename(resolvedRoot) : folderRel,
        category,
        categoryLabelVi: SCENE_CATEGORY_MAP[category].labelVi,
        imageCount: imgs.length,
        alreadyCompletedCount: completedCount,
        recommendedSlot,
        defaultPrompt: syncPromptAspectRatio(effectivePrompt, ratio),
        samplePreviewUrl: sampleUrl,
      });
    }

    folders.sort((a, b) => a.relativePath.localeCompare(b.relativePath));

    return {
      rootDirPath: resolvedRoot,
      rootFolderName: path.basename(resolvedRoot),
      totalImages,
      totalCompletedInManifest,
      folders,
    };
  }

  private resolveSlotForTask(
    task: QueuedStudioTask,
    routingMode: BananaRoutingMode,
  ): BananaSlot {
    if (this.state.budgetDowngraded) {
      return 'banana_2_1';
    }
    if (
      task.folderConfig.modelOverride === 'banana_2_1' ||
      task.folderConfig.modelOverride === 'banana_2_lite'
    ) {
      return 'banana_2_1';
    }
    if (task.folderConfig.modelOverride === 'banana_3') {
      if (Date.now() < this.slotCooldownUntil.banana_3) {
        return 'banana_2_1';
      }
      return 'banana_3';
    }
    if (task.folderConfig.modelOverride === 'banana_pro') {
      if (Date.now() < this.slotCooldownUntil.banana_pro) {
        return 'banana_2_1';
      }
      return 'banana_pro';
    }

    if (routingMode === 'eco_2_1' || routingMode === 'eco_2_lite') {
      return 'banana_2_1';
    }
    if (routingMode === 'banana_3_all') {
      return Date.now() < this.slotCooldownUntil.banana_3
        ? 'banana_2_1'
        : 'banana_3';
    }
    if (routingMode === 'quality_pro') {
      return Date.now() < this.slotCooldownUntil.banana_pro
        ? 'banana_2_1'
        : 'banana_pro';
    }

    // smart_hybrid: Nano Banana 3 cho nhóm chủ lực, 2.1 cho nhóm còn lại
    const wantsBanana3 = PRO_CORE_CATEGORIES.has(task.folderConfig.category);
    if (!wantsBanana3) return 'banana_2_1';
    return Date.now() < this.slotCooldownUntil.banana_3
      ? 'banana_2_1'
      : 'banana_3';
  }

  private async standardizeOutputImage(
    rawBuffer: Buffer,
    targetWidth: number,
    targetHeight: number,
    jpegQuality: number,
  ): Promise<Buffer> {
    const meta = await sharp(rawBuffer).metadata();
    const needsUpscale =
      (meta.width || 0) < targetWidth || (meta.height || 0) < targetHeight;

    let pipeline = sharp(rawBuffer)
      .rotate()
      .toColorspace('srgb')
      .flatten({ background: '#ffffff' })
      .removeAlpha()
      .resize(targetWidth, targetHeight, {
        fit: 'cover',
        position: 'attention',
        kernel: sharp.kernel.lanczos3,
      });

    if (needsUpscale) {
      pipeline = pipeline.sharpen({ sigma: 0.6 });
    }

    return pipeline.jpeg({ quality: jpegQuality, mozjpeg: true }).toBuffer();
  }

  async startBatch(req: StartNanoBananaBatchRequest): Promise<NanoBananaJobState> {
    if (this.state.status === 'running') {
      throw new BadRequestException(
        'Đang có tiến trình Nano Banana API Studio chạy. Vui lòng chờ hoàn tất hoặc bấm Dừng an toàn.',
      );
    }

    const resolvedRoot = this.resolveDirectoryPath(req.rootDirPath);
    const apiKey = this.geminiClient.resolveEffectiveKey(req.geminiApiKey);
    if (!apiKey) {
      throw new BadRequestException(
        'Chưa cấu hình GEMINI_API_KEY trong backend/.env và chưa nhập Key tùy chỉnh.',
      );
    }

    const config = this.mergeConfig(req.config);
    const routingMode: BananaRoutingMode = req.routingMode || 'banana_3_all';
    const saveMode: StudioSaveMode =
      req.saveMode === 'parallel_2k_flow'
        ? 'parallel_2k_flow'
        : 'in_place_backup';
    const maxTokenBudget =
      req.maxTokenBudget && Number(req.maxTokenBudget) > 0
        ? Math.round(Number(req.maxTokenBudget))
        : null;
    const outputRootDir =
      saveMode === 'parallel_2k_flow'
        ? `${resolvedRoot}_2K_Flow`
        : resolvedRoot;

    const groups = await this.collectFolderImages(resolvedRoot);
    const folderConfigMap = new Map<string, StudioFolderRunItem>();
    for (const f of req.folders || []) {
      folderConfigMap.set(f.relativePath, f);
    }

    const tasks: QueuedStudioTask[] = [];
    for (const [folderRel, imgs] of groups.entries()) {
      const cfg = folderConfigMap.get(folderRel);
      if (cfg && !cfg.enabled) continue;

      let category =
        cfg?.category ||
        detectCategoryFromFolderPath(
          folderRel === '.' ? path.basename(resolvedRoot) : folderRel,
        );
      if (!cfg?.category && category === 'other') {
        category = await this.inferUnlabeledFolderCategoryWithAi(
          imgs.map((x) => x.filePath),
        );
      }
      const effectiveFolderCfg: StudioFolderRunItem = cfg ?? {
        relativePath: folderRel,
        enabled: true,
        category,
        aspectRatioOverride: 'inherit',
        lightingPresetOverride: 'inherit',
        modelOverride: 'auto',
      };

      const folderAspectRatio: StudioAspectRatio =
        effectiveFolderCfg.aspectRatioOverride &&
        effectiveFolderCfg.aspectRatioOverride !== 'inherit'
          ? effectiveFolderCfg.aspectRatioOverride
          : config.aspectRatio;

      const isFromGlobalPreset =
        !effectiveFolderCfg.lightingPresetOverride ||
        effectiveFolderCfg.lightingPresetOverride === 'inherit';
      const folderLighting: StudioLightingPreset = isFromGlobalPreset
        ? config.globalLightingPreset
        : (effectiveFolderCfg.lightingPresetOverride as StudioLightingPreset);

      const folderTimeMode =
        effectiveFolderCfg.lightingPresetOverride &&
        effectiveFolderCfg.lightingPresetOverride !== 'inherit'
          ? undefined
          : config.timeOfDayMode || 'morning_sun';
      let prompt =
        (effectiveFolderCfg.customPrompt || '').trim() ||
        (folderTimeMode
          ? this.promptLibrary.resolveEffectivePromptForPath(
              folderRel === '.' ? category : folderRel,
              folderTimeMode,
              folderAspectRatio,
            ).prompt
          : this.promptLibrary.getEffectivePromptByCategory(category));
      prompt = applyMinimalistDeclutterToPrompt(
        prompt,
        category,
        config.minimalistDeclutter,
      );
      if (config.syncAspectRatioToPrompt) {
        prompt = syncPromptAspectRatio(prompt, folderAspectRatio);
      }
      if (!folderTimeMode || folderLighting !== 'default') {
        prompt = applyLightingPresetToPrompt(
          prompt,
          folderLighting,
          category,
          config.keepBathroomWarm3200k,
          isFromGlobalPreset,
          this.promptLibrary.getEffectiveLightingOverrides(),
        );
      }

      for (const img of imgs) {
        tasks.push({
          sourcePath: img.filePath,
          relativePath: img.relPath,
          fileName: img.fileName,
          folderRelPath: folderRel,
          folderConfig: effectiveFolderCfg,
          prompt,
          aspectRatio: folderAspectRatio,
        });
      }
    }

    if (tasks.length === 0) {
      throw new BadRequestException(
        'Không có ảnh nào trong các thư mục đã chọn để xử lý.',
      );
    }

    this.stopRequested = false;
    this.activeAbortController = new AbortController();
    this.slotCooldownUntil = { banana_3: 0, banana_pro: 0, banana_2_1: 0 };

    const jobId = `banana_${Date.now()}`;
    this.state = {
      jobId,
      status: 'running',
      rootDirPath: resolvedRoot,
      outputRootDir,
      saveMode,
      routingMode,
      config,
      total: tasks.length,
      processed: 0,
      succeeded: 0,
      skipped: 0,
      failed: 0,
      proCount: 0,
      eco21Count: 0,
      usedTokens: 0,
      promptTokens: 0,
      candidatesTokens: 0,
      thoughtsTokens: 0,
      maxTokenBudget,
      budgetDowngraded: false,
      budgetStopped: false,
      currentFileName: '',
      currentFolder: '',
      currentModel: '',
      step: `Đang khởi chạy Nano Banana API Studio (${tasks.length} ảnh • ${config.aspectRatio} • ${config.outputResolution})...`,
      latestPreview: null,
      logs: [],
      startedAt: Date.now(),
    };
    this.addLog(
      'info',
      `Bắt đầu ${tasks.length} ảnh (${routingMode}, ${config.aspectRatio}, ${config.outputResolution}, ${config.concurrency} luồng).`,
    );
    this.emitState();

    // Chạy nền bất đồng bộ để không nghẽn HTTP response
    void this.runBatchWorkers(tasks, apiKey, Boolean(req.resumeSkipCompleted));

    return this.getState();
  }

  private async runBatchWorkers(
    tasks: QueuedStudioTask[],
    apiKey: string,
    resumeSkipCompleted: boolean,
  ): Promise<void> {
    const manifestPath = this.getManifestPath(
      this.state.rootDirPath,
      this.state.saveMode,
    );
    const initialManifest = this.readManifest(manifestPath);
    let cursor = 0;

    const runOneTask = async (task: QueuedStudioTask) => {
      if (this.stopRequested || this.state.budgetStopped) return;

      const outputFilePath = path.resolve(
        this.state.outputRootDir,
        task.relativePath,
      );
      const manifestRec = initialManifest[task.relativePath];

      if (
        resumeSkipCompleted &&
        manifestRec &&
        manifestRec.aspectRatio === task.aspectRatio &&
        manifestRec.outputResolution === this.state.config.outputResolution &&
        fs.existsSync(outputFilePath)
      ) {
        this.state.processed += 1;
        this.state.skipped += 1;
        this.state.currentFileName = task.fileName;
        this.state.currentFolder = task.folderRelPath;
        this.state.step = `Bỏ qua ảnh đã xong (${this.state.processed}/${this.state.total}): ${task.fileName}`;
        this.emitState();
        return;
      }

      if (this.state.maxTokenBudget && this.state.usedTokens >= this.state.maxTokenBudget) {
        this.state.budgetStopped = true;
        this.addLog(
          'warn',
          `Đã chạm ngưỡng 100% ngân sách Token (${this.state.usedTokens.toLocaleString()}/${this.state.maxTokenBudget.toLocaleString()}) — dừng an toàn.`,
        );
        return;
      }

      this.state.currentFileName = task.fileName;
      this.state.currentFolder = task.folderRelPath;

      try {
        const srcBuf = await fs.promises.readFile(task.sourcePath);
        const meta = await sharp(srcBuf, { failOn: 'none' }).metadata();
        const swapped = (meta.orientation ?? 1) >= 5;
        const origW = (swapped ? meta.height : meta.width) || 1600;
        const origH = (swapped ? meta.width : meta.height) || 900;

        const targetDim = resolveTargetDimensions(
          this.state.config.outputResolution,
          task.aspectRatio,
          origW,
          origH,
        );

        let slot = this.resolveSlotForTask(task, this.state.routingMode);
        const compressInput = async (chosenSlot: BananaSlot) => {
          const maxSide =
            chosenSlot === 'banana_3' || chosenSlot === 'banana_pro' ? 1536 : 1280;
          const q =
            chosenSlot === 'banana_3' || chosenSlot === 'banana_pro' ? 88 : 85;
          const buf = await sharp(srcBuf, { failOn: 'none' })
            .rotate()
            .toColorspace('srgb')
            .flatten({ background: '#ffffff' })
            .removeAlpha()
            .resize(maxSide, maxSide, { fit: 'inside', withoutEnlargement: true })
            .jpeg({ quality: q, mozjpeg: true })
            .toBuffer();
          return buf.toString('base64');
        };

        let result: Awaited<ReturnType<NanoBananaApiService['callImageSlot']>>;
        try {
          const b64 = await compressInput(slot);
          result = await this.callImageSlot({
            slot,
            apiKey,
            base64Jpeg: b64,
            promptText: task.prompt,
            temperature: this.state.config.temperature,
            apiAspectRatio: targetDim.apiAspectRatio,
            imageSize: this.state.config.outputResolution,
            timeoutMs: 65_000,
            outerSignal: this.activeAbortController?.signal,
          });
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          const isCongestion =
            Boolean((err as { isCongestion?: boolean })?.isCongestion) ||
            /429|409|500|503|timeout|aborted/i.test(msg);

          if (
            (slot === 'banana_3' || slot === 'banana_pro') &&
            isCongestion &&
            !this.stopRequested
          ) {
            this.slotCooldownUntil[slot] = Date.now() + 30_000;
            this.addLog(
              'warn',
              `${slot === 'banana_3' ? 'Nano Banana 3' : 'Banana Pro'} nghẽn (${task.fileName}) -> nghỉ 30s & chuyển ngay sang Nano Banana 2.1.`,
            );
            slot = 'banana_2_1';
            const b64Eco = await compressInput('banana_2_1');
            result = await this.callImageSlot({
              slot: 'banana_2_1',
              apiKey,
              base64Jpeg: b64Eco,
              promptText: task.prompt,
              temperature: this.state.config.temperature,
              apiAspectRatio: targetDim.apiAspectRatio,
              imageSize: this.state.config.outputResolution,
              timeoutMs: 65_000,
              outerSignal: this.activeAbortController?.signal,
            });
          } else {
            throw err;
          }
        }

        // Lưu backup bản gốc nếu chọn lưu đè
        let beforePreviewPath = task.sourcePath;
        if (this.state.saveMode === 'in_place_backup') {
          const backupPath = path.resolve(
            this.state.rootDirPath,
            '_raw_backup',
            task.relativePath,
          );
          if (!fs.existsSync(backupPath)) {
            await fs.promises.mkdir(path.dirname(backupPath), {
              recursive: true,
            });
            await fs.promises.copyFile(task.sourcePath, backupPath);
          }
          beforePreviewPath = backupPath;
        }

        const finalBuffer = await this.standardizeOutputImage(
          result.imageBuffer,
          targetDim.width,
          targetDim.height,
          this.state.config.jpegQuality,
        );

        if (this.overnightMode?.isOvernightEnabled()) {
          const check = await this.overnightMode.verifyImageWithSharp(
            finalBuffer,
            {
              minWidth: Math.min(targetDim.width, 1920),
              requireHorizontal16x9: task.aspectRatio === '16:9',
              flow2kCheck: true,
            },
          );
          if (!check.ok) {
            throw new Error(`Hậu kiểm sharp 2K không đạt: ${check.reason}`);
          }
        }

        await fs.promises.mkdir(path.dirname(outputFilePath), {
          recursive: true,
        });
        if (this.folderOps) {
          await this.folderOps.writeFileAtomic(outputFilePath, finalBuffer);
        } else {
          await fs.promises.writeFile(outputFilePath, finalBuffer);
        }

        await this.writeManifestRecord(manifestPath, task.relativePath, {
          completedAt: Date.now(),
          aspectRatio: task.aspectRatio,
          outputResolution: this.state.config.outputResolution,
          slot,
          modelUsed: result.modelUsed,
          width: targetDim.width,
          height: targetDim.height,
          outputRelativePath: task.relativePath,
        });

        this.state.processed += 1;
        this.state.succeeded += 1;
        if (slot === 'banana_3' || slot === 'banana_pro') this.state.proCount += 1;
        else this.state.eco21Count += 1;

        this.state.promptTokens += result.usage.promptTokens;
        this.state.candidatesTokens += result.usage.candidatesTokens;
        this.state.thoughtsTokens += result.usage.thoughtsTokens;
        this.state.usedTokens += result.usage.totalTokens;
        this.state.currentModel = `${
          slot === 'banana_3' ? 'Banana 3' : slot === 'banana_pro' ? 'Pro' : '2.1'
        } (${result.modelUsed})`;

        if (
          this.state.maxTokenBudget &&
          !this.state.budgetDowngraded &&
          this.state.usedTokens >= this.state.maxTokenBudget * 0.75
        ) {
          this.state.budgetDowngraded = true;
          this.addLog(
            'warn',
            `Đã dùng >=75% ngân sách Token (${this.state.usedTokens.toLocaleString()}/${this.state.maxTokenBudget.toLocaleString()}) -> tự động hạ toàn bộ ảnh còn lại sang Nano Banana 2.1.`,
          );
        }

        if (
          this.state.maxTokenBudget &&
          this.state.usedTokens >= this.state.maxTokenBudget
        ) {
          this.state.budgetStopped = true;
          this.addLog(
            'warn',
            `Đã đạt giới hạn 100% Token (${this.state.usedTokens.toLocaleString()}) — dừng an toàn sau ảnh ${task.fileName}.`,
          );
        }

        const tsBust = Date.now();
        this.state.latestPreview = {
          fileName: task.fileName,
          folderPath: task.folderRelPath,
          beforeUrl: `/api/image-tools/preview?path=${encodeURIComponent(beforePreviewPath)}&w=640`,
          afterUrl: `/api/image-tools/preview?path=${encodeURIComponent(outputFilePath)}&w=640&t=${tsBust}`,
          width: targetDim.width,
          height: targetDim.height,
          aspectRatio: task.aspectRatio,
          slot,
          modelUsed: result.modelUsed,
          tokensUsed: result.usage.totalTokens,
          completedAt: tsBust,
        };

        this.state.step = `(${this.state.processed}/${this.state.total}) ${task.fileName} • ${targetDim.width}x${targetDim.height} (${task.aspectRatio}) • ${result.modelUsed}`;
        this.addLog(
          'success',
          `${task.relativePath} -> ${targetDim.width}x${targetDim.height} (${result.modelUsed}, +${result.usage.totalTokens.toLocaleString()} tok)`,
        );
        this.emitState();
      } catch (err) {
        if (this.stopRequested) return;
        const msg = err instanceof Error ? err.message : String(err);
        this.state.processed += 1;
        this.state.failed += 1;
        this.addLog('error', `Lỗi ${task.relativePath}: ${msg}`);
        this.state.step = `Lỗi ${task.fileName} (${this.state.processed}/${this.state.total})`;
        this.emitState();
      }

      if (
        this.state.config.delayBetweenRequestsMs > 0 &&
        !this.stopRequested &&
        !this.state.budgetStopped
      ) {
        await new Promise((r) =>
          setTimeout(r, this.state.config.delayBetweenRequestsMs),
        );
      }
    };

    const isOvernight = Boolean(this.overnightMode?.isOvernightEnabled());
    const effectiveConcurrency = isOvernight
      ? 1
      : Math.min(this.state.config.concurrency, tasks.length);
    this.overnightMode?.registerActiveJob(
      'nano_banana_api',
      `Nano Banana 2K: ${path.basename(this.state.rootDirPath)}`,
    );

    try {
      const workers = Array.from(
        { length: effectiveConcurrency },
        async () => {
          while (true) {
            if (this.stopRequested || this.state.budgetStopped) return;
            const idx = cursor++;
            if (idx >= tasks.length) return;
            await runOneTask(tasks[idx]);
            await this.overnightMode?.maybeFlushMemory(idx + 1);
          }
        },
      );
      await Promise.all(workers);

      this.state.completedAt = Date.now();
      const durationSec =
        (this.state.completedAt - this.state.startedAt) / 1000;

      if (this.stopRequested) {
        this.state.status = 'stopped';
        this.state.step = `Đã dừng an toàn (${this.state.succeeded} thành công, ${this.state.skipped} bỏ qua, ${this.state.failed} lỗi).`;
        this.addLog('warn', this.state.step);
      } else {
        this.state.status = 'completed';
        this.state.step = this.state.budgetStopped
          ? `Đã đạt trần ngân sách Token (${this.state.usedTokens.toLocaleString()}): ${this.state.succeeded} thành công, ${this.state.skipped} bỏ qua.`
          : `Hoàn tất Nano Banana API Studio: ${this.state.succeeded} thành công, ${this.state.skipped} bỏ qua, ${this.state.failed} lỗi (${this.state.usedTokens.toLocaleString()} tokens).`;
        this.addLog('success', this.state.step);
      }

      this.activityLog?.record({
        step: 'step3',
        toolName: 'Nano Banana 2K API Studio',
        targetName: path.basename(this.state.rootDirPath),
        inputSummary: `${this.state.config.aspectRatio} • ${this.state.config.outputResolution} • ${this.state.config.thinkingLevel} • Banana3/Pro: ${this.state.proCount} | 2.1: ${this.state.eco21Count}`,
        outputDir: this.state.outputRootDir,
        statsText: `${this.state.succeeded}/${this.state.total} ảnh • Bỏ qua: ${this.state.skipped} • ${this.state.usedTokens.toLocaleString()} tokens`,
        durationSec,
        status: this.stopRequested ? 'stopped' : 'success',
      });

      this.emitState();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.state.status = 'error';
      this.state.error = msg;
      this.state.completedAt = Date.now();
      this.state.step = `Lỗi: ${msg}`;
      this.addLog('error', msg);
      this.emitState();
    } finally {
      this.overnightMode?.unregisterActiveJob('nano_banana_api');
      this.activeAbortController = null;
    }
  }

  stopBatch(): NanoBananaJobState {
    if (this.state.status === 'running') {
      this.stopRequested = true;
      this.activeAbortController?.abort();
      this.state.step = 'Đang dừng an toàn sau các request đang chạy...';
      this.addLog('warn', 'Đã nhận lệnh Dừng an toàn.');
      this.emitState();
    }
    return this.getState();
  }
}
