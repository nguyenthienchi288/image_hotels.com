export type ActiveToolTab =
  | 'hotels'
  | 'converter'
  | 'renamer'
  | 'google-flow'
  | 'yanolja'
  | 'deduplicator';

export type WorkspaceStep =
  | 'step1-download'
  | 'step2-process'
  | 'step3-flow'
  | 'naver-map';
export type DownloadSourceTab = 'batch' | 'hotels' | 'yanolja';
export type ProcessSubTab =
  | 'converter'
  | 'deduplicator'
  | 'classifier'
  | 'renamer';

export type SceneCategoryKey =
  | 'exterior'
  | 'bedroom'
  | 'living_room'
  | 'bathroom'
  | 'kitchen'
  | 'dining_area'
  | 'dining_food'
  | 'recreation'
  | 'business'
  | 'family'
  | 'public_areas'
  | 'surrounding_views'
  | 'other';

export interface SceneCategoryMeta {
  key: SceneCategoryKey;
  labelVi: string;
  shortLabelVi: string;
  otaGroupVi: string;
  otaFolderPath: string;
  flatFolderPath: string;
  fileSlug: string;
}

export interface ClassifiedImageItem {
  id: string;
  filePath: string;
  relativePath: string;
  fileName: string;
  sourceFolder: string;
  sizeBytes: number;
  width: number;
  height: number;
  category: SceneCategoryKey;
  confidence: number;
  runnerUpCategory: SceneCategoryKey;
  runnerUpConfidence: number;
  needsReview: boolean;
  refinedByGemini?: boolean;
  isJunk?: boolean;
  engine?: 'local' | 'gemini_turbo' | 'local_plus_gemini';
  previewUrl: string;
}

export interface SceneClassifyProgressEvent {
  scanId: string;
  phase:
    | 'loading_model'
    | 'scanning'
    | 'gemini_refining'
    | 'completed'
    | 'cancelled'
    | 'error';
  message: string;
  modelName: string;
  modelProgress?: number;
  processed: number;
  total: number;
  percent: number;
  imagesPerSecond: number;
  currentFileName?: string;
  activeModels?: string[];
  congestionCount?: number;
}

export interface SceneClassifyScanResponse {
  scanId: string;
  rootDirPath: string;
  rootFolderName: string;
  modelUsed: string;
  usedCenterCrop: boolean;
  usedGeminiFallback: boolean;
  usedGeminiTurbo: boolean;
  junkCount: number;
  totalScanned: number;
  needsReviewCount: number;
  durationMs: number;
  countsByCategory: Record<SceneCategoryKey, number>;
  items: ClassifiedImageItem[];
}

export interface GeminiConfigStatus {
  hasDefaultKey: boolean;
  maskedKey: string;
  projectNumber: string;
  keyType: 'vertex_aq' | 'aiza' | 'other' | 'none';
}

export interface GeminiTestResult {
  ok: boolean;
  provider?: string;
  model?: string;
  maskedKey: string;
  latencyMs: number;
  error?: string;
  activeModels?: string[];
  activeShortLabels?: string[];
  poolSummary?: string;
}

export type ActivityStepKey = 'step1' | 'step2' | 'step3' | 'naver-map';
export type ActivityStatus = 'success' | 'stopped' | 'error';

export interface ActivityLogEntry {
  id: string;
  createdAt: number;
  step: ActivityStepKey;
  toolName: string;
  targetName: string;
  inputSummary: string;
  outputDir: string;
  statsText: string;
  durationSec: number;
  status: ActivityStatus;
}

export interface CreateActivityLogPayload {
  step: ActivityStepKey;
  toolName: string;
  targetName?: string;
  inputSummary?: string;
  outputDir?: string;
  statsText?: string;
  durationSec?: number;
  status?: ActivityStatus;
}

export type SceneStructureMode = 'ota_tree' | 'flat_space';
export type SceneOperationMode = 'copy' | 'move';

export interface SceneClassifyApplyRequest {
  rootDirPath: string;
  outputDirPath?: string;
  structureMode: SceneStructureMode;
  operationMode: SceneOperationMode;
  keepRoomFolderPrefix?: boolean;
  items: Array<{
    id: string;
    filePath: string;
    sourceFolder: string;
    category: SceneCategoryKey;
  }>;
}

