import React, { useEffect, useRef } from 'react';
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
  const logContainerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (logContainerRef.current) {
      logContainerRef.current.scrollTop = logContainerRef.current.scrollHeight;
    }
  }, [logs]);

  const levelColor: Record<LogEntry['level'], string> = {
    info: 'text-sky-300',
    success: 'text-emerald-400',
    warn: 'text-amber-300',
    error: 'text-rose-400',
  };

  const isRunning = status === 'running';
  const isWaitingVerification = status === 'waiting_verification';

  return (
    <section className="space-y-4">
      {isWaitingVerification && (
        <div className="flex flex-col justify-between gap-4 rounded-2xl border border-amber-500/50 bg-amber-500/10 p-5 shadow-xl sm:flex-row sm:items-center">
          <div className="flex items-start gap-3">
            <ShieldAlert className="mt-0.5 h-6 w-6 shrink-0 text-amber-400" />
            <div>
              <h3 className="text-base font-semibold text-amber-200">
                Đang chờ bạn xác minh trực tiếp trên cửa sổ Google Chrome thật
              </h3>
              <p className="mt-1 text-sm text-amber-100/80">
                Cửa sổ Google Chrome độc lập đã được giữ mở trên màn hình máy tính của bạn.
                Hãy dùng chuột kéo thanh trượt / hoàn tất xác minh trực tiếp trên Chrome — hệ thống tự động kiểm tra mỗi 2 giây (tối đa 5 phút) hoặc bạn có thể bấm nút bên cạnh ngay khi xong.
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onContinueVerification}
            className="inline-flex shrink-0 items-center justify-center gap-2 rounded-xl bg-amber-500 px-5 py-3 text-sm font-semibold text-slate-950 shadow-lg shadow-amber-500/25 transition hover:bg-amber-400"
          >
            <CheckCircle2 className="h-4 w-4" />
            Tôi đã xác minh xong, chạy tiếp
          </button>
        </div>
      )}

      {/* Terminal Log thời gian thực */}
      <div className="flex flex-col overflow-hidden rounded-2xl border border-slate-800 bg-slate-900/80 shadow-xl">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 px-4 py-3">
          <div className="flex items-center gap-2">
            <Terminal className="h-4 w-4 text-emerald-400" />
            <h2 className="text-sm font-semibold text-slate-100">
              Terminal Log Thời Gian Thực
            </h2>
            {(isRunning || isWaitingVerification) && (
              <span
                className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-medium ${
                  isWaitingVerification
                    ? 'bg-amber-500/15 text-amber-300'
                    : 'bg-rose-500/15 text-rose-300'
                }`}
              >
                {isWaitingVerification ? (
                  <>
                    <MousePointerClick className="h-3 w-3" />
                    CHỜ XÁC MINH TRÊN CHROME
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

          <div className="flex items-center gap-3 text-xs text-slate-400">
            <span className="max-w-md truncate text-slate-300">{step}</span>
            <span>{logs.length} dòng</span>
          </div>
        </div>

        <div
          ref={logContainerRef}
          className="h-[320px] overflow-y-auto bg-slate-950 p-4 font-mono text-xs leading-relaxed"
        >
          {logs.length === 0 ? (
            <div className="text-slate-600">
              Chưa có nhật ký. Nhấn &quot;Bắt đầu chạy &amp; Tải ảnh&quot; để mở Google Chrome thật và theo dõi...
            </div>
          ) : (
            logs.map((log, i) => (
              <div key={`${log.timestamp}-${i}`} className="mb-1.5 break-words">
                <span className="text-slate-500">[{log.timestamp}]</span>{' '}
                <span className={levelColor[log.level]}>{log.message}</span>
              </div>
            ))
          )}
        </div>
      </div>
    </section>
  );
};
