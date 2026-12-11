import { io, Socket } from 'socket.io-client';
import {
  ActiveFlowUrlResponse,
  ActivityLogEntry,
  AgodaCacheClearResponse,
  AgodaCdpStatus,
  AgodaSorterState,
  AgodaTabInfo,
  AiHubStatusResponse,
  AiHubTestKeysResponse,
  AiLoadBalancerConfig,
  AiWorkflowKey,
  AiWorkflowSwitchItem,
  ApplyAgodaOrderPayload,
  ApplyRenameDiskResult,
  AutoRenameConfig,
  BeddingAuditState,
  CdpStatusResponse,
  CleanDuplicatesDiskResponse,
  CreateActivityLogPayload,
  CreatePromptTemplatePayload,
  DeduplicateScope,
  DownloadedHotelSummary,
  ExportWrinkledPayload,
  ExportWrinkledResponse,
  FinalizeNaverMapPayload,
  FinalizeNaverMapResponse,
  FlowFallbackRecord,
  FlowGlobalState,
  FlowTask1Config,
  FlowTask2Config,
  FlowTaskState,
  FolderPromptMatrixEntry,
  GeminiConfigStatus,
  HarvestChromeDownloadsRequest,
  HarvestChromeDownloadsResponse,
  PendingChromeDownloadsResponse,
  PromptFolderCode,
  PromptMatrixResponse,
  PromptTimeOfDay,
  GeminiPoolStatusResponse,
  GeminiPoolTestResponse,
  SelectWrinkledOnAgodaPayload,
  SelectWrinkledOnAgodaResponse,
  StartBeddingAuditPayload,
  GeminiTestResult,
  ImportPromptLibraryPayload,
  JobState,
  KeeperPriorityMode,
  MultiStationScanResponse,
  MultiStationState,
  NanoBananaJobState,
  NanoBananaQuotaCheckResponse,
  NaverMapCdpStatus,
  NaverMapJobState,
  NaverMapPhoto,
  NaverMapPlace,
  NearbyMapProvider,
  PinterestSearchRequest,
  PinterestSearchResponse,
  PromptLibraryListResponse,
  PromptTemplateItem,
  RankAgodaSectionPayload,
  ReplyResolutionFallbackPayload,
  SavedFolderLinkEntry,
  ScanDuplicatesResponse,
  ScanStudioFoldersResponse,
  ScanAndRankAgodaPayload,
  SceneCategoryKey,
  SceneClassifyApplyRequest,
  SceneClassifyApplyResponse,
  SceneClassifyScanResponse,
  StartMultiStationRequest,
  StartNanoBananaBatchRequest,
  StartNaverMapPayload,
  StartStayBatchPayload,
  StayBatchJobState,
  StorageCleanupResult,
  StorageCleanupTarget,
  StorageStatsResponse,
  StudioAspectRatio,
  StudioGenerationConfig,
  StudioOutputResolution,
  StudioSaveMode,
  Task2DownloadMode,
  TranslateFoldersResponse,
  UpdatePromptTemplatePayload,
  WorkspaceImageFile,
  YanoljaJobState,
  OvernightSettings,
  OvernightStepKey,
  OvernightSyncPayload,
  OvernightTestJiggleResult,
  MorningReport,
  AsyncJobSnapshot,
  AutomationTraceItem,
  CloudStorageConfigInput,
  CloudStorageConfigMasked,
  CloudUploadResult,
  HotelCatalogSearchResponse,
  MediaHubStatusResponse,
  MediaOptimizeResult,
  OtaManifestResult,
  RemoteOverviewResponse,
  ApplyInPlaceResponse,
  FolderInspectResult,
  FolderOutputMode,
  InPlaceSnapshotMeta,
  NativeFolderPickResponse,
  ResolveDroppedFolderResult,
  RollbackSnapshotResponse,
} from '../types';

export const DEFAULT_HOTELS_URL =
  'https://vi.hotels.com/ho3424795040/centralviewsuite-residence-myeongdong/?locale=vi_VN&siteid=3213';

export const DEFAULT_YANOLJA_URL =
  'https://nol.yanolja.com/stay/domestic/10053852?adultCount=2&checkInDate=2026-11-27&checkOutDate=2026-11-28&srpKeyword=%EB%B8%8C%EB%9D%BC%EC%9A%B4%EC%8A%A4%EC%9C%84%ED%8A%B8&verticalCategory=PRODUCT_CATEGORY_KOREA_ACCOMMODATION#hash-photo-list';

export function createScraperSocket(): Socket {
  return io('/', {
    transports: ['websocket', 'polling'],
  });
}

export async function startScrape(params: {
  url: string;
  headless: boolean;
  includeAllPhotos: boolean;
  convertToJpg: boolean;
  autoRename: AutoRenameConfig;
}): Promise<JobState> {
  const res = await fetch('/api/scraper/start', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.message || 'Không thể khởi chạy tiến trình.');
  }
  return res.json();
}

export async function stopScrape(): Promise<void> {
  await fetch('/api/scraper/stop', { method: 'POST' });
}

export async function continueAfterVerification(): Promise<{
  resumed: boolean;
  message: string;
}> {
  const res = await fetch('/api/scraper/continue', { method: 'POST' });
  if (!res.ok) {
    throw new Error('Không thể gửi tín hiệu tiếp tục.');
  }
  return res.json();
}

export async function getScrapeStatus(): Promise<JobState> {
  const res = await fetch('/api/scraper/status');
  if (!res.ok) {
    throw new Error('Không lấy được trạng thái từ backend.');
  }
  return res.json();
}

export async function openLocalFolder(jobId?: string): Promise<{ path: string }> {
  const res = await fetch('/api/scraper/open-folder', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jobId }),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.message || 'Không mở được thư mục trên máy.');
  }
  return res.json();
}

export function getZipUrl(jobId: string, tabFolder?: string): string {
  const base = `/api/scraper/download-zip/${encodeURIComponent(jobId)}`;
  return tabFolder ? `${base}?tab=${encodeURIComponent(tabFolder)}` : base;
}

export async function convertFileViaBackend(
  file: File,
  quality: number,
): Promise<Blob> {
  const formData = new FormData();
  formData.append('file', file);
  formData.append('quality', String(quality));

  const res = await fetch('/api/image-tools/convert-to-jpg', {
    method: 'POST',
    body: formData,
  });

  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(
      err.message || `Backend không thể chuyển đổi file ${file.name}`,
    );
  }
  return res.blob();
}

export async function listDownloadedHotels(): Promise<
  DownloadedHotelSummary[]
> {
  const res = await fetch('/api/image-tools/downloads-folders');
  if (!res.ok) {
    throw new Error('Không tải được danh sách thư mục đã tải.');
  }
  return res.json();
}

export async function fetchHotelFilesForRenamer(hotelFolder: string): Promise<{
  hotelFolder: string;
  outputPath: string;
  files: WorkspaceImageFile[];
}> {
  const res = await fetch(
    `/api/image-tools/hotel-files?hotelFolder=${encodeURIComponent(hotelFolder)}`,
  );
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.message || 'Không đọc được danh sách ảnh khách sạn.');
  }

  const data: {
    hotelFolder: string;
    outputPath: string;
    files: Array<{
      relativePath: string;
      subFolder: string;
      fileName: string;
      sizeBytes: number;
      localUrl: string;
    }>;
  } = await res.json();

  return {
    hotelFolder: data.hotelFolder,
    outputPath: data.outputPath,
    files: data.files.map((item, idx) => ({
      id: `${hotelFolder}_${idx}_${item.relativePath}`,
      name: item.fileName,
      relativePath: item.relativePath,
      size: item.sizeBytes,
      type: 'image/jpeg',
      remoteUrl: item.localUrl,
      sourceHotelFolder: hotelFolder,
    })),
  };
}

export async function translateFolderNames(
  folderNames: string[],
  stripTrailingCount: boolean,
): Promise<TranslateFoldersResponse> {
  const res = await fetch('/api/image-tools/translate-folders', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ folderNames, stripTrailingCount }),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.message || 'Không thể dịch tên thư mục sang Tiếng Anh.');
  }
  return res.json();
}

export async function fetchLocalFolderFilesForRenamer(
  folderPath: string,
): Promise<{
  rootFolderName: string;
  localFolderPath: string;
  hotelFolder?: string;
  files: WorkspaceImageFile[];
}> {
  const res = await fetch(
    `/api/image-tools/local-folder-files?folderPath=${encodeURIComponent(folderPath)}`,
  );
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(
      err.message || 'Không đọc được thư mục từ đường dẫn trên máy.',
    );
  }

  const data: {
    rootFolderName: string;
    localFolderPath: string;
    isInsideDownloads: boolean;
    hotelFolder?: string;
    files: Array<{
      relativePath: string;
      subFolder: string;
      fileName: string;
      sizeBytes: number;
      localUrl: string;
    }>;
  } = await res.json();

  return {
    rootFolderName: data.rootFolderName,
    localFolderPath: data.localFolderPath,
    hotelFolder: data.hotelFolder,
    files: data.files.map((item, idx) => ({
      id: `disk_${idx}_${item.relativePath}_${item.sizeBytes}`,
      name: item.fileName,
      relativePath: item.relativePath,
      size: item.sizeBytes,
      type: 'image/jpeg',
      remoteUrl: item.localUrl,
      sourceHotelFolder: data.hotelFolder,
    })),
  };
}

export async function applyRenameOnDisk(params: {
  hotelFolder?: string;
  localFolderPath?: string;
  newRootFolderName?: string;
  cleanupEmptyDirs?: boolean;
  operations: Array<{ oldRelativePath: string; newRelativePath: string }>;
}): Promise<ApplyRenameDiskResult> {
  const res = await fetch('/api/image-tools/apply-rename-local', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.message || 'Không thể đổi tên trực tiếp trên ổ cứng.');
  }
  return res.json();
}

export async function scanDuplicatesOnDisk(params: {
  hotelFolder?: string;
  localFolderPath?: string;
  scope?: DeduplicateScope;
  similarityThreshold?: number;
  keeperMode?: KeeperPriorityMode;
  forceRescan?: boolean;
}): Promise<ScanDuplicatesResponse> {
  const res = await fetch('/api/image-tools/scan-duplicates', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(
      err.message || 'Không thể quét ảnh trùng trên thư mục ổ cứng.',
    );
  }
  return res.json();
}

