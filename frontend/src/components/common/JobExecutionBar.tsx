import React, { useCallback, useEffect, useState } from 'react';
import { BENTO_UI_MASTER_CONFIG } from '../../config/bentoUiMasterConfig';
import { PLATFORM_EVOLUTION_UI_CONFIG } from '../../config/platformEvolutionUiConfig';
import {
  getAsyncJobLatest,
  requestAsyncJobCancel,
  requestAsyncJobFinishEarly,
} from '../../services/api';
import { AsyncJobSnapshot } from '../../types';

interface JobExecutionBarProps {
  jobType: string;
  title?: string;
  active?: boolean;
  pollIntervalMs?: number;
  onJobAction?: (message: string, level?: 'info' | 'success' | 'error') => void;
}

export const JobExecutionBar: React.FC<JobExecutionBarProps> = ({
  jobType,
  title,
  active = false,
  pollIntervalMs = 2500,
  onJobAction,
}) => {
  const [job, setJob] = useState<AsyncJobSnapshot | null>(null);
  const [busyAction, setBusyAction] = useState<'finish' | 'cancel' | null>(
    null,
  );

  const loadLatest = useCallback(async () => {
    try {
      const resp = await getAsyncJobLatest(jobType);
      setJob(resp.job);
    } catch {
      // silent polling failure
    }
  }, [jobType]);

  useEffect(() => {
    void loadLatest();
  }, [loadLatest]);

  useEffect(() => {
    if (!active && job?.status !== 'running') return;
    const id = window.setInterval(() => {
      void loadLatest();
    }, pollIntervalMs);
    return () => window.clearInterval(id);
  }, [active, job?.status, pollIntervalMs, loadLatest]);

  if (!PLATFORM_EVOLUTION_UI_CONFIG.visibilityFlags.showJobExecutionBar) {
    return null;
  }

  const isRunning = active || job?.status === 'running';
  const hideIdle = BENTO_UI_MASTER_CONFIG.visibilityFlags.hideIdleJobExecutionBar;
  const shouldShowWhenHiddenIdle =
    isRunning ||
    job?.status === 'finished_early' ||
    job?.status === 'error';

  if (hideIdle && !shouldShowWhenHiddenIdle) {
    return null;
  }

  const copy = PLATFORM_EVOLUTION_UI_CONFIG.jobExecutionBar;
  const pct = job ? Math.max(0, Math.min(100, job.progress || 0)) : 0;

  let statusText: string = copy.idleLabel;
  let badgeClass = 'border-slate-200 bg-slate-50 text-slate-600';
  if (isRunning) {
    statusText = `${copy.runningPrefix} (${job?.processedCount ?? 0}/${job?.totalCount ?? 0})`;
    badgeClass = 'border-blue-200 bg-blue-50 text-blue-700';
  } else if (job?.status === 'finished_early') {
    statusText = `${copy.finishedEarlyLabel} (${job.processedCount}/${job.totalCount})`;
    badgeClass = 'border-amber-200 bg-amber-50 text-amber-800';
  } else if (job?.status === 'completed') {
    statusText = `${copy.completedLabel} (${job.processedCount}/${job.totalCount})`;
    badgeClass = 'border-emerald-200 bg-emerald-50 text-emerald-700';
  } else if (job?.status === 'cancelled') {
    statusText = copy.cancelledLabel;
    badgeClass = 'border-slate-300 bg-slate-100 text-slate-700';
  } else if (job?.status === 'error') {
    statusText = `${copy.errorLabel}: ${job.errorText || ''}`;
    badgeClass = 'border-rose-200 bg-rose-50 text-rose-700';
  }

  const handleFinishEarly = async () => {
    setBusyAction('finish');
    try {
      const res = await requestAsyncJobFinishEarly(jobType);
      setJob(res.job);
      onJobAction?.(res.message, 'info');
    } catch (err) {
      onJobAction?.(
        err instanceof Error ? err.message : 'Lỗi chốt sớm tiến trình',
        'error',
      );
    } finally {
      setBusyAction(null);
    }
  };

  const handleCancel = async () => {
    setBusyAction('cancel');
    try {
      const res = await requestAsyncJobCancel(jobType);
      setJob(res.job);
      onJobAction?.(res.message, 'info');
    } catch (err) {
      onJobAction?.(
        err instanceof Error ? err.message : 'Lỗi hủy tiến trình',
        'error',
      );
    } finally {
      setBusyAction(null);
    }
  };

  return (
    <div className="rounded-2xl border border-slate-200/80 bg-white px-5 py-4 shadow-[0_2px_12px_rgba(15,23,42,0.03)]">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 flex-wrap items-center gap-3">
          <span className="text-base font-bold text-slate-900">
            {title || jobType}
          </span>
          <span
            className={`inline-flex max-w-full items-center truncate rounded-full border px-3 py-1 text-sm font-semibold ${badgeClass}`}
          >
            {statusText}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {isRunning && (
            <>
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={handleFinishEarly}
                className="rounded-xl border border-amber-300 bg-amber-50 px-3.5 py-2 text-sm font-semibold text-amber-800 transition hover:bg-amber-100 disabled:opacity-50 cursor-pointer"
              >
                {copy.finishEarlyButton}
              </button>
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={handleCancel}
                className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2 text-sm font-semibold text-rose-700 transition hover:bg-rose-100 disabled:opacity-50 cursor-pointer"
              >
                {copy.cancelButton}
              </button>
            </>
          )}
          <button
            type="button"
            onClick={() => void loadLatest()}
            className="rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2 text-sm font-semibold text-slate-700 transition hover:bg-slate-100 cursor-pointer"
          >
            {copy.refreshButton}
          </button>
        </div>
      </div>

      {(isRunning || (job && pct > 0 && pct < 100)) && (
        <div className="mt-3 h-2 w-full overflow-hidden rounded-full bg-slate-100">
          <div
            className="h-full rounded-full bg-blue-600 transition-all duration-300"
            style={{ width: `${pct}%` }}
          />
        </div>
      )}
    </div>
  );
};
