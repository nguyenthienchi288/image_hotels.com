import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  FolderOpen,
  ListChecks,
  Loader2,
  Moon,
  MousePointerClick,
  Play,
  Plus,
  RotateCcw,
  ShieldCheck,
  Square,
  Sunrise,
  Trash2,
  Wifi,
  X,
} from 'lucide-react';
import { OVERNIGHT_MODE_UI_CONFIG } from '../config/overnightModeConfig';
import {
  addOvernightQueueItem,
  openOvernightOutputFolder,
  removeOvernightQueueItem,
  resetOvernightCheckpoint,
  startOvernightQueue,
  stopOvernightQueue,
  testOvernightMouseJiggle,
  updateOvernightSettings,
} from '../services/api';
import {
  DownloadedHotelSummary,
  OvernightStepKey,
  OvernightSyncPayload,
  OvernightTestJiggleResult,
} from '../types';
import { stripEmojis } from './bento/BentoPrimitives';

interface OvernightControlModalProps {
  open: boolean;
  onClose: () => void;
  state: OvernightSyncPayload | null;
  downloadedHotels: DownloadedHotelSummary[];
  onStateUpdated: (next: OvernightSyncPayload) => void;
  onNotify?: (type: 'success' | 'error' | 'info', message: string) => void;
}

function formatDurationSec(sec: number): string {
  if (!sec || sec < 0) return '0s';
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = Math.floor(sec % 60);
  if (h > 0) return `${h}g ${m}p`;
  if (m > 0) return `${m}p ${s}s`;
  return `${s}s`;
}