export async function cleanDuplicatesOnDisk(params: {
  hotelFolder?: string;
  localFolderPath?: string;
  action: 'backup' | 'delete';
  duplicateRelativePaths: string[];
  renumberAiFiles?: boolean;
  similarityThreshold?: number;
  totalScanned?: number;
  keeperMode?: KeeperPriorityMode;
}): Promise<CleanDuplicatesDiskResponse> {
  const res = await fetch('/api/image-tools/clean-duplicates-disk', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(
      err.message || 'Không thể dọn dẹp ảnh trùng trên ổ cứng.',
    );
  }
  return res.json();
}

// ==================== GOOGLE FLOW AUTOMATION API ====================

export function createGoogleFlowSocket(): Socket {
  return io('/google-flow', {
    path: '/socket.io',
    transports: ['websocket', 'polling'],
  });
}

export async function getGoogleFlowStatus(): Promise<FlowGlobalState> {
  const res = await fetch('/api/google-flow/status');
  if (!res.ok) {
    throw new Error('Không lấy được trạng thái Google Flow.');
  }
  return res.json();
}

export async function checkGoogleFlowCdp(
  cdpUrl?: string,
  targetTabId?: string,
): Promise<CdpStatusResponse> {
  const params = new URLSearchParams();
  if (cdpUrl) params.set('cdpUrl', cdpUrl);
  if (targetTabId) params.set('targetTabId', targetTabId);
  const res = await fetch(`/api/google-flow/cdp-status?${params.toString()}`);
  if (!res.ok) {
    throw new Error(
      await parseHttpErrorDetail(res, 'Không kiểm tra được cổng Chrome CDP.'),
    );
  }
  return res.json();
}

export async function launchWorkingChrome(
  cdpUrl?: string,
  targetUrl?: string,
): Promise<CdpStatusResponse> {
  const res = await fetch('/api/google-flow/launch-chrome', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ cdpUrl, targetUrl }),
  });
  if (!res.ok) {
    throw new Error(
      await parseHttpErrorDetail(res, 'Không mở được cửa sổ Chrome làm việc.'),
    );
  }
  return res.json();
}

export async function clearGoogleFlowLogs(): Promise<void> {
  await fetch('/api/google-flow/logs/clear', { method: 'POST' });
}

