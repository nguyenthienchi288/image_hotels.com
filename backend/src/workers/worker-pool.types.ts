export type WorkerTaskPriority = 'high' | 'normal' | 'low';

export type WorkerTaskType =
  | 'fingerprint_dedup'
  | 'dog_wrinkle'
  | 'generate_thumb'
  | 'dual_export';

export interface FingerprintDedupPayload {
  filePath: string;
}

export interface FingerprintDedupResult {
  sha256: string;
  fileSizeBytes: number;
  width: number;
  height: number;
  isLandscape: boolean;
  sharpnessScore: number;
  rawSharpness: number;
  bpp: number;
  pHashHex: string;
  zncc24B64: string;
  hsv60: number[];
  hsvGrid: number[];
  edge32: number[];
}

export interface DogWrinklePayload {
  jpegBase64: string;
}

export interface DogWrinkleResult {
  dogEnergy: number;
  creaseRatio: number;
  brightRatio: number;
}

export interface GenerateThumbPayload {
  filePath: string;
  width: number;
  quality?: number;
}

export interface GenerateThumbResult {
  jpegBase64: string;
  byteLength: number;
}

export interface DualExportPayload {
  sourcePath: string;
  otaOutPath: string;
  webpOutPath: string;
  avifOutPath?: string;
  webp1280Path?: string;
  webp640Path?: string;
  minTargetWidth?: number;
  minTargetHeight?: number;
  otaQuality?: number;
  webpQuality?: number;
}

export interface DualExportResult {
  otaPath: string;
  otaWidth: number;
  otaHeight: number;
  otaBytes: number;
  webpPath: string;
  webpBytes: number;
  avifPath?: string;
  avifBytes?: number;
  sourceBytes: number;
}

export interface WorkerRequestMessage {
  taskId: string;
  type: WorkerTaskType;
  payload: unknown;
}

export interface WorkerResponseMessage {
  taskId: string;
  ok: boolean;
  result?: unknown;
  error?: string;
}
