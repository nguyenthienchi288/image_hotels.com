import React from 'react';
import {
  Eye,
  FileImage,
  FolderCheck,
  Globe,
  Loader2,
  Play,
  Sparkles,
  Square,
} from 'lucide-react';
import { AutoRenameConfig } from '../types';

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
  const isBusy = isRunning || isWaitingVerification;
  const isYanoljaUrl = /yanolja\.com/i.test(url);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!isBusy) onStart();
  };

  const sampleNum =
    autoRename.padLength > 1
      ? String(autoRename.startNumber || 1).padStart(autoRename.padLength, '0')
      : String(autoRename.startNumber || 1);
  const samplePreview = `LivingArea${autoRename.separator}${sampleNum}${autoRename.suffix || '_ai.jpg'}`;

  return (
    <section className="rounded-2xl border border-slate-800 bg-slate-900/80 p-5 shadow-xl backdrop-blur">
      <form onSubmit={handleSubmit} className="space-y-4">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-start">
          <div className="flex-1">
            <div className="relative">
              <Globe className="pointer-events-none absolute left-3.5 top-1/2 h-5 w-5 -translate-y-1/2 text-sky-400" />
              <input
                type="url"
                required
                disabled={isBusy}
                value={url}
                onChange={(e) => onUrlChange(e.target.value)}
                placeholder="Nhập đường dẫn khách sạn trên Hotels.com..."
                className="w-full rounded-xl border border-slate-700 bg-slate-950/90 py-3 pl-11 pr-4 text-sm text-slate-100 placeholder-slate-500 transition focus:border-sky-500 focus:outline-none focus:ring-2 focus:ring-sky-500/30 disabled:cursor-not-allowed disabled:opacity-60"
              />
            </div>
            <p className="mt-1.5 px-1 text-xs text-slate-400">
              Tự động chuyển đổi mọi link Hotels.com sang chuẩn ngôn ngữ Tiếng Anh (Folder &amp; Filename)
            </p>
            {isYanoljaUrl && onSwitchToYanolja && (
              <div className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
                <span>
                  Phát hiện bạn vừa dán link <strong>NOL Yanolja</strong>. Công cụ này nằm ở Tab riêng!
                </span>
                <button
                  type="button"
                  onClick={() => onSwitchToYanolja(url)}
                  className="rounded-lg bg-rose-500 px-3 py-1 font-semibold text-white transition hover:bg-rose-400"
                >
                  Chuyển nhanh sang Tab NOL Yanolja
                </button>
              </div>
            )}
          </div>

          <div className="flex items-center gap-2.5">
            <button
              type="submit"
              disabled={isBusy || !url.trim()}
              className="inline-flex items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-sky-500 to-indigo-600 px-5 py-3 text-sm font-semibold text-white shadow-lg shadow-sky-500/20 transition hover:from-sky-400 hover:to-indigo-500 disabled:cursor-not-allowed disabled:opacity-50"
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
                className="inline-flex items-center gap-1.5 rounded-xl border border-rose-500/40 bg-rose-500/15 px-4 py-3 text-sm font-semibold text-rose-300 transition hover:bg-rose-500/25"
              >
                <Square className="h-4 w-4 fill-current" />
                Dừng
              </button>
            )}
          </div>
        </div>

        {/* Hàng tùy chọn cơ bản */}
        <div className="flex flex-wrap items-center gap-6 border-t border-slate-800/80 pt-3.5 text-sm">
          <label className="flex cursor-pointer items-center gap-3 select-none">
            <button
              type="button"
              role="switch"
              aria-checked={visualMode}
              disabled={isBusy}
              onClick={() => onVisualModeChange(!visualMode)}
              className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors focus:outline-none disabled:opacity-50 ${
                visualMode ? 'bg-emerald-500' : 'bg-slate-700'
              }`}
            >
              <span
                className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${
                  visualMode ? 'translate-x-6' : 'translate-x-1'
                }`}
              />
            </button>
            <span className="flex items-center gap-1.5 text-slate-200">
              <Eye className="h-4 w-4 text-emerald-400" />
              Hiển thị cửa sổ Chrome khi chạy (Visual Mode)
            </span>
          </label>

          <label className="flex cursor-pointer items-center gap-2.5 select-none text-slate-200">
            <input
              type="checkbox"
              disabled={isBusy}
              checked={includeAllPhotos}
              onChange={(e) => onIncludeAllPhotosChange(e.target.checked)}
              className="h-4 w-4 rounded border-slate-600 bg-slate-950 text-sky-500 focus:ring-sky-500/40"
            />
            <FolderCheck className="h-4 w-4 text-sky-400" />
            Bao gồm cả thư mục &apos;Tất cả ảnh&apos;
          </label>
        </div>

        {/* Hàng tùy chọn xử lý & đặt tên ảnh tích hợp */}
        <div className="space-y-3 rounded-xl border border-slate-800/80 bg-slate-950/60 p-3.5 text-sm">
          <div className="flex flex-wrap items-center gap-6">
            <label className="flex cursor-pointer items-center gap-2.5 select-none text-slate-200">
              <input
                type="checkbox"
                disabled={isBusy}
                checked={convertToJpg}
                onChange={(e) => onConvertToJpgChange(e.target.checked)}
                className="h-4 w-4 rounded border-slate-600 bg-slate-950 text-emerald-500 focus:ring-emerald-500/40"
              />
              <FileImage className="h-4 w-4 text-emerald-400" />
              Đảm bảo chuyển mọi ảnh tải về sang định dạng{' '}
              <code className="rounded bg-slate-800 px-1.5 py-0.5 text-xs text-emerald-300">
                .JPG
              </code>{' '}
              chuẩn
            </label>

            <label className="flex cursor-pointer items-center gap-2.5 select-none text-slate-200">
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
                className="h-4 w-4 rounded border-slate-600 bg-slate-950 text-violet-500 focus:ring-violet-500/40"
              />
              <Sparkles className="h-4 w-4 text-violet-400" />
              Tự động đổi tên ảnh theo chuẩn{' '}
              <code className="rounded bg-slate-800 px-1.5 py-0.5 text-xs text-violet-300">
                [TênTab][Số]_ai.jpg
              </code>{' '}
              khi lưu
            </label>
          </div>

          {autoRename.enabled && (
            <div className="flex flex-wrap items-center gap-4 border-t border-slate-800/80 pt-3 text-xs text-slate-300">
              <label className="flex items-center gap-1.5">
                <span className="text-slate-400">Ký tự nối:</span>
                <select
                  disabled={isBusy}
                  value={autoRename.separator}
                  onChange={(e) =>
                    onAutoRenameChange({
                      ...autoRename,
                      separator: e.target.value as AutoRenameConfig['separator'],
                    })
                  }
                  className="rounded-lg border border-slate-700 bg-slate-900 px-2 py-1 text-slate-100"
                >
                  <option value="">Viết liền (&quot;&quot;)</option>
                  <option value="_">Gạch dưới (_)</option>
                  <option value="-">Gạch ngang (-)</option>
                  <option value=" ">Khoảng trắng ( )</option>
                </select>
              </label>

              <label className="flex items-center gap-1.5">
                <span className="text-slate-400">Định dạng số:</span>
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
                  className="rounded-lg border border-slate-700 bg-slate-900 px-2 py-1 text-slate-100"
                >
                  <option value={1}>1, 2, 3...</option>
                  <option value={2}>01, 02, 03...</option>
                  <option value={3}>001, 002, 003...</option>
                </select>
              </label>

              <label className="flex items-center gap-1.5">
                <span className="text-slate-400">Bắt đầu từ:</span>
                <input
                  type="number"
                  min={0}
                  disabled={isBusy}
                  value={autoRename.startNumber}
                  onChange={(e) =>
                    onAutoRenameChange({
                      ...autoRename,
                      startNumber: Math.max(0, Number(e.target.value) || 0),
                    })
                  }
                  className="w-16 rounded-lg border border-slate-700 bg-slate-900 px-2 py-1 text-slate-100"
                />
              </label>

              <label className="flex items-center gap-1.5">
                <span className="text-slate-400">Hậu tố:</span>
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
                  className="w-28 rounded-lg border border-slate-700 bg-slate-900 px-2 py-1 text-slate-100"
                />
              </label>

              <span className="ml-auto rounded-lg border border-violet-500/30 bg-violet-500/10 px-2.5 py-1 text-violet-200">
                Ví dụ: <strong>{samplePreview}</strong>
              </span>
            </div>
          )}
        </div>

        {errorMessage && (
          <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 px-4 py-2.5 text-sm text-rose-300">
            {errorMessage}
          </div>
        )}
      </form>
    </section>
  );
};
