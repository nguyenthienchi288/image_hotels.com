export type ActiveToolTab = 'hotels' | 'converter' | 'renamer';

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

export interface RenamerHandoffBatch {
  batchId: string;
  rootFolderName: string;
  sourceLabel: string;
  sourceHotelFolder?: string;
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
