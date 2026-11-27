import React, { useCallback, useEffect, useState } from 'react';
import {
  Building2,
  CopyCheck,
  FileImage,
  FolderClock,
  Sparkles,
  Wand2,
  Wifi,
  WifiOff,
} from 'lucide-react';
import { BatchImageRenamer } from './components/BatchImageRenamer';
import { ControlPanel } from './components/ControlPanel';
import { DuplicateImageFinder } from './components/DuplicateImageFinder';
import { GalleryPreview } from './components/GalleryPreview';
import { GoogleFlowAutomation } from './components/GoogleFlowAutomation';
import { ImageToJpgConverter } from './components/ImageToJpgConverter';
import { LiveMonitor } from './components/LiveMonitor';
import { ProgressPanel } from './components/ProgressPanel';
import { ToastContainer } from './components/ToastContainer';
import { YanoljaDownloader } from './components/YanoljaDownloader';
import {
  continueAfterVerification,
  createScraperSocket,
  DEFAULT_HOTELS_URL,
  fetchHotelFilesForRenamer,
  getScrapeStatus,
  listDownloadedHotels,
  startScrape,
  stopScrape,
} from './services/api';
import {
  ActiveToolTab,
  AutoRenameConfig,
  DownloadedHotelSummary,
  JobState,
  LogEntry,
  RenamerHandoffBatch,
  TabProgress,
  ToastMessage,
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
  const [activeTab, setActiveTab] = useState<ActiveToolTab>('hotels');
  const [toasts, setToasts] = useState<ToastMessage[]>([]);

  // State cho Tab 1 (Hotels.com)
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

  // State handoff sang Tab 2 / Tab 3 / Tab 5
  const [converterBatch, setConverterBatch] =
    useState<RenamerHandoffBatch | null>(null);
  const [renamerBatch, setRenamerBatch] = useState<RenamerHandoffBatch | null>(
    null,
  );
  const [yanoljaIncomingUrl, setYanoljaIncomingUrl] = useState<string | null>(
    null,
  );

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
    };
  }, [refreshDownloadedHotels]);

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
        includeJpeg: true,
        files: res.files,
      });
      setActiveTab('renamer');
      pushToast(
        'success',
        `Đã mở "${res.hotelFolder}" (${res.files.length} ảnh) trong Tool Đổi Tên.`,
      );
    } catch (err) {
      pushToast(
        'error',
        err instanceof Error
          ? err.message
          : 'Không thể nạp thư mục vào Tool Đổi Tên.',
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
        includeJpeg: true,
        files: res.files,
      });
      setActiveTab('converter');
      pushToast(
        'success',
        `Đã nạp "${res.hotelFolder}" (${res.files.length} ảnh) vào Tab Chuyển đổi .JPG.`,
      );
    } catch (err) {
      pushToast(
        'error',
        err instanceof Error
          ? err.message
          : 'Không thể nạp thư mục vào Tab Chuyển đổi .JPG.',
      );
    }
  };

  const handleConverterSendToRenamer = (batch: RenamerHandoffBatch) => {
    setRenamerBatch(batch);
    setActiveTab('renamer');
    pushToast(
      'success',
      `Đã chuyển ${batch.files.length} ảnh .jpg sang Tool Đổi Tên!`,
    );
  };

  const handleSwitchToYanolja = (yanoljaUrl: string) => {
    setYanoljaIncomingUrl(yanoljaUrl);
    setActiveTab('yanolja');
    pushToast('info', 'Đã chuyển sang Tab Tải ảnh NOL Yanolja!');
  };

  const isRunning = job.status === 'running';
  const isWaitingVerification = job.status === 'waiting_verification';

  const navTabs: Array<{
    id: ActiveToolTab;
    label: string;
    subtitle: string;
    icon: React.ReactNode;
  }> = [
    {
      id: 'hotels',
      label: 'Tab 1: Tải ảnh Hotels.com',
      subtitle: 'Chrome Visual + Chia folder theo Tab',
      icon: <Building2 className="h-4 w-4" />,
    },
    {
      id: 'converter',
      label: 'Tab 2: Chuyển đổi mọi định dạng ➔ .JPG',
      subtitle: 'Canvas + Sharp Backend chuẩn hóa',
      icon: <FileImage className="h-4 w-4" />,
    },
    {
      id: 'renamer',
      label: 'Tab 3: Đổi tên ảnh chuẩn _ai.jpg',
      subtitle: 'Đổi tên hàng loạt theo thư mục con',
      icon: <Sparkles className="h-4 w-4" />,
    },
    {
      id: 'google-flow',
      label: 'Tab 4: Tự động hóa Google Flow',
      subtitle: 'CDP Chrome đang mở • Auto Prompt & 2K',
      icon: <Wand2 className="h-4 w-4" />,
    },
    {
      id: 'yanolja',
      label: 'Tab 5: Tải ảnh NOL Yanolja',
      subtitle: 'File gốc nguyên bản • Theo nhóm Hàn NFC',
      icon: <Building2 className="h-4 w-4" />,
    },
    {
      id: 'deduplicator',
      label: 'Tab 6: Lọc Ảnh Trùng',
      subtitle: 'SHA-256 + dHash 256-bit • Dọn sạch lặp',
      icon: <CopyCheck className="h-4 w-4" />,
    },
  ];

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100">
      {/* Header + Navigation Tabs */}
      <header className="sticky top-0 z-30 border-b border-slate-800/80 bg-slate-900/90 backdrop-blur">
        <div className="mx-auto max-w-7xl px-4 pt-4 pb-3 sm:px-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-gradient-to-br from-sky-500 to-indigo-600 shadow-lg shadow-sky-500/20">
                <Building2 className="h-5 w-5 text-white" />
              </div>
              <div>
                <h1 className="text-lg font-bold tracking-tight text-white">
                  Hotels.com Image Suite
                </h1>
                <p className="text-xs text-slate-400">
                  Cào ảnh Chrome thật • Chuẩn hóa .JPG • Đổi tên hàng loạt _ai.jpg
                </p>
              </div>
            </div>

            <div
              className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium ${
                connected
                  ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
                  : 'border-amber-500/30 bg-amber-500/10 text-amber-300'
              }`}
            >
              {connected ? (
                <>
                  <Wifi className="h-3.5 w-3.5" />
                  WebSocket Đã Kết Nối
                </>
              ) : (
                <>
                  <WifiOff className="h-3.5 w-3.5" />
                  Đang kết nối Backend...
                </>
              )}
            </div>
          </div>

          {/* 6 Navigation Tabs */}
          <nav
            aria-label="Công cụ xử lý ảnh"
            className="mt-4 grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6"
          >
            {navTabs.map((tab) => {
              const active = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveTab(tab.id)}
                  className={`flex items-center gap-3 rounded-xl border px-4 py-2.5 text-left transition ${
                    active
                      ? 'border-sky-500/70 bg-sky-500/15 text-white shadow-lg shadow-sky-500/10'
                      : 'border-slate-800 bg-slate-950/60 text-slate-400 hover:border-slate-700 hover:text-slate-200'
                  }`}
                >
                  <span
                    className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${
                      active
                        ? 'bg-sky-500 text-white'
                        : 'bg-slate-800 text-slate-400'
                    }`}
                  >
                    {tab.icon}
                  </span>
                  <span className="min-w-0">
                    <span className="block truncate text-sm font-semibold">
                      {tab.label}
                    </span>
                    <span className="block truncate text-[11px] opacity-75">
                      {tab.subtitle}
                    </span>
                  </span>
                </button>
              );
            })}
          </nav>
        </div>
      </header>

      {/* Main Content — Giữ nguyên DOM state khi chuyển Tab */}
      <main className="mx-auto max-w-7xl px-4 py-6 sm:px-6">
        <div className={activeTab === 'hotels' ? 'block space-y-6' : 'hidden'}>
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

          {downloadedHotels.length > 0 && (
            <section className="rounded-2xl border border-slate-800 bg-slate-900/70 p-4">
              <div className="mb-2.5 flex items-center gap-2 text-xs font-semibold text-slate-300">
                <FolderClock className="h-4 w-4 text-amber-400" />
                Thư mục đã tải trên máy (backend/downloads)
              </div>
              <div className="flex flex-wrap gap-2.5">
                {downloadedHotels.map((item) => (
                  <div
                    key={item.hotelFolder}
                    className="flex items-center gap-3 rounded-xl border border-slate-800 bg-slate-950/70 px-3.5 py-2 text-xs"
                  >
                    <div>
                      <div className="font-semibold text-slate-200">
                        {item.hotelFolder}
                      </div>
                      <div className="text-[11px] text-slate-500">
                        {item.tabCount} thư mục • {item.imageCount} ảnh
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleOpenHotelInRenamer(item.hotelFolder)}
                      className="inline-flex items-center gap-1 rounded-lg border border-violet-500/40 bg-violet-500/15 px-2.5 py-1.5 font-medium text-violet-200 transition hover:bg-violet-500/25"
                    >
                      <Sparkles className="h-3.5 w-3.5" />
                      Mở trong Tool Đổi Tên
                    </button>
                  </div>
                ))}
              </div>
            </section>
          )}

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

        <div className={activeTab === 'converter' ? 'block' : 'hidden'}>
          <ImageToJpgConverter
            incomingBatch={converterBatch}
            onSendToRenamer={handleConverterSendToRenamer}
            onNotify={pushToast}
          />
        </div>

        <div className={activeTab === 'renamer' ? 'block' : 'hidden'}>
          <BatchImageRenamer
            incomingBatch={renamerBatch}
            onNotify={pushToast}
            onDiskRenamed={refreshDownloadedHotels}
          />
        </div>

        <div className={activeTab === 'google-flow' ? 'block' : 'hidden'}>
          <GoogleFlowAutomation onNotify={pushToast} />
        </div>

        <div className={activeTab === 'yanolja' ? 'block' : 'hidden'}>
          <YanoljaDownloader
            incomingUrl={yanoljaIncomingUrl}
            onOpenInConverter={handleOpenHotelInConverter}
            onOpenInRenamer={handleOpenHotelInRenamer}
            onNotify={pushToast}
          />
        </div>

        <div className={activeTab === 'deduplicator' ? 'block' : 'hidden'}>
          <DuplicateImageFinder
            onSendToRenamer={handleConverterSendToRenamer}
            onNotify={pushToast}
            onDiskCleaned={refreshDownloadedHotels}
          />
        </div>
      </main>

      <ToastContainer
        toasts={toasts}
        onDismiss={(id) =>
          setToasts((prev) => prev.filter((item) => item.id !== id))
        }
      />
    </div>
  );
}

export default App;
