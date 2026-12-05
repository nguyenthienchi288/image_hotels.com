export interface PlatformEvolutionVisibilityFlags {
  showRemoteMonitor: boolean;
  showMediaHub: boolean;
  showJobExecutionBar: boolean;
  showTraceViewer: boolean;
  showHotelCatalogSearch: boolean;
}

export const PLATFORM_EVOLUTION_UI_CONFIG = {
  visibilityFlags: {
    showRemoteMonitor: true,
    showMediaHub: true,
    showJobExecutionBar: true,
    showTraceViewer: true,
    showHotelCatalogSearch: true,
  } satisfies PlatformEvolutionVisibilityFlags,

  navigation: {
    mediaHubTab: {
      badge: '06',
      label: 'Kho Media',
      subtitle: 'Xuất ảnh kép, Cloud S3/R2 & Hồ sơ 5 kênh OTA',
    },
    remoteMonitorHeaderBtn: 'Giám sát từ xa',
    remoteMonitorHeaderTooltip:
      'Xem trạng thái hệ thống, Worker Pool, tiến trình chạy ngầm và tra cứu danh mục khách sạn',
  },

  jobExecutionBar: {
    idleLabel: 'Đang chờ',
    runningPrefix: 'Đang chạy',
    finishedEarlyLabel: 'Đã chốt sớm kết quả',
    completedLabel: 'Đã hoàn tất',
    errorLabel: 'Gặp lỗi khi xử lý',
    cancelledLabel: 'Đã hủy tiến trình',
    finishEarlyButton: 'Hoàn tất sớm (Lấy KQ)',
    cancelButton: 'Hủy bỏ',
    refreshButton: 'Làm mới',
  },

  remoteMonitor: {
    title: 'Trung tâm Giám sát & Điều khiển Từ xa',
    subtitle:
      'Theo dõi sức khỏe SQLite WAL, Worker Threads, tiến trình nền và nhật ký ảnh chụp lỗi thực tế.',
    closeButton: 'Đóng',
    refreshButton: 'Tải lại',
    pinTitle: 'Xác thực mã PIN truy cập từ xa',
    pinPlaceholder: 'Nhập mã PIN truy cập...',
    pinSubmitButton: 'Xác nhận PIN',
    sectionHealth: 'Trạng thái Hạ tầng Hệ thống',
    sectionJobs: 'Tiến trình nền & Chốt kết quả sớm',
    sectionCatalog: 'Tra cứu nhanh Danh mục Khách sạn',
    catalogPlaceholder: 'Nhập tên khách sạn hoặc mã số... ví dụ: central, lotte, seoul',
    catalogSearchButton: 'Tìm kiếm',
    sectionTraces: 'Nhật ký lỗi Tự động hóa (Tối đa 50 bản ghi)',
    emptyJobsText: 'Chưa có tiến trình chạy ngầm nào được ghi nhận trong phiên.',
    emptyTracesText: 'Hệ thống vận hành ổn định, chưa ghi nhận lỗi chụp màn hình nào.',
  },

  mediaHub: {
    title: 'Kho Media & Xuất bản OTA',
    subtitle:
      'Xuất song song ảnh JPG chuẩn OTA và bản WebP/AVIF dung lượng nhẹ, đồng bộ S3/R2 không trùng lặp SHA-256.',
    folderSectionTitle: '1. Chọn thư mục ảnh khách sạn',
    folderSelectLabel: 'Thư mục đã tải sẵn',
    customPathLabel: 'Hoặc nhập đường dẫn thư mục tùy chọn',
    customPathPlaceholder: 'Ví dụ: C:\\Users\\OS\\Downloads\\Hotel_ABC',
    optimizeSectionTitle: '2. Xuất ảnh kép (.JPG + .WebP)',
    optimizeButton: 'Xuất ảnh kép (.JPG + .WebP)',
    optimizeBusyButton: 'Đang nén & xuất song song...',
    cloudSectionTitle: '3. Đồng bộ Đám mây (AWS S3 / Cloudflare R2)',
    saveCloudConfigButton: 'Lưu cấu hình',
    dryRunUploadButton: 'Kiểm tra SHA-256 (Chạy thử)',
    realUploadButton: 'Đồng bộ lên Đám mây',
    manifestSectionTitle: '4. Hồ sơ 5 kênh OTA',
    manifestButton: 'Xuất tệp JSON & CSV (5 kênh)',
  },
} as const;
