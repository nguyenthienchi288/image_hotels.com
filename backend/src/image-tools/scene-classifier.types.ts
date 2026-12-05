export type SceneCategoryKey =
  | 'exterior'
  | 'bedroom'
  | 'living_room'
  | 'bathroom'
  | 'kitchen'
  | 'dining_area'
  | 'dining_food'
  | 'recreation'
  | 'business'
  | 'family'
  | 'public_areas'
  | 'surrounding_views'
  | 'other';

export interface SceneCategoryMeta {
  key: SceneCategoryKey;
  labelVi: string;
  shortLabelVi: string;
  otaGroupVi: string;
  otaFolderPath: string;
  flatFolderPath: string;
  fileSlug: string;
}

export const SCENE_CATEGORIES: SceneCategoryMeta[] = [
  {
    key: 'exterior',
    labelVi: 'Ngoại thất',
    shortLabelVi: 'Ngoại thất',
    otaGroupVi: 'Ngoại thất',
    otaFolderPath: '01_Exterior',
    flatFolderPath: 'Exterior',
    fileSlug: 'Exterior',
  },
  {
    key: 'bedroom',
    labelVi: '(Các) phòng • Phòng ngủ',
    shortLabelVi: 'Phòng ngủ',
    otaGroupVi: '(Các) phòng',
    otaFolderPath: '02_Rooms/Bedroom',
    flatFolderPath: 'Bedroom',
    fileSlug: 'Bedroom',
  },
  {
    key: 'living_room',
    labelVi: '(Các) phòng • Phòng khách',
    shortLabelVi: 'Phòng khách',
    otaGroupVi: '(Các) phòng',
    otaFolderPath: '02_Rooms/Living_Room',
    flatFolderPath: 'Living_Room',
    fileSlug: 'Living_Room',
  },
  {
    key: 'bathroom',
    labelVi: '(Các) phòng • Phòng tắm',
    shortLabelVi: 'Phòng tắm',
    otaGroupVi: '(Các) phòng',
    otaFolderPath: '02_Rooms/Bathroom',
    flatFolderPath: 'Bathroom',
    fileSlug: 'Bathroom',
  },
  {
    key: 'kitchen',
    labelVi: '(Các) phòng • Nhà bếp',
    shortLabelVi: 'Nhà bếp',
    otaGroupVi: '(Các) phòng',
    otaFolderPath: '02_Rooms/Kitchen',
    flatFolderPath: 'Kitchen',
    fileSlug: 'Kitchen',
  },
  {
    key: 'dining_area',
    labelVi: '(Các) phòng • Nhà ăn',
    shortLabelVi: 'Nhà ăn',
    otaGroupVi: '(Các) phòng',
    otaFolderPath: '02_Rooms/Dining_Area',
    flatFolderPath: 'Dining_Area',
    fileSlug: 'Dining_Area',
  },
  {
    key: 'dining_food',
    labelVi: 'Ăn uống (Nhà hàng/Bar/Món ăn)',
    shortLabelVi: 'Ăn uống',
    otaGroupVi: 'Ăn uống',
    otaFolderPath: '03_Dining_Food',
    flatFolderPath: 'Dining_Food',
    fileSlug: 'Dining_Food',
  },
  {
    key: 'recreation',
    labelVi: 'Giải trí (Hồ bơi/Gym/Spa)',
    shortLabelVi: 'Giải trí',
    otaGroupVi: 'Giải trí',
    otaFolderPath: '04_Recreation',
    flatFolderPath: 'Recreation',
    fileSlug: 'Recreation',
  },
  {
    key: 'business',
    labelVi: 'Công việc (Phòng họp/Làm việc)',
    shortLabelVi: 'Công việc',
    otaGroupVi: 'Công việc',
    otaFolderPath: '05_Business',
    flatFolderPath: 'Business',
    fileSlug: 'Business',
  },
  {
    key: 'family',
    labelVi: 'Gia đình (Khu trẻ em/Gia đình)',
    shortLabelVi: 'Gia đình',
    otaGroupVi: 'Gia đình',
    otaFolderPath: '06_Family',
    flatFolderPath: 'Family',
    fileSlug: 'Family',
  },
  {
    key: 'public_areas',
    labelVi: 'Khu vực công cộng (Sảnh/Hành lang/Tiện ích chung)',
    shortLabelVi: 'Khu vực công cộng',
    otaGroupVi: 'Khu vực công cộng',
    otaFolderPath: '07_Public_Areas',
    flatFolderPath: 'Public_Areas',
    fileSlug: 'Public_Areas',
  },
  {
    key: 'surrounding_views',
    labelVi: 'Xem xung quanh đây (Ngoại cảnh/View biển phố)',
    shortLabelVi: 'Xem xung quanh đây',
    otaGroupVi: 'Xem xung quanh đây',
    otaFolderPath: '08_Surrounding_Views',
    flatFolderPath: 'Surrounding_Views',
    fileSlug: 'Surrounding_Views',
  },
  {
    key: 'other',
    labelVi: 'Khác',
    shortLabelVi: 'Khác',
    otaGroupVi: 'Khác',
    otaFolderPath: '09_Other',
    flatFolderPath: 'Other',
    fileSlug: 'Other',
  },
];