export async function controlFlowTask(
  task: 'task1' | 'task2',
  action: 'start' | 'pause' | 'resume' | 'stop',
  payload?: FlowTask1Config | FlowTask2Config,
): Promise<FlowTaskState> {
  const res = await fetch(`/api/google-flow/${task}/${action}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: payload ? JSON.stringify(payload) : undefined,
  });
  if (!res.ok) {
    throw new Error(
      await parseHttpErrorDetail(res, `Lỗi thực hiện ${task}/${action}`),
    );
  }
  return res.json();
}

export async function replyTask2ResolutionFallback(
  payload: ReplyResolutionFallbackPayload,
): Promise<{ accepted: boolean }> {
  const res = await fetch('/api/google-flow/task2/reply-resolution-fallback', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    throw new Error('Không gửi được phản hồi chọn độ phân giải thay thế.');
  }
  return res.json();
}

export async function setTask2DownloadMode(mode: Task2DownloadMode): Promise<{
  downloadMode: Task2DownloadMode;
  state: FlowTaskState;
}> {
  const res = await fetch('/api/google-flow/task2/set-mode', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ mode }),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(
      err.message || 'Không đổi được chế độ tải xuống Công việc 2.',
    );
  }
  return res.json();
}

export async function getFlowFallbackRecords(): Promise<FlowFallbackRecord[]> {
  const res = await fetch('/api/google-flow/fallback-records');
  if (!res.ok) {
    throw new Error('Không lấy được danh sách file xuất thay thế 1K/4K.');
  }
  return res.json();
}

export async function clearFlowFallbackRecords(): Promise<FlowFallbackRecord[]> {
  const res = await fetch('/api/google-flow/fallback-records/clear', {
    method: 'POST',
  });
  if (!res.ok) {
    throw new Error('Không xóa được lịch sử danh sách fallback.');
  }
  return res.json();
}

export async function getPendingChromeDownloadsCount(): Promise<PendingChromeDownloadsResponse> {
  const res = await fetch('/api/google-flow/pending-chrome-downloads-count');
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.message || 'Không kiểm tra được số ảnh đang chờ trong Downloads.');
  }
  return res.json();
}

export async function harvestChromeDownloads(
  payload: HarvestChromeDownloadsRequest,
): Promise<HarvestChromeDownloadsResponse> {
  const res = await fetch('/api/google-flow/harvest-chrome-downloads', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.message || 'Không thu hồi & khớp thư mục được các ảnh trong Downloads.');
  }
  return res.json();
}

export async function openFlowEditUrl(params: {
  cdpUrl?: string;
  targetTabId?: string;
  editUrl: string;
}): Promise<{ opened: boolean }> {
  const res = await fetch('/api/google-flow/open-url', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.message || 'Không mở được link ảnh trên Chrome CDP.');
  }
  return res.json();
}

export async function retry1KRecordsToHigherRes(params: {
  cdpUrl: string;
  targetTabId?: string;
  saveDirectory?: string;
  delayMs?: number;
  refreshOnUpscaleErrorCount?: number;
}): Promise<FlowTaskState> {
  const res = await fetch('/api/google-flow/task2/retry-1k-upgrade', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(
      err.message ||
        'Không bắt đầu được quá trình tải lại lên 2K/4K cho các file 1K.',
    );
  }
  return res.json();
}

// ==================== NANO BANANA 2K API STUDIO ====================

export async function getNanoBananaState(): Promise<NanoBananaJobState> {
  const res = await fetch('/api/google-flow/api-studio/state');
  if (!res.ok) {
    throw new Error(
      await parseHttpErrorDetail(res, 'Không lấy được trạng thái API Studio.'),
    );
  }
  return res.json();
}

export async function getNanoBananaPresets(): Promise<{
  version?: string;
  defaultConfig: StudioGenerationConfig;
  minimalistDeclutterRule?: string;
  essentialPreservationRule?: string;
  roomPresets: Record<
    SceneCategoryKey,
    {
      category: SceneCategoryKey;
      labelVi: string;
      defaultSlot: 'banana_pro' | 'banana_2_1';
      defaultPrompt: string;
    }
  >;
  singleFlowPresets?: Array<{
    id: string;
    labelVi: string;
    category: SceneCategoryKey;
    prompt: string;
  }>;
}> {
  const res = await fetch('/api/google-flow/api-studio/presets');
  if (!res.ok) {
    throw new Error(
      await parseHttpErrorDetail(res, 'Không tải được bộ Prompt mặc định.'),
    );
  }
  return res.json();
}

export async function checkNanoBananaQuota(
  geminiApiKey?: string,
): Promise<NanoBananaQuotaCheckResponse> {
  let res: Response;
  try {
    res = await fetch('/api/google-flow/api-studio/check-quota', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ geminiApiKey }),
    });
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    throw new Error(`Không kết nối được tới máy chủ Backend: ${reason}`);
  }
  if (!res.ok) {
    throw new Error(
      await parseHttpErrorDetail(res, 'Không kiểm tra được Quota tạo ảnh.'),
    );
  }
  return res.json();
}

export async function scanNanoBananaFolders(params: {
  rootDirPath: string;
  aspectRatio?: StudioAspectRatio;
  outputResolution?: StudioOutputResolution;
  saveMode?: StudioSaveMode;
}): Promise<ScanStudioFoldersResponse> {
  const res = await fetch('/api/google-flow/api-studio/scan-folders', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
  if (!res.ok) {
    throw new Error(
      await parseHttpErrorDetail(res, 'Không quét được cấu trúc thư mục ảnh.'),
    );
  }
  return res.json();
}

export async function startNanoBananaBatch(
  payload: StartNanoBananaBatchRequest,
): Promise<NanoBananaJobState> {
  const res = await fetch('/api/google-flow/api-studio/start', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    throw new Error(
      await parseHttpErrorDetail(res, 'Không khởi chạy được Nano Banana API Studio.'),
    );
  }
  return res.json();
}

export async function stopNanoBananaBatch(): Promise<NanoBananaJobState> {
  const res = await fetch('/api/google-flow/api-studio/stop', {
    method: 'POST',
  });
  if (!res.ok) {
    throw new Error(
      await parseHttpErrorDetail(res, 'Không dừng được tiến trình API Studio.'),
    );
  }
  return res.json();
}

// ==================== MULTI-FOLDER FLOW ULTRA STATION ====================

export async function getMultiStationState(): Promise<MultiStationState> {
  const res = await fetch('/api/google-flow/multi-station/state');
  if (!res.ok) {
    throw new Error(
      await parseHttpErrorDetail(res, 'Không lấy được trạng thái Trạm Đa Thư Mục.'),
    );
  }
  return res.json();
}

export async function getActiveFlowUrl(
  cdpUrl?: string,
  targetTabId?: string,
): Promise<ActiveFlowUrlResponse> {
  const params = new URLSearchParams();
  if (cdpUrl) params.set('cdpUrl', cdpUrl);
  if (targetTabId) params.set('targetTabId', targetTabId);
  const res = await fetch(
    `/api/google-flow/multi-station/active-url?${params.toString()}`,
  );
  if (!res.ok) {
    throw new Error(
      await parseHttpErrorDetail(
        res,
        'Không đọc được URL tab Google Flow đang mở trên Chrome.',
      ),
    );
  }
  return res.json();
}

export async function openMultiStationUrl(params: {
  cdpUrl?: string;
  targetTabId?: string;
  url: string;
}): Promise<{ opened: boolean }> {
  const res = await fetch('/api/google-flow/multi-station/open-url', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
  if (!res.ok) {
    throw new Error(
      await parseHttpErrorDetail(res, 'Không mở được link trên Chrome Port 9222.'),
    );
  }
  return res.json();
}

export async function scanMultiStationFolders(params: {
  rootDirPath: string;
  cdpUrl?: string;
  targetTabId?: string;
  aspectRatio?: StudioAspectRatio;
  outputResolution?: StudioOutputResolution;
  saveMode?: StudioSaveMode;
}): Promise<MultiStationScanResponse> {
  const res = await fetch('/api/google-flow/multi-station/scan', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
  if (!res.ok) {
    throw new Error(
      await parseHttpErrorDetail(res, 'Không quét được thư mục dự án.'),
    );
  }
  return res.json();
}

export async function saveMultiStationLinks(
  rootDirPath: string,
  links: Record<string, SavedFolderLinkEntry>,
): Promise<{ saved: boolean }> {
  const res = await fetch('/api/google-flow/multi-station/save-links', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ rootDirPath, links }),
  });
  if (!res.ok) {
    throw new Error(
      await parseHttpErrorDetail(res, 'Không lưu được danh sách Link thư mục.'),
    );
  }
  return res.json();
}

export async function startMultiStationRun(
  payload: StartMultiStationRequest,
): Promise<MultiStationState> {
  const res = await fetch('/api/google-flow/multi-station/start', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    throw new Error(
      await parseHttpErrorDetail(
        res,
        'Không khởi chạy được Trạm Tự Động Hóa Đa Thư Mục.',
      ),
    );
  }
  return res.json();
}

export async function stopMultiStationRun(): Promise<MultiStationState> {
  const res = await fetch('/api/google-flow/multi-station/stop', {
    method: 'POST',
  });
  if (!res.ok) {
    throw new Error(
      await parseHttpErrorDetail(res, 'Không dừng được Trạm Đa Thư Mục.'),
    );
  }
  return res.json();
}

// ==================== PROMPT LIBRARY CRUD API ====================

export async function getPromptTemplates(): Promise<PromptLibraryListResponse> {
  const res = await fetch('/api/google-flow/prompt-templates');
  if (!res.ok) {
    throw new Error(
      await parseHttpErrorDetail(res, 'Không tải được Thư viện Prompt.'),
    );
  }
  return res.json();
}

export async function updatePromptTemplate(
  id: string,
  payload: UpdatePromptTemplatePayload,
): Promise<{ template: PromptTemplateItem; templates: PromptTemplateItem[] }> {
  const res = await fetch(
    `/api/google-flow/prompt-templates/${encodeURIComponent(id)}`,
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    },
  );
  if (!res.ok) {
    throw new Error(
      await parseHttpErrorDetail(res, 'Không lưu được chỉnh sửa mẫu Prompt.'),
    );
  }
  return res.json();
}

export async function createPromptTemplate(
  payload: CreatePromptTemplatePayload,
): Promise<{ template: PromptTemplateItem; templates: PromptTemplateItem[] }> {
  const res = await fetch('/api/google-flow/prompt-templates', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    throw new Error(
      await parseHttpErrorDetail(res, 'Không tạo được mẫu Prompt mới.'),
    );
  }
  return res.json();
}

export async function deleteOrResetPromptTemplate(id: string): Promise<{
  action: 'reset' | 'deleted';
  template?: PromptTemplateItem;
  deletedId?: string;
  templates: PromptTemplateItem[];
}> {
  const res = await fetch(
    `/api/google-flow/prompt-templates/${encodeURIComponent(id)}`,
    {
      method: 'DELETE',
    },
  );
  if (!res.ok) {
    throw new Error(
      await parseHttpErrorDetail(
        res,
        'Không xóa hoặc khôi phục được mẫu Prompt.',
      ),
    );
  }
  return res.json();
}

export async function resetAllPromptTemplates(
  keepCustomTemplates = true,
): Promise<{ resetCount: number; templates: PromptTemplateItem[] }> {
  const res = await fetch('/api/google-flow/prompt-templates/reset-all', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ keepCustomTemplates }),
  });
  if (!res.ok) {
    throw new Error(
      await parseHttpErrorDetail(
        res,
        'Không khôi phục được toàn bộ thư viện Prompt về mặc định.',
      ),
    );
  }
  return res.json();
}

export async function importPromptTemplates(
  payload: ImportPromptLibraryPayload,
): Promise<{
  importedOverrides: number;
  importedCustom: number;
  templates: PromptTemplateItem[];
}> {
  const res = await fetch('/api/google-flow/prompt-templates/import', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    throw new Error(
      await parseHttpErrorDetail(res, 'Không nhập được file JSON Thư viện Prompt.'),
    );
  }
  return res.json();
}

export async function getPromptMatrix(): Promise<PromptMatrixResponse> {
  const res = await fetch('/api/google-flow/prompt-templates/matrix');
  if (!res.ok) {
    throw new Error(
      await parseHttpErrorDetail(res, 'Không tải được ma trận 36 Prompt.'),
    );
  }
  return res.json();
}

export async function updateMatrixPrompt(payload: {
  folderCode: PromptFolderCode;
  timeOfDay: PromptTimeOfDay;
  prompt: string;
}): Promise<{
  entry: FolderPromptMatrixEntry;
  entries: FolderPromptMatrixEntry[];
}> {
  const res = await fetch('/api/google-flow/prompt-templates/matrix', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    throw new Error(
      await parseHttpErrorDetail(res, 'Không lưu được Prompt theo thư mục & khung giờ.'),
    );
  }
  return res.json();
}

export async function updateFolderDefaultTime(payload: {
  folderCode: PromptFolderCode;
  defaultTimeOfDay: PromptTimeOfDay;
}): Promise<{
  entry: FolderPromptMatrixEntry;
  entries: FolderPromptMatrixEntry[];
}> {
  const res = await fetch('/api/google-flow/prompt-templates/matrix/default-time', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    throw new Error(
      await parseHttpErrorDetail(res, 'Không cập nhật được khung giờ mặc định.'),
    );
  }
  return res.json();
}

export async function resetFolderMatrixPrompts(
  folderCode?: PromptFolderCode,
): Promise<{
  resetCount: number;
  entries: FolderPromptMatrixEntry[];
}> {
  const res = await fetch('/api/google-flow/prompt-templates/matrix/reset-folder', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(folderCode ? { folderCode } : {}),
  });
  if (!res.ok) {
    throw new Error(
      await parseHttpErrorDetail(res, 'Không khôi phục được Prompt thư mục.'),
    );
  }
  return res.json();
}

// ==================== NOL YANOLJA API ====================

export function createYanoljaSocket(): Socket {
  return io('/yanolja', {
    path: '/socket.io',
    transports: ['websocket', 'polling'],
  });
}

export async function getYanoljaStatus(): Promise<YanoljaJobState> {
  const res = await fetch('/api/yanolja/status');
  if (!res.ok) {
    throw new Error('Không lấy được trạng thái NOL Yanolja.');
  }
  return res.json();
}

export async function startYanoljaJob(params: {
  url: string;
  preserveOriginal: boolean;
  convertToJpg: boolean;
  keepCountInFolderName: boolean;
}): Promise<YanoljaJobState> {
  const res = await fetch('/api/yanolja/start', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.message || 'Không bắt đầu được tác vụ NOL Yanolja.');
  }
  return res.json();
}

export async function controlYanoljaJob(
  action: 'pause' | 'resume' | 'stop' | 'continue',
): Promise<unknown> {
  const res = await fetch(`/api/yanolja/${action}`, { method: 'POST' });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.message || `Không thực hiện được lệnh ${action}.`);
  }
  return res.json();
}

export async function openYanoljaFolder(jobId?: string): Promise<void> {
  await fetch('/api/yanolja/open-folder', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jobId }),
  });
}

export function getYanoljaZipUrl(jobId: string): string {
  return `/api/yanolja/download-zip/${encodeURIComponent(jobId)}`;
}

// ==================== MULTI-LINK STAY BATCH API ====================

export function createStayBatchSocket(): Socket {
  return io('/stay-batch', {
    path: '/socket.io',
    transports: ['websocket', 'polling'],
  });
}

export async function getStayBatchStatus(): Promise<StayBatchJobState> {
  const res = await fetch('/api/stay-batch/status');
  if (!res.ok) {
    throw new Error('Không lấy được trạng thái phiên tải hàng loạt.');
  }
  return res.json();
}

export async function startStayBatch(
  payload: StartStayBatchPayload,
): Promise<StayBatchJobState> {
  const res = await fetch('/api/stay-batch/start', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(
      err.message || 'Không bắt đầu được tiến trình tải đa link.',
    );
  }
  return res.json();
}

export async function stopStayBatch(): Promise<{
  stopped: boolean;
  message: string;
}> {
  const res = await fetch('/api/stay-batch/stop', { method: 'POST' });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.message || 'Không thể dừng tiến trình tải hàng loạt.');
  }
  return res.json();
}

export async function continueStayBatchVerification(): Promise<{
  resumed: boolean;
  message: string;
}> {
  const res = await fetch('/api/stay-batch/continue', { method: 'POST' });
  if (!res.ok) {
    throw new Error('Không thể gửi tín hiệu tiếp tục xác minh.');
  }
  return res.json();
}

export async function openStayBatchFolder(
  batchId?: string,
): Promise<{ opened: boolean; path: string }> {
  const res = await fetch('/api/stay-batch/open-folder', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ batchId }),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.message || 'Không mở được thư mục hợp nhất trên máy.');
  }
  return res.json();
}

export function getStayBatchZipUrl(batchId: string, folder?: string): string {
  const base = `/api/stay-batch/download-zip/${encodeURIComponent(batchId)}`;
  return folder ? `${base}?folder=${encodeURIComponent(folder)}` : base;
}

// ==================== AI SCENE & ROOM CLASSIFIER API ====================

export function createSceneClassifierSocket(): Socket {
  return io('/scene-classifier', {
    path: '/socket.io',
    transports: ['websocket', 'polling'],
  });
}

export function getScenePreviewUrl(
  filePath: string,
  opts?: { w?: number; full?: boolean },
): string {
  const params = new URLSearchParams({ path: filePath });
  if (opts?.full) {
    params.set('full', '1');
  } else if (opts?.w) {
    params.set('w', String(opts.w));
  }
  return `/api/image-tools/preview?${params.toString()}`;
}

export async function scanSceneClassification(payload: {
  rootDirPath: string;
  useCenterCrop?: boolean;
  geminiApiKey?: string;
  geminiTurbo?: boolean;
  useGeminiFallback?: boolean;
}): Promise<SceneClassifyScanResponse> {
  const res = await fetch('/api/image-tools/classify-scan', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    throw new Error(
      await parseHttpErrorDetail(
        res,
        'Không thể quét phân loại AI cho thư mục ảnh.',
      ),
    );
  }
  return res.json();
}

async function parseHttpErrorDetail(
  res: Response,
  fallbackMsg: string,
): Promise<string> {
  const rawText = await res.text().catch(() => '');
  if (rawText) {
    try {
      const parsed = JSON.parse(rawText) as {
        message?: string | string[];
        error?: string;
      };
      const detail = Array.isArray(parsed?.message)
        ? parsed.message.join(', ')
        : parsed?.message || parsed?.error;
      if (detail) {
        return `HTTP ${res.status}: ${detail}`;
      }
    } catch {
      const snippet = rawText.replace(/\s+/g, ' ').trim().slice(0, 180);
      if (snippet) {
        return `HTTP ${res.status}: ${snippet}`;
      }
    }
  }
  return `HTTP ${res.status}: ${fallbackMsg}`;
}

export async function getGeminiConfig(): Promise<GeminiConfigStatus> {
  let res: Response;
  try {
    res = await fetch('/api/image-tools/gemini-config');
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    throw new Error(`Không kết nối được tới máy chủ Backend: ${reason}`);
  }
  if (!res.ok) {
    throw new Error(
      await parseHttpErrorDetail(res, 'Không lấy được trạng thái khóa Gemini.'),
    );
  }
  return res.json();
}

export async function testGeminiKey(
  geminiApiKey?: string,
): Promise<GeminiTestResult> {
  let res: Response;
  try {
    res = await fetch('/api/image-tools/gemini-test', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ geminiApiKey }),
    });
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    throw new Error(`Không kết nối được tới máy chủ Backend: ${reason}`);
  }
  if (!res.ok) {
    throw new Error(
      await parseHttpErrorDetail(res, 'Không kiểm tra được Gemini Key.'),
    );
  }
  return res.json();
}

export async function getGeminiPoolStatus(): Promise<GeminiPoolStatusResponse> {
  const res = await fetch('/api/image-tools/gemini-pool');
  if (!res.ok) {
    throw new Error(
      await parseHttpErrorDetail(res, 'Không tải được trạng thái Pool 6 Keys.'),
    );
  }
  return res.json();
}

export async function addGeminiPoolKey(payload: {
  label?: string;
  apiKey: string;
  projectNumber?: string;
}): Promise<GeminiPoolStatusResponse> {
  const res = await fetch('/api/image-tools/gemini-pool/keys', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    throw new Error(
      await parseHttpErrorDetail(res, 'Không thêm được API Key vào Pool.'),
    );
  }
  return res.json();
}

export async function toggleGeminiPoolKey(
  id: string,
  updates: { enabled?: boolean; label?: string },
): Promise<GeminiPoolStatusResponse> {
  const res = await fetch(
    `/api/image-tools/gemini-pool/keys/${encodeURIComponent(id)}`,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(updates),
    },
  );
  if (!res.ok) {
    throw new Error(
      await parseHttpErrorDetail(res, 'Không cập nhật được trạng thái Key.'),
    );
  }
  return res.json();
}

export async function removeGeminiPoolKey(
  id: string,
): Promise<GeminiPoolStatusResponse> {
  const res = await fetch(
    `/api/image-tools/gemini-pool/keys/${encodeURIComponent(id)}`,
    { method: 'DELETE' },
  );
  if (!res.ok) {
    throw new Error(
      await parseHttpErrorDetail(res, 'Không xóa được API Key khỏi Pool.'),
    );
  }
  return res.json();
}

export async function testGeminiKeyPool(): Promise<GeminiPoolTestResponse> {
  const res = await fetch('/api/image-tools/gemini-test-pool', {
    method: 'POST',
  });
  if (!res.ok) {
    throw new Error(
      await parseHttpErrorDetail(
        res,
        'Không kiểm tra được sức khỏe toàn bộ Pool Key.',
      ),
    );
  }
  return res.json();
}

// ==================== GLOBAL AI HUB & TUNABLE LOAD BALANCER API ====================

export async function getAiHubStatus(): Promise<AiHubStatusResponse> {
  const res = await fetch('/api/ai-hub/status');
  if (!res.ok) {
    throw new Error(
      await parseHttpErrorDetail(
        res,
        'Không tải được cấu hình Trung tâm API & Cân bằng tải.',
      ),
    );
  }
  return res.json();
}

export async function updateAiHubSettings(payload: {
  masterEnabled?: boolean;
  loadBalancer?: Partial<AiLoadBalancerConfig>;
  workflowSwitches?: Partial<
    Record<AiWorkflowKey, Partial<AiWorkflowSwitchItem>>
  >;
}): Promise<AiHubStatusResponse> {
  const res = await fetch('/api/ai-hub/settings', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    throw new Error(
      await parseHttpErrorDetail(res, 'Không cập nhật được cấu hình AI Hub.'),
    );
  }
  return res.json();
}

export async function resetAiHubLoadBalancer(): Promise<AiHubStatusResponse> {
  const res = await fetch('/api/ai-hub/settings/reset', { method: 'POST' });
  if (!res.ok) {
    throw new Error(
      await parseHttpErrorDetail(
        res,
        'Không khôi phục được cấu hình mặc định Bộ cân bằng tải.',
      ),
    );
  }
  return res.json();
}

export async function updateAiHubWorkflowSwitch(
  workflowKey: AiWorkflowKey,
  payload: Partial<AiWorkflowSwitchItem>,
): Promise<AiHubStatusResponse> {
  const res = await fetch(
    `/api/ai-hub/workflows/${encodeURIComponent(workflowKey)}`,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    },
  );
  if (!res.ok) {
    throw new Error(
      await parseHttpErrorDetail(
        res,
        'Không cập nhật được công tắc công việc.',
      ),
    );
  }
  return res.json();
}

export async function addAiHubKey(payload: {
  label?: string;
  apiKey: string;
  projectNumber?: string;
}): Promise<AiHubStatusResponse> {
  const res = await fetch('/api/ai-hub/keys', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    throw new Error(
      await parseHttpErrorDetail(res, 'Không thêm được API Key mới.'),
    );
  }
  return res.json();
}

export async function toggleAiHubKey(
  id: string,
  payload: { enabled?: boolean; label?: string },
): Promise<AiHubStatusResponse> {
  const res = await fetch(`/api/ai-hub/keys/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    throw new Error(
      await parseHttpErrorDetail(res, 'Không cập nhật được API Key.'),
    );
  }
  return res.json();
}

