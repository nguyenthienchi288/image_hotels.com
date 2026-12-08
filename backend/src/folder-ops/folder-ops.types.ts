export type FolderOutputMode = 'zip' | 'inplace';

export const SYSTEM_JUNK_NAMES = new Set([
  'desktop.ini',
  'thumbs.db',
  '.ds_store',
]);

export const IGNORED_INTERNAL_DIRS = new Set([
  '_duplicates_backup',
  '_raw_backup',
]);

export const SUPPORTED_IMAGE_EXTENSIONS = new Set([
  '.jpg',
  '.jpeg',
  '.png',
  '.webp',
  '.avif',
  '.jfif',
  '.bmp',
  '.gif',
  '.svg',
  '.ico',
  '.tif',
  '.tiff',
  '.heic',
  '.heif',
]);

export const PRECOMPRESSED_IMAGE_EXTENSIONS = new Set([
  '.jpg',
  '.jpeg',
  '.webp',
  '.avif',
  '.png',
  '.gif',
  '.heic',
  '.heif',
]);

export function isSystemJunkName(name: string): boolean {
  const clean = (name || '').trim();
  if (!clean) return true;
  const lower = clean.toLowerCase();
  if (SYSTEM_JUNK_NAMES.has(lower)) return true;
  if (IGNORED_INTERNAL_DIRS.has(lower)) return true;
  if (clean.startsWith('.__tmp_') || clean.startsWith('.hotels_tmp_')) {
    return true;
  }
  if (clean.startsWith('.')) return true;
  return false;
}

export function isSupportedImageExt(ext: string): boolean {
  return SUPPORTED_IMAGE_EXTENSIONS.has((ext || '').toLowerCase());
}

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

export interface DroppedFileSignature {
  relativePath: string;
  sizeBytes: number;
}

export interface ResolveDroppedFolderDto {
  rootFolderName: string;
  sampleFiles: DroppedFileSignature[];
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
  relativeDirs: string[];
  relativeFiles: string[];
}

export interface RollbackSnapshotResponse {
  ok: boolean;
  snapshotId: string;
  rootFolderPath: string;
  restoredFiles: number;
  removedExtraFiles: number;
  message: string;
}

export interface VirtualTreeEntry {
  archiveRelativePath: string;
  sourcePath?: string;
  buffer?: Buffer;
  transform?: 'none' | 'to_jpg';
  quality?: number;
}

export type InPlaceActionKind =
  | 'convert_to_jpg'
  | 'delete_files'
  | 'restructure_tree'
  | 'rename_batch'
  | 'merge_from_source';

export interface RestructureEntryInput {
  sourceAbsolutePath?: string;
  sourceRelativePath?: string;
  targetRelativePath: string;
}

export interface RenameBatchOperationInput {
  oldRelativePath: string;
  newRelativePath: string;
}

export interface ApplyInPlaceRequestDto {
  rootFolderPath: string;
  action: InPlaceActionKind;
  toolName?: string;
  quality?: number;
  keepExistingJpg?: boolean;
  keepNonImageFiles?: boolean;
  deleteRelativePaths?: string[];
  renumberAiFiles?: boolean;
  cleanupEmptyDirs?: boolean;
  restructureEntries?: RestructureEntryInput[];
  renameOperations?: RenameBatchOperationInput[];
  newRootFolderName?: string;
  sourceDir?: string;
  targetSubfolder?: string;
  overwriteExisting?: boolean;
  convertSourceToJpg?: boolean;
  verifyMinWidth?: number;
}

export interface ApplyInPlaceResponse {
  ok: boolean;
  action: InPlaceActionKind;
  rootFolderPath: string;
  snapshotId: string;
  processedCount: number;
  deletedCount: number;
  skippedCount: number;
  removedEmptyDirs: number;
  message: string;
  details?: Record<string, unknown>;
}

export interface ExportZipRequestDto {
  rootFolderPath?: string;
  zipFileName?: string;
  excludeRelativePaths?: string[];
  virtualTreeEntries?: Array<{
    archiveRelativePath: string;
    sourcePath: string;
    transform?: 'none' | 'to_jpg';
    quality?: number;
  }>;
}
