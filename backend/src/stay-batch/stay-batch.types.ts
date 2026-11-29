import { AutoRenameConfig, DownloadedImage, LogEntry } from '../scraper/scraper.types';
import { StayLinkSource } from '../scraper/utils/category-merge.util';

export type BatchLinkStatus =
  | 'pending'
  | 'running'
  | 'waiting_verification'
  | 'done'
  | 'error'
  | 'stopped';

export interface StartStayBatchDto {
  rawInput?: string;
  urls?: string[];
  unifiedRootFolder?: string;
  // Hotels.com options
  headless?: boolean;
  includeAllPhotos?: boolean;
  convertHotelsToJpg?: boolean;
  autoRename?: AutoRenameConfig;
  // NOL Yanolja options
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