export async function removeAiHubKey(id: string): Promise<AiHubStatusResponse> {
  const res = await fetch(`/api/ai-hub/keys/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
  if (!res.ok) {
    throw new Error(
      await parseHttpErrorDetail(res, 'Không xóa được API Key khỏi Pool.'),
    );
  }
  return res.json();
}

export async function testAiHubKeys(): Promise<AiHubTestKeysResponse> {
  const res = await fetch('/api/ai-hub/test-keys', { method: 'POST' });
  if (!res.ok) {
    throw new Error(
      await parseHttpErrorDetail(
        res,
        'Không kiểm tra được sức khỏe toàn bộ 6 API Keys.',
      ),
    );
  }
  return res.json();
}

// ==================== ACTIVITY HISTORY API ====================

export async function getActivityLogs(): Promise<ActivityLogEntry[]> {
  const res = await fetch('/api/activity-log');
  if (!res.ok) {
    throw new Error('Không tải được nhật ký sử dụng.');
  }
  return res.json();
}

export async function recordActivityLog(
  payload: CreateActivityLogPayload,
): Promise<ActivityLogEntry> {
  const res = await fetch('/api/activity-log', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    throw new Error('Không ghi được nhật ký hoạt động.');
  }
  return res.json();
}

export async function deleteActivityLog(id: string): Promise<void> {
  const res = await fetch(`/api/activity-log/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
  if (!res.ok) {
    throw new Error('Không xóa được dòng nhật ký.');
  }
}

export async function clearActivityLogs(): Promise<void> {
  const res = await fetch('/api/activity-log', {
    method: 'DELETE',
  });
  if (!res.ok) {
    throw new Error('Không xóa được toàn bộ nhật ký.');
  }
}

export async function cancelSceneClassification(
  scanId?: string,
): Promise<{ cancelled: boolean; message: string }> {
  const res = await fetch('/api/image-tools/classify-cancel', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ scanId }),
  });
  if (!res.ok) {
    throw new Error('Không thể gửi lệnh dừng quét AI.');
  }
  return res.json();
}

export async function applySceneClassification(
  payload: SceneClassifyApplyRequest,
): Promise<SceneClassifyApplyResponse> {
  const res = await fetch('/api/image-tools/classify-apply', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    throw new Error(
      await parseHttpErrorDetail(
        res,
        'Không thể xuất thư mục đã phân loại.',
      ),
    );
  }
  return res.json();
}

export async function openImageToolsLocalFolder(
  folderPath: string,
): Promise<{ opened: boolean; path: string }> {
  const res = await fetch('/api/image-tools/open-local-folder', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ folderPath }),
  });
  if (!res.ok) {
    throw new Error(
      await parseHttpErrorDetail(res, 'Không mở được thư mục trên máy.'),
    );
  }
  return res.json();
}

// ==================== NAVER MAP NEARBY API ====================

export function createNaverMapSocket(): Socket {
  return io('/naver-map', {
    path: '/socket.io',
    transports: ['websocket', 'polling'],
  });
}

export async function getNaverMapStatus(): Promise<{
  job: NaverMapJobState;
  cdp: NaverMapCdpStatus;
}> {
  const res = await fetch('/api/naver-map/status');
  if (!res.ok) {
    throw new Error('Không lấy được trạng thái Naver Map.');
  }
  return res.json();
}

