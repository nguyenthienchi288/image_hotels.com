import type { Chrome9222Rect } from '../common/chrome-9222-manager.service';

export type AgodaPhotoTierKey =
  | '1_building_full'
  | '2_facade_entrance'
  | '3_exterior_scenic'
  | '4_lobby_public'
  | '5_onsite_facilities'
  | '6_dining_services'
  | '7_rooms_other';

export interface AgodaTierMeta {
  key: AgodaPhotoTierKey;
  orderNumber: number;
  labelVi: string;
  shortLabelVi: string;
  descriptionVi: string;
}

export const DEFAULT_AGODA_TIER_ORDER: AgodaPhotoTierKey[] = [
  '1_building_full',
  '2_facade_entrance',
  '3_exterior_scenic',
  '4_lobby_public',
  '5_onsite_facilities',
  '6_dining_services',
  '7_rooms_other',
];

export const AGODA_TIER_META: Record<AgodaPhotoTierKey, AgodaTierMeta> = {
  '1_building_full': {
    key: '1_building_full',
    orderNumber: 1,
    labelVi: 'Tầng 1 - Tổng thể tòa nhà',
    shortLabelVi: '1. Tổng thể tòa nhà',
    descriptionVi:
      'Toàn cảnh khối kiến trúc tòa nhà nhìn từ ngoài (ban ngày sáng đẹp đứng đầu #1, ban đêm kế tiếp).',
  },
  '2_facade_entrance': {
    key: '2_facade_entrance',
    orderNumber: 2,
    labelVi: 'Tầng 2 - Mặt tiền gần & Cổng vào',
    shortLabelVi: '2. Mặt tiền & Lối vào',
    descriptionVi:
      'Cổng vào chính, bảng hiệu tên tòa nhà/khách sạn, sảnh mặt tiền nhìn từ đường.',
  },
  '3_exterior_scenic': {
    key: '3_exterior_scenic',
    orderNumber: 3,
    labelVi: 'Tầng 3 - Ngoại cảnh & View xung quanh',
    shortLabelVi: '3. Ngoại cảnh & View',
    descriptionVi:
      'View thành phố, biển, cầu cảng từ trên cao, đường phố hoặc cảnh đẹp quanh tòa nhà.',
  },
  '4_lobby_public': {
    key: '4_lobby_public',
    orderNumber: 4,
    labelVi: 'Tầng 4 - Sảnh & Khu vực chung',
    shortLabelVi: '4. Sảnh & Khu chung',
    descriptionVi:
      'Quầy lễ tân, sảnh chờ chính, sảnh thang máy, hành lang tòa nhà.',
  },
  '5_onsite_facilities': {
    key: '5_onsite_facilities',
    orderNumber: 5,
    labelVi: 'Tầng 5 - Tiện ích nội khu',
    shortLabelVi: '5. Tiện ích nội khu',
    descriptionVi:
      'Phòng tập Gym, hồ bơi, khu giặt sấy, khu sinh hoạt chung, phòng họp/làm việc.',
  },
  '6_dining_services': {
    key: '6_dining_services',
    orderNumber: 6,
    labelVi: 'Tầng 6 - Ăn uống, Cafe & Dịch vụ',
    shortLabelVi: '6. Cafe / Ăn uống / Dịch vụ',
    descriptionVi:
      'Quán cafe, lounge ăn sáng, nhà hàng, cửa hàng tiện lợi/dịch vụ thương mại trong hoặc sát tòa nhà.',
  },
  '7_rooms_other': {
    key: '7_rooms_other',
    orderNumber: 7,
    labelVi: 'Tầng 7 - Phòng lưu trú & Chi tiết khác',
    shortLabelVi: '7. Phòng & Khác',
    descriptionVi:
      'Phòng ngủ, phòng khách, bếp, phòng tắm hoặc ảnh góc hẹp chi tiết (xếp cuối cùng).',
  },
};

export type AgodaSectionKind = 'property' | 'room';

export type AgodaRoomTierKey =
  | 'room_1_bedroom_wide'
  | 'room_2_living_kitchen'
  | 'room_3_view_balcony'
  | 'room_4_bathroom_other';

export const DEFAULT_AGODA_ROOM_TIER_ORDER: AgodaRoomTierKey[] = [
  'room_1_bedroom_wide',
  'room_2_living_kitchen',
  'room_3_view_balcony',
  'room_4_bathroom_other',
];

export const AGODA_ROOM_TIER_META: Record<
  AgodaRoomTierKey,
  {
    key: AgodaRoomTierKey;
    orderNumber: number;
    labelVi: string;
    shortLabelVi: string;
    descriptionVi: string;
  }
