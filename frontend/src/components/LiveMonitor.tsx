import React from 'react';
import {
  CheckCircle2,
  MousePointerClick,
  Radio,
  ShieldAlert,
  Terminal,
} from 'lucide-react';
import { JobState, LogEntry } from '../types';

interface LiveMonitorProps {
  status: JobState['status'];
  step: string;
  logs: LogEntry[];
  onContinueVerification: () => void;
}

export const LiveMonitor: React.FC<LiveMonitorProps> = ({
  status,
  step,
  logs,
  onContinueVerification,
}) => {
  const logContainerRef = React.useRef<HTMLDivElement | null>(null);

  React.useEffect(() => {
    if (logContainerRef.current) {
      logContainerRef.current.scrollTop = logContainerRef.current.scrollHeight;
    }
  }, [logs]);

  const levelBadge: Record<LogEntry['level'], string> = {
    info: 'text-slate-700',
    success: 'text-emerald-700 font-medium',
    warn: 'text-amber-700',
    error: 'text-rose-700 font-medium',
  };

  const levelDot: Record<LogEntry['level'], string> = {
    info: 'bg-blue-500',
    success: 'bg-emerald-500',
    warn: 'bg-amber-500',
    error: 'bg-rose-500',
  };

  const isRunning = status === 'running';
  const isWaitingVerification = status === 'waiting_verification';

  return (
    <section className="space-y-4">
      {isWaitingVerification && (
        <div className="flex flex-col justify-between gap-4 rounded-xl border border-amber-300 bg-amber-50 p-5 shadow-sm sm:flex-row sm:items-center">
          <div className="flex items-start gap-3">
            <ShieldAlert className="mt-0.5 h-6 w-6 shrink-0 text-amber-600" />
            <div>
              <h3 className="text-sm font-bold text-amber-900">
                Đang chờ bạn xác minh trực tiếp trên cửa sổ Google Chrome thật
              </h3>
              <p className="mt-1 text-xs text-amber-800">
                Hãy hoàn tất xác minh trên Chrome — hệ thống tự kiểm tra mỗi 2 giây hoặc bấm nút bên cạnh ngay khi xong.
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onContinueVerification}
            className="inline-flex shrink-0 items-center justify-center gap-2 rounded-xl bg-amber-600 px-4 py-2.5 text-sm font-semibold text-white shadow-sm transition hover:bg-amber-700"
          >
            <CheckCircle2 className="h-4 w-4" />
            Tôi đã xác minh xong, chạy tiếp
          </button>
        </div>
      )}

      {/* Nhật ký hoạt động nền sáng */}
      <div className="flex flex-col overflow-hidden rounded-3xl border border-slate-200/80 bg-white shadow-[0_2px_12px_rgba(15,23,42,0.03)]">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-6 py-4">
          <div className="flex items-center gap-2.5">
            <Terminal className="h-5 w-5 text-blue-600" />
            <h2 className="text-lg font-bold text-slate-900">
              Nhật ký hoạt động
            </h2>
            {(isRunning || isWaitingVerification) && (
              <span
                className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-medium ${
                  isWaitingVerification
                    ? 'bg-amber-50 text-amber-700 border border-amber-200'
                    : 'bg-blue-50 text-blue-700 border border-blue-200'
                }`}
              >
                {isWaitingVerification ? (
                  <>
                    <MousePointerClick className="h-3 w-3" />
                    CHỜ XÁC MINH
                  </>
                ) : (
                  <>
                    <Radio className="h-3 w-3 animate-pulse" />
                    ĐANG CHẠY
                  </>
                )}
              </span>
            )}
          </div>

          <div className="flex items-center gap-3 text-xs text-slate-500">
            <span className="max-w-md truncate text-slate-700">{step}</span>
            <span>{logs.length} dòng</span>
          </div>
        </div>

        <div
          ref={logContainerRef}
          className="h-64 overflow-y-auto bg-slate-50 p-4 font-mono text-xs leading-relaxed text-slate-700"
        >
          {logs.length === 0 ? (
            <div className="text-slate-400">
              Chưa có nhật ký. Nhấn &quot;Bắt đầu chạy &amp; Tải ảnh&quot; để theo dõi...
            </div>
          ) : (
            logs.map((log, i) => (
              <div
                key={`${log.timestamp}-${i}`}
                className="mb-1.5 flex items-start gap-2 break-words"
              >
                <span
                  className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${levelDot[log.level]}`}
                />
                <span className="shrink-0 text-slate-400">[{log.timestamp}]</span>
                <span className={levelBadge[log.level]}>{log.message}</span>
              </div>
            ))
          )}
        </div>
      </div>
    </section>
  );
};