export async function checkNaverMapCdp(
  cdpUrl?: string,
): Promise<NaverMapCdpStatus> {
  const params = new URLSearchParams();
  if (cdpUrl) params.set('cdpUrl', cdpUrl);
  const res = await fetch(`/api/naver-map/cdp-status?${params.toString()}`);
  if (!res.ok) {
    throw new Error('Không kiểm tra được cổng Chrome 9222.');
  }
  return res.json();
}

export async function openNaverMapChrome(
  cdpUrl?: string,
  mapProvider?: NearbyMapProvider,
  targetUrl?: string,
): Promise<NaverMapCdpStatus> {
  const res = await fetch('/api/naver-map/open-chrome', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ cdpUrl, mapProvider, targetUrl }),
  });
  if (!res.ok) {
    throw new Error(
      await parseHttpErrorDetail(
        res,
        mapProvider === 'google'
          ? 'Không mở được Google Maps trên Chrome 9222.'
          : 'Không mở được Naver Map trên Chrome 9222.',
      ),
    );
  }
  return res.json();
}

export async function startNaverMapJob(
  payload: StartNaverMapPayload,
): Promise<NaverMapJobState> {
  const res = await fetch('/api/naver-map/start', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(
      err.message || 'Không bắt đầu được tiến trình quét Naver Map.',
    );
  }
  return res.json();
}

export async function stopNaverMapJob(): Promise<{ stopped: boolean }> {
  const res = await fetch('/api/naver-map/stop', { method: 'POST' });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.message || 'Không thể gửi lệnh dừng.');
  }
  return res.json();
}

export async function deleteNaverMapPhoto(params: {
  jobId?: string;
  placeId: string;
  photoId: string;
}): Promise<NaverMapJobState> {
  const res = await fetch('/api/naver-map/delete-photo', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.message || 'Không thể xóa ảnh.');
  }
  return res.json();
}

export async function openNaverMapFolder(
  jobId?: string,
  folderPath?: string,
): Promise<void> {
  const res = await fetch('/api/naver-map/open-folder', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jobId, folderPath }),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.message || 'Không mở được thư mục lưu trữ.');
  }
}

export async function getNaverMapSession(): Promise<{
  job: NaverMapJobState;
  cdp: NaverMapCdpStatus;
}> {
  const res = await fetch('/api/naver-map/session');
  if (!res.ok) {
    throw new Error('Không lấy được phiên làm việc Naver Map.');
  }
  return res.json();
}

export async function clearNaverMapSession(): Promise<NaverMapJobState> {
  const res = await fetch('/api/naver-map/clear-session', {
    method: 'POST',
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.message || 'Không xóa được phiên làm việc.');
  }
  return res.json();
}

export async function toggleNaverMapPlace(params: {
  jobId?: string;
  placeId: string;
  selected: boolean;
}): Promise<NaverMapJobState> {
  const res = await fetch('/api/naver-map/toggle-place', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.message || 'Không cập nhật được lựa chọn địa điểm.');
  }
  return res.json();
}

export async function toggleAllNaverMapPlaces(params: {
  jobId?: string;
  selected: boolean;
}): Promise<NaverMapJobState> {
  const res = await fetch('/api/naver-map/toggle-all', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.message || 'Không cập nhật được tất cả lựa chọn.');
  }
  return res.json();
}

export async function renameNaverMapPlace(params: {
  jobId?: string;
  placeId: string;
  newNameEn: string;
}): Promise<NaverMapJobState> {
  const res = await fetch('/api/naver-map/rename-place', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.message || 'Không đổi được tên tiếng Anh địa điểm.');
  }
  return res.json();
}

export async function recalculateNaverMapDistance(params: {
  jobId?: string;
  referenceBuilding: string;
  mapProvider?: NearbyMapProvider;
}): Promise<NaverMapJobState> {
  const res = await fetch('/api/naver-map/recalculate-distance', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(
      err.message || 'Không tính được khoảng cách km từ tòa nhà gốc.',
    );
  }
  return res.json();
}

export function getNaverMapZipUrl(jobId: string): string {
  return `/api/naver-map/download-zip/${encodeURIComponent(jobId)}`;
}

export class NaverMapApiError extends Error {
  status?: number;
  isNetworkError: boolean;

  constructor(message: string, opts?: { status?: number; isNetworkError?: boolean }) {
    super(message);
    this.name = 'NaverMapApiError';
    this.status = opts?.status;
    this.isNetworkError = Boolean(opts?.isNetworkError);
  }
}

export async function restoreNaverMapSelection(params: {
  jobId?: string;
  selections: Record<string, boolean>;
}): Promise<NaverMapJobState> {
  const res = await fetch('/api/naver-map/restore-selection', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.message || 'Không khôi phục được lựa chọn địa điểm.');
  }
  return res.json();
}

export async function finalizeNaverMapImages(
  payload: FinalizeNaverMapPayload,
): Promise<FinalizeNaverMapResponse> {
  let res: Response;
  try {
    res = await fetch('/api/naver-map/finalize-images', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
  } catch (err) {
    throw new NaverMapApiError(
      err instanceof Error ? err.message : 'Không kết nối được tới máy chủ.',
      { isNetworkError: true },
    );
  }

  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    const isUnavailable = [404, 502, 503, 504].includes(res.status);
    throw new NaverMapApiError(
      err.message || 'Không thể chốt và tạo thư mục ảnh tổng hợp.',
      { status: res.status, isNetworkError: isUnavailable },
    );
  }

  return res.json();
}

export function getPinterestProxyUrl(url: string): string {
  return `/api/naver-map/pinterest-proxy?url=${encodeURIComponent(url)}`;
}

export async function searchPinterestWeb(
  payload: PinterestSearchRequest,
): Promise<PinterestSearchResponse> {
  const res = await fetch('/api/naver-map/pinterest-search', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    throw new Error(
      await parseHttpErrorDetail(res, 'Không tìm kiếm được ảnh trên Pinterest.'),
    );
  }
  return res.json();
}

export async function addPinterestPhotosToPlace(params: {
  jobId?: string;
  placeId: string;
  mode: 'append' | 'replace';
  items: Array<{
    imageUrl: string;
    highResUrl?: string;
    pinUrl?: string;
    wideShotReason?: string;
  }>;
}): Promise<{
  job: NaverMapJobState;
  previousPhotos: NaverMapPhoto[];
  addedPhotos: NaverMapPhoto[];
}> {
  const res = await fetch('/api/naver-map/place/add-pinterest-photos', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
  if (!res.ok) {
    throw new Error(
      await parseHttpErrorDetail(res, 'Không thêm được ảnh Pinterest vào địa điểm.'),
    );
  }
  return res.json();
}

export async function restoreNaverMapPlacePhotos(params: {
  jobId?: string;
  placeId: string;
  photos: NaverMapPhoto[];
  removeAddedFilePaths?: string[];
}): Promise<NaverMapJobState> {
  const res = await fetch('/api/naver-map/place/restore-photos', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
  if (!res.ok) {
    throw new Error(
      await parseHttpErrorDetail(res, 'Không khôi phục được danh sách ảnh địa điểm.'),
    );
  }
  return res.json();
}

export async function addCustomPinterestPlace(params: {
  jobId?: string;
  placeNameEn: string;
  searchQuery?: string;
  items: Array<{
    imageUrl: string;
    highResUrl?: string;
    pinUrl?: string;
    wideShotReason?: string;
  }>;
}): Promise<{
  job: NaverMapJobState;
  place: NaverMapPlace;
}> {
  const res = await fetch('/api/naver-map/pinterest-add-custom-place', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
  if (!res.ok) {
    throw new Error(
      await parseHttpErrorDetail(res, 'Không thêm được địa điểm từ Pinterest.'),
    );
  }
  return res.json();
}

// ==================== AGODA EXTRANET PHOTO SORTER API ====================

export function createAgodaSorterSocket(): Socket {
  return io('/agoda-sorter', {
    path: '/socket.io',
    transports: ['websocket', 'polling'],
  });
}

export function getAgodaThumbProxyUrl(url: string): string {
  return `/api/agoda-sorter/thumb-proxy?url=${encodeURIComponent(url)}`;
}

export async function getAgodaSorterStatus(): Promise<{
  state: AgodaSorterState;
  cdp: AgodaCdpStatus;
}> {
  const res = await fetch('/api/agoda-sorter/status');
  if (!res.ok) {
    throw new Error(
      await parseHttpErrorDetail(res, 'Không lấy được trạng thái Agoda Sorter.'),
    );
  }
  return res.json();
}

export async function checkAgodaSorterCdp(
  cdpUrl?: string,
  targetTabId?: string,
): Promise<AgodaCdpStatus> {
  const params = new URLSearchParams();
  if (cdpUrl) params.set('cdpUrl', cdpUrl);
  if (targetTabId) params.set('targetTabId', targetTabId);
  const res = await fetch(`/api/agoda-sorter/cdp-status?${params.toString()}`);
  if (!res.ok) {
    throw new Error(
      await parseHttpErrorDetail(res, 'Không kiểm tra được Chrome Port 9222.'),
    );
  }
  return res.json();
}

export async function getActiveAgodaTab(cdpUrl?: string): Promise<{
  found: boolean;
  tab?: AgodaTabInfo;
  message: string;
}> {
  const params = new URLSearchParams();
  if (cdpUrl) params.set('cdpUrl', cdpUrl);
  const res = await fetch(`/api/agoda-sorter/active-tab?${params.toString()}`);
  if (!res.ok) {
    throw new Error(
      await parseHttpErrorDetail(res, 'Không đọc được tab Agoda đang mở.'),
    );
  }
  return res.json();
}

export async function launchAgodaWorkingChrome(
  cdpUrl?: string,
  agodaUrl?: string,
  targetUrl?: string,
  forceRestart = false,
): Promise<AgodaCdpStatus> {
  const res = await fetch('/api/agoda-sorter/launch-chrome', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ cdpUrl, agodaUrl, targetUrl, forceRestart }),
  });
  if (!res.ok) {
    throw new Error(
      await parseHttpErrorDetail(res, 'Không mở được Chrome làm việc.'),
    );
  }
  return res.json();
}

