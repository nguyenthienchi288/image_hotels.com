export type OtaChannelKey =
  | 'agoda'
  | 'booking'
  | 'expedia'
  | 'airbnb'
  | 'direct_web';

export interface MediaOptimizeRequestDto {
  hotelFolder?: string;
  localFolderPath?: string;
  generateWebp?: boolean;
  generateAvif?: boolean;
  generateResponsiveWidths?: boolean;
  minTargetWidth?: number;
  minTargetHeight?: number;
  otaQuality?: number;
  webpQuality?: number;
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

export interface CloudStorageConfigDto {
  provider: 's3' | 'r2';
  endpoint: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  publicBaseUrl?: string;
  prefix?: string;
}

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

export interface CloudUploadRequestDto {
  hotelFolder?: string;
  localFolderPath?: string;
  includeWebpSubdir?: boolean;
  dryRun?: boolean;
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

export interface OtaManifestRequestDto {
  hotelFolder?: string;
  localFolderPath?: string;
  hotelName?: string;
  propertyId?: string;
  publicBaseUrl?: string;
}

export interface OtaManifestChannelEntry {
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
  previewEntries: OtaManifestChannelEntry[];
}
