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
  | 'naver-map'
  | 'agoda-sorter'
  | 'media-hub';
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

export type SceneRejectReason =
  | 'detail_object'
  | 'decoration'
  | 'has_text'
  | 'junk_other';

export interface SceneRejectCounts {
  total: number;
  detail_object: number;
  decoration: number;
  has_text: number;
  junk_other: number;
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
  isRejected?: boolean;
  rejectReason?: SceneRejectReason;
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
  rejectedCount?: number;
  rejectCounts?: SceneRejectCounts;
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
  totalKeys?: number;
  enabledKeys?: number;
  totalModels?: number;
  totalSlots?: number;
  healthySlots?: number;
  loadBalanceBanner?: string;
}

export interface GeminiTestResult {
  ok: boolean;
  provider?: string;
  model?: string;
  keyId?: string;
  keyLabel?: string;
  maskedKey: string;
  latencyMs: number;
  error?: string;
  activeModels?: string[];
  activeShortLabels?: string[];
  poolSummary?: string;
}

export interface ManagedGeminiKeyInfo {
  id: string;
  label: string;
  maskedKey: string;
  keyType: 'vertex_aq' | 'aiza' | 'other';
  projectNumber?: string;
  enabled: boolean;
  createdAt: number;
  lastTestedAt?: number;
  lastTestOk?: boolean;
  lastTestLatencyMs?: number;
  lastTestModel?: string;
  lastTestError?: string;
  dailyRequests: number;
  activeSlots: number;
  coolingSlots: number;
  unsupportedSlots: number;
}

export interface GeminiPerKeyTelemetry {
  keyId: string;
  label: string;
  maskedKey: string;
  enabled: boolean;
  keyType: 'vertex_aq' | 'aiza' | 'other';
  projectNumber?: string;
  dailyRequests: number;
  inFlight: number;
  healthySlots: number;
  coolingSlots: number;
  unsupportedSlots: number;
  loadPct: number;
}

export interface GeminiPerModelTelemetry {
  modelId: string;
  activeModelId: string;
  shortLabel: string;
  tier: 1 | 2;
  taskType: 'vision' | 'text';
  softCapRpm: number;
  rpmLimit: number;
  minSpacingMs: number;
  dailyRequests: number;
  inFlight: number;
  healthySlots: number;
  coolingSlots: number;
  unsupportedSlots: number;
  loadPct: number;
}

export interface GeminiMatrixTelemetry {
  dateKey: string;
  totalKeys: number;
  enabledKeys: number;
  totalModels: number;
  totalSlots: number;
  healthySlots: number;
  coolingSlots: number;
  unsupportedSlots: number;
  avgLoadPct: number;
  totalDailyRequests: number;
  totalInFlight: number;
  perKeyStats: GeminiPerKeyTelemetry[];
  perModelStats: GeminiPerModelTelemetry[];
  summaryBanner: string;
}

export interface GeminiPoolStatusResponse {
  keys: ManagedGeminiKeyInfo[];
  telemetry: GeminiMatrixTelemetry;
}

export interface GeminiPoolKeyHealthResult {
  id: string;
  label: string;
  maskedKey: string;
  enabled: boolean;
  ok: boolean;
  provider?: string;
  model?: string;
  latencyMs: number;
  error?: string;
}

export interface GeminiPoolTestResponse {
  testedAt: number;
  totalKeys: number;
  healthyKeys: number;
  failedKeys: number;
  results: GeminiPoolKeyHealthResult[];
  telemetry: GeminiMatrixTelemetry;
}

export type ActivityStepKey =
  | 'step1'
  | 'step2'
  | 'step3'
  | 'naver-map'
  | 'agoda-sorter';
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
  filteredOutStats?: SceneRejectCounts;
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
export type KeeperPriorityMode =
  | 'balanced_sharp_size'
  | 'resolution_first'
  | 'sharpness_first'
  | 'filesize_first';