export async function restartAgodaWorkingChrome(
  cdpUrl?: string,
  agodaUrl?: string,
  targetUrl?: string,
): Promise<AgodaCdpStatus> {
  const res = await fetch('/api/agoda-sorter/restart-chrome', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ cdpUrl, agodaUrl, targetUrl }),
  });
  if (!res.ok) {
    throw new Error(
      await parseHttpErrorDetail(res, 'Không khởi động lại được Chrome làm việc.'),
    );
  }
  return res.json();
}

export async function startAgodaScanAndRank(
  payload: ScanAndRankAgodaPayload,
): Promise<AgodaSorterState> {
  const res = await fetch('/api/agoda-sorter/scan-and-rank', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    throw new Error(
      await parseHttpErrorDetail(res, 'Không bắt đầu được quét ảnh Agoda.'),
    );
  }
  return res.json();
}

export async function rankAgodaSection(
  payload: RankAgodaSectionPayload,
): Promise<AgodaSorterState> {
  const res = await fetch('/api/agoda-sorter/rank-section', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    throw new Error(
      await parseHttpErrorDetail(res, 'Không phân tích AI được khu vực này.'),
    );
  }
  return res.json();
}

export async function startAgodaApplyOrder(
  payload: ApplyAgodaOrderPayload,
): Promise<AgodaSorterState> {
  const res = await fetch('/api/agoda-sorter/apply-order', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    throw new Error(
      await parseHttpErrorDetail(
        res,
        'Không bắt đầu được sắp xếp ảnh lên Agoda Extranet.',
      ),
    );
  }
  return res.json();
}

export async function stopAgodaSorterJob(): Promise<AgodaSorterState> {
  const res = await fetch('/api/agoda-sorter/stop', { method: 'POST' });
  if (!res.ok) {
    throw new Error(
      await parseHttpErrorDetail(res, 'Không dừng được tiến trình Agoda Sorter.'),
    );
  }
  return res.json();
}

export function getLightThumbUrl(rawUrlOrPath: string, width = 280): string {
  const value = (rawUrlOrPath || '').trim();
  if (!value) return '';
  if (
    value.startsWith('blob:') ||
    value.startsWith('data:') ||
    value.startsWith('http://') ||
    value.startsWith('https://') ||
    value.startsWith('/api/image-tools/thumb')
  ) {
    return value;
  }
  if (
    value.startsWith('/api/image-tools/preview') ||
    value.startsWith('/api/image-tools/local-preview')
  ) {
    try {
      const parsed = new URL(value, 'http://localhost');
      if (parsed.searchParams.get('full') === '1') {
        return value;
      }
      const p =
        parsed.searchParams.get('path') ||
        parsed.searchParams.get('filePath');
      if (p) {
        return `/api/image-tools/thumb?path=${encodeURIComponent(p)}&w=${width}`;
      }
    } catch {
      return value;
    }
  }
  if (value.startsWith('/downloads/')) {
    return `/api/image-tools/thumb?url=${encodeURIComponent(value)}&w=${width}`;
  }
  if (!value.startsWith('/api/')) {
    return `/api/image-tools/thumb?path=${encodeURIComponent(value)}&w=${width}`;
  }
  return value;
}

export async function getStorageStats(): Promise<StorageStatsResponse> {
  const res = await fetch('/api/image-tools/storage-stats');
  if (!res.ok) {
    throw new Error(
      await parseHttpErrorDetail(res, 'Không kiểm tra được dung lượng lưu trữ.'),
    );
  }
  return res.json();
}

export async function runStorageCleanup(
  targets?: StorageCleanupTarget[],
): Promise<StorageCleanupResult> {
  const res = await fetch('/api/image-tools/storage-cleanup', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(targets ? { targets } : {}),
  });
  if (!res.ok) {
    throw new Error(
      await parseHttpErrorDetail(res, 'Không dọn được bộ nhớ đệm / file tạm.'),
    );
  }
  return res.json();
}

export async function runUltraSlimCleanup(): Promise<StorageCleanupResult> {
  const res = await fetch('/api/image-tools/storage-ultra-slim', {
    method: 'POST',
  });
  if (!res.ok) {
    throw new Error(
      await parseHttpErrorDetail(res, 'Không chạy được Chế độ Siêu Nhẹ.'),
    );
  }
  return res.json();
}

export async function updateWorkspaceOutputDir(
  workspaceOutputDir: string | null,
): Promise<{
  workspaceOutputDir: string;
  defaultDownloadsDir: string;
  isExternal: boolean;
}> {
  const res = await fetch('/api/image-tools/workspace-output', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ workspaceOutputDir }),
  });
  if (!res.ok) {
    throw new Error(
      await parseHttpErrorDetail(
        res,
        'Không lưu được đường dẫn thư mục tải ảnh.',
      ),
    );
  }
  return res.json();
}

export async function migrateDownloadsToExternal(targetDir?: string): Promise<{
  sourceDir: string;
  targetDir: string;
  movedFiles: number;
  movedBytes: number;
}> {
  const res = await fetch('/api/image-tools/workspace-output/migrate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(targetDir ? { targetDir } : {}),
  });
  if (!res.ok) {
    throw new Error(
      await parseHttpErrorDetail(
        res,
        'Không di chuyển được ảnh sang thư mục ngoài.',
      ),
    );
  }
  return res.json();
}

export async function cleanDownloadsExplicit(): Promise<{
  freedBytes: number;
  removedFiles: number;
  skippedLockedFiles: number;
  targetDir: string;
}> {
  const res = await fetch('/api/image-tools/workspace-output/clean-downloads', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ confirm: true }),
  });
  if (!res.ok) {
    throw new Error(
      await parseHttpErrorDetail(
        res,
        'Không xóa được thư mục ảnh đã tải.',
      ),
    );
  }
  return res.json();
}

export async function clearAgodaSorterCache(
  propertyId?: string,
): Promise<AgodaCacheClearResponse> {
  const params = new URLSearchParams();
  if (propertyId) params.set('propertyId', propertyId);
  const qs = params.toString();
  const res = await fetch(`/api/agoda-sorter/cache${qs ? `?${qs}` : ''}`, {
    method: 'DELETE',
  });
  if (!res.ok) {
    throw new Error(
      await parseHttpErrorDetail(res, 'Không xóa được cache Agoda Sorter.'),
    );
  }
  return res.json();
}


export async function getBeddingAuditStatus(): Promise<BeddingAuditState> {
  const res = await fetch('/api/agoda-sorter/bedding-audit/status');
  if (!res.ok) {
    throw new Error(
      await parseHttpErrorDetail(
        res,
        'Không lấy được trạng thái Kiểm tra Ga Giường Agoda.',
      ),
    );
  }
  return res.json();
}

export async function startBeddingAuditScan(
  payload: StartBeddingAuditPayload,
): Promise<BeddingAuditState> {
  const res = await fetch('/api/agoda-sorter/bedding-audit/scan', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    throw new Error(
      await parseHttpErrorDetail(
        res,
        'Không bắt đầu được Kiểm tra Ga Giường Agoda.',
      ),
    );
  }
  return res.json();
}

export async function stopBeddingAuditJob(): Promise<BeddingAuditState> {
  const res = await fetch('/api/agoda-sorter/bedding-audit/stop', {
    method: 'POST',
  });
  if (!res.ok) {
    throw new Error(
      await parseHttpErrorDetail(res, 'Không dừng được Kiểm tra Ga Giường.'),
    );
  }
  return res.json();
}

export async function selectWrinkledOnAgoda(
  payload: SelectWrinkledOnAgodaPayload,
): Promise<SelectWrinkledOnAgodaResponse> {
  const res = await fetch('/api/agoda-sorter/bedding-audit/select-on-agoda', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    throw new Error(
      await parseHttpErrorDetail(
        res,
        'Không tích chọn được ảnh lỗi trên Agoda Extranet.',
      ),
    );
  }
  return res.json();
}

export async function exportWrinkledPhotos(
  payload: ExportWrinkledPayload,
): Promise<ExportWrinkledResponse> {
  const res = await fetch('/api/agoda-sorter/bedding-audit/export-wrinkled', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    throw new Error(
      await parseHttpErrorDetail(
        res,
        'Không xuất được thư mục ảnh ga nhăn.',
      ),
    );
  }
  return res.json();
}

export async function openBeddingExportFolder(
  folderPath?: string,
): Promise<{ opened: boolean; path: string }> {
  const res = await fetch('/api/agoda-sorter/bedding-audit/open-folder', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ folderPath }),
  });
  if (!res.ok) {
    throw new Error(
      await parseHttpErrorDetail(
        res,
        'Không mở được thư mục ảnh vừa xuất.',
      ),
    );
  }
  return res.json();
}

export async function markBeddingPhotoAsPass(
  photoId: string,
): Promise<BeddingAuditState> {
  const res = await fetch('/api/agoda-sorter/bedding-audit/mark-pass', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ photoId }),
  });
  if (!res.ok) {
    throw new Error(
      await parseHttpErrorDetail(
        res,
        'Không đánh dấu đạt chuẩn được cho ảnh này.',
      ),
    );
  }
  return res.json();
}

// ==================== OVERNIGHT DEEP MODE & MOUSE JIGGLER API ====================

export function createOvernightModeSocket(): Socket {
  return io('/overnight-mode', {
    path: '/socket.io',
    transports: ['websocket', 'polling'],
  });
}

export async function getOvernightModeStatus(): Promise<OvernightSyncPayload> {
  const res = await fetch('/api/overnight-mode/status');
  if (!res.ok) {
    throw new Error(
      await parseHttpErrorDetail(
        res,
        'Không tải được trạng thái Chế độ Chạy Kỹ Xuyên Đêm.',
      ),
    );
  }
  return res.json();
}

export async function updateOvernightSettings(
  payload: Partial<OvernightSettings>,
): Promise<OvernightSyncPayload> {
  const res = await fetch('/api/overnight-mode/settings', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    throw new Error(
      await parseHttpErrorDetail(
        res,
        'Không cập nhật được cấu hình Chế độ Xuyên Đêm.',
      ),
    );
  }
  return res.json();
}

