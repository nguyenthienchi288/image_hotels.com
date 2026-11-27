import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Bell,
  CheckCircle2,
  Chrome,
  Copy,
  Download,
  ExternalLink,
  FileSpreadsheet,
  FileText,
  Loader2,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  Sparkles,
  Square,
  Terminal,
  Trash2,
  Wand2,
  X,
} from 'lucide-react';
import { Socket } from 'socket.io-client';
import {
  checkGoogleFlowCdp,
  clearFlowFallbackRecords,
  clearGoogleFlowLogs,
  controlFlowTask,
  createGoogleFlowSocket,
  getGoogleFlowStatus,
  launchWorkingChrome,
  openFlowEditUrl,
  replyTask2ResolutionFallback,
  retry1KRecordsToHigherRes,
} from '../services/api';
import {
  AskResolutionFallbackPayload,
  CdpStatusResponse,
  FallbackResolutionChoice,
  FallbackResolutionPolicy,
  FlowFallbackRecord,
  FlowGlobalState,
  FlowLogEntry,
  FlowTask1Config,
  FlowTask2Config,
  FlowTaskState,
  ToastMessage,
} from '../types';
import {
  playCompletionChime,
  requestDesktopNotificationPermission,
  sendDesktopNotification,
} from '../utils/notifications';

interface GoogleFlowAutomationProps {
  onNotify: (type: ToastMessage['type'], text: string) => void;
}

const DEFAULT_TASK_STATE: FlowTaskState = {
  status: 'idle',
  step: 'Sẵn sàng',
  processed: 0,
  total: 0,
  failed: 0,
  skipped: 0,
  triggeredCount: 0,
  savedCount: 0,
  saved4KCount: 0,
  inFlightCount: 0,
  saved1KCount: 0,
  currentItemName: '',
};

const DEFAULT_CDP: CdpStatusResponse = {
  connected: false,
  cdpUrl: 'http://127.0.0.1:9222',
  flowTabs: [],
  allTabsCount: 0,
  message: 'Chưa phát hiện cổng kết nối Chrome (9222)',
};

