import {
  AiLoadBalancerStrategy,
  AiModelGroup,
  AiWorkflowKey,
  AiWorkflowLoadPreference,
} from '../types';

export interface WorkflowUiMeta {
  key: AiWorkflowKey;
  title: string;
  shortTitle: string;
  description: string;
  profileLabel: string;
  offlineFallbackLabel: string;
}

export interface StrategyUiMeta {
  id: AiLoadBalancerStrategy;
  title: string;
  description: string;
  badge?: string;
}

/**
 * File cấu hình tập trung toàn bộ văn bản hiển thị, nhãn công tắc, mô tả chiến lược tải
 * và cờ ẩn/hiện cho Trung tâm Điều phối Gemini AI Toàn cục.
 */
export const AI_HUB_UI_CONFIG = {
  headerButton: {
    activePrefix: '⚡ API Pool: BẬT',
    offlineLabel: '📴 API: ĐANG TẮT (100% Offline)',
    tooltip: 'Mở Trung tâm Công tắc API & Bộ Cân Bằng Tải (6 Keys × 10 Models)',
  },

  drawer: {
    title: '🎛️ Trung Tâm API & Cân Bằng Tải',
    subtitle: 'Điều phối bể 6 API Keys × 10 Models & công tắc 7 công việc',
    closeLabel: 'Đóng',
    sections: {
      switchesTitle: '1. Công tắc Tổng & Từng Công Việc',
      tuningTitle: '2. Tinh chỉnh Bộ Cân Bằng Tải Ma Trận',
      keysTitle: '3. Quản lý 6 API Keys & Giám sát Tải Trực Tiếp',
    },
    masterSwitch: {
      title: 'Công tắc Tổng Gemini API toàn dự án',
      onDesc:
        'Đang BẬT — các công việc được phép sẽ rải tải mượt qua bể 6 Keys × 10 Models.',
      offDesc:
        'Đang TẮT — toàn bộ 7 công việc chuyển tức thì sang chế độ Offline / Trình duyệt (0 Token).',
      onBadge: 'ĐANG BẬT',
      offBadge: '100% OFFLINE',
    },
    tuningControls: {
      strategyLabel: 'Chiến lược phân bổ tải',
      safetyCapLabel: 'Trần an toàn RPM so với hạn mức gốc',
      safetyCapHint: 'Khuyên dùng 65% để tránh hoàn toàn lỗi 429 từ Google.',
      concurrencyLabel: 'Số luồng gọi API đồng thời toàn hệ thống',
      concurrencyHint: 'Giới hạn luồng chạy song song cùng lúc (1–8).',
      pacingLabel: 'Hệ số giãn nhịp chống dồn Burst',
      cooldownLabel: 'Thời gian cách ly riêng 1 ngăn (Key × Model) khi lỗi',
      autoFallbackLabel:
        '🛡️ Tự động chuyển sang Offline 0 Token nếu tắt API hoặc cạn sạch Quota',
      resetButton: '↺ Khôi phục mặc định tối ưu',
      modelsToggleTitle: 'Bật/Tắt từng Model trong 10 Models & Tải hôm nay',
    },
    keysSection: {
      testAllButton: '🔌 Kiểm tra sức khỏe toàn bộ 6 Keys',
      testingLabel: 'Đang kiểm tra đồng thời 6 Keys...',
      refreshButton: 'Làm mới',
      addTitle: '➕ Thêm API Key mới vào Pool',
      labelPlaceholder: 'Tên gợi nhớ (VD: Key Phụ)',
      keyPlaceholder: 'Dán API Key (AQ.... hoặc AIza....)',
      projectPlaceholder: 'Project ID (tùy chọn)',
      addButton: 'Thêm Key',
    },
  },

  taskToggleBar: {
    prefixLabel: 'Gemini API Cân bằng tải:',
    onBadge: 'BẬT',
    offBadge: 'TẮT (Offline)',
    masterOffBadge: 'TỔNG ĐANG TẮT',
    fallbackPrefix: 'Khi tắt:',
    openDrawerButton: '⚙️ Chỉnh tải',
  },

  pacingOptions: [
    { value: 0.5 as const, label: '0.5x (Nhanh)' },
    { value: 1 as const, label: '1.0x (Chuẩn êm)' },
    { value: 1.5 as const, label: '1.5x (Siêu an toàn)' },
  ],

  loadPreferences: [
    { id: 'auto', label: 'Tự động (Theo hub)' },
    { id: 'eco', label: 'Eco (Ưu tiên Lite)' },
    { id: 'balanced', label: 'Cân bằng mượt' },
    { id: 'high_accuracy', label: 'Chính xác cao' },
  ] as Array<{ id: AiWorkflowLoadPreference; label: string }>,

  strategies: [
    {
      id: 'weighted_smooth',
      title: 'Cân bằng mượt (Weighted Smooth)',
      description:
        'Tính điểm tổng hợp RPM + TPM + RPD + độ bận của từng Key để rải phẳng mượt.',
      badge: 'Khuyên dùng',
    },
    {
      id: 'strict_round_robin',
      title: 'Xoay vòng đều (Round Robin)',
      description: 'Chia tuần tự đều tăm tắp qua từng cặp Key × Model đang khỏe.',
    },
    {
      id: 'eco_lite_first',
      title: 'Tiết kiệm tối đa (Eco Lite First)',
      description:
        'Ưu tiên nhóm Flash Lite & Gemma RPM cao trước, tràn sang Flash chuẩn khi bận.',
    },
    {
      id: 'high_accuracy',
      title: 'Độ chính xác cao (High Accuracy)',
      description:
        'Ưu tiên nhóm Flash chuẩn trước cho các tác vụ chấm điểm chi tiết.',
    },
  ] as StrategyUiMeta[],

  modelGroups: {
    vision_lite: {
      title: 'Nhóm Vision Lite (RPM cao, siêu nhanh)',
      badgeClass: 'bg-emerald-50 text-emerald-700 border-emerald-200',
    },
    vision_standard: {
      title: 'Nhóm Vision Standard (Độ chính xác chi tiết)',
      badgeClass: 'bg-indigo-50 text-indigo-700 border-indigo-200',
    },
    text_only: {
      title: 'Nhóm Text Only — Gemma 4 (Dịch thuật 30 RPM)',
      badgeClass: 'bg-amber-50 text-amber-800 border-amber-200',
    },
  } as Record<AiModelGroup, { title: string; badgeClass: string }>,

  workflows: [
    {
      key: 'step1_scraper_translate',
      title: 'Bước 1 — Dịch tên khách sạn & hạng phòng khi tải',
      shortTitle: 'Bước 1 • Dịch tên khi tải',
      description:
        'Dùng Gemma 4 / Flash Lite chuẩn hóa tên phòng Hàn → Anh trong Hotels.com, Yanolja & Tải đa link.',
      profileLabel: 'text_fast',
      offlineFallbackLabel: 'Từ điển nội bộ + Google Translate miễn phí',
    },
    {
      key: 'step2_dedup_verify',
      title: 'Bước 2 — Kiểm chứng cặp ảnh trùng ranh giới khó',
      shortTitle: 'Bước 2 • AI duyệt ảnh trùng khó',
      description:
        'Mặc định TẮT để quét 4 tầng Offline siêu nhanh; BẬT để AI soi lại các cặp 82%–91%.',
      profileLabel: 'vision_precision',
      offlineFallbackLabel: 'Thuật toán 4 tầng pHash + ZNCC + HSV + Sobel Offline',
    },
    {
      key: 'step2_scene_classify',
      title: 'Bước 2 — Phân loại 13 không gian & lọc ảnh rác',
      shortTitle: 'Bước 2 • Phân loại 13 không gian',
      description:
        'Phân loại 16 ảnh nén/request và tự loại ảnh đồ vật, trang trí, ảnh chứa chữ.',
      profileLabel: 'vision_bulk',
      offlineFallbackLabel: 'AI SigLIP / CLIP Local chạy trực tiếp trên máy',
    },
    {
      key: 'step2_folder_translate',
      title: 'Bước 2 — Dịch tên thư mục & Đổi tên hàng loạt',
      shortTitle: 'Bước 2 • Dịch & Đổi tên thư mục',
      description:
        'Ưu tiên Gemma 4 (30 RPM) dịch tên thư mục chuẩn tiếng Anh khách sạn.',
      profileLabel: 'text_fast',
      offlineFallbackLabel: 'Từ điển khách sạn Offline + Translate miễn phí',
    },
    {
      key: 'step3_flow_smart_match',
      title: 'Bước 3 — Nhận diện phòng chưa gán nhãn cho Google Flow',
      shortTitle: 'Bước 3 • Nhận diện phòng Google Flow',
      description:
        'Tự soi ảnh mẫu trong thư mục lạ để gán đúng Prompt tối giản 16:9.',
      profileLabel: 'vision_bulk',
      offlineFallbackLabel: 'Khớp từ khóa tên thư mục nội bộ',
    },
    {
      key: 'tool_naver_pinterest_wide',
      title: 'Bản đồ Xung quanh (Google & Naver) + Pinterest — Dịch & Lọc góc rộng',
      shortTitle: 'Bản đồ • Dịch & Lọc góc rộng',
      description:
        'Chuẩn hóa từ khóa, dịch tên quán và giữ lại duy nhất ảnh kiến trúc/toàn cảnh góc rộng.',
      profileLabel: 'text_fast + vision_bulk',
      offlineFallbackLabel: 'Từ điển nội bộ + SigLIP Offline',
    },
    {
      key: 'tool_agoda_sorter_audit',
      title: 'Agoda — Xếp thứ tự 7 tầng & Kiểm tra ga giường nhăn',
      shortTitle: 'Agoda • Xếp ảnh & Soi ga giường',
      description:
        'Xếp hạng Contact Sheet 7 tầng và soi độ phẳng ga giường 2 vòng chính xác cao.',
      profileLabel: 'vision_bulk + vision_precision',
      offlineFallbackLabel: 'Engine Offline SigLIP + Sharp DoG (0 Token)',
    },
  ] as WorkflowUiMeta[],

  visibilityFlags: {
    showPerWorkflowLoadPreference: true,
    showModelToggleGrid: true,
    showAddKeyForm: true,
    showOfflineFallbackHintOnTaskBar: true,
  },
} as const;

export const AI_WORKFLOW_META_MAP: Record<AiWorkflowKey, WorkflowUiMeta> =
  AI_HUB_UI_CONFIG.workflows.reduce(
    (acc, item) => {
      acc[item.key] = item;
      return acc;
    },
    {} as Record<AiWorkflowKey, WorkflowUiMeta>,
  );