export async function testOvernightMouseJiggle(): Promise<OvernightTestJiggleResult> {
  const res = await fetch('/api/overnight-mode/test-mouse-jiggle', {
    method: 'POST',
  });
  if (!res.ok) {
    throw new Error(
      await parseHttpErrorDetail(
        res,
        'Không thể chạy thử rê chuột chống màn hình chờ Windows.',
      ),
    );
  }
  return res.json();
}

export async function addOvernightQueueItem(payload: {
  folderPath: string;
  displayName?: string;
  steps?: OvernightStepKey[];
  flowUrl?: string;
  useGeminiAiClassify?: boolean;
  dedupeThreshold?: number;
}): Promise<OvernightSyncPayload> {
  const res = await fetch('/api/overnight-mode/queue/items', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    throw new Error(
      await parseHttpErrorDetail(
        res,
        'Không thêm được thư mục vào Hàng đợi Xuyên Đêm.',
      ),
    );
  }
  return res.json();
}

export async function removeOvernightQueueItem(
  id: string,
): Promise<OvernightSyncPayload> {
  const res = await fetch(
    `/api/overnight-mode/queue/items/${encodeURIComponent(id)}`,
    { method: 'DELETE' },
  );
  if (!res.ok) {
    throw new Error(
      await parseHttpErrorDetail(res, 'Không xóa được dự án khỏi hàng đợi.'),
    );
  }
  return res.json();
}

export async function startOvernightQueue(
  resumeFromCheckpoint = true,
): Promise<OvernightSyncPayload> {
  const res = await fetch('/api/overnight-mode/queue/start', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ resumeFromCheckpoint }),
  });
  if (!res.ok) {
    throw new Error(
      await parseHttpErrorDetail(res, 'Không khởi chạy được Hàng đợi Xuyên Đêm.'),
    );
  }
  return res.json();
}

export async function stopOvernightQueue(): Promise<OvernightSyncPayload> {
  const res = await fetch('/api/overnight-mode/queue/stop', {
    method: 'POST',
  });
  if (!res.ok) {
    throw new Error(
      await parseHttpErrorDetail(res, 'Không dừng được Hàng đợi Xuyên Đêm.'),
    );
  }
  return res.json();
}

export async function resetOvernightCheckpoint(): Promise<OvernightSyncPayload> {
  const res = await fetch('/api/overnight-mode/queue/reset-checkpoint', {
    method: 'POST',
  });
  if (!res.ok) {
    throw new Error(
      await parseHttpErrorDetail(res, 'Không đặt lại được checkpoint hàng đợi.'),
    );
  }
  return res.json();
}

export async function getMorningReports(): Promise<MorningReport[]> {
  const res = await fetch('/api/overnight-mode/reports');
  if (!res.ok) {
    throw new Error(
      await parseHttpErrorDetail(res, 'Không tải được Báo cáo Buổi sáng.'),
    );
  }
  return res.json();
}

export async function openOvernightOutputFolder(
  folderPath: string,
): Promise<{ opened: boolean; path: string }> {
  const res = await fetch('/api/overnight-mode/open-folder', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ folderPath }),
  });
  if (!res.ok) {
    throw new Error(
      await parseHttpErrorDetail(res, 'Không mở được thư mục thành phẩm.'),
    );
  }
  return res.json();
}

const REMOTE_PIN_STORAGE_KEY = 'hotels_suite_remote_pin';

export function getSavedRemotePin(): string {
  try {
    return window.sessionStorage.getItem(REMOTE_PIN_STORAGE_KEY) || '';
  } catch {
    return '';
  }
}

export function setSavedRemotePin(pin: string): void {
  try {
    if (pin.trim()) {
      window.sessionStorage.setItem(REMOTE_PIN_STORAGE_KEY, pin.trim());
    } else {
      window.sessionStorage.removeItem(REMOTE_PIN_STORAGE_KEY);
    }
  } catch {
    // ignore storage errors
  }
}

function buildRemoteHeaders(extra?: Record<string, string>): Record<string, string> {
  const headers: Record<string, string> = { ...(extra || {}) };
  const pin = getSavedRemotePin();
  if (pin) {
    headers['x-remote-pin'] = pin;
  }
  return headers;
}

export async function getAsyncJobsList(limit = 20): Promise<{
  ok: boolean;
  jobs: AsyncJobSnapshot[];
}> {
  const res = await fetch(`/api/async-jobs?limit=${limit}`, {
    headers: buildRemoteHeaders(),
  });
  if (!res.ok) {
    throw new Error(await parseHttpErrorDetail(res, 'Không tải được danh sách tiến trình.'));
  }
  return res.json();
}

export async function getAsyncJobLatest(jobType: string): Promise<{
  ok: boolean;
  found: boolean;
  job: AsyncJobSnapshot | null;
}> {
  const res = await fetch(
    `/api/async-jobs/${encodeURIComponent(jobType)}/latest`,
    { headers: buildRemoteHeaders() },
  );
  if (!res.ok) {
    throw new Error(await parseHttpErrorDetail(res, 'Không đọc được trạng thái tiến trình.'));
  }
  return res.json();
}

export async function requestAsyncJobFinishEarly(jobType: string): Promise<{
  ok: boolean;
  job: AsyncJobSnapshot | null;
  message: string;
}> {
  const res = await fetch(
    `/api/async-jobs/${encodeURIComponent(jobType)}/finish-early`,
    {
      method: 'POST',
      headers: buildRemoteHeaders(),
    },
  );
  if (!res.ok) {
    throw new Error(await parseHttpErrorDetail(res, 'Không gửi được lệnh Hoàn tất sớm.'));
  }
  return res.json();
}

export async function requestAsyncJobCancel(jobType: string): Promise<{
  ok: boolean;
  job: AsyncJobSnapshot | null;
  message: string;
}> {
  const res = await fetch(
    `/api/async-jobs/${encodeURIComponent(jobType)}/cancel`,
    {
      method: 'POST',
      headers: buildRemoteHeaders(),
    },
  );
  if (!res.ok) {
    throw new Error(await parseHttpErrorDetail(res, 'Không gửi được lệnh Hủy bỏ.'));
  }
  return res.json();
}

export async function searchHotelCatalog(
  query: string,
  limit = 20,
): Promise<HotelCatalogSearchResponse> {
  const res = await fetch(
    `/api/database/hotels/search?q=${encodeURIComponent(query)}&limit=${limit}`,
    { headers: buildRemoteHeaders() },
  );
  if (!res.ok) {
    throw new Error(await parseHttpErrorDetail(res, 'Không tìm kiếm được danh mục khách sạn.'));
  }
  return res.json();
}

export async function getRemoteOverview(): Promise<RemoteOverviewResponse> {
  const res = await fetch('/api/automation-core/remote-overview', {
    headers: buildRemoteHeaders(),
  });
  if (!res.ok) {
    throw new Error(await parseHttpErrorDetail(res, 'Không tải được thông tin giám sát từ xa.'));
  }
  return res.json();
}

export async function verifyRemoteAccessPin(pin: string): Promise<{
  ok: boolean;
  pinRequired: boolean;
  verified: boolean;
}> {
  const res = await fetch('/api/automation-core/remote-auth/verify', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ pin }),
  });
  if (!res.ok) {
    throw new Error(await parseHttpErrorDetail(res, 'Mã PIN không chính xác.'));
  }
  return res.json();
}

export async function listAutomationTraces(limit = 50): Promise<{
  ok: boolean;
  traces: AutomationTraceItem[];
}> {
  const res = await fetch(`/api/automation-core/traces?limit=${limit}`, {
    headers: buildRemoteHeaders(),
  });
  if (!res.ok) {
    throw new Error(await parseHttpErrorDetail(res, 'Không tải được danh sách Trace lỗi.'));
  }
  return res.json();
}

export async function getMediaHubStatus(): Promise<MediaHubStatusResponse> {
  const res = await fetch('/api/media-hub/status', {
    headers: buildRemoteHeaders(),
  });
  if (!res.ok) {
    throw new Error(await parseHttpErrorDetail(res, 'Không tải được trạng thái Kho Media.'));
  }
  return res.json();
}

export async function optimizeMediaHubFolder(payload: {
  hotelFolder?: string;
  localFolderPath?: string;
  generateWebp?: boolean;
  generateAvif?: boolean;
  generateResponsiveWidths?: boolean;
}): Promise<MediaOptimizeResult> {
  const res = await fetch('/api/media-hub/optimize', {
    method: 'POST',
    headers: buildRemoteHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    throw new Error(await parseHttpErrorDetail(res, 'Xuất ảnh kép thất bại.'));
  }
  return res.json();
}

export async function saveCloudStorageConfig(
  payload: CloudStorageConfigInput,
): Promise<{ ok: boolean; config: CloudStorageConfigMasked }> {
  const res = await fetch('/api/media-hub/cloud-config', {
    method: 'POST',
    headers: buildRemoteHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    throw new Error(await parseHttpErrorDetail(res, 'Không lưu được cấu hình Cloud S3/R2.'));
  }
  return res.json();
}

export async function uploadMediaToCloud(payload: {
  hotelFolder?: string;
  localFolderPath?: string;
  includeWebpSubdir?: boolean;
  dryRun?: boolean;
}): Promise<CloudUploadResult> {
  const res = await fetch('/api/media-hub/upload-cloud', {
    method: 'POST',
    headers: buildRemoteHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    throw new Error(await parseHttpErrorDetail(res, 'Đồng bộ đám mây thất bại.'));
  }
  return res.json();
}

export async function generateOtaManifest(payload: {
  hotelFolder?: string;
  localFolderPath?: string;
  hotelName?: string;
  propertyId?: string;
  publicBaseUrl?: string;
}): Promise<OtaManifestResult> {
  const res = await fetch('/api/media-hub/generate-manifest', {
    method: 'POST',
    headers: buildRemoteHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    throw new Error(await parseHttpErrorDetail(res, 'Không tạo được OTA Manifest.'));
  }
  return res.json();
}

// ==================== FOLDER OPS & DUAL OUTPUT API ====================

function parseFilenameFromContentDisposition(
  header: string | null,
  fallback: string,
): string {
  if (!header) return fallback;
  const utf8Match = header.match(/filename\*=UTF-8''([^;]+)/i);
  if (utf8Match?.[1]) {
    try {
      return decodeURIComponent(utf8Match[1].trim());
    } catch {
      // Bỏ qua nếu không giải mã được UTF-8
    }
  }
  const basicMatch = header.match(/filename="?([^";]+)"?/i);
  if (basicMatch?.[1]) {
    return basicMatch[1].trim();
  }
  return fallback;
}

export function triggerBlobDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

async function postForZipOrJson<T = ApplyInPlaceResponse>(
  endpoint: string,
  payload: Record<string, unknown>,
  mode: FolderOutputMode,
  fallbackZipName: string,
): Promise<{ mode: 'zip'; fileName: string } | { mode: 'inplace'; data: T }> {
  const res = await fetch(endpoint, {
    method: 'POST',
    headers: buildRemoteHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ ...payload, mode }),
  });

  if (!res.ok) {
    throw new Error(
      await parseHttpErrorDetail(
        res,
        mode === 'zip'
          ? 'Không xuất được file .ZIP.'
          : 'Không áp dụng được thay đổi trực tiếp vào thư mục gốc.',
      ),
    );
  }

  if (mode === 'zip') {
    const blob = await res.blob();
    const fileName = parseFilenameFromContentDisposition(
      res.headers.get('Content-Disposition'),
      fallbackZipName,
    );
    triggerBlobDownload(blob, fileName);
    return { mode: 'zip', fileName };
  }

  const data = (await res.json()) as T;
  return { mode: 'inplace', data };
}

export async function pickNativeFolder(
  initialDir?: string,
): Promise<NativeFolderPickResponse> {
  const res = await fetch('/api/folder-ops/pick-native-folder', {
    method: 'POST',
    headers: buildRemoteHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ initialDir }),
  });
  if (!res.ok) {
    throw new Error(
      await parseHttpErrorDetail(res, 'Không mở được hộp thoại chọn thư mục.'),
    );
  }
  return res.json();
}

