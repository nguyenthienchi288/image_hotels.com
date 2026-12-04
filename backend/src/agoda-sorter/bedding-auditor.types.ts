import { AgodaSorterLogEntry } from './agoda-sorter.types';

export type BeddingAuditMode =
  | 'balanced_6keys'
  | 'hybrid_saver'
  | 'offline_only';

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

export interface BeddingAuditState {
  jobId: string;
  status: BeddingAuditJobStatus;
  auditMode: BeddingAuditMode;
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

export interface StartBeddingAuditDto {
  agodaUrl?: string;
  cdpUrl?: string;
  targetTabId?: string;
  geminiApiKey?: string;
  auditMode?: BeddingAuditMode;
}

export interface SelectWrinkledOnAgodaDto {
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

export interface MarkBeddingPhotoPassDto {
  photoId: string;
}

export interface ExportWrinkledDto {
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
