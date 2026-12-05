import React from 'react';
import { ChevronDown, ChevronUp } from 'lucide-react';
import { NaverMapJobState, NearbyMapProvider } from '../../types';
import { stripEmojis } from '../bento/BentoPrimitives';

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
    <section className="bento-card-compact">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <div className="text-[13px] font-bold uppercase tracking-wider text-slate-400">
            Nhật ký hoạt động trực tiếp
          </div>
          <div className="text-base font-bold text-slate-900 break-words">
            {stripEmojis(job.step || '')}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-[14px]">
          {job.currentCategoryLabel && (
            <span className="rounded-xl bg-slate-100 px-3 py-1.5 font-semibold text-slate-700">
              {stripEmojis(job.currentCategoryLabel)}
            </span>
          )}
          <span className="rounded-xl bg-blue-50 px-3 py-1.5 font-bold text-blue-700 tabular-nums">
            {job.totalPlacesFound} địa điểm
          </span>
          <span className="rounded-xl bg-emerald-50 px-3 py-1.5 font-bold text-emerald-700 tabular-nums">
            {job.totalPhotosSaved} ảnh .jpg
          </span>
          {((job.pinterestPhotosCount || 0) > 0 ||
            (job.naverPhotosCount || 0) > 0 ||
            (job.googlePhotosCount || 0) > 0) && (
            <span className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-1.5 font-semibold text-rose-700 tabular-nums">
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
            className="inline-flex h-10 items-center gap-1.5 rounded-xl border border-slate-200 bg-slate-50 px-3.5 text-[14px] font-semibold text-slate-700 transition hover:bg-slate-100"
          >
            {logsExpanded ? (
              <>
                Thu gọn <ChevronUp className="h-4 w-4" />
              </>
            ) : (
              <>
                Mở nhật ký ({job.logs.length}){' '}
                <ChevronDown className="h-4 w-4" />
              </>
            )}
          </button>
        </div>
      </div>

      <div className="mt-4 h-2.5 w-full overflow-hidden rounded-full bg-slate-100">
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
          className="mt-4 max-h-56 space-y-1.5 overflow-y-auto rounded-2xl border border-slate-200 bg-slate-50 p-4 font-mono text-[13px]"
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
                {stripEmojis(entry.message || '')}
              </div>
            ))
          )}
        </div>
      )}
    </section>
  );
};