export interface SceneClassifyApplyResponse {
  success: boolean;
  outputDir: string;
  structureMode: SceneStructureMode;
  operationMode: SceneOperationMode;
  totalProcessed: number;
  skippedMissing: number;
  folderCounts: Record<string, number>;
}

export type StayLinkSource = 'hotels' | 'yanolja';

export type BatchLinkStatus =
  | 'pending'
  | 'running'
  | 'waiting_verification'
  | 'done'
  | 'error'
  | 'stopped';

export interface StartStayBatchPayload {
  rawInput?: string;
  urls?: string[];
  unifiedRootFolder?: string;
  headless?: boolean;
  includeAllPhotos?: boolean;
  convertHotelsToJpg?: boolean;
  autoRename?: AutoRenameConfig;
  preserveYanoljaOriginal?: boolean;
  convertYanoljaToJpg?: boolean;
}

export interface BatchLinkItemState {
  index: number;
  url: string;
  source: StayLinkSource;
  status: BatchLinkStatus;
  hotelName?: string;
  totalImages: number;
  downloadedImages: number;
  failedImages: number;
  skippedDuplicates: number;
  error?: string;
  startedAt?: number;
  completedAt?: number;
}

export interface UnifiedFolderProgress {
  tabIndex: number;
  folderName: string;
  categoryName: string;
  total: number;
  downloaded: number;
  failed: number;
  status: 'pending' | 'downloading' | 'done' | 'error';
  images: DownloadedImage[];
}

export interface StayBatchJobState {
  batchId: string;
  status:
    | 'idle'
    | 'running'
    | 'waiting_verification'
    | 'completed'
    | 'error'
    | 'stopped';
  step: string;
  rootFolder: string;
  outputPath: string;
  currentLinkIndex: number;
  totalLinks: number;
  completedLinks: number;
  failedLinks: number;
  totalImages: number;
  downloadedImages: number;
  failedImages: number;
  skippedDuplicates: number;
  links: BatchLinkItemState[];
  folders: UnifiedFolderProgress[];
  logs: LogEntry[];
  error?: string;
  startedAt: number;
  completedAt?: number;
}

export interface AutoRenameConfig {
  enabled: boolean;
  separator: '' | '_' | '-' | ' ';
  padLength: 1 | 2 | 3;
  startNumber: number;
  suffix: string;
}

export interface DownloadedImage {
  index: number;
  fileName: string;
  filePath: string;
  localUrl: string;
  originalUrl: string;
  description: string;
  sizeBytes: number;
}

export interface TabProgress {
  tabIndex: number;
  categoryName: string;
  folderName: string;
  total: number;
  downloaded: number;
  failed: number;
  status: 'pending' | 'downloading' | 'done' | 'error';
  images: DownloadedImage[];
}

export interface LogEntry {
  timestamp: string;
  level: 'info' | 'success' | 'warn' | 'error';
  message: string;
}

export interface JobState {
  jobId: string;
  url: string;
  status:
    | 'idle'
    | 'running'
    | 'waiting_verification'
    | 'completed'
    | 'error'
    | 'stopped';
  step: string;
  hotelName: string;
  hotelFolder: string;
  outputPath: string;
  tabs: TabProgress[];
  totalImages: number;
  downloadedImages: number;
  failedImages: number;
  logs: LogEntry[];
  error?: string;
  startedAt: number;
  completedAt?: number;
}

export interface WorkspaceImageFile {
  id: string;
  name: string;
  relativePath: string;
  size: number;
  type: string;
  file?: File;
  remoteUrl?: string;
  sourceHotelFolder?: string;
}

export type FolderPrefixFormat = 'pascal' | 'underscore' | 'keep';

export interface TranslateFolderItem {
  original: string;
  translated: string;
  fromCache: boolean;
  wasAlreadyEnglish: boolean;
}

export interface TranslateFoldersResponse {
  translations: Record<string, string>;
  items: TranslateFolderItem[];
}

export interface ApplyRenameDiskResult {
  renamedCount: number;
  skippedCount: number;
  removedEmptyDirs: number;
  outputPath: string;
  newRootFolderName: string;
  isInsideDownloads: boolean;
}

export type DeduplicateScope = 'all' | 'per_folder';
export type ClusterSortOrder = 'asc' | 'desc';

