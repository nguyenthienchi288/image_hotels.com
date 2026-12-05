import React from 'react';

interface ListPaginationBarProps {
  shownCount: number;
  totalCount: number;
  step?: number;
  itemLabel?: string;
  onShowMore: () => void;
  onShowAll?: () => void;
  onCollapse?: () => void;
  variant?: 'light' | 'dark';
  className?: string;
}

export const ListPaginationBar: React.FC<ListPaginationBarProps> = ({
  shownCount,
  totalCount,
  step = 60,
  itemLabel = 'mục',
  onShowMore,
  onShowAll,
  onCollapse,
  variant = 'light',
  className = '',
}) => {
  if (totalCount <= step && shownCount >= totalCount) {
    return null;
  }

  const remaining = Math.max(0, totalCount - shownCount);
  const nextBatch = Math.min(step, remaining);
  const isDark = variant === 'dark';

  return (
    <div
      className={`mt-4 flex flex-wrap items-center justify-between gap-3 rounded-2xl border px-4 py-3 text-[14px] ${
        isDark
          ? 'border-slate-700/70 bg-slate-900/70 text-slate-300'
          : 'border-slate-200 bg-slate-50 text-slate-600'
      } ${className}`}
    >
      <div>
        Đang hiển thị{' '}
        <span
          className={`font-semibold ${isDark ? 'text-white' : 'text-slate-900'}`}
        >
          {Math.min(shownCount, totalCount).toLocaleString('vi-VN')}
        </span>{' '}
        /{' '}
        <span
          className={`font-semibold ${isDark ? 'text-slate-200' : 'text-slate-800'}`}
        >
          {totalCount.toLocaleString('vi-VN')}
        </span>{' '}
        {itemLabel}
        {remaining > 0 && (
          <span
            className={`ml-2 ${isDark ? 'text-slate-400' : 'text-slate-500'}`}
          >
            (Còn {remaining.toLocaleString('vi-VN')} {itemLabel} chưa render để
            giữ UI mượt)
          </span>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {remaining > 0 && (
          <>
            <button
              type="button"
              onClick={onShowMore}
              className="rounded-lg bg-indigo-600 px-3 py-1.5 font-medium text-white transition hover:bg-indigo-500 cursor-pointer"
            >
              + Xem thêm {nextBatch} {itemLabel}
            </button>
            {onShowAll && remaining > nextBatch && (
              <button
                type="button"
                onClick={onShowAll}
                className={`rounded-lg border px-3 py-1.5 font-medium transition cursor-pointer ${
                  isDark
                    ? 'border-slate-600 bg-slate-800 text-slate-200 hover:bg-slate-700'
                    : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-100'
                }`}
              >
                Hiện tất cả ({totalCount.toLocaleString('vi-VN')})
              </button>
            )}
          </>
        )}
        {onCollapse && shownCount > step && (
          <button
            type="button"
            onClick={onCollapse}
            className={`rounded-lg border px-3 py-1.5 font-medium transition cursor-pointer ${
              isDark
                ? 'border-slate-700 bg-slate-800/70 text-slate-300 hover:bg-slate-700'
                : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-100'
            }`}
          >
            Thu gọn về {step}
          </button>
        )}
      </div>
    </div>
  );
};
