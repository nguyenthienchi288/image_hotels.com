/**
 * Cấu hình tập trung giao diện cho hệ thống Quản lý Thư mục Gốc Thống nhất
 * và Hai Chế độ Đầu ra Chuẩn hóa (Xuất .ZIP & Áp dụng trực tiếp thư mục gốc).
 * Tuyệt đối không chứa biểu tượng cảm xúc; chỉ dùng Tiếng Việt có dấu chuẩn xác.
 */
export const FOLDER_DUAL_ACTION_UI_CONFIG = {
  visibilityFlags: {
    showRootFolderBar: true,
    showRollbackButton: true,
    showSubfolderCountBadge: true,
    showSnapshotHistoryDropdown: true,
    requireConfirmBeforeInPlace: true,
  },

  rootBar: {
    title: 'Thư mục gốc đang làm việc',
    subtitleEmpty:
      'Chọn thư mục ảnh trên ổ đĩa (ví dụ R&F_Princess) để dùng chung cho mọi bước xử lý.',
    pickButtonLabel: 'Chọn thư mục trên máy',
    pickingButtonLabel: 'Đang mở cửa sổ chọn...',
    pathInputPlaceholder: 'Dán đường dẫn thư mục (VD: C:\\Users\\...\\Downloads\\R&F_Princess)',
    applyPathButtonLabel: 'Nạp thư mục',
    clearButtonLabel: 'Bỏ chọn',
    dropHint: 'Hoặc kéo thả thư mục vào đây để tự nhận diện đường dẫn thật',
    subfoldersLabel: 'thư mục con',
    imagesLabel: 'ảnh',
    nonJpgLabel: 'chưa phải .JPG',
    rollbackLatestLabel: 'Hoàn tác lần sửa gần nhất',
    rollingBackLabel: 'Đang khôi phục...',
    snapshotsHistoryLabel: 'Điểm khôi phục',
    noSnapshotText: 'Chưa có điểm khôi phục nào',
    autoBackupBadge: 'Tự động sao lưu trước khi sửa trực tiếp',
  },

  dualBar: {
    sectionTitle: 'Hai chế độ đầu ra chuẩn hóa',
    sectionSubtitle:
      'Chọn xuất gói .ZIP an toàn hoặc áp dụng trực tiếp ngay bên trong thư mục gốc.',
    exportZipLabel: 'Xuất file .ZIP',
    exportZipBusyLabel: 'Đang đóng gói .ZIP...',
    exportZipHint: 'Tải xuống file .zip sạch, giữ nguyên thư mục gốc không đổi.',
    applyInPlaceLabel: 'Áp dụng trực tiếp vào thư mục gốc',
    applyInPlaceBusyLabel: 'Đang cập nhật trực tiếp...',
    applyInPlaceHint:
      'Sửa ngay trong thư mục gốc và tự động tạo bản chụp khôi phục an toàn.',
    noRootFolderWarning:
      'Hãy chọn hoặc dán đường dẫn thư mục gốc ở thanh phía trên trước khi áp dụng trực tiếp.',
    rollbackInlineButton: 'Hoàn tác vừa sửa',
  },

  confirmModal: {
    title: 'Xác nhận thay đổi trực tiếp thư mục gốc',
    description:
      'Thao tác này sẽ cập nhật tệp trực tiếp bên trong thư mục gốc bạn đang chọn. Hệ thống luôn chụp bản sao lưu an toàn trước khi thực hiện để bạn có thể Hoàn tác bất cứ lúc nào.',
    targetFolderLabel: 'Thư mục gốc đích',
    actionSummaryLabel: 'Nội dung thực hiện',
    safetyNotice:
      'Bản chụp khôi phục nhanh được lưu tách biệt ngoài thư mục gốc, không tạo tệp rác bên trong bộ ảnh của bạn.',
    cancelLabel: 'Hủy bỏ',
    confirmLabel: 'Xác nhận áp dụng ngay',
  },
} as const;
