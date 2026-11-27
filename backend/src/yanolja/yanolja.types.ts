export type YanoljaJobStatus =
  | 'idle'
  | 'running'
  | 'paused'
  | 'waiting_verification'
  | 'completed'
  | 'error'
  | 'stopped';

export interface StartYanoljaDto {
  url: string;
  preserveOriginal?: boolean;
  convertToJpg?: boolean;
  keepCountInFolderName?: boolean;
}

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
