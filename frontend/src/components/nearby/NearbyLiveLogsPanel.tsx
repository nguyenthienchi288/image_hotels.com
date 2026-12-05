import React from 'react';
import { ChevronDown, ChevronUp } from 'lucide-react';
import { NaverMapJobState, NearbyMapProvider } from '../../types';

interface NearbyLiveLogsPanelProps {
  job: NaverMapJobState;
  activeJobProvider: NearbyMapProvider;
  logsExpanded: boolean;
  onToggleLogs: () => void;
  logBoxRef: React.RefObject<HTMLDivElement>;
  progressPercent: number;
}

export const NearbyLiveLogsPanel: React.FC<NearbyLiveLogsPanelProps> = ({
  job,
  activeJobProvider,
  logsExpanded,
  onToggleLogs,
  logBoxRef,
  progressPercent,
}) => {
  if (job.status === 'idle' && job.logs.length === 0) {
    return null;
  }

  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="space-y-0.5">
          <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">
            Nhật ký hoạt động trực tiếp
          </div>
          <div className="text-sm font-semibold text-slate-900">{job.step}</div>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          {job.currentCategoryLabel && (
            <span className="rounded-lg bg-slate-100 px-2.5 py-1 font-medium text-slate-700">
              {job.currentCategoryLabel}
            </span>
          )}
          <span className="rounded-lg bg-blue-50 px-2.5 py-1 font-semibold text-blue-700">
            {job.totalPlacesFound} địa điểm
          </span>
          <span className="rounded-lg bg-emerald-50 px-2.5 py-1 font-semibold text-emerald-700">
            {job.totalPhotosSaved} ảnh .jpg
          </span>
          {((job.pinterestPhotosCount || 0) > 0 ||
            (job.naverPhotosCount || 0) > 0 ||
            (job.googlePhotosCount || 0) > 0) && (
            <span className="rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1 font-semibold text-rose-700">
              Pinterest: {job.pinterestPhotosCount || 0} -{' '}
              {activeJobProvider === 'google' ||
              (job.googlePhotosCount || 0) > 0
                ? `Google Maps: ${job.googlePhotosCount || 0}`
                : `Naver: ${job.naverPhotosCount || 0}`}
            </span>
          )}
          <button
            type="button"
            onClick={onToggleLogs}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 font-medium text-slate-600 hover:bg-slate-100"
          >
            {logsExpanded ? (
              <>
                Thu gọn <ChevronUp className="h-3.5 w-3.5" />
              </>
            ) : (
              <>
                Mở log ({job.logs.length}){' '}
                <ChevronDown className="h-3.5 w-3.5" />
              </>
            )}
          </button>
        </div>
      </div>

      <div className="mt-3 h-2 w-full overflow-hidden rounded-full bg-slate-100">
        <div
          className={`h-full transition-all duration-300 ${
            job.status === 'error'
              ? 'bg-rose-500'
              : job.status === 'completed'
                ? 'bg-emerald-500'
                : 'bg-blue-600'
          }`}
          style={{ width: `${progressPercent}%` }}
        />
      </div>

      {logsExpanded && (
        <div
          ref={logBoxRef}
          className="mt-3 max-h-52 space-y-1 overflow-y-auto rounded-xl border border-slate-200 bg-slate-50 p-3 font-mono text-[11px]"
        >
          {job.logs.length === 0 ? (
            <div className="text-slate-400">Chưa có nhật ký...</div>
          ) : (
            job.logs.map((entry, idx) => (
              <div
                key={`${entry.timestamp}_${idx}`}
                className={
                  entry.level === 'error'
                    ? 'text-rose-600'
                    : entry.level === 'warn'
                      ? 'text-amber-700'
                      : entry.level === 'success'
                        ? 'text-emerald-700'
                        : 'text-slate-700'
                }
              >
                <span className="mr-2 text-slate-400">
                  [{entry.timestamp}]
                </span>
                {entry.message}
              </div>
            ))
          )}
        </div>
      )}
    </section>
  );
};
