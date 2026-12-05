import React, { useEffect, useMemo, useState } from 'react';
import {
  Check,
  Clock,
  Copy,
  History,
  RefreshCw,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import {
  clearActivityLogs,
  deleteActivityLog,
  getActivityLogs,
} from '../services/api';
import {
  ActivityLogEntry,
  ActivityStatus,
  ActivityStepKey,
  ToastMessage,
} from '../types';

interface ActivityHistoryDrawerProps {
  onClose: () => void;
  onNotify: (type: ToastMessage['type'], message: string) => void;
}

type FilterStep = 'all' | ActivityStepKey;

const STEP_FILTERS: Array<{ id: FilterStep; label: string }> = [
  { id: 'all', label: 'Tất cả' },
  { id: 'step1', label: 'Tải ảnh' },
  { id: 'step2', label: 'Chuẩn hóa & Phân loại' },
  { id: 'step3', label: 'Google Flow' },
  { id: 'naver-map', label: 'Bản đồ Xung quanh' },
  { id: 'agoda-sorter', label: 'Agoda Sorter' },
];

const STEP_BADGES: Record<
  ActivityStepKey,
  { label: string; className: string }
> = {
  step1: {
    label: 'Bước 1 • Tải ảnh',
    className: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  },
  step2: {
    label: 'Bước 2 • Chuẩn hóa',
    className: 'bg-sky-50 text-sky-700 border-sky-200',
  },
  step3: {
    label: 'Bước 3 • Google Flow',
    className: 'bg-violet-50 text-violet-700 border-violet-200',
  },
  'naver-map': {
    label: 'Bản đồ Xung quanh',
    className: 'bg-amber-50 text-amber-700 border-amber-200',
  },
  'agoda-sorter': {
    label: 'Agoda Sorter',
    className: 'bg-rose-50 text-rose-700 border-rose-200',
  },
};

const STATUS_BADGES: Record<
  ActivityStatus,
  { label: string; className: string }
> = {
  success: {
    label: 'Hoàn tất',
    className: 'bg-emerald-100 text-emerald-800',
  },
  stopped: {
    label: 'Đã dừng',
    className: 'bg-amber-100 text-amber-800',
  },
  error: {
    label: 'Lỗi',
    className: 'bg-rose-100 text-rose-800',
  },
};

export const ActivityHistoryDrawer: React.FC<ActivityHistoryDrawerProps> = ({
  onClose,
  onNotify,
}) => {
  const [entries, setEntries] = useState<ActivityLogEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [activeFilter, setActiveFilter] = useState<FilterStep>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [confirmClearAll, setConfirmClearAll] = useState(false);
  const [clearing, setClearing] = useState(false);

  const loadLogs = async () => {
    setLoading(true);
    try {
      const list = await getActivityLogs();
      setEntries(list);
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'Không tải được nhật ký';
      onNotify('error', msg);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadLogs();
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const counts = useMemo(() => {
    const map: Record<FilterStep, number> = {
      all: entries.length,
      step1: 0,
      step2: 0,
      step3: 0,
      'naver-map': 0,
      'agoda-sorter': 0,
    };
    for (const item of entries) {
      if (map[item.step] !== undefined) {
        map[item.step] += 1;
      }
    }
    return map;
  }, [entries]);

  const filteredEntries = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return entries.filter((entry) => {
      if (activeFilter !== 'all' && entry.step !== activeFilter) {
        return false;
      }
      if (!q) return true;
      return (
        entry.toolName.toLowerCase().includes(q) ||
        entry.targetName.toLowerCase().includes(q) ||
        entry.inputSummary.toLowerCase().includes(q) ||
        entry.outputDir.toLowerCase().includes(q) ||
        entry.statsText.toLowerCase().includes(q)
      );
    });
  }, [entries, activeFilter, searchQuery]);

  const handleCopyPath = async (entry: ActivityLogEntry) => {
    if (!entry.outputDir) return;
    try {
      await navigator.clipboard.writeText(entry.outputDir);
      setCopiedId(entry.id);
      onNotify('success', 'Đã sao chép đường dẫn đầu ra');
      setTimeout(() => {
        setCopiedId((prev) => (prev === entry.id ? null : prev));
      }, 1500);
    } catch {
      onNotify('error', 'Không thể sao chép vào clipboard');
    }
  };

  const handleDeleteOne = async (id: string) => {
    try {
      await deleteActivityLog(id);
      setEntries((prev) => prev.filter((item) => item.id !== id));
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'Không thể xóa mục nhật ký';
      onNotify('error', msg);
    }
  };

  const handleClearAll = async () => {
    setClearing(true);
    try {
      await clearActivityLogs();
      setEntries([]);
      setConfirmClearAll(false);
      onNotify('success', 'Đã xóa toàn bộ nhật ký sử dụng');
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'Không thể xóa toàn bộ nhật ký';
      onNotify('error', msg);
    } finally {
      setClearing(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-slate-900/40 backdrop-blur-[1px]"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="Nhật ký sử dụng"
    >
      <div
        className="w-full max-w-xl h-full bg-white shadow-2xl border-l border-slate-200 flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Drawer Header */}
        <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-3 bg-slate-50/80">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-lg bg-slate-900 text-white flex items-center justify-center shrink-0">
              <History className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h2 className="text-base font-bold text-slate-900 truncate">
                Nhật ký sử dụng (Activity History)
              </h2>
              <p className="text-xs text-slate-500">
                Lưu tối đa 200 phiên gần nhất • Tải nhẹ khi mở
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => void loadLogs()}
              disabled={loading}
              title="Làm mới nhật ký"
              className="p-2 rounded-lg text-slate-600 hover:text-slate-900 hover:bg-slate-200/70 transition-colors cursor-pointer disabled:opacity-50"
            >
              <RefreshCw
                className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`}
              />
            </button>
            <button
              type="button"
              onClick={onClose}
              title="Đóng (Esc)"
              className="p-2 rounded-lg text-slate-500 hover:text-slate-900 hover:bg-slate-200/70 transition-colors cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Filters + Search */}
        <div className="px-5 py-3 border-b border-slate-200 space-y-2.5 bg-white">
          <div className="flex flex-wrap gap-1.5">
            {STEP_FILTERS.map((filter) => {
              const active = activeFilter === filter.id;
              return (
                <button
                  key={filter.id}
                  type="button"
                  onClick={() => setActiveFilter(filter.id)}
                  className={`px-2.5 py-1 rounded-full text-xs font-medium border transition-colors cursor-pointer flex items-center gap-1.5 ${
                    active
                      ? 'bg-slate-900 text-white border-slate-900'
                      : 'bg-slate-50 text-slate-600 border-slate-200 hover:bg-slate-100'
                  }`}
                >
                  <span>{filter.label}</span>
                  <span
                    className={`px-1.5 py-0.2 rounded-full text-[10px] ${
                      active
                        ? 'bg-white/20 text-white'
                        : 'bg-slate-200/80 text-slate-700'
                    }`}
                  >
                    {counts[filter.id]}
                  </span>
                </button>
              );
            })}
          </div>

          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Tìm nhanh theo tên khách sạn, công cụ, thư mục..."
              className="w-full pl-8 pr-8 py-1.5 text-xs border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-slate-900/15 focus:border-slate-400"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>

        {/* Entries List */}
        <div className="flex-1 overflow-y-auto px-5 py-3 space-y-2.5 bg-slate-50/40">
          {loading && entries.length === 0 ? (
            <div className="py-16 text-center text-xs text-slate-500">
              Đang tải nhật ký sử dụng...
            </div>
          ) : filteredEntries.length === 0 ? (
            <div className="py-16 text-center space-y-1.5">
              <Clock className="w-8 h-8 text-slate-300 mx-auto" />
              <p className="text-sm font-medium text-slate-600">
                {entries.length === 0
                  ? 'Chưa có lịch sử hoạt động nào'
                  : 'Không có mục nào khớp bộ lọc'}
              </p>
              <p className="text-xs text-slate-400">
                Các lần tải ảnh, chuẩn hóa, Google Flow và Naver Map sẽ tự động
                được ghi nhận tại đây.
              </p>
            </div>
          ) : (
            filteredEntries.map((entry) => {
              const stepBadge = STEP_BADGES[entry.step] ?? STEP_BADGES.step2;
              const statusBadge =
                STATUS_BADGES[entry.status] ?? STATUS_BADGES.success;
              const isCopied = copiedId === entry.id;

              return (
                <div
                  key={entry.id}
                  className="bg-white border border-slate-200 rounded-xl p-3.5 shadow-xs hover:border-slate-300 transition-colors"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                      <span
                        className={`px-2 py-0.5 rounded-full text-[11px] font-semibold border ${stepBadge.className}`}
                      >
                        {stepBadge.label}
                      </span>
                      <span
                        className={`px-2 py-0.5 rounded-full text-[11px] font-semibold ${statusBadge.className}`}
                      >
                        {statusBadge.label}
                      </span>
                      <span className="text-[11px] text-slate-400">
                        {new Date(entry.createdAt).toLocaleString('vi-VN')}
                      </span>
                      {entry.durationSec > 0 && (
                        <span className="text-[11px] text-slate-400">
                          • {entry.durationSec}s
                        </span>
                      )}
                    </div>

                    <button
                      type="button"
                      onClick={() => void handleDeleteOne(entry.id)}
                      title="Xóa mục này"
                      className="p-1 rounded-md text-slate-400 hover:text-rose-600 hover:bg-rose-50 transition-colors shrink-0 cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>

                  <div className="mt-2 space-y-1">
                    <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                      <span className="text-xs font-bold text-slate-800">
                        {entry.toolName}
                      </span>
                      {entry.targetName && (
                        <span className="text-xs font-medium text-slate-600 truncate">
                          — {entry.targetName}
                        </span>
                      )}
                    </div>

                    {entry.statsText && (
                      <p className="text-xs text-slate-700 font-medium">
                        {entry.statsText}
                      </p>
                    )}

                    {entry.inputSummary && (
                      <p className="text-[11px] text-slate-500 break-all">
                        Đầu vào: {entry.inputSummary}
                      </p>
                    )}

                    {entry.outputDir && (
                      <div className="mt-1.5 flex items-center justify-between gap-2 bg-slate-50 border border-slate-200/80 rounded-lg px-2.5 py-1.5">
                        <span
                          className="text-[11px] font-mono text-slate-600 truncate"
                          title={entry.outputDir}
                        >
                          {entry.outputDir}
                        </span>
                        <button
                          type="button"
                          onClick={() => void handleCopyPath(entry)}
                          className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-semibold bg-white border border-slate-200 text-slate-700 hover:bg-slate-100 shrink-0 cursor-pointer"
                        >
                          {isCopied ? (
                            <>
                              <Check className="w-3 h-3 text-emerald-600" />
                              Đã chép
                            </>
                          ) : (
                            <>
                              <Copy className="w-3 h-3" />
                              Copy đường dẫn
                            </>
                          )}
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>

        {/* Footer */}
        <div className="px-5 py-3 border-t border-slate-200 bg-white flex items-center justify-between gap-3">
          <span className="text-xs text-slate-500">
            Hiển thị {filteredEntries.length} / {entries.length} mục
          </span>

          {entries.length > 0 && (
            <div className="flex items-center gap-2">
              {confirmClearAll ? (
                <>
                  <span className="text-xs text-rose-600 font-medium">
                    Xác nhận xóa hết?
                  </span>
                  <button
                    type="button"
                    onClick={() => void handleClearAll()}
                    disabled={clearing}
                    className="px-2.5 py-1 rounded-lg text-xs font-semibold bg-rose-600 text-white hover:bg-rose-700 cursor-pointer disabled:opacity-50"
                  >
                    {clearing ? 'Đang xóa...' : 'Xóa hết'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmClearAll(false)}
                    disabled={clearing}
                    className="px-2.5 py-1 rounded-lg text-xs font-medium bg-slate-100 text-slate-700 hover:bg-slate-200 cursor-pointer"
                  >
                    Hủy
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmClearAll(true)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold text-rose-600 bg-rose-50 hover:bg-rose-100 border border-rose-200 transition-colors cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  Xóa toàn bộ nhật ký
                </button>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
