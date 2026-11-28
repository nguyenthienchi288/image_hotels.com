export type NaverMapPresetCategory =
  | 'restaurants'
  | 'cafes'
  | 'bars'
  | 'cocktail_wine'
  | 'attractions';

export type NaverMapCategoryKey =
  | NaverMapPresetCategory
  | 'custom'
  | 'current_view';

export type NaverMapScanMode = 'building_around' | 'current_view';

export type NaverMapJobStatus =
  | 'idle'
  | 'running'
  | 'completed'
  | 'stopped'
  | 'error';

export interface StartNaverMapDto {
  mode: NaverMapScanMode;
  buildingQuery?: string;
  categories?: NaverMapPresetCategory[];
  customKeyword?: string;
  maxPlacesPerCategory?: number;
  maxPhotosPerPlace?: number;
  preferOfficialPhotos?: boolean;
  cdpUrl?: string;
}

export interface NaverMapCdpTab {
  id: string;
  title: string;
  url: string;
}

export interface NaverMapCdpStatus {
  connected: boolean;
  cdpUrl: string;
  allTabsCount: number;
  naverTabs: NaverMapCdpTab[];
  message: string;
}

export interface NaverMapPhoto {
  photoId: string;
  index: number;
  fileName: string;
  relativePath: string;
  filePath: string;
  localUrl: string;
  originalUrl: string;
  resolvedUrl: string;
  width: number;
  height: number;
  sizeBytes: number;
  isOfficial: boolean;
}

export interface NaverMapPlace {
  placeId: string;
  indexInCategory: number;
  categoryKey: NaverMapCategoryKey;
  categoryGroupEn: string;
  categoryGroupVi: string;
  nameKo: string;
  nameEn: string;
  safeNameEn: string;
  categoryKo: string;
  categoryEn: string;
  categoryVi: string;
  rating?: string;
  reviewCount?: string;
  addressKo?: string;
  naverUrl: string;
  folderPath: string;
  photos: NaverMapPhoto[];
}

export interface NaverMapLogEntry {
  timestamp: string;
  level: 'info' | 'success' | 'warn' | 'error';
  message: string;
}

export interface NaverMapJobState {
  jobId: string;
  status: NaverMapJobStatus;
  mode: NaverMapScanMode;
  buildingQuery: string;
  buildingNameEn: string;
  outputPath: string;
  step: string;
  currentCategoryLabel: string;
  currentCategoryIndex: number;
  totalCategories: number;
  currentPlaceIndex: number;
  currentPlaceTotal: number;
  totalPlacesFound: number;
  totalPhotosSaved: number;
  places: NaverMapPlace[];
  logs: NaverMapLogEntry[];
  startedAt: number;
  completedAt?: number;
  error?: string;
}

export interface NaverMapSyncPayload {
  job: NaverMapJobState;
  cdp: NaverMapCdpStatus;
}
