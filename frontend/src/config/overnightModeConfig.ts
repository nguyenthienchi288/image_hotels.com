import { OvernightStepKey } from '../types';

export interface OvernightStepMeta {
  key: OvernightStepKey;
  label: string;
  shortLabel: string;
  description: string;
}

/**
 * Cấu hình tập trung toàn bộ văn bản hiển thị Tiếng Việt, chú thích, nhãn nút
 * và cờ ẩn/hiện phần tử cho Chế độ Chạy Kỹ Xuyên Đêm & Win32 Mouse Jiggler.
 */
export const OVERNIGHT_MODE_UI_CONFIG = {
  header: {
    toggleOnLabel: '🌙 Chạy Kỹ Xuyên Đêm: ĐANG BẬT (🖱️ Chống tắt màn hình)',
    toggleOnMobileLabel: '🌙 Xuyên Đêm: BẬT',
    toggleOffLabel: '🌙 Chế độ Xuyên Đêm: TẮT',
    toggleOffTooltip:
      'Bấm để bật Chế độ Chạy Kỹ Xuyên Đêm (tự động rê chuột chống màn hình chờ ASUS/Windows & nâng tối đa độ chính xác cho mọi công cụ)',
    toggleOnTooltip:
      'Đang bật Chạy Kỹ Xuyên Đêm & Chống màn hình chờ — bấm để tắt và trả về tốc độ nhanh ban ngày',
    openModalButton: '⚙️ Hàng đợi & Báo cáo',
    openModalTooltip:
      'Mở bảng điều khiển Chống tắt màn hình, Hàng đợi chạy chuỗi đa thư mục & Báo cáo Buổi sáng',
  },

  modal: {
    title: '🌙 Cài Đặt Xuyên Đêm & Hàng Đợi Tự Động',
    subtitle:
      'Treo laptop ASUS Windows chạy 8–12 tiếng không người canh: chống màn hình chờ mức Win32, tự nối Wi-Fi, giữ phẳng RAM và hậu kiểm sharp 100%',
    closeLabel: 'Đóng',
    tabs: {
      jiggler: '🖱️ Chống Tắt Màn Hình & Chạy Kỹ',
      queue: '🗂️ Hàng Đợi Chuỗi Đa Thư Mục',
      report: '🌅 Báo Cáo Nghiệm Thu Buổi Sáng',
    },
  },

  jigglerSection: {
    masterTitle: 'Công tắc Tổng Chế độ Chạy Kỹ Xuyên Đêm',
    masterOnDesc:
      'Đang BẬT — Toàn bộ 7 công cụ tự động chuyển sang cấu hình chạy chậm siêu kỹ, giữ RAM 32MB, tự chờ Wi-Fi 60 phút và bật giữ thức màn hình.',
    masterOffDesc:
      'Đang TẮT — Toàn bộ hệ thống giữ tốc độ nhanh ban ngày; tắt 100% tiến trình rê chuột nền.',
    jigglerCardTitle:
      '🖱️ Tự động rê chuột vi mô định kỳ chống màn hình chờ / ASUS OLED Care',
    jigglerCardSubtitle:
      'Phát sự kiện Win32 SendInput phần cứng (+6px → 120ms → -6px) đưa bộ đếm Windows GetLastInputInfo() về 0ms mà không bấm click.',
    intervalLabel: 'Chu kỳ rê chuột định kỳ',
    intervalOptions: [
      { value: 30, label: '30 giây' },
      { value: 45, label: '45 giây (Khuyên dùng)' },
      { value: 60, label: '60 giây' },
    ],
    activationModeLabel: 'Chế độ kích hoạt giữ thức',
    activationModes: [
      {
        value: 'always_when_enabled' as const,
        label: 'Luôn rê chuột ngay khi bật Chế độ Xuyên Đêm',
      },
      {
        value: 'only_when_jobs_active' as const,
        label: 'Chỉ rê chuột khi đang có công việc chạy',
      },
    ],
    f15Label:
      'Gửi kèm phím ảo vô hại VK_F15 (an toàn, không đóng Popover Google Flow / Agoda)',
    wifiRecoveryLabel:
      '📡 Tự động chờ mạng Wi-Fi khôi phục mỗi 15 giây (tối đa 60 phút) khi rớt mạng giữa đêm',
    testButtonLabel: '🖱️ Test rê chuột thử ngay (Nhìn thấy trên màn hình)',
    testingLabel: 'Đang phát xung Win32 SendInput +60px...',
    liveIdlePrefix: 'Lần rê chuột tự động gần nhất:',
    neverJiggledText: 'Chưa phát nhịp nào trong phiên hiện tại',
    userActiveNotice:
      'Tự động nhường chuột khi bạn đang thao tác máy trong 25 giây gần nhất • Tự tạm khóa 3.5 giây khi Chrome 9222 kéo thả.',
    watchdogBadge: 'Parent PID Watchdog: Tự tắt trong 2.5s nếu Backend đóng',
  },

  deepProfileCards: [
    {
      title: 'Bước 1 • Tải ảnh gốc',
      detail:
        'Cuộn chậm 350px/1.5s, tải tuần tự 1 luồng, retry 6 lần tới 60s, sharp kiểm tra từng ảnh (>= 300px, không cụt đuôi).',
    },
    {
      title: 'Bước 2A & 2B • Lọc trùng & AI',
      detail:
        'Lọc 4 tầng 512px đầy đủ + AI 768px cặp 74–86%. Phân loại 4 ảnh/lô @ 640px & Dual-Model Consensus (<90%).',
    },
    {
      title: 'Bước 3 • Google Flow 2K ULTRA',
      detail:
        'Đợi xong 100%, timeout 420s/ảnh, khóa 16:9 xác minh 4 lần, tự reload thử lại 3 lần & hậu kiểm 2K >= 1920px.',
    },
    {
      title: 'Naver • Agoda • Gemini Pool',
      detail:
        'API chạy 1 luồng giãn 2x (ngủ chờ 65–120s khi chạm trần). Agoda nghỉ 1200ms/bước + 4 vòng sửa bù; Ga giường 2 ảnh @ 1024px.',
    },
  ],

  queueSection: {
    title: 'Hàng Đợi Chạy Chuỗi Đa Thư Mục Qua Đêm (Overnight Batch Queue)',
    subtitle:
      'Thêm nhiều thư mục khách sạn để tự chạy nối đuôi suốt đêm. Hệ thống lưu Checkpoint sau mỗi bước hoàn tất.',
    folderPlaceholder:
      'Dán đường dẫn thư mục gốc (VD: C:\\Users\\...\\Hotel_Seoul)...',
    namePlaceholder: 'Tên gợi nhớ (tùy chọn)',
    flowUrlPlaceholder: 'Link Google Flow chung (nếu chọn bước Flow ULTRA)',
    quickPickLabel: 'Chọn nhanh từ thư mục vừa tải:',
    addButtonLabel: '➕ Thêm vào Hàng Đợi',
    startButtonLabel: '🌙 Bắt đầu Chạy Chuỗi Xuyên Đêm',
    resumeButtonLabel: '▶️ Tiếp tục từ Checkpoint',
    stopButtonLabel: '⏹ Dừng An Toàn',
    resetCheckpointLabel: '↺ Đặt lại Checkpoint',
    emptyText:
      'Chưa có thư mục nào trong hàng đợi. Thêm thư mục ở trên để chạy nối tiếp xuyên đêm.',
  },

  stepsMeta: [
    {
      key: 'prepare_jpg',
      label: 'Chuẩn hóa .JPG',
      shortLabel: 'Chuẩn .JPG',
      description: 'Đổi định dạng & kiểm tra toàn vẹn pixel bằng sharp',
    },
    {
      key: 'dedupe',
      label: 'Lọc trùng (512px)',
      shortLabel: 'Lọc trùng',
      description: 'Giữ ảnh nét nhất & độ phân giải cao nhất',
    },
    {
      key: 'scene_classify',
      label: 'Phân loại 13 không gian & lọc rác',
      shortLabel: 'Phân loại AI',
      description: 'Lô 4 ảnh 640px + kiểm chứng chéo 2 Model (<90%)',
    },
    {
      key: 'rename_en',
      label: 'Dịch & Đổi tên _ai.jpg',
      shortLabel: 'Đổi tên EN',
      description: 'Kiểm tra 0% ký tự tượng hình CJK/Hangul',
    },
    {
      key: 'google_flow_ultra',
      label: 'Google Flow 2K ULTRA',
      shortLabel: 'Flow 2K',
      description: 'Đợi xong 100%, max 420s, retry 3 lần, hậu kiểm >=1920px',
    },
  ] as OvernightStepMeta[],

  reportSection: {
    title: '🌅 Báo Cáo Nghiệm Thu Buổi Sáng',
    subtitle:
      'Tổng hợp đầy đủ thời lượng, số nhịp giữ thức, các lần tự vượt lỗi ban đêm và thống kê thành phẩm từng dự án.',
    emptyTitle: 'Chưa có Báo cáo Buổi sáng nào',
    emptyDesc:
      'Khi bạn chạy xong Hàng đợi Chạy Chuỗi Xuyên Đêm, bảng tổng kết sáng hôm sau sẽ tự động xuất hiện tại đây.',
    openFolderLabel: '📂 Mở thư mục thành phẩm',
    flaggedTitle: '⚠️ Một số mục / ảnh cá biệt cần kiểm tra tay (nếu có)',
    noFlaggedText:
      '✅ Tuyệt đối sạch sẽ! Không có ảnh hỏng hay mục nào cần xử lý thủ công.',
  },

  visibilityFlags: {
    showF15Option: true,
    showWifiRecoveryOption: true,
    showDeepProfileCards: true,
    showJigglerLiveCounter: true,
    showQueueTab: true,
    showMorningReportTab: true,
  },
} as const;
