import React, { useState } from 'react';
import {
  ChevronDown,
  ChevronUp,
  Eye,
  FileImage,
  FolderCheck,
  Globe,
  Loader2,
  Play,
  Settings2,
  Sparkles,
  Square,
} from 'lucide-react';
import { AutoRenameConfig } from '../types';
import { TaskApiToggleBar } from './TaskApiToggleBar';

interface ControlPanelProps {
  url: string;
  onUrlChange: (value: string) => void;
  visualMode: boolean;
  onVisualModeChange: (value: boolean) => void;
  includeAllPhotos: boolean;
  onIncludeAllPhotosChange: (value: boolean) => void;
  convertToJpg: boolean;
  onConvertToJpgChange: (value: boolean) => void;
  autoRename: AutoRenameConfig;
  onAutoRenameChange: (value: AutoRenameConfig) => void;
  isRunning: boolean;
  isWaitingVerification?: boolean;
  onStart: () => void;
  onStop: () => void;
  onSwitchToYanolja?: (url: string) => void;
  errorMessage?: string | null;
}

export const ControlPanel: React.FC<ControlPanelProps> = ({
  url,
  onUrlChange,
  visualMode,
  onVisualModeChange,
  includeAllPhotos,
  onIncludeAllPhotosChange,
  convertToJpg,
  onConvertToJpgChange,
  autoRename,
  onAutoRenameChange,
  isRunning,
  isWaitingVerification = false,
  onStart,
  onStop,
  onSwitchToYanolja,
  errorMessage,
}) => {
  const [showAdvanced, setShowAdvanced] = useState(false);

  const isBusy = isRunning || isWaitingVerification;
  const isYanoljaUrl = /yanolja\.com/i.test(url);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!isBusy) onStart();
  };

  const handleInputChange = (val: string) => {
    onUrlChange(val);
    if (/yanolja\.com/i.test(val) && onSwitchToYanolja) {
      onSwitchToYanolja(val);
    }
  };

  const sampleNum =
    autoRename.padLength > 1
      ? String(autoRename.startNumber || 1).padStart(autoRename.padLength, '0')
      : String(autoRename.startNumber || 1);
  const samplePreview = `LivingArea${autoRename.separator}${sampleNum}${autoRename.suffix || '_ai.jpg'}`;

  return (
    <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm space-y-4">
      <TaskApiToggleBar workflowKey="step1_scraper_translate" />
      <form onSubmit={handleSubmit} className="space-y-4">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-start">
          <div className="flex-1">
            <div className="relative">
              <Globe className="pointer-events-none absolute left-3.5 top-1/2 h-5 w-5 -translate-y-1/2 text-blue-600" />
              <input
                type="url"
                required
                disabled={isBusy}
                value={url}
                onChange={(e) => handleInputChange(e.target.value)}
                placeholder="Dán đường dẫn khách sạn Hotels.com (tự nhận diện link NOL Yanolja)..."
                className="w-full rounded-xl border border-slate-200 bg-slate-50 py-3 pl-11 pr-4 text-sm text-slate-900 placeholder-slate-400 transition focus:border-blue-500 focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-500/20 disabled:cursor-not-allowed disabled:opacity-60"
              />
            </div>
            <p className="mt-1.5 px-1 text-xs text-slate-500">
              Tự động chuẩn hóa link Hotels.com sang Tiếng Anh (Folder &amp; Filename).
            </p>
            {isYanoljaUrl && onSwitchToYanolja && (
              <div className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-blue-200 bg-blue-50 px-3 py-2 text-xs text-blue-800">
                <span>
                  Phát hiện đường dẫn <strong>NOL Yanolja</strong> — bấm để chuyển sang chế độ NOL Yanolja.
                </span>
                <button
                  type="button"
                  onClick={() => onSwitchToYanolja(url)}
                  className="rounded-lg bg-blue-600 px-3 py-1 font-semibold text-white transition hover:bg-blue-700"
                >
                  Chuyển sang NOL Yanolja
                </button>
              </div>
            )}
          </div>

          <div className="flex items-center gap-2.5">
            <button
              type="submit"
              disabled={isBusy || !url.trim()}
              className="inline-flex items-center justify-center gap-2 rounded-xl bg-blue-600 px-5 py-3 text-sm font-semibold text-white shadow-sm transition hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {isBusy ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  {isWaitingVerification
                    ? 'Đang chờ xác minh trên Chrome...'
                    : 'Đang chạy...'}
                </>
              ) : (
                <>
                  <Play className="h-4 w-4 fill-current" />
                  Bắt đầu chạy &amp; Tải ảnh
                </>
              )}
            </button>

            {isBusy && (
              <button
                type="button"
                onClick={onStop}
                className="inline-flex items-center gap-1.5 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm font-semibold text-rose-700 transition hover:bg-rose-100"
              >
                <Square className="h-4 w-4 fill-current" />
                Dừng
              </button>
            )}
          </div>
        </div>

        {/* Tùy chọn nâng cao (mặc định thu gọn) */}
        <div className="border-t border-slate-100 pt-3">
          <button
            type="button"
            onClick={() => setShowAdvanced((prev) => !prev)}
            className="inline-flex items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-medium text-slate-700 transition hover:bg-slate-100"
          >
            <Settings2 className="h-3.5 w-3.5 text-slate-500" />
            <span>⚙️ Tùy chọn nâng cao</span>
            <span className="text-slate-400">
              ({visualMode ? 'Chrome Visual' : 'Headless'} •{' '}
              {convertToJpg ? 'Convert .JPG' : 'Giữ gốc'}
              {autoRename.enabled ? ' • Đổi tên _ai.jpg' : ''})
            </span>
            {showAdvanced ? (
              <ChevronUp className="h-3.5 w-3.5 text-slate-400" />
            ) : (
              <ChevronDown className="h-3.5 w-3.5 text-slate-400" />
            )}
          </button>

          {showAdvanced && (
            <div className="mt-3 space-y-3 rounded-xl border border-slate-200 bg-slate-50 p-4 text-xs text-slate-700">
              <div className="flex flex-wrap items-center gap-6">
                <label className="flex cursor-pointer items-center gap-2.5 select-none">
                  <button
                    type="button"
                    role="switch"
                    aria-checked={visualMode}
                    disabled={isBusy}
                    onClick={() => onVisualModeChange(!visualMode)}
                    className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors focus:outline-none disabled:opacity-50 ${
                      visualMode ? 'bg-blue-600' : 'bg-slate-300'
                    }`}
                  >
                    <span
                      className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white transition-transform ${
                        visualMode ? 'translate-x-5' : 'translate-x-0.5'
                      }`}
                    />
                  </button>
                  <span className="flex items-center gap-1.5 font-medium text-slate-700">
                    <Eye className="h-3.5 w-3.5 text-blue-600" />
                    Hiển thị cửa sổ Chrome khi chạy (Visual Mode)
                  </span>
                </label>

                <label className="flex cursor-pointer items-center gap-2 select-none">
                  <input
                    type="checkbox"
                    disabled={isBusy}
                    checked={includeAllPhotos}
                    onChange={(e) =>
                      onIncludeAllPhotosChange(e.target.checked)
                    }
                    className="h-4 w-4 rounded border-slate-300 text-blue-600"
                  />
                  <FolderCheck className="h-3.5 w-3.5 text-blue-600" />
                  Bao gồm cả thư mục &apos;All Photos&apos;
                </label>
              </div>

              <div className="flex flex-wrap items-center gap-6 border-t border-slate-200 pt-3">
                <label className="flex cursor-pointer items-center gap-2 select-none">
                  <input
                    type="checkbox"
                    disabled={isBusy}
                    checked={convertToJpg}
                    onChange={(e) => onConvertToJpgChange(e.target.checked)}
                    className="h-4 w-4 rounded border-slate-300 text-blue-600"
                  />
                  <FileImage className="h-3.5 w-3.5 text-emerald-600" />
                  Chuyển toàn bộ ảnh tải về sang{' '}
                  <code className="rounded bg-white px-1.5 py-0.5 font-semibold text-emerald-700 border border-slate-200">
                    .JPG
                  </code>
                </label>

                <label className="flex cursor-pointer items-center gap-2 select-none">
                  <input
                    type="checkbox"
                    disabled={isBusy}
                    checked={autoRename.enabled}
                    onChange={(e) =>
                      onAutoRenameChange({
                        ...autoRename,
                        enabled: e.target.checked,
                      })
                    }
                    className="h-4 w-4 rounded border-slate-300 text-blue-600"
                  />
                  <Sparkles className="h-3.5 w-3.5 text-blue-600" />
                  Tự động đổi tên chuẩn{' '}
                  <code className="rounded bg-white px-1.5 py-0.5 font-semibold text-blue-700 border border-slate-200">
                    [TênTab][Số]_ai.jpg
                  </code>
                </label>
              </div>

              {autoRename.enabled && (
                <div className="flex flex-wrap items-center gap-4 border-t border-slate-200 pt-3">
                  <label className="flex items-center gap-1.5">
                    <span className="text-slate-500">Ký tự nối:</span>
                    <select
                      disabled={isBusy}
                      value={autoRename.separator}
                      onChange={(e) =>
                        onAutoRenameChange({
                          ...autoRename,
                          separator: e.target
                            .value as AutoRenameConfig['separator'],
                        })
                      }
                      className="rounded-lg border border-slate-200 bg-white px-2 py-1 text-slate-900"
                    >
                      <option value="">Viết liền (&quot;&quot;)</option>
                      <option value="_">Gạch dưới (_)</option>
                      <option value="-">Gạch ngang (-)</option>
                      <option value=" ">Khoảng trắng ( )</option>
                    </select>
                  </label>

                  <label className="flex items-center gap-1.5">
                    <span className="text-slate-500">Định dạng số:</span>
                    <select
                      disabled={isBusy}
                      value={autoRename.padLength}
                      onChange={(e) =>
                        onAutoRenameChange({
                          ...autoRename,
                          padLength: Number(
                            e.target.value,
                          ) as AutoRenameConfig['padLength'],
                        })
                      }
                      className="rounded-lg border border-slate-200 bg-white px-2 py-1 text-slate-900"
                    >
                      <option value={1}>1, 2, 3...</option>
                      <option value={2}>01, 02, 03...</option>
                      <option value={3}>001, 002, 003...</option>
                    </select>
                  </label>

                  <label className="flex items-center gap-1.5">
                    <span className="text-slate-500">Bắt đầu từ:</span>
                    <input
                      type="number"
                      min={0}
                      disabled={isBusy}
                      value={autoRename.startNumber}
                      onChange={(e) =>
                        onAutoRenameChange({
                          ...autoRename,
                          startNumber: Math.max(
                            0,
                            Number(e.target.value) || 0,
                          ),
                        })
                      }
                      className="w-16 rounded-lg border border-slate-200 bg-white px-2 py-1 text-slate-900"
                    />
                  </label>

                  <label className="flex items-center gap-1.5">
                    <span className="text-slate-500">Hậu tố:</span>
                    <input
                      type="text"
                      disabled={isBusy}
                      value={autoRename.suffix}
                      onChange={(e) =>
                        onAutoRenameChange({
                          ...autoRename,
                          suffix: e.target.value,
                        })
                      }
                      className="w-28 rounded-lg border border-slate-200 bg-white px-2 py-1 text-slate-900"
                    />
                  </label>

                  <span className="ml-auto rounded-lg border border-blue-200 bg-blue-50 px-2.5 py-1 text-blue-700">
                    Ví dụ: <strong>{samplePreview}</strong>
                  </span>
                </div>
              )}
            </div>
          )}
        </div>

        {errorMessage && (
          <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-2.5 text-sm text-rose-700">
            {errorMessage}
          </div>
        )}
      </form>
    </section>
  );
};
