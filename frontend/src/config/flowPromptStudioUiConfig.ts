export type FlowPromptTimeOfDayKey =
  | 'morning_sun'
  | 'twilight_dusk'
  | 'blue_hour_night';

export type FlowPromptTimeSelectionMode =
  | FlowPromptTimeOfDayKey
  | 'per_folder';

export const FLOW_PROMPT_STUDIO_UI_CONFIG = {
  visibilityFlags: {
    showPromptTimeQuickBar: true,
    showPerFolderTimeOption: true,
    showPromptFolderTreeModal: true,
    showPromptPathMatcherTester: true,
  },

  sectionTitle: 'Khung giờ ánh sáng & Thư viện 36 Prompt Nano Banana 3',
  activeSummaryPrefix: 'Đang áp dụng:',
  activeMatrixName: 'Bộ 12 Không gian chuẩn Nano Banana 3',
  openVisualStudioButton: 'Mở Bảng Cấu Hình Prompt Trực Quan',

  timeOfDayButtons: [
    {
      id: 'morning_sun' as FlowPromptTimeSelectionMode,
      label: 'Nắng sớm',
      shortDesc: 'Ánh sáng ban mai tự nhiên, trong trẻo',
    },
    {
      id: 'twilight_dusk' as FlowPromptTimeSelectionMode,
      label: 'Chạng vạng',
      shortDesc: 'Chiều hoàng hôn dịu cân bằng đèn nội thất',
    },
    {
      id: 'blue_hour_night' as FlowPromptTimeSelectionMode,
      label: 'Đêm xanh',
      shortDesc: 'Trời xanh cobalt nổi bật ánh sáng kiến trúc',
    },
    {
      id: 'per_folder' as FlowPromptTimeSelectionMode,
      label: 'Theo từng thư mục',
      shortDesc: 'Áp dụng khung giờ riêng đã cài cho mỗi không gian',
    },
  ],

  modal: {
    title: 'Bảng Cấu Hình 36 Prompt Chuẩn Nano Banana 3',
    subtitle:
      'Quản lý trực quan 12 thư mục không gian khách sạn x 3 thời điểm ánh sáng (Nắng sớm, Chạng vạng, Đêm xanh).',
    leftTreeTitle: 'Cây Thư Mục Chuẩn (01 - 08)',
    roomGroupLabel: '02_Rooms (Không gian phòng)',
    customGroupTitle: 'Mẫu Prompt Tự Tạo Riêng',
    addCustomButton: 'Thêm mẫu mới',
    setDefaultTimeButton: 'Đặt khung giờ này làm mặc định cho riêng thư mục này',
    isDefaultTimeBadge: 'Đang là mặc định của thư mục',
    saveMatrixButton: 'Lưu thay đổi',
    resetSingleFolderButton: 'Khôi phục mục này về chuẩn gốc',
    resetAll36Button: 'Khôi phục toàn bộ 36 Prompt chuẩn',
    applyToInputButton: 'Áp vào khung nhập',
    pathTesterTitle: 'Kiểm tra tự động khớp tên file / thư mục',
    pathTesterPlaceholder:
      'Ví dụ: Outdoor_Areas_Bedroom_285.jpg hoặc 02_Rooms\\Kitchen\\img1.jpg',
    keywordsLabel: 'Từ khóa tự nhận diện:',
  },
} as const;
