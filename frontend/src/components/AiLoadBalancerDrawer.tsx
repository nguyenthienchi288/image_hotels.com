import React, { useEffect, useState } from 'react';
import {
  Activity,
  CheckCircle2,
  Cpu,
  KeyRound,
  Loader2,
  PlugZap,
  Plus,
  Power,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Sliders,
  Trash2,
  X,
  XCircle,
} from 'lucide-react';
import { AI_HUB_UI_CONFIG } from '../config/aiHubUiConfig';
import { useAiHub } from '../context/AiHubContext';
import { AiModelGroup, AiWorkflowLoadPreference } from '../types';
import { stripEmojis } from './bento/BentoPrimitives';

export const AiLoadBalancerDrawer: React.FC = () => {
  const {
    status,
    loading,
    mutating,
    testingKeys,
    lastTestResult,
    drawerOpen,
    closeDrawer,
    refreshStatus,
    toggleMaster,
    toggleWorkflow,
    setWorkflowPreference,
    patchLoadBalancer,
    toggleModelEnabled,
    resetLoadBalancer,
    addKey,
    toggleKey,
    removeKey,
    testAllKeys,
  } = useAiHub();

  const [activeTab, setActiveTab] = useState<'switches' | 'tuning' | 'keys'>(
    'switches',
  );
  const [newLabel, setNewLabel] = useState('');
  const [newApiKey, setNewApiKey] = useState('');
  const [newProjectNumber, setNewProjectNumber] = useState('');
  const [formErr, setFormErr] = useState<string | null>(null);

  useEffect(() => {
    if (!drawerOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeDrawer();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [drawerOpen, closeDrawer]);

  if (!drawerOpen) return null;

  const copy = AI_HUB_UI_CONFIG.drawer;
  const telemetry = status?.telemetry;
  const lb = status?.loadBalancer;
  const groups: AiModelGroup[] = [
    'vision_lite',
    'vision_standard',
    'text_only',
  ];

  const handleAddKeySubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormErr(null);
    if (!newApiKey.trim()) {
      setFormErr('Vui lòng nhập chuỗi API Key (AQ. hoặc AIza...) trước khi thêm.');
      return;
    }
    try {
      await addKey({
        label: newLabel.trim() || undefined,
        apiKey: newApiKey.trim(),
        projectNumber: newProjectNumber.trim() || undefined,
      });
      setNewLabel('');
      setNewApiKey('');
      setNewProjectNumber('');
    } catch (err) {
      setFormErr(err instanceof Error ? err.message : 'Không thêm được Key.');
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-slate-900/45 backdrop-blur-[1px]"
      onClick={closeDrawer}
    >
      <div
        className="flex h-full w-full max-w-2xl flex-col bg-white shadow-2xl border-l border-slate-200 overscroll-contain"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Top Header */}
        <div className="flex items-start justify-between gap-3 border-b border-slate-200 bg-slate-50 px-5 py-4 sm:px-6">
          <div className="min-w-0">
            <h2 className="text-xl sm:text-2xl font-bold text-slate-900 truncate">
              {copy.title}
            </h2>
            <p className="text-[14px] text-slate-500 mt-0.5">
              {copy.subtitle}
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              disabled={loading}
              onClick={() => void refreshStatus()}
              title={copy.keysSection.refreshButton}
              className="rounded-xl border border-slate-200 bg-white p-2 text-slate-600 hover:bg-slate-100 cursor-pointer disabled:opacity-50"
            >
              <RefreshCw
                className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`}
              />
            </button>
            <button
              type="button"
              onClick={closeDrawer}
              aria-label={copy.closeLabel}
              className="rounded-xl border border-slate-200 bg-white p-2 text-slate-600 hover:bg-slate-100 cursor-pointer"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Telemetry Summary Strip */}
        <div className="border-b border-slate-200 bg-white px-5 py-3 sm:px-6">
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-slate-200 bg-slate-50/80 px-4 py-2.5 text-[14px]">
            <div className="flex items-center gap-2 min-w-0">
              <Activity
                className={`h-4 w-4 shrink-0 ${
                  status?.masterEnabled ? 'text-emerald-600' : 'text-slate-400'
                }`}
              />
              <span className="font-semibold text-slate-800 truncate">
                {stripEmojis(telemetry?.summaryBanner || 'Đang tải trạng thái...')}
              </span>
            </div>
            {telemetry && (
              <div className="flex flex-wrap items-center gap-1.5 text-[12px] text-slate-600">
                <span className="rounded-lg bg-white px-2.5 py-0.5 border border-slate-200 font-semibold tabular-nums">
                  Keys: {telemetry.enabledKeys}/{telemetry.totalKeys}
                </span>
                <span className="rounded-lg bg-white px-2.5 py-0.5 border border-slate-200 font-semibold tabular-nums">
                  Models: {telemetry.enabledModels}/{telemetry.totalModels}
                </span>
                <span className="rounded-lg bg-white px-2.5 py-0.5 border border-slate-200 font-semibold tabular-nums">
                  Hôm nay: {telemetry.totalDailyRequests} reqs
                </span>
              </div>
            )}
          </div>

          {/* 3-Tab Switcher (Mobile Friendly) */}
          <div className="mt-2.5 grid grid-cols-3 gap-1.5 rounded-xl border border-slate-200 bg-slate-100 p-1 text-xs">
            <button
              type="button"
              onClick={() => setActiveTab('switches')}
              className={`flex items-center justify-center gap-1.5 rounded-lg px-2 py-1.5 font-semibold transition cursor-pointer ${
                activeTab === 'switches'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Power className="h-3.5 w-3.5 shrink-0" />
              <span className="truncate">Công tắc (7)</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('tuning')}
              className={`flex items-center justify-center gap-1.5 rounded-lg px-2 py-1.5 font-semibold transition cursor-pointer ${
                activeTab === 'tuning'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Sliders className="h-3.5 w-3.5 shrink-0" />
              <span className="truncate">Cân bằng tải</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('keys')}
              className={`flex items-center justify-center gap-1.5 rounded-lg px-2 py-1.5 font-semibold transition cursor-pointer ${
                activeTab === 'keys'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <KeyRound className="h-3.5 w-3.5 shrink-0" />
              <span className="truncate">
                6 API Keys ({telemetry?.enabledKeys ?? 0})
              </span>
            </button>
          </div>
        </div>

        {/* Scrollable Content */}
        <div className="flex-1 overflow-y-auto px-4 py-4 sm:px-5 space-y-5">
          {/* AREA 1: MASTER SWITCH & 7 WORKFLOW SWITCHES */}
          {activeTab === 'switches' && status && (
            <div className="space-y-4">
              <div
                className={`rounded-2xl border p-4 transition ${
                  status.masterEnabled
                    ? 'border-emerald-200 bg-emerald-50/60'
                    : 'border-slate-300 bg-slate-100'
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-bold text-slate-900">
                        {copy.masterSwitch.title}
                      </span>
                      <span
                        className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                          status.masterEnabled
                            ? 'bg-emerald-600 text-white'
                            : 'bg-slate-600 text-white'
                        }`}
                      >
                        {status.masterEnabled
                          ? copy.masterSwitch.onBadge
                          : copy.masterSwitch.offBadge}
                      </span>
                    </div>
                    <p className="text-xs text-slate-600">
                      {status.masterEnabled
                        ? copy.masterSwitch.onDesc
                        : copy.masterSwitch.offDesc}
                    </p>
                  </div>

                  <button
                    type="button"
                    disabled={mutating}
                    onClick={() => void toggleMaster()}
                    className={`inline-flex shrink-0 items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-bold shadow-xs transition cursor-pointer disabled:opacity-50 ${
                      status.masterEnabled
                        ? 'bg-emerald-600 text-white hover:bg-emerald-700'
                        : 'bg-slate-800 text-white hover:bg-slate-900'
                    }`}
                  >
                    <Power className="h-3.5 w-3.5" />
                    {status.masterEnabled ? 'BẬT (Bấm để Tắt)' : 'TẮT (Bấm để Bật)'}
                  </button>
                </div>
              </div>

              <div className="space-y-2.5">
                <h3 className="text-xs font-bold uppercase tracking-wide text-slate-500">
                  {copy.sections.switchesTitle}
                </h3>
                {AI_HUB_UI_CONFIG.workflows.map((wf) => {
                  const sw = status.workflowSwitches[wf.key];
                  const isOn = Boolean(sw?.enabled);
                  const effectivelyActive = status.masterEnabled && isOn;
                  return (
                    <div
                      key={wf.key}
                      className={`rounded-xl border p-3.5 transition ${
                        effectivelyActive
                          ? 'border-slate-200 bg-white'
                          : 'border-slate-200 bg-slate-50/70'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="text-xs sm:text-sm font-bold text-slate-900">
                              {wf.title}
                            </span>
                            <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] text-slate-600">
                              {wf.profileLabel}
                            </span>
                          </div>
                          <p className="text-[11px] text-slate-600">
                            {wf.description}
                          </p>
                          <p className="inline-flex items-center gap-1 text-[13px] text-slate-500">
                            <ShieldCheck className="h-3.5 w-3.5 text-emerald-600" />
                            <span>
                              Chế độ dự phòng Offline:{' '}
                              <span className="font-semibold text-slate-700">
                                {wf.offlineFallbackLabel}
                              </span>
                            </span>
                          </p>
                        </div>

                        <button
                          type="button"
                          disabled={mutating}
                          onClick={() => void toggleWorkflow(wf.key)}
                          className={`shrink-0 rounded-lg px-3 py-1.5 text-xs font-bold transition cursor-pointer disabled:opacity-50 ${
                            isOn
                              ? 'bg-blue-600 text-white hover:bg-blue-700'
                              : 'bg-slate-200 text-slate-700 hover:bg-slate-300'
                          }`}
                        >
                          {isOn ? 'BẬT' : 'TẮT'}
                        </button>
                      </div>

                      {AI_HUB_UI_CONFIG.visibilityFlags
                        .showPerWorkflowLoadPreference && (
                        <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-2 text-[11px]">
                          <span className="text-slate-500 font-medium">
                            Ưu tiên tải riêng:
                          </span>
                          <select
                            value={sw?.loadPreference || 'auto'}
                            disabled={mutating || !isOn}
                            onChange={(e) =>
                              void setWorkflowPreference(
                                wf.key,
                                e.target.value as AiWorkflowLoadPreference,
                              )
                            }
                            className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-[11px] font-semibold text-slate-700 disabled:opacity-50"
                          >
                            {AI_HUB_UI_CONFIG.loadPreferences.map((pref) => (
                              <option key={pref.id} value={pref.id}>
                                {pref.label}
                              </option>
                            ))}
                          </select>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* AREA 2: TUNABLE LOAD BALANCER + 10 MODELS GRID */}
          {activeTab === 'tuning' && lb && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-xs font-bold uppercase tracking-wide text-slate-500">
                  {copy.sections.tuningTitle}
                </h3>
                <button
                  type="button"
                  disabled={mutating}
                  onClick={() => void resetLoadBalancer()}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer disabled:opacity-50"
                >
                  <RotateCcw className="h-3 w-3" />
                  {copy.tuningControls.resetButton}
                </button>
              </div>

              {/* 4 Strategy Cards */}
              <div className="space-y-1.5">
                <label className="text-xs font-bold text-slate-800">
                  {copy.tuningControls.strategyLabel}
                </label>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  {AI_HUB_UI_CONFIG.strategies.map((st) => {
                    const selected = lb.strategy === st.id;
                    return (
                      <button
                        key={st.id}
                        type="button"
                        disabled={mutating}
                        onClick={() =>
                          void patchLoadBalancer({ strategy: st.id })
                        }
                        className={`rounded-xl border p-3 text-left transition cursor-pointer disabled:opacity-50 ${
                          selected
                            ? 'border-blue-600 bg-blue-50/70 shadow-xs'
                            : 'border-slate-200 bg-white hover:bg-slate-50'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-bold text-slate-900">
                            {st.title}
                          </span>
                          {st.badge && (
                            <span className="rounded bg-blue-100 px-1.5 py-0.5 text-[10px] font-bold text-blue-700">
                              {st.badge}
                            </span>
                          )}
                        </div>
                        <p className="mt-1 text-[11px] text-slate-600 leading-relaxed">
                          {st.description}
                        </p>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Sliders & Pacing */}
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3 space-y-1.5">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-bold text-slate-800">
                      {copy.tuningControls.safetyCapLabel}
                    </span>
                    <span className="font-mono font-bold text-blue-700">
                      {lb.safetyCapPercent}%
                    </span>
                  </div>
                  <input
                    type="range"
                    min={35}
                    max={90}
                    step={5}
                    value={lb.safetyCapPercent}
                    disabled={mutating}
                    onChange={(e) =>
                      void patchLoadBalancer({
                        safetyCapPercent: Number(e.target.value),
                      })
                    }
                    className="w-full accent-blue-600"
                  />
                  <p className="text-[11px] text-slate-500">
                    {copy.tuningControls.safetyCapHint}
                  </p>
                </div>

                <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3 space-y-1.5">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-bold text-slate-800">
                      {copy.tuningControls.concurrencyLabel}
                    </span>
                    <span className="font-mono font-bold text-blue-700">
                      {lb.globalMaxConcurrency} luồng
                    </span>
                  </div>
                  <input
                    type="range"
                    min={1}
                    max={8}
                    step={1}
                    value={lb.globalMaxConcurrency}
                    disabled={mutating}
                    onChange={(e) =>
                      void patchLoadBalancer({
                        globalMaxConcurrency: Number(e.target.value),
                      })
                    }
                    className="w-full accent-blue-600"
                  />
                  <p className="text-[11px] text-slate-500">
                    {copy.tuningControls.concurrencyHint}
                  </p>
                </div>
              </div>

              {/* Pacing & Cooldown */}
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="rounded-xl border border-slate-200 bg-white p-3 space-y-2">
                  <div className="text-xs font-bold text-slate-800">
                    {copy.tuningControls.pacingLabel}
                  </div>
                  <div className="grid grid-cols-3 gap-1.5">
                    {AI_HUB_UI_CONFIG.pacingOptions.map((opt) => (
                      <button
                        key={opt.value}
                        type="button"
                        disabled={mutating}
                        onClick={() =>
                          void patchLoadBalancer({ pacingScale: opt.value })
                        }
                        className={`rounded-lg border px-2 py-1.5 text-[11px] font-bold cursor-pointer transition ${
                          lb.pacingScale === opt.value
                            ? 'border-blue-600 bg-blue-600 text-white'
                            : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100'
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="rounded-xl border border-slate-200 bg-white p-3 space-y-1.5">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-bold text-slate-800">
                      {copy.tuningControls.cooldownLabel}
                    </span>
                    <span className="font-mono font-bold text-blue-700">
                      {lb.cooldownOnErrorSec}s
                    </span>
                  </div>
                  <input
                    type="range"
                    min={10}
                    max={120}
                    step={5}
                    value={lb.cooldownOnErrorSec}
                    disabled={mutating}
                    onChange={(e) =>
                      void patchLoadBalancer({
                        cooldownOnErrorSec: Number(e.target.value),
                      })
                    }
                    className="w-full accent-blue-600"
                  />
                  <p className="text-[11px] text-slate-500">
                    Mặc định 30s cho lỗi phút (429/503) • {lb.dailyCooldownMin} phút nếu hết ngày.
                  </p>
                </div>
              </div>

              {/* Auto Offline Fallback Switch */}
              <label className="flex items-center justify-between gap-3 rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs cursor-pointer">
                <span className="font-semibold text-slate-800">
                  {copy.tuningControls.autoFallbackLabel}
                </span>
                <input
                  type="checkbox"
                  checked={lb.autoFallbackOffline}
                  disabled={mutating}
                  onChange={(e) =>
                    void patchLoadBalancer({
                      autoFallbackOffline: e.target.checked,
                    })
                  }
                  className="h-4 w-4 rounded border-slate-300 text-blue-600"
                />
              </label>

              {/* 10 Models Enable/Disable + Live Load Bars */}
              {AI_HUB_UI_CONFIG.visibilityFlags.showModelToggleGrid &&
                telemetry && (
                  <div className="space-y-3 pt-1">
                    <h4 className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wide text-slate-500">
                      <Cpu className="h-3.5 w-3.5" />
                      {copy.tuningControls.modelsToggleTitle}
                    </h4>
                    {groups.map((grp) => {
                      const models = telemetry.perModelStats.filter(
                        (m) => m.group === grp,
                      );
                      if (models.length === 0) return null;
                      const grpMeta = AI_HUB_UI_CONFIG.modelGroups[grp];
                      return (
                        <div key={grp} className="space-y-1.5">
                          <span
                            className={`inline-block rounded-md border px-2 py-0.5 text-[10px] font-bold ${grpMeta.badgeClass}`}
                          >
                            {grpMeta.title}
                          </span>
                          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                            {models.map((m) => (
                              <div
                                key={m.modelId}
                                className={`rounded-xl border p-2.5 text-xs space-y-1.5 ${
                                  m.enabled
                                    ? 'border-slate-200 bg-white'
                                    : 'border-slate-200 bg-slate-100 opacity-65'
                                }`}
                              >
                                <div className="flex items-center justify-between gap-2">
                                  <div className="min-w-0">
                                    <div className="font-bold text-slate-900 truncate">
                                      {m.modelId}
                                    </div>
                                    <div className="text-[10px] text-slate-500">
                                      {m.softCapRpm}/{m.rpmLimit} RPM •{' '}
                                      {(m.minSpacingMs / 1000).toFixed(1)}s nhịp
                                    </div>
                                  </div>
                                  <button
                                    type="button"
                                    disabled={mutating}
                                    onClick={() =>
                                      void toggleModelEnabled(m.modelId)
                                    }
                                    className={`shrink-0 rounded-md px-2 py-0.5 text-[10px] font-bold cursor-pointer ${
                                      m.enabled
                                        ? 'bg-emerald-100 text-emerald-800 hover:bg-emerald-200'
                                        : 'bg-slate-200 text-slate-600 hover:bg-slate-300'
                                    }`}
                                  >
                                    {m.enabled ? 'Bật' : 'Tắt'}
                                  </button>
                                </div>
                                <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-200">
                                  <div
                                    className="h-full rounded-full bg-blue-600 transition-all"
                                    style={{
                                      width: `${Math.min(100, Math.max(m.dailyRequests > 0 ? 4 : 0, m.loadPct))}%`,
                                    }}
                                  />
                                </div>
                                <div className="flex items-center justify-between text-[10px] text-slate-500">
                                  <span>
                                    {m.dailyRequests} reqs ({m.loadPct}%)
                                  </span>
                                  <span>
                                    {m.healthySlots}/{telemetry.enabledKeys}{' '}
                                    keys khỏe
                                  </span>
                                </div>
                              </div>
                            ))}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
            </div>
          )}

          {/* AREA 3: 6 API KEYS + LIVE TELEMETRY + TEST ALL */}
          {activeTab === 'keys' && status && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-xs font-bold uppercase tracking-wide text-slate-500">
                  {copy.sections.keysTitle}
                </h3>
                <button
                  type="button"
                  disabled={testingKeys || status.keys.length === 0}
                  onClick={() => void testAllKeys()}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-blue-600 px-3 py-1.5 text-xs font-bold text-white shadow-xs hover:bg-blue-700 cursor-pointer disabled:opacity-50"
                >
                  {testingKeys ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <PlugZap className="h-3.5 w-3.5" />
                  )}
                  {testingKeys
                    ? copy.keysSection.testingLabel
                    : copy.keysSection.testAllButton}
                </button>
              </div>

              {lastTestResult && (
                <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 px-3 py-2 text-xs text-emerald-950 flex flex-wrap items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 font-bold">
                    <ShieldCheck className="h-4 w-4 text-emerald-600" />
                    Kiểm tra trực tiếp lúc{' '}
                    {new Date(lastTestResult.testedAt).toLocaleTimeString('vi-VN')}
                    :
                  </span>
                  <span className="font-bold">
                    {lastTestResult.healthyKeys}/{lastTestResult.totalKeys} Keys OK
                  </span>
                </div>
              )}

              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                {status.keys.map((k) => {
                  const keyStat = telemetry?.perKeyStats.find(
                    (s) => s.keyId === k.id,
                  );
                  return (
                    <div
                      key={k.id}
                      className={`rounded-xl border p-3 text-xs space-y-2 ${
                        k.enabled
                          ? 'border-slate-200 bg-white'
                          : 'border-slate-200 bg-slate-50 opacity-70'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-bold text-slate-900 truncate">
                              {k.label}
                            </span>
                            <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-slate-700">
                              {k.keyType === 'vertex_aq'
                                ? 'AQ.'
                                : k.keyType === 'aiza'
                                  ? 'AIza'
                                  : 'Key'}
                            </span>
                            {k.projectNumber && (
                              <span className="rounded bg-amber-50 px-1.5 py-0.5 font-mono text-[10px] text-amber-800 border border-amber-200">
                                proj:{k.projectNumber}
                              </span>
                            )}
                          </div>
                          <div className="font-mono text-[11px] text-slate-500 mt-0.5">
                            {k.maskedKey}
                          </div>
                        </div>
                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            disabled={mutating}
                            onClick={() => void toggleKey(k.id, !k.enabled)}
                            className={`rounded-lg px-2 py-1 text-[11px] font-bold cursor-pointer ${
                              k.enabled
                                ? 'bg-emerald-100 text-emerald-800 hover:bg-emerald-200'
                                : 'bg-slate-200 text-slate-600 hover:bg-slate-300'
                            }`}
                          >
                            {k.enabled ? 'Bật' : 'Tắt'}
                          </button>
                          <button
                            type="button"
                            disabled={mutating || status.keys.length <= 1}
                            onClick={() => {
                              if (
                                window.confirm(
                                  `Xóa Key "${k.label}" khỏi Pool?`,
                                )
                              ) {
                                void removeKey(k.id, k.label);
                              }
                            }}
                            className="rounded-lg p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600 cursor-pointer disabled:opacity-30"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>

                      <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-200">
                        <div
                          className="h-full rounded-full bg-emerald-500 transition-all"
                          style={{
                            width: `${Math.min(100, Math.max((keyStat?.dailyRequests ?? 0) > 0 ? 5 : 0, keyStat?.loadPct ?? 0))}%`,
                          }}
                        />
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-1 text-[11px] text-slate-600">
                        <span>
                          Hôm nay: <strong>{k.dailyRequests}</strong> reqs •{' '}
                          {keyStat?.loadPct ?? 0}% tải
                        </span>
                        {k.lastTestOk === true && (
                          <span className="inline-flex items-center gap-1 text-emerald-700 font-semibold">
                            <CheckCircle2 className="h-3 w-3" />
                            {k.lastTestLatencyMs}ms ({k.lastTestModel})
                          </span>
                        )}
                        {k.lastTestOk === false && (
                          <span
                            className="inline-flex items-center gap-1 text-rose-600 font-semibold truncate max-w-[170px]"
                            title={k.lastTestError}
                          >
                            <XCircle className="h-3 w-3 shrink-0" />
                            {k.lastTestError || 'Lỗi'}
                          </span>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>

              {AI_HUB_UI_CONFIG.visibilityFlags.showAddKeyForm && (
                <form
                  onSubmit={handleAddKeySubmit}
                  className="rounded-xl border border-slate-200 bg-slate-50 p-3.5 space-y-2.5"
                >
                  <div className="text-xs font-bold text-slate-800">
                    {copy.keysSection.addTitle}
                  </div>
                  {formErr && (
                    <p className="text-[13px] font-semibold text-rose-600">
                      Cảnh báo: {formErr}
                    </p>
                  )}
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-12">
                    <input
                      type="text"
                      value={newLabel}
                      onChange={(e) => setNewLabel(e.target.value)}
                      placeholder={copy.keysSection.labelPlaceholder}
                      className="sm:col-span-3 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs"
                    />
                    <input
                      type="password"
                      value={newApiKey}
                      onChange={(e) => setNewApiKey(e.target.value)}
                      placeholder={copy.keysSection.keyPlaceholder}
                      className="sm:col-span-5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-mono text-xs"
                    />
                    <input
                      type="text"
                      value={newProjectNumber}
                      onChange={(e) => setNewProjectNumber(e.target.value)}
                      placeholder={copy.keysSection.projectPlaceholder}
                      className="sm:col-span-2 rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-mono text-xs"
                    />
                    <button
                      type="submit"
                      disabled={mutating}
                      className="sm:col-span-2 inline-flex items-center justify-center gap-1 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-bold text-white hover:bg-slate-800 cursor-pointer disabled:opacity-50"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      {copy.keysSection.addButton}
                    </button>
                  </div>
                </form>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
