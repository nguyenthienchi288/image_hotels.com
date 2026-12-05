export type OvernightJiggleActivationMode =
  | 'always_when_enabled'
  | 'only_when_jobs_active';

export type OvernightStepKey =
  | 'prepare_jpg'
  | 'dedupe'
  | 'scene_classify'
  | 'rename_en'
  | 'google_flow_ultra';

export interface OvernightSettings {
  overnightModeEnabled: boolean;
  jigglerEnabled: boolean;
  jiggleIntervalSec: number;
  jiggleActivationMode: OvernightJiggleActivationMode;
  sendVirtualF15Key: boolean;
  sharpCacheMemoryMb: number;
  autoWaitWifiRecovery: boolean;
  maxWifiRecoveryMinutes: number;
  updatedAt: number;
}

export const DEFAULT_OVERNIGHT_SETTINGS: OvernightSettings = {
  overnightModeEnabled: false,
  jigglerEnabled: true,
  jiggleIntervalSec: 45,
  jiggleActivationMode: 'always_when_enabled',
  sendVirtualF15Key: true,
  sharpCacheMemoryMb: 32,
  autoWaitWifiRecovery: true,
  maxWifiRecoveryMinutes: 60,
  updatedAt: 0,
};

export interface OvernightJigglerStatus {
  workerRunning: boolean;
  workerPid: number | null;
  parentPid: number;
  lastJiggleAt: number | null;
  totalJigglesCount: number;
  skippedUserActiveCount: number;
  pausedByCdpLockUntil: number;
  lastIdleMsBeforeJiggle: number | null;
  lastIdleMsAfterJiggle: number | null;
  lastError?: string;
  activeJobsCount: number;
  executionStateFlagsApplied: boolean;
}

export interface OvernightTestJiggleResult {
  ok: boolean;
  message: string;
  startX: number;
  startY: number;
  endX: number;
  endY: number;
  lastInputIdleMs: number;
  sentCount?: number;
  win32Error?: number;
  cursorOk?: boolean;
  durationMs: number;
  executedAt: number;
}

export interface OvernightDeepProfile {
  enabled: boolean;
  // Scrapers (Step 1)
  scrollStepPx: number;
  scrollDelayMs: number;
  downloadConcurrency: number;
  downloadRetries: number;
  downloadBackoffMaxMs: number;
  sharpIntegrityVerify: boolean;
  sharpMinWidthPx: number;
  memoryFlushEveryN: number;
  memoryFlushSleepMs: number;
  // Dedupe (Step 2A)
  dedupeMaxPx: number;
  dedupeConcurrency: number;
  dedupeFullComparison: boolean;
  dedupeAiResizePx: number;
  dedupeAiBorderlineRange: [number, number];
  // AI Hub / Gemini
  geminiConcurrency: number;
  geminiPacingMultiplier: number;
  geminiMaxWaitRounds: number;
  geminiRateLimitSleepMinMs: number;
  geminiRateLimitSleepMaxMs: number;
  // Scene Classifier (Step 2B)
  sceneBatchSize: number;
  sceneResizePx: number;
  sceneJpegQuality: number;
  dualModelConsensus: boolean;
  dualModelConfidenceThreshold: number;
  // Google Flow 2K (Step 3)
  flowSafeWaitMode: boolean;
  flowMaxWaitSec: number;
  flowGenRetries: number;
  flowRetryWaitSec: number;
  flowPopoverVerifyTries: number;
  flowPopoverSettleMs: number;
  verifyFlow2kStrict: boolean;
  flow2kMinWidth: number;
  // Naver Map + Pinterest
  pinterestScrollCount: number;
  pinterestScrollWaitMs: number;
  wideShotPasses: number;
  wideShotResizePx: number;
  wideShotJpegQuality: number;
  // Agoda Sorter & Bedding Auditor
  beddingBatchSize: number;
  beddingResizePx: number;
  beddingJpegQuality: number;
  beddingConsensusEnabled: boolean;
  agodaDragPauseMs: number;
  agodaMaxRepairPasses: number;
}

export interface OvernightLogEntry {
  id: string;
  timestamp: number;
  level: 'info' | 'success' | 'warn' | 'error';
  message: string;
}

export interface OvernightActiveJobInfo {
  key: string;
  label: string;
  startedAt: number;
}

export interface OvernightFlaggedItem {
  id: string;
  folderName: string;
  step: string;
  filePath?: string;
  fileName?: string;
  reason: string;
  timestamp: number;
}

export interface OvernightQueueFolderItem {
  id: string;
  folderPath: string;
  displayName: string;
  enabled: boolean;
  steps: OvernightStepKey[];
  flowUrl?: string;
  useGeminiAiClassify?: boolean;
  dedupeThreshold?: number;
  status: 'pending' | 'running' | 'completed' | 'failed' | 'skipped';
  currentStep?: OvernightStepKey | null;
  completedSteps: OvernightStepKey[];
  outputDirPath?: string;
  inputImagesCount?: number;
  outputImagesCount?: number;
  startedAt?: number;
  completedAt?: number;
  error?: string;
}

export interface OvernightQueueState {
  queueId: string;
  status: 'idle' | 'running' | 'stopping' | 'completed' | 'stopped' | 'error';
  currentItemIndex: number;
  currentStepLabel: string;
  items: OvernightQueueFolderItem[];
  startedAt: number;
  completedAt?: number;
  networkRecoveriesCount: number;
  flowAutoRetriesCount: number;
  quotaWaitCount: number;
  flaggedItems: OvernightFlaggedItem[];
  logs: OvernightLogEntry[];
}

export interface MorningReportProjectSummary {
  folderPath: string;
  displayName: string;
  outputDirPath: string;
  status: 'completed' | 'failed' | 'skipped' | 'stopped';
  inputCount: number;
  outputCount: number;
  completedSteps: OvernightStepKey[];
  durationSec: number;
  error?: string;
}

export interface MorningReport {
  reportId: string;
  createdAt: number;
  startedAt: number;
  completedAt: number;
  totalDurationSec: number;
  status: 'completed' | 'stopped' | 'partial_error';
  jigglesTriggered: number;
  networkRecoveriesCount: number;
  flowAutoRetriesCount: number;
  quotaWaitCount: number;
  projects: MorningReportProjectSummary[];
  flaggedItems: OvernightFlaggedItem[];
  summaryText: string;
}

export interface OvernightCheckpointFile {
  version: number;
  savedAt: number;
  queue: OvernightQueueState;
}

export interface OvernightSyncPayload {
  settings: OvernightSettings;
  deepProfile: OvernightDeepProfile;
  jiggler: OvernightJigglerStatus;
  activeJobs: OvernightActiveJobInfo[];
  queue: OvernightQueueState;
  latestReport: MorningReport | null;
  reports: MorningReport[];
}
