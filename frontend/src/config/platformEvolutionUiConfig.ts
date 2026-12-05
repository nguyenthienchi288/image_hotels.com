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
      badge: 'Kho Media',
      label: 'Media Hub & OTA',
      subtitle: 'Dual-Format • Cloud S3/R2 • Manifest',
    },
    remoteMonitorHeaderBtn: 'Giam sat tu xa',
    remoteMonitorHeaderTooltip:
      'Xem trang thai SQLite, Worker Pool, Tien trinh chay ngam, Nhat ky loi va Tra cuu danh muc khach san',
  },

  jobExecutionBar: {
    idleLabel: 'San sang thuc thi',
    runningPrefix: 'Dang chay',
    finishedEarlyLabel: 'Da chot som ket qua',
    completedLabel: 'Da hoan tat',
    errorLabel: 'Gap loi khi xu ly',
    cancelledLabel: 'Da huy tien trinh',
    finishEarlyButton: 'Hoan tat som (Lay KQ)',
    cancelButton: 'Huy bo',
    refreshButton: 'Lam moi',
  },

  remoteMonitor: {
    title: 'Trung tam Giam sat & Dieu khien Tu xa',
    subtitle:
      'Theo doi suc khoe SQLite WAL, Worker Threads, tien trinh Async Job va danh sach Trace chup loi thuc te.',
    closeButton: 'Dong',
    refreshButton: 'Tai lai',
    pinTitle: 'Xac thuc ma PIN truy cap tu xa',
    pinPlaceholder: 'Nhap ma REMOTE_ACCESS_PIN...',
    pinSubmitButton: 'Xac nhan PIN',
    sectionHealth: 'Trang thai Ha tang He thong',
    sectionJobs: 'Tien trinh Async & Chot ket qua som',
    sectionCatalog: 'Tra cuu nhanh Danh muc Khach san (hotels.txt)',
    catalogPlaceholder: 'Nhap ten khach san, ma ho... vi du: central, lotte, seoul',
    catalogSearchButton: 'Tim kiem',
    sectionTraces: 'Nhat ky Trace loi Automation (Toi da 50 ban ghi)',
    emptyJobsText: 'Chua co tien trinh Async nao duoc ghi nhan trong phien.',
    emptyTracesText: 'Chua ghi nhan trace loi nao tu Google Flow / Agoda / Naver Map.',
  },

  mediaHub: {
    title: 'Media Hub: Chuan hoa Kep OTA & Web, Cloud S3/R2 va OTA Manifest',
    subtitle:
      'Xuat song song anh JPG chuan OTA va ban WebP/AVIF nhe hon 65-80%, dong bo len S3/R2 khong trung lap SHA-256 va xuat Manifest 5 kenh OTA.',
    folderSectionTitle: '1. Chon Thu muc Anh Khach san can Xuat ban',
    folderSelectLabel: 'Thu muc tai san trong downloads/',
    customPathLabel: 'Hoac nhap duong dan thu muc tuy chon tren may',
    customPathPlaceholder: 'Vi du: C:\\Users\\OS\\Downloads\\Hotel_ABC',
    optimizeSectionTitle: '2. Bo Chuan hoa Kep (Dual-Format Image Optimizer)',
    optimizeButton: 'Chay Chuan hoa Kep (.JPG + .WebP)',
    optimizeBusyButton: 'Dang nen & xuat song song...',
    cloudSectionTitle: '3. Cau hinh & Dong bo Cloud (AWS S3 / Cloudflare R2)',
    saveCloudConfigButton: 'Luu Cau hinh Cloud',
    dryRunUploadButton: 'Kiem tra SHA-256 (Dry Run)',
    realUploadButton: 'Dong bo len Cloud ngay',
    manifestSectionTitle: '4. Xuat OTA & PMS Manifest (5 Kenh)',
    manifestButton: 'Tao ota-manifest.json & ota-manifest.csv',
  },
} as const;