export async function resolveDroppedFolderPath(payload: {
  rootFolderName: string;
  sampleFiles: Array<{ relativePath: string; sizeBytes: number }>;
}): Promise<ResolveDroppedFolderResult> {
  const res = await fetch('/api/folder-ops/resolve-dropped-folder', {
    method: 'POST',
    headers: buildRemoteHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    throw new Error(
      await parseHttpErrorDetail(
        res,
        'Không nhận diện được đường dẫn thư mục kéo thả.',
      ),
    );
  }
  return res.json();
}

export async function inspectRootFolder(
  folderPath: string,
): Promise<FolderInspectResult> {
  const res = await fetch('/api/folder-ops/inspect', {
    method: 'POST',
    headers: buildRemoteHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ folderPath }),
  });
  if (!res.ok) {
    throw new Error(
      await parseHttpErrorDetail(res, 'Không đọc được thông tin thư mục gốc.'),
    );
  }
  return res.json();
}

export async function listInPlaceSnapshots(): Promise<InPlaceSnapshotMeta[]> {
  const res = await fetch('/api/folder-ops/snapshots', {
    headers: buildRemoteHeaders(),
  });
  if (!res.ok) {
    throw new Error(
      await parseHttpErrorDetail(res, 'Không tải được danh sách điểm khôi phục.'),
    );
  }
  return res.json();
}

export async function rollbackInPlaceSnapshot(
  snapshotId: string,
): Promise<RollbackSnapshotResponse> {
  const res = await fetch(
    `/api/folder-ops/rollback/${encodeURIComponent(snapshotId)}`,
    {
      method: 'POST',
      headers: buildRemoteHeaders(),
    },
  );
  if (!res.ok) {
    throw new Error(
      await parseHttpErrorDetail(res, 'Không thể hoàn tác về điểm khôi phục này.'),
    );
  }
  return res.json();
}

export async function exportRootFolderZip(payload: {
  rootFolderPath: string;
  zipFileName?: string;
  excludeRelativePaths?: string[];
}): Promise<string> {
  const result = await postForZipOrJson(
    '/api/folder-ops/export-zip',
    payload,
    'zip',
    payload.zipFileName || 'export.zip',
  );
  return result.mode === 'zip' ? result.fileName : 'export.zip';
}

export async function convertFolderToJpgDual(payload: {
  mode: FolderOutputMode;
  hotelFolder?: string;
  localFolderPath?: string;
  quality?: number;
  keepExistingJpg?: boolean;
  keepNonImageFiles?: boolean;
  zipFileName?: string;
}) {
  return postForZipOrJson<ApplyInPlaceResponse>(
    '/api/image-tools/convert-folder-to-jpg',
    payload,
    payload.mode,
    payload.zipFileName || 'converted_jpg.zip',
  );
}

export async function dedupFolderDual(payload: {
  mode: FolderOutputMode;
  hotelFolder?: string;
  localFolderPath?: string;
  duplicateRelativePaths: string[];
  renumberAiFiles?: boolean;
  similarityThreshold?: number;
  totalScanned?: number;
  zipFileName?: string;
}) {
  return postForZipOrJson<ApplyInPlaceResponse>(
    '/api/image-tools/dedup-dual',
    payload,
    payload.mode,
    payload.zipFileName || 'deduped.zip',
  );
}

export async function classifyFolderDual(
  payload: SceneClassifyApplyRequest & {
    mode: FolderOutputMode;
    zipFileName?: string;
  },
) {
  return postForZipOrJson<ApplyInPlaceResponse>(
    '/api/image-tools/classify-dual',
    payload as unknown as Record<string, unknown>,
    payload.mode,
    payload.zipFileName || 'classified.zip',
  );
}

export async function translateRenameFolderDual(payload: {
  mode: FolderOutputMode;
  hotelFolder?: string;
  localFolderPath?: string;
  newRootFolderName?: string;
  cleanupEmptyDirs?: boolean;
  stripTrailingCount?: boolean;
  separator?: string;
  padLength?: number;
  startNumber?: number;
  suffix?: string;
  zipFileName?: string;
  operations?: Array<{ oldRelativePath: string; newRelativePath: string }>;
}) {
  return postForZipOrJson<ApplyInPlaceResponse>(
    '/api/image-tools/translate-rename-dual',
    payload,
    payload.mode,
    payload.zipFileName || 'renamed.zip',
  );
}

export async function exportGoogleFlowDual(payload: {
  mode: FolderOutputMode;
  sourceDir?: string;
  targetRootFolderPath?: string;
  verify2k?: boolean;
  require16x9?: boolean;
  zipFileName?: string;
}) {
  return postForZipOrJson<ApplyInPlaceResponse>(
    '/api/google-flow/dual-output',
    payload,
    payload.mode,
    payload.zipFileName || 'google_flow_2k.zip',
  );
}

export async function exportNaverMapDual(payload: {
  mode: FolderOutputMode;
  jobId?: string;
  targetRootFolderPath?: string;
  targetSubfolder?: string;
  folderName?: string;
  places?: FinalizeNaverMapPayload['places'];
  zipFileName?: string;
}) {
  return postForZipOrJson<ApplyInPlaceResponse>(
    '/api/naver-map/dual-output',
    payload,
    payload.mode,
    payload.zipFileName || 'surrounding_views.zip',
  );
}

export async function applyStayBatchToRoot(payload: {
  batchId?: string;
  targetRootFolderPath: string;
  overwriteExisting?: boolean;
}): Promise<ApplyInPlaceResponse> {
  const res = await fetch('/api/stay-batch/apply-to-root', {
    method: 'POST',
    headers: buildRemoteHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    throw new Error(
      await parseHttpErrorDetail(res, 'Không đồng bộ được bộ ảnh vào thư mục gốc.'),
    );
  }
  return res.json();
}

export async function applyScraperToRoot(payload: {
  jobId?: string;
  targetRootFolderPath: string;
  overwriteExisting?: boolean;
}): Promise<ApplyInPlaceResponse> {
  const res = await fetch('/api/scraper/apply-to-root', {
    method: 'POST',
    headers: buildRemoteHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    throw new Error(
      await parseHttpErrorDetail(res, 'Không đồng bộ được ảnh Hotels.com vào thư mục gốc.'),
    );
  }
  return res.json();
}

export async function applyYanoljaToRoot(payload: {
  jobId?: string;
  targetRootFolderPath: string;
  overwriteExisting?: boolean;
}): Promise<ApplyInPlaceResponse> {
  const res = await fetch('/api/yanolja/apply-to-root', {
    method: 'POST',
    headers: buildRemoteHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    throw new Error(
      await parseHttpErrorDetail(res, 'Không đồng bộ được ảnh NOL Yanolja vào thư mục gốc.'),
    );
  }
  return res.json();
}

export async function exportAgodaDual(payload: {
  mode: FolderOutputMode;
  targetRootFolderPath?: string;
  sectionId?: string;
  zipFileName?: string;
  orderedItems?: Array<{
    photoId: string;
    thumbUrl?: string;
    tier?: string;
    roomTier?: string;
  }>;
}) {
  return postForZipOrJson<ApplyInPlaceResponse>(
    '/api/agoda-sorter/dual-output',
    payload,
    payload.mode,
    payload.zipFileName || 'agoda_sorted.zip',
  );
}

export async function exportBeddingAuditDual(payload: {
  mode: FolderOutputMode;
  sourceDir?: string;
  targetRootFolderPath?: string;
  targetSubfolder?: string;
  zipFileName?: string;
}) {
  return postForZipOrJson<ApplyInPlaceResponse>(
    '/api/agoda-sorter/bedding-audit/dual-output',
    payload,
    payload.mode,
    payload.zipFileName || 'bedding_audit.zip',
  );
}

export async function optimizeMediaHubDual(payload: {
  mode: FolderOutputMode;
  hotelFolder?: string;
  localFolderPath?: string;
  generateWebp?: boolean;
  generateAvif?: boolean;
  generateResponsiveWidths?: boolean;
  includeManifest?: boolean;
  hotelName?: string;
  propertyId?: string;
  publicBaseUrl?: string;
  zipFileName?: string;
}) {
  return postForZipOrJson<ApplyInPlaceResponse>(
    '/api/media-hub/dual-output',
    payload,
    payload.mode,
    payload.zipFileName || 'ota_media.zip',
  );
}