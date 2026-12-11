import React from 'react';
import { Bell, Chrome, Loader2, RefreshCw, Settings2 } from 'lucide-react';
import { BENTO_UI_MASTER_CONFIG } from '../../config/bentoUiMasterConfig';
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
    <section className="rounded-2xl border border-slate-200/80 bg-slate-50/80 p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 flex-wrap items-center gap-2.5">
          {cdp.connected && (cdp.hwnd || cdp.mainWindowHandle) && selectedTabObj ? (
            <span className="inline-flex max-w-full items-center gap-2 rounded-full border border-emerald-200 bg-emerald-50 px-3.5 py-1.5 text-[14px] font-semibold text-emerald-700">
              <span className="h-2 w-2 shrink-0 rounded-full bg-emerald-500 animate-pulse" />
              <span className="truncate">
                Chrome (PID={cdp.pid}, HWND={cdp.hwnd || cdp.mainWindowHandle}) -{' '}
                {selectedTabObj.title}
              </span>
            </span>
          ) : cdp.connected && (cdp.hwnd || cdp.mainWindowHandle) ? (
            <span className="inline-flex max-w-full items-center gap-2 rounded-full border border-amber-200 bg-amber-50 px-3.5 py-1.5 text-[14px] font-semibold text-amber-800">
              <span className="h-2 w-2 shrink-0 rounded-full bg-amber-500" />
              <span className="truncate">
                Chrome (PID={cdp.pid}, HWND={cdp.hwnd || cdp.mainWindowHandle}) mở nhưng chưa có tab Google Flow
              </span>
            </span>
          ) : cdp.isGhostProcess || cdp.reason === 'hidden_or_headless_process' ? (
            <span className="inline-flex max-w-full items-center gap-2 rounded-full border border-rose-200 bg-rose-50 px-3.5 py-1.5 text-[14px] font-semibold text-rose-700">
              <span className="h-2 w-2 shrink-0 rounded-full bg-rose-500" />
              <span className="break-words">{cdp.message}</span>
            </span>
          ) : (
            <span className="inline-flex items-center gap-2 rounded-full border border-amber-200 bg-amber-50 px-3.5 py-1.5 text-[14px] font-semibold text-amber-800">
              <span className="h-2 w-2 shrink-0 rounded-full bg-amber-500" />
              Chưa kết nối Chrome (9222)
            </span>
          )}

          {selectedTabObj && (
            <span className="max-w-full truncate sm:max-w-sm rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-[13px] font-medium text-slate-600">
              {selectedTabObj.isCollection
                ? `Dự án / Thư mục: ${task1.lockedCollectionName || task2.lockedCollectionName || selectedTabObj.collectionName || selectedTabObj.title}`
                : BENTO_UI_MASTER_CONFIG.modules.flow.flowDomainHint}
            </span>
          )}

          {cdp.flowTabs.length > 1 && (
            <select
              disabled={anyBusy}
              value={selectedTabId}
              onChange={(e) => onSelectTabId(e.target.value)}
              className="h-11 max-w-xs rounded-xl border border-slate-200 bg-white px-3 text-[14px] font-medium text-slate-900 focus:border-blue-500 focus:outline-none"
            >
              {cdp.flowTabs.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.title}
                </option>
              ))}
            </select>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={onToggleCdpAdvanced}
            className="inline-flex h-11 items-center justify-center rounded-xl border border-slate-200 bg-white px-3.5 text-[15px] font-semibold text-slate-700 transition hover:bg-slate-50"
            title="Cài đặt cổng CDP & Thông báo"
          >
            <Settings2 className="h-4 w-4" />
          </button>

          <button
            type="button"
            disabled={isCheckingCdp}
            onClick={onCheckCdp}
            className="inline-flex h-11 items-center gap-2 rounded-xl border border-slate-200 bg-white px-4 text-[15px] font-semibold text-slate-700 transition hover:bg-slate-50 disabled:opacity-50"
          >
            <RefreshCw
              className={`h-4 w-4 ${isCheckingCdp ? 'animate-spin' : ''}`}
            />
            Kiểm tra
          </button>

          <button
            type="button"
            disabled={isLaunchingChrome}
            onClick={onLaunchChrome}
            className="inline-flex h-11 items-center gap-2 rounded-xl bg-blue-600 px-4 text-[15px] font-semibold text-white shadow-sm transition hover:bg-blue-700 disabled:opacity-50"
          >
            {isLaunchingChrome ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Chrome className="h-4 w-4" />
            )}
            Mở Chrome làm việc
          </button>
        </div>
      </div>

      {showCdpAdvanced && (
        <div className="mt-3.5 flex flex-wrap items-center justify-between gap-3 border-t border-slate-200/80 pt-3.5 text-[14px]">
          <label className="flex flex-wrap items-center gap-2.5">
            <span className="font-medium text-slate-600">Cổng Chrome CDP:</span>
            <input
              type="text"
              value={cdpUrl}
              disabled={anyBusy}
              onChange={(e) => onChangeCdpUrl(e.target.value)}
              className="h-10 w-52 rounded-xl border border-slate-200 bg-white px-3 text-[14px] text-slate-900 focus:border-blue-500 focus:outline-none"
            />
          </label>

          {selectedTabObj && (
            <span className="max-w-md truncate font-mono text-[13px] text-slate-500">
              {selectedTabObj.url}
            </span>
          )}

          {notifPerm !== 'granted' && notifPerm !== 'unsupported' && (
            <button
              type="button"
              onClick={onEnableNotifications}
              className="inline-flex h-10 items-center gap-1.5 rounded-xl border border-blue-200 bg-blue-50 px-3.5 text-[14px] font-semibold text-blue-700 transition hover:bg-blue-100"
            >
              <Bell className="h-4 w-4" />
              Bật thông báo màn hình
            </button>
          )}
        </div>
      )}
    </section>
  );
};