export interface SimilarityEdge {
  a: string;
  b: string;
  similarity: number;
  pHashSim?: number;
  znccSim?: number;
}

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
  hsvGrid?: number[];
  edge32: number[];
  sharpnessScore: number;
  rawSharpness?: number;
  bpp?: number;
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
  qualityScore?: number;
  keeperBadge?: string;
  diffTags?: string[];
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
  keeperMode?: KeeperPriorityMode;
  totalScanned: number;
  uniqueCount: number;
  duplicateCount: number;
  savedBytes: number;
  durationMs: number;
  fingerprints: ImageFingerprint[];
  clusters: DuplicateCluster[];
  edges?: SimilarityEdge[];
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

export interface ChromeWindowBounds {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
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
  bounds?: ChromeWindowBounds | null;
  activeUrl?: string;
  tabsCount?: number;
  port?: number;
  latencyMs?: number;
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
  nativeResolution?: '1K' | '2K';
  thinkingLevel?: 'low' | 'medium' | 'high';
  mergedOneStepDownload?: boolean;
  saveDirectory?: string;
  timeOfDayMode?: PromptTimeSelectionMode;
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

export type NearbyMapProvider = 'google' | 'naver';

export type NaverMapPresetCategory =
  | 'restaurants'
  | 'cafes'
  | 'bars'
  | 'cocktail_wine'
  | 'attractions';

export type NaverMapCategoryKey =
  | NaverMapPresetCategory
  | 'custom'
  | 'current_view'
  | 'pinterest_custom';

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
  provider?: NearbyMapProvider;
  formattedAddress?: string;
}

export interface StartNaverMapPayload {
  mode: NaverMapScanMode;
  mapProvider?: NearbyMapProvider;
  radiusKm?: number;
  countryOrCityHint?: string;
  buildingQuery?: string;
  referenceBuilding?: string;
  directUrl?: string;
  categories?: NaverMapPresetCategory[];
  customKeyword?: string;
  maxPlacesPerCategory?: number;
  maxPhotosPerPlace?: number;
  preferOfficialPhotos?: boolean;
  preferPinterestWidePhotos?: boolean;
  wideShotOnly?: boolean;
  cdpUrl?: string;
}

export interface NaverMapCdpTab {
  id: string;
  title: string;
  url: string;
}