export interface ImageFingerprint {
  id: string;
  relativePath: string;
  parentRelDir: string;
  folderName: string;
  fileName: string;
  sizeBytes: number;
  width: number;
  height: number;
  sha256: string;
  pHashHex: string;
  zncc24B64: string;
  hsv60: number[];
  edge32: number[];
  sharpnessScore: number;
  localUrl?: string;
}

export interface DuplicateClusterItem {
  fingerprintId: string;
  relativePath: string;
  isRecommendedKeep: boolean;
  matchType: 'keep' | 'exact' | 'visual';
  similarity: number;
  pHashSim?: number;
  znccSim?: number;
}

export interface DuplicateCluster {
  clusterId: string;
  matchType: 'exact' | 'visual';
  minSimilarity: number;
  avgSimilarity: number;
  maxSimilarity: number;
  items: DuplicateClusterItem[];
}

export interface ScanDuplicatesResponse {
  rootFolderName: string;
  localFolderPath: string;
  isInsideDownloads: boolean;
  hotelFolder?: string;
  scope: DeduplicateScope;
  similarityThreshold: number;
  totalScanned: number;
  uniqueCount: number;
  duplicateCount: number;
  savedBytes: number;
  durationMs: number;
  fingerprints: ImageFingerprint[];
  clusters: DuplicateCluster[];
}

export interface CleanDuplicatesDiskResponse {
  action: 'backup' | 'delete';
  processedCount: number;
  skippedCount: number;
  freedBytes: number;
  backupPath?: string;
  renumberedCount: number;
  outputPath: string;
}

export interface RenamerHandoffBatch {
  batchId: string;
  rootFolderName: string;
  sourceLabel: string;
  sourceHotelFolder?: string;
  sourceLocalPath?: string;
  includeJpeg?: boolean;
  files: WorkspaceImageFile[];
}

export interface DownloadedHotelSummary {
  hotelFolder: string;
  outputPath: string;
  tabCount: number;
  imageCount: number;
  updatedAt: number;
}

export interface ToastMessage {
  id: string;
  type: 'success' | 'info' | 'warning' | 'error';
  text: string;
}

// ==================== GOOGLE FLOW AUTOMATION TYPES ====================

export interface FlowTabInfo {
  id: string;
  title: string;
  url: string;
  isFlow: boolean;
  isCollection: boolean;
  collectionName?: string;
}

