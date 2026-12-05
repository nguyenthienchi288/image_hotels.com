import React, { useCallback, useEffect, useState } from 'react';
import {
  ArrowUpDown,
  Brain,
  Building2,
  CopyCheck,
  Download,
  FileImage,
  FolderClock,
  History,
  MapPin,
  Moon,
  Sparkles,
  Wand2,
  Wifi,
  WifiOff,
  Wrench,
  Zap,
} from 'lucide-react';
import { ActivityHistoryDrawer } from './components/ActivityHistoryDrawer';
import { AgodaPhotoSorter } from './components/AgodaPhotoSorter';
import { AiLoadBalancerDrawer } from './components/AiLoadBalancerDrawer';
import { BatchImageRenamer } from './components/BatchImageRenamer';
import { ControlPanel } from './components/ControlPanel';
import { DuplicateImageFinder } from './components/DuplicateImageFinder';
import { GalleryPreview } from './components/GalleryPreview';
import { GoogleFlowAutomation } from './components/GoogleFlowAutomation';
import { ImageToJpgConverter } from './components/ImageToJpgConverter';
import { LiveMonitor } from './components/LiveMonitor';
import { NanoBananaApiStudio } from './components/NanoBananaApiStudio';
import { NaverMapScraper } from './components/NaverMapScraper';
import { OvernightControlModal } from './components/OvernightControlModal';
import { ProgressPanel } from './components/ProgressPanel';
import { SceneClassifier } from './components/SceneClassifier';
import { StayBatchDownloader } from './components/StayBatchDownloader';
import { StorageCleanupModal } from './components/StorageCleanupModal';
import { ToastContainer } from './components/ToastContainer';
import { YanoljaDownloader } from './components/YanoljaDownloader';
import { MediaHubPanel } from './components/MediaHubPanel';
import { RemoteMonitorPanel } from './components/RemoteMonitorPanel';
import { AI_HUB_UI_CONFIG } from './config/aiHubUiConfig';
import { OVERNIGHT_MODE_UI_CONFIG } from './config/overnightModeConfig';
import { PLATFORM_EVOLUTION_UI_CONFIG } from './config/platformEvolutionUiConfig';
import { AiHubProvider, useAiHub } from './context/AiHubContext';
import {
  continueAfterVerification,
  createOvernightModeSocket,
  createScraperSocket,
  DEFAULT_HOTELS_URL,
  fetchHotelFilesForRenamer,
  getOvernightModeStatus,
  getScrapeStatus,
  listDownloadedHotels,
  startScrape,
  stopScrape,
  updateOvernightSettings,
} from './services/api';
import {
  AutoRenameConfig,
  DownloadedHotelSummary,
  DownloadSourceTab,
  JobState,
  LogEntry,
  OvernightSyncPayload,
  ProcessSubTab,
  RenamerHandoffBatch,
  TabProgress,
  ToastMessage,
  WorkspaceStep,
} from './types';

const INITIAL_JOB: JobState = {
  jobId: '',
  url: DEFAULT_HOTELS_URL,
  status: 'idle',
  step: 'Sẵn sàng',
  hotelName: '',
  hotelFolder: '',
  outputPath: '',
  tabs: [],
  totalImages: 0,
  downloadedImages: 0,
  failedImages: 0,
  logs: [],
  startedAt: 0,
};

