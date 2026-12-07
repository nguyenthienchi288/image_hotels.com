import React, { useCallback, useEffect, useState } from 'react';
import {
  CheckCircle2,
  FolderOutput,
  HardDrive,
  Lock,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Trash2,
} from 'lucide-react';
import {
  cleanDownloadsExplicit,
  getStorageStats,
  migrateDownloadsToExternal,
  runStorageCleanup,
  runUltraSlimCleanup,
  updateWorkspaceOutputDir,
} from '../services/api';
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
  const [savingPath, setSavingPath] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [stats, setStats] = useState<StorageStatsResponse | null>(null);
  const [lastResult, setLastResult] = useState<StorageCleanupResult | null>(
    null,
  );
  const [outputDirInput, setOutputDirInput] = useState('');
  const [selectedTargets, setSelectedTargets] = useState<
    Record<StorageCleanupTarget, boolean>
  >({
    chrome_cache: true,
    models_cache: true,
    backups: true,
    temp_files: true,
    sqlite_vacuum: true,
    agoda_cache: false,
  });

  const loadStats = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await getStorageStats();
      setStats(data);
      if (data.workspaceOutput?.workspaceOutputDir) {
        setOutputDirInput(data.workspaceOutput.workspaceOutputDir);
      }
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
        `Đã giải phóng ${formatBytes(res.freedBytes)} (${res.removedFiles.toLocaleString('vi-VN')} tệp). Phiên đăng nhập và ảnh gốc được bảo toàn 100%.`,
      );
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'Không dọn được tệp rác.';
      setError(msg);
      onNotify?.('error', msg);
    } finally {
      setCleaning(false);
    }
  };

  const handleUltraSlimCleanup = async () => {
    setCleaning(true);
    setError(null);
    try {
      const res = await runUltraSlimCleanup();
      setLastResult(res);
      await loadStats();
      onNotify?.(
        'success',
        `Chế độ Siêu Nhẹ hoàn tất: đã giải phóng ${formatBytes(res.freedBytes)} (${res.removedFiles.toLocaleString('vi-VN')} tệp), nén SQLite và bảo toàn 100% phiên đăng nhập.`,
      );
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'Không chạy được Chế độ Siêu Nhẹ.';
      setError(msg);
      onNotify?.('error', msg);
    } finally {
      setCleaning(false);
    }
  };

  const handleSaveOutputDir = async (targetPath: string | null) => {
    setSavingPath(true);
    setError(null);
    try {
      const res = await updateWorkspaceOutputDir(targetPath);
      setOutputDirInput(res.workspaceOutputDir);
      await loadStats();
      onNotify?.(
        'success',
        `Đã chuyển đường dẫn lưu ảnh sang: ${res.workspaceOutputDir}`,
      );
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : 'Không lưu được đường dẫn thư mục tải ảnh.';
      setError(msg);
      onNotify?.('error', msg);
    } finally {
      setSavingPath(false);
    }
  };

  const handleMigrateDownloads = async () => {
    const trimmed = outputDirInput.trim();
    if (!trimmed) return;
    setSavingPath(true);
    setError(null);
    try {
      const res = await migrateDownloadsToExternal(trimmed);
      await loadStats();
      onNotify?.(
        'success',
        `Đã di chuyển ${res.movedFiles.toLocaleString('vi-VN')} tệp (${formatBytes(res.movedBytes)}) sang ${res.targetDir}.`,
      );
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : 'Không di chuyển được ảnh sang thư mục ngoài.';
      setError(msg);
      onNotify?.('error', msg);
    } finally {
      setSavingPath(false);
    }
  };

  const handleCleanDownloadsExplicit = async () => {
    const confirmed = window.confirm(
      'Xác nhận XÓA TOÀN BỘ ảnh đã tải trong thư mục đầu ra hiện tại? Thao tác này không thể hoàn tác.',
    );
    if (!confirmed) return;
    setSavingPath(true);
    setError(null);
    try {
      const res = await cleanDownloadsExplicit();
      await loadStats();
      onNotify?.(
        'success',
        `Đã xóa ${res.removedFiles.toLocaleString('vi-VN')} tệp (${formatBytes(res.freedBytes)}) trong ${res.targetDir}.`,
      );
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : 'Không xóa được thư mục ảnh đã tải.';
      setError(msg);
      onNotify?.('error', msg);
    } finally {
      setSavingPath(false);
    }
  };

  const toggleTarget = (target: StorageCleanupTarget) => {
    setSelectedTargets((prev) => ({ ...prev, [target]: !prev[target] }));
  };

  const downloadsCategory = stats?.categories.find((c) => c.id === 'downloads');
  const downloadsHasFiles = Boolean(downloadsCategory && downloadsCategory.fileCount > 0);
  const busy = loading || cleaning || savingPath;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/70 p-4 backdrop-blur-sm">
      <div className="max-h-[90vh] w-full max-w-3xl overflow-y-auto rounded-3xl border border-slate-700 bg-slate-900 text-slate-100 shadow-2xl">
        <div className="flex items-center justify-between border-b border-slate-800 px-6 py-4">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-2xl bg-slate-800 text-amber-400">
              <HardDrive className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-xl font-bold text-white">
                Dọn rác và Tối ưu dung lượng hệ thống
              </h2>
              <p className="mt-0.5 text-[14px] text-slate-400">
                Kiểm soát dung lượng Chrome Profile, Model AI Offline, SQLite và thư mục lưu ảnh
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="cursor-pointer rounded-xl border border-slate-700 bg-slate-800 px-3.5 py-2 text-[14px] font-semibold text-slate-200 hover:bg-slate-700"
          >
            Đóng
          </button>
        </div>

        <div className="space-y-4 p-6">
          <div className="rounded-2xl border border-emerald-500/30 bg-emerald-500/10 p-4 text-[14px] leading-relaxed text-emerald-200">
            <div className="flex items-center gap-2 font-bold text-emerald-300">
              <ShieldCheck className="h-4 w-4 shrink-0" />
              <span>Cam kết an toàn tuyệt đối khi tối ưu dung lượng:</span>
            </div>
            <ul className="mt-1.5 list-disc space-y-1 pl-5 text-emerald-100/90">
              <li>
                <strong>Giữ nguyên 100% phiên đăng nhập Chrome</strong> (Google
                Flow, Agoda Extranet, Yanolja): không chạm vào Cookies, Login
                Data, Local Storage, IndexedDB hay Preferences.
              </li>
              <li>
                <strong>Không tự động xóa ảnh khách sạn đã tải</strong> trong
                thư mục downloads khi dọn rác hoặc chạy Chế độ Siêu Nhẹ.
              </li>
            </ul>
          </div>

          <button
            type="button"
            disabled={busy}
            onClick={() => void handleUltraSlimCleanup()}
            className="flex w-full cursor-pointer items-center justify-center gap-2 rounded-2xl bg-blue-600 px-5 py-3.5 text-[15px] font-bold text-white shadow hover:bg-blue-500 disabled:cursor-not-allowed disabled:opacity-50"
          >
            <Sparkles className="h-5 w-5 shrink-0" />
            <span>
              {cleaning
                ? 'Đang tối ưu Chế độ Siêu Nhẹ...'
                : 'Chế độ Siêu Nhẹ (Dọn toàn bộ Cache Chrome, Model Offline, Backup & Nén SQLite)'}
            </span>
          </button>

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
                  Đã tối ưu xong:{' '}
                  <strong>{formatBytes(lastResult.freedBytes)}</strong> giải
                  phóng ({lastResult.removedFiles.toLocaleString('vi-VN')} tệp).
                </span>
              </div>
              {lastResult.skippedLockedFiles > 0 && (
                <div className="mt-1 text-amber-300">
                  Lưu ý:{' '}
                  {lastResult.skippedLockedFiles.toLocaleString('vi-VN')} tệp
                  đang được Chrome mở giữ khóa (đóng cửa sổ Chrome làm việc nếu
                  muốn giải phóng triệt để).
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
                    Tổng dung lượng dữ liệu được theo dõi
                  </div>
                  <div className="mt-1 text-3xl font-extrabold text-white tabular-nums">
                    {formatBytes(stats.totalProjectDataBytes)}
                  </div>
                </div>
                <div className="rounded-2xl border border-amber-500/30 bg-amber-500/10 p-4">
                  <div className="text-[14px] font-medium text-amber-200">
                    Dung lượng có thể giải phóng ngay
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
                          : 'border-slate-800/70 bg-slate-950/20 opacity-90'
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
                                Bảo vệ - Không tự động xóa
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

              {stats.workspaceOutput && (
                <div className="space-y-3 rounded-2xl border border-slate-800 bg-slate-950/60 p-4">
                  <div className="flex items-center gap-2 text-base font-bold text-white">
                    <FolderOutput className="h-4 w-4 text-sky-400" />
                    <span>
                      Tách đường dẫn lưu ảnh tải về (WORKSPACE_OUTPUT_DIR)
                    </span>
                  </div>
                  <p className="text-[13px] text-slate-400">
                    Đang lưu tại:{' '}
                    <code className="rounded bg-slate-800 px-1.5 py-0.5 text-slate-200">
                      {stats.workspaceOutput.workspaceOutputDir}
                    </code>{' '}
                    ({stats.workspaceOutput.isExternal ? 'Thư mục ngoài dự án' : 'Bên trong dự án'})
                  </p>

                  {stats.workspaceOutput.downloadsSubfolders.length > 0 && (
                    <div className="rounded-xl border border-slate-800/80 bg-slate-900/70 p-3">
                      <div className="mb-1.5 text-[13px] font-semibold text-slate-300">
                        Chi tiết thư mục hiện có trong đầu ra tải ảnh:
                      </div>
                      <div className="max-h-32 space-y-1 overflow-y-auto text-[13px]">
                        {stats.workspaceOutput.downloadsSubfolders.map((sub) => (
                          <div
                            key={sub.name}
                            className="flex items-center justify-between text-slate-300"
                          >
                            <span className="truncate font-mono">{sub.name}</span>
                            <span className="shrink-0 tabular-nums text-slate-400">
                              {formatBytes(sub.sizeBytes)} ({sub.fileCount} tệp)
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => setOutputDirInput('C:\\HotelsSuite_Downloads')}
                      className="cursor-pointer rounded-xl border border-slate-700 bg-slate-800 px-3 py-1.5 text-[13px] text-slate-200 hover:bg-slate-700"
                    >
                      C:\HotelsSuite_Downloads
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => setOutputDirInput('D:\\HotelsSuite_Downloads')}
                      className="cursor-pointer rounded-xl border border-slate-700 bg-slate-800 px-3 py-1.5 text-[13px] text-slate-200 hover:bg-slate-700"
                    >
                      D:\HotelsSuite_Downloads
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleSaveOutputDir(null)}
                      className="cursor-pointer rounded-xl border border-slate-700 bg-slate-800 px-3 py-1.5 text-[13px] text-slate-300 hover:bg-slate-700"
                    >
                      Khôi phục mặc định dự án
                    </button>
                  </div>

                  <div className="flex flex-col gap-2 sm:flex-row">
                    <input
                      type="text"
                      value={outputDirInput}
                      onChange={(e) => setOutputDirInput(e.target.value)}
                      placeholder="Nhập đường dẫn tuyệt đối (VD: C:\HotelsSuite_Downloads)"
                      className="h-10 flex-1 rounded-xl border border-slate-700 bg-slate-900 px-3 text-[14px] text-white outline-none focus:border-blue-500"
                    />
                    <button
                      type="button"
                      disabled={busy || !outputDirInput.trim()}
                      onClick={() => void handleSaveOutputDir(outputDirInput)}
                      className="h-10 cursor-pointer rounded-xl bg-slate-700 px-4 text-[13px] font-semibold text-white hover:bg-slate-600 disabled:opacity-50"
                    >
                      Lưu đường dẫn
                    </button>
                  </div>

                  <div className="flex flex-wrap gap-2 pt-1">
                    <button
                      type="button"
                      disabled={busy || !outputDirInput.trim()}
                      onClick={() => void handleMigrateDownloads()}
                      className="cursor-pointer rounded-xl border border-sky-500/40 bg-sky-500/15 px-3.5 py-2 text-[13px] font-semibold text-sky-200 hover:bg-sky-500/25 disabled:opacity-50"
                    >
                      Di chuyển ảnh sang thư mục ngoài
                    </button>
                    <button
                      type="button"
                      disabled={busy || !downloadsHasFiles}
                      onClick={() => void handleCleanDownloadsExplicit()}
                      className="cursor-pointer rounded-xl border border-rose-500/40 bg-rose-500/15 px-3.5 py-2 text-[13px] font-semibold text-rose-200 hover:bg-rose-500/25 disabled:opacity-50"
                    >
                      Dọn sạch ảnh trong downloads
                    </button>
                  </div>
                </div>
              )}
            </>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-800 px-6 py-4">
          <button
            type="button"
            disabled={busy}
            onClick={() => void loadStats()}
            className="inline-flex h-11 cursor-pointer items-center gap-2 rounded-2xl border border-slate-700 bg-slate-800 px-4 text-[14px] font-semibold text-slate-200 hover:bg-slate-700 disabled:opacity-50"
          >
            <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
            {loading ? 'Đang quét...' : 'Quét lại dung lượng'}
          </button>
          <button
            type="button"
            disabled={busy || chosenList.length === 0}
            onClick={() => void handleCleanup()}
            className="inline-flex h-11 cursor-pointer items-center gap-2 rounded-2xl bg-amber-600 px-5 text-[14px] font-bold text-white shadow hover:bg-amber-500 disabled:cursor-not-allowed disabled:opacity-50"
          >
            <Trash2 className="h-4 w-4" />
            {cleaning ? 'Đang dọn rác...' : 'Dọn các mục đã chọn'}
          </button>
        </div>
      </div>
    </div>
  );
};