export interface NaverMapCdpStatus {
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
  bounds?: ChromeWindowBounds | null;
  activeUrl?: string;
  tabsCount?: number;
  port?: number;
  latencyMs?: number;
  cdpUrl: string;
  allTabsCount: number;
  naverTabs: NaverMapCdpTab[];
  googleTabs?: NaverMapCdpTab[];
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
  source?: 'pinterest' | 'naver' | 'google_maps';
  wideShotTag?: string;
  sourcePinUrl?: string;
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
  mapProvider?: NearbyMapProvider;
  naverUrl: string;
  naverDirectionsUrl?: string;
  googleMapsUrl?: string;
  googleDirectionsUrl?: string;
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
  mapProvider?: NearbyMapProvider;
  radiusKm?: number;
  countryOrCityHint?: string;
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
  pinterestPhotosCount?: number;
  naverPhotosCount?: number;
  googlePhotosCount?: number;
  filteredOutCloseupCount?: number;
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

export interface PinterestSearchRequest {
  query?: string;
  nameEn?: string;
  nameKo?: string;
  addressEn?: string;
  addressKo?: string;
  buildingQuery?: string;
  cityRegionHint?: string;
  mapProvider?: NearbyMapProvider;
  categoryKey?: NaverMapCategoryKey;
  limit?: number;
  wideShotOnly?: boolean;
  aiVerifyWideShot?: boolean;
}

export interface PinterestSearchResultItem {
  id: string;
  imageUrl: string;
  highResUrl: string;
  pinUrl?: string;
  title?: string;
  width: number;
  height: number;
  isWideAspect: boolean;
  sourceProvider: 'pinterest_web' | 'bing_pinterest';
  wideShotReason?: string;
  score?: number;
}

export interface PinterestSearchResponse {
  query: string;
  usedFallbackSearch: boolean;
  results: PinterestSearchResultItem[];
}

// ==================== NANO BANANA 2K API STUDIO TYPES ====================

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

// ==================== MULTI-FOLDER FLOW ULTRA STATION ====================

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

// ==================== PROMPT LIBRARY TYPES ====================

export type PromptTemplateGroup = 'room_preset' | 'lighting' | 'custom';

export interface PromptTemplateItem {
  id: string;
  labelVi: string;
  icon: string;
  categoryKey: SceneCategoryKey;
  lightingPresetKey?: Exclude<StudioLightingPreset, 'default'>;
  group: PromptTemplateGroup;
  defaultPrompt: string;
  customPrompt?: string;
  prompt: string;
  isBuiltIn: boolean;
  isQuickPreset: boolean;
  isModified: boolean;
  updatedAt: number;
}

export type PromptTimeOfDay =
  | 'morning_sun'
  | 'twilight_dusk'
  | 'blue_hour_night';

export type PromptTimeSelectionMode = PromptTimeOfDay | 'per_folder';

export type PromptFolderCode =
  | '01_Exterior'
  | '02_Rooms/Bathroom'
  | '02_Rooms/Bedroom'
  | '02_Rooms/Dining_Area'
  | '02_Rooms/Kitchen'
  | '02_Rooms/Living_Room'
  | '03_Dining_Food'
  | '04_Recreation'
  | '05_Business'
  | '06_Family'
  | '07_Public_Areas'
  | '08_Surrounding_Views';

export interface FolderPromptMatrixEntry {
  folderCode: PromptFolderCode;
  parentGroup:
    | '01_Exterior'
    | '02_Rooms'
    | '03_Dining_Food'
    | '04_Recreation'
    | '05_Business'
    | '06_Family'
    | '07_Public_Areas'
    | '08_Surrounding_Views';
  displayName: string;
  labelVi: string;
  categoryKey: SceneCategoryKey;
  keywords: string[];
  defaultTimeOfDay: PromptTimeOfDay;
  prompts: Record<PromptTimeOfDay, string>;
  defaultPrompts: Record<PromptTimeOfDay, string>;
  isModifiedByTime: Record<PromptTimeOfDay, boolean>;
  updatedAt: number;
}

export interface PromptMatrixResponse {
  version: string;
  updatedAt: number;
  entries: FolderPromptMatrixEntry[];
}

export interface PromptLibraryListResponse {
  version: string;
  updatedAt: number;
  templates: PromptTemplateItem[];
  matrix?: FolderPromptMatrixEntry[];
}

export interface UpdatePromptTemplatePayload {
  prompt: string;
  labelVi?: string;
  icon?: string;
  categoryKey?: SceneCategoryKey;
  isQuickPreset?: boolean;
}

export interface CreatePromptTemplatePayload {
  labelVi: string;
  icon?: string;
  categoryKey?: SceneCategoryKey;
  prompt: string;
  isQuickPreset?: boolean;
}

export interface ImportPromptLibraryPayload {
  overrides?: Record<
    string,
    {
      labelVi?: string;
      icon?: string;
      categoryKey?: SceneCategoryKey;
      prompt: string;
      updatedAt?: number;
    }
  >;
  customTemplates?: Array<{
    id?: string;
    labelVi: string;
    icon?: string;
    categoryKey?: SceneCategoryKey;
    prompt: string;
    isQuickPreset?: boolean;
  }>;
  templates?: Array<Partial<PromptTemplateItem>>;
  replaceCustomTemplates?: boolean;
}

// ==================== AGODA EXTRANET PHOTO SORTER TYPES ====================

export type AgodaPhotoTierKey =
  | '1_building_full'
  | '2_facade_entrance'
  | '3_exterior_scenic'
  | '4_lobby_public'
  | '5_onsite_facilities'
  | '6_dining_services'
  | '7_rooms_other';

export interface AgodaTierMeta {
  key: AgodaPhotoTierKey;
  orderNumber: number;
  labelVi: string;
  shortLabelVi: string;
  descriptionVi: string;
}

export type AgodaSectionKind = 'property' | 'room';

export type AgodaRoomTierKey =
  | 'room_1_bedroom_wide'
  | 'room_2_living_kitchen'
  | 'room_3_view_balcony'
  | 'room_4_bathroom_other';

export interface AgodaTabInfo {
  id: string;
  title: string;
  url: string;
  isPhotosPage: boolean;
  propertyId?: string;
}

export interface AgodaCdpStatus {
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
  bounds?: ChromeWindowBounds | null;
  activeUrl?: string;
  tabsCount?: number;
  port?: number;
  latencyMs?: number;
  cdpUrl: string;
  allTabsCount: number;
  agodaTabs: AgodaTabInfo[];
  selectedTab?: AgodaTabInfo;
  message: string;
}

export interface AgodaPhotoItem {
  id: string;
  photoId: string;
  sectionId: string;
  sectionTitle: string;
  sectionKind: AgodaSectionKind;
  currentIndex: number;
  targetIndex: number;
  thumbUrl: string;
  canonicalUrlKey: string;
  isMainPhoto: boolean;
  tier: AgodaPhotoTierKey;
  roomTier?: AgodaRoomTierKey;
  subScore: number;
  isNightShot: boolean;
  aiReason: string;
  manualPinnedMain?: boolean;
}

export interface AgodaPhotoSection {
  sectionId: string;
  sectionTitle: string;
  kind: AgodaSectionKind;
  expectedCount: number;
  domSectionIndex: number;
  aiRanked: boolean;
  photos: AgodaPhotoItem[];
}

export interface AgodaSorterLogEntry {
  timestamp: string;
  level: 'info' | 'success' | 'warn' | 'error';
  message: string;
}

export type AgodaSorterStatus =
  | 'idle'
  | 'scanning'
  | 'ranking'
  | 'ready'
  | 'applying'
  | 'completed'
  | 'stopped'
  | 'login_required'
  | 'error';

export type AgodaApplyMethod =
  | 'none'
  | 'api_replay'
  | 'drag_drop'
  | 'main_photo_only';

export type AgodaSorterPhase =
  | 'idle'
  | 'scanning_cache'
  | 'ai_contact_sheet'
  | 'applying_sort'
  | 'done';

export interface AgodaSorterState {
  jobId: string;
  status: AgodaSorterStatus;
  phase: AgodaSorterPhase;
  phaseProgressPct: number;
  agodaUrl: string;
  propertyId: string;
  hotelTitle: string;
  step: string;
  totalPhotos: number;
  rankedPhotos: number;
  cacheHitsCount: number;
  cacheMissesCount: number;
  skippedTailCount: number;
  elapsedMs?: number;
  appliedCount: number;
  totalApplySteps: number;
  applyMethod: AgodaApplyMethod;
  modelsUsed: string[];
  tierOrder: AgodaPhotoTierKey[];
  activeSectionId: string;
  sections: AgodaPhotoSection[];
  photos: AgodaPhotoItem[];
  movedSuccessCount: number;
  totalMovesNeeded: number;
  exactMatchesCount: number;
  auditTotalCount: number;
  mainPhotoExactMatch: boolean;
  mainPhotoUpdated: boolean;
  aiSortLocked: boolean;
  warningModalDismissed?: boolean;
  dragProtocolUsed?: 'html5' | 'pointer' | 'api' | 'hybrid';
  applyWarning?: string;
  logs: AgodaSorterLogEntry[];
  startedAt: number;
  completedAt?: number;
  error?: string;
}

export interface ScanAndRankAgodaPayload {
  agodaUrl?: string;
  cdpUrl?: string;
  targetTabId?: string;
  geminiApiKey?: string;
  tierOrder?: AgodaPhotoTierKey[];
  forceReanalyze?: boolean;
}

export interface RankAgodaSectionPayload {
  sectionId: string;
  geminiApiKey?: string;
  roomTierOrder?: AgodaRoomTierKey[];
  tierOrder?: AgodaPhotoTierKey[];
  forceReanalyze?: boolean;
}

export interface ApplyAgodaOrderPayload {
  agodaUrl?: string;
  cdpUrl?: string;
  targetTabId?: string;
  sectionId: string;
  sectionTitle?: string;
  sectionKind?: AgodaSectionKind;
  propertyId?: string;
  tierOrder?: AgodaPhotoTierKey[];
  roomTierOrder?: AgodaRoomTierKey[];
  targetPhotoKeys?: string[];
  orderedItems: AgodaPhotoItem[];
}

export interface AgodaCacheClearResponse {
  cleared: boolean;
  propertyId?: string;
  removedCount: number;
  message: string;
}

export type StorageCleanupTarget =
  | 'chrome_cache'
  | 'temp_files'
  | 'agoda_cache'
  | 'models_cache'
  | 'backups'
  | 'sqlite_vacuum';

export interface StorageCategoryStat {
  id: string;
  label: string;
  description: string;
  cleanable: boolean;
  targetKey?: StorageCleanupTarget;
  fileCount: number;
  sizeBytes: number;
}

export interface DownloadsSubfolderStat {
  name: string;
  fileCount: number;
  sizeBytes: number;
}

export interface WorkspaceOutputStatus {
  workspaceOutputDir: string;
  defaultDownloadsDir: string;
  isExternal: boolean;
  downloadsSubfolders: DownloadsSubfolderStat[];
}

export interface StorageStatsResponse {
  totalCleanableBytes: number;
  totalCleanableFiles: number;
  totalProjectDataBytes: number;
  categories: StorageCategoryStat[];
  workspaceOutput: WorkspaceOutputStatus;
}

export interface StorageCleanupResult {
  freedBytes: number;
  removedFiles: number;
  skippedLockedFiles: number;
  details: Array<{
    target: StorageCleanupTarget;
    freedBytes: number;
    removedFiles: number;
    skippedLockedFiles: number;
  }>;
}

export type BeddingAuditStatus =
  | 'not_bedroom'
  | 'pass_flat'
  | 'warn_wavy'
  | 'fail_wrinkled'
  | 'error';

export type BeddingDefectZone = 'sheet' | 'duvet' | 'pillow' | 'edge';

export type BeddingAuditJobStatus =
  | 'idle'
  | 'scanning'
  | 'auditing'
  | 'ready'
  | 'selecting'
  | 'exporting'
  | 'stopped'
  | 'login_required'
  | 'error';

export interface BeddingAuditPhotoItem {
  id: string;
  uniquePhotoKey: string;
  photoId: string;
  canonicalUrlKey: string;
  roomSectionId: string;
  roomSectionTitle: string;
  roomBaseName: string;
  domSectionIndex: number;
  indexInRoom: number;
  thumbUrl: string;
  highResUrl: string;
  rawUrl: string;
  hasBed: boolean;
  status: BeddingAuditStatus;
  severityLevel: -1 | 0 | 1 | 2;
  flatnessScore: number;
  zones: BeddingDefectZone[];
  issueVi: string;
  modelUsed?: string;
  verifiedSecondPass?: boolean;
  manualOverridePass?: boolean;
}

export interface BeddingRoomSectionSummary {
  sectionId: string;
  sectionTitle: string;
  baseName: string;
  domSectionIndex: number;
  expectedCount?: number;
  totalPhotos: number;
  bedroomPhotos: number;
  failCount: number;
  warnCount: number;
  passCount: number;
  notBedroomCount: number;
}

export type BeddingAuditMode =
  | 'balanced_6keys'
  | 'hybrid_saver'
  | 'offline_only';

export interface BeddingAuditState {
  jobId: string;
  status: BeddingAuditJobStatus;
  auditMode?: BeddingAuditMode;
  agodaUrl: string;
  propertyId: string;
  hotelTitle: string;
  step: string;
  loadBalanceBanner?: string;
  offlineFallbackCount?: number;
  totalRoomSections: number;
  totalPhotos: number;
  auditedPhotos: number;
  progressPct: number;
  failCount: number;
  warnCount: number;
  passCount: number;
  notBedroomCount: number;
  errorCount: number;
  modelsUsed: string[];
  roomSections: BeddingRoomSectionSummary[];
  items: BeddingAuditPhotoItem[];
  lastExportDir?: string;
  lastExportCount?: number;
  lastSelectedOnAgodaCount?: number;
  logs: AgodaSorterLogEntry[];
  startedAt: number;
  completedAt?: number;
  elapsedMs?: number;
  error?: string;
}

export interface StartBeddingAuditPayload {
  agodaUrl?: string;
  cdpUrl?: string;
  targetTabId?: string;
  geminiApiKey?: string;
  auditMode?: BeddingAuditMode;
}

export interface SelectWrinkledOnAgodaPayload {
  agodaUrl?: string;
  cdpUrl?: string;
  targetTabId?: string;
  photoIds?: string[];
  includeWarn?: boolean;
}

export interface SelectWrinkledOnAgodaResponse {
  ok: boolean;
  rolledBack?: boolean;
  actualBeforeRollback?: number;
  selectedCount: number;
  uncheckedCount: number;
  notFoundCount: number;
  totalRequested: number;
  message: string;
}

export interface ExportWrinkledPayload {
  propertyId?: string;
  photoIds?: string[];
  includeWarn?: boolean;
}

export interface ExportWrinkledResponse {
  outputDir: string;
  exportedCount: number;
  failedCount: number;
  roomFolders: Record<string, number>;
  message: string;
}

// ==================== GLOBAL AI HUB & TUNABLE LOAD BALANCER ====================

export type AiWorkflowKey =
  | 'step1_scraper_translate'
  | 'step2_dedup_verify'
  | 'step2_scene_classify'
  | 'step2_folder_translate'
  | 'step3_flow_smart_match'
  | 'tool_naver_pinterest_wide'
  | 'tool_agoda_sorter_audit';

export type AiLoadBalancerStrategy =
  | 'weighted_smooth'
  | 'strict_round_robin'
  | 'eco_lite_first'
  | 'high_accuracy';

export type AiWorkflowLoadPreference =
  | 'auto'
  | 'eco'
  | 'balanced'
  | 'high_accuracy';

export type AiModelGroup = 'vision_lite' | 'vision_standard' | 'text_only';

export interface AiLoadBalancerConfig {
  strategy: AiLoadBalancerStrategy;
  safetyCapPercent: number;
  globalMaxConcurrency: number;
  pacingScale: 0.5 | 1 | 1.5;
  cooldownOnErrorSec: number;
  dailyCooldownMin: number;
  autoFallbackOffline: boolean;
  disabledModels: string[];
}

export interface AiWorkflowSwitchItem {
  enabled: boolean;
  loadPreference: AiWorkflowLoadPreference;
}

export interface AiHubKeyInfo {
  id: string;
  label: string;
  maskedKey: string;
  keyType: 'vertex_aq' | 'aiza' | 'other';
  projectNumber?: string;
  enabled: boolean;
  createdAt: number;
  lastTestedAt?: number;
  lastTestOk?: boolean;
  lastTestLatencyMs?: number;
  lastTestModel?: string;
  lastTestError?: string;
  dailyRequests: number;
  activeSlots: number;
  coolingSlots: number;
  unsupportedSlots: number;
}

export interface AiHubKeyTelemetry {
  keyId: string;
  label: string;
  maskedKey: string;
  enabled: boolean;
  keyType: 'vertex_aq' | 'aiza' | 'other';
  projectNumber?: string;
  dailyRequests: number;
  inFlight: number;
  healthySlots: number;
  coolingSlots: number;
  unsupportedSlots: number;
  loadPct: number;
}

export interface AiHubModelTelemetry {
  modelId: string;
  activeModelId: string;
  shortLabel: string;
  group: AiModelGroup;
  tier: 1 | 2;
  taskType: 'vision' | 'text';
  enabled: boolean;
  softCapRpm: number;
  rpmLimit: number;
  minSpacingMs: number;
  dailyRequests: number;
  inFlight: number;
  healthySlots: number;
  coolingSlots: number;
  unsupportedSlots: number;
  loadPct: number;
}

export interface AiHubTelemetry {
  dateKey: string;
  masterEnabled: boolean;
  totalKeys: number;
  enabledKeys: number;
  totalModels: number;
  enabledModels: number;
  totalSlots: number;
  healthySlots: number;
  coolingSlots: number;
  unsupportedSlots: number;
  avgLoadPct: number;
  totalDailyRequests: number;
  totalInFlight: number;
  globalInFlight: number;
  globalMaxConcurrency: number;
  perKeyStats: AiHubKeyTelemetry[];
  perModelStats: AiHubModelTelemetry[];
  summaryBanner: string;
}

export interface AiHubStatusResponse {
  masterEnabled: boolean;
  loadBalancer: AiLoadBalancerConfig;
  workflowSwitches: Record<AiWorkflowKey, AiWorkflowSwitchItem>;
  keys: AiHubKeyInfo[];
  telemetry: AiHubTelemetry;
}

export interface AiHubKeyHealthResult {
  id: string;
  label: string;
  maskedKey: string;
  enabled: boolean;
  ok: boolean;
  provider?: string;
  model?: string;
  latencyMs: number;
  error?: string;
}

export interface AiHubTestKeysResponse {
  testedAt: number;
  totalKeys: number;
  healthyKeys: number;
  failedKeys: number;
  results: AiHubKeyHealthResult[];
  telemetry: AiHubTelemetry;
}

// ==================== OVERNIGHT DEEP MODE & KEEP-AWAKE JIGGLER ====================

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

export interface OvernightLogEntry {
  id: string;
  timestamp: number;
  level: 'info' | 'success' | 'warn' | 'error';
  message: string;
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

export interface OvernightSyncPayload {
  settings: OvernightSettings;
  deepProfile: {
    enabled: boolean;
    scrollStepPx: number;
    scrollDelayMs: number;
    downloadConcurrency: number;
    downloadRetries: number;
    sceneBatchSize: number;
    sceneResizePx: number;
    sceneJpegQuality: number;
    dualModelConsensus: boolean;
    flowMaxWaitSec: number;
    flowGenRetries: number;
    verifyFlow2kStrict: boolean;
    agodaDragPauseMs: number;
    beddingBatchSize: number;
    beddingResizePx: number;
    wideShotPasses: number;
  };
  jiggler: OvernightJigglerStatus;
  activeJobs: OvernightActiveJobInfo[];
  queue: OvernightQueueState;
  latestReport: MorningReport | null;
  reports: MorningReport[];
}

export type AsyncJobStatus =
  | 'idle'
  | 'running'
  | 'finished_early'
  | 'completed'
  | 'cancelled'
  | 'error';

export interface AsyncJobSnapshot<T = Record<string, unknown>> {
  jobId: string;
  jobType: string;
  status: AsyncJobStatus;
  progress: number;
  processedCount: number;
  totalCount: number;
  finishEarly: boolean;
  cancelRequested: boolean;
  params: Record<string, unknown> | null;
  partialResult: T | null;
  errorText: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface HotelCatalogItem {
  id: number;
  rawLine: string;
  normalizedName: string;
  sourceHint: string;
}

export interface HotelCatalogSearchResponse {
  query: string;
  normalizedQuery: string;
  elapsedMs: number;
  totalIndexed: number;
  items: HotelCatalogItem[];
}

export interface AutomationTraceItem {
  traceId: string;
  moduleName: string;
  targetUrl: string | null;
  errorMessage: string;
  screenshotUrl: string | null;
  domSnapshotPath: string | null;
  networkLogs: string[];
  createdAt: number;
}

export interface RemoteOverviewResponse {
  ok: boolean;
  timestamp: number;
  pinRequired: boolean;
  process: {
    uptimeSec: number;
    rssMb: number;
    heapUsedMb: number;
    pid: number;
  };
  database: {
    ok: boolean;
    dbPath: string;
    dbSizeBytes: number;
    journalMode: string;
    tables: Record<string, number>;
  } | null;
  workerPool: {
    maxDayWorkers: number;
    activeLimit: number;
    spawnedWorkers: number;
    busyWorkers: number;
    queuedTasks: number;
    completedTasks: number;
    failedTasks: number;
    scriptAvailable: boolean;
  } | null;
  aiHub: {
    masterEnabled: boolean;
    telemetry: {
      enabledKeys?: number;
      avgLoadPct?: number;
      totalTodayRequests?: number;
    } | null;
  } | null;
  overnightMode: {
    enabled: boolean;
    keepAwakeEnabled: boolean;
    activeJobs: Array<{ jobKey: string; label: string; startedAt: number }>;
  };
  chrome9222: {
    connected: boolean;
    visible: boolean;
    port: number;
    tabsCount: number;
    message: string;
  };
  asyncJobs: AsyncJobSnapshot[];
  recentTraces: AutomationTraceItem[];
}

export type OtaChannelKey =
  | 'agoda'
  | 'booking'
  | 'expedia'
  | 'airbnb'
  | 'direct_web';

export interface CloudStorageConfigMasked {
  configured: boolean;
  provider: 's3' | 'r2';
  endpoint: string;
  region: string;
  bucket: string;
  accessKeyIdMasked: string;
  hasSecretKey: boolean;
  publicBaseUrl: string;
  prefix: string;
}

export interface CloudStorageConfigInput {
  provider: 's3' | 'r2';
  endpoint: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey?: string;
  publicBaseUrl?: string;
  prefix?: string;
}

export interface MediaOptimizeResult {
  ok: boolean;
  rootFolder: string;
  otaOutDir: string;
  webOutDir: string;
  processedCount: number;
  skippedCount: number;
  failedCount: number;
  finishedEarly: boolean;
  totalSourceBytes: number;
  totalOtaBytes: number;
  totalWebpBytes: number;
  durationMs: number;
  items: Array<{
    fileName: string;
    otaPath: string;
    webpPath: string;
    avifPath?: string;
    otaWidth: number;
    otaHeight: number;
    otaBytes: number;
    webpBytes: number;
    sourceBytes: number;
  }>;
}

export interface CloudUploadResult {
  ok: boolean;
  dryRun: boolean;
  uploadedCount: number;
  skippedCachedCount: number;
  failedCount: number;
  finishedEarly: boolean;
  durationMs: number;
  items: Array<{
    fileName: string;
    objectKey: string;
    sha256: string;
    status: 'uploaded' | 'skipped_cached' | 'dry_run' | 'failed';
    publicUrl?: string;
    error?: string;
  }>;
}

export interface OtaManifestResult {
  ok: boolean;
  hotelName: string;
  propertyId: string;
  targetDir: string;
  outputJsonPath: string;
  outputCsvPath: string;
  totalImages: number;
  channels: OtaChannelKey[];
  previewEntries: Array<{
    channel: OtaChannelKey;
    recommendedOrder: number;
    category: string;
    otaFileName: string;
    webpFileName: string | null;
    width: number;
    height: number;
    sizeBytes: number;
    sha256: string;
    publicUrl: string;
    webpUrl: string | null;
  }>;
}

export interface MediaHubStatusResponse {
  ok: boolean;
  cloudConfig: CloudStorageConfigMasked;
  workerPool: RemoteOverviewResponse['workerPool'];
  latestOptimizeJob: AsyncJobSnapshot | null;
  latestUploadJob: AsyncJobSnapshot | null;
  databaseTables: Record<string, number> | null;
}

export type FolderOutputMode = 'zip' | 'inplace';

export interface FolderSubfolderSummary {
  name: string;
  relativePath: string;
  imageCount: number;
}

export interface FolderInspectResult {
  path: string;
  name: string;
  subfolderCount: number;
  imageCount: number;
  nonJpgImageCount: number;
  totalSizeBytes: number;
  subfolders: FolderSubfolderSummary[];
  isInsideDownloads: boolean;
}

export interface NativeFolderPickResponse {
  cancelled: boolean;
  path: string;
  name: string;
  inspect?: FolderInspectResult;
  message?: string;
}

export interface ResolveDroppedFolderResult {
  resolved: boolean;
  path?: string;
  name?: string;
  inspect?: FolderInspectResult;
  matchedBy?: 'exact_signature';
  message: string;
}

export interface InPlaceSnapshotMeta {
  snapshotId: string;
  rootFolderPath: string;
  rootFolderName: string;
  toolName: string;
  createdAt: number;
  fileCount: number;
  totalSizeBytes: number;
  linkMode: 'hardlink' | 'copy' | 'mixed';
}

export interface ApplyInPlaceResponse {
  ok: boolean;
  action?: string;
  mode?: 'inplace';
  rootFolderPath?: string;
  outputPath?: string;
  outputDir?: string;
  rootFolder?: string;
  snapshotId: string;
  processedCount?: number;
  totalProcessed?: number;
  deletedCount?: number;
  deletedJunkCount?: number;
  skippedCount?: number;
  removedEmptyDirs?: number;
  newRootFolderName?: string;
  message: string;
  details?: Record<string, unknown>;
}

export interface RollbackSnapshotResponse {
  ok: boolean;
  snapshotId: string;
  rootFolderPath: string;
  restoredFiles: number;
  removedExtraFiles: number;
  message: string;
}
