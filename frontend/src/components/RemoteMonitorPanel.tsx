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
import { BentoStatTile, stripEmojis } from './bento/BentoPrimitives';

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
        onNotify('error', stripEmojis(msg));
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
        onNotify('success', 'Đã xác thực mã PIN truy cập từ xa.');
        await refreshOverview();
      }
    } catch (err) {
      onNotify(
        'error',
        err instanceof Error ? stripEmojis(err.message) : 'Xác thực PIN thất bại.',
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
        err instanceof Error ? stripEmojis(err.message) : 'Tìm kiếm thất bại.',
      );
    } finally {
      setSearchingCatalog(false);
    }
  };

  const handleFinishEarly = async (jobType: string) => {
    try {
      const res = await requestAsyncJobFinishEarly(jobType);
      onNotify('info', stripEmojis(res.message));
      await refreshOverview();
    } catch (err) {
      onNotify(
        'error',
        err instanceof Error ? stripEmojis(err.message) : 'Lỗi chốt sớm tiến trình.',
      );
    }
  };

  const handleCancelJob = async (jobType: string) => {
    try {
      const res = await requestAsyncJobCancel(jobType);
      onNotify('info', stripEmojis(res.message));
      await refreshOverview();
    } catch (err) {
      onNotify(
        'error',
        err instanceof Error ? stripEmojis(err.message) : 'Lỗi hủy tiến trình.',
      );
    }
  };

  const selectedTrace = overview?.recentTraces.find(
    (t) => t.traceId === selectedTraceId,
  );

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-2 sm:p-4 backdrop-blur-xs">
      <div className="flex max-h-[92vh] w-full max-w-4xl flex-col overflow-hidden rounded-3xl border border-slate-200 bg-white shadow-2xl">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 bg-slate-50 px-5 py-4">
          <div className="min-w-0 flex-1">
            <h2 className="truncate text-lg font-bold text-slate-900 sm:text-xl">
              {copy.title}
            </h2>
            <p className="text-[14px] text-slate-500">{copy.subtitle}</p>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              disabled={loading}
              onClick={() => void refreshOverview()}
              className="rounded-xl border border-slate-200 bg-white px-4 py-2 text-[14px] font-semibold text-slate-700 hover:bg-slate-100 disabled:opacity-50 cursor-pointer"
            >
              {loading ? 'Đang tải...' : copy.refreshButton}
            </button>
            <button
              type="button"
              onClick={onClose}
              className="rounded-xl bg-slate-900 px-4 py-2 text-[14px] font-semibold text-white hover:bg-slate-800 cursor-pointer"
            >
              {copy.closeButton}
            </button>
          </div>
        </div>

        <div className="flex-1 space-y-6 overflow-y-auto p-5">
          {pinRequiredError && (
            <form
              onSubmit={handlePinSubmit}
              className="rounded-2xl border border-amber-200 bg-amber-50 p-4"
            >
              <div className="text-[15px] font-bold text-amber-900">
                {copy.pinTitle}
              </div>
              <div className="mt-2.5 flex flex-wrap gap-2">
                <input
                  type="password"
                  value={pinInput}
                  onChange={(e) => setPinInput(e.target.value)}
                  placeholder={copy.pinPlaceholder}
                  className="bento-input min-w-0 flex-1 h-11 text-[14px]"
                />
                <button
                  type="submit"
                  className="rounded-xl bg-amber-700 px-4 py-2 text-[14px] font-semibold text-white hover:bg-amber-800 cursor-pointer"
                >
                  {copy.pinSubmitButton}
                </button>
              </div>
            </form>
          )}

          {overview && (
            <>
              <section>
                <h3 className="mb-3 text-[13px] font-bold uppercase tracking-wider text-slate-500">
                  {copy.sectionHealth}
                </h3>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                  <BentoStatTile
                    label="Cơ sở dữ liệu SQLite"
                    value={
                      overview.database
                        ? `${Math.round((overview.database.dbSizeBytes || 0) / 1024)} KB`
                        : 'N/A'
                    }
                    sublabel={`Chỉ mục KS: ${overview.database?.tables?.hotel_directory ?? 0}`}
                  />

                  <BentoStatTile
                    label="Luồng xử lý nền"
                    value={
                      overview.workerPool
                        ? `${overview.workerPool.busyWorkers}/${overview.workerPool.activeLimit}`
                        : 'N/A'
                    }
                    sublabel={`Xong: ${overview.workerPool?.completedTasks ?? 0} | Chờ: ${overview.workerPool?.queuedTasks ?? 0}`}
                    tone="blue"
                  />

                  <BentoStatTile
                    label="AI Hub & Xuyên đêm"
                    value={overview.aiHub?.masterEnabled ? 'Đang bật' : 'Đang tắt'}
                    sublabel={`${overview.overnightMode.enabled ? 'Chế độ xuyên đêm' : 'Chế độ ban ngày'} • ${overview.process.rssMb} MB`}
                    tone={overview.aiHub?.masterEnabled ? 'emerald' : 'slate'}
                  />

                  <BentoStatTile
                    label={`Chrome cổng ${overview.chrome9222.port}`}
                    value={overview.chrome9222.connected ? 'Đã kết nối' : 'Chưa kết nối'}
                    sublabel={`Số tab: ${overview.chrome9222.tabsCount}`}
                    tone={overview.chrome9222.connected ? 'emerald' : 'amber'}
                  />
                </div>
              </section>

              <section>
                <h3 className="mb-3 text-[13px] font-bold uppercase tracking-wider text-slate-500">
                  {copy.sectionJobs}
                </h3>
                {overview.asyncJobs.length === 0 ? (
                  <div className="rounded-2xl border border-dashed border-slate-200 p-4 text-[14px] text-slate-500">
                    {copy.emptyJobsText}
                  </div>
                ) : (
                  <div className="space-y-2.5">
                    {overview.asyncJobs.slice(0, 8).map((job) => (
                      <div
                        key={job.jobId}
                        className="flex flex-wrap items-center justify-between gap-2.5 rounded-2xl border border-slate-200 bg-white px-4 py-3"
                      >
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2 text-[14px] font-bold text-slate-900">
                            <span>{job.jobType}</span>
                            <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-[12px] font-semibold text-slate-700">
                              {job.status}
                            </span>
                          </div>
                          <div className="text-[13px] text-slate-500 tabular-nums">
                            Tiến độ: {job.progress}% ({job.processedCount}/
                            {job.totalCount})
                          </div>
                        </div>
                        {job.status === 'running' && (
                          <div className="flex flex-wrap gap-2">
                            <button
                              type="button"
                              onClick={() => void handleFinishEarly(job.jobType)}
                              className="rounded-xl border border-amber-300 bg-amber-50 px-3 py-1.5 text-[13px] font-semibold text-amber-800 hover:bg-amber-100 cursor-pointer"
                            >
                              Hoàn tất sớm
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleCancelJob(job.jobType)}
                              className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-1.5 text-[13px] font-semibold text-rose-700 hover:bg-rose-100 cursor-pointer"
                            >
                              Hủy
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
              <h3 className="mb-3 text-[13px] font-bold uppercase tracking-wider text-slate-500">
                {copy.sectionCatalog}
              </h3>
              <form
                onSubmit={handleSearchCatalog}
                className="flex flex-wrap gap-2.5"
              >
                <input
                  type="text"
                  value={catalogQuery}
                  onChange={(e) => setCatalogQuery(e.target.value)}
                  placeholder={copy.catalogPlaceholder}
                  className="bento-input min-w-0 flex-1 h-12 text-[15px]"
                />
                <button
                  type="submit"
                  disabled={searchingCatalog}
                  className="bento-btn-primary h-12 px-5 text-[15px] cursor-pointer"
                >
                  {searchingCatalog ? 'Đang tìm...' : copy.catalogSearchButton}
                </button>
              </form>
              {catalogResult && (
                <div className="mt-3 rounded-2xl border border-slate-200 bg-slate-50 p-3.5">
                  <div className="mb-2 text-[13px] font-semibold text-slate-600">
                    Tìm thấy {catalogResult.items.length} kết quả trong{' '}
                    {catalogResult.elapsedMs}ms (tổng chỉ mục:{' '}
                    {catalogResult.totalIndexed})
                  </div>
                  <div className="max-h-44 space-y-1.5 overflow-y-auto">
                    {catalogResult.items.map((it) => (
                      <div
                        key={it.id}
                        className="truncate rounded-xl border border-slate-100 bg-white px-3 py-2 text-[14px] text-slate-800"
                        title={it.rawLine}
                      >
                        <span className="mr-2 rounded-md bg-slate-100 px-2 py-0.5 text-[11px] font-semibold text-slate-600">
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
              <h3 className="mb-3 text-[13px] font-bold uppercase tracking-wider text-slate-500">
                {copy.sectionTraces}
              </h3>
              {overview.recentTraces.length === 0 ? (
                <div className="rounded-2xl border border-dashed border-slate-200 p-4 text-[14px] text-slate-500">
                  {copy.emptyTracesText}
                </div>
              ) : (
                <div className="space-y-2.5">
                  {overview.recentTraces.map((tr) => (
                    <div
                      key={tr.traceId}
                      className="rounded-2xl border border-slate-200 bg-white p-3.5"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="min-w-0">
                          <div className="truncate text-[14px] font-bold text-slate-900">
                            [{tr.moduleName}] {stripEmojis(tr.errorMessage || '')}
                          </div>
                          <div className="truncate text-[13px] text-slate-500">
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
                            className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-1.5 text-[13px] font-semibold text-slate-700 hover:bg-slate-100 cursor-pointer"
                          >
                            {selectedTraceId === tr.traceId
                              ? 'Ẩn ảnh chụp'
                              : 'Xem ảnh chụp'}
                          </button>
                        )}
                      </div>
                      {selectedTrace?.traceId === tr.traceId &&
                        tr.screenshotUrl && (
                          <div className="mt-2.5 overflow-hidden rounded-xl border border-slate-200 bg-slate-50 p-2">
                            <img
                              src={tr.screenshotUrl}
                              alt={tr.traceId}
                              className="max-h-64 w-auto rounded-lg border border-slate-200"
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