> = {
  room_1_bedroom_wide: {
    key: 'room_1_bedroom_wide',
    orderNumber: 1,
    labelVi: 'Tầng 1 - Phòng ngủ / Giường rộng (Ảnh chính phòng)',
    shortLabelVi: '1. Phòng ngủ / Giường rộng',
    descriptionVi:
      'Góc rộng toàn cảnh phòng ngủ và giường chính sáng đẹp, thẳng trục — ưu tiên làm Ảnh chính (#1) của hạng phòng.',
  },
  room_2_living_kitchen: {
    key: 'room_2_living_kitchen',
    orderNumber: 2,
    labelVi: 'Tầng 2 - Phòng khách / Bếp / Bàn ăn',
    shortLabelVi: '2. Phòng khách / Bếp',
    descriptionVi:
      'Khu vực sofa tiếp khách, bàn làm việc, quầy bếp mini hoặc bàn ăn bên trong phòng.',
  },
  room_3_view_balcony: {
    key: 'room_3_view_balcony',
    orderNumber: 3,
    labelVi: 'Tầng 3 - View cửa sổ / Ban công',
    shortLabelVi: '3. View / Ban công',
    descriptionVi:
      'Góc nhìn ra ngoài từ cửa sổ, ban công, sân hiên riêng của phòng.',
  },
  room_4_bathroom_other: {
    key: 'room_4_bathroom_other',
    orderNumber: 4,
    labelVi: 'Tầng 4 - Phòng tắm & Chi tiết',
    shortLabelVi: '4. Phòng tắm & Chi tiết',
    descriptionVi:
      'Phòng tắm, vòi sen, bồn rửa mặt, bồn tắm hoặc các góc cận chi tiết (xếp cuối cùng).',
  },
};

export interface AgodaTabInfo {
  id: string;
  title: string;
  url: string;
  isPhotosPage: boolean;
  propertyId?: string;
}

export interface AgodaCdpStatus {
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
  port?: number;
  latencyMs?: number;
  cdpUrl: string;
  allTabsCount: number;
  agodaTabs: AgodaTabInfo[];
  selectedTab?: AgodaTabInfo;
  message: string;
}

export interface AgodaPhotoItem {
  id: string;
  photoId: string;
  sectionId: string;
  sectionTitle: string;
  sectionKind: AgodaSectionKind;
  currentIndex: number;
  targetIndex: number;
  thumbUrl: string;
  canonicalUrlKey: string;
  isMainPhoto: boolean;
  tier: AgodaPhotoTierKey;
  roomTier?: AgodaRoomTierKey;
  subScore: number;
  isNightShot: boolean;
  aiReason: string;
  manualPinnedMain?: boolean;
}

export interface AgodaPhotoSection {
  sectionId: string;
  sectionTitle: string;
  kind: AgodaSectionKind;
  expectedCount: number;
  domSectionIndex: number;
  aiRanked: boolean;
  photos: AgodaPhotoItem[];
}

export interface AgodaSorterLogEntry {
  timestamp: string;
  level: 'info' | 'success' | 'warn' | 'error';
  message: string;
}

export type AgodaSorterStatus =
  | 'idle'
  | 'scanning'
  | 'ranking'
  | 'ready'
  | 'applying'
  | 'completed'
  | 'stopped'
  | 'login_required'
  | 'error';

export type AgodaApplyMethod =
  | 'none'
  | 'api_replay'
  | 'drag_drop'
  | 'main_photo_only';

export type AgodaSorterPhase =
  | 'idle'
  | 'scanning_cache'
  | 'ai_contact_sheet'
  | 'applying_sort'
  | 'done';

export interface AgodaSorterState {
  jobId: string;
  status: AgodaSorterStatus;
  phase: AgodaSorterPhase;
  phaseProgressPct: number;
  agodaUrl: string;
  propertyId: string;
  hotelTitle: string;
  step: string;
  totalPhotos: number;
  rankedPhotos: number;
  cacheHitsCount: number;
  cacheMissesCount: number;
  skippedTailCount: number;
  elapsedMs?: number;
  appliedCount: number;
  totalApplySteps: number;
  applyMethod: AgodaApplyMethod;
  modelsUsed: string[];
  tierOrder: AgodaPhotoTierKey[];
  activeSectionId: string;
  sections: AgodaPhotoSection[];
  photos: AgodaPhotoItem[];
  movedSuccessCount: number;
  totalMovesNeeded: number;
  exactMatchesCount: number;
  auditTotalCount: number;
  mainPhotoExactMatch: boolean;
  mainPhotoUpdated: boolean;
  aiSortLocked: boolean;
  warningModalDismissed?: boolean;
  dragProtocolUsed?: 'html5' | 'pointer' | 'api' | 'hybrid';
  applyWarning?: string;
  logs: AgodaSorterLogEntry[];
  startedAt: number;
  completedAt?: number;
  error?: string;
}

export interface ScanAndRankAgodaDto {
  agodaUrl?: string;
  cdpUrl?: string;
  targetTabId?: string;
  geminiApiKey?: string;
  tierOrder?: AgodaPhotoTierKey[];
  forceReanalyze?: boolean;
}

export interface RankAgodaSectionDto {
  sectionId: string;
  geminiApiKey?: string;
  roomTierOrder?: AgodaRoomTierKey[];
  tierOrder?: AgodaPhotoTierKey[];
  forceReanalyze?: boolean;
}

export interface ApplyAgodaOrderDto {
  agodaUrl?: string;
  cdpUrl?: string;
  targetTabId?: string;
  sectionId: string;
  sectionTitle?: string;
  sectionKind?: AgodaSectionKind;
  propertyId?: string;
  tierOrder?: AgodaPhotoTierKey[];
  roomTierOrder?: AgodaRoomTierKey[];
  targetPhotoKeys?: string[];
  orderedItems: AgodaPhotoItem[];
}

export interface AgodaCacheClearResponse {
  cleared: boolean;
  propertyId?: string;
  removedCount: number;
  message: string;
}

export interface AgodaSorterSyncPayload {
  state: AgodaSorterState;
  cdp: AgodaCdpStatus;
}

export * from './bedding-auditor.types';
