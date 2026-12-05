import React from 'react';
import { AlertTriangle, CheckCircle2, Terminal, Trash2, X } from 'lucide-react';
import {
  AskResolutionFallbackPayload,
  FallbackResolutionChoice,
  FlowLogEntry,
  FlowTaskState,
} from '../../types';

interface FlowLogsAndModalsProps {
  logs: FlowLogEntry[];
  logBoxRef: React.RefObject<HTMLDivElement>;
  onClearLogs: () => void;
  completionModal: {
    title: string;
    message: string;
    state: FlowTaskState;
  } | null;
  onCloseCompletion: () => void;
  pendingFallbackPrompt: AskResolutionFallbackPayload | null;
  applyToAllFallback: boolean;
  onChangeApplyToAll: (v: boolean) => void;
  onReplyResolutionFallback: (choice: FallbackResolutionChoice) => void;
}

export const FlowLogsAndModals: React.FC<FlowLogsAndModalsProps> = ({
  logs,
  logBoxRef,
  onClearLogs,
  completionModal,
  onCloseCompletion,
  pendingFallbackPrompt,
  applyToAllFallback,
  onChangeApplyToAll,
  onReplyResolutionFallback,
}) => {
  return (
    <>
      <section className="overflow-hidden rounded-3xl border border-slate-200/80 bg-white shadow-[0_2px_12px_rgba(15,23,42,0.03)]">
        <div className="flex items-center justify-between border-b border-slate-200 px-6 py-4">
          <div className="flex items-center gap-2.5 text-lg font-bold text-slate-900">
            <Terminal className="h-5 w-5 text-blue-600" />
            Nhật ký Google Flow
          </div>
          <div className="flex items-center gap-3">
            <span className="text-xs text-slate-500">{logs.length} dòng</span>
            {logs.length > 0 && (
              <button
                type="button"
                onClick={onClearLogs}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs text-slate-600 hover:bg-slate-50"
              >
                <Trash2 className="h-3 w-3" />
                Xóa log
              </button>
            )}
          </div>
        </div>

        <div
          ref={logBoxRef}
          className="h-60 overflow-y-auto bg-slate-50 p-4 font-mono text-xs leading-relaxed text-slate-700"
        >
          {logs.length === 0 ? (
            <div className="text-slate-400">
              Chưa có nhật ký. Hãy gắn vào Chrome làm việc (9222) và nhấn Bắt đầu Công việc 1 hoặc 2...
            </div>
          ) : (
            logs.map((entry, idx) => (
              <div
                key={idx}
                className="mb-1.5 flex items-start gap-2 break-words"
              >
                <span
                  className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${
                    entry.level === 'success'
                      ? 'bg-emerald-500'
                      : entry.level === 'warn'
                        ? 'bg-amber-500'
                        : entry.level === 'error'
                          ? 'bg-rose-500'
                          : 'bg-blue-500'
                  }`}
                />
                <span className="shrink-0 text-slate-400">
                  [{entry.timestamp}]
                </span>
                <span className="shrink-0 rounded border border-slate-200 bg-white px-1.5 py-0.5 text-[10px] uppercase text-slate-600">
                  {entry.task}
                </span>
                <span
                  className={
                    entry.level === 'success'
                      ? 'font-medium text-emerald-700'
                      : entry.level === 'warn'
                        ? 'text-amber-700'
                        : entry.level === 'error'
                          ? 'font-medium text-rose-700'
                          : 'text-slate-700'
                  }
                >
                  {entry.message}
                </span>
              </div>
            ))
          )}
        </div>
      </section>

      {completionModal && (
        <div
          onClick={onCloseCompletion}
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4 backdrop-blur-sm"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-2xl"
          >
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-3">
                <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-emerald-100 text-emerald-700">
                  <CheckCircle2 className="h-6 w-6" />
                </div>
                <h3 className="text-base font-bold text-slate-900">
                  {completionModal.title}
                </h3>
              </div>
              <button
                type="button"
                onClick={onCloseCompletion}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <p className="mt-4 text-sm text-slate-700">
              {completionModal.message}
            </p>

            <div className="mt-4 grid grid-cols-2 gap-2 rounded-xl border border-slate-200 bg-slate-50 p-3 text-center text-xs sm:grid-cols-4">
              <div>
                <div className="text-slate-500">Đã xử lý</div>
                <div className="mt-0.5 text-base font-bold text-emerald-700">
                  {completionModal.state.savedCount ??
                    completionModal.state.processed}
                </div>
              </div>
              <div>
                <div className="text-slate-500">Tải 4K</div>
                <div className="mt-0.5 text-base font-bold text-purple-700">
                  {completionModal.state.saved4KCount ?? 0}
                </div>
              </div>
              <div>
                <div className="text-slate-500">Chỉ 1K</div>
                <div className="mt-0.5 text-base font-bold text-amber-700">
                  {completionModal.state.saved1KCount ?? 0}
                </div>
              </div>
              <div>
                <div className="text-slate-500">Bỏ qua/Lỗi</div>
                <div className="mt-0.5 text-base font-bold text-blue-700">
                  {completionModal.state.skipped + completionModal.state.failed}
                </div>
              </div>
            </div>

            <button
              type="button"
              onClick={onCloseCompletion}
              className="mt-5 w-full rounded-xl bg-blue-600 py-2.5 text-sm font-semibold text-white hover:bg-blue-700"
            >
              Đóng báo cáo
            </button>
          </div>
        </div>
      )}

      {pendingFallbackPrompt && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4 backdrop-blur-sm">
          <div className="w-full max-w-lg rounded-2xl border-2 border-amber-400 bg-white p-6 shadow-2xl">
            <div className="flex items-start gap-3">
              <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-amber-100 text-amber-700">
                <AlertTriangle className="h-6 w-6" />
              </div>
              <div>
                <h3 className="text-base font-bold text-slate-900">
                  {pendingFallbackPrompt.fourKAlsoFailed
                    ? 'Cả 2K và 4K đều đang bị nghẽn trên Google Flow'
                    : 'Ảnh 2K bị nghẽn — Chọn xuất 1K hoặc 4K thay thế'}
                </h3>
                <p className="mt-1 text-xs text-slate-500">
                  Luồng đang tạm dừng tại tấm ảnh này để chờ quyết định của bạn.
                </p>
              </div>
            </div>

            {pendingFallbackPrompt.fourKAlsoFailed && (
              <div className="mt-3 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs font-medium text-rose-800">
                Cả 2K và 4K đều đang bị nghẽn trên Google Flow. Khuyên dùng xuất bản 1K (tải ngay không nghẽn) hoặc bỏ qua ảnh này.
              </div>
            )}

            <div className="mt-4 space-y-2 rounded-xl border border-slate-200 bg-slate-50 p-3.5 text-xs">
              <div className="flex justify-between gap-2">
                <span className="text-slate-500">Tên ảnh:</span>
                <span className="font-bold text-slate-900">
                  {pendingFallbackPrompt.imageName}
                </span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-slate-500">Thư mục:</span>
                <span className="font-medium text-slate-800">
                  {pendingFallbackPrompt.collectionName}
                </span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-slate-500">Trạng thái lỗi:</span>
                <span className="text-right font-medium text-rose-700">
                  {pendingFallbackPrompt.errorMessage} (sau{' '}
                  {pendingFallbackPrompt.retryRoundsDone} đợt Refresh)
                </span>
              </div>
            </div>

            <div className="mt-4 flex flex-col gap-2.5">
              <button
                type="button"
                onClick={() => onReplyResolutionFallback('4K')}
                className={`w-full rounded-xl px-4 py-2.5 text-left text-xs font-semibold transition ${
                  pendingFallbackPrompt.fourKAlsoFailed
                    ? 'border border-purple-200 bg-purple-50 text-purple-800 hover:bg-purple-100'
                    : 'bg-purple-600 text-white shadow-sm hover:bg-purple-700'
                }`}
              >
                Xuất bản 4K (Đã tăng độ phân giải)
              </button>

              <button
                type="button"
                onClick={() => onReplyResolutionFallback('1K')}
                className={`w-full rounded-xl px-4 py-2.5 text-left text-xs font-semibold transition ${
                  pendingFallbackPrompt.fourKAlsoFailed
                    ? 'bg-amber-500 text-white ring-2 ring-amber-300 shadow-sm hover:bg-amber-600'
                    : 'bg-amber-500 text-white hover:bg-amber-600'
                }`}
              >
                Xuất bản 1K (Kích thước gốc - Tải ngay không nghẽn)
              </button>

              <button
                type="button"
                onClick={() => onReplyResolutionFallback('retry_2K')}
                className="w-full rounded-xl border border-blue-200 bg-blue-50 px-4 py-2.5 text-left text-xs font-semibold text-blue-800 transition hover:bg-blue-100"
              >
                Thử Refresh &amp; tải lại 2K thêm 1 đợt
              </button>

              <button
                type="button"
                onClick={() => onReplyResolutionFallback('skip')}
                className="w-full rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-left text-xs font-semibold text-slate-700 transition hover:bg-slate-50"
              >
                Bỏ qua ảnh này
              </button>
            </div>

            <label className="mt-4 flex cursor-pointer items-center gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5 text-xs text-slate-700 select-none">
              <input
                type="checkbox"
                checked={applyToAllFallback}
                onChange={(e) => onChangeApplyToAll(e.target.checked)}
                className="h-4 w-4 rounded border-slate-300 text-blue-600"
              />
              Áp dụng lựa chọn này tự động cho tất cả các ảnh bị nghẽn 2K tiếp theo
            </label>
          </div>
        </div>
      )}
    </>
  );
};