export function App() {
  const [activeStep, setActiveStep] = useState<WorkspaceStep>('step1-download');
  const [downloadSource, setDownloadSource] =
    useState<DownloadSourceTab>('batch');
  const [processSubTab, setProcessSubTab] =
    useState<ProcessSubTab>('converter');
  const [toasts, setToasts] = useState<ToastMessage[]>([]);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [cleanupOpen, setCleanupOpen] = useState(false);
  const [overnightOpen, setOvernightOpen] = useState(false);
  const [remoteMonitorOpen, setRemoteMonitorOpen] = useState(false);
  const [overnightState, setOvernightState] =
    useState<OvernightSyncPayload | null>(null);
  const [overnightBusy, setOvernightBusy] = useState(false);
  const [step3Tab, setStep3Tab] = useState<'api-studio' | 'chrome-flow'>(
    'chrome-flow',
  );
  const [apiStudioFolderPath, setApiStudioFolderPath] = useState<
    string | undefined
  >(undefined);

  // State cho Hotels.com
  const [url, setUrl] = useState(DEFAULT_HOTELS_URL);
  const [visualMode, setVisualMode] = useState(true);
  const [includeAllPhotos, setIncludeAllPhotos] = useState(true);
  const [convertToJpg, setConvertToJpg] = useState(true);
  const [autoRename, setAutoRename] = useState<AutoRenameConfig>({
    enabled: false,
    separator: '',
    padLength: 1,
    startNumber: 1,
    suffix: '_ai.jpg',
  });
  const [job, setJob] = useState<JobState>(INITIAL_JOB);
  const [connected, setConnected] = useState(false);
  const [uiError, setUiError] = useState<string | null>(null);
  const [downloadedHotels, setDownloadedHotels] = useState<
    DownloadedHotelSummary[]
  >([]);

  // State handoff giữa các bước
  const [converterBatch, setConverterBatch] =
    useState<RenamerHandoffBatch | null>(null);
  const [renamerBatch, setRenamerBatch] = useState<RenamerHandoffBatch | null>(
    null,
  );
  const [yanoljaIncomingUrl, setYanoljaIncomingUrl] = useState<string | null>(
    null,
  );
  const [classifierFolderPath, setClassifierFolderPath] = useState<
    string | undefined
  >(undefined);

  const pushToast = useCallback(
    (type: ToastMessage['type'], text: string) => {
      const id = `toast_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      setToasts((prev) => [...prev, { id, type, text }]);
      setTimeout(() => {
        setToasts((prev) => prev.filter((t) => t.id !== id));
      }, 4200);
    },
    [],
  );

  const refreshDownloadedHotels = useCallback(() => {
    listDownloadedHotels()
      .then(setDownloadedHotels)
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    refreshDownloadedHotels();

    getScrapeStatus()
      .then((state) => {
        if (state && state.status && state.status !== 'idle') {
          setJob(state);
          if (state.url) setUrl(state.url);
        }
      })
      .catch(() => undefined);

    getOvernightModeStatus()
      .then(setOvernightState)
      .catch(() => undefined);

    const overnightSocket = createOvernightModeSocket();
    overnightSocket.on('overnight:sync', (payload: OvernightSyncPayload) => {
      if (payload) setOvernightState(payload);
    });

    const socket = createScraperSocket();

    socket.on('connect', () => setConnected(true));
    socket.on('disconnect', () => setConnected(false));

    socket.on('job:sync', (state: JobState) => {
      if (state) setJob(state);
    });

    socket.on('job:status', (partial: Partial<JobState>) => {
      setJob((prev) => ({ ...prev, ...partial }));
    });

    socket.on('job:log', (entry: LogEntry) => {
      setJob((prev) => ({
        ...prev,
        logs: [...prev.logs.slice(-499), entry],
      }));
    });

    socket.on('job:tabs', (tabs: TabProgress[]) => {
      setJob((prev) => ({ ...prev, tabs }));
    });

    socket.on(
      'job:progress',
      (payload: {
        tabIndex: number;
        tab: TabProgress;
        totalImages: number;
        downloadedImages: number;
        failedImages: number;
      }) => {
        setJob((prev) => {
          const nextTabs = [...prev.tabs];
          nextTabs[payload.tabIndex] = payload.tab;
          return {
            ...prev,
            tabs: nextTabs,
            totalImages: payload.totalImages,
            downloadedImages: payload.downloadedImages,
            failedImages: payload.failedImages,
          };
        });
      },
    );

    socket.on('job:complete', (completedJob: JobState) => {
      setJob(completedJob);
      refreshDownloadedHotels();
    });

    socket.on('job:error', (payload: { message: string; job?: JobState }) => {
      setUiError(payload.message);
      if (payload.job) {
        setJob(payload.job);
      }
    });

    return () => {
      socket.disconnect();
      overnightSocket.disconnect();
    };
  }, [refreshDownloadedHotels]);

  const handleToggleOvernightQuick = async () => {
    const nextEnabled = !(overnightState?.settings?.overnightModeEnabled ?? false);
    setOvernightBusy(true);
    try {
      const next = await updateOvernightSettings({
        overnightModeEnabled: nextEnabled,
      });
      setOvernightState(next);
      pushToast(
        nextEnabled ? 'success' : 'info',
        nextEnabled
          ? '🌙 Đã BẬT Chế độ Chạy Kỹ Xuyên Đêm + Win32 Chống màn hình chờ ASUS/Windows!'
          : '☀️ Đã TẮT Chế độ Xuyên Đêm — đã ngắt rê chuột nền và trả về tốc độ ban ngày.',
      );
    } catch (err) {
      pushToast(
        'error',
        err instanceof Error
          ? err.message
          : 'Không thay đổi được trạng thái Chế độ Xuyên Đêm.',
      );
    } finally {
      setOvernightBusy(false);
    }
  };

  const handleStart = async () => {
    setUiError(null);
    try {
      const started = await startScrape({
        url,
        headless: !visualMode,
        includeAllPhotos,
        convertToJpg,
        autoRename,
      });
      setJob(started);
    } catch (err) {
      setUiError(
        err instanceof Error ? err.message : 'Không thể bắt đầu tác vụ.',
      );
    }
  };

  const handleStop = async () => {
    await stopScrape().catch(() => undefined);
  };

  const handleContinueVerification = async () => {
    setUiError(null);
    try {
      await continueAfterVerification();
    } catch (err) {
      setUiError(
        err instanceof Error ? err.message : 'Không thể gửi tín hiệu tiếp tục.',
      );
    }
  };

  const handleOpenHotelInRenamer = async (hotelFolder: string) => {
    try {
      const res = await fetchHotelFilesForRenamer(hotelFolder);
      setRenamerBatch({
        batchId: `hotel_${Date.now()}`,
        rootFolderName: res.hotelFolder,
        sourceLabel: `Thư mục đã tải: ${res.hotelFolder} (${res.files.length} ảnh)`,
        sourceHotelFolder: res.hotelFolder,
        sourceLocalPath: res.outputPath,
        includeJpeg: true,
        files: res.files,
      });
      setActiveStep('step2-process');
      setProcessSubTab('renamer');
      pushToast(
        'success',
        `Đã mở "${res.hotelFolder}" (${res.files.length} ảnh) trong Bước 2 • Đổi Tên.`,
      );
    } catch (err) {
      pushToast(
        'error',
        err instanceof Error
          ? err.message
          : 'Không thể nạp thư mục vào Bước Đổi Tên.',
      );
    }
  };

  const handleOpenHotelInConverter = async (hotelFolder: string) => {
    try {
      const res = await fetchHotelFilesForRenamer(hotelFolder);
      setConverterBatch({
        batchId: `conv_${Date.now()}`,
        rootFolderName: res.hotelFolder,
        sourceLabel: `Thư mục đã tải: ${res.hotelFolder} (${res.files.length} ảnh)`,
        sourceHotelFolder: res.hotelFolder,
        sourceLocalPath: res.outputPath,
        includeJpeg: true,
        files: res.files,
      });
      setActiveStep('step2-process');
      setProcessSubTab('converter');
      pushToast(
        'success',
        `Đã nạp "${res.hotelFolder}" (${res.files.length} ảnh) vào Bước 2 • Chuyển .JPG.`,
      );
    } catch (err) {
      pushToast(
        'error',
        err instanceof Error
          ? err.message
          : 'Không thể nạp thư mục vào Bước Chuyển đổi .JPG.',
      );
    }
  };

  const handleConverterSendToRenamer = (batch: RenamerHandoffBatch) => {
    setRenamerBatch(batch);
    setActiveStep('step2-process');
    setProcessSubTab('renamer');
    pushToast(
      'success',
      `Đã chuyển ${batch.files.length} ảnh sang Bước Đổi Tên!`,
    );
  };

  const handleOpenHotelInDeduplicator = (hotelFolder: string) => {
    refreshDownloadedHotels();
    setActiveStep('step2-process');
    setProcessSubTab('deduplicator');
    pushToast(
      'info',
      `Đã chuyển sang Bước 2 • Lọc trùng! Hãy chọn thư mục "${hotelFolder}" trong danh sách để quét.`,
    );
  };

  const handleOpenHotelInClassifier = (
    hotelFolder: string,
    outputPath?: string,
  ) => {
    refreshDownloadedHotels();
    const matched = downloadedHotels.find(
      (h) => h.hotelFolder === hotelFolder,
    );
    setClassifierFolderPath(
      outputPath || matched?.outputPath || hotelFolder,
    );
    setActiveStep('step2-process');
    setProcessSubTab('classifier');
    pushToast(
      'info',
      `Đã nạp "${hotelFolder}" vào Bước 2 • Phân loại Không gian & OTA!`,
    );
  };

  const handleClassifierToGoogleFlow = async (classifiedDirPath: string) => {
    setApiStudioFolderPath(classifiedDirPath);
    setStep3Tab('chrome-flow');
    try {
      await navigator.clipboard.writeText(classifiedDirPath);
      pushToast(
        'success',
        `Đã nạp đường dẫn "${classifiedDirPath}" vào Bước 3 (Google Flow ULTRA)!`,
      );
    } catch {
      pushToast(
        'info',
        'Đã nạp thư mục sang Bước 3 (Google Flow ULTRA).',
      );
    }
    setActiveStep('step3-flow');
  };

  const handleSwitchToYanolja = (yanoljaUrl: string) => {
    setYanoljaIncomingUrl(yanoljaUrl);
    setActiveStep('step1-download');
    setDownloadSource('yanolja');
    pushToast('info', 'Tự động chuyển sang chế độ NOL Yanolja!');
  };

  const handleSwitchToHotels = (hotelsUrl: string) => {
    setUrl(hotelsUrl);
    setActiveStep('step1-download');
    setDownloadSource('hotels');
    pushToast('info', 'Tự động chuyển sang chế độ Hotels.com!');
  };

  const isRunning = job.status === 'running';
  const isWaitingVerification = job.status === 'waiting_verification';

  const mainWorkspaces: Array<{
    id: WorkspaceStep;
    badge: string;
    label: string;
    subtitle: string;
    icon: React.ReactNode;
  }> = [
    {
      id: 'step1-download',
      badge: 'Bước 1',
      label: 'Tải ảnh lưu trú',
      subtitle: 'Hotels.com & NOL Yanolja',
      icon: <Download className="h-4 w-4" />,
    },
    {
      id: 'step2-process',
      badge: 'Bước 2',
      label: 'Chuẩn hóa & Làm sạch ảnh',
      subtitle: 'Chuyển .JPG • Lọc trùng • Đổi tên',
      icon: <Wrench className="h-4 w-4" />,
    },
    {
      id: 'step3-flow',
      badge: 'Bước 3',
      label: 'Tự động hóa Google Flow',
      subtitle: 'Chỉnh sửa & Tải 2K/4K',
      icon: <Wand2 className="h-4 w-4" />,
    },
    {
      id: 'naver-map',
      badge: 'Công cụ',
      label: 'Quét Xung Quanh',
      subtitle: 'Google Maps & Naver Map',
      icon: <MapPin className="h-4 w-4" />,
    },
    {
      id: 'agoda-sorter',
      badge: 'Công cụ',
      label: 'Sắp xếp ảnh Agoda',
      subtitle: 'Xếp thứ tự 7 tầng Extranet',
      icon: <ArrowUpDown className="h-4 w-4" />,
    },
    ...(PLATFORM_EVOLUTION_UI_CONFIG.visibilityFlags.showMediaHub
      ? [
          {
            id: 'media-hub' as WorkspaceStep,
            badge: PLATFORM_EVOLUTION_UI_CONFIG.navigation.mediaHubTab.badge,
            label: PLATFORM_EVOLUTION_UI_CONFIG.navigation.mediaHubTab.label,
            subtitle:
              PLATFORM_EVOLUTION_UI_CONFIG.navigation.mediaHubTab.subtitle,
            icon: <FileImage className="h-4 w-4" />,
          },
        ]
      : []),
  ];

  return (
    <AiHubProvider onNotify={pushToast}>
      <div className="min-h-screen overflow-x-hidden bg-slate-50 text-slate-900">
      {/* Header + 3 Main Steps */}
      <header className="sticky top-0 z-30 border-b border-slate-200 bg-white/95 backdrop-blur">
        <div className="mx-auto max-w-7xl px-4 py-3.5 sm:px-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-blue-600 text-white shadow-sm">
                <Building2 className="h-5 w-5" />
              </div>
              <div>
                <h1 className="text-base font-bold tracking-tight text-slate-900 sm:text-lg">
                  Hotels Image Suite
                </h1>
                <p className="text-xs text-slate-500">
                  Quy trình 3 bước gọn nhẹ: Tải ảnh ➔ Chuẩn hóa &amp; Lọc trùng ➔ Google Flow 2K
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div className="inline-flex items-center overflow-hidden rounded-full border border-slate-200 bg-white shadow-xs">
                <button
                  type="button"
                  disabled={overnightBusy}
                  onClick={handleToggleOvernightQuick}
                  title={
                    overnightState?.settings?.overnightModeEnabled
                      ? OVERNIGHT_MODE_UI_CONFIG.header.toggleOnTooltip
                      : OVERNIGHT_MODE_UI_CONFIG.header.toggleOffTooltip
                  }
                  className={`inline-flex items-center gap-1.5 px-3 py-1 text-xs font-bold transition cursor-pointer disabled:opacity-60 ${
                    overnightState?.settings?.overnightModeEnabled
                      ? 'bg-indigo-600 text-white hover:bg-indigo-700'
                      : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                  }`}
                >
                  <Moon className="h-3.5 w-3.5 shrink-0" />
                  <span className="sm:hidden">
                    {overnightState?.settings?.overnightModeEnabled
                      ? OVERNIGHT_MODE_UI_CONFIG.header.toggleOnMobileLabel
                      : OVERNIGHT_MODE_UI_CONFIG.header.toggleOffLabel}
                  </span>
                  <span className="hidden sm:inline">
                    {overnightState?.settings?.overnightModeEnabled
                      ? OVERNIGHT_MODE_UI_CONFIG.header.toggleOnLabel
                      : OVERNIGHT_MODE_UI_CONFIG.header.toggleOffLabel}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => setOvernightOpen(true)}
                  title={OVERNIGHT_MODE_UI_CONFIG.header.openModalTooltip}
                  className="border-l border-slate-200 bg-white px-2.5 py-1 text-xs font-semibold text-slate-700 transition hover:bg-slate-50 cursor-pointer"
                >
                  {OVERNIGHT_MODE_UI_CONFIG.header.openModalButton}
                </button>
              </div>

              <AiHubHeaderButton />

              {PLATFORM_EVOLUTION_UI_CONFIG.visibilityFlags
                .showRemoteMonitor && (
                <button
                  type="button"
                  onClick={() => setRemoteMonitorOpen(true)}
                  title={
                    PLATFORM_EVOLUTION_UI_CONFIG.navigation
                      .remoteMonitorHeaderTooltip
                  }
                  className="inline-flex items-center gap-1.5 rounded-full border border-slate-300 bg-white px-3 py-1 text-xs font-semibold text-slate-700 shadow-xs transition hover:border-slate-400 hover:bg-slate-50 cursor-pointer"
                >
                  {
                    PLATFORM_EVOLUTION_UI_CONFIG.navigation
                      .remoteMonitorHeaderBtn
                  }
                </button>
              )}

              <button
                type="button"
                onClick={() => setCleanupOpen(true)}
                className="inline-flex items-center gap-1.5 rounded-full border border-amber-200 bg-amber-50 px-3 py-1 text-xs font-semibold text-amber-800 shadow-xs transition hover:border-amber-300 hover:bg-amber-100 cursor-pointer"
                title="Quét dung lượng và dọn dẹp Cache Chrome / file tạm an toàn"
              >
                🧹 Dọn rác
              </button>
              <button
                type="button"
                onClick={() => setHistoryOpen(true)}
                className="inline-flex items-center gap-1.5 rounded-full border border-slate-200 bg-white px-3 py-1 text-xs font-semibold text-slate-700 shadow-xs transition hover:border-slate-300 hover:bg-slate-50 cursor-pointer"
                title="Xem lịch sử thao tác các bước"
              >
                <History className="h-3.5 w-3.5 text-slate-600" />
                🕒 Nhật ký
              </button>

              <div
                className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium ${
                  connected
                    ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                    : 'border-amber-200 bg-amber-50 text-amber-700'
                }`}
              >
                {connected ? (
                  <>
                    <Wifi className="h-3.5 w-3.5" />
                    Đã kết nối máy chủ
                  </>
                ) : (
                  <>
                    <WifiOff className="h-3.5 w-3.5" />
                    Đang kết nối máy chủ...
                  </>
                )}
              </div>
            </div>
          </div>

          {/* 3 Main Workspaces + 2 Standalone Tools */}
          <nav
            aria-label="Không gian làm việc chính"
            className="mt-3.5 grid grid-cols-1 gap-2.5 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-6"
          >
            {mainWorkspaces.map((step) => {
              const active = activeStep === step.id;
              return (
                <button
                  key={step.id}
                  type="button"
                  onClick={() => setActiveStep(step.id)}
                  className={`flex items-center gap-3 rounded-xl border px-4 py-2.5 text-left transition ${
                    active
                      ? 'border-blue-600 bg-blue-50/70 text-slate-900 shadow-sm'
                      : 'border-slate-200 bg-white text-slate-600 hover:border-slate-300 hover:bg-slate-50'
                  }`}
                >
                  <span
                    className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${
                      active
                        ? 'bg-blue-600 text-white'
                        : 'bg-slate-100 text-slate-500'
                    }`}
                  >
                    {step.icon}
                  </span>
                  <span className="min-w-0">
                    <span className="block truncate text-sm font-semibold">
                      <span
                        className={active ? 'text-blue-700' : 'text-slate-500'}
                      >
                        {step.badge}:
                      </span>{' '}
                      {step.label}
                    </span>
                    <span className="block truncate text-[11px] text-slate-500">
                      {step.subtitle}
                    </span>
                  </span>
                </button>
              );
            })}
          </nav>
        </div>
      </header>

      {/* Main Content — Giữ nguyên DOM state khi chuyển Bước */}
      <main className="mx-auto max-w-7xl px-4 py-6 sm:px-6">
        {/* BƯỚC 1: Tải ảnh lưu trú (Hotels.com & NOL Yanolja) */}
        <div
          className={
            activeStep === 'step1-download' ? 'block space-y-5' : 'hidden'
          }
        >
          {/* Thanh chuyển nguồn tải gọn */}
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white px-4 py-3 shadow-sm">
            <div className="inline-flex flex-wrap rounded-xl border border-slate-200 bg-slate-50 p-1 text-xs font-semibold">
              <button
                type="button"
                onClick={() => setDownloadSource('batch')}
                className={`rounded-lg px-4 py-2 transition ${
                  downloadSource === 'batch'
                    ? 'bg-blue-600 text-white shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Đa link hỗn hợp (Gộp 1 thư mục)
              </button>
              <button
                type="button"
                onClick={() => setDownloadSource('hotels')}
                className={`rounded-lg px-4 py-2 transition ${
                  downloadSource === 'hotels'
                    ? 'bg-blue-600 text-white shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Hotels.com (Đơn lẻ)
              </button>
              <button
                type="button"
                onClick={() => setDownloadSource('yanolja')}
                className={`rounded-lg px-4 py-2 transition ${
                  downloadSource === 'yanolja'
                    ? 'bg-blue-600 text-white shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                NOL Yanolja (Đơn lẻ)
              </button>
            </div>
            <span className="text-xs text-slate-500">
              Hỗ trợ dán cùng lúc nhiều link <code>hotels.com</code> &amp;{' '}
              <code>nol.yanolja.com</code> gộp vào 1 cây thư mục
            </span>
          </div>

          <div className={downloadSource === 'batch' ? 'block' : 'hidden'}>
            <StayBatchDownloader
              onOpenInConverter={handleOpenHotelInConverter}
              onOpenInDeduplicator={handleOpenHotelInDeduplicator}
              onOpenInClassifier={handleOpenHotelInClassifier}
              onOpenInRenamer={handleOpenHotelInRenamer}
              onBatchComplete={refreshDownloadedHotels}
              onNotify={pushToast}
            />
          </div>

          <div
            className={
              downloadSource === 'hotels' ? 'block space-y-5' : 'hidden'
            }
          >
            <ControlPanel
              url={url}
              onUrlChange={setUrl}
              visualMode={visualMode}
              onVisualModeChange={setVisualMode}
              includeAllPhotos={includeAllPhotos}
              onIncludeAllPhotosChange={setIncludeAllPhotos}
              convertToJpg={convertToJpg}
              onConvertToJpgChange={setConvertToJpg}
              autoRename={autoRename}
              onAutoRenameChange={setAutoRename}
              isRunning={isRunning}
              isWaitingVerification={isWaitingVerification}
              onStart={handleStart}
              onStop={handleStop}
              onSwitchToYanolja={handleSwitchToYanolja}
              errorMessage={uiError || job.error}
            />

            <LiveMonitor
              status={job.status}
              step={job.step}
              logs={job.logs}
              onContinueVerification={handleContinueVerification}
            />

            <ProgressPanel
              status={job.status}
              step={job.step}
              tabs={job.tabs}
              totalImages={job.totalImages}
              downloadedImages={job.downloadedImages}
              failedImages={job.failedImages}
            />

            <GalleryPreview
              job={job}
              onOpenInRenamer={handleOpenHotelInRenamer}
            />
          </div>

          <div className={downloadSource === 'yanolja' ? 'block' : 'hidden'}>
            <YanoljaDownloader
              incomingUrl={yanoljaIncomingUrl}
              onOpenInConverter={handleOpenHotelInConverter}
              onOpenInRenamer={handleOpenHotelInRenamer}
              onSwitchToHotels={handleSwitchToHotels}
              onNotify={pushToast}
            />
          </div>

          {/* Danh sách thư mục đã tải dùng chung */}
          {downloadedHotels.length > 0 && (
            <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
              <div className="mb-2.5 flex items-center gap-2 text-xs font-semibold text-slate-700">
                <FolderClock className="h-4 w-4 text-amber-500" />
                Thư mục đã tải trên máy (backend/downloads)
              </div>
              <div className="flex flex-wrap gap-2.5">
                {downloadedHotels.map((item) => (
                  <div
                    key={item.hotelFolder}
                    className="flex items-center gap-3 rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2 text-xs"
                  >
                    <div>
                      <div className="font-semibold text-slate-900">
                        {item.hotelFolder}
                      </div>
                      <div className="text-[11px] text-slate-500">
                        {item.tabCount} thư mục • {item.imageCount} ảnh
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleOpenHotelInRenamer(item.hotelFolder)}
                      className="inline-flex items-center gap-1 rounded-lg bg-blue-600 px-2.5 py-1.5 font-medium text-white transition hover:bg-blue-700"
                    >
                      <Sparkles className="h-3.5 w-3.5" />
                      Chuyển sang Bước 2
                    </button>
                  </div>
                ))}
              </div>
            </section>
          )}
        </div>

        {/* BƯỚC 2: Chuẩn hóa & Làm sạch ảnh */}
        <div
          className={
            activeStep === 'step2-process' ? 'block space-y-5' : 'hidden'
          }
        >
          {/* Segmented Control 4 bước con */}
          <div className="rounded-xl border border-slate-200 bg-white p-2 shadow-sm">
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
              <button
                type="button"
                onClick={() => setProcessSubTab('converter')}
                className={`flex items-center justify-center gap-2 rounded-lg px-4 py-2.5 text-xs font-semibold transition ${
                  processSubTab === 'converter'
                    ? 'bg-blue-600 text-white shadow-sm'
                    : 'bg-slate-50 text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                }`}
              >
                <FileImage className="h-4 w-4" />
                1. Chuyển sang .JPG
              </button>
              <button
                type="button"
                onClick={() => setProcessSubTab('deduplicator')}
                className={`flex items-center justify-center gap-2 rounded-lg px-4 py-2.5 text-xs font-semibold transition ${
                  processSubTab === 'deduplicator'
                    ? 'bg-blue-600 text-white shadow-sm'
                    : 'bg-slate-50 text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                }`}
              >
                <CopyCheck className="h-4 w-4" />
                2. Lọc ảnh trùng / na ná
              </button>
              <button
                type="button"
                onClick={() => setProcessSubTab('classifier')}
                className={`flex items-center justify-center gap-2 rounded-lg px-4 py-2.5 text-xs font-semibold transition ${
                  processSubTab === 'classifier'
                    ? 'bg-indigo-600 text-white shadow-sm'
                    : 'bg-slate-50 text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                }`}
              >
                <Brain className="h-4 w-4" />
                3. 🧠 Phân loại Không gian &amp; OTA
              </button>
              <button
                type="button"
                onClick={() => setProcessSubTab('renamer')}
                className={`flex items-center justify-center gap-2 rounded-lg px-4 py-2.5 text-xs font-semibold transition ${
                  processSubTab === 'renamer'
                    ? 'bg-blue-600 text-white shadow-sm'
                    : 'bg-slate-50 text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                }`}
              >
                <Sparkles className="h-4 w-4" />
                4. Dịch Tiếng Anh &amp; Đổi tên _ai.jpg
              </button>
            </div>
          </div>

          <div
            className={processSubTab === 'converter' ? 'block' : 'hidden'}
          >
            <ImageToJpgConverter
              incomingBatch={converterBatch}
              onSendToRenamer={handleConverterSendToRenamer}
              onNotify={pushToast}
            />
          </div>

          <div
            className={processSubTab === 'deduplicator' ? 'block' : 'hidden'}
          >
            <DuplicateImageFinder
              onSendToRenamer={handleConverterSendToRenamer}
              onNotify={pushToast}
              onDiskCleaned={refreshDownloadedHotels}
            />
          </div>

          <div
            className={processSubTab === 'classifier' ? 'block' : 'hidden'}
          >
            <SceneClassifier
              defaultFolderPath={
                classifierFolderPath ||
                job.outputPath ||
                downloadedHotels[0]?.outputPath
              }
              downloadedHotels={downloadedHotels}
              onNotify={pushToast}
              onGoToGoogleFlow={handleClassifierToGoogleFlow}
              onDiskUpdated={refreshDownloadedHotels}
            />
          </div>

          <div className={processSubTab === 'renamer' ? 'block' : 'hidden'}>
            <BatchImageRenamer
              incomingBatch={renamerBatch}
              onNotify={pushToast}
              onDiskRenamed={refreshDownloadedHotels}
            />
          </div>
        </div>

        {/* BƯỚC 3: Tự động hóa Google Flow ULTRA & Nano Banana 2K API Studio */}
        <div className={activeStep === 'step3-flow' ? 'block space-y-5' : 'hidden'}>
          <div className="flex flex-wrap gap-2 rounded-2xl border border-slate-200 bg-white p-2 shadow-sm">
            <button
              type="button"
              onClick={() => setStep3Tab('chrome-flow')}
              className={`flex-1 min-w-[260px] rounded-xl px-4 py-2.5 text-left text-xs font-bold transition cursor-pointer ${
                step3Tab === 'chrome-flow'
                  ? 'bg-slate-900 text-white shadow-sm'
                  : 'bg-slate-50 text-slate-700 hover:bg-slate-100'
              }`}
            >
              🌐 Tự động hóa Google Flow ULTRA (Chrome Port 9222 — 0đ API)
            </button>
            <button
              type="button"
              onClick={() => setStep3Tab('api-studio')}
              className={`flex-1 min-w-[260px] rounded-xl px-4 py-2.5 text-left text-xs font-bold transition cursor-pointer ${
                step3Tab === 'api-studio'
                  ? 'bg-indigo-600 text-white shadow-sm'
                  : 'bg-slate-50 text-slate-700 hover:bg-slate-100'
              }`}
            >
              🍌 Nano Banana 2K API Studio (Trực tiếp qua API - Tự động theo Thư mục)
            </button>
          </div>

          <div className={step3Tab === 'chrome-flow' ? 'block' : 'hidden'}>
            <GoogleFlowAutomation
              onNotify={pushToast}
              defaultFolderPath={
                apiStudioFolderPath ||
                classifierFolderPath ||
                job.outputPath ||
                downloadedHotels[0]?.outputPath
              }
              downloadedHotels={downloadedHotels}
              onDiskUpdated={refreshDownloadedHotels}
            />
          </div>

          <div className={step3Tab === 'api-studio' ? 'block' : 'hidden'}>
            <NanoBananaApiStudio
              defaultFolderPath={
                apiStudioFolderPath ||
                classifierFolderPath ||
                job.outputPath ||
                downloadedHotels[0]?.outputPath
              }
              downloadedHotels={downloadedHotels}
              onNotify={pushToast}
              onSwitchToChromeTab={() => setStep3Tab('chrome-flow')}
              onDiskUpdated={refreshDownloadedHotels}
            />
          </div>
        </div>

        {/* CÔNG CỤ: Naver Map Nearby Scraper */}
        <div className={activeStep === 'naver-map' ? 'block' : 'hidden'}>
          <NaverMapScraper onNotify={pushToast} />
        </div>

        {/* CÔNG CỤ: Sắp xếp ảnh Agoda Extranet */}
        <div className={activeStep === 'agoda-sorter' ? 'block' : 'hidden'}>
          <AgodaPhotoSorter
            onNotify={pushToast}
            onGoToGoogleFlow={handleClassifierToGoogleFlow}
          />
        </div>

        {/* KHO MEDIA HUB */}
        {PLATFORM_EVOLUTION_UI_CONFIG.visibilityFlags.showMediaHub && (
          <div className={activeStep === 'media-hub' ? 'block' : 'hidden'}>
            <MediaHubPanel
              downloadedHotels={downloadedHotels}
              onNotify={pushToast}
              onDiskUpdated={refreshDownloadedHotels}
            />
          </div>
        )}
      </main>

      {historyOpen && (
        <ActivityHistoryDrawer
          onClose={() => setHistoryOpen(false)}
          onNotify={pushToast}
        />
      )}

      <StorageCleanupModal
        open={cleanupOpen}
        onClose={() => setCleanupOpen(false)}
        onNotify={pushToast}
      />

      <OvernightControlModal
        open={overnightOpen}
        onClose={() => setOvernightOpen(false)}
        state={overnightState}
        downloadedHotels={downloadedHotels}
        onStateUpdated={setOvernightState}
        onNotify={pushToast}
      />

      <AiLoadBalancerDrawer />

      <RemoteMonitorPanel
        open={remoteMonitorOpen}
        onClose={() => setRemoteMonitorOpen(false)}
        onNotify={pushToast}
      />

      <ToastContainer
        toasts={toasts}
        onDismiss={(id) =>
          setToasts((prev) => prev.filter((item) => item.id !== id))
        }
      />
      </div>
    </AiHubProvider>
  );
}

const AiHubHeaderButton: React.FC = () => {
  const { status, openDrawer } = useAiHub();
  const cfg = AI_HUB_UI_CONFIG.headerButton;
  const masterOn = status?.masterEnabled ?? true;
  const tel = status?.telemetry;

  return (
    <button
      type="button"
      onClick={openDrawer}
      title={cfg.tooltip}
      className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-semibold shadow-xs transition cursor-pointer ${
        masterOn
          ? 'border-blue-200 bg-blue-50 text-blue-800 hover:border-blue-300 hover:bg-blue-100'
          : 'border-slate-300 bg-slate-100 text-slate-700 hover:border-slate-400 hover:bg-slate-200'
      }`}
    >
      <Zap
        className={`h-3.5 w-3.5 shrink-0 ${
          masterOn ? 'text-blue-600' : 'text-slate-500'
        }`}
      />
      <span className="truncate max-w-[230px] sm:max-w-none">
        {masterOn
          ? tel
            ? `${cfg.activePrefix} (${tel.enabledKeys} Keys • Tải ${tel.avgLoadPct}%)`
            : `${cfg.activePrefix} (6 Keys)`
          : cfg.offlineLabel}
      </span>
    </button>
  );
};

export default App;
