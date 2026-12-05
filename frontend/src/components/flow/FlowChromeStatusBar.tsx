import React from 'react';
import { Bell, Chrome, Loader2, RefreshCw, Settings2 } from 'lucide-react';
import { CdpStatusResponse, FlowTabInfo, FlowTaskState } from '../../types';

interface FlowChromeStatusBarProps {
  cdp: CdpStatusResponse;
  selectedTabObj?: FlowTabInfo;
  selectedTabId: string;
  onSelectTabId: (id: string) => void;
  task1: FlowTaskState;
  task2: FlowTaskState;
  anyBusy: boolean;
  showCdpAdvanced: boolean;
  onToggleCdpAdvanced: () => void;
  isCheckingCdp: boolean;
  onCheckCdp: () => void;
  isLaunchingChrome: boolean;
  onLaunchChrome: () => void;
  cdpUrl: string;
  onChangeCdpUrl: (val: string) => void;
  notifPerm: string;
  onEnableNotifications: () => void;
}

export const FlowChromeStatusBar: React.FC<FlowChromeStatusBarProps> = ({
  cdp,
  selectedTabObj,
  selectedTabId,
  onSelectTabId,
  task1,
  task2,
  anyBusy,
  showCdpAdvanced,
  onToggleCdpAdvanced,
  isCheckingCdp,
  onCheckCdp,
  isLaunchingChrome,
  onLaunchChrome,
  cdpUrl,
  onChangeCdpUrl,
  notifPerm,
  onEnableNotifications,
}) => {
  return (
    <section className="rounded-xl border border-slate-200 bg-white px-4 py-3 shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 flex-wrap items-center gap-2.5">
          {cdp.connected && (cdp.hwnd || cdp.mainWindowHandle) && selectedTabObj ? (
            <span className="inline-flex items-center gap-2 rounded-full border border-emerald-200 bg-emerald-50 px-3 py-1 text-xs font-semibold text-emerald-700">
              <span className="h-2 w-2 rounded-full bg-emerald-500 animate-pulse" />
              Chrome (PID={cdp.pid}, HWND={cdp.hwnd || cdp.mainWindowHandle}) -{' '}
              {selectedTabObj.title}
            </span>
          ) : cdp.connected && (cdp.hwnd || cdp.mainWindowHandle) ? (
            <span className="inline-flex items-center gap-2 rounded-full border border-amber-200 bg-amber-50 px-3 py-1 text-xs font-semibold text-amber-800">
              <span className="h-2 w-2 rounded-full bg-amber-500" />
              Chrome (PID={cdp.pid}, HWND={cdp.hwnd || cdp.mainWindowHandle}) mở nhưng chưa có tab Google Flow
            </span>
          ) : cdp.isGhostProcess || cdp.reason === 'hidden_or_headless_process' ? (
            <span className="inline-flex items-center gap-2 rounded-full border border-rose-200 bg-rose-50 px-3 py-1 text-xs font-semibold text-rose-700">
              <span className="h-2 w-2 rounded-full bg-rose-500" />
              {cdp.message}
            </span>
          ) : (
            <span className="inline-flex items-center gap-2 rounded-full border border-amber-200 bg-amber-50 px-3 py-1 text-xs font-semibold text-amber-800">
              <span className="h-2 w-2 rounded-full bg-amber-500" />
              Chưa kết nối Chrome (9222)
            </span>
          )}

          {selectedTabObj && (
            <span className="hidden max-w-sm truncate rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-[11px] font-medium text-slate-600 lg:inline-block">
              {selectedTabObj.isCollection
                ? `Thư mục: ${task1.lockedCollectionName || task2.lockedCollectionName || selectedTabObj.collectionName || selectedTabObj.title}`
                : 'Hãy mở vào 1 thư mục hoặc /edit/ trên Chrome'}
            </span>
          )}

          {cdp.flowTabs.length > 1 && (
            <select
              disabled={anyBusy}
              value={selectedTabId}
              onChange={(e) => onSelectTabId(e.target.value)}
              className="max-w-xs rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs text-slate-900"
            >
              {cdp.flowTabs.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.title}
                </option>
              ))}
            </select>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={onToggleCdpAdvanced}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-600 hover:bg-slate-50"
            title="Cài đặt cổng CDP & Thông báo"
          >
            <Settings2 className="h-3.5 w-3.5" />
          </button>

          <button
            type="button"
            disabled={isCheckingCdp}
            onClick={onCheckCdp}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${isCheckingCdp ? 'animate-spin' : ''}`}
            />
            Kiểm tra
          </button>

          <button
            type="button"
            disabled={isLaunchingChrome}
            onClick={onLaunchChrome}
            className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3.5 py-1.5 text-xs font-semibold text-white shadow-sm transition hover:bg-blue-700 disabled:opacity-50"
          >
            {isLaunchingChrome ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Chrome className="h-3.5 w-3.5" />
            )}
            Mở Chrome làm việc
          </button>
        </div>
      </div>

      {showCdpAdvanced && (
        <div className="mt-3 flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-3 text-xs">
          <label className="flex items-center gap-2">
            <span className="text-slate-500">Cổng Chrome CDP:</span>
            <input
              type="text"
              value={cdpUrl}
              disabled={anyBusy}
              onChange={(e) => onChangeCdpUrl(e.target.value)}
              className="w-48 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-slate-900"
            />
          </label>

          {selectedTabObj && (
            <span className="max-w-md truncate font-mono text-[11px] text-slate-500">
              {selectedTabObj.url}
            </span>
          )}

          {notifPerm !== 'granted' && notifPerm !== 'unsupported' && (
            <button
              type="button"
              onClick={onEnableNotifications}
              className="inline-flex items-center gap-1.5 rounded-lg border border-blue-200 bg-blue-50 px-3 py-1 font-medium text-blue-700 hover:bg-blue-100"
            >
              <Bell className="h-3.5 w-3.5" />
              Bật Desktop Notification
            </button>
          )}
        </div>
      )}
    </section>
  );
};
