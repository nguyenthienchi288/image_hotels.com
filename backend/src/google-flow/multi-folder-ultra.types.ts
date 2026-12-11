import { SceneCategoryKey } from '../image-tools/scene-classifier.types';
import { FallbackResolutionPolicy, Task2DownloadMode } from './google-flow.types';
import { PromptTimeSelectionMode } from './prompt-library.types';
import {
  BananaRoutingMode,
  BananaSlot,
  FolderModelOverride,
  StudioAspectRatio,
  StudioLightingPreset,
  StudioOutputResolution,
  StudioSaveMode,
} from './nano-banana-api.types';

export type MultiStationRunMode = 'full_auto' | 'task1_only' | 'task2_only';

export interface MultiStationConfig {
  aspectRatio: StudioAspectRatio;
  syncAspectRatioToPrompt: boolean;
  minimalistDeclutter: boolean;
  outputResolution: StudioOutputResolution;
  nativeResolution: '1K' | '2K';
  thinkingLevel: 'low' | 'medium' | 'high';
  mergedOneStepDownload: boolean;
  globalLightingPreset: StudioLightingPreset;
  timeOfDayMode?: PromptTimeSelectionMode;
  keepBathroomWarm3200k: boolean;
  routingMode: BananaRoutingMode;
  fallbackPolicy: FallbackResolutionPolicy;
  task2DownloadMode: Task2DownloadMode;
  delayMs: number;
  waitAfterTask1Sec: number;
  jpegQuality: number;
  safeWaitMode: boolean;
  maxWaitTimeoutSec: number;
  retryOnGenError: boolean;
}

export const DEFAULT_MULTI_STATION_CONFIG: MultiStationConfig = {
  aspectRatio: '16:9',
  syncAspectRatioToPrompt: true,
  minimalistDeclutter: true,
  outputResolution: '2K',
  nativeResolution: '2K',
  thinkingLevel: 'medium',
  mergedOneStepDownload: true,
  globalLightingPreset: 'default',
  timeOfDayMode: 'morning_sun',
  keepBathroomWarm3200k: true,
  routingMode: 'banana_3_all',
  fallbackPolicy: 'auto_4k_then_1k',
  task2DownloadMode: 'wait_complete',
  delayMs: 2000,
  waitAfterTask1Sec: 25,
  jpegQuality: 95,
  safeWaitMode: true,
  maxWaitTimeoutSec: 180,
  retryOnGenError: true,
};

export interface SavedFolderLinkEntry {
  flowUrl?: string;
  modelOverride?: FolderModelOverride;
  aspectRatioOverride?: StudioAspectRatio | 'inherit';
  lightingPresetOverride?: StudioLightingPreset | 'inherit';
  customPrompt?: string;
  promptVersion?: string;
}

export interface MultiStationScannedFolder {
  relativePath: string;
  displayName: string;
  category: SceneCategoryKey;
  categoryLabelVi: string;
  imageCount: number;
  recommendedSlot: BananaSlot;
  defaultPrompt: string;
  savedFlowUrl: string;
  libraryMatched: boolean;
  libraryMatchedName?: string;
  task1Completed: boolean;
  task2CompletedCount: number;
  savedModelOverride?: FolderModelOverride;
  savedAspectRatioOverride?: StudioAspectRatio | 'inherit';
  savedLightingOverride?: StudioLightingPreset | 'inherit';
  savedCustomPrompt?: string;
}

export interface MultiStationScanResponse {
  rootDirPath: string;
  rootFolderName: string;
  totalImages: number;
  cdpLibraryScanned: boolean;
  folders: MultiStationScannedFolder[];
}

export interface MultiStationFolderRunItem {
  relativePath: string;
  displayName: string;
  enabled: boolean;
  category: SceneCategoryKey;
  flowUrl?: string;
  modelOverride: FolderModelOverride;
  aspectRatioOverride?: StudioAspectRatio | 'inherit';
  lightingPresetOverride?: StudioLightingPreset | 'inherit';
  customPrompt?: string;
}

export interface StartMultiStationRequest {
  rootDirPath: string;
  cdpUrl: string;
  targetTabId?: string;
  runMode: MultiStationRunMode;
  saveMode: StudioSaveMode;
  resumeSkipCompleted: boolean;
  config: Partial<MultiStationConfig>;
  folders: MultiStationFolderRunItem[];
}

export interface MultiStationFolderProgress {
  relativePath: string;
  displayName: string;
  navMode: 'direct_url' | 'library_sidebar';
  flowUrl?: string;
  targetModel: string;
  targetAspectRatio: string;
  status:
    | 'pending'
    | 'navigating'
    | 'task1'
    | 'waiting'
    | 'task2'
    | 'done'
    | 'skipped'
    | 'error';
  imageCount: number;
  processedTask1: number;
  downloadedTask2: number;
  message: string;
}

export interface MultiStationLogEntry {
  timestamp: string;
  level: 'info' | 'success' | 'warn' | 'error';
  message: string;
}

export interface MultiStationState {
  jobId: string;
  status: 'idle' | 'running' | 'completed' | 'stopped' | 'error';
  runMode: MultiStationRunMode;
  saveMode: StudioSaveMode;
  rootDirPath: string;
  outputRootDir: string;
  config: MultiStationConfig;
  totalFolders: number;
  completedFolders: number;
  failedFolders: number;
  skippedFolders: number;
  totalTask1Processed: number;
  totalTask2Downloaded: number;
  currentFolder: string;
  step: string;
  folders: MultiStationFolderProgress[];
  logs: MultiStationLogEntry[];
  startedAt: number;
  completedAt?: number;
  error?: string;
}

export interface ActiveFlowUrlResponse {
  connected: boolean;
  url: string;
  title: string;
  isCollection: boolean;
  isEdit: boolean;
}
