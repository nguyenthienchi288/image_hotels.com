import type { Chrome9222Rect } from '../common/chrome-9222-manager.service';
import type { FlowNativeResolution, FlowThinkingLevel } from './flow-popover.utils';

export interface FlowTabInfo {
  id: string;
  title: string;
  url: string;
  isFlow: boolean;
  isCollection: boolean;
  collectionName?: string;
}

export interface CdpStatusResponse {
  ok?: boolean;
  connected: boolean;
  reason?: 'ready' | 'not_running' | 'hidden_or_headless_process';
  detailReason?: string;
  isGhostProcess?: boolean;
  ghostPid?: number | null;
  hwnd?: number | null;
  mainWindowHandle?: number | null;
  pid?: number | null;
  isHeadless?: boolean;
  bounds?: Chrome9222Rect | null;
  activeUrl?: string;
  tabsCount?: number;
  cdpUrl: string;
  flowTabs: FlowTabInfo[];
  allTabsCount: number;
  selectedTab?: FlowTabInfo;
  message: string;
}

export interface FlowTask1Config {
  cdpUrl: string;
  targetTabId?: string;
  prompt: string;
  model: string;
  aspectRatio:
    | 'Gốc'
    | '16:9'
    | '4:3'
    | '3:2'
    | '1:1'
    | '3:4'
    | '9:16'
    | '21:9'
    | '5:4'
    | '4:5'
    | '2:3';
  delayMs: number;
  skipAiAndExisting: boolean;
  skipAlreadyEdited?: boolean;
  startFromFirstInFilmstrip?: boolean;
  smartBoundaryStop?: boolean;
  enforceAspectRatioPerImage?: boolean;
  safeWaitMode?: boolean;
  maxWaitTimeoutSec?: number;
  retryOnGenError?: boolean;
  delayAfterCompleteMs?: number;
  nativeResolution?: FlowNativeResolution;
  thinkingLevel?: FlowThinkingLevel;
  mergedOneStepDownload?: boolean;
  saveDirectory?: string;
  timeOfDayMode?: 'morning_sun' | 'twilight_dusk' | 'blue_hour_night' | 'per_folder';
  autoMatchPromptByFileName?: boolean;
}

export type FallbackResolutionPolicy =
  | 'ask'
  | 'auto_4k'
  | 'auto_4k_then_1k'
  | 'auto_1k'
  | 'skip';

export type FallbackResolutionChoice = '4K' | '1K' | 'retry_2K' | 'skip';

export interface AskResolutionFallbackPayload {
  requestId: string;
  imageName: string;
  editUrl: string;
  collectionName: string;
  errorMessage: string;
  retryRoundsDone: number;
  fourKAlsoFailed?: boolean;
}

export interface ReplyResolutionFallbackPayload {
  requestId?: string;
  choice: FallbackResolutionChoice;
  applyToAll?: boolean;
}

export interface FlowFallbackRecord {
  id: string;
  imageName: string;
  collectionName: string;
  editUrl: string;
  exportedResolution: '1K' | '4K';
  savedFileName: string;
  reason: string;
  timestamp: string;
  resolvedTo2K?: boolean;
}

export type Task2DownloadMode = 'fast_continue' | 'wait_complete';

export interface FlowTask2Config {
  cdpUrl: string;
  targetTabId?: string;
  resolution: '1K' | '2K' | '4K';
  onlyAiGenerated: boolean;
  saveDirectory: string;
  delayMs: number;
  maxConcurrent?: number;
  refreshOnUpscaleErrorCount?: number;
  fallbackPolicy?: FallbackResolutionPolicy;
  startFromFirstInFilmstrip?: boolean;
  downloadMode?: Task2DownloadMode;
  waitCompleteTimeoutSec?: number;
  smartBoundaryStop?: boolean;
}

export type FlowTaskStatus =
  | 'idle'
  | 'running'
  | 'paused'
  | 'completed'
  | 'stopped'
  | 'error';

export interface FlowLogEntry {
  timestamp: string;
  task: 'system' | 'task1' | 'task2';
  level: 'info' | 'success' | 'warn' | 'error';
  message: string;
}

export interface FlowTaskState {
  status: FlowTaskStatus;
  step: string;
  processed: number;
  total: number;
  failed: number;
  skipped: number;
  triggeredCount?: number;
  savedCount?: number;
  saved4KCount?: number;
  inFlightCount?: number;
  saved1KCount?: number;
  downloadMode?: Task2DownloadMode;
  currentItemName: string;
  lockedCollectionUrl?: string;
  lockedCollectionName?: string;
  startedAt?: number;
  completedAt?: number;
  error?: string;
}

export interface FlowGlobalState {
  cdp: CdpStatusResponse;
  task1: FlowTaskState;
  task2: FlowTaskState;
  logs: FlowLogEntry[];
  pendingFallbackPrompt?: AskResolutionFallbackPayload | null;
  fallbackRecords: FlowFallbackRecord[];
}

export interface PendingChromeDownloadItem {
  rawName: string;
  normalizedName: string;
  workflowPrefix8: string;
  sizeBytes: number;
  mtimeMs: number;
  sourceDir: string;
  fullPath: string;
}

export interface PendingChromeDownloadsResponse {
  count: number;
  files: PendingChromeDownloadItem[];
  scannedDirs: string[];
}

export interface HarvestChromeDownloadsRequest {
  targetRootFolderPath?: string;
  moveFiles?: boolean;
  sourceDirs?: string[];
  outputDir?: string;
}

export interface HarvestedFileRecord {
  rawName: string;
  cleanName: string;
  relativeDestPath: string;
  matchMethod: 'exact_filename' | 'category_prefix' | 'root_fallback';
  width: number;
  height: number;
}

export interface HarvestChromeDownloadsResponse {
  ok: boolean;
  harvestedCount: number;
  deduplicatedRemovedCount: number;
  matchedByExactName: number;
  matchedByCategoryPrefix: number;
  outputDir: string;
  items: HarvestedFileRecord[];
  message: string;
}
