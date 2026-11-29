export interface AutoRenameConfig {
  enabled: boolean;
  separator: '' | '_' | '-' | ' ';
  padLength: 1 | 2 | 3;
  startNumber: number;
  suffix: string;
}

export interface StartScrapeDto {
  url: string;
  headless?: boolean;
  includeAllPhotos?: boolean;
  convertToJpg?: boolean;
  autoRename?: AutoRenameConfig;
}

export interface ScrapedImage {
  url: string;
  description: string;
}

export interface ScrapedTab {
  categoryId?: string;
  categoryName: string;
  folderName: string;
  images: ScrapedImage[];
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

export interface ScraperBatchRunOptions {
  resolveSharedOutputDir: (detectedHotelName?: string) => Promise<{
    rootFolder: string;
    outputPath: string;
  }>;
  seenPreviousLinkUrls: Set<string>;
  seenInFolderUrls: Map<string, Set<string>>;
  reservedFilesByDir: Map<string, Set<string>>;
  onLog?: (entry: LogEntry) => void;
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
    image: DownloadedImage,
  ) => void;
  onImageFailed?: (folderName: string, categoryName: string) => void;
  onDuplicateSkipped?: () => void;
}