export interface CdpStatusResponse {
  connected: boolean;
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
  aspectRatio: 'Gốc' | '16:9' | '4:3' | '1:1' | '3:4' | '9:16';
  delayMs: number;
  skipAiAndExisting: boolean;
  startFromFirstInFilmstrip?: boolean;
  smartBoundaryStop?: boolean;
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

// ==================== NOL YANOLJA TYPES ====================

export type YanoljaJobStatus =
  | 'idle'
  | 'running'
  | 'paused'
  | 'waiting_verification'
  | 'completed'
  | 'error'
  | 'stopped';

export interface YanoljaDownloadedImage {
  index: number;
  fileName: string;
  filePath: string;
  localUrl: string;
  originalUrl: string;
  resolvedUrl: string;
  sizeBytes: number;
  width?: number;
  height?: number;
  format?: string;
}

export interface YanoljaGroupProgress {
  groupIndex: number;
  groupName: string;
  folderName: string;
  expectedCount?: number;
  total: number;
  downloaded: number;
  failed: number;
  totalBytes: number;
  sampleResolution?: string;
  status: 'pending' | 'downloading' | 'done' | 'error';
  images: YanoljaDownloadedImage[];
}

export interface YanoljaLogEntry {
  timestamp: string;
  level: 'info' | 'success' | 'warn' | 'error';
  message: string;
}

export interface YanoljaJobState {
  jobId: string;
  url: string;
  status: YanoljaJobStatus;
  step: string;
  hotelName: string;
  hotelFolder: string;
  outputPath: string;
  expectedTotalPhotos?: number;
  groups: YanoljaGroupProgress[];
  totalImages: number;
  downloadedImages: number;
  failedImages: number;
  totalBytes: number;
  logs: YanoljaLogEntry[];
  startedAt: number;
  completedAt?: number;
  error?: string;
}

// ==================== NAVER MAP NEARBY TYPES ====================

export type NaverMapPresetCategory =
  | 'restaurants'
  | 'cafes'
  | 'bars'
  | 'cocktail_wine'
  | 'attractions';

export type NaverMapCategoryKey =
  | NaverMapPresetCategory
  | 'custom'
  | 'current_view';

export type NaverMapScanMode = 'building_around' | 'current_view';

export type NaverMapJobStatus =
  | 'idle'
  | 'running'
  | 'completed'
  | 'stopped'
  | 'error';

export interface NaverMapBuildingOrigin {
  nameKo: string;
  nameEn: string;
  lat: number;
  lng: number;
  placeId?: string;
}

export interface StartNaverMapPayload {
  mode: NaverMapScanMode;
  buildingQuery?: string;
  referenceBuilding?: string;
  directUrl?: string;
  categories?: NaverMapPresetCategory[];
  customKeyword?: string;
  maxPlacesPerCategory?: number;
  maxPhotosPerPlace?: number;
  preferOfficialPhotos?: boolean;
  cdpUrl?: string;
}

export interface NaverMapCdpTab {
  id: string;
  title: string;
  url: string;
}

export interface NaverMapCdpStatus {
  connected: boolean;
  cdpUrl: string;
  allTabsCount: number;
  naverTabs: NaverMapCdpTab[];
  message: string;
}

export interface NaverMapPhoto {
  photoId: string;
  index: number;
  fileName: string;
  relativePath: string;
  filePath: string;
  localUrl: string;
  previewUrl: string;
  originalUrl: string;
  resolvedUrl: string;
  width: number;
  height: number;
  sizeBytes: number;
  sizeKB: number;
  isOfficial: boolean;
}

export interface NaverMapPlace {
  placeId: string;
  indexInCategory: number;
  selected: boolean;
  categoryKey: NaverMapCategoryKey;
  categoryGroupEn: string;
  categoryGroupVi: string;
  nameKo: string;
  nameEn: string;
  safeNameEn: string;
  categoryKo: string;
  categoryEn: string;
  categoryVi: string;
  rating?: string;
  reviewCount?: string;
  addressKo?: string;
  roadAddressKo?: string;
  addressEn?: string;
  phone?: string;
  businessHours?: string;
  descriptionKo?: string;
  summaryVi?: string;
  naverUrl: string;
  naverDirectionsUrl?: string;
  folderPath: string;
  lat?: number;
  lng?: number;
  distanceMeters?: number;
  distanceKm?: number;
  walkingDistanceKm?: number;
  walkingMinutes?: number;
  photos: NaverMapPhoto[];
}

export interface NaverMapLogEntry {
  timestamp: string;
  level: 'info' | 'success' | 'warn' | 'error';
  message: string;
}

export interface NaverMapJobState {
  jobId: string;
  status: NaverMapJobStatus;
  mode: NaverMapScanMode;
  buildingQuery: string;
  parsedInputKeyword?: string;
  buildingNameEn: string;
  buildingCoords?: { lat: number; lng: number };
  buildingOrigin?: NaverMapBuildingOrigin;
  outputPath: string;
  step: string;
  currentCategoryLabel: string;
  currentCategoryIndex: number;
  totalCategories: number;
  currentPlaceIndex: number;
  currentPlaceTotal: number;
  totalPlacesFound: number;
  totalPhotosSaved: number;
  places: NaverMapPlace[];
  logs: NaverMapLogEntry[];
  startedAt: number;
  lastUpdatedAt: number;
  completedAt?: number;
  error?: string;
}

export interface FinalizeNaverMapPlaceInput {
  placeId: string;
  nameEn?: string;
  photoIds: string[];
}

export interface FinalizeNaverMapPayload {
  jobId?: string;
  folderName?: string;
  places: FinalizeNaverMapPlaceInput[];
}

export interface FinalizeNaverMapCopiedFile {
  placeId: string;
  placeNameEn: string;
  sourceFileName: string;
  finalFileName: string;
}

export interface FinalizeNaverMapResponse {
  success: boolean;
  folderName: string;
  outputDir: string;
  parentDir: string;
  manifestPath: string;
  totalPlaces: number;
  totalPhotosCopied: number;
  skippedMissingPhotos: number;
  files: FinalizeNaverMapCopiedFile[];
  finalizedAt: string;
}
