import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  CheckCircle2,
  KeyRound,
  Loader2,
  PlugZap,
  Plus,
  RefreshCw,
  ShieldCheck,
  Trash2,
  X,
  XCircle,
} from 'lucide-react';
import {
  addGeminiPoolKey,
  getGeminiPoolStatus,
  removeGeminiPoolKey,
  testGeminiKeyPool,
  toggleGeminiPoolKey,
} from '../services/api';
import {
  GeminiPoolStatusResponse,
  GeminiPoolTestResponse,
  ToastMessage,
} from '../types';
import { stripEmojis } from './bento/BentoPrimitives';

interface GeminiKeyPoolModalProps {
  open: boolean;
  onClose: () => void;
  overrideApiKey?: string;
  onOverrideApiKeyChange?: (next: string) => void;
  onPoolUpdated?: (status: GeminiPoolStatusResponse) => void;
  onNotify?: (type: ToastMessage['type'], text: string) => void;
}

export const GeminiKeyPoolModal: React.FC<GeminiKeyPoolModalProps> = ({
  open,
  onClose,
  overrideApiKey = '',
  onOverrideApiKeyChange,
  onPoolUpdated,
  onNotify,
}) => {
  const [pool, setPool] = useState<GeminiPoolStatusResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [testingPool, setTestingPool] = useState(false);
  const [testSummary, setTestSummary] = useState<GeminiPoolTestResponse | null>(
    null,
  );
  const [busyKeyId, setBusyKeyId] = useState<string | null>(null);

  const [newLabel, setNewLabel] = useState('');
  const [newApiKey, setNewApiKey] = useState('');
  const [newProjectNumber, setNewProjectNumber] = useState('');
  const [adding, setAdding] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const fetchPool = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const data = await getGeminiPoolStatus();
      setPool(data);
      onPoolUpdated?.(data);
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : 'Không tải được trạng thái Pool 6 Keys.',
      );
    } finally {
      setLoading(false);
    }
  }, [onPoolUpdated]);

  useEffect(() => {
    if (open) {
      void fetchPool();
    }
  }, [open, fetchPool]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const handleTestAll = async () => {
    setTestingPool(true);
    setErrorMsg(null);
    try {
      const res = await testGeminiKeyPool();
      setTestSummary(res);
      const fresh = await getGeminiPoolStatus();
      setPool(fresh);
      onPoolUpdated?.(fresh);
      onNotify?.(
        res.failedKeys === 0 ? 'success' : 'info',
        `Kiểm tra Pool: ${res.healthyKeys}/${res.totalKeys} Keys hoạt động tốt.`,
      );
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'Lỗi kiểm tra Pool API Keys.';
      setErrorMsg(msg);
      onNotify?.('error', msg);
    } finally {
      setTestingPool(false);
    }
  };

  const handleToggleKey = async (id: string, nextEnabled: boolean) => {
    setBusyKeyId(id);
    setErrorMsg(null);
    try {
      const next = await toggleGeminiPoolKey(id, { enabled: nextEnabled });
      setPool(next);
      onPoolUpdated?.(next);
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Không cập nhật được trạng thái Key.',
      );
    } finally {
      setBusyKeyId(null);
    }
  };

  const handleRemoveKey = async (id: string, label: string) => {
    if (!window.confirm(`Xóa API Key "${label}" khỏi Pool cân bằng tải?`)) {
      return;
    }
    setBusyKeyId(id);
    setErrorMsg(null);
    try {
      const next = await removeGeminiPoolKey(id);
      setPool(next);
      onPoolUpdated?.(next);
      onNotify?.('info', `Đã xóa "${label}" khỏi Pool.`);
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Không xóa được Key khỏi Pool.',
      );
    } finally {
      setBusyKeyId(null);
    }
  };

  const handleAddKey = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newApiKey.trim()) {
      setErrorMsg('Vui lòng dán chuỗi API Key (AQ. hoặc AIza...) trước khi thêm.');
      return;
    }
    setAdding(true);
    setErrorMsg(null);
    try {
      const next = await addGeminiPoolKey({
        label: newLabel.trim() || undefined,
        apiKey: newApiKey.trim(),
        projectNumber: newProjectNumber.trim() || undefined,
      });
      setPool(next);
      onPoolUpdated?.(next);
      setNewLabel('');
      setNewApiKey('');
      setNewProjectNumber('');
      onNotify?.('success', 'Đã thêm API Key mới vào Pool cân bằng tải 2 chiều.');
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Không thêm được Key mới.',
      );
    } finally {
      setAdding(false);
    }
  };

  const telemetry = pool?.telemetry;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-[2px]"
      onClick={onClose}
    >
      <div
        className="flex max-h-[90vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-slate-200 bg-gradient-to-r from-slate-900 via-indigo-950 to-slate-900 px-5 py-3.5 text-white">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-indigo-500/20 text-indigo-300 ring-1 ring-indigo-400/30">
              <KeyRound className="h-4 w-4" />
            </div>
            <div>
              <h3 className="text-sm font-bold">
                Quản lý Pool API Keys &amp; Ma trận Cân Bằng Tải 2 Chiều
              </h3>
              <p className="text-[11px] text-slate-300">
                Chia đều tải phẳng mượt theo trọng số Key × Model, tự né 429/503 từng ngăn riêng biệt
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-300 hover:bg-white/10 hover:text-white cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-5">
          {errorMsg && (
            <div className="rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-[14px] font-medium text-rose-700">
              Cảnh báo: {stripEmojis(errorMsg)}
            </div>
          )}

          {/* Top Telemetry Banner */}
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-indigo-200 bg-indigo-50/70 p-4">
            <div className="space-y-1">
              <div className="flex items-center gap-2 text-[14px] font-bold text-indigo-950">
                <Activity className="h-4 w-4 text-indigo-600" />
                <span>
                  {stripEmojis(
                    telemetry?.summaryBanner ||
                      'Đang nạp dữ liệu Ma trận Cân bằng tải...',
                  )}
                </span>
              </div>
              {telemetry && (
                <div className="flex flex-wrap items-center gap-2 text-[11px] text-indigo-800">
                  <span className="rounded-md bg-white px-2 py-0.5 font-semibold border border-indigo-200/80">
                    Keys bật: {telemetry.enabledKeys}/{telemetry.totalKeys}
                  </span>
                  <span className="rounded-md bg-white px-2 py-0.5 font-semibold border border-indigo-200/80">
                    Ngăn khỏe: {telemetry.healthySlots}/{telemetry.totalSlots}
                  </span>
                  {telemetry.coolingSlots > 0 && (
                    <span className="rounded-md bg-amber-100 px-2 py-0.5 font-semibold text-amber-900">
                      Đang hạ nhiệt: {telemetry.coolingSlots}
                    </span>
                  )}
                  <span className="rounded-md bg-white px-2 py-0.5 font-semibold border border-indigo-200/80">
                    Hôm nay ({telemetry.dateKey}): {telemetry.totalDailyRequests} reqs • Tải TB {telemetry.avgLoadPct}%
                  </span>
                </div>
              )}
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={loading}
                onClick={fetchPool}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer disabled:opacity-50"
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`}
                />
                Làm mới
              </button>
              <button
                type="button"
                disabled={testingPool || !pool || pool.keys.length === 0}
                onClick={handleTestAll}
                className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-bold text-white shadow-xs hover:bg-indigo-700 cursor-pointer disabled:opacity-50"
              >
                {testingPool ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <PlugZap className="h-3.5 w-3.5" />
                )}
                Kiểm tra sức khỏe toàn bộ Keys
              </button>
            </div>
          </div>

          {testSummary && (
            <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 px-3.5 py-2.5 text-xs text-emerald-950">
              <div className="flex items-center justify-between font-bold">
                <span className="inline-flex items-center gap-1.5">
                  <ShieldCheck className="h-4 w-4 text-emerald-600" />
                  Kết quả kiểm tra trực tiếp ({new Date(testSummary.testedAt).toLocaleTimeString('vi-VN')}):
                </span>
                <span>
                  {testSummary.healthyKeys}/{testSummary.totalKeys} Keys OK
                  {testSummary.failedKeys > 0
                    ? ` • ${testSummary.failedKeys} lỗi`
                    : ''}
                </span>
              </div>
            </div>
          )}

          {/* Keys List */}
          <div className="space-y-2.5">
            <h4 className="text-xs font-bold uppercase tracking-wide text-slate-500">
              Danh sách API Keys trong Pool ({pool?.keys.length ?? 0})
            </h4>

            {loading && !pool ? (
              <div className="flex items-center justify-center py-6 text-xs text-slate-500">
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                Đang tải danh sách Keys...
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
                {pool?.keys.map((k) => {
                  const keyStat = telemetry?.perKeyStats.find(
                    (s) => s.keyId === k.id,
                  );
                  return (
                    <div
                      key={k.id}
                      className={`flex flex-col justify-between gap-2 rounded-xl border p-3 text-xs transition ${
                        k.enabled
                          ? 'border-slate-200 bg-white'
                          : 'border-slate-200 bg-slate-50 opacity-70'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0 space-y-0.5">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-bold text-slate-900">
                              {k.label}
                            </span>
                            <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-slate-700">
                              {k.keyType === 'vertex_aq'
                                ? 'AQ.'
                                : k.keyType === 'aiza'
                                  ? 'AIza'
                                  : 'Custom'}
                            </span>
                            {k.projectNumber && (
                              <span
                                className="rounded bg-amber-50 px-1.5 py-0.5 font-mono text-[10px] text-amber-800 border border-amber-200"
                                title="Fallback Vertex Project ID gắn riêng cho Key này"
                              >
                                proj:{k.projectNumber}
                              </span>
                            )}
                          </div>
                          <div className="font-mono text-[11px] text-slate-500">
                            {k.maskedKey}
                          </div>
                        </div>

                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            disabled={busyKeyId === k.id}
                            onClick={() => handleToggleKey(k.id, !k.enabled)}
                            className={`rounded-lg px-2.5 py-1 text-[11px] font-bold cursor-pointer transition ${
                              k.enabled
                                ? 'bg-emerald-100 text-emerald-800 hover:bg-emerald-200'
                                : 'bg-slate-200 text-slate-600 hover:bg-slate-300'
                            }`}
                          >
                            {k.enabled ? 'Đang bật' : 'Đã tắt'}
                          </button>
                          <button
                            type="button"
                            disabled={
                              busyKeyId === k.id ||
                              (pool?.keys.length ?? 0) <= 1
                            }
                            onClick={() => handleRemoveKey(k.id, k.label)}
                            title="Xóa Key này khỏi Pool"
                            className="rounded-lg p-1.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600 cursor-pointer disabled:opacity-30"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-2 text-[11px]">
                        <span className="text-slate-600">
                          Hôm nay: <strong>{k.dailyRequests}</strong> reqs •{' '}
                          <strong className="text-emerald-700">
                            {k.activeSlots}
                          </strong>{' '}
                          slots khỏe
                          {keyStat ? ` • ${keyStat.loadPct}% tải` : ''}
                        </span>
                        {k.lastTestOk === true && (
                          <span className="inline-flex items-center gap-1 text-emerald-700 font-semibold">
                            <CheckCircle2 className="h-3 w-3" />
                            {k.lastTestLatencyMs}ms ({k.lastTestModel})
                          </span>
                        )}
                        {k.lastTestOk === false && (
                          <span
                            className="inline-flex items-center gap-1 text-rose-600 font-semibold truncate max-w-[200px]"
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
            )}
          </div>

          {/* Per-Model Load Telemetry */}
          {telemetry && telemetry.perModelStats.length > 0 && (
            <div className="space-y-2.5">
              <h4 className="text-xs font-bold uppercase tracking-wide text-slate-500">
                Phân bố tải theo Model ({telemetry.perModelStats.length} models)
              </h4>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
                {telemetry.perModelStats.map((m) => (
                  <div
                    key={m.modelId}
                    className="rounded-xl border border-slate-200 bg-slate-50/70 p-2.5 text-[11px] space-y-1.5"
                  >
                    <div className="flex items-center justify-between gap-1">
                      <span className="font-bold text-slate-800 truncate">
                        {m.shortLabel}
                      </span>
                      <span className="rounded bg-white px-1.5 py-0.5 text-[10px] font-semibold text-slate-600 border border-slate-200">
                        T{m.tier} • {m.softCapRpm}/{m.rpmLimit}rpm
                      </span>
                    </div>
                    <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-200">
                      <div
                        className="h-full rounded-full bg-indigo-500 transition-all"
                        style={{
                          width: `${Math.min(100, Math.max(4, m.loadPct))}%`,
                        }}
                      />
                    </div>
                    <div className="flex items-center justify-between text-[10px] text-slate-500">
                      <span>{m.dailyRequests} reqs</span>
                      <span>
                        {m.healthySlots}/{telemetry.enabledKeys} keys khỏe
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Add New Key Form */}
          <form
            onSubmit={handleAddKey}
            className="rounded-2xl border border-slate-200 bg-slate-50 p-4 space-y-3"
          >
            <div className="text-[14px] font-bold text-slate-800">
              Thêm API Key mới vào kho quản lý
            </div>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-12">
              <input
                type="text"
                value={newLabel}
                onChange={(e) => setNewLabel(e.target.value)}
                placeholder="Tên gợi nhớ (VD: Key #7)"
                className="sm:col-span-3 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs"
              />
              <input
                type="password"
                value={newApiKey}
                onChange={(e) => setNewApiKey(e.target.value)}
                placeholder="Dán API Key (AQ.... hoặc AIza....)"
                className="sm:col-span-5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-mono text-xs"
              />
              <input
                type="text"
                value={newProjectNumber}
                onChange={(e) => setNewProjectNumber(e.target.value)}
                placeholder="Project ID (tùy chọn)"
                className="sm:col-span-2 rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-mono text-xs"
              />
              <button
                type="submit"
                disabled={adding}
                className="sm:col-span-2 inline-flex items-center justify-center gap-1 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-bold text-white hover:bg-slate-800 cursor-pointer disabled:opacity-50"
              >
                {adding ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Plus className="h-3.5 w-3.5" />
                )}
                Thêm Key
              </button>
            </div>
          </form>

          {/* Optional Single-Run Override Input */}
          {onOverrideApiKeyChange && (
            <div className="rounded-xl border border-slate-200 bg-white p-3 text-xs space-y-1.5">
              <label className="block font-semibold text-slate-700">
                Key ghi đè tạm thời (tùy chọn — để trống để tự động xoay vòng tất cả {telemetry?.enabledKeys ?? 0} Keys):
              </label>
              <input
                type="password"
                value={overrideApiKey}
                onChange={(e) => onOverrideApiKeyChange(e.target.value)}
                placeholder="Để trống để dùng Cân bằng tải Ma trận 6 Keys × 8 Models..."
                className="w-full rounded-lg border border-slate-300 bg-slate-50 px-3 py-1.5 font-mono text-xs"
              />
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-end border-t border-slate-200 bg-slate-50 px-5 py-3">
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl bg-slate-900 px-4 py-2 text-xs font-bold text-white hover:bg-slate-800 cursor-pointer"
          >
            Đóng
          </button>
        </div>
      </div>
    </div>
  );
};
