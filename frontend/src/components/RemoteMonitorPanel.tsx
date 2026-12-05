import React, { useCallback, useEffect, useState } from 'react';
import { PLATFORM_EVOLUTION_UI_CONFIG } from '../config/platformEvolutionUiConfig';
import {
  getRemoteOverview,
  getSavedRemotePin,
  requestAsyncJobCancel,
  requestAsyncJobFinishEarly,
  searchHotelCatalog,
  setSavedRemotePin,
  verifyRemoteAccessPin,
} from '../services/api';
import {
  HotelCatalogSearchResponse,
  RemoteOverviewResponse,
} from '../types';

interface RemoteMonitorPanelProps {
  open: boolean;
  onClose: () => void;
  onNotify: (type: 'info' | 'success' | 'error', msg: string) => void;
}

export const RemoteMonitorPanel: React.FC<RemoteMonitorPanelProps> = ({
  open,
  onClose,
  onNotify,
}) => {
  const [overview, setOverview] = useState<RemoteOverviewResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [pinRequiredError, setPinRequiredError] = useState(false);
  const [pinInput, setPinInput] = useState(getSavedRemotePin());
  const [catalogQuery, setCatalogQuery] = useState('hotel');
  const [catalogResult, setCatalogResult] =
    useState<HotelCatalogSearchResponse | null>(null);
  const [searchingCatalog, setSearchingCatalog] = useState(false);
  const [selectedTraceId, setSelectedTraceId] = useState<string>('');

  const copy = PLATFORM_EVOLUTION_UI_CONFIG.remoteMonitor;
  const flags = PLATFORM_EVOLUTION_UI_CONFIG.visibilityFlags;

  const refreshOverview = useCallback(async () => {
    setLoading(true);
    setPinRequiredError(false);
    try {
      const data = await getRemoteOverview();
      setOverview(data);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/401|PIN/i.test(msg)) {
        setPinRequiredError(true);
      } else {
        onNotify('error', msg);
      }
    } finally {
      setLoading(false);
    }
  }, [onNotify]);

  useEffect(() => {
    if (!open) return;
    void refreshOverview();
  }, [open, refreshOverview]);

  if (!open || !flags.showRemoteMonitor) {
    return null;
  }

  const handlePinSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const res = await verifyRemoteAccessPin(pinInput);
      if (res.verified) {
        setSavedRemotePin(pinInput);
        setPinRequiredError(false);
        onNotify('success', 'Da xac thuc ma PIN truy cap tu xa.');
        await refreshOverview();
      }
    } catch (err) {
      onNotify(
        'error',
        err instanceof Error ? err.message : 'Xac thuc PIN that bai.',
      );
    }
  };

  const handleSearchCatalog = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    setSearchingCatalog(true);
    try {
      const res = await searchHotelCatalog(catalogQuery, 15);
      setCatalogResult(res);
    } catch (err) {
      onNotify(
        'error',
        err instanceof Error ? err.message : 'Tim kiem that bai.',
      );
    } finally {
      setSearchingCatalog(false);
    }
  };

  const handleFinishEarly = async (jobType: string) => {
    try {
      const res = await requestAsyncJobFinishEarly(jobType);
      onNotify('info', res.message);
      await refreshOverview();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Loi Finish Early');
    }
  };

  const handleCancelJob = async (jobType: string) => {
    try {
      const res = await requestAsyncJobCancel(jobType);
      onNotify('info', res.message);
      await refreshOverview();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Loi Cancel');
    }
  };

  const selectedTrace = overview?.recentTraces.find(
    (t) => t.traceId === selectedTraceId,
  );

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-2 sm:p-4">
      <div className="flex max-h-[92vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xl">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-slate-50 px-4 py-3">
          <div className="min-w-0 flex-1">
            <h2 className="truncate text-sm font-bold text-slate-900 sm:text-base">
              {copy.title}
            </h2>
            <p className="text-xs text-slate-500">{copy.subtitle}</p>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              disabled={loading}
              onClick={() => void refreshOverview()}
              className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100 disabled:opacity-50 cursor-pointer"
            >
              {loading ? 'Dang tai...' : copy.refreshButton}
            </button>
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-800 cursor-pointer"
            >
              {copy.closeButton}
            </button>
          </div>
        </div>

        <div className="flex-1 space-y-5 overflow-y-auto p-3.5 sm:p-5">
          {pinRequiredError && (
            <form
              onSubmit={handlePinSubmit}
              className="rounded-xl border border-amber-200 bg-amber-50 p-3.5"
            >
              <div className="text-xs font-bold text-amber-900">
                {copy.pinTitle}
              </div>
              <div className="mt-2 flex flex-wrap gap-2">
                <input
                  type="password"
                  value={pinInput}
                  onChange={(e) => setPinInput(e.target.value)}
                  placeholder={copy.pinPlaceholder}
                  className="min-w-0 flex-1 rounded-lg border border-amber-300 bg-white px-3 py-1.5 text-xs text-slate-900"
                />
                <button
                  type="submit"
                  className="rounded-lg bg-amber-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-amber-800 cursor-pointer"
                >
                  {copy.pinSubmitButton}
                </button>
              </div>
            </form>
          )}

          {overview && (
            <>
              <section>
                <h3 className="mb-2 text-xs font-bold uppercase tracking-wide text-slate-500">
                  {copy.sectionHealth}
                </h3>
                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
                  <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3">
                    <div className="text-[11px] font-semibold text-slate-500">
                      SQLite WAL Engine
                    </div>
                    <div className="mt-1 text-sm font-bold text-slate-900">
                      {overview.database
                        ? `${overview.database.journalMode.toUpperCase()} (${Math.round((overview.database.dbSizeBytes || 0) / 1024)} KB)`
                        : 'N/A'}
                    </div>
                    <div className="mt-0.5 text-[11px] text-slate-600">
                      Hotels indexed:{' '}
                      {overview.database?.tables?.hotel_directory ?? 0}
                    </div>
                  </div>

                  <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3">
                    <div className="text-[11px] font-semibold text-slate-500">
                      Worker Threads Pool
                    </div>
                    <div className="mt-1 text-sm font-bold text-slate-900">
                      {overview.workerPool
                        ? `${overview.workerPool.busyWorkers}/${overview.workerPool.activeLimit} busy`
                        : 'N/A'}
                    </div>
                    <div className="mt-0.5 text-[11px] text-slate-600">
                      Done: {overview.workerPool?.completedTasks ?? 0} | Queue:{' '}
                      {overview.workerPool?.queuedTasks ?? 0}
                    </div>
                  </div>

                  <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3">
                    <div className="text-[11px] font-semibold text-slate-500">
                      AI Hub &amp; Xuyen Dem
                    </div>
                    <div className="mt-1 text-sm font-bold text-slate-900">
                      {overview.aiHub?.masterEnabled ? 'API ON' : 'API OFF'} |{' '}
                      {overview.overnightMode.enabled
                        ? 'Overnight ON'
                        : 'Day Mode'}
                    </div>
                    <div className="mt-0.5 text-[11px] text-slate-600">
                      RSS: {overview.process.rssMb} MB | Up:{' '}
                      {overview.process.uptimeSec}s
                    </div>
                  </div>

                  <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3">
                    <div className="text-[11px] font-semibold text-slate-500">
                      Chrome Port {overview.chrome9222.port}
                    </div>
                    <div className="mt-1 text-sm font-bold text-slate-900">
                      {overview.chrome9222.connected
                        ? overview.chrome9222.visible
                          ? 'Visible Window OK'
                          : 'Connected (Hidden)'
                        : 'Not Connected'}
                    </div>
                    <div className="mt-0.5 truncate text-[11px] text-slate-600">
                      Tabs: {overview.chrome9222.tabsCount}
                    </div>
                  </div>
                </div>
              </section>

              <section>
                <h3 className="mb-2 text-xs font-bold uppercase tracking-wide text-slate-500">
                  {copy.sectionJobs}
                </h3>
                {overview.asyncJobs.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-slate-200 p-3 text-xs text-slate-500">
                    {copy.emptyJobsText}
                  </div>
                ) : (
                  <div className="space-y-2">
                    {overview.asyncJobs.slice(0, 8).map((job) => (
                      <div
                        key={job.jobId}
                        className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2"
                      >
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2 text-xs font-semibold text-slate-900">
                            <span>{job.jobType}</span>
                            <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-700">
                              {job.status}
                            </span>
                          </div>
                          <div className="text-[11px] text-slate-500">
                            Tien do: {job.progress}% ({job.processedCount}/
                            {job.totalCount})
                          </div>
                        </div>
                        {job.status === 'running' && (
                          <div className="flex flex-wrap gap-1.5">
                            <button
                              type="button"
                              onClick={() => void handleFinishEarly(job.jobType)}
                              className="rounded-lg border border-amber-300 bg-amber-50 px-2.5 py-1 text-[11px] font-semibold text-amber-800 hover:bg-amber-100 cursor-pointer"
                            >
                              Hoan tat som
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleCancelJob(job.jobType)}
                              className="rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1 text-[11px] font-semibold text-rose-700 hover:bg-rose-100 cursor-pointer"
                            >
                              Huy
                            </button>
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </section>
            </>
          )}

          {flags.showHotelCatalogSearch && (
            <section>
              <h3 className="mb-2 text-xs font-bold uppercase tracking-wide text-slate-500">
                {copy.sectionCatalog}
              </h3>
              <form
                onSubmit={handleSearchCatalog}
                className="flex flex-wrap gap-2"
              >
                <input
                  type="text"
                  value={catalogQuery}
                  onChange={(e) => setCatalogQuery(e.target.value)}
                  placeholder={copy.catalogPlaceholder}
                  className="min-w-0 flex-1 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs text-slate-900"
                />
                <button
                  type="submit"
                  disabled={searchingCatalog}
                  className="rounded-lg bg-blue-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-50 cursor-pointer"
                >
                  {searchingCatalog ? 'Dang tim...' : copy.catalogSearchButton}
                </button>
              </form>
              {catalogResult && (
                <div className="mt-2 rounded-xl border border-slate-200 bg-slate-50 p-2.5">
                  <div className="mb-1.5 text-[11px] font-medium text-slate-600">
                    Tim thay {catalogResult.items.length} ket qua trong{' '}
                    {catalogResult.elapsedMs}ms (tong chi muc:{' '}
                    {catalogResult.totalIndexed})
                  </div>
                  <div className="max-h-40 space-y-1 overflow-y-auto">
                    {catalogResult.items.map((it) => (
                      <div
                        key={it.id}
                        className="truncate rounded-lg bg-white px-2.5 py-1 text-xs text-slate-800 border border-slate-100"
                        title={it.rawLine}
                      >
                        <span className="mr-2 rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold text-slate-600">
                          {it.sourceHint}
                        </span>
                        {it.rawLine}
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </section>
          )}

          {flags.showTraceViewer && overview && (
            <section>
              <h3 className="mb-2 text-xs font-bold uppercase tracking-wide text-slate-500">
                {copy.sectionTraces}
              </h3>
              {overview.recentTraces.length === 0 ? (
                <div className="rounded-xl border border-dashed border-slate-200 p-3 text-xs text-slate-500">
                  {copy.emptyTracesText}
                </div>
              ) : (
                <div className="space-y-2">
                  {overview.recentTraces.map((tr) => (
                    <div
                      key={tr.traceId}
                      className="rounded-xl border border-slate-200 bg-white p-2.5"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="min-w-0">
                          <div className="truncate text-xs font-bold text-slate-900">
                            [{tr.moduleName}] {tr.errorMessage}
                          </div>
                          <div className="truncate text-[11px] text-slate-500">
                            {new Date(tr.createdAt).toLocaleString('vi-VN')} |{' '}
                            {tr.targetUrl || 'N/A'}
                          </div>
                        </div>
                        {tr.screenshotUrl && (
                          <button
                            type="button"
                            onClick={() =>
                              setSelectedTraceId((prev) =>
                                prev === tr.traceId ? '' : tr.traceId,
                              )
                            }
                            className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-100 cursor-pointer"
                          >
                            {selectedTraceId === tr.traceId
                              ? 'An anh chup'
                              : 'Xem anh chup'}
                          </button>
                        )}
                      </div>
                      {selectedTrace?.traceId === tr.traceId &&
                        tr.screenshotUrl && (
                          <div className="mt-2 overflow-hidden rounded-lg border border-slate-200 bg-slate-50 p-2">
                            <img
                              src={tr.screenshotUrl}
                              alt={tr.traceId}
                              className="max-h-64 w-auto rounded border border-slate-200"
                            />
                          </div>
                        )}
                    </div>
                  ))}
                </div>
              )}
            </section>
          )}
        </div>
      </div>
    </div>
  );
};