export const SCENE_CATEGORY_MAP: Record<SceneCategoryKey, SceneCategoryMeta> =
  SCENE_CATEGORIES.reduce(
    (acc, item) => {
      acc[item.key] = item;
      return acc;
    },
    {} as Record<SceneCategoryKey, SceneCategoryMeta>,
  );

export const COMPACT_CATEGORY_KEYS: SceneCategoryKey[] = SCENE_CATEGORIES.map(
  (c) => c.key,
);

export const SCENE_ANCHOR_PROMPTS: Record<SceneCategoryKey, string[]> = {
  exterior: [
    'exterior architecture of a hotel building facade',
    'outside view of an apartment building front and entrance gate',
    'multi-story hotel exterior building from street level or outdoor parking',
    'hotel entrance driveway signboard and building exterior wall',
  ],
  bedroom: [
    'hotel bedroom interior with a bed, mattress, pillows, and headboard',
    'sleeping room with double bed or twin beds and bedsheets',
    'cozy hotel guestroom featuring a made bed and bedside lamps',
    'apartment bedroom or studio sleeping area with a prominent bed',
  ],
  living_room: [
    'living room lounge area with sofa, couch, coffee table, and TV without a bed',
    'apartment sitting lounge with sofa seating and cushions',
    'suite living space featuring armchair, couch, and television',
    'modern living room interior with sofa set and rug',
  ],
  bathroom: [
    'bathroom washroom interior with toilet, sink vanity, mirror, shower glass partition, or bathtub and tiled walls',
    'hotel bathroom featuring shower booth, washbasin, mirror, and towels',
    'modern bathtub and bathroom vanity sink with marble or tile walls',
    'restroom interior with toilet bowl, sink faucet, and shower head',
  ],
  kitchen: [
    'apartment kitchen or kitchenette counter with cooking stove, induction cooktop, kitchen sink, cabinets, microwave, or refrigerator',
    'hotel suite kitchenette with counter, sink, washing machine, and fridge',
    'kitchen cabinets, cookware, electric kettle, and induction stove',
    'in-room cooking kitchen area with countertop and appliances',
  ],
  dining_area: [
    'indoor room dining area with a dining table and chairs for meals inside an apartment or suite',
    'private apartment dining table set with chairs near a kitchenette',
    'suite dining nook with wooden table and four chairs indoors',
  ],
  dining_food: [
    'hotel restaurant dining hall, breakfast buffet counter, cafe lounge, bar counter, or plated food and drinks',
    'commercial restaurant seating with tables, buffet dishes, or coffee bar',
    'close-up of plated meal, breakfast food, dessert, or cocktail drink',
    'hotel cafe bistro or rooftop bar counter with bottles and stools',
  ],
  recreation: [
    'swimming pool, fitness gym room with exercise machines, spa sauna, or leisure recreation facility',
    'indoor or outdoor hotel swimming pool with lounge chairs and water',
    'gym fitness center with treadmills, dumbbells, and workout equipment',
    'hotel spa massage room, sauna, jacuzzi tub, or wellness center',
  ],
  business: [
    'conference meeting room, boardroom with long table and chairs, seminar hall, or business center workspace',
    'office workspace desk with computer workstation in a hotel business lounge',
    'banquet seminar conference hall with projector screen and rows of chairs',
  ],
  family: [
    'kids playroom, indoor children playground with toys and slides, or family kid-friendly theme area',
    'children play zone with ball pit, colorful kids furniture, or baby crib play area',
    'family kids club room with cartoon decorations and children games',
  ],
  public_areas: [
    'hotel lobby reception front desk, interior hallway corridor, elevator hall, or shared coin laundry room',
    'hotel main lobby lounge with check-in reception counter and waiting seating',
    'indoor hotel corridor hallway with guestroom doors or elevator lobby',
    'shared building common lounge, luggage locker, or self-service laundry room',
  ],
  surrounding_views: [
    'outdoor scenic landscape view of ocean, beach, harbor, cruise ship, bridge, city skyline from above, or neighborhood street',
    'panoramic view from window or balcony overlooking sea, beach, bridge, or city buildings',
    'nearby tourist attraction, coastal boardwalk, park, or street scenery outside the hotel',
    'night city skyline view, ocean sunset, or aerial harbor scenery',
  ],
  other: [
    'close-up detail of small hotel amenity, hairdryer, electric kettle, slippers, sign, or abstract object',
    'close-up of hotel key card, toiletries bottle, towel fold, or wall sign',
    'floor plan diagram, text notice poster, or miscellaneous detail photo',
  ],
};

