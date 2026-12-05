import type { NearbyMapProvider, NaverMapPresetCategory } from '../types';

export const NEARBY_MAP_VISIBILITY_FLAGS = {
  showProviderSwitcher: true,
  showRadiusInput: true,
  showKoreanDualNameWhenGoogle: false,
  showCustomKeywordInput: true,
} as const;

export interface NearbyMapProviderUiCopy {
  id: NearbyMapProvider;
  label: string;
  shortLabel: string;
  regionTag: string;
  title: string;
  subtitle: string;
  mode1Title: string;
  mode1Desc: string;
  mode2Title: string;
  mode2Desc: string;
  buildingLabel: string;
  buildingPlaceholder: string;
  customKeywordLabel: string;
  customKeywordPlaceholder: string;
  mode2UrlLabel: string;
  mode2UrlPlaceholder: string;
  mode2OriginLabel: string;
  mode2OriginPlaceholder: string;
  chromeButtonLabel: string;
  chromeCheckHint: string;
  startButtonLabel: string;
  officialPhotosLabel: string;
  directionsCtaLabel: string;
  originSubtitle: string;
  defaultRadiusKm: number;
}

export const NEARBY_MAP_PROVIDER_CONFIG: Record<
  NearbyMapProvider,
  NearbyMapProviderUiCopy
> = {
  google: {
    id: 'google',
    label: 'Google Maps (Canada & Quốc tế)',
    shortLabel: 'Google Maps',
    regionTag: 'Quốc tế',
    title: 'Quét Địa Điểm Xung Quanh — Google Maps & Pinterest',
    subtitle:
      'Định vị tòa nhà tại Canada/Quốc tế trên Google Maps, tự động tìm địa điểm lân cận theo bán kính km và tải ảnh góc rộng từ Pinterest + Google Photos.',
    mode1Title: 'Chế độ 1: Định vị tòa nhà -> Quét quanh tòa nhà',
    mode1Desc:
      'Nhập tên/địa chỉ tòa nhà hoặc link Google Maps; hệ thống chạy trình duyệt cô lập riêng (không đụng Chrome 9222).',
    mode2Title: 'Chế độ 2: Đọc link / Tab Chrome 9222 hiện tại',
    mode2Desc:
      'Dán link Google Maps hoặc đọc trực tiếp tab Google Maps đang mở trên Chrome 9222 (chỉ đọc, không đóng tab).',
    buildingLabel: 'Tòa nhà / Địa chỉ mục tiêu (Canada & Quốc tế)',
    buildingPlaceholder:
      'VD: Parade II - CityPlace, 15 Iceboat Terrace, Toronto, ON, Canada hoặc link Google Maps...',
    customKeywordLabel: 'Từ khóa tự do (tùy chọn, VD: brunch, bakery, rooftop)',
    customKeywordPlaceholder:
      'VD: brunch, ramen, specialty coffee, nhà hàng hải sản...',
    mode2UrlLabel:
      'Link Google Maps trực tiếp (để trống nếu muốn đọc tab đang mở trên Chrome 9222)',
    mode2UrlPlaceholder:
      'https://www.google.com/maps/place/... hoặc https://maps.app.goo.gl/...',
    mode2OriginLabel: 'Tòa nhà gốc tính khoảng cách (km) — Tên hoặc link Google Maps',
    mode2OriginPlaceholder:
      'VD: 15 Iceboat Terrace, Toronto hoặc dán link Google Maps tòa nhà...',
    chromeButtonLabel: 'Mở Chrome Google Maps',
    chromeCheckHint:
      'Chế độ 1 dùng profile Chrome riêng biệt (port ngẫu nhiên); Chrome 9222 chỉ dùng cho Chế độ 2.',
    startButtonLabel: 'Bắt đầu quét Google Maps',
    officialPhotosLabel:
      'Lấy thêm ảnh kiến trúc/nội thất trên Google Maps Photos nếu Pinterest thiếu ảnh',
    directionsCtaLabel: 'Chỉ đường từ Tòa nhà (Google Maps)',
    originSubtitle: 'Tọa độ chuẩn hóa từ Google Maps (Canada / Quốc tế)',
    defaultRadiusKm: 3.0,
  },
  naver: {
    id: 'naver',
    label: 'Naver Map (Hàn Quốc)',
    shortLabel: 'Naver Map',
    regionTag: 'Hàn Quốc',
    title: 'Quét Địa Điểm Xung Quanh — Naver Map & Pinterest',
    subtitle:
      'Định vị tòa nhà tại Hàn Quốc trên Naver Map, tự động tìm quán ngon/điểm tham quan lân cận và tải ảnh góc rộng từ Pinterest + Naver.',
    mode1Title: 'Chế độ 1: Định vị tòa nhà -> Quét tự động quanh tòa nhà',
    mode1Desc:
      'Nhập tên tiếng Anh/Hàn hoặc link map.naver.com; tự động dịch Hàn-Anh-Việt và gom ảnh theo từng quán.',
    mode2Title: 'Chế độ 2: Quét danh sách / Tab đang mở (Chrome 9222)',
    mode2Desc:
      'Dán link Naver Map hoặc lấy trực tiếp danh sách quán đang mở trên Chrome 9222.',
    buildingLabel: 'Tòa nhà / Địa chỉ Hàn Quốc',
    buildingPlaceholder:
      'VD: Lotte World Tower Seoul, hoặc tiếng Hàn: 서울 강남구 테헤란로 152, hoặc link map.naver.com...',
    customKeywordLabel: 'Từ khóa tự do thêm (tùy chọn)',
    customKeywordPlaceholder:
      'VD: hanwoo bbq, rooftop cafe, tiệm bánh kem Hàn Quốc...',
    mode2UrlLabel:
      'Link Naver Map (hoặc để trống để quét trực tiếp tab đang mở trên Chrome 9222)',
    mode2UrlPlaceholder:
      'https://map.naver.com/p/search/... hoặc link quán trực tiếp',
    mode2OriginLabel: 'Tòa nhà gốc (Hàn Quốc) để tính km',
    mode2OriginPlaceholder:
      'VD: Myeongdong, Lotte Hotel Seoul, hoặc link map.naver.com...',
    chromeButtonLabel: 'Mở Chrome Naver Map',
    chromeCheckHint:
      'Kết nối Chrome làm việc (cổng 9222) để đọc danh sách quán ở Chế độ 2.',
    startButtonLabel: 'Bắt đầu quét Naver Map',
    officialPhotosLabel:
      'Ưu tiên bổ sung ảnh từ Naver Place khi nguồn Pinterest còn thiếu',
    directionsCtaLabel: 'Chỉ đường từ Tòa nhà (Naver)',
    originSubtitle: 'Tọa độ chuẩn hóa từ Naver Map (Hàn Quốc)',
    defaultRadiusKm: 3.0,
  },
};