export const OvernightControlModal: React.FC<OvernightControlModalProps> = ({
  open,
  onClose,
  state,
  downloadedHotels,
  onStateUpdated,
  onNotify,
}) => {
  const cfg = OVERNIGHT_MODE_UI_CONFIG;
  const flags = cfg.visibilityFlags;

  const [activeTab, setActiveTab] = useState<'jiggler' | 'queue' | 'report'>(
    'jiggler',
  );
  const [mutating, setMutating] = useState(false);
  const [testingMouse, setTestingMouse] = useState(false);
  const [lastTestResult, setLastTestResult] =
    useState<OvernightTestJiggleResult | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  // Queue form
  const [folderPathInput, setFolderPathInput] = useState('');
  const [displayNameInput, setDisplayNameInput] = useState('');
  const [flowUrlInput, setFlowUrlInput] = useState('');
  const [selectedSteps, setSelectedSteps] = useState<OvernightStepKey[]>([
    'prepare_jpg',
    'dedupe',
    'scene_classify',
    'rename_en',
  ]);
  const [useAiClassify, setUseAiClassify] = useState(true);
  const [selectedReportIdx, setSelectedReportIdx] = useState(0);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    const timer = setInterval(() => setNowMs(Date.now()), 1000);
    return () => {
      window.removeEventListener('keydown', onKey);
      clearInterval(timer);
    };
  }, [open, onClose]);

  if (!open) return null;

  const settings = state?.settings;
  const jiggler = state?.jiggler;
  const queue = state?.queue;
  const reports = state?.reports || [];
  const currentReport = reports[selectedReportIdx] || state?.latestReport || null;
  const activeJobs = state?.activeJobs || [];

  const overnightOn = Boolean(settings?.overnightModeEnabled);
  const queueRunning = queue?.status === 'running' || queue?.status === 'stopping';
  const hasIncompleteCheckpoint = Boolean(
    queue &&
      queue.status !== 'running' &&
      queue.items.some(
        (it) =>
          it.enabled &&
          it.status !== 'completed' &&
          (it.completedSteps.length > 0 || queue.status === 'stopped'),
      ),
  );

  const lastJiggleAgeSec =
    jiggler?.lastJiggleAt != null
      ? Math.max(0, Math.floor((nowMs - jiggler.lastJiggleAt) / 1000))
      : null;

  const handlePatchSettings = async (
    patch: Parameters<typeof updateOvernightSettings>[0],
  ) => {
    setMutating(true);
    try {
      const next = await updateOvernightSettings(patch);
      onStateUpdated(next);
    } catch (err) {
      onNotify?.(
        'error',
        err instanceof Error ? err.message : 'Không cập nhật được cấu hình.',
      );
    } finally {
      setMutating(false);
    }
  };

  const handleTestMouse = async () => {
    setTestingMouse(true);
    try {
      const res = await testOvernightMouseJiggle();
      setLastTestResult(res);
      onNotify?.(res.ok ? 'success' : 'error', res.message);
    } catch (err) {
      onNotify?.(
        'error',
        err instanceof Error ? err.message : 'Lỗi khi test rê chuột Win32.',
      );
    } finally {
      setTestingMouse(false);
    }
  };

  const toggleStep = (step: OvernightStepKey) => {
    setSelectedSteps((prev) => {
      const has = prev.includes(step);
      const nextSet = new Set(
        has ? prev.filter((s) => s !== step) : [...prev, step],
      );
      return cfg.stepsMeta
        .map((m) => m.key)
        .filter((k) => nextSet.has(k));
    });
  };

  const handleAddQueueFolder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!folderPathInput.trim()) {
      onNotify?.('error', 'Vui lòng nhập đường dẫn thư mục dự án.');
      return;
    }
    if (selectedSteps.length === 0) {
      onNotify?.('error', 'Vui lòng chọn ít nhất 1 bước chạy trong chuỗi.');
      return;
    }
    setMutating(true);
    try {
      const next = await addOvernightQueueItem({
        folderPath: folderPathInput.trim(),
        displayName: displayNameInput.trim() || undefined,
        steps: selectedSteps,
        flowUrl: flowUrlInput.trim() || undefined,
        useGeminiAiClassify: useAiClassify,
      });
      onStateUpdated(next);
      setFolderPathInput('');
      setDisplayNameInput('');
      setFlowUrlInput('');
      onNotify?.('success', 'Đã thêm thư mục vào Hàng đợi Chạy Xuyên Đêm!');
    } catch (err) {
      onNotify?.(
        'error',
        err instanceof Error ? err.message : 'Không thêm được dự án.',
      );
    } finally {
      setMutating(false);
    }
  };

  const handleRemoveItem = async (id: string) => {
    setMutating(true);
    try {
      const next = await removeOvernightQueueItem(id);
      onStateUpdated(next);
    } catch (err) {
      onNotify?.(
        'error',
        err instanceof Error ? err.message : 'Không xóa được dự án.',
      );
    } finally {
      setMutating(false);
    }
  };

  const handleStartQueue = async (resumeFromCheckpoint: boolean) => {
    setMutating(true);
    try {
      const next = await startOvernightQueue(resumeFromCheckpoint);
      onStateUpdated(next);
      onNotify?.(
        'success',
        'Đã kích hoạt Hàng đợi Xuyên Đêm & Win32 Chống tắt màn hình!',
      );
    } catch (err) {
      onNotify?.(
        'error',
        err instanceof Error ? err.message : 'Không chạy được hàng đợi.',
      );
    } finally {
      setMutating(false);
    }
  };

  const handleStopQueue = async () => {
    setMutating(true);
    try {
      const next = await stopOvernightQueue();
      onStateUpdated(next);
      onNotify?.('info', 'Đã gửi lệnh dừng an toàn & lưu checkpoint.');
    } catch (err) {
      onNotify?.(
        'error',
        err instanceof Error ? err.message : 'Không dừng được hàng đợi.',
      );
    } finally {
      setMutating(false);
    }
  };

  const handleResetCheckpoint = async () => {
    setMutating(true);
    try {
      const next = await resetOvernightCheckpoint();
      onStateUpdated(next);
      onNotify?.('info', 'Đã đặt lại checkpoint cho hàng đợi.');
    } catch (err) {
      onNotify?.(
        'error',
        err instanceof Error ? err.message : 'Không đặt lại được checkpoint.',
      );
    } finally {
      setMutating(false);
    }
  };

  const handleOpenFolder = async (folderPath: string) => {
    try {
      await openOvernightOutputFolder(folderPath);
    } catch (err) {
      onNotify?.(
        'error',
        err instanceof Error ? err.message : 'Không mở được thư mục.',
      );
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-2 backdrop-blur-xs sm:p-4">
      <div className="flex max-h-[92vh] w-full max-w-4xl flex-col overflow-hidden rounded-3xl border border-slate-200 bg-white shadow-2xl">
        {/* Header */}
        <div className="flex items-start justify-between gap-3 border-b border-slate-200 bg-slate-50/80 px-5 py-4 sm:px-6">
          <div className="min-w-0">
            <h2 className="flex items-center gap-2 text-lg font-bold text-slate-900 sm:text-xl">
              <Moon className="h-5 w-5 shrink-0 text-blue-600" />
              <span className="truncate">{cfg.modal.title}</span>
            </h2>
            <p className="mt-0.5 text-[14px] text-slate-600">{cfg.modal.subtitle}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="inline-flex h-10 shrink-0 items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 text-[14px] font-semibold text-slate-700 hover:bg-slate-100 cursor-pointer"
          >
            <X className="h-4 w-4" />
            <span className="hidden sm:inline">{cfg.modal.closeLabel}</span>
          </button>
        </div>

        {/* Navigation Tabs */}
        <div className="flex gap-2 overflow-x-auto border-b border-slate-200 bg-white px-5 py-2.5 sm:px-6">
          <button
            type="button"
            onClick={() => setActiveTab('jiggler')}
            className={`shrink-0 rounded-2xl px-4 py-2 text-[14px] font-bold transition cursor-pointer ${
              activeTab === 'jiggler'
                ? 'bg-slate-900 text-white shadow-xs'
                : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
            }`}
          >
            {cfg.modal.tabs.jiggler}
          </button>
          {flags.showQueueTab && (
            <button
              type="button"
              onClick={() => setActiveTab('queue')}
              className={`shrink-0 rounded-2xl px-4 py-2 text-[14px] font-bold transition cursor-pointer ${
                activeTab === 'queue'
                  ? 'bg-slate-900 text-white shadow-xs'
                  : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
              }`}
            >
              {cfg.modal.tabs.queue}
              {queue && queue.items.length > 0 && (
                <span
                  className={`ml-1.5 rounded-full px-2 py-0.5 text-[12px] ${
                    activeTab === 'queue'
                      ? 'bg-white/20 text-white'
                      : 'bg-white text-slate-700'
                  }`}
                >
                  {queue.items.length}
                </span>
              )}
            </button>
          )}
          {flags.showMorningReportTab && (
            <button
              type="button"
              onClick={() => setActiveTab('report')}
              className={`shrink-0 rounded-2xl px-4 py-2 text-[14px] font-bold transition cursor-pointer ${
                activeTab === 'report'
                  ? 'bg-slate-900 text-white shadow-xs'
                  : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
              }`}
            >
              {cfg.modal.tabs.report}
              {reports.length > 0 && (
                <span
                  className={`ml-1.5 rounded-full px-2 py-0.5 text-[12px] ${
                    activeTab === 'report'
                      ? 'bg-white/20 text-white'
                      : 'bg-amber-100 text-amber-800'
                  }`}
                >
                  {reports.length}
                </span>
              )}
            </button>
          )}
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-4 space-y-4 sm:p-6">
          {activeTab === 'jiggler' && (
            <div className="space-y-4">
              {/* Master Switch */}
              <div
                className={`flex flex-col gap-3 rounded-2xl border p-4 sm:flex-row sm:items-center sm:justify-between ${
                  overnightOn
                    ? 'border-indigo-200 bg-indigo-50/70'
                    : 'border-slate-200 bg-slate-50'
                }`}
              >
                <div className="space-y-1">
                  <p className="text-sm font-bold text-slate-900">
                    {cfg.jigglerSection.masterTitle}
                  </p>
                  <p className="text-xs text-slate-600">
                    {overnightOn
                      ? cfg.jigglerSection.masterOnDesc
                      : cfg.jigglerSection.masterOffDesc}
                  </p>
                </div>
                <button
                  type="button"
                  disabled={mutating}
                  onClick={() =>
                    handlePatchSettings({
                      overnightModeEnabled: !overnightOn,
                    })
                  }
                  className={`inline-flex min-h-[42px] shrink-0 items-center justify-center gap-2 rounded-xl px-4 py-2 text-xs font-bold transition cursor-pointer disabled:opacity-60 ${
                    overnightOn
                      ? 'bg-indigo-600 text-white hover:bg-indigo-700 shadow-sm'
                      : 'bg-slate-800 text-white hover:bg-slate-900'
                  }`}
                >
                  <Moon className="h-4 w-4" />
                  {overnightOn ? 'ĐANG BẬT • Bấm để TẮT' : 'ĐANG TẮT • Bấm để BẬT'}
                </button>
              </div>

              {/* Mouse Jiggler Controls */}
              <div className="rounded-2xl border border-slate-200 bg-white p-4 space-y-4">
                <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                  <div className="space-y-1">
                    <h3 className="text-sm font-bold text-slate-900">
                      {cfg.jigglerSection.jigglerCardTitle}
                    </h3>
                    <p className="text-xs text-slate-600">
                      {cfg.jigglerSection.jigglerCardSubtitle}
                    </p>
                  </div>
                  <label className="inline-flex shrink-0 items-center gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-bold text-slate-800 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={settings?.jigglerEnabled ?? true}
                      disabled={mutating}
                      onChange={(e) =>
                        handlePatchSettings({ jigglerEnabled: e.target.checked })
                      }
                      className="h-4 w-4 accent-indigo-600"
                    />
                    {settings?.jigglerEnabled ? 'Đang BẬT' : 'Đang TẮT'}
                  </label>
                </div>

                {/* Interval + Activation Mode */}
                <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                  <div className="space-y-2">
                    <label className="text-xs font-bold text-slate-700">
                      {cfg.jigglerSection.intervalLabel}
                    </label>
                    <div className="flex flex-wrap gap-2">
                      {cfg.jigglerSection.intervalOptions.map((opt) => {
                        const active =
                          (settings?.jiggleIntervalSec ?? 45) === opt.value;
                        return (
                          <button
                            key={opt.value}
                            type="button"
                            disabled={mutating}
                            onClick={() =>
                              handlePatchSettings({ jiggleIntervalSec: opt.value })
                            }
                            className={`min-h-[38px] rounded-xl border px-3 py-1.5 text-xs font-semibold transition cursor-pointer ${
                              active
                                ? 'border-indigo-600 bg-indigo-50 text-indigo-800'
                                : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                            }`}
                          >
                            {opt.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div className="space-y-2">
                    <label className="text-xs font-bold text-slate-700">
                      {cfg.jigglerSection.activationModeLabel}
                    </label>
                    <div className="space-y-1.5">
                      {cfg.jigglerSection.activationModes.map((mode) => (
                        <label
                          key={mode.value}
                          className="flex items-center gap-2 rounded-xl border border-slate-200 bg-slate-50/70 px-3 py-2 text-xs text-slate-800 cursor-pointer hover:bg-slate-100"
                        >
                          <input
                            type="radio"
                            name="jiggleActivationMode"
                            checked={
                              (settings?.jiggleActivationMode ??
                                'always_when_enabled') === mode.value
                            }
                            disabled={mutating}
                            onChange={() =>
                              handlePatchSettings({
                                jiggleActivationMode: mode.value,
                              })
                            }
                            className="accent-indigo-600"
                          />
                          <span>{mode.label}</span>
                        </label>
                      ))}
                    </div>
                  </div>
                </div>

                {/* Extra Safety Checkboxes */}
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  {flags.showF15Option && (
                    <label className="flex items-start gap-2 rounded-xl border border-slate-200 bg-slate-50/60 p-2.5 text-xs text-slate-700 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={settings?.sendVirtualF15Key ?? true}
                        disabled={mutating}
                        onChange={(e) =>
                          handlePatchSettings({
                            sendVirtualF15Key: e.target.checked,
                          })
                        }
                        className="mt-0.5 h-4 w-4 accent-indigo-600"
                      />
                      <span>{cfg.jigglerSection.f15Label}</span>
                    </label>
                  )}
                  {flags.showWifiRecoveryOption && (
                    <label className="flex items-start gap-2 rounded-xl border border-slate-200 bg-slate-50/60 p-2.5 text-xs text-slate-700 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={settings?.autoWaitWifiRecovery ?? true}
                        disabled={mutating}
                        onChange={(e) =>
                          handlePatchSettings({
                            autoWaitWifiRecovery: e.target.checked,
                          })
                        }
                        className="mt-0.5 h-4 w-4 accent-indigo-600"
                      />
                      <span>{cfg.jigglerSection.wifiRecoveryLabel}</span>
                    </label>
                  )}
                </div>

                {/* Live Telemetry & Test Button */}
                {flags.showJigglerLiveCounter && (
                  <div className="flex flex-col gap-3 rounded-xl border border-emerald-200 bg-emerald-50/60 p-3.5 sm:flex-row sm:items-center sm:justify-between">
                    <div className="space-y-1 text-xs">
                      <div className="flex flex-wrap items-center gap-2 font-bold text-slate-900">
                        <span
                          className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[12px] font-bold ${
                            jiggler?.workerRunning
                              ? 'bg-emerald-600 text-white'
                              : 'bg-slate-200 text-slate-700'
                          }`}
                        >
                          <span
                            className={`h-2 w-2 rounded-full ${
                              jiggler?.workerRunning ? 'bg-white' : 'bg-slate-500'
                            }`}
                          />
                          {jiggler?.workerRunning
                            ? `Worker đang chạy (PID ${jiggler.workerPid})`
                            : 'Worker đang nghỉ'}
                        </span>
                        <span className="rounded-full bg-white px-2 py-0.5 text-[11px] text-slate-700 border border-slate-200">
                          <ShieldCheck className="mr-1 inline h-3 w-3 text-emerald-600" />
                          {cfg.jigglerSection.watchdogBadge}
                        </span>
                      </div>
                      <p className="text-slate-700">
                        {cfg.jigglerSection.liveIdlePrefix}{' '}
                        <b>
                          {lastJiggleAgeSec !== null
                            ? `${lastJiggleAgeSec} giây trước`
                            : cfg.jigglerSection.neverJiggledText}
                        </b>{' '}
                        • Tổng nhịp đã phát:{' '}
                        <b>{jiggler?.totalJigglesCount ?? 0}</b> • Tác vụ đang chạy:{' '}
                        <b>{activeJobs.length}</b>
                      </p>
                      <p className="text-[11px] text-slate-500">
                        {cfg.jigglerSection.userActiveNotice}
                      </p>
                    </div>

                    <button
                      type="button"
                      disabled={testingMouse}
                      onClick={handleTestMouse}
                      className="inline-flex min-h-[42px] shrink-0 items-center justify-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-2 text-xs font-bold text-white hover:bg-emerald-700 cursor-pointer disabled:opacity-60"
                    >
                      {testingMouse ? (
                        <>
                          <Loader2 className="h-4 w-4 animate-spin" />
                          {cfg.jigglerSection.testingLabel}
                        </>
                      ) : (
                        <>
                          <MousePointerClick className="h-4 w-4" />
                          {cfg.jigglerSection.testButtonLabel}
                        </>
                      )}
                    </button>
                  </div>
                )}

                {lastTestResult && (
                  <div
                    className={`rounded-xl border p-3 text-xs ${
                      lastTestResult.ok
                        ? 'border-emerald-300 bg-white text-emerald-900'
                        : 'border-amber-300 bg-amber-50 text-amber-900'
                    }`}
                  >
                    <p className="font-bold">
                      {lastTestResult.ok
                        ? `Kiểm thử Win32 SendInput thành công (${lastTestResult.durationMs}ms):`
                        : `Kiểm thử Win32 SendInput chưa reset được bộ đếm rảnh (${lastTestResult.durationMs}ms):`}
                    </p>
                    <p className="mt-0.5 text-slate-700">
                      {lastTestResult.message} (Tọa độ trước: {lastTestResult.startX},{' '}
                      {lastTestResult.startY} → Tọa độ trả về: {lastTestResult.endX},{' '}
                      {lastTestResult.endY} • Idle={lastTestResult.lastInputIdleMs}ms
                      {typeof lastTestResult.sentCount === 'number'
                        ? ` • sent=${lastTestResult.sentCount}`
                        : ''}
                      {lastTestResult.win32Error
                        ? ` • Win32Err=${lastTestResult.win32Error}`
                        : ''}
                      )
                    </p>
                  </div>
                )}

                {jiggler?.lastError && (
                  <div className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-[13px] text-rose-800">
                    Cảnh báo worker giữ thức: {stripEmojis(jiggler.lastError)}
                  </div>
                )}
              </div>

              {/* Deep Thorough Profile Overview */}
              {flags.showDeepProfileCards && (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  {cfg.deepProfileCards.map((card) => (
                    <div
                      key={card.title}
                      className="rounded-xl border border-slate-200 bg-slate-50/70 p-3.5"
                    >
                      <p className="text-xs font-bold text-slate-900">
                        {card.title}
                      </p>
                      <p className="mt-1 text-xs leading-relaxed text-slate-600">
                        {card.detail}
                      </p>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {activeTab === 'queue' && (
            <div className="space-y-4">
              {/* Add Folder Form */}
              <form
                onSubmit={handleAddQueueFolder}
                className="rounded-2xl border border-slate-200 bg-slate-50/70 p-4 space-y-3"
              >
                <div>
                  <h3 className="text-sm font-bold text-slate-900">
                    {cfg.queueSection.title}
                  </h3>
                  <p className="text-xs text-slate-600">
                    {cfg.queueSection.subtitle}
                  </p>
                </div>

                {downloadedHotels.length > 0 && (
                  <div className="space-y-1.5">
                    <span className="text-[11px] font-semibold text-slate-600">
                      {cfg.queueSection.quickPickLabel}
                    </span>
                    <div className="flex flex-wrap gap-1.5">
                      {downloadedHotels.slice(0, 6).map((h) => (
                        <button
                          key={h.outputPath}
                          type="button"
                          onClick={() => {
                            setFolderPathInput(h.outputPath);
                            setDisplayNameInput(h.hotelFolder);
                          }}
                          className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-[13px] font-medium text-slate-700 hover:border-blue-300 hover:bg-blue-50 cursor-pointer"
                        >
                          {h.hotelFolder} ({h.imageCount})
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                  <input
                    type="text"
                    value={folderPathInput}
                    onChange={(e) => setFolderPathInput(e.target.value)}
                    placeholder={cfg.queueSection.folderPlaceholder}
                    className="sm:col-span-2 rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 focus:border-indigo-500 focus:outline-none"
                  />
                  <input
                    type="text"
                    value={displayNameInput}
                    onChange={(e) => setDisplayNameInput(e.target.value)}
                    placeholder={cfg.queueSection.namePlaceholder}
                    className="rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 focus:border-indigo-500 focus:outline-none"
                  />
                </div>

                <div className="space-y-1.5">
                  <span className="text-xs font-bold text-slate-700">
                    Chọn chuỗi bước chạy nối tiếp:
                  </span>
                  <div className="flex flex-wrap gap-2">
                    {cfg.stepsMeta.map((step) => {
                      const checked = selectedSteps.includes(step.key);
                      return (
                        <label
                          key={step.key}
                          className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-medium cursor-pointer transition ${
                            checked
                              ? 'border-indigo-400 bg-indigo-50 text-indigo-900'
                              : 'border-slate-200 bg-white text-slate-600'
                          }`}
                          title={step.description}
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleStep(step.key)}
                            className="accent-indigo-600"
                          />
                          {step.label}
                        </label>
                      );
                    })}
                  </div>
                </div>

                {selectedSteps.includes('google_flow_ultra') && (
                  <input
                    type="text"
                    value={flowUrlInput}
                    onChange={(e) => setFlowUrlInput(e.target.value)}
                    placeholder={cfg.queueSection.flowUrlPlaceholder}
                    className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 focus:border-indigo-500 focus:outline-none"
                  />
                )}

                <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                  <label className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={useAiClassify}
                      onChange={(e) => setUseAiClassify(e.target.checked)}
                      className="h-4 w-4 accent-indigo-600"
                    />
                    Dùng Gemini Turbo + kiểm chứng chéo 2 Model khi phân loại
                  </label>

                  <button
                    type="submit"
                    disabled={mutating}
                    className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl bg-slate-900 px-4 py-2 text-xs font-bold text-white hover:bg-slate-800 cursor-pointer disabled:opacity-60"
                  >
                    <Plus className="h-4 w-4" />
                    {cfg.queueSection.addButtonLabel}
                  </button>
                </div>
              </form>

              {/* Queue Action Toolbar */}
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-slate-200 bg-white p-3.5">
                <div className="text-xs font-semibold text-slate-700">
                  <ListChecks className="mr-1.5 inline h-4 w-4 text-indigo-600" />
                  {queue?.currentStepLabel ? stripEmojis(queue.currentStepLabel) : 'Sẵn sàng'}
                </div>
                <div className="flex flex-wrap gap-2">
                  {queueRunning ? (
                    <button
                      type="button"
                      onClick={handleStopQueue}
                      disabled={mutating}
                      className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl bg-rose-600 px-4 py-2 text-xs font-bold text-white hover:bg-rose-700 cursor-pointer"
                    >
                      <Square className="h-3.5 w-3.5" />
                      {cfg.queueSection.stopButtonLabel}
                    </button>
                  ) : (
                    <>
                      {hasIncompleteCheckpoint && (
                        <button
                          type="button"
                          onClick={() => handleStartQueue(true)}
                          disabled={mutating}
                          className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl bg-emerald-600 px-3.5 py-2 text-xs font-bold text-white hover:bg-emerald-700 cursor-pointer"
                        >
                          <Play className="h-3.5 w-3.5" />
                          {cfg.queueSection.resumeButtonLabel}
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => handleStartQueue(false)}
                        disabled={mutating || !queue?.items.length}
                        className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl bg-indigo-600 px-4 py-2 text-xs font-bold text-white hover:bg-indigo-700 cursor-pointer disabled:opacity-50"
                      >
                        <Moon className="h-3.5 w-3.5" />
                        {cfg.queueSection.startButtonLabel}
                      </button>
                      {queue && queue.items.length > 0 && (
                        <button
                          type="button"
                          onClick={handleResetCheckpoint}
                          disabled={mutating}
                          className="inline-flex min-h-[38px] items-center gap-1 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-100 cursor-pointer"
                        >
                          <RotateCcw className="h-3.5 w-3.5" />
                          {cfg.queueSection.resetCheckpointLabel}
                        </button>
                      )}
                    </>
                  )}
                </div>
              </div>

              {/* Queue Items */}
              <div className="space-y-2">
                {!queue || queue.items.length === 0 ? (
                  <div className="rounded-2xl border border-dashed border-slate-300 bg-slate-50/50 p-6 text-center text-xs text-slate-500">
                    {cfg.queueSection.emptyText}
                  </div>
                ) : (
                  queue.items.map((item, idx) => (
                    <div
                      key={item.id}
                      className={`rounded-2xl border p-3.5 ${
                        item.status === 'running'
                          ? 'border-indigo-300 bg-indigo-50/50'
                          : item.status === 'completed'
                            ? 'border-emerald-200 bg-emerald-50/40'
                            : item.status === 'failed'
                              ? 'border-rose-200 bg-rose-50/50'
                              : 'border-slate-200 bg-white'
                      }`}
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-xs font-bold text-slate-900">
                              #{idx + 1} {item.displayName}
                            </span>
                            <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-bold uppercase text-slate-700">
                              {item.status}
                            </span>
                            {typeof item.outputImagesCount === 'number' && (
                              <span className="text-[11px] font-semibold text-emerald-700">
                                ({item.inputImagesCount ?? '?'} →{' '}
                                {item.outputImagesCount} ảnh)
                              </span>
                            )}
                          </div>
                          <p className="mt-0.5 break-all text-[11px] text-slate-500">
                            {item.folderPath}
                          </p>
                          <div className="mt-2 flex flex-wrap gap-1.5">
                            {item.steps.map((s) => {
                              const done = item.completedSteps.includes(s);
                              const running = item.currentStep === s;
                              return (
                                <span
                                  key={s}
                                  className={`rounded-lg border px-2 py-0.5 text-[10px] font-semibold ${
                                    done
                                      ? 'border-emerald-300 bg-emerald-100 text-emerald-800'
                                      : running
                                        ? 'border-indigo-300 bg-indigo-100 text-indigo-800'
                                        : 'border-slate-200 bg-white text-slate-500'
                                  }`}
                                >
                                  {done ? 'Hoàn tất: ' : running ? 'Đang chạy: ' : ''}
                                  {cfg.stepsMeta.find((m) => m.key === s)
                                    ?.shortLabel || s}
                                </span>
                              );
                            })}
                          </div>
                          {item.error && (
                            <p className="mt-1.5 text-[13px] text-rose-700">
                              Cảnh báo: {stripEmojis(item.error)}
                            </p>
                          )}
                        </div>
                        {item.status !== 'running' && (
                          <button
                            type="button"
                            onClick={() => handleRemoveItem(item.id)}
                            className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-500 hover:border-rose-200 hover:bg-rose-50 hover:text-rose-600 cursor-pointer"
                            title="Xóa khỏi hàng đợi"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>
                    </div>
                  ))
                )}
              </div>

              {/* Live Queue Logs */}
              {queue && queue.logs.length > 0 && (
                <div className="max-h-44 overflow-y-auto rounded-xl border border-slate-200 bg-slate-900 p-3 font-mono text-[11px] text-slate-100 space-y-1">
                  {queue.logs.slice(-30).map((lg) => (
                    <div
                      key={lg.id}
                      className={
                        lg.level === 'error'
                          ? 'text-rose-300'
                          : lg.level === 'warn'
                            ? 'text-amber-300'
                            : lg.level === 'success'
                              ? 'text-emerald-300'
                              : 'text-slate-200'
                      }
                    >
                      [{new Date(lg.timestamp).toLocaleTimeString('vi-VN')}] {stripEmojis(lg.message || '')}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {activeTab === 'report' && (
            <div className="space-y-4">
              {!currentReport ? (
                <div className="rounded-2xl border border-dashed border-slate-300 bg-slate-50 p-8 text-center">
                  <Sunrise className="mx-auto h-8 w-8 text-amber-500" />
                  <h3 className="mt-2 text-sm font-bold text-slate-900">
                    {cfg.reportSection.emptyTitle}
                  </h3>
                  <p className="mt-1 text-xs text-slate-600">
                    {cfg.reportSection.emptyDesc}
                  </p>
                </div>
              ) : (
                <>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h3 className="text-sm font-bold text-slate-900">
                        {cfg.reportSection.title}
                      </h3>
                      <p className="text-[14px] text-slate-600">
                        {stripEmojis(currentReport.summaryText || '')}
                      </p>
                    </div>
                    {reports.length > 1 && (
                      <select
                        value={selectedReportIdx}
                        onChange={(e) =>
                          setSelectedReportIdx(Number(e.target.value))
                        }
                        className="rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700"
                      >
                        {reports.map((r, i) => (
                          <option key={r.reportId} value={i}>
                            {new Date(r.completedAt).toLocaleString('vi-VN')} (
                            {r.projects.length} dự án)
                          </option>
                        ))}
                      </select>
                    )}
                  </div>

                  {/* KPI Summary Grid */}
                  <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                    <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
                      <p className="text-[11px] font-semibold text-slate-500">
                        <Clock className="mr-1 inline h-3.5 w-3.5" />
                        Tổng thời gian
                      </p>
                      <p className="mt-1 text-base font-bold text-slate-900">
                        {formatDurationSec(currentReport.totalDurationSec)}
                      </p>
                    </div>
                    <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 p-3">
                      <p className="text-[11px] font-semibold text-emerald-700">
                        <MousePointerClick className="mr-1 inline h-3.5 w-3.5" />
                        Rê chuột giữ thức
                      </p>
                      <p className="mt-1 text-base font-bold text-emerald-900">
                        {currentReport.jigglesTriggered} lần
                      </p>
                    </div>
                    <div className="rounded-xl border border-indigo-200 bg-indigo-50/70 p-3">
                      <p className="text-[11px] font-semibold text-indigo-700">
                        <Wifi className="mr-1 inline h-3.5 w-3.5" />
                        Tự nối Wi-Fi / Retry
                      </p>
                      <p className="mt-1 text-base font-bold text-indigo-900">
                        {currentReport.networkRecoveriesCount} Wi-Fi •{' '}
                        {currentReport.flowAutoRetriesCount} Flow
                      </p>
                    </div>
                    <div className="rounded-xl border border-amber-200 bg-amber-50/70 p-3">
                      <p className="text-[11px] font-semibold text-amber-800">
                        <AlertTriangle className="mr-1 inline h-3.5 w-3.5" />
                        Ảnh cần xem tay
                      </p>
                      <p className="mt-1 text-base font-bold text-amber-900">
                        {currentReport.flaggedItems.length} mục
                      </p>
                    </div>
                  </div>

                  {/* Output Projects */}
                  <div className="space-y-2.5">
                    {currentReport.projects.map((p) => (
                      <div
                        key={p.folderPath}
                        className="flex flex-col gap-2.5 rounded-2xl border border-slate-200 bg-white p-3.5 sm:flex-row sm:items-center sm:justify-between"
                      >
                        <div className="min-w-0 space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            {p.status === 'completed' ? (
                              <CheckCircle2 className="h-4 w-4 text-emerald-600" />
                            ) : (
                              <AlertTriangle className="h-4 w-4 text-amber-600" />
                            )}
                            <span className="text-xs font-bold text-slate-900">
                              {p.displayName}
                            </span>
                            <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-semibold text-slate-700">
                              {p.inputCount} → {p.outputCount} ảnh (
                              {formatDurationSec(p.durationSec)})
                            </span>
                          </div>
                          <p className="break-all text-[11px] text-slate-500">
                            Đầu ra: {p.outputDirPath}
                          </p>
                          {p.error && (
                            <p className="text-[13px] text-rose-700">Lỗi: {stripEmojis(p.error)}</p>
                          )}
                        </div>
                        <button
                          type="button"
                          onClick={() => handleOpenFolder(p.outputDirPath)}
                          className="inline-flex min-h-[38px] shrink-0 items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-bold text-slate-800 hover:bg-slate-100 cursor-pointer"
                        >
                          <FolderOpen className="h-4 w-4 text-amber-600" />
                          {cfg.reportSection.openFolderLabel}
                        </button>
                      </div>
                    ))}
                  </div>

                  {/* Flagged Items */}
                  <div className="rounded-2xl border border-slate-200 bg-slate-50/70 p-4 space-y-2">
                    <h4 className="text-xs font-bold text-slate-900">
                      {cfg.reportSection.flaggedTitle}
                    </h4>
                    {currentReport.flaggedItems.length === 0 ? (
                      <p className="text-xs font-medium text-emerald-700">
                        {cfg.reportSection.noFlaggedText}
                      </p>
                    ) : (
                      <div className="max-h-56 space-y-1.5 overflow-y-auto">
                        {currentReport.flaggedItems.map((f) => (
                          <div
                            key={f.id}
                            className="rounded-xl border border-amber-200 bg-white p-2.5 text-xs"
                          >
                            <p className="font-semibold text-slate-900">
                              [{f.folderName} • {f.step}] {f.fileName || ''}
                            </p>
                            <p className="text-slate-600">{f.reason}</p>
                            {f.filePath && (
                              <p className="break-all text-[10px] text-slate-400">
                                {f.filePath}
                              </p>
                            )}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
