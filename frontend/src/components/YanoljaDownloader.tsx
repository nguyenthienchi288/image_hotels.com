import React, { useEffect, useRef, useState } from 'react';
import { TaskApiToggleBar } from './TaskApiToggleBar';
import {
  Archive,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Chrome,
  FileImage,
  FolderOpen,
  Globe,
  Loader2,
  Pause,
  Play,
  Settings2,
  ShieldAlert,
  Sparkles,
  Square,
  Terminal,
} from 'lucide-react';
import {
  applyYanoljaToRoot,
  controlYanoljaJob,
  createYanoljaSocket,
  DEFAULT_YANOLJA_URL,
  exportRootFolderZip,
  getYanoljaStatus,
  getYanoljaZipUrl,
  openYanoljaFolder,
  startYanoljaJob,
} from '../services/api';
import { useActiveFolder } from '../context/ActiveFolderContext';
import { FolderDualActionBar } from './common/FolderDualActionBar';
import {
  FolderOutputMode,
  ToastMessage,
  YanoljaGroupProgress,
  YanoljaJobState,
  YanoljaLogEntry,
} from '../types';
import { formatBytes } from '../utils/folderScanner';

interface YanoljaDownloaderProps {
  incomingUrl?: string | null;
  onOpenInConverter: (hotelFolder: string) => void;
  onOpenInRenamer: (hotelFolder: string) => void;
  onSwitchToHotels?: (url: string) => void;
  onNotify: (type: ToastMessage['type'], text: string) => void;
}

const INITIAL_YANOLJA_JOB: YanoljaJobState = {
  jobId: '',
  url: DEFAULT_YANOLJA_URL,
  status: 'idle',
  step: 'Sẵn sàng',
  hotelName: '',
  hotelFolder: '',
  outputPath: '',
  groups: [],
  totalImages: 0,
  downloadedImages: 0,
  failedImages: 0,
  totalBytes: 0,
  logs: [],
  startedAt: 0,
};

