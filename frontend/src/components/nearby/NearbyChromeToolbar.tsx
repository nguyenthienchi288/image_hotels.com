import React from 'react';
import { Chrome, Globe, MapPin, Pin, RefreshCw } from 'lucide-react';
import { NEARBY_MAP_PROVIDER_CONFIG, NEARBY_MAP_VISIBILITY_FLAGS } from '../../config/nearbyMapUiConfig';
import { NaverMapCdpStatus, NearbyMapProvider } from '../../types';

interface NearbyChromeToolbarProps {
  mapProvider: NearbyMapProvider;
  cdp: NaverMapCdpStatus;
  cdpBusy: boolean;
  isRunning: boolean;
  onCheckCdp: () => void;
  onOpenChrome: () => void;
  onSelectProvider: (provider: NearbyMapProvider) => void;
  onOpenFreePinterest: () => void;
}

export const NearbyChromeToolbar: React.FC<NearbyChromeToolbarProps> = ({
  mapProvider,
  cdp,
  cdpBusy,
  isRunning,
  onCheckCdp,
  onOpenChrome,
  onSelectProvider,
  onOpenFreePinterest,
}) => {
  const providerCopy = NEARBY_MAP_PROVIDER_CONFIG[mapProvider];

  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3">
          <div
            className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${
              mapProvider === 'google'
                ? 'bg-blue-50 text-blue-600'
                : 'bg-emerald-50 text-emerald-600'
            }`}
          >
            {mapProvider === 'google' ? (
              <Globe className="h-5 w-5" />
            ) : (
              <MapPin className="h-5 w-5" />
            )}
          </div>
          <div className="min-w-0">
            <h2 className="text-base font-bold text-slate-900">
              {providerCopy.title}
            </h2>
            <p className="text-xs text-slate-500">{providerCopy.subtitle}</p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <span
            className={`inline-flex max-w-full items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-medium ${
              cdp.connected && (cdp.hwnd || cdp.mainWindowHandle)
                ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                : cdp.isGhostProcess ||
                    cdp.reason === 'hidden_or_headless_process'
                  ? 'border-rose-200 bg-rose-50 text-rose-700'
                  : 'border-amber-200 bg-amber-50 text-amber-700'
            }`}
          >
            <span
              className={`h-2 w-2 shrink-0 rounded-full ${
                cdp.connected && (cdp.hwnd || cdp.mainWindowHandle)
                  ? 'bg-emerald-500'
                  : cdp.isGhostProcess ||
                      cdp.reason === 'hidden_or_headless_process'
                    ? 'bg-rose-500'
                    : 'bg-amber-500'
              }`}
            />
            <span className="truncate">{cdp.message}</span>
          </span>

          <button
            type="button"
            onClick={onCheckCdp}
            disabled={cdpBusy}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-semibold text-slate-700 transition hover:bg-slate-100 disabled:opacity-50"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${cdpBusy ? 'animate-spin' : ''}`}
            />
            Kiểm tra 9222
          </button>

          <button
            type="button"
            onClick={onOpenFreePinterest}
            className="inline-flex items-center gap-1.5 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2 text-xs font-bold text-rose-700 transition hover:bg-rose-100"
          >
            <Pin className="h-3.5 w-3.5" />
            Tìm tự do Pinterest Web
          </button>

          <button
            type="button"
            onClick={onOpenChrome}
            disabled={cdpBusy}
            className="inline-flex items-center gap-2 rounded-xl bg-emerald-600 px-4 py-2 text-xs font-semibold text-white shadow-sm transition hover:bg-emerald-700 disabled:opacity-50"
          >
            <Chrome className="h-4 w-4" />
            {providerCopy.chromeButtonLabel}
          </button>
        </div>
      </div>

      {NEARBY_MAP_VISIBILITY_FLAGS.showProviderSwitcher && (
        <div className="mt-4 border-t border-slate-100 pt-3.5">
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {(['google', 'naver'] as const).map((providerKey) => {
              const cfg = NEARBY_MAP_PROVIDER_CONFIG[providerKey];
              const active = mapProvider === providerKey;
              return (
                <button
                  key={providerKey}
                  type="button"
                  disabled={isRunning}
                  onClick={() => onSelectProvider(providerKey)}
                  className={`flex min-w-0 items-center justify-between gap-2 rounded-xl border px-3.5 py-2.5 text-left transition disabled:cursor-not-allowed disabled:opacity-60 ${
                    active
                      ? 'border-blue-600 bg-blue-50/70 text-blue-950 shadow-xs'
                      : 'border-slate-200 bg-slate-50/60 text-slate-700 hover:bg-slate-100/70'
                  }`}
                >
                  <div className="flex min-w-0 items-center gap-2.5">
                    <span
                      className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg ${
                        active
                          ? 'bg-blue-600 text-white'
                          : 'border border-slate-200 bg-white text-slate-500'
                      }`}
                    >
                      {providerKey === 'google' ? (
                        <Globe className="h-4 w-4" />
                      ) : (
                        <MapPin className="h-4 w-4" />
                      )}
                    </span>
                    <div className="min-w-0">
                      <div className="truncate text-xs font-bold">{cfg.label}</div>
                      <div className="truncate text-[11px] text-slate-500">
                        {cfg.originSubtitle}
                      </div>
                    </div>
                  </div>
                  <span
                    className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                      active
                        ? 'bg-blue-600 text-white'
                        : 'bg-slate-200/80 text-slate-600'
                    }`}
                  >
                    {cfg.regionTag}
                  </span>
                </button>
              );
            })}
          </div>
          <p className="mt-2 text-[11px] text-slate-500">
            {providerCopy.chromeCheckHint}
          </p>
        </div>
      )}
    </section>
  );
};
