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
    <section className="rounded-2xl border border-slate-800 bg-slate-900/80 p-5 shadow-xl">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold text-slate-100">
            Tiến trình quét &amp; Tải ảnh theo từng Tab
          </h2>
          <p className="text-xs text-slate-400">{step}</p>
        </div>

        <div className="flex items-center gap-4 text-sm">
          <span className="rounded-lg bg-slate-800 px-3 py-1 text-slate-200">
            Tabs: <strong>{tabs.length}</strong>
          </span>
          <span className="rounded-lg bg-sky-500/15 px-3 py-1 text-sky-300">
            Đã tải: <strong>{downloadedImages}</strong>/{totalImages}
          </span>
          {failedImages > 0 && (
            <span className="rounded-lg bg-rose-500/15 px-3 py-1 text-rose-300">
              Lỗi: <strong>{failedImages}</strong>
            </span>
          )}
        </div>
      </div>

      {/* Overall progress */}
      <div className="mb-5">
        <div className="mb-1.5 flex justify-between text-xs text-slate-400">
          <span>Tổng tiến độ</span>
          <span className="font-semibold text-slate-200">{overallPercent}%</span>
        </div>
        <div className="h-3 w-full overflow-hidden rounded-full bg-slate-800">
          <div
            className="h-full rounded-full bg-gradient-to-r from-sky-500 to-emerald-500 transition-all duration-300"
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
                className="rounded-xl border border-slate-800 bg-slate-950/70 p-3.5"
              >
                <div className="mb-2 flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5 text-sm font-medium text-slate-100">
                      <Folder className="h-4 w-4 shrink-0 text-amber-400" />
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
                    <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
                  )}
                  {tab.status === 'downloading' && (
                    <Loader2 className="h-4 w-4 shrink-0 animate-spin text-sky-400" />
                  )}
                  {tab.status === 'error' && (
                    <XCircle className="h-4 w-4 shrink-0 text-rose-400" />
                  )}
                </div>

                <div className="mb-1 flex justify-between text-xs text-slate-400">
                  <span>
                    {tab.downloaded}/{tab.total} ảnh
                  </span>
                  <span>{pct}%</span>
                </div>
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-800">
                  <div
                    className={`h-full rounded-full transition-all duration-300 ${
                      tab.status === 'done'
                        ? 'bg-emerald-500'
                        : tab.status === 'error'
                          ? 'bg-rose-500'
                          : 'bg-sky-500'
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