export type SceneRejectReason =
  | 'detail_object'
  | 'decoration'
  | 'has_text'
  | 'junk_other';

export interface SceneRejectCounts {
  total: number;
  detail_object: number;
  decoration: number;
  has_text: number;
  junk_other: number;
}

export const SCENE_REJECT_ANCHOR_PROMPTS: Record<
  Exclude<SceneRejectReason, 'junk_other'>,
  string[]
> = {
  detail_object: [
    'close-up detail photo of a single small hotel object such as electric kettle, hairdryer, remote control, slippers, toiletries bottle, toothbrush, mug, faucet, or door lock',
    'close-up macro shot of plated food, coffee cup, drink glass, bottle, or small table item without showing the room',
    'zoomed-in detail of room amenity, keycard, folded towel corner, or appliance button',
  ],
  decoration: [
    'close-up photo focusing on decorative flowers, floral bouquet vase, potted plant, framed wall painting, wall artwork, candle, sculpture, or plush toy',
    'artistic decorative centerpiece, ornamental vase, decorative tray, or wall art frame',
  ],
  has_text: [
    'promotional flyer, hotel advertisement banner with overlaid Korean or English text, price list, or event poster',
    'photo with large overlaid text captions, promotional graphic badges, room rules notice board, menu card, or floor plan diagram with text',
    'image collage with text headers, watermark text overlay, QR code notice, or instructional sign',
  ],
};

export interface SceneClassifyScanRequest {
  rootDirPath: string;
  useCenterCrop?: boolean;
  geminiApiKey?: string;
  geminiTurbo?: boolean;
  useGeminiFallback?: boolean;
}

export interface ClassifiedImageItem {
  id: string;
  filePath: string;
  relativePath: string;
  fileName: string;
  sourceFolder: string;
  sizeBytes: number;
  width: number;
  height: number;
  category: SceneCategoryKey;
  confidence: number;
  runnerUpCategory: SceneCategoryKey;
  runnerUpConfidence: number;
  needsReview: boolean;
  refinedByGemini?: boolean;
  isJunk?: boolean;
  isRejected?: boolean;
  rejectReason?: SceneRejectReason;
  engine?: 'local' | 'gemini_turbo' | 'local_plus_gemini';
  previewUrl: string;
}

export interface SceneClassifyProgressEvent {
  scanId: string;
  phase:
    | 'loading_model'
    | 'scanning'
    | 'gemini_refining'
    | 'completed'
    | 'cancelled'
    | 'error';
  message: string;
  modelName: string;
  modelProgress?: number;
  processed: number;
  total: number;
  percent: number;
  imagesPerSecond: number;
  currentFileName?: string;
  activeModels?: string[];
  congestionCount?: number;
}

export interface SceneClassifyScanResponse {
  scanId: string;
  rootDirPath: string;
  rootFolderName: string;
  modelUsed: string;
  usedCenterCrop: boolean;
  usedGeminiFallback: boolean;
  usedGeminiTurbo: boolean;
  junkCount: number;
  rejectedCount: number;
  rejectCounts: SceneRejectCounts;
  totalScanned: number;
  needsReviewCount: number;
  durationMs: number;
  countsByCategory: Record<SceneCategoryKey, number>;
  items: ClassifiedImageItem[];
}

