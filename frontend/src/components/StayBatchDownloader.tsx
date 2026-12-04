import React, { useEffect, useMemo, useRef, useState } from 'react';
import { TaskApiToggleBar } from './TaskApiToggleBar';
import {
  AlertCircle,
  Archive,
  Brain,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  CopyCheck,
  Eraser,
  Eye,
  FileImage,
  FolderCheck,
  FolderOpen,
  FolderTree,
  Link2,
  Loader2,
  Play,
  Settings2,
  Sparkles,
  Square,
  XCircle,
} from 'lucide-react';
import {
  continueStayBatchVerification,
  createStayBatchSocket,
  getStayBatchStatus,
  getStayBatchZipUrl,
  openStayBatchFolder,
  startStayBatch,
  stopStayBatch,
} from '../services/api';
import {
  AutoRenameConfig,
  BatchLinkItemState,
  JobState,
  LogEntry,
  StayBatchJobState,
  TabProgress,
  ToastMessage,
  UnifiedFolderProgress,
} from '../types';
import { extractStayUrls } from '../utils/urlExtractor';
import { GalleryPreview } from './GalleryPreview';
import { LiveMonitor } from './LiveMonitor';
import { ProgressPanel } from './ProgressPanel';

interface StayBatchDownloaderProps {
  onOpenInConverter: (hotelFolder: string) => void;
  onOpenInDeduplicator: (hotelFolder: string) => void;
  onOpenInClassifier?: (hotelFolder: string, outputPath?: string) => void;
  onOpenInRenamer: (hotelFolder: string) => void;
  onBatchComplete?: () => void;
  onNotify: (type: ToastMessage['type'], text: string) => void;
}

const INITIAL_BATCH_STATE: StayBatchJobState = {
  batchId: '',
  status: 'idle',
  step: 'Sẵn sàng tải đa link hỗn hợp',
  rootFolder: '',
  outputPath: '',
  currentLinkIndex: 0,
  totalLinks: 0,
  completedLinks: 0,
  failedLinks: 0,
  totalImages: 0,
  downloadedImages: 0,
  failedImages: 0,
  skippedDuplicates: 0,
  links: [],
  folders: [],
  logs: [],
  startedAt: 0,
};

