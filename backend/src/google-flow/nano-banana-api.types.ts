import { SceneCategoryKey } from '../image-tools/scene-classifier.types';
import { PromptTimeSelectionMode } from './prompt-library.types';

export type BananaSlot = 'banana_3' | 'banana_pro' | 'banana_2_1';

export type BananaRoutingMode =
  | 'banana_3_all'
  | 'smart_hybrid'
  | 'eco_2_1'
  | 'eco_2_lite'
  | 'quality_pro';

export type FolderModelOverride =
  | 'auto'
  | 'banana_3'
  | 'banana_2_1'
  | 'banana_2_lite'
  | 'banana_pro';

export type StudioAspectRatio =
  | '16:9'
  | '4:3'
  | '3:2'
  | '1:1'
  | '9:16'
  | '3:4'
  | 'original';

export type StudioOutputResolution = '1K' | '2K' | '4K';

export type StudioLightingPreset =
  | 'default'
  | 'morning_sun'
  | 'warm_sunset'
  | 'blue_hour'
  | 'spa_warm_3200k';

export type StudioSaveMode = 'in_place_backup' | 'parallel_2k_flow';

export interface StudioGenerationConfig {
  aspectRatio: StudioAspectRatio;
  syncAspectRatioToPrompt: boolean;
  minimalistDeclutter: boolean;
  outputResolution: StudioOutputResolution;
  thinkingLevel: 'low' | 'medium' | 'high';
  globalLightingPreset: StudioLightingPreset;
  timeOfDayMode?: PromptTimeSelectionMode;
  keepBathroomWarm3200k: boolean;
  jpegQuality: number;
  concurrency: number;
  delayBetweenRequestsMs: number;
  temperature: number;
}

export const DEFAULT_STUDIO_GENERATION_CONFIG: StudioGenerationConfig = {
  aspectRatio: '16:9',
  syncAspectRatioToPrompt: true,
  minimalistDeclutter: true,
  outputResolution: '2K',
  thinkingLevel: 'medium',
  globalLightingPreset: 'default',
  timeOfDayMode: 'morning_sun',
  keepBathroomWarm3200k: true,
  jpegQuality: 95,
  concurrency: 2,
  delayBetweenRequestsMs: 500,
  temperature: 0.2,
};

export interface ScannedStudioFolder {
  relativePath: string;
  displayName: string;
  category: SceneCategoryKey;
  categoryLabelVi: string;
  imageCount: number;
  alreadyCompletedCount: number;
  recommendedSlot: BananaSlot;
  defaultPrompt: string;
  samplePreviewUrl?: string;
}

export interface ScanStudioFoldersResponse {
  rootDirPath: string;
  rootFolderName: string;
  totalImages: number;
  totalCompletedInManifest: number;
  folders: ScannedStudioFolder[];
}

export interface StudioFolderRunItem {
  relativePath: string;
  enabled: boolean;
  category: SceneCategoryKey;
  aspectRatioOverride?: StudioAspectRatio | 'inherit';
  lightingPresetOverride?: StudioLightingPreset | 'inherit';
  modelOverride: FolderModelOverride;
  customPrompt?: string;
}

export interface StartNanoBananaBatchRequest {
  rootDirPath: string;
  config: Partial<StudioGenerationConfig>;
  routingMode: BananaRoutingMode;
  maxTokenBudget?: number | null;
  saveMode: StudioSaveMode;
  resumeSkipCompleted: boolean;
  geminiApiKey?: string;
  folders: StudioFolderRunItem[];
}

export interface NanoBananaSlotQuotaStatus {
  slot: BananaSlot;
  ok: boolean;
  model?: string;
  provider?: string;
  latencyMs: number;
  freeTierBlocked?: boolean;
  error?: string;
}

export interface NanoBananaQuotaCheckResponse {
  checkedAt: number;
  maskedKey: string;
  freeTierBlocked: boolean;
  warningMessage?: string;
  banana3?: NanoBananaSlotQuotaStatus;
  banana21: NanoBananaSlotQuotaStatus;
  bananaPro: NanoBananaSlotQuotaStatus;
}

export interface NanoBananaLatestPreview {
  fileName: string;
  folderPath: string;
  beforeUrl: string;
  afterUrl: string;
  width: number;
  height: number;
  aspectRatio: string;
  slot: BananaSlot;
  modelUsed: string;
  tokensUsed: number;
  completedAt: number;
}

export interface NanoBananaLogEntry {
  timestamp: string;
  level: 'info' | 'success' | 'warn' | 'error';
  message: string;
}

export interface NanoBananaJobState {
  jobId: string;
  status: 'idle' | 'running' | 'completed' | 'stopped' | 'error';
  rootDirPath: string;
  outputRootDir: string;
  saveMode: StudioSaveMode;
  routingMode: BananaRoutingMode;
  config: StudioGenerationConfig;
  total: number;
  processed: number;
  succeeded: number;
  skipped: number;
  failed: number;
  proCount: number;
  eco21Count: number;
  usedTokens: number;
  promptTokens: number;
  candidatesTokens: number;
  thoughtsTokens: number;
  maxTokenBudget: number | null;
  budgetDowngraded: boolean;
  budgetStopped: boolean;
  currentFileName: string;
  currentFolder: string;
  currentModel: string;
  step: string;
  latestPreview?: NanoBananaLatestPreview | null;
  logs: NanoBananaLogEntry[];
  startedAt: number;
  completedAt?: number;
  error?: string;
}

export interface BananaManifestRecord {
  completedAt: number;
  aspectRatio: StudioAspectRatio;
  outputResolution: StudioOutputResolution;
  slot: BananaSlot;
  modelUsed: string;
  width: number;
  height: number;
  outputRelativePath: string;
}