export interface NearbyCategoryUiItem {
  id: NaverMapPresetCategory;
  label: string;
  googleQueryHint: string;
  naverQueryHint: string;
  desc: string;
}

export const NEARBY_CATEGORY_CONFIG: NearbyCategoryUiItem[] = [
  {
    id: 'restaurants',
    label: 'Nhà hàng (Restaurants)',
    googleQueryHint: 'Restaurants',
    naverQueryHint: '맛집',
    desc: 'Quán ăn, nhà hàng nổi bật lân cận',
  },
  {
    id: 'cafes',
    label: 'Quán Cafe (Cafes)',
    googleQueryHint: 'Cafes',
    naverQueryHint: '카페',
    desc: 'Cà phê, tiệm bánh, không gian làm việc',
  },
  {
    id: 'bars',
    label: 'Quán Bar & Pub (Bars)',
    googleQueryHint: 'Bars',
    naverQueryHint: '바 펍',
    desc: 'Bar, craft beer, pub buổi tối',
  },
  {
    id: 'cocktail_wine',
    label: 'Cocktail & Wine Bar',
    googleQueryHint: 'Cocktail Wine Bar',
    naverQueryHint: '칵테일 바 와인바',
    desc: 'Lounge cocktail, rượu vang, rooftop bar',
  },
  {
    id: 'attractions',
    label: 'Điểm tham quan (Attractions)',
    googleQueryHint: 'Tourist Attractions',
    naverQueryHint: '관광명소 가볼만한곳',
    desc: 'Công viên, bảo tàng, điểm check-in kiến trúc',
  },
];
