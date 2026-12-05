import type { Chrome9222Rect } from '../common/chrome-9222-manager.service';

export type NearbyMapProvider = 'google' | 'naver';

export type NaverMapPresetCategory =
  | 'restaurants'
  | 'cafes'
  | 'bars'
  | 'cocktail_wine'
  | 'attractions';

export type NaverMapCategoryKey =
  | NaverMapPresetCategory
  | 'custom'
  | 'current_view'
  | 'pinterest_custom';

export type NaverMapScanMode = 'building_around' | 'current_view';

export type NaverMapJobStatus =
  | 'idle'
  | 'running'
  | 'completed'
  | 'stopped'
  | 'error';

export interface NaverMapBuildingOrigin {
  nameKo: string;
  nameEn: string;
  lat: number;
  lng: number;
  placeId?: string;
  formattedAddress?: string;
  cityRegionHint?: string;
  mapProvider?: NearbyMapProvider;
}

export interface StartNaverMapDto {
  mapProvider?: NearbyMapProvider;
  mode: NaverMapScanMode;
  buildingQuery?: string;
  referenceBuilding?: string;
  directUrl?: string;
  categories?: NaverMapPresetCategory[];
  customKeyword?: string;
  maxPlacesPerCategory?: number;
  maxPhotosPerPlace?: number;
  radiusKm?: number;
  countryOrCityHint?: string;
  preferOfficialPhotos?: boolean;
  preferPinterestWidePhotos?: boolean;
  wideShotOnly?: boolean;
  cdpUrl?: string;
}

export interface NaverMapCdpTab {
  id: string;
  title: string;
  url: string;
}

export interface NaverMapCdpStatus {
  ok?: boolean;
  connected: boolean;
  reason?: 'ready' | 'not_running' | 'hidden_or_headless_process';
  detailReason?: string;
  isGhostProcess?: boolean;
  ghostPid?: number | null;
  hwnd?: number | null;
  mainWindowHandle?: number | null;
  pid?: number | null;
  isHeadless?: boolean;
  bounds?: Chrome9222Rect | null;
  activeUrl?: string;
  tabsCount?: number;
  cdpUrl: string;
  allTabsCount: number;
  naverTabs: NaverMapCdpTab[];
  googleTabs?: NaverMapCdpTab[];
  message: string;
}

export interface NaverMapPhoto {
  photoId: string;
  index: number;
  fileName: string;
  relativePath: string;
  filePath: string;
  localUrl: string;
  previewUrl: string;
  originalUrl: string;
  resolvedUrl: string;
  width: number;
  height: number;
  sizeBytes: number;
  sizeKB: number;
  isOfficial: boolean;
  source?: 'pinterest' | 'naver' | 'google_maps';
  wideShotTag?: string;
  sourcePinUrl?: string;
}

export interface NaverMapPlace {
  placeId: string;
  indexInCategory: number;
  selected: boolean;
  mapProvider?: NearbyMapProvider;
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
  roadAddressKo?: string;
  addressEn?: string;
  phone?: string;
  businessHours?: string;
  descriptionKo?: string;
  summaryVi?: string;
  naverUrl: string;
  naverDirectionsUrl?: string;
  googleMapsUrl?: string;
  googleDirectionsUrl?: string;
  folderPath: string;
  lat?: number;
  lng?: number;
  distanceMeters?: number;
  distanceKm?: number;
  walkingDistanceKm?: number;
  walkingMinutes?: number;
  photos: NaverMapPhoto[];
}

export interface NaverMapLogEntry {
  timestamp: string;
  level: 'info' | 'success' | 'warn' | 'error';
  message: string;
}

export interface NaverMapJobState {
  jobId: string;
  mapProvider?: NearbyMapProvider;
  status: NaverMapJobStatus;
  mode: NaverMapScanMode;
  buildingQuery: string;
  parsedInputKeyword?: string;
  buildingNameEn: string;
  radiusKm?: number;
  countryOrCityHint?: string;
  buildingCoords?: { lat: number; lng: number };
  buildingOrigin?: NaverMapBuildingOrigin;
  outputPath: string;
  step: string;
  currentCategoryLabel: string;
  currentCategoryIndex: number;
  totalCategories: number;
  currentPlaceIndex: number;
  currentPlaceTotal: number;
  totalPlacesFound: number;
  totalPhotosSaved: number;
  pinterestPhotosCount?: number;
  naverPhotosCount?: number;
  googlePhotosCount?: number;
  filteredOutCloseupCount?: number;
  places: NaverMapPlace[];
  logs: NaverMapLogEntry[];
  startedAt: number;
  lastUpdatedAt: number;
  completedAt?: number;
  error?: string;
}

export interface NaverMapSyncPayload {
  job: NaverMapJobState;
  cdp: NaverMapCdpStatus;
}

export interface FinalizeNaverMapPlaceInput {
  placeId: string;
  nameEn?: string;
  photoIds: string[];
}

export interface FinalizeNaverMapDto {
  jobId?: string;
  folderName?: string;
  places: FinalizeNaverMapPlaceInput[];
}

export interface FinalizeNaverMapCopiedFile {
  placeId: string;
  placeNameEn: string;
  sourceFileName: string;
  finalFileName: string;
}

export interface FinalizeNaverMapResult {
  success: boolean;
  folderName: string;
  outputDir: string;
  parentDir: string;
  manifestPath: string;
  totalPlaces: number;
  totalPhotosCopied: number;
  skippedMissingPhotos: number;
  files: FinalizeNaverMapCopiedFile[];
  finalizedAt: string;
}

export interface RestoreNaverMapSelectionDto {
  jobId?: string;
  selections: Record<string, boolean>;
}

export interface PinterestSearchRequest {
  query?: string;
  nameEn?: string;
  nameKo?: string;
  addressEn?: string;
  addressKo?: string;
  buildingQuery?: string;
  cityRegionHint?: string;
  mapProvider?: NearbyMapProvider;
  categoryKey?: NaverMapCategoryKey;
  limit?: number;
  wideShotOnly?: boolean;
  aiVerifyWideShot?: boolean;
}

export interface PinterestSearchResultItem {
  id: string;
  imageUrl: string;
  highResUrl: string;
  pinUrl?: string;
  title?: string;
  width: number;
  height: number;
  isWideAspect: boolean;
  sourceProvider: 'pinterest_web' | 'bing_pinterest';
  wideShotReason?: string;
  score?: number;
}

export interface PinterestSearchResponse {
  query: string;
  usedFallbackSearch: boolean;
  results: PinterestSearchResultItem[];
}

export interface AddPinterestPhotosToPlaceDto {
  jobId?: string;
  placeId: string;
  mode: 'append' | 'replace';
  items: Array<{
    imageUrl: string;
    highResUrl?: string;
    pinUrl?: string;
    wideShotReason?: string;
  }>;
}

export interface RestorePlacePhotosDto {
  jobId?: string;
  placeId: string;
  photos: NaverMapPhoto[];
  removeAddedFilePaths?: string[];
}

export interface AddCustomPinterestPlaceDto {
  jobId?: string;
  placeNameEn: string;
  searchQuery?: string;
  items: Array<{
    imageUrl: string;
    highResUrl?: string;
    pinUrl?: string;
    wideShotReason?: string;
  }>;
}
