import React from 'react';
import { CheckCircle2, Folder, Loader2, XCircle } from 'lucide-react';
import { TabProgress } from '../types';

interface ProgressPanelProps {
  status: string;
  step: string;
  tabs: TabProgress[];
  totalImages: number;
  downloadedImages: number;
  failedImages: number;
}

export const ProgressPanel: React.FC<ProgressPanelProps> = ({
  status,
  step,
  tabs,
  totalImages,
  downloadedImages,
  failedImages,
}) => {
  if (tabs.length === 0 && status === 'idle') return null;

  const processed = downloadedImages + failedImages;
  const overallPercent =
    totalImages > 0 ? Math.min(100, Math.round((processed / totalImages) * 100)) : 0;

  return (
    <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-bold text-slate-900">
            Tiến trình quét &amp; Tải ảnh theo nhóm
          </h2>
          <p className="text-xs text-slate-500">{step}</p>
        </div>

        <div className="flex items-center gap-2 text-xs font-semibold">
          <span className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-1 text-slate-700">
            Tabs: <strong>{tabs.length}</strong>
          </span>
          <span className="rounded-lg border border-blue-200 bg-blue-50 px-3 py-1 text-blue-700">
            Đã tải: <strong>{downloadedImages}</strong>/{totalImages}
          </span>
          {failedImages > 0 && (
            <span className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-1 text-rose-700">
              Lỗi: <strong>{failedImages}</strong>
            </span>
          )}
        </div>
      </div>

      {/* Overall progress */}
      <div className="mb-5">
        <div className="mb-1.5 flex justify-between text-xs text-slate-500">
          <span>Tổng tiến độ</span>
          <span className="font-semibold text-slate-900">{overallPercent}%</span>
        </div>
        <div className="h-2.5 w-full overflow-hidden rounded-full bg-slate-100">
          <div
            className="h-full rounded-full bg-blue-600 transition-all duration-300"
            style={{ width: `${overallPercent}%` }}
          />
        </div>
      </div>

      {/* Per-tab progress grid */}
      {tabs.length > 0 && (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {tabs.map((tab) => {
            const doneCount = tab.downloaded + tab.failed;
            const pct =
              tab.total > 0
                ? Math.min(100, Math.round((doneCount / tab.total) * 100))
                : 0;

            return (
              <div
                key={tab.folderName}
                className="rounded-xl border border-slate-200 bg-slate-50 p-3.5"
              >
                <div className="mb-2 flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5 text-sm font-medium text-slate-900">
                      <Folder className="h-4 w-4 shrink-0 text-amber-500" />
                      <span className="truncate" title={tab.categoryName}>
                        {tab.categoryName}
                      </span>
                    </div>
                    <p
                      className="mt-0.5 truncate text-[11px] text-slate-500"
                      title={tab.folderName}
                    >
                      /{tab.folderName}
                    </p>
                  </div>

                  {tab.status === 'done' && (
                    <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />
                  )}
                  {tab.status === 'downloading' && (
                    <Loader2 className="h-4 w-4 shrink-0 animate-spin text-blue-600" />
                  )}
                  {tab.status === 'error' && (
                    <XCircle className="h-4 w-4 shrink-0 text-rose-600" />
                  )}
                </div>

                <div className="mb-1 flex justify-between text-xs text-slate-500">
                  <span>
                    {tab.downloaded}/{tab.total} ảnh
                  </span>
                  <span>{pct}%</span>
                </div>
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-200">
                  <div
                    className={`h-full rounded-full transition-all duration-300 ${
                      tab.status === 'done'
                        ? 'bg-emerald-500'
                        : tab.status === 'error'
                          ? 'bg-rose-500'
                          : 'bg-blue-600'
                    }`}
                    style={{ width: `${pct}%` }}
                  />
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
};
