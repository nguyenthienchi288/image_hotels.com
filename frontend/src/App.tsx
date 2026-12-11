import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  Building2,
  FolderClock,
  HardDrive,
  History,
  Settings,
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
import { BentoSegmentedTabs } from './components/bento/BentoPrimitives';
import { BENTO_UI_MASTER_CONFIG } from './config/bentoUiMasterConfig';
import { OVERNIGHT_MODE_UI_CONFIG } from './config/overnightModeConfig';
import { PLATFORM_EVOLUTION_UI_CONFIG } from './config/platformEvolutionUiConfig';
import {
  DualActionBarScope,
  FolderDualActionBar,
} from './components/common/FolderDualActionBar';
import { ActiveFolderProvider, useActiveFolder } from './context/ActiveFolderContext';
import { AiHubProvider, useAiHub } from './context/AiHubContext';
import { WorkspaceRootFolderBar } from './components/common/WorkspaceRootFolderBar';
import {
  applyScraperToRoot,
  continueAfterVerification,
  createOvernightModeSocket,
  createScraperSocket,
  DEFAULT_HOTELS_URL,
  exportRootFolderZip,
  fetchHotelFilesForRenamer,
  getOvernightModeStatus,
  getScrapeStatus,
  getZipUrl,
  listDownloadedHotels,
  startScrape,
  stopScrape,
  updateOvernightSettings,
} from './services/api';
import {
  AutoRenameConfig,
  DownloadedHotelSummary,
  DownloadSourceTab,
  FolderOutputMode,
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

const HotelsTabDualActionBar: React.FC<{
  job: JobState;
  onNotify: (type: ToastMessage['type'], msg: string) => void;
}> = ({ job, onNotify }) => {
  const { activeRootFolderPath, refreshFolderInfo, refreshSnapshots } =
    useActiveFolder();
  const [dualBusy, setDualBusy] = useState<FolderOutputMode | null>(null);
  const [lastSnapshotId, setLastSnapshotId] = useState<string | null>(null);
  const [lastDualStatus, setLastDualStatus] = useState<string | null>(null);
  const hasAnyDownloaded = job.downloadedImages > 0;

  return (
    <FolderDualActionBar
      actionSummary={
        hasAnyDownloaded
          ? `Ghi đồng bộ ${job.downloadedImages} ảnh Hotels.com vào thư mục gốc`
          : 'Xuất .ZIP thư mục gốc đang chọn hoặc chạy tải Hotels.com để đồng bộ trực tiếp'
      }
      zipDisabled={!hasAnyDownloaded && !activeRootFolderPath}
      inPlaceDisabled={!hasAnyDownloaded || !job.jobId}
      busyMode={dualBusy}
      lastSnapshotId={lastSnapshotId}
      lastStatusText={lastDualStatus}
      onExportZip={async () => {
        setDualBusy('zip');
        try {
          if (hasAnyDownloaded && job.jobId) {
            const a = document.createElement('a');
            a.href = getZipUrl(job.jobId);
            a.download = `${job.hotelFolder || 'hotels_photos'}.zip`;
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            setLastDualStatus('Đã bắt đầu tải file .ZIP.');
          } else if (activeRootFolderPath) {
            const name = await exportRootFolderZip({
              rootFolderPath: activeRootFolderPath,
            });
            setLastDualStatus(`Đã xuất ${name}.`);
          }
        } catch (err) {
          onNotify(
            'error',
            err instanceof Error ? err.message : 'Không xuất được file .ZIP.',
          );
        } finally {
          setDualBusy(null);
        }
      }}
      onApplyInPlace={async () => {
        if (!activeRootFolderPath || !job.jobId) return;
        setDualBusy('inplace');
        try {
          const res = await applyScraperToRoot({
            jobId: job.jobId,
            targetRootFolderPath: activeRootFolderPath,
          });
          setLastSnapshotId(res.snapshotId);
          setLastDualStatus(res.message);
          onNotify('success', res.message);
          await refreshFolderInfo();
          await refreshSnapshots();
        } catch (err) {
          onNotify(
            'error',
            err instanceof Error
              ? err.message
              : 'Không đồng bộ được vào thư mục gốc.',
          );
        } finally {
          setDualBusy(null);
        }
      }}
    />
  );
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
          ? 'Đã BẬT Chế độ Chạy Kỹ Xuyên Đêm và Win32 Chống màn hình chờ.'
          : 'Đã TẮT Chế độ Xuyên Đêm — ngắt rê chuột nền và trở về tốc độ ban ngày.',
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

  const mainWorkspaces = BENTO_UI_MASTER_CONFIG.mainNav.filter(
    (item) =>
      item.id !== 'media-hub' ||
      PLATFORM_EVOLUTION_UI_CONFIG.visibilityFlags.showMediaHub,
  );
  const overnightOn = overnightState?.settings?.overnightModeEnabled ?? false;

  return (
    <ActiveFolderProvider
      onNotify={pushToast}
      onDiskChanged={refreshDownloadedHotels}
    >
      <AiHubProvider onNotify={pushToast}>
        <div className="min-h-screen overflow-x-hidden bg-[#F4F6F9] text-slate-900">
        {/* Header & 6-Tab Bento Navigation */}
        <header className="sticky top-0 z-30 border-b border-slate-200/80 bg-white/95 backdrop-blur-md">
          <div className="mx-auto max-w-[1440px] px-4 py-4 sm:px-6 lg:px-8">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-[#0F172A] text-white shadow-sm">
                  <Building2 className="h-5 w-5" />
                </div>
                <div className="flex items-center gap-3">
                  <h1 className="text-xl font-extrabold tracking-tight text-slate-900 sm:text-2xl">
                    {BENTO_UI_MASTER_CONFIG.appTitle}
                  </h1>
                  <span
                    className={`hidden sm:inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-semibold ${
                      connected
                        ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                        : 'border-amber-200 bg-amber-50 text-amber-800'
                    }`}
                    title={connected ? 'Đã kết nối máy chủ' : 'Đang kết nối máy chủ'}
                  >
                    <span
                      className={`h-2 w-2 rounded-full ${
                        connected ? 'bg-emerald-500' : 'bg-amber-500 animate-pulse'
                      }`}
                    />
                    {connected
                      ? BENTO_UI_MASTER_CONFIG.headerButtons.serverOnline
                      : BENTO_UI_MASTER_CONFIG.headerButtons.serverOffline}
                  </span>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <AiHubHeaderButton />

                <div className="inline-flex items-center overflow-hidden rounded-2xl border border-slate-200 bg-white">
                  <button
                    type="button"
                    disabled={overnightBusy}
                    onClick={handleToggleOvernightQuick}
                    title={
                      overnightOn
                        ? OVERNIGHT_MODE_UI_CONFIG.header.toggleOnTooltip
                        : OVERNIGHT_MODE_UI_CONFIG.header.toggleOffTooltip
                    }
                    className={`inline-flex min-h-[42px] items-center gap-2 px-3.5 py-2 text-sm font-semibold transition cursor-pointer disabled:opacity-60 sm:text-[15px] ${
                      overnightOn
                        ? 'bg-[#0F172A] text-white hover:bg-slate-800'
                        : 'bg-white text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    <span
                      className={`h-2 w-2 shrink-0 rounded-full ${
                        overnightOn ? 'bg-indigo-400 animate-pulse' : 'bg-slate-300'
                      }`}
                    />
                    <span>
                      {overnightOn
                        ? OVERNIGHT_MODE_UI_CONFIG.header.toggleOnLabel
                        : OVERNIGHT_MODE_UI_CONFIG.header.toggleOffLabel}
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setOvernightOpen(true)}
                    title={OVERNIGHT_MODE_UI_CONFIG.header.openModalTooltip}
                    aria-label={BENTO_UI_MASTER_CONFIG.headerButtons.overnightSettingsAria}
                    className="inline-flex min-h-[42px] items-center border-l border-slate-200 bg-slate-50 px-3 text-slate-700 transition hover:bg-slate-100 cursor-pointer"
                  >
                    <Settings className="h-4 w-4" />
                  </button>
                </div>

                {PLATFORM_EVOLUTION_UI_CONFIG.visibilityFlags
                  .showRemoteMonitor && (
                  <button
                    type="button"
                    onClick={() => setRemoteMonitorOpen(true)}
                    title={
                      PLATFORM_EVOLUTION_UI_CONFIG.navigation
                        .remoteMonitorHeaderTooltip
                    }
                    className="bento-pill border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
                  >
                    <Activity className="h-4 w-4 text-slate-500" />
                    <span>{BENTO_UI_MASTER_CONFIG.headerButtons.remoteMonitor}</span>
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => setCleanupOpen(true)}
                  className="bento-pill border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
                  title="Quét dung lượng và dọn dẹp dữ liệu tạm an toàn"
                >
                  <HardDrive className="h-4 w-4 text-slate-500" />
                  <span>{BENTO_UI_MASTER_CONFIG.headerButtons.storageCleanup}</span>
                </button>

                <button
                  type="button"
                  onClick={() => setHistoryOpen(true)}
                  className="bento-pill border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
                  title="Xem lịch sử thao tác các bước"
                >
                  <History className="h-4 w-4 text-slate-500" />
                  <span>{BENTO_UI_MASTER_CONFIG.headerButtons.historyLog}</span>
                </button>
              </div>
            </div>

            {/* 6-Card Bento Navigation (Không cắt chữ ...) */}
            <nav
              aria-label="Không gian làm việc chính"
              className="mt-4 grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-6"
            >
              {mainWorkspaces.map((step) => {
                const active = activeStep === step.id;
                return (
                  <button
                    key={step.id}
                    type="button"
                    onClick={() => setActiveStep(step.id)}
                    className={`flex min-h-[54px] items-center gap-3 rounded-2xl border px-4 py-3 text-left transition cursor-pointer ${
                      active
                        ? 'border-[#0F172A] bg-[#0F172A] text-white shadow-sm'
                        : 'border-slate-200/90 bg-white text-slate-700 hover:border-slate-300 hover:bg-slate-50'
                    }`}
                  >
                    <span
                      className={`shrink-0 text-xs font-extrabold tabular-nums ${
                        active ? 'text-blue-400' : 'text-blue-600'
                      }`}
                    >
                      {step.number}
                    </span>
                    <span className="whitespace-nowrap text-[16px] font-bold leading-snug lg:text-[17px]">
                      {step.label}
                    </span>
                  </button>
                );
              })}
            </nav>
          </div>
        </header>

        {/* Main Content — Giữ nguyên DOM state khi chuyển Bước */}
        <main className="mx-auto max-w-[1440px] px-4 py-6 sm:px-6 lg:px-8">
          <WorkspaceRootFolderBar />
          {/* BƯỚC 1: Tải ảnh lưu trú (Hotels.com & NOL Yanolja) */}
          <div
            className={
              activeStep === 'step1-download' ? 'block space-y-6' : 'hidden'
            }
          >
            <BentoSegmentedTabs
              value={downloadSource}
              onChange={setDownloadSource}
              columnsClass="grid-cols-1 sm:grid-cols-3"
              options={[
                {
                  id: 'batch',
                  label: BENTO_UI_MASTER_CONFIG.modules.download.batchTab,
                },
                {
                  id: 'hotels',
                  label: BENTO_UI_MASTER_CONFIG.modules.download.hotelsTab,
                },
                {
                  id: 'yanolja',
                  label: BENTO_UI_MASTER_CONFIG.modules.download.yanoljaTab,
                },
              ]}
            />

          <DualActionBarScope active={activeStep === 'step1-download' && downloadSource === 'batch'}>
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
          </DualActionBarScope>

          <DualActionBarScope active={activeStep === 'step1-download' && downloadSource === 'hotels'}>
          <div
            className={
              downloadSource === 'hotels' ? 'block space-y-6' : 'hidden'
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

            <HotelsTabDualActionBar job={job} onNotify={pushToast} />
          </div>
          </DualActionBarScope>

          <DualActionBarScope active={activeStep === 'step1-download' && downloadSource === 'yanolja'}>
          <div className={downloadSource === 'yanolja' ? 'block' : 'hidden'}>
            <YanoljaDownloader
              incomingUrl={yanoljaIncomingUrl}
              onOpenInConverter={handleOpenHotelInConverter}
              onOpenInRenamer={handleOpenHotelInRenamer}
              onSwitchToHotels={handleSwitchToHotels}
              onNotify={pushToast}
            />
          </div>
          </DualActionBarScope>

          {/* Danh sách thư mục đã tải dùng chung */}
          {downloadedHotels.length > 0 && (
            <section className="bento-card-compact">
              <div className="mb-4 flex items-center gap-2.5 text-lg font-bold text-slate-900">
                <FolderClock className="h-5 w-5 text-blue-600" />
                <span>{BENTO_UI_MASTER_CONFIG.modules.download.downloadedTitle}</span>
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {downloadedHotels.map((item) => (
                  <div
                    key={item.hotelFolder}
                    className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-slate-50/70 px-4 py-3.5"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-base font-bold text-slate-900">
                        {item.hotelFolder}
                      </div>
                      <div className="mt-0.5 text-sm font-medium text-slate-500">
                        {item.tabCount} thư mục • {item.imageCount} ảnh
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleOpenHotelInRenamer(item.hotelFolder)}
                      className="rounded-xl bg-[#2563EB] px-3.5 py-2 text-sm font-bold text-white transition hover:bg-[#1D4ED8] cursor-pointer"
                    >
                      Đổi tên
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
            activeStep === 'step2-process' ? 'block space-y-6' : 'hidden'
          }
        >
          <BentoSegmentedTabs
            value={processSubTab}
            onChange={setProcessSubTab}
            columnsClass="grid-cols-1 sm:grid-cols-2 lg:grid-cols-4"
            options={[
              {
                id: 'converter',
                label: BENTO_UI_MASTER_CONFIG.modules.process.converterTab,
              },
              {
                id: 'deduplicator',
                label: BENTO_UI_MASTER_CONFIG.modules.process.deduplicatorTab,
              },
              {
                id: 'classifier',
                label: BENTO_UI_MASTER_CONFIG.modules.process.classifierTab,
              },
              {
                id: 'renamer',
                label: BENTO_UI_MASTER_CONFIG.modules.process.renamerTab,
              },
            ]}
          />

          <DualActionBarScope active={activeStep === 'step2-process' && processSubTab === 'converter'}>
          <div
            className={processSubTab === 'converter' ? 'block' : 'hidden'}
          >
            <ImageToJpgConverter
              incomingBatch={converterBatch}
              onSendToRenamer={handleConverterSendToRenamer}
              onNotify={pushToast}
            />
          </div>
          </DualActionBarScope>

          <DualActionBarScope active={activeStep === 'step2-process' && processSubTab === 'deduplicator'}>
          <div
            className={processSubTab === 'deduplicator' ? 'block' : 'hidden'}
          >
            <DuplicateImageFinder
              onSendToRenamer={handleConverterSendToRenamer}
              onNotify={pushToast}
              onDiskCleaned={refreshDownloadedHotels}
            />
          </div>
          </DualActionBarScope>

          <DualActionBarScope active={activeStep === 'step2-process' && processSubTab === 'classifier'}>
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
          </DualActionBarScope>

          <DualActionBarScope active={activeStep === 'step2-process' && processSubTab === 'renamer'}>
          <div className={processSubTab === 'renamer' ? 'block' : 'hidden'}>
            <BatchImageRenamer
              incomingBatch={renamerBatch}
              onNotify={pushToast}
              onDiskRenamed={refreshDownloadedHotels}
            />
          </div>
          </DualActionBarScope>
        </div>

        {/* BƯỚC 3: Tự động hóa Google Flow ULTRA & Nano Banana 2K API Studio */}
        <div className={activeStep === 'step3-flow' ? 'block space-y-6' : 'hidden'}>
          <BentoSegmentedTabs
            value={step3Tab}
            onChange={setStep3Tab}
            columnsClass="grid-cols-1 sm:grid-cols-2"
            options={[
              {
                id: 'chrome-flow',
                label: BENTO_UI_MASTER_CONFIG.modules.flow.chromeFlowTab,
              },
              {
                id: 'api-studio',
                label: BENTO_UI_MASTER_CONFIG.modules.flow.apiStudioTab,
              },
            ]}
          />

          <DualActionBarScope active={activeStep === 'step3-flow' && step3Tab === 'chrome-flow'}>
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
          </DualActionBarScope>

          <DualActionBarScope active={activeStep === 'step3-flow' && step3Tab === 'api-studio'}>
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
          </DualActionBarScope>
        </div>

        {/* CÔNG CỤ: Naver Map Nearby Scraper */}
        <DualActionBarScope active={activeStep === 'naver-map'}>
        <div className={activeStep === 'naver-map' ? 'block' : 'hidden'}>
          <NaverMapScraper onNotify={pushToast} />
        </div>
        </DualActionBarScope>

        {/* CÔNG CỤ: Sắp xếp ảnh Agoda Extranet */}
        <DualActionBarScope active={activeStep === 'agoda-sorter'}>
        <div className={activeStep === 'agoda-sorter' ? 'block' : 'hidden'}>
          <AgodaPhotoSorter
            onNotify={pushToast}
            onGoToGoogleFlow={handleClassifierToGoogleFlow}
          />
        </div>
        </DualActionBarScope>

        {/* KHO MEDIA HUB */}
        {PLATFORM_EVOLUTION_UI_CONFIG.visibilityFlags.showMediaHub && (
          <DualActionBarScope active={activeStep === 'media-hub'}>
          <div className={activeStep === 'media-hub' ? 'block' : 'hidden'}>
            <MediaHubPanel
              downloadedHotels={downloadedHotels}
              onNotify={pushToast}
              onDiskUpdated={refreshDownloadedHotels}
            />
          </div>
          </DualActionBarScope>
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
    </ActiveFolderProvider>
  );
}

const AiHubHeaderButton: React.FC = () => {
  const { status, openDrawer } = useAiHub();
  const masterOn = status?.masterEnabled ?? true;
  const tel = status?.telemetry;

  return (
    <button
      type="button"
      onClick={openDrawer}
      title="Mở Trung tâm Cân bằng tải AI Hub (6 Keys x 10 Models)"
      className={`bento-pill ${
        masterOn
          ? 'border-blue-200 bg-blue-50 text-blue-900 hover:bg-blue-100/80'
          : 'border-slate-200 bg-slate-100 text-slate-700 hover:bg-slate-200'
      }`}
    >
      <span
        className={`h-2 w-2 shrink-0 rounded-full ${
          masterOn ? 'bg-emerald-500' : 'bg-slate-400'
        }`}
      />
      <span>
        {masterOn
          ? tel
            ? `${BENTO_UI_MASTER_CONFIG.headerButtons.apiKeysPrefix} · ${tel.avgLoadPct}%`
            : BENTO_UI_MASTER_CONFIG.headerButtons.apiKeysPrefix
          : BENTO_UI_MASTER_CONFIG.headerButtons.apiKeysOffline}
      </span>
    </button>
  );
};

export default App;