export const YanoljaDownloader: React.FC<YanoljaDownloaderProps> = ({
  incomingUrl,
  onOpenInConverter,
  onOpenInRenamer,
  onSwitchToHotels,
  onNotify,
}) => {
  const logBoxRef = useRef<HTMLDivElement | null>(null);

  const [url, setUrl] = useState(DEFAULT_YANOLJA_URL);
  const [preserveOriginal, setPreserveOriginal] = useState(true);
  const [convertToJpg, setConvertToJpg] = useState(false);
  const [keepCountInFolderName, setKeepCountInFolderName] = useState(true);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [job, setJob] = useState<YanoljaJobState>(INITIAL_YANOLJA_JOB);
  const { activeRootFolderPath, refreshFolderInfo, refreshSnapshots } =
    useActiveFolder();
  const [dualBusy, setDualBusy] = useState<FolderOutputMode | null>(null);
  const [lastSnapshotId, setLastSnapshotId] = useState<string | null>(null);
  const [lastDualStatus, setLastDualStatus] = useState<string | null>(null);

  useEffect(() => {
    if (incomingUrl && incomingUrl.trim()) {
      setUrl(incomingUrl.trim());
    }
  }, [incomingUrl]);

  useEffect(() => {
    getYanoljaStatus()
      .then((state) => {
        if (state && state.status && state.status !== 'idle') {
          setJob(state);
          if (state.url) setUrl(state.url);
        }
      })
      .catch(() => undefined);

    const socket = createYanoljaSocket();

    socket.on('yanolja:sync', (state: YanoljaJobState) => {
      if (state) setJob(state);
    });

    socket.on('yanolja:status', (state: YanoljaJobState) => {
      if (state) setJob(state);
    });

    socket.on('yanolja:log', (entry: YanoljaLogEntry) => {
      setJob((prev) => ({
        ...prev,
        logs: [...prev.logs.slice(-499), entry],
      }));
    });

    socket.on('yanolja:groups', (groups: YanoljaGroupProgress[]) => {
      setJob((prev) => ({ ...prev, groups }));
    });

    socket.on(
      'yanolja:progress',
      (payload: {
        groupIndex: number;
        group: YanoljaGroupProgress;
        totalImages: number;
        downloadedImages: number;
        failedImages: number;
        totalBytes: number;
      }) => {
        setJob((prev) => {
          const nextGroups = [...prev.groups];
          nextGroups[payload.groupIndex] = payload.group;
          return {
            ...prev,
            groups: nextGroups,
            totalImages: payload.totalImages,
            downloadedImages: payload.downloadedImages,
            failedImages: payload.failedImages,
            totalBytes: payload.totalBytes,
          };
        });
      },
    );

    socket.on('yanolja:complete', (completed: YanoljaJobState) => {
      setJob(completed);
      onNotify(
        'success',
        `Đã tải hoàn tất ${completed.downloadedImages}/${completed.totalImages} ảnh gốc vào "${completed.hotelFolder}"!`,
      );
    });

    socket.on(
      'yanolja:error',
      (payload: { message: string; job?: YanoljaJobState }) => {
        if (payload.job) setJob(payload.job);
        onNotify('error', payload.message);
      },
    );

    return () => {
      socket.disconnect();
    };
  }, [onNotify]);

  useEffect(() => {
    if (logBoxRef.current) {
      logBoxRef.current.scrollTop = logBoxRef.current.scrollHeight;
    }
  }, [job.logs]);

  const isRunning = job.status === 'running';
  const isPaused = job.status === 'paused';
  const isWaitingVerification = job.status === 'waiting_verification';
  const isBusy = isRunning || isPaused || isWaitingVerification;

  const pct =
    job.totalImages > 0
      ? Math.min(
          100,
          Math.round(
            ((job.downloadedImages + job.failedImages) / job.totalImages) * 100,
          ),
        )
      : 0;

  const handleInputChange = (val: string) => {
    setUrl(val);
    if (/hotels\.com/i.test(val) && onSwitchToHotels) {
      onSwitchToHotels(val);
    }
  };

  const handleStart = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isBusy) return;
    try {
      const started = await startYanoljaJob({
        url,
        preserveOriginal,
        convertToJpg: preserveOriginal ? false : convertToJpg,
        keepCountInFolderName,
      });
      setJob(started);
    } catch (err) {
      onNotify(
        'error',
        err instanceof Error ? err.message : 'Không khởi động được NOL Yanolja.',
      );
    }
  };

  const logDotColor = (level: YanoljaLogEntry['level']) =>
    level === 'success'
      ? 'bg-emerald-500'
      : level === 'warn'
        ? 'bg-amber-500'
        : level === 'error'
          ? 'bg-rose-500'
          : 'bg-blue-500';

  const logTextColor = (level: YanoljaLogEntry['level']) =>
    level === 'success'
      ? 'text-emerald-700 font-medium'
      : level === 'warn'
        ? 'text-amber-700'
        : level === 'error'
          ? 'text-rose-700 font-medium'
          : 'text-slate-700';

  return (
    <div className="space-y-6">
      <TaskApiToggleBar workflowKey="step1_scraper_translate" />
      {/* Control Card */}
      <section className="bento-card">
        <div className="mb-5 flex flex-wrap items-start justify-between gap-3 border-b border-slate-100 pb-4">
          <div>
            <h2 className="flex items-center gap-2.5 text-xl font-bold text-slate-900 sm:text-2xl">
              <Chrome className="h-6 w-6 text-blue-600" />
              Tải ảnh theo nhóm NOL Yanolja
            </h2>
          </div>
          {isBusy && (
            <span className="rounded-full border border-blue-200 bg-blue-50 px-3.5 py-1 text-sm font-bold text-blue-700">
              Đang xử lý
            </span>
          )}
        </div>

        <form onSubmit={handleStart} className="space-y-4">
          <div className="flex flex-col gap-3 lg:flex-row lg:items-start">
            <div className="flex-1">
              <div className="relative">
                <Globe className="pointer-events-none absolute left-4 top-1/2 h-5 w-5 -translate-y-1/2 text-blue-600" />
                <input
                  type="url"
                  required
                  disabled={isBusy}
                  value={url}
                  onChange={(e) => handleInputChange(e.target.value)}
                  placeholder="Dán link khách sạn NOL Yanolja..."
                  className="bento-input pl-12"
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              {!isBusy && (
                <button
                  type="submit"
                  disabled={!url.trim()}
                  className="bento-btn-primary"
                >
                  <Play className="h-5 w-5 fill-current" />
                  Tải ảnh gốc
                </button>
              )}

              {isRunning && (
                <button
                  type="button"
                  onClick={() =>
                    controlYanoljaJob('pause').catch((e) =>
                      onNotify('error', e.message),
                    )
                  }
                  className="inline-flex items-center gap-1.5 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm font-semibold text-amber-800 hover:bg-amber-100"
                >
                  <Pause className="h-4 w-4" />
                  Tạm dừng
                </button>
              )}

              {isPaused && (
                <button
                  type="button"
                  onClick={() =>
                    controlYanoljaJob('resume').catch((e) =>
                      onNotify('error', e.message),
                    )
                  }
                  className="inline-flex items-center gap-1.5 rounded-xl bg-blue-600 px-4 py-3 text-sm font-semibold text-white hover:bg-blue-700"
                >
                  <Play className="h-4 w-4 fill-current" />
                  Tiếp tục
                </button>
              )}

              {isBusy && (
                <button
                  type="button"
                  onClick={() =>
                    controlYanoljaJob('stop').catch((e) =>
                      onNotify('error', e.message),
                    )
                  }
                  className="inline-flex items-center gap-1.5 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm font-semibold text-rose-700 hover:bg-rose-100"
                >
                  <Square className="h-4 w-4 fill-current" />
                  Dừng
                </button>
              )}
            </div>
          </div>

          {/* Tùy chọn nâng cao */}
          <div className="border-t border-slate-100 pt-4">
            <button
              type="button"
              onClick={() => setShowAdvanced((prev) => !prev)}
              className="inline-flex items-center gap-2 rounded-2xl border border-slate-200 bg-slate-50 px-4 py-2.5 text-base font-semibold text-slate-700 transition hover:bg-slate-100 cursor-pointer"
            >
              <Settings2 className="h-4 w-4 text-slate-500" />
              <span>Tùy chọn nâng cao</span>
              <span className="text-sm font-normal text-slate-500">
                ({preserveOriginal ? 'File gốc' : convertToJpg ? 'Chuyển .JPG' : 'Chuẩn gốc'})
              </span>
              {showAdvanced ? (
                <ChevronUp className="h-4 w-4 text-slate-500" />
              ) : (
                <ChevronDown className="h-4 w-4 text-slate-500" />
              )}
            </button>

            {showAdvanced && (
              <div className="mt-3 space-y-2.5 rounded-xl border border-slate-200 bg-slate-50 p-3.5 text-xs text-slate-700">
                <label className="flex cursor-pointer items-center gap-2.5 select-none">
                  <input
                    type="checkbox"
                    disabled={isBusy}
                    checked={preserveOriginal}
                    onChange={(e) => {
                      const checked = e.target.checked;
                      setPreserveOriginal(checked);
                      if (checked) setConvertToJpg(false);
                    }}
                    className="h-4 w-4 rounded border-slate-300 text-blue-600"
                  />
                  <span className="font-medium text-emerald-700">
                    Tải File Hình Gốc nguyên bản (Không nén / Không giảm chất lượng)
                  </span>
                </label>

                <label className="flex cursor-pointer items-center gap-2.5 select-none">
                  <input
                    type="checkbox"
                    disabled={isBusy || preserveOriginal}
                    checked={preserveOriginal ? false : convertToJpg}
                    onChange={(e) => setConvertToJpg(e.target.checked)}
                    className="h-4 w-4 rounded border-slate-300 text-blue-600 disabled:opacity-40"
                  />
                  <span className={preserveOriginal ? 'text-slate-400' : 'text-slate-700'}>
                    Chuyển sang .JPG chuẩn nếu file gốc là WebP/PNG (Mặc định tắt để giữ nguyên file gốc)
                  </span>
                </label>

                <label className="flex cursor-pointer items-center gap-2.5 select-none">
                  <input
                    type="checkbox"
                    disabled={isBusy}
                    checked={keepCountInFolderName}
                    onChange={(e) => setKeepCountInFolderName(e.target.checked)}
                    className="h-4 w-4 rounded border-slate-300 text-blue-600"
                  />
                  <span>
                    Giữ số lượng ảnh <code className="rounded bg-white px-1 border border-slate-200">(N)</code> trong tên thư mục nhóm
                  </span>
                </label>
              </div>
            )}
          </div>
        </form>

        {isWaitingVerification && (
          <div className="mt-4 flex flex-col gap-3 rounded-xl border border-amber-300 bg-amber-50 p-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-center gap-2.5 text-xs text-amber-900">
              <ShieldAlert className="h-5 w-5 shrink-0 text-amber-600" />
              <span>{job.step}</span>
            </div>
            <button
              type="button"
              onClick={() =>
                controlYanoljaJob('continue').catch((e) =>
                  onNotify('error', e.message),
                )
              }
              className="inline-flex shrink-0 items-center gap-1.5 rounded-xl bg-amber-600 px-4 py-2 text-xs font-semibold text-white hover:bg-amber-700"
            >
              <CheckCircle2 className="h-4 w-4" />
              Tôi đã xác minh xong, chạy tiếp
            </button>
          </div>
        )}

        {job.error && (
          <div className="mt-4 rounded-xl border border-rose-200 bg-rose-50 px-4 py-2.5 text-xs text-rose-700">
            {job.error}
          </div>
        )}
      </section>

      {/* Progress & Action Bar */}
      {(job.status !== 'idle' || job.groups.length > 0) && (
        <section className="space-y-4 rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="text-sm font-bold text-slate-900">
                {job.hotelName ? `Khách sạn: ${job.hotelName}` : 'Tiến trình quét & tải ảnh'}
              </div>
              <div className="mt-0.5 flex items-center gap-2 text-xs text-slate-500">
                {isRunning && <Loader2 className="h-3.5 w-3.5 animate-spin text-blue-600" />}
                <span>{job.step}</span>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 text-xs font-semibold">
              <span className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-slate-700">
                {job.groups.length} nhóm
              </span>
              <span className="rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-emerald-700">
                Đã tải: {job.downloadedImages}/{job.totalImages} ảnh
              </span>
              <span className="rounded-lg border border-blue-200 bg-blue-50 px-2.5 py-1 text-blue-700">
                {formatBytes(job.totalBytes)}
              </span>
              {job.failedImages > 0 && (
                <span className="rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1 text-rose-700">
                  Lỗi: {job.failedImages}
                </span>
              )}
            </div>
          </div>

          <div className="h-2.5 w-full overflow-hidden rounded-full bg-slate-100">
            <div
              className="h-full rounded-full bg-blue-600 transition-all duration-300"
              style={{ width: `${pct}%` }}
            />
          </div>

          {job.hotelFolder && job.downloadedImages > 0 && (
            <div className="flex flex-wrap items-center gap-2.5 border-t border-slate-100 pt-3">
              <button
                type="button"
                onClick={() => openYanoljaFolder(job.jobId)}
                className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                <FolderOpen className="h-4 w-4 text-amber-500" />
                Mở thư mục trên máy
              </button>

              <a
                href={getYanoljaZipUrl(job.jobId)}
                className="inline-flex items-center gap-1.5 rounded-xl bg-blue-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-blue-700"
              >
                <Archive className="h-4 w-4" />
                Tải xuống file .ZIP
              </a>

              <button
                type="button"
                onClick={() => onOpenInConverter(job.hotelFolder)}
                className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                <FileImage className="h-4 w-4 text-blue-600" />
                Đẩy sang Bước 2 (.JPG)
              </button>

              <button
                type="button"
                onClick={() => onOpenInRenamer(job.hotelFolder)}
                className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                <Sparkles className="h-4 w-4 text-blue-600" />
                Đẩy sang Đổi tên _ai.jpg
              </button>
            </div>
          )}

          {job.groups.length > 0 && (
            <div className="max-h-72 overflow-x-auto overflow-y-auto rounded-xl border border-slate-200 bg-white">
              <table className="w-full text-left text-xs">
                <thead className="sticky top-0 bg-slate-50 text-[11px] uppercase text-slate-500 border-b border-slate-200">
                  <tr>
                    <th className="px-4 py-2.5">STT</th>
                    <th className="px-4 py-2.5">Tên thư mục nhóm</th>
                    <th className="px-4 py-2.5">Số lượng</th>
                    <th className="px-4 py-2.5">Độ phân giải gốc</th>
                    <th className="px-4 py-2.5">Dung lượng</th>
                    <th className="px-4 py-2.5">Trạng thái</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-slate-700">
                  {job.groups.map((grp, idx) => (
                    <tr key={grp.groupIndex} className="hover:bg-slate-50">
                      <td className="px-4 py-2 text-slate-400">{idx + 1}</td>
                      <td className="px-4 py-2 font-semibold text-slate-900">
                        {grp.folderName}
                      </td>
                      <td className="px-4 py-2">
                        <span className="font-semibold text-emerald-700">
                          {grp.downloaded}
                        </span>
                        /{grp.total} ảnh
                        {grp.failed > 0 && (
                          <span className="ml-1 text-rose-600">
                            (lỗi {grp.failed})
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-2 font-mono text-[11px] text-blue-700">
                        {grp.sampleResolution || '—'}
                      </td>
                      <td className="px-4 py-2 text-slate-600">
                        {formatBytes(grp.totalBytes)}
                      </td>
                      <td className="px-4 py-2">
                        <span
                          className={`inline-flex rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                            grp.status === 'done'
                              ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                              : grp.status === 'downloading'
                                ? 'bg-blue-50 text-blue-700 border border-blue-200'
                                : grp.status === 'error'
                                  ? 'bg-rose-50 text-rose-700 border border-rose-200'
                                  : 'bg-slate-100 text-slate-500'
                          }`}
                        >
                          {grp.status === 'done'
                            ? 'Hoàn tất'
                            : grp.status === 'downloading'
                              ? 'Đang tải'
                              : grp.status === 'error'
                                ? 'Lỗi'
                                : 'Đang chờ'}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {/* Light Console Log */}
      <section className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
        <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3">
          <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
            <Terminal className="h-4 w-4 text-blue-600" />
            Nhật ký tải ảnh NOL Yanolja
          </div>
          <span className="text-xs text-slate-500">{job.logs.length} dòng</span>
        </div>
        <div
          ref={logBoxRef}
          className="h-56 overflow-y-auto bg-slate-50 p-4 font-mono text-xs leading-relaxed text-slate-700"
        >
          {job.logs.length === 0 ? (
            <div className="text-slate-400">
              Chưa có nhật ký. Dán link NOL Yanolja và nhấn Mở Chrome &amp; Tải Ảnh Gốc...
            </div>
          ) : (
            job.logs.map((entry, idx) => (
              <div key={idx} className="mb-1.5 flex items-start gap-2 break-words">
                <span
                  className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${logDotColor(entry.level)}`}
                />
                <span className="shrink-0 text-slate-400">
                  [{entry.timestamp}]
                </span>
                <span className={logTextColor(entry.level)}>{entry.message}</span>
              </div>
            ))
          )}
        </div>
      </section>
      <FolderDualActionBar
        actionSummary={
          job.downloadedImages > 0
            ? `Đồng bộ ${job.downloadedImages} ảnh NOL Yanolja ("${job.hotelFolder}") vào thư mục gốc`
            : 'Xuất .ZIP thư mục gốc hoặc tải NOL Yanolja để đồng bộ trực tiếp'
        }
        zipDisabled={(!job.jobId || job.downloadedImages === 0) && !activeRootFolderPath}
        inPlaceDisabled={!job.jobId || job.downloadedImages === 0}
        busyMode={dualBusy}
        lastSnapshotId={lastSnapshotId}
        lastStatusText={lastDualStatus}
        onExportZip={async () => {
          setDualBusy('zip');
          try {
            if (job.jobId && job.downloadedImages > 0) {
              const a = document.createElement('a');
              a.href = getYanoljaZipUrl(job.jobId);
              a.download = `${job.hotelFolder || 'yanolja'}.zip`;
              document.body.appendChild(a);
              a.click();
              document.body.removeChild(a);
              setLastDualStatus('Đã bắt đầu tải file .ZIP từ NOL Yanolja.');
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
            const res = await applyYanoljaToRoot({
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
                : 'Không đồng bộ được ảnh NOL Yanolja vào thư mục gốc.',
            );
          } finally {
            setDualBusy(null);
          }
        }}
      />
    </div>
  );
};
