import type { WorkspaceStep } from '../types';
import { FOLDER_DUAL_ACTION_UI_CONFIG } from './folderDualActionUiConfig';

export interface BentoNavItem {
  id: WorkspaceStep;
  number: string;
  label: string;
}

/**
 * Cấu hình tập trung giao diện Bento Grid + Tối giản + Chữ cỡ lớn.
 * Cho phép điều khiển cờ ẩn/hiện phần tử và đồng bộ văn bản Tiếng Việt có dấu 100%.
 */
export const BENTO_UI_MASTER_CONFIG = {
  appTitle: 'Hotels Image Suite',

  visibilityFlags: {
    showInlineApiBar: false,
    hideIdleJobExecutionBar: true,
    hideEmptyFlowFallbackList: true,
    showTechnicalInternalPaths: false,
    showCompactHeaderStatusDot: true,
    ...FOLDER_DUAL_ACTION_UI_CONFIG.visibilityFlags,
  },

  mainNav: [
    { id: 'step1-download', number: '01', label: 'Tải ảnh' },
    { id: 'step2-process', number: '02', label: 'Làm sạch' },
    { id: 'step3-flow', number: '03', label: 'Google Flow' },
    { id: 'naver-map', number: '04', label: 'Quét bản đồ' },
    { id: 'agoda-sorter', number: '05', label: 'Agoda' },
    { id: 'media-hub', number: '06', label: 'Kho Media' },
  ] satisfies BentoNavItem[],

  headerButtons: {
    apiKeysPrefix: 'API 6 Keys',
    apiKeysOffline: 'API Offline',
    overnightPrefix: 'Xuyên đêm',
    overnightSettingsAria: 'Cài đặt Xuyên đêm & Hàng đợi',
    remoteMonitor: 'Giám sát từ xa',
    storageCleanup: 'Dọn dung lượng',
    historyLog: 'Nhật ký',
    serverOnline: 'Máy chủ',
    serverOffline: 'Đang kết nối',
  },

  modules: {
    download: {
      batchTab: 'Gộp đa link',
      hotelsTab: 'Hotels.com',
      yanoljaTab: 'NOL Yanolja',
      downloadedTitle: 'Thư mục đã tải sẵn',
      batchInputTitle: 'Dán danh sách liên kết',
      batchPlaceholder:
        'Dán link Hotels.com hoặc NOL Yanolja (mỗi dòng 1 link).\nTất cả ảnh sẽ tự động gộp vào cùng một thư mục.',
      batchActionLabel: 'Tải ảnh ngay',
    },
    process: {
      converterTab: '1. Chuyển .JPG',
      deduplicatorTab: '2. Lọc ảnh trùng',
      classifierTab: '3. Phân loại phòng',
      renamerTab: '4. Đổi tên chuẩn',
    },
    flow: {
      chromeFlowTab: 'Google Flow (Chrome 9222)',
      apiStudioTab: 'Nano Banana 2K API',
      task1Tab: 'Việc 1: Gửi Prompt',
      task2Tab: 'Việc 2: Tải ảnh 2K',
      multiStationTitle: 'Trạm Đa Thư Mục ULTRA',
      multiStationDesc:
        'Chạy song song nhiều thư mục theo link Google Flow riêng biệt.',
      defaultModelLabel: 'Nano Banana 3',
      modelDeprecatedWarning:
        'Nano Banana Pro sẽ ngừng hoạt động từ ngày 22/12 — khuyến nghị dùng Nano Banana 3.',
      nativeResolutionLabel: 'Độ phân giải gốc: 2K / 1K',
      nativeResolution2K: '2K (2720x1530 • 0 tín dụng)',
      nativeResolution1K: '1K (Chuẩn nhanh)',
      thinkingLevelLabel: 'Cấp độ tư duy',
      thinkingLevels: {
        low: 'Thấp',
        medium: 'Trung bình',
        high: 'Cao',
      },
      mergedOneStepLabel: 'Chế độ Gộp 1 Bước: Tạo & Tải thẳng 2K',
      mergedOneStepDesc:
        'Tạo ảnh 2K gốc trên Nano Banana 3 và tải trực tiếp về máy theo tên file gốc, rút ngắn 50% thời gian.',
      restoreNanoBanana3PromptsLabel: 'Khôi phục bộ Prompt chuẩn Nano Banana 3',
      aspectRatioLabel: 'Tỷ lệ khung hình',
      aspectRatio16x9Label: '16:9 (Màn hình rộng)',
      flowDomainHint:
        'Mở dự án trên https://flow.google.com/project/... hoặc trang chỉnh sửa /edit/...',
    },
    nearbyMap: {
      scanCta: 'Bắt đầu quét địa điểm',
      pinterestCta: 'Tìm ảnh Pinterest',
    },
    agoda: {
      sorterTab: 'Sắp xếp thứ tự 7 tầng',
      beddingTab: 'Kiểm tra ga giường nhăn',
      urlLabel: 'Liên kết trang ảnh Agoda Extranet',
      urlPlaceholder:
        'https://portal.agoda.com/vi-vn/app/setting/photos/...',
      captureTabLabel: 'Lấy link đang mở',
      analyzeCta: 'Quét & Phân tích thứ tự',
      propertyLabel: 'Mã chỗ nghỉ (Property ID)',
      openChromeLabel: 'Mở Chrome',
      checkChromeLabel: 'Kiểm tra',
      restartChromeLabel: 'Khởi động lại Chrome',
      chromeNotConnected: 'Chưa kết nối Chrome làm việc',
    },
    mediaHub: {
      title: 'Kho Media & Xuất bản OTA',
      subtitle: 'Xuất ảnh kép .JPG + .WebP, đồng bộ S3/R2 và tạo hồ sơ 5 kênh OTA',
      selectFolderLabel: 'Chọn thư mục ảnh',
      dualExportTitle: 'Xuất ảnh kép (.JPG + .WebP)',
      dualExportCta: 'Xuất ảnh kép ngay',
      cloudSyncTitle: 'Đồng bộ Đám mây (S3 / R2)',
      manifestTitle: 'Hồ sơ 5 kênh OTA',
      manifestCta: 'Xuất tệp JSON & CSV',
    },
  },
} as const;