export const StayBatchDownloader: React.FC<StayBatchDownloaderProps> = ({
  onOpenInConverter,
  onOpenInDeduplicator,
  onOpenInClassifier,
  onOpenInRenamer,
  onBatchComplete,
  onNotify,
}) => {
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  const [rawInput, setRawInput] = useState('');
  const [unifiedRootFolder, setUnifiedRootFolder] = useState('');
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [showLinkPreview, setShowLinkPreview] = useState(false);

  // Hotels.com options
  const [visualMode, setVisualMode] = useState(true);
  const [includeAllPhotos, setIncludeAllPhotos] = useState(true);
  const [convertHotelsToJpg, setConvertHotelsToJpg] = useState(true);
  const [autoRename, setAutoRename] = useState<AutoRenameConfig>({
    enabled: false,
    separator: '',
    padLength: 1,
    startNumber: 1,
    suffix: '_ai.jpg',
  });

  // NOL Yanolja options
  const [preserveYanoljaOriginal, setPreserveYanoljaOriginal] = useState(true);
  const [convertYanoljaToJpg, setConvertYanoljaToJpg] = useState(false);

  const [batch, setBatch] = useState<StayBatchJobState>(INITIAL_BATCH_STATE);
  const [starting, setStarting] = useState(false);
  const [uiError, setUiError] = useState<string | null>(null);

  const extracted = useMemo(() => extractStayUrls(rawInput), [rawInput]);

  // Tự động co giãn chiều cao textarea theo nội dung (4-6 dòng mặc định, tối đa ~280px)
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    const nextHeight = Math.min(280, Math.max(128, el.scrollHeight));
    el.style.height = `${nextHeight}px`;
  }, [rawInput]);

  useEffect(() => {
    getStayBatchStatus()
      .then((state) => {
        if (state && state.status && state.status !== 'idle') {
          setBatch(state);
        }
      })
      .catch(() => undefined);

    const socket = createStayBatchSocket();

    socket.on('batch:sync', (state: StayBatchJobState) => {
      if (state) setBatch(state);
    });

    socket.on('batch:status', (state: StayBatchJobState) => {
      if (state) setBatch(state);
    });

    socket.on('batch:log', (entry: LogEntry) => {
      setBatch((prev) => ({
        ...prev,
        logs: [...prev.logs.slice(-799), entry],
      }));
    });

    socket.on(
      'batch:progress',
      (payload: {
        step: string;
        rootFolder: string;
        outputPath: string;
        currentLinkIndex: number;
        completedLinks: number;
        failedLinks: number;
        totalImages: number;
        downloadedImages: number;
        failedImages: number;
        skippedDuplicates: number;
        links: BatchLinkItemState[];
        folders: UnifiedFolderProgress[];
      }) => {
        setBatch((prev) => ({
          ...prev,
          step: payload.step,
          rootFolder: payload.rootFolder,
          outputPath: payload.outputPath,
          currentLinkIndex: payload.currentLinkIndex,
          completedLinks: payload.completedLinks,
          failedLinks: payload.failedLinks,
          totalImages: payload.totalImages,
          downloadedImages: payload.downloadedImages,
          failedImages: payload.failedImages,
          skippedDuplicates: payload.skippedDuplicates,
          links: payload.links,
          folders: payload.folders,
        }));
      },
    );

    socket.on('batch:complete', (completed: StayBatchJobState) => {
      if (completed) {
        setBatch(completed);
        onNotify(
          completed.status === 'error' ? 'warning' : 'success',
          `Đã hoàn tất Batch (${completed.completedLinks}/${completed.totalLinks} link • ${completed.downloadedImages} ảnh) vào "${completed.rootFolder}"!`,
        );
      }
      onBatchComplete?.();
    });

    socket.on(
      'batch:error',
      (payload: { message: string; batch?: StayBatchJobState }) => {
        if (payload?.batch) setBatch(payload.batch);
        if (payload?.message) {
          setUiError(payload.message);
          onNotify('error', payload.message);
        }
      },
    );

    return () => {
      socket.disconnect();
    };
  }, [onBatchComplete, onNotify]);

  const isRunning = batch.status === 'running';
  const isWaitingVerification = batch.status === 'waiting_verification';
  const isBusy = isRunning || isWaitingVerification || starting;

  const handleStart = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isBusy) return;
    if (extracted.links.length === 0) {
      setUiError(
        'Vui lòng dán ít nhất 1 đường dẫn hợp lệ của Hotels.com hoặc NOL Yanolja.',
      );
      return;
    }

    setUiError(null);
    setStarting(true);
    try {
      const started = await startStayBatch({
        rawInput,
        urls: extracted.links.map((l) => l.url),
        unifiedRootFolder: unifiedRootFolder.trim() || undefined,
        headless: !visualMode,
        includeAllPhotos,
        convertHotelsToJpg,
        autoRename,
        preserveYanoljaOriginal,
        convertYanoljaToJpg: preserveYanoljaOriginal
          ? false
          : convertYanoljaToJpg,
      });
      setBatch(started);
      onNotify(
        'info',
        `Đã khởi chạy Batch ${extracted.links.length} link vào 1 thư mục hợp nhất!`,
      );
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : 'Không thể bắt đầu tiến trình tải hàng loạt.';
      setUiError(msg);
      onNotify('error', msg);
    } finally {
      setStarting(false);
    }
  };

  const handleStop = async () => {
    try {
      await stopStayBatch();
      onNotify('warning', 'Đã gửi lệnh dừng Batch an toàn.');
    } catch (err) {
      onNotify(
        'error',
        err instanceof Error ? err.message : 'Không thể dừng tiến trình.',
      );
    }
  };

  const handleContinueVerification = async () => {
    try {
      await continueStayBatchVerification();
    } catch (err) {
      onNotify(
        'error',
        err instanceof Error ? err.message : 'Không gửi được tín hiệu tiếp tục.',
      );
    }
  };

  // Map folders -> TabProgress[] & JobState để dùng lại ProgressPanel + GalleryPreview
  const mappedTabs: TabProgress[] = useMemo(
    () =>
      batch.folders.map((f) => ({
        tabIndex: f.tabIndex,
        categoryName: f.categoryName,
        folderName: f.folderName,
        total: f.total,
        downloaded: f.downloaded,
        failed: f.failed,
        status: f.status,
        images: f.images,
      })),
    [batch.folders],
  );

  const mappedJobForGallery: JobState = useMemo(
    () => ({
      jobId: batch.batchId,
      url: batch.links[0]?.url || '',
      status: batch.status,
      step: batch.step,
      hotelName: batch.rootFolder || 'Thư mục gộp chung',
      hotelFolder: batch.rootFolder,
      outputPath: batch.outputPath,
      tabs: mappedTabs,
      totalImages: batch.totalImages,
      downloadedImages: batch.downloadedImages,
      failedImages: batch.failedImages,
      logs: batch.logs,
      error: batch.error,
      startedAt: batch.startedAt,
      completedAt: batch.completedAt,
    }),
    [batch, mappedTabs],
  );

  const sampleNum =
    autoRename.padLength > 1
      ? String(autoRename.startNumber || 1).padStart(autoRename.padLength, '0')
      : String(autoRename.startNumber || 1);
  const samplePreview = `LivingArea${autoRename.separator}${sampleNum}${autoRename.suffix || '_ai.jpg'}`;

  const renderLinkStatusBadge = (item: BatchLinkItemState) => {
    if (item.status === 'done') {
      return (
        <span className="inline-flex items-center gap-1 rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-700">
          <CheckCircle2 className="h-3 w-3" />
          Xong - {item.downloadedImages} ảnh
        </span>
      );
    }
    if (item.status === 'running') {
      return (
        <span className="inline-flex items-center gap-1 rounded-full border border-blue-200 bg-blue-50 px-2.5 py-0.5 text-[11px] font-semibold text-blue-700">
          <Loader2 className="h-3 w-3 animate-spin" />
          Đang tải ({item.index + 1}/{batch.totalLinks})
        </span>
      );
    }
    if (item.status === 'waiting_verification') {
      return (
        <span className="inline-flex items-center gap-1 rounded-full border border-amber-300 bg-amber-50 px-2.5 py-0.5 text-[11px] font-semibold text-amber-800">
          <AlertCircle className="h-3 w-3" />
          Chờ xác minh Chrome
        </span>
      );
    }
    if (item.status === 'error') {
      return (
        <span className="inline-flex items-center gap-1 rounded-full border border-rose-200 bg-rose-50 px-2.5 py-0.5 text-[11px] font-semibold text-rose-700">
          <XCircle className="h-3 w-3" />
          Lỗi
        </span>
      );
    }
    if (item.status === 'stopped') {
      return (
        <span className="inline-flex items-center gap-1 rounded-full border border-slate-200 bg-slate-100 px-2.5 py-0.5 text-[11px] font-medium text-slate-600">
          Đã dừng
        </span>
      );
    }
    return (
      <span className="inline-flex items-center gap-1 rounded-full border border-slate-200 bg-slate-50 px-2.5 py-0.5 text-[11px] font-medium text-slate-500">
        <Clock className="h-3 w-3" />
        Chờ
      </span>
    );
  };

  return (
    <div className="space-y-5">
      <TaskApiToggleBar workflowKey="step1_scraper_translate" />
      {/* 1. Khung nhập đa link hỗn hợp + Tên thư mục gộp chung */}
      <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
        <form onSubmit={handleStart} className="space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <h2 className="flex items-center gap-2 text-base font-bold text-slate-900">
                <FolderTree className="h-5 w-5 text-blue-600" />
                Tải hàng loạt đa link hỗn hợp (Gộp chung 1 thư mục duy nhất)
              </h2>
              <p className="mt-0.5 text-xs text-slate-500">
                Dán 1 hoặc nhiều link <code>hotels.com</code> &amp;{' '}
                <code>nol.yanolja.com</code> bất kỳ — tự lọc bỏ tiền tố rác, khử trùng link &amp; tự gộp chung ảnh cùng hạng mục/phòng vào 1 cây thư mục.
              </p>
            </div>
          </div>

          {/* Textarea đa dòng tự co giãn */}
          <div>
            <textarea
              ref={textareaRef}
              rows={5}
              disabled={isBusy}
              value={rawInput}
              onChange={(e) => {
                setRawInput(e.target.value);
                if (uiError) setUiError(null);
              }}
              placeholder={
                'Dán danh sách link hỗn hợp tại đây (mỗi dòng 1 link hoặc dán cả đoạn có tiền tố):\nLINK 1: https://vi.hotels.com/ho3577245952/\nLINK 2: https://kr.hotels.com/ho3402837152/\nLINK 3:https://nol.yanolja.com/stay/domestic/10061797?...'
              }
              className="min-h-[128px] w-full resize-y rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-3 font-mono text-xs leading-relaxed text-slate-900 placeholder-slate-400 transition focus:border-blue-500 focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-500/20 disabled:cursor-not-allowed disabled:opacity-60"
            />

            {/* Thanh nhận diện trực tiếp (Live Link Summary) */}
            <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2 text-xs">
                {extracted.links.length > 0 ? (
                  <span className="inline-flex items-center gap-1.5 rounded-lg border border-blue-200 bg-blue-50 px-3 py-1 font-semibold text-blue-800">
                    <Link2 className="h-3.5 w-3.5 text-blue-600" />
                    Đã nhận diện {extracted.links.length} link:{' '}
                    {extracted.yanoljaCount > 0 && (
                      <span className="text-indigo-700">
                        {extracted.yanoljaCount} NOL Yanolja
                      </span>
                    )}
                    {extracted.yanoljaCount > 0 &&
                      extracted.hotelsCount > 0 && <span>•</span>}
                    {extracted.hotelsCount > 0 && (
                      <span className="text-blue-700">
                        {extracted.hotelsCount} Hotels.com
                      </span>
                    )}
                  </span>
                ) : (
                  <span className="text-xs text-slate-400">
                    Chưa có link Hotels.com hoặc NOL Yanolja hợp lệ nào được nhận diện.
                  </span>
                )}

                {extracted.duplicateCount > 0 && (
                  <span className="rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-1 text-[11px] font-medium text-amber-800">
                    Đã tự khử {extracted.duplicateCount} link trùng
                  </span>
                )}

                {extracted.unsupportedUrls.length > 0 && (
                  <span className="rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1 text-[11px] font-medium text-rose-700">
                    Bỏ qua {extracted.unsupportedUrls.length} URL không hỗ trợ
                  </span>
                )}

                {extracted.links.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setShowLinkPreview((p) => !p)}
                    className="text-[11px] font-medium text-slate-600 underline hover:text-slate-900"
                  >
                    {showLinkPreview ? 'Ẩn danh sách' : 'Xem URL đã tách'}
                  </button>
                )}
              </div>

              {rawInput.trim() && !isBusy && (
                <button
                  type="button"
                  onClick={() => {
                    setRawInput('');
                    setShowLinkPreview(false);
                  }}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-600 transition hover:bg-slate-50 hover:text-rose-600"
                >
                  <Eraser className="h-3.5 w-3.5" />
                  Xóa nhanh
                </button>
              )}
            </div>

            {showLinkPreview && extracted.links.length > 0 && (
              <div className="mt-2 max-h-40 space-y-1 overflow-y-auto rounded-xl border border-slate-200 bg-slate-50 p-2.5 text-[11px]">
                {extracted.links.map((item, idx) => (
                  <div
                    key={item.url}
                    className="flex items-center gap-2 truncate"
                  >
                    <span className="w-5 shrink-0 font-bold text-slate-400">
                      {idx + 1}.
                    </span>
                    <span
                      className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                        item.source === 'hotels'
                          ? 'bg-blue-100 text-blue-700'
                          : 'bg-indigo-100 text-indigo-700'
                      }`}
                    >
                      {item.source === 'hotels' ? 'Hotels.com' : 'Yanolja'}
                    </span>
                    <span className="truncate font-mono text-slate-700">
                      {item.url}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Tên thư mục gốc gộp chung + Nút chạy */}
          <div className="flex flex-col gap-3 lg:flex-row lg:items-end">
            <div className="flex-1">
              <label
                htmlFor="unified-root-folder-input"
                className="mb-1 block text-xs font-semibold text-slate-700"
              >
                Tên thư mục gộp chung (tùy chọn)
              </label>
              <input
                id="unified-root-folder-input"
                type="text"
                disabled={isBusy}
                value={unifiedRootFolder}
                onChange={(e) => setUnifiedRootFolder(e.target.value)}
                placeholder="Tên thư mục gộp chung (VD: Bayment_Residence_Busan)"
                className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-sm text-slate-900 placeholder-slate-400 transition focus:border-blue-500 focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-500/20 disabled:opacity-60"
              />
              <p className="mt-1 px-0.5 text-[11px] text-slate-500">
                Nếu để trống, hệ thống tự lấy tên Tiếng Anh chuẩn hóa của link đầu tiên (hoặc{' '}
                <code>Merged_Stay_YYYYMMDD_HHmm</code>).
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2.5 lg:pb-5">
              <button
                type="submit"
                disabled={isBusy || extracted.links.length === 0}
                className="inline-flex items-center justify-center gap-2 rounded-xl bg-blue-600 px-5 py-2.5 text-sm font-semibold text-white shadow-sm transition hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {isBusy ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    {isWaitingVerification
                      ? 'Đang chờ xác minh Chrome...'
                      : `Đang chạy (${Math.min(batch.currentLinkIndex + 1, Math.max(1, batch.totalLinks))}/${Math.max(1, batch.totalLinks)})...`}
                  </>
                ) : (
                  <>
                    <Play className="h-4 w-4 fill-current" />
                    {extracted.links.length > 1
                      ? `Bắt đầu tải ${extracted.links.length} link vào 1 thư mục`
                      : 'Bắt đầu chạy & Tải ảnh'}
                  </>
                )}
              </button>

              {(isRunning || isWaitingVerification) && (
                <button
                  type="button"
                  onClick={handleStop}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-rose-200 bg-rose-50 px-4 py-2.5 text-sm font-semibold text-rose-700 transition hover:bg-rose-100"
                >
                  <Square className="h-4 w-4 fill-current" />
                  Dừng chạy
                </button>
              )}
            </div>
          </div>

          {/* Tùy chọn nâng cao (Hotels.com + NOL Yanolja) */}
          <div className="border-t border-slate-100 pt-3">
            <button
              type="button"
              onClick={() => setShowAdvanced((prev) => !prev)}
              className="inline-flex items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-medium text-slate-700 transition hover:bg-slate-100"
            >
              <Settings2 className="h-3.5 w-3.5 text-slate-500" />
              <span>⚙️ Tùy chọn nâng cao</span>
              <span className="text-slate-400">
                (Hotels: {visualMode ? 'Visual' : 'Headless'} •{' '}
                {convertHotelsToJpg ? '.JPG' : 'Gốc'} | Yanolja:{' '}
                {preserveYanoljaOriginal
                  ? 'File gốc'
                  : convertYanoljaToJpg
                    ? '.JPG'
                    : 'Chuẩn gốc'}
                )
              </span>
              {showAdvanced ? (
                <ChevronUp className="h-3.5 w-3.5 text-slate-400" />
              ) : (
                <ChevronDown className="h-3.5 w-3.5 text-slate-400" />
              )}
            </button>

            {showAdvanced && (
              <div className="mt-3 space-y-3 rounded-xl border border-slate-200 bg-slate-50 p-4 text-xs text-slate-700">
                <div className="font-semibold text-slate-800">
                  Cấu hình Hotels.com
                </div>
                <div className="flex flex-wrap items-center gap-6">
                  <label className="flex cursor-pointer items-center gap-2.5 select-none">
                    <button
                      type="button"
                      role="switch"
                      aria-checked={visualMode}
                      disabled={isBusy}
                      onClick={() => setVisualMode(!visualMode)}
                      className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors focus:outline-none disabled:opacity-50 ${
                        visualMode ? 'bg-blue-600' : 'bg-slate-300'
                      }`}
                    >
                      <span
                        className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white transition-transform ${
                          visualMode ? 'translate-x-5' : 'translate-x-0.5'
                        }`}
                      />
                    </button>
                    <span className="flex items-center gap-1.5 font-medium text-slate-700">
                      <Eye className="h-3.5 w-3.5 text-blue-600" />
                      Chrome Visual Mode
                    </span>
                  </label>

                  <label className="flex cursor-pointer items-center gap-2 select-none">
                    <input
                      type="checkbox"
                      disabled={isBusy}
                      checked={includeAllPhotos}
                      onChange={(e) => setIncludeAllPhotos(e.target.checked)}
                      className="h-4 w-4 rounded border-slate-300 text-blue-600"
                    />
                    <FolderCheck className="h-3.5 w-3.5 text-blue-600" />
                    Bao gồm &apos;All_Photos&apos;
                  </label>

                  <label className="flex cursor-pointer items-center gap-2 select-none">
                    <input
                      type="checkbox"
                      disabled={isBusy}
                      checked={convertHotelsToJpg}
                      onChange={(e) => setConvertHotelsToJpg(e.target.checked)}
                      className="h-4 w-4 rounded border-slate-300 text-blue-600"
                    />
                    <FileImage className="h-3.5 w-3.5 text-emerald-600" />
                    Chuyển ảnh Hotels.com sang .JPG
                  </label>

                  <label className="flex cursor-pointer items-center gap-2 select-none">
                    <input
                      type="checkbox"
                      disabled={isBusy}
                      checked={autoRename.enabled}
                      onChange={(e) =>
                        setAutoRename({
                          ...autoRename,
                          enabled: e.target.checked,
                        })
                      }
                      className="h-4 w-4 rounded border-slate-300 text-blue-600"
                    />
                    <Sparkles className="h-3.5 w-3.5 text-blue-600" />
                    Đổi tên _ai.jpg ({samplePreview})
                  </label>
                </div>

                {autoRename.enabled && (
                  <div className="flex flex-wrap items-center gap-4 border-t border-slate-200 pt-3">
                    <label className="flex items-center gap-1.5">
                      <span className="text-slate-500">Ký tự nối:</span>
                      <select
                        disabled={isBusy}
                        value={autoRename.separator}
                        onChange={(e) =>
                          setAutoRename({
                            ...autoRename,
                            separator: e.target
                              .value as AutoRenameConfig['separator'],
                          })
                        }
                        className="rounded-lg border border-slate-200 bg-white px-2 py-1 text-slate-900"
                      >
                        <option value="">Viết liền (&quot;&quot;)</option>
                        <option value="_">Gạch dưới (_)</option>
                        <option value="-">Gạch ngang (-)</option>
                        <option value=" ">Khoảng trắng ( )</option>
                      </select>
                    </label>
                    <label className="flex items-center gap-1.5">
                      <span className="text-slate-500">Định dạng số:</span>
                      <select
                        disabled={isBusy}
                        value={autoRename.padLength}
                        onChange={(e) =>
                          setAutoRename({
                            ...autoRename,
                            padLength: Number(
                              e.target.value,
                            ) as AutoRenameConfig['padLength'],
                          })
                        }
                        className="rounded-lg border border-slate-200 bg-white px-2 py-1 text-slate-900"
                      >
                        <option value={1}>1, 2, 3...</option>
                        <option value={2}>01, 02, 03...</option>
                        <option value={3}>001, 002, 003...</option>
                      </select>
                    </label>
                    <label className="flex items-center gap-1.5">
                      <span className="text-slate-500">Hậu tố:</span>
                      <input
                        type="text"
                        disabled={isBusy}
                        value={autoRename.suffix}
                        onChange={(e) =>
                          setAutoRename({
                            ...autoRename,
                            suffix: e.target.value,
                          })
                        }
                        className="w-28 rounded-lg border border-slate-200 bg-white px-2 py-1 text-slate-900"
                      />
                    </label>
                  </div>
                )}

                <div className="border-t border-slate-200 pt-3 font-semibold text-slate-800">
                  Cấu hình NOL Yanolja
                </div>
                <div className="flex flex-wrap items-center gap-6">
                  <label className="flex cursor-pointer items-center gap-2 select-none">
                    <input
                      type="checkbox"
                      disabled={isBusy}
                      checked={preserveYanoljaOriginal}
                      onChange={(e) => {
                        const checked = e.target.checked;
                        setPreserveYanoljaOriginal(checked);
                        if (checked) setConvertYanoljaToJpg(false);
                      }}
                      className="h-4 w-4 rounded border-slate-300 text-blue-600"
                    />
                    <span className="font-medium text-emerald-700">
                      Tải file hình gốc nguyên bản (không nén)
                    </span>
                  </label>

                  <label className="flex cursor-pointer items-center gap-2 select-none">
                    <input
                      type="checkbox"
                      disabled={isBusy || preserveYanoljaOriginal}
                      checked={
                        preserveYanoljaOriginal ? false : convertYanoljaToJpg
                      }
                      onChange={(e) => setConvertYanoljaToJpg(e.target.checked)}
                      className="h-4 w-4 rounded border-slate-300 text-blue-600 disabled:opacity-40"
                    />
                    <span
                      className={
                        preserveYanoljaOriginal
                          ? 'text-slate-400'
                          : 'text-slate-700'
                      }
                    >
                      Chuyển sang .JPG nếu file gốc là WebP/PNG
                    </span>
                  </label>
                </div>
              </div>
            )}
          </div>

          {uiError && (
            <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-2.5 text-xs text-rose-700">
              {uiError}
            </div>
          )}
        </form>
      </section>

      {/* 2. Bảng trạng thái hàng đợi từng link chạy tuần tự */}
      {batch.links.length > 0 && (
        <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-bold text-slate-900">
                Hàng đợi tuần tự ({batch.completedLinks}/{batch.totalLinks} link xong
                {batch.failedLinks > 0 ? ` • ${batch.failedLinks} lỗi` : ''})
              </h3>
              {batch.rootFolder && (
                <p className="text-xs text-slate-500">
                  Thư mục gốc gộp chung:{' '}
                  <strong className="font-mono text-blue-700">
                    {batch.rootFolder}
                  </strong>
                  {batch.skippedDuplicates > 0 && (
                    <span className="ml-2 text-amber-700">
                      • Đã bỏ qua {batch.skippedDuplicates} ảnh trùng URL
                    </span>
                  )}
                </p>
              )}
            </div>

            <div className="flex items-center gap-2 text-xs font-semibold">
              <span className="rounded-lg border border-blue-200 bg-blue-50 px-2.5 py-1 text-blue-700">
                Tổng ảnh đã tải: {batch.downloadedImages}
              </span>
              {batch.failedImages > 0 && (
                <span className="rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1 text-rose-700">
                  Lỗi ảnh: {batch.failedImages}
                </span>
              )}
            </div>
          </div>

          <div className="max-h-72 overflow-x-auto overflow-y-auto rounded-xl border border-slate-200">
            <table className="w-full text-left text-xs">
              <thead className="sticky top-0 border-b border-slate-200 bg-slate-50 text-[11px] uppercase text-slate-500">
                <tr>
                  <th className="px-3.5 py-2.5">STT</th>
                  <th className="px-3.5 py-2.5">Nguồn</th>
                  <th className="px-3.5 py-2.5">Link / Tên lưu trú</th>
                  <th className="px-3.5 py-2.5">Ảnh</th>
                  <th className="px-3.5 py-2.5">Trạng thái</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {batch.links.map((item) => (
                  <tr key={`${item.index}_${item.url}`} className="hover:bg-slate-50">
                    <td className="px-3.5 py-2 font-semibold text-slate-500">
                      #{item.index + 1}
                    </td>
                    <td className="px-3.5 py-2">
                      <span
                        className={`inline-flex rounded-md px-2 py-0.5 text-[11px] font-semibold ${
                          item.source === 'hotels'
                            ? 'bg-blue-50 text-blue-700 border border-blue-200'
                            : 'bg-indigo-50 text-indigo-700 border border-indigo-200'
                        }`}
                      >
                        {item.source === 'hotels' ? 'Hotels.com' : 'NOL Yanolja'}
                      </span>
                    </td>
                    <td className="max-w-md px-3.5 py-2">
                      {item.hotelName && (
                        <div className="truncate font-semibold text-slate-900">
                          {item.hotelName}
                        </div>
                      )}
                      <div
                        className="truncate font-mono text-[11px] text-slate-500"
                        title={item.url}
                      >
                        {item.url}
                      </div>
                      {item.error && (
                        <div className="mt-0.5 text-[11px] text-rose-600">
                          {item.error}
                        </div>
                      )}
                    </td>
                    <td className="px-3.5 py-2 text-slate-700">
                      <strong className="text-emerald-700">
                        {item.downloadedImages}
                      </strong>
                      {item.totalImages > 0 && `/${item.totalImages}`}
                      {item.skippedDuplicates > 0 && (
                        <span className="ml-1 text-[10px] text-amber-600">
                          (-{item.skippedDuplicates} trùng)
                        </span>
                      )}
                    </td>
                    <td className="px-3.5 py-2">{renderLinkStatusBadge(item)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* 3. Tổng kết sau khi hoàn tất Batch & nút đẩy thẳng sang Bước 2 */}
      {(batch.status === 'completed' || batch.status === 'stopped') &&
        batch.rootFolder &&
        batch.downloadedImages > 0 && (
          <section className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-emerald-200 bg-emerald-50/70 p-4 shadow-sm">
            <div className="space-y-1">
              <div className="flex items-center gap-2 text-sm font-bold text-emerald-950">
                <CheckCircle2 className="h-5 w-5 text-emerald-600" />
                Tổng kết: {batch.completedLinks}/{batch.totalLinks} link thành công •{' '}
                {batch.downloadedImages} ảnh đã gộp vào &quot;{batch.rootFolder}&quot;
              </div>
              {batch.outputPath && (
                <div className="font-mono text-xs text-emerald-800">
                  {batch.outputPath}
                </div>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => openStayBatchFolder(batch.batchId)}
                className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-300 bg-white px-3 py-2 text-xs font-semibold text-emerald-900 hover:bg-emerald-100"
              >
                <FolderOpen className="h-3.5 w-3.5 text-amber-500" />
                Mở thư mục
              </button>
              <a
                href={getStayBatchZipUrl(batch.batchId)}
                className="inline-flex items-center gap-1.5 rounded-xl border border-blue-200 bg-white px-3 py-2 text-xs font-semibold text-blue-700 hover:bg-blue-50"
              >
                <Archive className="h-3.5 w-3.5" />
                Tải .ZIP
              </a>
              <button
                type="button"
                onClick={() => onOpenInConverter(batch.rootFolder)}
                className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                <FileImage className="h-3.5 w-3.5 text-blue-600" />
                Bước 2: Chuyển .JPG
              </button>
              <button
                type="button"
                onClick={() => onOpenInDeduplicator(batch.rootFolder)}
                className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-3.5 py-2 text-xs font-semibold text-white shadow-xs hover:bg-emerald-700"
              >
                <CopyCheck className="h-3.5 w-3.5" />
                Bước 2: Lọc trùng
              </button>
              {onOpenInClassifier && (
                <button
                  type="button"
                  onClick={() =>
                    onOpenInClassifier(batch.rootFolder, batch.outputPath)
                  }
                  className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white shadow-xs hover:bg-indigo-700"
                >
                  <Brain className="h-3.5 w-3.5" />
                  Bước 2: Phân loại AI
                </button>
              )}
              <button
                type="button"
                onClick={() => onOpenInRenamer(batch.rootFolder)}
                className="inline-flex items-center gap-1.5 rounded-xl bg-blue-600 px-3.5 py-2 text-xs font-semibold text-white shadow-xs hover:bg-blue-700"
              >
                <Sparkles className="h-3.5 w-3.5" />
                Bước 2: Đổi tên _ai.jpg
              </button>
            </div>
          </section>
        )}

      {/* 4. Nhật ký hoạt động hợp nhất */}
      <LiveMonitor
        status={batch.status}
        step={batch.step}
        logs={batch.logs}
        onContinueVerification={handleContinueVerification}
      />

      {/* 5. Tiến trình theo từng thư mục phân loại hợp nhất */}
      <ProgressPanel
        status={batch.status}
        step={batch.step}
        tabs={mappedTabs}
        totalImages={batch.totalImages}
        downloadedImages={batch.downloadedImages}
        failedImages={batch.failedImages}
      />

      {/* 6. Xem trước thư viện ảnh gộp chung */}
      <GalleryPreview
        job={mappedJobForGallery}
        onOpenInConverter={onOpenInConverter}
        onOpenInDeduplicator={onOpenInDeduplicator}
        onOpenInRenamer={onOpenInRenamer}
        onOpenFolderOverride={() => openStayBatchFolder(batch.batchId)}
        getZipUrlOverride={(folder) =>
          getStayBatchZipUrl(batch.batchId, folder)
        }
      />
    </div>
  );
};
