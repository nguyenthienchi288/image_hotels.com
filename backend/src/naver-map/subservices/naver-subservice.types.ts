import {
  NaverMapBuildingOrigin,
  NaverMapCategoryKey,
  NaverMapLogEntry,
  NaverMapPresetCategory,
} from '../naver-map.types';

export const NAVER_CHROME_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

export const JUNK_IMAGE_REGEX =
  /(icon|logo|marker|sprite|badge|emoji|profile|avatar|static\.naver\.net\/maps|data:image|\.svg|\.gif|placeholder|btn_|ic_)/i;

export interface CategorySearchTask {
  key: NaverMapCategoryKey;
  ko: string;
  groupEn: string;
  groupVi: string;
}

export interface Phase1PlaceCandidate {
  placeId: string;
  nameKo: string;
  categoryKo: string;
  lat?: number;
  lng?: number;
  distanceMeters?: number;
  rating?: string;
  reviewCount?: string;
  addressKo?: string;
  roadAddressKo?: string;
  phone?: string;
  businessHours?: string;
  descriptionKo?: string;
  seedPhotos: string[];
}

export interface CandidateImage {
  rawUrl: string;
  originalUrl: string;
  isOfficial: boolean;
}

export interface InterceptedPlaceData {
  id: string;
  name?: string;
  category?: string;
  lat?: number;
  lng?: number;
  isAd?: boolean;
  address?: string;
  roadAddress?: string;
  phone?: string;
  rating?: string;
  reviewCount?: string;
  businessHours?: string;
  description?: string;
  photos: string[];
}

export interface BuildingAnchorCandidate {
  nameKo: string;
  placeId?: string;
  lat: number;
  lng: number;
}

export const PRESET_CATEGORY_MAP: Record<
  NaverMapPresetCategory,
  { ko: string; groupEn: string; groupVi: string }
> = {
  restaurants: {
    ko: '음식점',
    groupEn: 'Restaurants',
    groupVi: 'Nhà hàng / Quán ăn',
  },
  cafes: {
    ko: '카페',
    groupEn: 'Cafes_Bakery',
    groupVi: 'Cafe / Bakery / Lounge',
  },
  bars: {
    ko: '술집',
    groupEn: 'Bars_Pubs',
    groupVi: 'Quán Bar / Pub',
  },
  cocktail_wine: {
    ko: '칵테일바',
    groupEn: 'Cocktail_Wine_Bars',
    groupVi: 'Cocktail & Wine Bar',
  },
  attractions: {
    ko: '명소',
    groupEn: 'Attractions',
    groupVi: 'Địa điểm nổi tiếng',
  },
};

export const KO_CATEGORY_DICT: Record<string, { en: string; vi: string }> = {
  음식점: { en: 'Restaurant', vi: 'Nhà hàng / Quán ăn' },
  한식: { en: 'Korean Restaurant', vi: 'Nhà hàng Hàn Quốc' },
  일식: { en: 'Japanese Restaurant', vi: 'Nhà hàng Nhật Bản' },
  중식: { en: 'Chinese Restaurant', vi: 'Nhà hàng Trung Hoa' },
  양식: { en: 'Western Restaurant', vi: 'Nhà hàng Âu' },
  이탈리아음식: { en: 'Italian Restaurant', vi: 'Nhà hàng Ý' },
  프랑스음식: { en: 'French Restaurant', vi: 'Nhà hàng Pháp' },
  아시아음식: { en: 'Asian Restaurant', vi: 'Nhà hàng Á' },
  베트남음식: { en: 'Vietnamese Restaurant', vi: 'Nhà hàng Việt Nam' },
  카페: { en: 'Cafe', vi: 'Quán Cafe' },
  '카페,디저트': { en: 'Cafe & Dessert', vi: 'Cafe & Tráng miệng' },
  베이커리: { en: 'Bakery', vi: 'Tiệm bánh / Bakery' },
  브런치: { en: 'Brunch Cafe', vi: 'Cafe Brunch' },
  브런치카페: { en: 'Brunch Cafe', vi: 'Cafe Brunch' },
  디저트: { en: 'Dessert Cafe', vi: 'Quán tráng miệng' },
  라운지: { en: 'Lounge', vi: 'Lounge' },
  술집: { en: 'Bar & Pub', vi: 'Quán Bar / Pub' },
  요리주점: { en: 'Gastropub', vi: 'Quán nhậu / Gastropub' },
  '호프,요리주점': { en: 'Pub & Gastropub', vi: 'Pub & Đồ nhậu' },
  '바(BAR)': { en: 'Bar', vi: 'Quán Bar' },
  바: { en: 'Bar', vi: 'Quán Bar' },
  칵테일바: { en: 'Cocktail Bar', vi: 'Cocktail Bar' },
  와인: { en: 'Wine Bar', vi: 'Wine Bar' },
  와인바: { en: 'Wine Bar', vi: 'Wine Bar' },
  이자카야: { en: 'Izakaya', vi: 'Quán Izakaya' },
  맥주: { en: 'Craft Beer Pub', vi: 'Quán bia' },
  '맥주,호프': { en: 'Beer Pub', vi: 'Quán bia / Pub' },
  고기요리: { en: 'BBQ & Grill', vi: 'Quán nướng / BBQ' },
  '육류,고기요리': { en: 'BBQ & Meat Grill', vi: 'Quán thịt nướng' },
  '해물,생선요리': { en: 'Seafood Restaurant', vi: 'Nhà hàng hải sản' },
  초밥: { en: 'Sushi', vi: 'Quán Sushi' },
  '초밥,롤': { en: 'Sushi & Roll', vi: 'Quán Sushi & Roll' },
  스테이크: { en: 'Steakhouse', vi: 'Nhà hàng Steak' },
  '스테이크,립': { en: 'Steak & Ribs', vi: 'Nhà hàng Steak & Sườn' },
  명소: { en: 'Attraction', vi: 'Địa điểm nổi tiếng' },
  관광명소: { en: 'Tourist Attraction', vi: 'Điểm tham quan' },
  공원: { en: 'Park', vi: 'Công viên' },
  미술관: { en: 'Art Museum', vi: 'Bảo tàng nghệ thuật' },
  박물관: { en: 'Museum', vi: 'Bảo tàng' },
  전시관: { en: 'Exhibition Hall', vi: 'Triển lãm' },
  복합문화공간: { en: 'Cultural Space', vi: 'Không gian văn hóa' },
};

export interface NaverHostCallbacks {
  addLog: (level: NaverMapLogEntry['level'], message: string) => void;
  isStopRequested: () => boolean;
  getBuildingOrigin: () => NaverMapBuildingOrigin | null;
  getActivePlaceInterceptedPhotos?: () => string[];
}