export interface GeminiConfigStatus {
  hasDefaultKey: boolean;
  maskedKey: string;
  projectNumber: string;
  keyType: 'vertex_aq' | 'aiza' | 'other' | 'none';
  totalKeys?: number;
  enabledKeys?: number;
  totalModels?: number;
  totalSlots?: number;
  healthySlots?: number;
  loadBalanceBanner?: string;
}

export interface GeminiTestResult {
  ok: boolean;
  provider?: string;
  model?: string;
  keyId?: string;
  keyLabel?: string;
  maskedKey: string;
  latencyMs: number;
  error?: string;
  activeModels?: string[];
  activeShortLabels?: string[];
  poolSummary?: string;
}

export interface ManagedGeminiKeyInfo {
  id: string;
  label: string;
  maskedKey: string;
  keyType: 'vertex_aq' | 'aiza' | 'other';
  projectNumber?: string;
  enabled: boolean;
  createdAt: number;
  lastTestedAt?: number;
  lastTestOk?: boolean;
  lastTestLatencyMs?: number;
  lastTestModel?: string;
  lastTestError?: string;
  dailyRequests: number;
  activeSlots: number;
  coolingSlots: number;
  unsupportedSlots: number;
}

export interface GeminiPerKeyTelemetry {
  keyId: string;
  label: string;
  maskedKey: string;
  enabled: boolean;
  keyType: 'vertex_aq' | 'aiza' | 'other';
  projectNumber?: string;
  dailyRequests: number;
  inFlight: number;
  healthySlots: number;
  coolingSlots: number;
  unsupportedSlots: number;
  loadPct: number;
}

export interface GeminiPerModelTelemetry {
  modelId: string;
  activeModelId: string;
  shortLabel: string;
  tier: 1 | 2;
  taskType: 'vision' | 'text';
  softCapRpm: number;
  rpmLimit: number;
  minSpacingMs: number;
  dailyRequests: number;
  inFlight: number;
  healthySlots: number;
  coolingSlots: number;
  unsupportedSlots: number;
  loadPct: number;
}

export interface GeminiMatrixTelemetry {
  dateKey: string;
  totalKeys: number;
  enabledKeys: number;
  totalModels: number;
  totalSlots: number;
  healthySlots: number;
  coolingSlots: number;
  unsupportedSlots: number;
  avgLoadPct: number;
  totalDailyRequests: number;
  totalInFlight: number;
  perKeyStats: GeminiPerKeyTelemetry[];
  perModelStats: GeminiPerModelTelemetry[];
  summaryBanner: string;
}

export interface GeminiPoolStatusResponse {
  keys: ManagedGeminiKeyInfo[];
  telemetry: GeminiMatrixTelemetry;
}

export interface GeminiPoolKeyHealthResult {
  id: string;
  label: string;
  maskedKey: string;
  enabled: boolean;
  ok: boolean;
  provider?: string;
  model?: string;
  latencyMs: number;
  error?: string;
}

export interface GeminiPoolTestResponse {
  testedAt: number;
  totalKeys: number;
  healthyKeys: number;
  failedKeys: number;
  results: GeminiPoolKeyHealthResult[];
  telemetry: GeminiMatrixTelemetry;
}

export interface SceneClassifyApplyItem {
  id: string;
  filePath: string;
  sourceFolder: string;
  category: SceneCategoryKey;
}

export type SceneStructureMode = 'ota_tree' | 'flat_space';
export type SceneOperationMode = 'copy' | 'move';

export interface SceneClassifyApplyRequest {
  rootDirPath: string;
  outputDirPath?: string;
  structureMode: SceneStructureMode;
  operationMode: SceneOperationMode;
  keepRoomFolderPrefix?: boolean;
  filteredOutStats?: SceneRejectCounts;
  items: SceneClassifyApplyItem[];
}

export interface SceneClassifyApplyResponse {
  success: boolean;
  outputDir: string;
  structureMode: SceneStructureMode;
  operationMode: SceneOperationMode;
  totalProcessed: number;
  skippedMissing: number;
  folderCounts: Record<string, number>;
}
