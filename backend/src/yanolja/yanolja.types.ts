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

export interface YanoljaBatchRunOptions {
  resolveSharedOutputDir: (detectedHotelName?: string) => Promise<{
    rootFolder: string;
    outputPath: string;
  }>;
  seenPreviousLinkUrls: Set<string>;
  seenInFolderUrls: Map<string, Set<string>>;
  reservedFilesByDir: Map<string, Set<string>>;
  onLog?: (entry: YanoljaLogEntry) => void;
  onStep?: (step: string) => void;
  onVerificationChange?: (waiting: boolean, message?: string) => void;
  onHotelDetected?: (hotelName: string) => void;
  onFolderStarted?: (
    folderName: string,
    categoryName: string,
    expectedDelta: number,
  ) => void;
  onImageDownloaded?: (
    folderName: string,
    categoryName: string,
    image: YanoljaDownloadedImage,
  ) => void;
  onImageFailed?: (folderName: string, categoryName: string) => void;
  onDuplicateSkipped?: () => void;
}
