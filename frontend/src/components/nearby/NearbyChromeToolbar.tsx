import React from 'react';
import { Chrome, Globe, MapPin, Pin, RefreshCw } from 'lucide-react';
import { NEARBY_MAP_PROVIDER_CONFIG, NEARBY_MAP_VISIBILITY_FLAGS } from '../../config/nearbyMapUiConfig';
import { NaverMapCdpStatus, NearbyMapProvider } from '../../types';
import { stripEmojis } from '../bento/BentoPrimitives';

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
  const cleanCdpMessage = stripEmojis(cdp.message || '');

  return (
    <section className="bento-card-compact">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex min-w-0 items-center gap-3.5">
          <div
            className={`flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl ${
              mapProvider === 'google'
                ? 'bg-blue-50 text-blue-600'
                : 'bg-emerald-50 text-emerald-600'
            }`}
          >
            {mapProvider === 'google' ? (
              <Globe className="h-6 w-6" />
            ) : (
              <MapPin className="h-6 w-6" />
            )}
          </div>
          <div className="min-w-0">
            <h2 className="text-xl font-bold tracking-tight text-slate-900">
              {providerCopy.title}
            </h2>
            <p className="text-[15px] text-slate-500">{providerCopy.subtitle}</p>
          </div>
        </div>

        <div className="flex min-w-0 flex-wrap items-center gap-2.5">
          <span
            className={`inline-flex max-w-full items-center gap-2 rounded-full border px-3.5 py-2 text-[14px] font-semibold ${
              cdp.connected && (cdp.hwnd || cdp.mainWindowHandle)
                ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                : cdp.isGhostProcess ||
                    cdp.reason === 'hidden_or_headless_process'
                  ? 'border-rose-200 bg-rose-50 text-rose-700'
                  : 'border-amber-200 bg-amber-50 text-amber-700'
            }`}
          >
            <span
              className={`h-2.5 w-2.5 shrink-0 rounded-full ${
                cdp.connected && (cdp.hwnd || cdp.mainWindowHandle)
                  ? 'bg-emerald-500'
                  : cdp.isGhostProcess ||
                      cdp.reason === 'hidden_or_headless_process'
                    ? 'bg-rose-500'
                    : 'bg-amber-500'
              }`}
            />
            <span className="truncate">{cleanCdpMessage}</span>
          </span>

          <button
            type="button"
            onClick={onCheckCdp}
            disabled={cdpBusy}
            className="bento-btn-secondary h-11 px-4 text-[15px]"
          >
            <RefreshCw
              className={`h-4 w-4 ${cdpBusy ? 'animate-spin' : ''}`}
            />
            Kiểm tra 9222
          </button>

          <button
            type="button"
            onClick={onOpenFreePinterest}
            className="inline-flex h-11 items-center gap-2 rounded-2xl border border-rose-200 bg-rose-50 px-4 text-[15px] font-semibold text-rose-700 transition hover:bg-rose-100"
          >
            <Pin className="h-4 w-4" />
            Tìm tự do Pinterest Web
          </button>

          <button
            type="button"
            onClick={onOpenChrome}
            disabled={cdpBusy}
            className="inline-flex h-11 items-center gap-2 rounded-2xl bg-emerald-600 px-5 text-[15px] font-bold text-white shadow-sm transition hover:bg-emerald-700 disabled:opacity-50"
          >
            <Chrome className="h-4 w-4" />
            {providerCopy.chromeButtonLabel}
          </button>
        </div>
      </div>

      {NEARBY_MAP_VISIBILITY_FLAGS.showProviderSwitcher && (
        <div className="mt-5 border-t border-slate-100 pt-4">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {(['google', 'naver'] as const).map((providerKey) => {
              const cfg = NEARBY_MAP_PROVIDER_CONFIG[providerKey];
              const active = mapProvider === providerKey;
              return (
                <button
                  key={providerKey}
                  type="button"
                  disabled={isRunning}
                  onClick={() => onSelectProvider(providerKey)}
                  className={`flex min-w-0 items-center justify-between gap-3 rounded-2xl border px-4 py-3.5 text-left transition disabled:cursor-not-allowed disabled:opacity-60 ${
                    active
                      ? 'border-blue-600 bg-blue-50/70 text-blue-950 shadow-xs'
                      : 'border-slate-200 bg-slate-50/70 text-slate-700 hover:bg-slate-100/70'
                  }`}
                >
                  <div className="flex min-w-0 items-center gap-3">
                    <span
                      className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${
                        active
                          ? 'bg-blue-600 text-white'
                          : 'border border-slate-200 bg-white text-slate-500'
                      }`}
                    >
                      {providerKey === 'google' ? (
                        <Globe className="h-5 w-5" />
                      ) : (
                        <MapPin className="h-5 w-5" />
                      )}
                    </span>
                    <div className="min-w-0">
                      <div className="truncate text-base font-bold">{cfg.label}</div>
                      <div className="truncate text-[14px] text-slate-500">
                        {cfg.originSubtitle}
                      </div>
                    </div>
                  </div>
                  <span
                    className={`shrink-0 rounded-full px-3 py-1 text-[13px] font-semibold ${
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
          <p className="mt-2.5 text-[14px] text-slate-500">
            {providerCopy.chromeCheckHint}
          </p>
        </div>
      )}
    </section>
  );
};
