import React, { useCallback, useEffect, useState } from 'react';
import { CheckCircle2, HardDrive, Lock, RefreshCw, ShieldCheck, Trash2 } from 'lucide-react';
import { getStorageStats, runStorageCleanup } from '../services/api';
import {
  StorageCleanupResult,
  StorageCleanupTarget,
  StorageStatsResponse,
} from '../types';

interface StorageCleanupModalProps {
  open: boolean;
  onClose: () => void;
  onNotify?: (type: 'success' | 'error' | 'info', message: string) => void;
}

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let idx = 0;
  let val = bytes;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx += 1;
  }
  return `${val >= 100 || idx === 0 ? val.toFixed(0) : val.toFixed(2)} ${units[idx]}`;
}

export const StorageCleanupModal: React.FC<StorageCleanupModalProps> = ({
  open,
  onClose,
  onNotify,
}) => {
  const [loading, setLoading] = useState(false);
  const [cleaning, setCleaning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [stats, setStats] = useState<StorageStatsResponse | null>(null);
  const [lastResult, setLastResult] = useState<StorageCleanupResult | null>(
    null,
  );
  const [selectedTargets, setSelectedTargets] = useState<
    Record<StorageCleanupTarget, boolean>
  >({
    chrome_cache: true,
    temp_files: true,
    agoda_cache: false,
  });

  const loadStats = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await getStorageStats();
      setStats(data);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Không quét được dung lượng dự án.',
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (open) {
      setLastResult(null);
      void loadStats();
    }
  }, [open, loadStats]);

  if (!open) return null;

  const chosenList = (
    Object.keys(selectedTargets) as StorageCleanupTarget[]
  ).filter((k) => selectedTargets[k]);

  const handleCleanup = async () => {
    if (chosenList.length === 0) return;
    setCleaning(true);
    setError(null);
    try {
      const res = await runStorageCleanup(chosenList);
      setLastResult(res);
      await loadStats();
      onNotify?.(
        'success',
        `Đã giải phóng ${formatBytes(res.freedBytes)} (${res.removedFiles.toLocaleString('vi-VN')} file rác). Phiên đăng nhập & ảnh gốc được bảo toàn 100%.`,
      );
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'Không dọn được file rác.';
      setError(msg);
      onNotify?.('error', msg);
    } finally {
      setCleaning(false);
    }
  };

  const toggleTarget = (target: StorageCleanupTarget) => {
    setSelectedTargets((prev) => ({ ...prev, [target]: !prev[target] }));
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/70 p-4 backdrop-blur-sm">
      <div className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-3xl border border-slate-700 bg-slate-900 text-slate-100 shadow-2xl">
        <div className="flex items-center justify-between border-b border-slate-800 px-6 py-4">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-2xl bg-slate-800 text-amber-400">
              <HardDrive className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-xl font-bold text-white">
                Dọn rác &amp; Giải phóng dung lượng an toàn
              </h2>
              <p className="mt-0.5 text-[14px] text-slate-400">
                Kiểm tra dung lượng thư mục dữ liệu, Cache Chrome và tệp tạm
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl border border-slate-700 bg-slate-800 px-3.5 py-2 text-[14px] font-semibold text-slate-200 hover:bg-slate-700 cursor-pointer"
          >
            Đóng
          </button>
        </div>

        <div className="space-y-4 p-6">
          <div className="rounded-2xl border border-emerald-500/30 bg-emerald-500/10 p-4 text-[14px] leading-relaxed text-emerald-200">
            <div className="flex items-center gap-2 font-bold text-emerald-300">
              <ShieldCheck className="h-4 w-4 shrink-0" />
              <span>Cam kết an toàn tuyệt đối khi dọn rác:</span>
            </div>
            <ul className="mt-1.5 list-disc space-y-1 pl-5 text-emerald-100/90">
              <li>
                <strong>Giữ nguyên 100% phiên đăng nhập Chrome</strong> (Google
                Flow, Agoda Extranet, Yanolja): không động vào Cookies, Login
                Data, Local Storage, IndexedDB hay Preferences.
              </li>
              <li>
                <strong>Không xóa ảnh đã tải</strong> trong thư mục đã lưu và{' '}
                <strong>không xóa mô hình AI</strong> đã cài đặt cục bộ.
              </li>
            </ul>
          </div>

          {error && (
            <div className="rounded-2xl border border-rose-500/40 bg-rose-500/10 px-4 py-3 text-[14px] text-rose-200">
              {error}
            </div>
          )}

          {lastResult && (
            <div className="rounded-2xl border border-sky-500/40 bg-sky-500/10 px-4 py-3 text-[14px] text-sky-100">
              <div className="flex items-center gap-2">
                <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
                <span>
                  Đã dọn xong: <strong>{formatBytes(lastResult.freedBytes)}</strong> giải phóng (
                  {lastResult.removedFiles.toLocaleString('vi-VN')} tệp).
                </span>
              </div>
              {lastResult.skippedLockedFiles > 0 && (
                <div className="mt-1 text-amber-300">
                  Lưu ý:{' '}
                  {lastResult.skippedLockedFiles.toLocaleString('vi-VN')} tệp
                  đang bị khóa bởi Chrome đang mở (đóng Chrome nếu muốn dọn
                  triệt để Cache trình duyệt).
                </div>
              )}
            </div>
          )}

          {loading && !stats ? (
            <div className="py-10 text-center text-base text-slate-400">
              Đang quét dung lượng ổ cứng...
            </div>
          ) : stats ? (
            <>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="rounded-2xl border border-slate-800 bg-slate-950/60 p-4">
                  <div className="text-[14px] font-medium text-slate-400">
                    Tổng dung lượng dữ liệu
                  </div>
                  <div className="mt-1 text-3xl font-extrabold text-white tabular-nums">
                    {formatBytes(stats.totalProjectDataBytes)}
                  </div>
                </div>
                <div className="rounded-2xl border border-amber-500/30 bg-amber-500/10 p-4">
                  <div className="text-[14px] font-medium text-amber-200">
                    Dung lượng rác có thể dọn ngay
                  </div>
                  <div className="mt-1 text-3xl font-extrabold text-amber-300 tabular-nums">
                    {formatBytes(stats.totalCleanableBytes)}
                  </div>
                  <div className="mt-0.5 text-[13px] text-amber-200/80 tabular-nums">
                    {stats.totalCleanableFiles.toLocaleString('vi-VN')} tệp
                  </div>
                </div>
              </div>

              <div className="space-y-3">
                {stats.categories.map((cat) => {
                  const targetKey = cat.targetKey;
                  const isToggleable = Boolean(cat.cleanable && targetKey);
                  const checked =
                    isToggleable && targetKey
                      ? Boolean(selectedTargets[targetKey])
                      : false;

                  return (
                    <label
                      key={cat.id}
                      className={`flex items-start justify-between gap-3 rounded-2xl border p-4 transition ${
                        isToggleable
                          ? checked
                            ? 'cursor-pointer border-blue-500/60 bg-blue-500/10'
                            : 'cursor-pointer border-slate-800 bg-slate-950/40 hover:border-slate-700'
                          : 'border-slate-800/70 bg-slate-950/20 opacity-85'
                      }`}
                    >
                      <div className="flex items-start gap-3">
                        {isToggleable && targetKey ? (
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleTarget(targetKey)}
                            className="mt-1 h-4 w-4 accent-blue-500"
                          />
                        ) : (
                          <span className="mt-0.5 text-slate-400" title="Được bảo vệ">
                            <Lock className="h-4 w-4" />
                          </span>
                        )}
                        <div>
                          <div className="flex flex-wrap items-center gap-2 text-base font-bold text-white">
                            <span>{cat.label}</span>
                            {!isToggleable && (
                              <span className="rounded-full bg-slate-800 px-2.5 py-0.5 text-[12px] font-semibold text-emerald-300">
                                Bảo vệ — Không xóa
                              </span>
                            )}
                          </div>
                          <p className="mt-0.5 text-[14px] text-slate-400">
                            {cat.description}
                          </p>
                        </div>
                      </div>
                      <div className="shrink-0 text-right">
                        <div className="text-base font-bold text-slate-100 tabular-nums">
                          {formatBytes(cat.sizeBytes)}
                        </div>
                        <div className="text-[13px] text-slate-400 tabular-nums">
                          {cat.fileCount.toLocaleString('vi-VN')} tệp
                        </div>
                      </div>
                    </label>
                  );
                })}
              </div>
            </>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-800 px-6 py-4">
          <button
            type="button"
            disabled={loading || cleaning}
            onClick={() => void loadStats()}
            className="inline-flex h-11 items-center gap-2 rounded-2xl border border-slate-700 bg-slate-800 px-4 text-[14px] font-semibold text-slate-200 hover:bg-slate-700 disabled:opacity-50 cursor-pointer"
          >
            <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
            {loading ? 'Đang quét...' : 'Quét lại dung lượng'}
          </button>
          <button
            type="button"
            disabled={cleaning || loading || chosenList.length === 0}
            onClick={() => void handleCleanup()}
            className="inline-flex h-11 items-center gap-2 rounded-2xl bg-amber-600 px-5 text-[14px] font-bold text-white shadow hover:bg-amber-500 disabled:cursor-not-allowed disabled:opacity-50 cursor-pointer"
          >
            <Trash2 className="h-4 w-4" />
            {cleaning ? 'Đang dọn rác...' : 'Dọn các mục đã chọn'}
          </button>
        </div>
      </div>
    </div>
  );
};
