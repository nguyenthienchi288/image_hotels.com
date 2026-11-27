import React, { useEffect, useRef, useState } from 'react';
import {
  Archive,
  CheckCircle2,
  Chrome,
  FileImage,
  FolderOpen,
  Globe,
  Loader2,
  Pause,
  Play,
  ShieldAlert,
  Sparkles,
  Square,
  Terminal,
} from 'lucide-react';
import {
  controlYanoljaJob,
  createYanoljaSocket,
  DEFAULT_YANOLJA_URL,
  getYanoljaStatus,
  getYanoljaZipUrl,
  openYanoljaFolder,
  startYanoljaJob,
} from '../services/api';
import {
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
  onNotify,
}) => {
  const logBoxRef = useRef<HTMLDivElement | null>(null);

  const [url, setUrl] = useState(DEFAULT_YANOLJA_URL);
  const [preserveOriginal, setPreserveOriginal] = useState(true);
  const [convertToJpg, setConvertToJpg] = useState(false);
  const [keepCountInFolderName, setKeepCountInFolderName] = useState(true);
  const [job, setJob] = useState<YanoljaJobState>(INITIAL_YANOLJA_JOB);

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

  return (
    <div className="space-y-6">
      {/* Control Card */}
      <section className="rounded-2xl border border-rose-500/30 bg-slate-900/80 p-5 shadow-xl">
        <div className="mb-4 flex flex-wrap items-start justify-between gap-3 border-b border-slate-800 pb-4">
          <div>
            <h2 className="flex items-center gap-2 text-base font-bold text-slate-100">
              <Chrome className="h-5 w-5 text-rose-400" />
              Tải Ảnh Gốc Theo Nhóm Từ NOL Yanolja (nol.yanolja.com)
            </h2>
            <p className="mt-1 text-xs text-slate-400">
              Mở cửa sổ Chrome thật vào hộp thoại <code className="text-rose-300">전체 사진</code>, thu thập song song API + cuộn DOM cộng dồn, giải mã URL bản gốc &amp; giữ tên thư mục tiếng Hàn chuẩn NFC.
            </p>
          </div>
          <span className="rounded-lg bg-rose-500/15 px-2.5 py-1 text-xs font-semibold text-rose-300">
            {job.status.toUpperCase()}
          </span>
        </div>

        <form onSubmit={handleStart} className="space-y-4">
          <div className="flex flex-col gap-3 lg:flex-row lg:items-start">
            <div className="flex-1">
              <div className="relative">
                <Globe className="pointer-events-none absolute left-3.5 top-1/2 h-5 w-5 -translate-y-1/2 text-rose-400" />
                <input
                  type="url"
                  required
                  disabled={isBusy}
                  value={url}
                  onChange={(e) => setUrl(e.target.value)}
                  placeholder="Dán link khách sạn NOL Yanolja (#hash-photo-list)..."
                  className="w-full rounded-xl border border-slate-700 bg-slate-950/90 py-3 pl-11 pr-4 text-sm text-slate-100 placeholder-slate-500 focus:border-rose-500 focus:outline-none focus:ring-2 focus:ring-rose-500/30 disabled:opacity-60"
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {!isBusy && (
                <button
                  type="submit"
                  disabled={!url.trim()}
                  className="inline-flex items-center gap-2 rounded-xl bg-gradient-to-r from-rose-500 to-pink-600 px-5 py-3 text-sm font-semibold text-white shadow-lg shadow-rose-500/20 transition hover:from-rose-400 hover:to-pink-500 disabled:opacity-50"
                >
                  <Play className="h-4 w-4 fill-current" />
                  Mở Chrome &amp; Tải Toàn Bộ Ảnh Gốc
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
                  className="inline-flex items-center gap-1.5 rounded-xl border border-amber-500/40 bg-amber-500/15 px-4 py-3 text-sm font-semibold text-amber-200 hover:bg-amber-500/25"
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
                  className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-3 text-sm font-semibold text-white hover:bg-emerald-500"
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
                  className="inline-flex items-center gap-1.5 rounded-xl border border-rose-500/40 bg-rose-500/15 px-4 py-3 text-sm font-semibold text-rose-300 hover:bg-rose-500/25"
                >
                  <Square className="h-4 w-4 fill-current" />
                  Dừng
                </button>
              )}
            </div>
          </div>

          <div className="space-y-2.5 rounded-xl border border-slate-800 bg-slate-950/60 p-3.5 text-xs text-slate-200">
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
                className="h-4 w-4 rounded border-slate-600 bg-slate-950 text-rose-500"
              />
              <span className="font-medium text-emerald-300">
                Tải File Hình Gốc nguyên bản (Không nén / Không giảm chất lượng)
              </span>
            </label>

            <label className="flex cursor-pointer items-center gap-2.5 select-none">
              <input
                type="checkbox"
                disabled={isBusy || preserveOriginal}
                checked={preserveOriginal ? false : convertToJpg}
                onChange={(e) => setConvertToJpg(e.target.checked)}
                className="h-4 w-4 rounded border-slate-600 bg-slate-950 text-sky-500 disabled:opacity-40"
              />
              <span className={preserveOriginal ? 'text-slate-500' : 'text-slate-300'}>
                Chuyển sang .JPG chuẩn nếu file gốc là WebP/PNG (Mặc định tắt để giữ nguyên file gốc)
              </span>
            </label>

            <label className="flex cursor-pointer items-center gap-2.5 select-none">
              <input
                type="checkbox"
                disabled={isBusy}
                checked={keepCountInFolderName}
                onChange={(e) => setKeepCountInFolderName(e.target.checked)}
                className="h-4 w-4 rounded border-slate-600 bg-slate-950 text-rose-500"
              />
              <span>
                Giữ số lượng ảnh <code className="text-rose-300">(N)</code> trong tên thư mục nhóm (VD:{' '}
                <code className="text-slate-300">패밀리 스위트 오션 A +고층 (42)</code>)
              </span>
            </label>
          </div>
        </form>

        {isWaitingVerification && (
          <div className="mt-4 flex flex-col gap-3 rounded-xl border border-amber-500/40 bg-amber-500/10 p-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-center gap-2.5 text-xs text-amber-200">
              <ShieldAlert className="h-5 w-5 shrink-0 text-amber-400" />
              <span>{job.step}</span>
            </div>
            <button
              type="button"
              onClick={() =>
                controlYanoljaJob('continue').catch((e) =>
                  onNotify('error', e.message),
                )
              }
              className="inline-flex shrink-0 items-center gap-1.5 rounded-xl bg-amber-500 px-4 py-2 text-xs font-semibold text-slate-950 hover:bg-amber-400"
            >
              <CheckCircle2 className="h-4 w-4" />
              Tôi đã xác minh xong, chạy tiếp
            </button>
          </div>
        )}

        {job.error && (
          <div className="mt-4 rounded-xl border border-rose-500/40 bg-rose-500/10 px-4 py-2.5 text-xs text-rose-300">
            {job.error}
          </div>
        )}
      </section>

      {/* Progress & Action Bar */}
      {(job.status !== 'idle' || job.groups.length > 0) && (
        <section className="rounded-2xl border border-slate-800 bg-slate-900/80 p-5 shadow-xl space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="text-sm font-bold text-slate-100">
                {job.hotelName ? `Khách sạn: ${job.hotelName}` : 'Tiến trình quét & tải ảnh'}
              </div>
              <div className="mt-0.5 flex items-center gap-2 text-xs text-slate-400">
                {isRunning && <Loader2 className="h-3.5 w-3.5 animate-spin text-rose-400" />}
                <span>{job.step}</span>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 text-xs font-semibold">
              <span className="rounded-lg bg-rose-500/15 px-2.5 py-1 text-rose-300">
                {job.groups.length} nhóm
              </span>
              <span className="rounded-lg bg-emerald-500/15 px-2.5 py-1 text-emerald-300">
                Đã tải: {job.downloadedImages}/{job.totalImages} ảnh
              </span>
              <span className="rounded-lg bg-sky-500/15 px-2.5 py-1 text-sky-300">
                {formatBytes(job.totalBytes)}
              </span>
              {job.failedImages > 0 && (
                <span className="rounded-lg bg-rose-500/20 px-2.5 py-1 text-rose-300">
                  Lỗi: {job.failedImages}
                </span>
              )}
            </div>
          </div>

          <div className="h-2.5 w-full overflow-hidden rounded-full bg-slate-800">
            <div
              className="h-full rounded-full bg-gradient-to-r from-rose-500 to-pink-500 transition-all duration-300"
              style={{ width: `${pct}%` }}
            />
          </div>

          {/* Action buttons after download/completion */}
          {job.hotelFolder && job.downloadedImages > 0 && (
            <div className="flex flex-wrap items-center gap-2.5 border-t border-slate-800 pt-3">
              <button
                type="button"
                onClick={() => openYanoljaFolder(job.jobId)}
                className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-800 px-3.5 py-2 text-xs font-semibold text-slate-100 hover:bg-slate-700"
              >
                <FolderOpen className="h-4 w-4 text-amber-400" />
                Mở thư mục trên máy
              </button>

              <a
                href={getYanoljaZipUrl(job.jobId)}
                className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-emerald-500"
              >
                <Archive className="h-4 w-4" />
                Tải xuống file .ZIP
              </a>

              <button
                type="button"
                onClick={() => onOpenInConverter(job.hotelFolder)}
                className="inline-flex items-center gap-1.5 rounded-xl border border-sky-500/40 bg-sky-500/15 px-3.5 py-2 text-xs font-semibold text-sky-200 hover:bg-sky-500/25"
              >
                <FileImage className="h-4 w-4" />
                Đẩy sang Tab Chuyển đổi .JPG
              </button>

              <button
                type="button"
                onClick={() => onOpenInRenamer(job.hotelFolder)}
                className="inline-flex items-center gap-1.5 rounded-xl border border-violet-500/40 bg-violet-500/15 px-3.5 py-2 text-xs font-semibold text-violet-200 hover:bg-violet-500/25"
              >
                <Sparkles className="h-4 w-4" />
                Đẩy sang Tab Đổi tên _ai.jpg
              </button>
            </div>
          )}

          {/* Group List Table */}
          {job.groups.length > 0 && (
            <div className="max-h-72 overflow-x-auto overflow-y-auto rounded-xl border border-slate-800 bg-slate-950/70">
              <table className="w-full text-left text-xs">
                <thead className="sticky top-0 bg-slate-950 text-[11px] uppercase text-slate-400">
                  <tr>
                    <th className="px-4 py-2.5">STT</th>
                    <th className="px-4 py-2.5">Tên thư mục nhóm</th>
                    <th className="px-4 py-2.5">Số lượng</th>
                    <th className="px-4 py-2.5">Độ phân giải gốc</th>
                    <th className="px-4 py-2.5">Dung lượng</th>
                    <th className="px-4 py-2.5">Trạng thái</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/80 text-slate-200">
                  {job.groups.map((grp, idx) => (
                    <tr key={grp.groupIndex} className="hover:bg-slate-800/40">
                      <td className="px-4 py-2 text-slate-400">{idx + 1}</td>
                      <td className="px-4 py-2 font-semibold text-slate-100">
                        {grp.folderName}
                      </td>
                      <td className="px-4 py-2">
                        <span className="font-semibold text-emerald-300">
                          {grp.downloaded}
                        </span>
                        /{grp.total} ảnh
                        {grp.failed > 0 && (
                          <span className="ml-1 text-rose-400">
                            (lỗi {grp.failed})
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-2 font-mono text-[11px] text-sky-300">
                        {grp.sampleResolution || '—'}
                      </td>
                      <td className="px-4 py-2 text-slate-300">
                        {formatBytes(grp.totalBytes)}
                      </td>
                      <td className="px-4 py-2">
                        <span
                          className={`inline-flex rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                            grp.status === 'done'
                              ? 'bg-emerald-500/20 text-emerald-300'
                              : grp.status === 'downloading'
                                ? 'bg-rose-500/20 text-rose-300'
                                : grp.status === 'error'
                                  ? 'bg-rose-500/30 text-rose-200'
                                  : 'bg-slate-800 text-slate-400'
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

      {/* Console Log */}
      <section className="overflow-hidden rounded-2xl border border-slate-800 bg-slate-900/80 shadow-xl">
        <div className="flex items-center justify-between border-b border-slate-800 px-4 py-3">
          <div className="flex items-center gap-2 text-sm font-semibold text-slate-100">
            <Terminal className="h-4 w-4 text-rose-400" />
            Nhật ký tải ảnh NOL Yanolja
          </div>
          <span className="text-xs text-slate-400">{job.logs.length} dòng</span>
        </div>
        <div
          ref={logBoxRef}
          className="h-56 overflow-y-auto bg-slate-950 p-4 font-mono text-xs leading-relaxed"
        >
          {job.logs.length === 0 ? (
            <div className="text-slate-600">
              Chưa có nhật ký. Hãy dán link khách sạn NOL Yanolja và nhấn Mở Chrome &amp; Tải Toàn Bộ Ảnh Gốc...
            </div>
          ) : (
            job.logs.map((entry, idx) => (
              <div key={idx} className="mb-1.5 break-words">
                <span className="text-slate-500">[{entry.timestamp}]</span>{' '}
                <span
                  className={
                    entry.level === 'success'
                      ? 'text-emerald-400'
                      : entry.level === 'warn'
                        ? 'text-amber-300'
                        : entry.level === 'error'
                          ? 'text-rose-400'
                          : 'text-sky-300'
                  }
                >
                  {entry.message}
                </span>
              </div>
            ))
          )}
        </div>
      </section>
    </div>
  );
};