export const GoogleFlowAutomation: React.FC<GoogleFlowAutomationProps> = ({
  onNotify,
}) => {
  const logBoxRef = useRef<HTMLDivElement | null>(null);
  const socketRef = useRef<Socket | null>(null);

  const [cdpUrl, setCdpUrl] = useState('http://127.0.0.1:9222');
  const [selectedTabId, setSelectedTabId] = useState<string>('');
  const [cdp, setCdp] = useState<CdpStatusResponse>(DEFAULT_CDP);
  const [isLaunchingChrome, setIsLaunchingChrome] = useState(false);
  const [isCheckingCdp, setIsCheckingCdp] = useState(false);
  const [notifPerm, setNotifPerm] = useState<string>(() =>
    typeof window !== 'undefined' && 'Notification' in window
      ? Notification.permission
      : 'unsupported',
  );

  // Cấu hình Công việc 1
  const [prompt, setPrompt] = useState('');
  const [model, setModel] = useState('Nano Banana Pro');
  const [aspectRatio, setAspectRatio] =
    useState<FlowTask1Config['aspectRatio']>('16:9');
  const [task1DelayMs, setTask1DelayMs] = useState(3000);
  const [skipAiAndExisting, setSkipAiAndExisting] = useState(true);
  const [task1StartFromFirst, setTask1StartFromFirst] = useState(true);

  // Cấu hình Công việc 2
  const [resolution, setResolution] =
    useState<FlowTask2Config['resolution']>('2K');
  const [onlyAiGenerated, setOnlyAiGenerated] = useState(true);
  const [saveDirectory, setSaveDirectory] = useState('');
  const [task2DelayMs, setTask2DelayMs] = useState(800);
  const [maxConcurrent, setMaxConcurrent] = useState(3);
  const [refreshOnUpscaleErrorCount, setRefreshOnUpscaleErrorCount] =
    useState(3);
  const [fallbackPolicy, setFallbackPolicy] =
    useState<FallbackResolutionPolicy>('ask');
  const [task2StartFromFirst, setTask2StartFromFirst] = useState(true);

  // State thực thi thời gian thực
  const [task1, setTask1] = useState<FlowTaskState>(DEFAULT_TASK_STATE);
  const [task2, setTask2] = useState<FlowTaskState>(DEFAULT_TASK_STATE);
  const [logs, setLogs] = useState<FlowLogEntry[]>([]);
  const [pendingFallbackPrompt, setPendingFallbackPrompt] =
    useState<AskResolutionFallbackPayload | null>(null);
  const [applyToAllFallback, setApplyToAllFallback] = useState(false);
  const [fallbackRecords, setFallbackRecords] = useState<FlowFallbackRecord[]>(
    [],
  );
  const [fallbackFilter, setFallbackFilter] = useState<'all' | '1K' | '4K'>(
    'all',
  );
  const [completionModal, setCompletionModal] = useState<{
    title: string;
    message: string;
    state: FlowTaskState;
  } | null>(null);

  useEffect(() => {
    getGoogleFlowStatus()
      .then((state: FlowGlobalState) => {
        if (state.cdp) setCdp(state.cdp);
        if (state.task1) setTask1(state.task1);
        if (state.task2) setTask2(state.task2);
        if (state.logs) setLogs(state.logs);
        if (state.fallbackRecords) setFallbackRecords(state.fallbackRecords);
        if (state.pendingFallbackPrompt !== undefined) {
          setPendingFallbackPrompt(state.pendingFallbackPrompt ?? null);
        }
      })
      .catch(() => undefined);

    checkGoogleFlowCdp('http://127.0.0.1:9222')
      .then((res) => {
        setCdp(res);
        if (res.selectedTab) setSelectedTabId(res.selectedTab.id);
      })
      .catch(() => undefined);

    const socket = createGoogleFlowSocket();
    socketRef.current = socket;

    socket.on('flow:sync', (state: FlowGlobalState) => {
      if (state.cdp) setCdp(state.cdp);
      if (state.task1) setTask1(state.task1);
      if (state.task2) setTask2(state.task2);
      if (state.logs) setLogs(state.logs);
      if (state.fallbackRecords) setFallbackRecords(state.fallbackRecords);
      if (state.pendingFallbackPrompt !== undefined) {
        setPendingFallbackPrompt(state.pendingFallbackPrompt ?? null);
      }
    });

    socket.on('flow:cdp', (nextCdp: CdpStatusResponse) => {
      setCdp(nextCdp);
      setSelectedTabId((prev) => {
        if (prev && nextCdp.flowTabs.some((t) => t.id === prev)) return prev;
        return nextCdp.selectedTab?.id || nextCdp.flowTabs[0]?.id || '';
      });
    });

    socket.on('flow:task1', (state: FlowTaskState) => setTask1(state));
    socket.on('flow:task2', (state: FlowTaskState) => setTask2(state));

    socket.on('flow:log', (entry: FlowLogEntry) => {
      setLogs((prev) => [...prev.slice(-599), entry]);
    });

    socket.on('flow:fallback-records', (records: FlowFallbackRecord[]) => {
      setFallbackRecords(Array.isArray(records) ? records : []);
    });

    socket.on(
      'task2:ask-resolution-fallback',
      (payload: AskResolutionFallbackPayload | null) => {
        if (!payload) {
          setPendingFallbackPrompt(null);
          return;
        }
        playCompletionChime();
        sendDesktopNotification(
          '⚠️ Ảnh Google Flow bị nghẽn 2K',
          `⚠️ Ảnh ${payload.imageName} bị nghẽn ở mức 2K! Hãy chọn xuất 1K hoặc 4K`,
        );
        setApplyToAllFallback(false);
        setPendingFallbackPrompt(payload);
      },
    );

    socket.on(
      'flow:complete',
      (payload: {
        task: 'task1' | 'task2';
        title: string;
        message: string;
        state: FlowTaskState;
      }) => {
        playCompletionChime();
        sendDesktopNotification(payload.title, payload.message);
        setCompletionModal({
          title: payload.title,
          message: payload.message,
          state: payload.state,
        });
        onNotify('success', payload.message);
      },
    );

    return () => {
      socketRef.current = null;
      socket.disconnect();
    };
  }, [onNotify]);

  useEffect(() => {
    if (logBoxRef.current) {
      logBoxRef.current.scrollTop = logBoxRef.current.scrollHeight;
    }
  }, [logs]);

  const handleCheckCdp = async () => {
    setIsCheckingCdp(true);
    try {
      const res = await checkGoogleFlowCdp(cdpUrl, selectedTabId);
      setCdp(res);
      if (res.selectedTab) setSelectedTabId(res.selectedTab.id);
    } catch (err) {
      onNotify(
        'error',
        err instanceof Error ? err.message : 'Lỗi kiểm tra Chrome CDP.',
      );
    } finally {
      setIsCheckingCdp(false);
    }
  };

  const handleLaunchChrome = async () => {
    setIsLaunchingChrome(true);
    try {
      const res = await launchWorkingChrome(cdpUrl);
      setCdp(res);
      if (res.selectedTab) setSelectedTabId(res.selectedTab.id);
      onNotify(
        res.connected ? 'success' : 'warning',
        res.connected
          ? 'Đã mở Cửa Sổ Chrome Làm Việc (CDP 9222). Hãy đăng nhập & mở thư mục Google Flow!'
          : 'Đang mở Chrome, vui lòng bấm Kiểm tra kết nối lại sau vài giây.',
      );
    } catch (err) {
      onNotify(
        'error',
        err instanceof Error ? err.message : 'Không mở được Chrome làm việc.',
      );
    } finally {
      setIsLaunchingChrome(false);
    }
  };

  const handleEnableNotifications = async () => {
    const res = await requestDesktopNotificationPermission();
    setNotifPerm(res);
    if (res === 'granted') {
      onNotify('success', 'Đã bật Windows Desktop Notification!');
    } else if (res === 'denied') {
      onNotify(
        'warning',
        'Trình duyệt đang chặn thông báo. Hãy cho phép Notification trên thanh địa chỉ.',
      );
    }
  };

  const anyBusy =
    task1.status === 'running' ||
    task1.status === 'paused' ||
    task2.status === 'running' ||
    task2.status === 'paused';

  const handleTask1Action = async (
    action: 'start' | 'pause' | 'resume' | 'stop',
  ) => {
    try {
      if (action === 'start') {
        if (notifPerm === 'default') {
          void requestDesktopNotificationPermission().then(setNotifPerm);
        }
        await controlFlowTask('task1', 'start', {
          cdpUrl,
          targetTabId: selectedTabId || undefined,
          prompt,
          model,
          aspectRatio,
          delayMs: task1DelayMs,
          skipAiAndExisting,
          startFromFirstInFilmstrip: task1StartFromFirst,
        });
      } else {
        await controlFlowTask('task1', action);
      }
    } catch (err) {
      onNotify(
        'error',
        err instanceof Error ? err.message : 'Không thực hiện được Công việc 1.',
      );
    }
  };

  const handleTask2Action = async (
    action: 'start' | 'pause' | 'resume' | 'stop',
  ) => {
    try {
      if (action === 'start') {
        if (notifPerm === 'default') {
          void requestDesktopNotificationPermission().then(setNotifPerm);
        }
        await controlFlowTask('task2', 'start', {
          cdpUrl,
          targetTabId: selectedTabId || undefined,
          resolution,
          onlyAiGenerated,
          saveDirectory,
          delayMs: task2DelayMs,
          maxConcurrent,
          refreshOnUpscaleErrorCount,
          fallbackPolicy,
          startFromFirstInFilmstrip: task2StartFromFirst,
        });
      } else {
        await controlFlowTask('task2', action);
      }
    } catch (err) {
      onNotify(
        'error',
        err instanceof Error ? err.message : 'Không thực hiện được Công việc 2.',
      );
    }
  };

  const handleReplyResolutionFallback = async (
    choice: FallbackResolutionChoice,
  ) => {
    const reqId = pendingFallbackPrompt?.requestId;
    try {
      const payload = {
        requestId: reqId,
        choice,
        applyToAll: choice === 'retry_2K' ? false : applyToAllFallback,
      };
      if (socketRef.current?.connected) {
        socketRef.current.emit('task2:reply-resolution-fallback', payload);
      } else {
        await replyTask2ResolutionFallback(payload);
      }
      setPendingFallbackPrompt(null);
      setApplyToAllFallback(false);
    } catch (err) {
      onNotify(
        'error',
        err instanceof Error
          ? err.message
          : 'Không gửi được lựa chọn độ phân giải.',
      );
    }
  };

  const handleOpenFallbackUrlOnChrome = async (editUrl: string) => {
    try {
      await openFlowEditUrl({
        cdpUrl,
        targetTabId: selectedTabId || undefined,
        editUrl,
      });
      onNotify('success', 'Đã chuyển tab Chrome tới ảnh cần kiểm tra!');
    } catch (err) {
      onNotify(
        'error',
        err instanceof Error ? err.message : 'Không mở được ảnh trên Chrome.',
      );
    }
  };

  const handleRetry1KToHigherRes = async () => {
    try {
      await retry1KRecordsToHigherRes({
        cdpUrl,
        targetTabId: selectedTabId || undefined,
        saveDirectory,
        delayMs: task2DelayMs,
        refreshOnUpscaleErrorCount,
      });
      onNotify(
        'info',
        'Đã bắt đầu thử nâng cấp lên 2K/4K cho riêng các file chỉ có 1K!',
      );
    } catch (err) {
      onNotify(
        'error',
        err instanceof Error ? err.message : 'Không thử tải lại lên 2K/4K được.',
      );
    }
  };

  const filteredFallbackRecords = fallbackRecords.filter((rec) =>
    fallbackFilter === 'all' ? true : rec.exportedResolution === fallbackFilter,
  );

  const pending1KCount = fallbackRecords.filter(
    (r) => r.exportedResolution === '1K' && !r.resolvedTo2K,
  ).length;

  const handleExportFallbackFile = (format: 'txt' | 'csv') => {
    const list = filteredFallbackRecords;
    if (list.length === 0) return;
    let content = '';
    let mime = 'text/plain;charset=utf-8';
    const filename = `danh_sach_anh_fallback_${new Date().toISOString().slice(0, 10)}.${format}`;

    if (format === 'txt') {
      content = list
        .map(
          (r, i) =>
            `${i + 1}. [${r.resolvedTo2K ? 'ĐÃ LÊN 2K' : r.exportedResolution}] ${r.imageName} | Thư mục: ${r.collectionName} | File đã lưu: ${r.savedFileName} | Thời gian: ${r.timestamp} | Link: ${r.editUrl}`,
        )
        .join('\r\n');
    } else {
      mime = 'text/csv;charset=utf-8';
      const esc = (s: string) => `"${(s || '').replace(/"/g, '""')}"`;
      const header =
        'STT,Tên ảnh gốc,Tên thư mục,Độ phân giải xuất,Tên file đã lưu,Thời gian,Trạng thái,Lý do,Link Google Flow';
      const rows = list.map((r, i) =>
        [
          i + 1,
          esc(r.imageName),
          esc(r.collectionName),
          esc(r.exportedResolution),
          esc(r.savedFileName),
          esc(r.timestamp),
          esc(
            r.resolvedTo2K
              ? 'Đã lên 2K'
              : r.exportedResolution === '4K'
                ? '4K thay thế'
                : 'Chỉ có 1K',
          ),
          esc(r.reason),
          esc(r.editUrl),
        ].join(','),
      );
      content = '\uFEFF' + [header, ...rows].join('\r\n');
    }

    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleCopyFallbackNames = async () => {
    const list = filteredFallbackRecords;
    if (list.length === 0) return;
    const text = list
      .map(
        (r) =>
          `[${r.exportedResolution}] ${r.imageName} -> ${r.savedFileName}`,
      )
      .join('\n');
    await navigator.clipboard.writeText(text).catch(() => undefined);
    onNotify(
      'success',
      `Đã copy ${list.length} tên file trong danh sách xuất thay thế!`,
    );
  };

  const handleClearFallbackRecords = async () => {
    try {
      const next = await clearFlowFallbackRecords();
      setFallbackRecords(next);
      onNotify('info', 'Đã xóa lịch sử danh sách file fallback 1K/4K.');
    } catch (err) {
      onNotify(
        'error',
        err instanceof Error ? err.message : 'Không xóa được lịch sử fallback.',
      );
    }
  };

  const selectedTabObj =
    cdp.flowTabs.find((t) => t.id === selectedTabId) || cdp.selectedTab;

  const task1Pct =
    task1.total > 0
      ? Math.min(
          100,
          Math.round(
            ((task1.processed + task1.skipped + task1.failed) / task1.total) *
              100,
          ),
        )
      : 0;
  const task2Pct =
    task2.total > 0
      ? Math.min(
          100,
          Math.round(
            ((task2.processed + task2.skipped + task2.failed) / task2.total) *
              100,
          ),
        )
      : 0;

  return (
    <div className="space-y-6">
      {/* Thanh trạng thái kết nối Chrome CDP (9222) */}
      <section className="rounded-2xl border border-slate-800 bg-slate-900/80 p-5 shadow-xl">
        <div className="flex flex-col justify-between gap-4 lg:flex-row lg:items-center">
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center gap-2.5">
              {cdp.connected && selectedTabObj ? (
                <span className="inline-flex items-center gap-2 rounded-full border border-emerald-500/40 bg-emerald-500/15 px-3.5 py-1 text-xs font-semibold text-emerald-300">
                  <span className="h-2.5 w-2.5 rounded-full bg-emerald-400 animate-pulse" />
                  🟢 Đã gắn vào cửa sổ Chrome hiện tại — Đang nhận diện tab:{' '}
                  {selectedTabObj.title}
                </span>
              ) : cdp.connected ? (
                <span className="inline-flex items-center gap-2 rounded-full border border-amber-500/40 bg-amber-500/15 px-3.5 py-1 text-xs font-semibold text-amber-300">
                  <span className="h-2.5 w-2.5 rounded-full bg-amber-400" />
                  🟡 Chrome (9222) đang mở nhưng chưa thấy tab flow.google.com
                </span>
              ) : (
                <span className="inline-flex items-center gap-2 rounded-full border border-amber-500/40 bg-amber-500/15 px-3.5 py-1 text-xs font-semibold text-amber-300">
                  <span className="h-2.5 w-2.5 rounded-full bg-amber-400" />
                  🟡 Chưa phát hiện cổng kết nối Chrome (9222)
                </span>
              )}

              {notifPerm !== 'granted' && notifPerm !== 'unsupported' && (
                <button
                  type="button"
                  onClick={handleEnableNotifications}
                  className="inline-flex items-center gap-1.5 rounded-full border border-sky-500/40 bg-sky-500/10 px-3 py-1 text-xs font-medium text-sky-300 hover:bg-sky-500/20"
                >
                  <Bell className="h-3.5 w-3.5" />
                  Bật thông báo Desktop
                </button>
              )}
            </div>

            {selectedTabObj && (
              <div className="space-y-1.5">
                <p className="truncate font-mono text-xs text-slate-400">
                  URL đang gắn:{' '}
                  <span className="text-sky-300">{selectedTabObj.url}</span>
                </p>

                {selectedTabObj.isCollection ? (
                  <p className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1 text-xs font-medium text-emerald-300">
                    🔒 Đang mở thư mục:{' '}
                    <strong>
                      {task1.lockedCollectionName ||
                        task2.lockedCollectionName ||
                        selectedTabObj.collectionName ||
                        selectedTabObj.title}
                    </strong>{' '}
                    — Sẵn sàng thao tác trong collection này
                  </p>
                ) : (
                  <p className="inline-flex items-center gap-1.5 rounded-lg border border-amber-500/40 bg-amber-500/10 px-2.5 py-1 text-xs text-amber-200">
                    ⚠️ Bạn đang ở trang tổng quan dự án, hãy bấm mở một thư mục (VD: Bedroom) trên Chrome trước khi chạy nếu chỉ muốn xử lý riêng thư mục đó.
                  </p>
                )}
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <input
              type="text"
              value={cdpUrl}
              disabled={anyBusy}
              onChange={(e) => setCdpUrl(e.target.value)}
              className="w-48 rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-200 focus:border-sky-500 focus:outline-none"
              title="Địa chỉ cổng CDP Chrome"
            />

            <button
              type="button"
              disabled={isCheckingCdp}
              onClick={handleCheckCdp}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-800 px-3.5 py-2 text-xs font-medium text-slate-200 transition hover:bg-slate-700"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${isCheckingCdp ? 'animate-spin' : ''}`}
              />
              Kiểm tra kết nối
            </button>

            <button
              type="button"
              disabled={isLaunchingChrome}
              onClick={handleLaunchChrome}
              className="inline-flex items-center gap-2 rounded-xl bg-gradient-to-r from-sky-500 to-indigo-600 px-4 py-2 text-xs font-semibold text-white shadow-lg shadow-sky-500/20 transition hover:from-sky-400 hover:to-indigo-500 disabled:opacity-50"
            >
              {isLaunchingChrome ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Chrome className="h-4 w-4" />
              )}
              Mở Cửa Sổ Chrome Làm Việc (Lưu sẵn Google Account)
            </button>
          </div>
        </div>

        {/* Dropdown chọn tab khi mở nhiều tab Google Flow */}
        {cdp.flowTabs.length > 0 && (
          <div className="mt-4 flex flex-wrap items-center gap-3 border-t border-slate-800/80 pt-3 text-xs">
            <span className="font-medium text-slate-300">
              Tab Google Flow đang mở ({cdp.flowTabs.length}):
            </span>
            <select
              disabled={anyBusy}
              value={selectedTabId}
              onChange={(e) => setSelectedTabId(e.target.value)}
              className="min-w-[280px] flex-1 rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100"
            >
              {cdp.flowTabs.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.title} — {t.url}
                </option>
              ))}
            </select>
          </div>
        )}
      </section>

      {/* 2 Card Công việc 1 & Công việc 2 */}
      <div className="grid grid-cols-1 gap-6 xl:grid-cols-2">
        {/* CARD CÔNG VIỆC 1: AUTO PROMPT */}
        <section className="flex flex-col justify-between rounded-2xl border border-slate-800 bg-slate-900/80 p-5 shadow-xl">
          <div className="space-y-4">
            <div className="flex items-start justify-between gap-3 border-b border-slate-800 pb-3.5">
              <div>
                <h2 className="flex items-center gap-2 text-base font-bold text-slate-100">
                  <Wand2 className="h-5 w-5 text-sky-400" />
                  Công việc 1: Nhập Prompt hàng loạt
                </h2>
                <p className="mt-0.5 text-xs text-slate-400">
                  Auto chọn Nano Banana Pro 16:9, điền Prompt cho ảnh gốc chưa tạo &amp; thoát ngay không chờ render.
                </p>
              </div>
              <span className="rounded-lg bg-sky-500/15 px-2.5 py-1 text-xs font-semibold text-sky-300">
                {task1.status.toUpperCase()}
              </span>
            </div>

            <div>
              <label className="mb-1.5 block text-xs font-medium text-slate-300">
                Câu lệnh Prompt áp dụng cho thư mục đang chọn
              </label>
              <textarea
                rows={4}
                disabled={task1.status === 'running' || task1.status === 'paused'}
                value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
                placeholder="Nhập câu lệnh Prompt muốn điền cho toàn bộ ảnh gốc trong thư mục Google Flow..."
                className="w-full rounded-xl border border-slate-700 bg-slate-950 p-3 text-sm text-slate-100 placeholder-slate-500 focus:border-sky-500 focus:outline-none disabled:opacity-60"
              />
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <label className="space-y-1 text-xs">
                <span className="text-slate-400">Model</span>
                <select
                  disabled={task1.status === 'running' || task1.status === 'paused'}
                  value={model}
                  onChange={(e) => setModel(e.target.value)}
                  className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100"
                >
                  <option value="Nano Banana Pro">Nano Banana Pro</option>
                  <option value="Nano Banana 2.1">Nano Banana 2.1</option>
                  <option value="Imagen 4">Imagen 4</option>
                </select>
              </label>

              <label className="space-y-1 text-xs">
                <span className="text-slate-400">Khung hình (Ratio)</span>
                <select
                  disabled={task1.status === 'running' || task1.status === 'paused'}
                  value={aspectRatio}
                  onChange={(e) =>
                    setAspectRatio(
                      e.target.value as FlowTask1Config['aspectRatio'],
                    )
                  }
                  className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100"
                >
                  <option value="16:9">16:9 (Mặc định)</option>
                  <option value="Gốc">Gốc</option>
                  <option value="4:3">4:3</option>
                  <option value="1:1">1:1</option>
                  <option value="3:4">3:4</option>
                  <option value="9:16">9:16</option>
                </select>
              </label>

              <label className="space-y-1 text-xs">
                <span className="text-slate-400">
                  Độ trễ an toàn ({task1DelayMs}ms)
                </span>
                <input
                  type="range"
                  min={1000}
                  max={10000}
                  step={500}
                  disabled={task1.status === 'running' || task1.status === 'paused'}
                  value={task1DelayMs}
                  onChange={(e) => setTask1DelayMs(Number(e.target.value))}
                  className="mt-2 w-full accent-sky-500"
                />
              </label>
            </div>

            <label className="flex cursor-pointer items-center gap-2.5 text-xs text-slate-200 select-none">
              <input
                type="checkbox"
                disabled={task1.status === 'running' || task1.status === 'paused'}
                checked={skipAiAndExisting}
                onChange={(e) => setSkipAiAndExisting(e.target.checked)}
                className="h-4 w-4 rounded border-slate-600 bg-slate-950 text-sky-500"
              />
              Bỏ qua ảnh kết quả do AI tạo &amp; ảnh gốc đã có bản tạo trùng tên trong thư mục
            </label>

            <label className="flex cursor-pointer items-center gap-2.5 text-xs text-slate-200 select-none">
              <input
                type="checkbox"
                disabled={task1.status === 'running' || task1.status === 'paused'}
                checked={task1StartFromFirst}
                onChange={(e) => setTask1StartFromFirst(e.target.checked)}
                className="h-4 w-4 rounded border-slate-600 bg-slate-950 text-sky-500"
              />
              Chạy từ ảnh đầu tiên của dải phim
            </label>
          </div>

          {/* Controls + Progress Task 1 */}
          <div className="mt-5 space-y-3 border-t border-slate-800 pt-4">
            <div className="flex flex-wrap items-center gap-2">
              {task1.status !== 'running' && task1.status !== 'paused' && (
                <button
                  type="button"
                  disabled={anyBusy}
                  onClick={() => handleTask1Action('start')}
                  className="inline-flex items-center gap-2 rounded-xl bg-gradient-to-r from-sky-500 to-indigo-600 px-4 py-2.5 text-xs font-semibold text-white shadow-lg shadow-sky-500/20 transition hover:from-sky-400 hover:to-indigo-500 disabled:opacity-50"
                >
                  <Play className="h-3.5 w-3.5 fill-current" />
                  Bắt đầu Công việc 1
                </button>
              )}

              {task1.status === 'running' && (
                <button
                  type="button"
                  onClick={() => handleTask1Action('pause')}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-amber-500/40 bg-amber-500/15 px-4 py-2.5 text-xs font-semibold text-amber-200 hover:bg-amber-500/25"
                >
                  <Pause className="h-3.5 w-3.5" />
                  Tạm dừng
                </button>
              )}

              {task1.status === 'paused' && (
                <button
                  type="button"
                  onClick={() => handleTask1Action('resume')}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-2.5 text-xs font-semibold text-white hover:bg-emerald-500"
                >
                  <Play className="h-3.5 w-3.5 fill-current" />
                  Tiếp tục
                </button>
              )}

              {(task1.status === 'running' || task1.status === 'paused') && (
                <button
                  type="button"
                  onClick={() => handleTask1Action('stop')}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-rose-500/40 bg-rose-500/15 px-4 py-2.5 text-xs font-semibold text-rose-300 hover:bg-rose-500/25"
                >
                  <Square className="h-3.5 w-3.5 fill-current" />
                  Dừng hẳn
                </button>
              )}
            </div>

            <div>
              <div className="mb-1 flex justify-between text-xs text-slate-400">
                <span className="truncate pr-2">{task1.step}</span>
                <span className="shrink-0 font-semibold text-slate-200">
                  Đã xử lý {task1.processed}/{task1.total} (bỏ qua {task1.skipped})
                </span>
              </div>
              <div className="h-2.5 w-full overflow-hidden rounded-full bg-slate-800">
                <div
                  className="h-full rounded-full bg-gradient-to-r from-sky-500 to-indigo-500 transition-all duration-300"
                  style={{ width: `${task1Pct}%` }}
                />
              </div>
            </div>
          </div>
        </section>

        {/* CARD CÔNG VIỆC 2: UPSCALE 2K & DOWNLOAD */}
        <section className="flex flex-col justify-between rounded-2xl border border-slate-800 bg-slate-900/80 p-5 shadow-xl">
          <div className="space-y-4">
            <div className="flex items-start justify-between gap-3 border-b border-slate-800 pb-3.5">
              <div>
                <h2 className="flex items-center gap-2 text-base font-bold text-slate-100">
                  <Sparkles className="h-5 w-5 text-emerald-400" />
                  Công việc 2: Nâng phân giải 2K &amp; Tải xuống
                </h2>
                <p className="mt-0.5 text-xs text-slate-400">
                  Cửa sổ trượt song song (mặc định 3 luồng): theo dõi 2 pha Snackbar, kiểm tra file trên ổ cứng &amp; tự vét 100% ảnh rớt.
                </p>
              </div>
              <span className="rounded-lg bg-emerald-500/15 px-2.5 py-1 text-xs font-semibold text-emerald-300">
                {task2.status.toUpperCase()}
              </span>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <label className="space-y-1 text-xs">
                <span className="text-slate-400">Độ phân giải tải về</span>
                <select
                  disabled={task2.status === 'running' || task2.status === 'paused'}
                  value={resolution}
                  onChange={(e) =>
                    setResolution(
                      e.target.value as FlowTask2Config['resolution'],
                    )
                  }
                  className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100"
                >
                  <option value="2K">2K (Đã tăng độ phân giải) — Mặc định</option>
                  <option value="1K">1K (Kích thước gốc)</option>
                  <option value="4K">4K (Đã tăng độ phân giải)</option>
                </select>
              </label>

              <label className="space-y-1 text-xs">
                <span className="text-slate-400">
                  Số lần Refresh khi lỗi tăng phân giải
                </span>
                <select
                  disabled={task2.status === 'running' || task2.status === 'paused'}
                  value={refreshOnUpscaleErrorCount}
                  onChange={(e) =>
                    setRefreshOnUpscaleErrorCount(Number(e.target.value))
                  }
                  className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100"
                >
                  <option value={1}>1 lần</option>
                  <option value={2}>2 lần</option>
                  <option value={3}>3 lần (Mặc định — Khuyên dùng)</option>
                  <option value={4}>4 lần</option>
                  <option value={5}>5 lần</option>
                </select>
              </label>
            </div>

            <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3">
              <label className="flex flex-col gap-1.5 text-xs sm:flex-row sm:items-center sm:justify-between">
                <span className="font-medium text-slate-300">
                  Số luồng nâng 2K chạy ngầm tối đa cùng lúc (1–4)
                </span>
                <input
                  type="number"
                  min={1}
                  max={4}
                  disabled={task2.status === 'running' || task2.status === 'paused'}
                  value={maxConcurrent}
                  onChange={(e) => {
                    const val = Number(e.target.value);
                    if (Number.isNaN(val)) return;
                    setMaxConcurrent(Math.min(4, Math.max(1, Math.round(val))));
                  }}
                  className="w-24 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-center text-xs font-semibold text-emerald-300 focus:border-emerald-500 focus:outline-none disabled:opacity-60"
                />
              </label>
              <p className="mt-1 text-[11px] text-slate-400">
                Mức 3 giúp tải song song nhanh nhất mà không bị Google Flow báo lỗi Không tăng được độ phân giải.
              </p>
            </div>

            <label className="block space-y-1 text-xs">
              <span className="text-slate-400">
                Khi tải 2K bị nghẽn (sau khi Refresh vẫn lỗi)
              </span>
              <select
                disabled={task2.status === 'running' || task2.status === 'paused'}
                value={fallbackPolicy}
                onChange={(e) =>
                  setFallbackPolicy(
                    e.target.value as FallbackResolutionPolicy,
                  )
                }
                className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100"
              >
                <option value="ask">
                  Hỏi tôi chọn 1K hoặc 4K (Mặc định)
                </option>
                <option value="auto_4k">Tự động chuyển sang tải 4K</option>
                <option value="auto_4k_then_1k">
                  Tự động thử 4K ➔ nếu 4K cũng nghẽn thì xuất 1K
                </option>
                <option value="auto_1k">Tự động chuyển sang xuất 1K</option>
                <option value="skip">Bỏ qua ảnh bị nghẽn</option>
              </select>
            </label>

            <label className="block space-y-1 text-xs">
              <span className="text-slate-400">
                Độ trễ chuyển ảnh sau khi tự động bắt đầu tải ({task2DelayMs}ms)
              </span>
              <input
                type="range"
                min={300}
                max={5000}
                step={100}
                disabled={task2.status === 'running' || task2.status === 'paused'}
                value={task2DelayMs}
                onChange={(e) => setTask2DelayMs(Number(e.target.value))}
                className="mt-1.5 w-full accent-emerald-500"
              />
            </label>

            <div>
              <label className="mb-1.5 block text-xs font-medium text-slate-300">
                Thư mục lưu file riêng trên máy (để trống = lưu Downloads mặc định của Chrome)
              </label>
              <input
                type="text"
                disabled={task2.status === 'running' || task2.status === 'paused'}
                value={saveDirectory}
                onChange={(e) => setSaveDirectory(e.target.value)}
                placeholder="VD: C:\Users\OS\Downloads\GoogleFlow_2K"
                className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2.5 text-xs text-slate-100 placeholder-slate-500 focus:border-emerald-500 focus:outline-none disabled:opacity-60"
              />
            </div>

            <label className="flex cursor-pointer items-center gap-2.5 text-xs text-slate-200 select-none">
              <input
                type="checkbox"
                disabled={task2.status === 'running' || task2.status === 'paused'}
                checked={onlyAiGenerated}
                onChange={(e) => setOnlyAiGenerated(e.target.checked)}
                className="h-4 w-4 rounded border-slate-600 bg-slate-950 text-emerald-500"
              />
              Chỉ tải các ảnh kết quả do AI tạo (bỏ qua ảnh gốc tải lên ban đầu)
            </label>

            <label className="flex cursor-pointer items-center gap-2.5 text-xs text-slate-200 select-none">
              <input
                type="checkbox"
                disabled={task2.status === 'running' || task2.status === 'paused'}
                checked={task2StartFromFirst}
                onChange={(e) => setTask2StartFromFirst(e.target.checked)}
                className="h-4 w-4 rounded border-slate-600 bg-slate-950 text-emerald-500"
              />
              Chạy từ ảnh đầu tiên của dải phim
            </label>
          </div>

          {/* Controls + Progress Task 2 */}
          <div className="mt-5 space-y-3 border-t border-slate-800 pt-4">
            <div className="flex flex-wrap items-center gap-2">
              {task2.status !== 'running' && task2.status !== 'paused' && (
                <button
                  type="button"
                  disabled={anyBusy}
                  onClick={() => handleTask2Action('start')}
                  className="inline-flex items-center gap-2 rounded-xl bg-gradient-to-r from-emerald-500 to-teal-600 px-4 py-2.5 text-xs font-semibold text-white shadow-lg shadow-emerald-500/20 transition hover:from-emerald-400 hover:to-teal-500 disabled:opacity-50"
                >
                  <Download className="h-3.5 w-3.5" />
                  Bắt đầu Công việc 2
                </button>
              )}

              {task2.status === 'running' && (
                <button
                  type="button"
                  onClick={() => handleTask2Action('pause')}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-amber-500/40 bg-amber-500/15 px-4 py-2.5 text-xs font-semibold text-amber-200 hover:bg-amber-500/25"
                >
                  <Pause className="h-3.5 w-3.5" />
                  Tạm dừng
                </button>
              )}

              {task2.status === 'paused' && (
                <button
                  type="button"
                  onClick={() => handleTask2Action('resume')}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-2.5 text-xs font-semibold text-white hover:bg-emerald-500"
                >
                  <Play className="h-3.5 w-3.5 fill-current" />
                  Tiếp tục
                </button>
              )}

              {(task2.status === 'running' || task2.status === 'paused') && (
                <button
                  type="button"
                  onClick={() => handleTask2Action('stop')}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-rose-500/40 bg-rose-500/15 px-4 py-2.5 text-xs font-semibold text-rose-300 hover:bg-rose-500/25"
                >
                  <Square className="h-3.5 w-3.5 fill-current" />
                  Dừng hẳn
                </button>
              )}
            </div>

            <div>
              <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-400">
                <span className="truncate pr-2">{task2.step}</span>
                <div className="flex shrink-0 flex-wrap items-center gap-1.5 font-semibold">
                  <span className="rounded-md bg-emerald-500/15 px-2 py-0.5 text-emerald-300">
                    Đã tải {resolution}: {task2.savedCount ?? task2.processed}
                  </span>
                  <span className="rounded-md bg-purple-500/15 px-2 py-0.5 text-purple-300">
                    Tải 4K thay thế: {task2.saved4KCount ?? 0}
                  </span>
                  <span className="rounded-md bg-amber-500/15 px-2 py-0.5 text-amber-300">
                    Chỉ xuất 1K: {task2.saved1KCount ?? 0}
                  </span>
                  <span className="rounded-md bg-slate-800 px-2 py-0.5 text-slate-300">
                    Bỏ qua/Lỗi: {task2.skipped + task2.failed}
                    {(task2.inFlightCount ?? 0) > 0
                      ? ` • ngầm ${task2.inFlightCount}`
                      : ''}
                  </span>
                </div>
              </div>
              <div className="h-2.5 w-full overflow-hidden rounded-full bg-slate-800">
                <div
                  className="h-full rounded-full bg-gradient-to-r from-emerald-500 to-teal-500 transition-all duration-300"
                  style={{ width: `${task2Pct}%` }}
                />
              </div>
            </div>
          </div>
        </section>
      </div>

      {/* BẢNG QUẢN LÝ DANH SÁCH FILE XUẤT THAY THẾ KHI NGHẼN 2K (1K / 4K) */}
      <section className="overflow-hidden rounded-2xl border border-amber-500/30 bg-slate-900/80 shadow-xl">
        <div className="flex flex-col gap-3 border-b border-slate-800 px-5 py-4">
          <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
            <div>
              <h3 className="flex items-center gap-2 text-sm font-bold text-amber-300">
                <AlertTriangle className="h-4 w-4 text-amber-400" />
                📋 Danh sách file xuất thay thế khi nghẽn 2K ({fallbackRecords.length} file)
              </h3>
              <p className="mt-0.5 text-xs text-slate-400">
                Lưu bền vững vào <code className="text-slate-300">backend/downloads/flow_fallback_files.json</code> và{' '}
                <code className="text-slate-300">danh_sach_anh_fallback.txt</code>.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div className="inline-flex rounded-xl border border-slate-700 bg-slate-950 p-0.5 text-xs">
                <button
                  type="button"
                  onClick={() => setFallbackFilter('all')}
                  className={`rounded-lg px-2.5 py-1 font-medium transition ${
                    fallbackFilter === 'all'
                      ? 'bg-slate-800 text-white'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  Tất cả ({fallbackRecords.length})
                </button>
                <button
                  type="button"
                  onClick={() => setFallbackFilter('1K')}
                  className={`rounded-lg px-2.5 py-1 font-medium transition ${
                    fallbackFilter === '1K'
                      ? 'bg-amber-500/20 text-amber-300'
                      : 'text-slate-400 hover:text-amber-200'
                  }`}
                >
                  Chỉ 1K (
                  {
                    fallbackRecords.filter((r) => r.exportedResolution === '1K')
                      .length
                  }
                  )
                </button>
                <button
                  type="button"
                  onClick={() => setFallbackFilter('4K')}
                  className={`rounded-lg px-2.5 py-1 font-medium transition ${
                    fallbackFilter === '4K'
                      ? 'bg-purple-500/20 text-purple-300'
                      : 'text-slate-400 hover:text-purple-200'
                  }`}
                >
                  Chỉ 4K (
                  {
                    fallbackRecords.filter((r) => r.exportedResolution === '4K')
                      .length
                  }
                  )
                </button>
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={anyBusy || pending1KCount === 0}
              onClick={handleRetry1KToHigherRes}
              className="inline-flex items-center gap-1.5 rounded-xl bg-amber-500 px-3 py-2 text-xs font-semibold text-slate-950 shadow transition hover:bg-amber-400 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              Tải lại lên 2K/4K cho riêng các file 1K ({pending1KCount})
            </button>

            <button
              type="button"
              disabled={filteredFallbackRecords.length === 0}
              onClick={() => handleExportFallbackFile('txt')}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-800 px-3 py-2 text-xs font-medium text-slate-200 hover:bg-slate-700 disabled:opacity-50"
            >
              <FileText className="h-3.5 w-3.5 text-sky-400" />
              Xuất .TXT
            </button>

            <button
              type="button"
              disabled={filteredFallbackRecords.length === 0}
              onClick={() => handleExportFallbackFile('csv')}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-800 px-3 py-2 text-xs font-medium text-slate-200 hover:bg-slate-700 disabled:opacity-50"
            >
              <FileSpreadsheet className="h-3.5 w-3.5 text-emerald-400" />
              Xuất .CSV
            </button>

            <button
              type="button"
              disabled={filteredFallbackRecords.length === 0}
              onClick={handleCopyFallbackNames}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-800 px-3 py-2 text-xs font-medium text-slate-200 hover:bg-slate-700 disabled:opacity-50"
            >
              <Copy className="h-3.5 w-3.5 text-indigo-400" />
              Copy tên file
            </button>

            <button
              type="button"
              disabled={fallbackRecords.length === 0 || anyBusy}
              onClick={handleClearFallbackRecords}
              className="inline-flex items-center gap-1.5 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs font-medium text-rose-300 hover:bg-rose-500/20 disabled:opacity-50"
            >
              <Trash2 className="h-3.5 w-3.5" />
              Xóa lịch sử
            </button>
          </div>
        </div>

        {filteredFallbackRecords.length === 0 ? (
          <div className="px-5 py-6 text-center text-xs text-slate-500">
            Chưa có file nào ở bộ lọc này. Khi ảnh bị nghẽn 2K và chuyển sang xuất 1K hoặc 4K, lịch sử sẽ lưu tại đây.
          </div>
        ) : (
          <div className="max-h-72 overflow-x-auto overflow-y-auto">
            <table className="w-full text-left text-xs">
              <thead className="sticky top-0 bg-slate-950/95 text-[11px] uppercase text-slate-400">
                <tr>
                  <th className="px-4 py-2.5">STT</th>
                  <th className="px-4 py-2.5">Tên ảnh gốc</th>
                  <th className="px-4 py-2.5">Thư mục</th>
                  <th className="px-4 py-2.5">Độ phân giải</th>
                  <th className="px-4 py-2.5">Tên file đã lưu</th>
                  <th className="px-4 py-2.5">Thời gian</th>
                  <th className="px-4 py-2.5 text-right">Thao tác</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/80 text-slate-200">
                {filteredFallbackRecords.map((rec, index) => (
                  <tr key={rec.id} className="hover:bg-slate-800/40">
                    <td className="px-4 py-2.5 text-slate-400">{index + 1}</td>
                    <td className="px-4 py-2.5 font-semibold text-slate-100">
                      {rec.imageName}
                    </td>
                    <td className="px-4 py-2.5 text-slate-300">
                      {rec.collectionName}
                    </td>
                    <td className="px-4 py-2.5">
                      <div className="flex flex-wrap items-center gap-1">
                        {rec.exportedResolution === '4K' ? (
                          <span className="inline-flex items-center rounded-full bg-purple-500/20 px-2.5 py-0.5 text-[11px] font-bold text-purple-300">
                            4K
                          </span>
                        ) : (
                          <span className="inline-flex items-center rounded-full bg-amber-500/20 px-2.5 py-0.5 text-[11px] font-bold text-amber-300">
                            1K
                          </span>
                        )}
                        {rec.resolvedTo2K && (
                          <span className="inline-flex items-center rounded-full bg-emerald-500/20 px-2 py-0.5 text-[10px] font-semibold text-emerald-300">
                            Đã lên 2K
                          </span>
                        )}
                      </div>
                    </td>
                    <td
                      className="max-w-[220px] truncate px-4 py-2.5 font-mono text-[11px] text-slate-200"
                      title={rec.savedFileName}
                    >
                      {rec.savedFileName}
                    </td>
                    <td className="px-4 py-2.5 whitespace-nowrap text-slate-400">
                      {rec.timestamp}
                    </td>
                    <td className="px-4 py-2.5 text-right">
                      <button
                        type="button"
                        onClick={() => handleOpenFallbackUrlOnChrome(rec.editUrl)}
                        className="inline-flex items-center gap-1 rounded-lg border border-sky-500/30 bg-sky-500/10 px-2.5 py-1 text-[11px] font-medium text-sky-300 hover:bg-sky-500/20"
                      >
                        <ExternalLink className="h-3 w-3" />
                        Mở ảnh trên Chrome
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Console Log Google Flow thời gian thực */}
      <section className="overflow-hidden rounded-2xl border border-slate-800 bg-slate-900/80 shadow-xl">
        <div className="flex items-center justify-between border-b border-slate-800 px-4 py-3">
          <div className="flex items-center gap-2 text-sm font-semibold text-slate-100">
            <Terminal className="h-4 w-4 text-sky-400" />
            Console Log Tự Động Hóa Google Flow
          </div>
          <div className="flex items-center gap-3">
            <span className="text-xs text-slate-400">{logs.length} dòng</span>
            {logs.length > 0 && (
              <button
                type="button"
                onClick={() => clearGoogleFlowLogs().then(() => setLogs([]))}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1 text-xs text-slate-300 hover:bg-slate-700"
              >
                <Trash2 className="h-3 w-3" />
                Xóa log
              </button>
            )}
          </div>
        </div>

        <div
          ref={logBoxRef}
          className="h-64 overflow-y-auto bg-slate-950 p-4 font-mono text-xs leading-relaxed"
        >
          {logs.length === 0 ? (
            <div className="text-slate-600">
              Chưa có nhật ký. Hãy gắn vào cửa sổ Chrome làm việc (CDP 9222) và nhấn Bắt đầu Công việc 1 hoặc Công việc 2...
            </div>
          ) : (
            logs.map((entry, idx) => (
              <div key={idx} className="mb-1.5 break-words">
                <span className="text-slate-500">[{entry.timestamp}]</span>{' '}
                <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] uppercase text-slate-300">
                  {entry.task}
                </span>{' '}
                <span
                  className={
                    entry.level === 'success'
                      ? 'text-emerald-400'
                      : entry.level === 'warn'
                        ? 'text-amber-300'
                        : entry.level === 'error'
                          ? 'text-rose-400'
                          : 'text-sky-300'
                  }
                >
                  {entry.message}
                </span>
              </div>
            ))
          )}
        </div>
      </section>

      {/* Hộp thoại Báo cáo Hoàn thành */}
      {completionModal && (
        <div
          onClick={() => setCompletionModal(null)}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md rounded-2xl border border-emerald-500/40 bg-slate-900 p-6 shadow-2xl"
          >
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-3">
                <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-emerald-500/20 text-emerald-400">
                  <CheckCircle2 className="h-6 w-6" />
                </div>
                <h3 className="text-base font-bold text-slate-100">
                  {completionModal.title}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setCompletionModal(null)}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-800"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <p className="mt-4 text-sm text-slate-200">
              {completionModal.message}
            </p>

            <div className="mt-4 grid grid-cols-2 gap-2 rounded-xl bg-slate-950 p-3 text-center text-xs sm:grid-cols-4">
              <div>
                <div className="text-slate-400">Đã tải 2K</div>
                <div className="mt-0.5 text-base font-bold text-emerald-400">
                  {completionModal.state.savedCount ??
                    completionModal.state.processed}
                </div>
              </div>
              <div>
                <div className="text-slate-400">Tải 4K thay thế</div>
                <div className="mt-0.5 text-base font-bold text-purple-400">
                  {completionModal.state.saved4KCount ?? 0}
                </div>
              </div>
              <div>
                <div className="text-slate-400">Chỉ xuất 1K</div>
                <div className="mt-0.5 text-base font-bold text-amber-400">
                  {completionModal.state.saved1KCount ?? 0}
                </div>
              </div>
              <div>
                <div className="text-slate-400">Bỏ qua/Lỗi</div>
                <div className="mt-0.5 text-base font-bold text-sky-400">
                  {completionModal.state.skipped + completionModal.state.failed}
                </div>
              </div>
            </div>

            <button
              type="button"
              onClick={() => setCompletionModal(null)}
              className="mt-5 w-full rounded-xl bg-emerald-600 py-2.5 text-sm font-semibold text-white hover:bg-emerald-500"
            >
              Đóng báo cáo
            </button>
          </div>
        </div>
      )}

      {/* Hộp thoại Chọn Xuất 1K / 4K Khi 2K Bị Nghẽn */}
      {pendingFallbackPrompt && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4 backdrop-blur-sm">
          <div className="w-full max-w-lg rounded-2xl border-2 border-amber-500/60 bg-slate-900 p-6 shadow-2xl shadow-amber-500/15">
            <div className="flex items-start gap-3">
              <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-amber-500/20 text-amber-400">
                <AlertTriangle className="h-6 w-6" />
              </div>
              <div>
                <h3 className="text-base font-bold text-amber-300">
                  {pendingFallbackPrompt.fourKAlsoFailed
                    ? 'Cả 2K và 4K đều đang bị nghẽn trên Google Flow'
                    : 'Ảnh 2K bị nghẽn — Chọn xuất 1K hoặc 4K thay thế'}
                </h3>
                <p className="mt-1 text-xs text-slate-400">
                  Luồng đang tạm dừng tại tấm ảnh này để chờ quyết định của bạn.
                </p>
              </div>
            </div>

            {pendingFallbackPrompt.fourKAlsoFailed && (
              <div className="mt-3 rounded-xl border border-rose-500/40 bg-rose-500/15 px-3.5 py-2.5 text-xs font-medium text-rose-200">
                ⚠️ Cả 2K và 4K đều đang bị nghẽn trên Google Flow. Khuyên dùng xuất bản 1K (tải ngay không nghẽn) hoặc bỏ qua ảnh này.
              </div>
            )}

            <div className="mt-4 space-y-2 rounded-xl border border-slate-800 bg-slate-950 p-3.5 text-xs">
              <div className="flex justify-between gap-2">
                <span className="text-slate-400">Tên ảnh:</span>
                <span className="font-bold text-slate-100">
                  {pendingFallbackPrompt.imageName}
                </span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-slate-400">Thư mục:</span>
                <span className="font-medium text-slate-200">
                  {pendingFallbackPrompt.collectionName}
                </span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-slate-400">Trạng thái lỗi:</span>
                <span className="text-right font-medium text-rose-300">
                  {pendingFallbackPrompt.errorMessage} (sau{' '}
                  {pendingFallbackPrompt.retryRoundsDone} đợt Refresh)
                </span>
              </div>
            </div>

            <div className="mt-4 flex flex-col gap-2.5">
              <button
                type="button"
                onClick={() => handleReplyResolutionFallback('4K')}
                className={`w-full rounded-xl px-4 py-2.5 text-left text-xs font-semibold transition ${
                  pendingFallbackPrompt.fourKAlsoFailed
                    ? 'border border-purple-500/30 bg-purple-500/10 text-purple-300 hover:bg-purple-500/20'
                    : 'bg-purple-600 text-white shadow-lg shadow-purple-500/20 hover:bg-purple-500'
                }`}
              >
                🟣 Xuất bản 4K (Đã tăng độ phân giải)
              </button>

              <button
                type="button"
                onClick={() => handleReplyResolutionFallback('1K')}
                className={`w-full rounded-xl px-4 py-2.5 text-left text-xs font-semibold transition ${
                  pendingFallbackPrompt.fourKAlsoFailed
                    ? 'bg-amber-500 text-slate-950 ring-2 ring-amber-300 shadow-lg shadow-amber-500/30 hover:bg-amber-400'
                    : 'bg-amber-500/90 text-slate-950 hover:bg-amber-400'
                }`}
              >
                🟡 Xuất bản 1K (Kích thước gốc - Tải ngay không nghẽn)
              </button>

              <button
                type="button"
                onClick={() => handleReplyResolutionFallback('retry_2K')}
                className="w-full rounded-xl border border-sky-500/40 bg-sky-500/15 px-4 py-2.5 text-left text-xs font-semibold text-sky-200 transition hover:bg-sky-500/25"
              >
                🔄 Thử Refresh &amp; tải lại 2K thêm 1 đợt
              </button>

              <button
                type="button"
                onClick={() => handleReplyResolutionFallback('skip')}
                className="w-full rounded-xl border border-slate-700 bg-slate-800 px-4 py-2.5 text-left text-xs font-semibold text-slate-200 transition hover:bg-slate-700"
              >
                ⏭️ Bỏ qua ảnh này
              </button>
            </div>

            <label className="mt-4 flex cursor-pointer items-center gap-2 rounded-xl border border-slate-800 bg-slate-950/70 px-3 py-2.5 text-xs text-slate-300 select-none">
              <input
                type="checkbox"
                checked={applyToAllFallback}
                onChange={(e) => setApplyToAllFallback(e.target.checked)}
                className="h-4 w-4 rounded border-slate-600 bg-slate-900 text-amber-500"
              />
              Áp dụng lựa chọn này tự động cho tất cả các ảnh bị nghẽn 2K tiếp theo trong phiên chạy này
            </label>
          </div>
        </div>
      )}
    </div>
  );
};
