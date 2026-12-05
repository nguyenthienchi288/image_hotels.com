import React, { useEffect, useRef, useState } from 'react';
import { ExternalLink, Loader2, Map as MapIcon, Navigation, X } from 'lucide-react';
import { NaverMapBuildingOrigin, NaverMapPlace, NearbyMapProvider } from '../types';
import { NEARBY_MAP_PROVIDER_CONFIG } from '../config/nearbyMapUiConfig';

interface NaverMapDistanceModalProps {
  open: boolean;
  onClose: () => void;
  buildingOrigin: NaverMapBuildingOrigin;
  places: NaverMapPlace[];
  focusedPlace?: NaverMapPlace | null;
  mapProvider?: NearbyMapProvider;
}

interface LeafletGlobal {
  map: (el: HTMLElement, opts?: Record<string, unknown>) => LeafletMap;
  tileLayer: (url: string, opts?: Record<string, unknown>) => LeafletLayer;
  divIcon: (opts: Record<string, unknown>) => unknown;
  marker: (
    latlng: [number, number],
    opts?: Record<string, unknown>,
  ) => LeafletMarker;
  polyline: (
    latlngs: Array<[number, number]>,
    opts?: Record<string, unknown>,
  ) => LeafletLayer;
  latLngBounds: (points: Array<[number, number]>) => unknown;
}

interface LeafletLayer {
  addTo: (map: LeafletMap) => this;
}

interface LeafletMarker extends LeafletLayer {
  bindTooltip: (content: string, opts?: Record<string, unknown>) => LeafletMarker;
  bindPopup: (content: string) => LeafletMarker;
  openPopup: () => LeafletMarker;
}

interface LeafletMap {
  setView: (center: [number, number], zoom: number) => void;
  fitBounds: (bounds: unknown, opts?: Record<string, unknown>) => void;
  remove: () => void;
}

let leafletLoaderPromise: Promise<LeafletGlobal> | null = null;

function loadLeaflet(): Promise<LeafletGlobal> {
  const win = window as unknown as { L?: LeafletGlobal };
  if (win.L) return Promise.resolve(win.L);
  if (leafletLoaderPromise) return leafletLoaderPromise;

  leafletLoaderPromise = new Promise((resolve, reject) => {
    const cssId = 'leaflet-1-9-4-css';
    if (!document.getElementById(cssId)) {
      const link = document.createElement('link');
      link.id = cssId;
      link.rel = 'stylesheet';
      link.href = 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.css';
      document.head.appendChild(link);
    }

    const scriptId = 'leaflet-1-9-4-js';
    const existingScript = document.getElementById(
      scriptId,
    ) as HTMLScriptElement | null;
    if (existingScript) {
      existingScript.addEventListener('load', () => {
        if (win.L) resolve(win.L);
        else reject(new Error('Không thể khởi tạo Leaflet.'));
      });
      return;
    }

    const script = document.createElement('script');
    script.id = scriptId;
    script.src = 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.js';
    script.async = true;
    script.onload = () => {
      if (win.L) resolve(win.L);
      else reject(new Error('Không tải được thư viện bản đồ Leaflet.'));
    };
    script.onerror = () => {
      leafletLoaderPromise = null;
      reject(new Error('Không thể kết nối CDN unpkg để tải bản đồ.'));
    };
    document.body.appendChild(script);
  });

  return leafletLoaderPromise;
}

function escapeHtml(raw: string): string {
  return (raw || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatDistLabel(place: NaverMapPlace): string {
  const km =
    place.distanceKm !== undefined
      ? place.distanceKm.toFixed(2)
      : place.distanceMeters !== undefined
        ? (place.distanceMeters / 1000).toFixed(2)
        : '?';
  const mText =
    place.distanceMeters !== undefined ? ` (${place.distanceMeters} m)` : '';
  return `Cách tòa nhà: ${km} km${mText}`;
}

export function NaverMapDistanceModal({
  open,
  onClose,
  buildingOrigin,
  places,
  focusedPlace,
  mapProvider,
}: NaverMapDistanceModalProps) {
  const activeProvider: NearbyMapProvider =
    mapProvider ||
    buildingOrigin.provider ||
    focusedPlace?.mapProvider ||
    (places.some((p) => p.mapProvider === 'google') ? 'google' : 'naver');
  const providerCopy = NEARBY_MAP_PROVIDER_CONFIG[activeProvider];
  const mapContainerRef = useRef<HTMLDivElement | null>(null);
  const mapInstanceRef = useRef<LeafletMap | null>(null);
  const [loadingMap, setLoadingMap] = useState(true);
  const [mapError, setMapError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setLoadingMap(true);
    setMapError(null);

    loadLeaflet()
      .then((L) => {
        if (cancelled || !mapContainerRef.current) return;

        if (mapInstanceRef.current) {
          mapInstanceRef.current.remove();
          mapInstanceRef.current = null;
        }

        const map = L.map(mapContainerRef.current, {
          zoomControl: true,
        });
        mapInstanceRef.current = map;

        L.tileLayer(
          'https://{s}.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}{r}.png',
          {
            attribution: '&copy; OpenStreetMap &copy; CARTO',
            maxZoom: 19,
          },
        ).addTo(map);

        const originLatLng: [number, number] = [
          buildingOrigin.lat,
          buildingOrigin.lng,
        ];

        const buildingIcon = L.divIcon({
          className: 'naver-map-custom-pin',
          html: `<div style="display:flex;align-items:center;justify-content:center;width:36px;height:36px;border-radius:9999px;background:#dc2626;color:#fff;font-size:12px;font-weight:800;border:3px solid #fff;box-shadow:0 3px 10px rgba(0,0,0,.35);">HQ</div>`,
          iconSize: [36, 36],
          iconAnchor: [18, 18],
        });

        const originMarker = L.marker(originLatLng, { icon: buildingIcon }).addTo(
          map,
        );
        originMarker.bindTooltip(
          `Mốc: ${escapeHtml(buildingOrigin.nameEn)}`,
          { permanent: true, direction: 'top', offset: [0, -14] },
        );
        const originSubHtml =
          activeProvider !== 'google' &&
          buildingOrigin.nameKo &&
          buildingOrigin.nameKo !== buildingOrigin.nameEn
            ? `<br/><span style="color:#475569;font-size:12px;">${escapeHtml(buildingOrigin.nameKo)}</span>`
            : '';
        originMarker.bindPopup(
          `<div style="font-family:sans-serif;min-width:180px;">
            <strong style="color:#b91c1c;">Mốc: ${escapeHtml(buildingOrigin.nameEn)}</strong>${originSubHtml}
          </div>`,
        );

        const boundsPoints: Array<[number, number]> = [originLatLng];

        const placesToRender = focusedPlace
          ? [focusedPlace]
          : places.filter((p) => p.lat !== undefined && p.lng !== undefined);

        placesToRender.forEach((place, idx) => {
          if (place.lat === undefined || place.lng === undefined) return;
          const pt: [number, number] = [place.lat, place.lng];
          boundsPoints.push(pt);

          const kmVal =
            place.distanceKm ??
            (place.distanceMeters !== undefined
              ? place.distanceMeters / 1000
              : 0);
          const color = focusedPlace
            ? '#2563eb'
            : kmVal <= 0.5
              ? '#059669'
              : kmVal <= 1.5
                ? '#2563eb'
                : '#d97706';

          const placeIcon = L.divIcon({
            className: 'naver-map-place-pin',
            html: `<div style="display:flex;align-items:center;justify-content:center;width:28px;height:28px;border-radius:9999px;background:${color};color:#fff;font-size:11px;font-weight:700;border:2.5px solid #fff;box-shadow:0 2px 8px rgba(0,0,0,.3);">${focusedPlace ? 'A' : idx + 1}</div>`,
            iconSize: [28, 28],
            iconAnchor: [14, 14],
          });

          const marker = L.marker(pt, { icon: placeIcon }).addTo(map);
          const distLabel = formatDistLabel(place);
          const walkHtml =
            place.walkingDistanceKm !== undefined
              ? `Đi bộ ~${place.walkingDistanceKm} km (~${place.walkingMinutes || 1} phút)`
              : '';
          const dirUrl =
            activeProvider === 'google'
              ? place.googleDirectionsUrl || place.naverDirectionsUrl
              : place.naverDirectionsUrl || place.googleDirectionsUrl;
          const dirBtnText =
            activeProvider === 'google'
              ? 'Chỉ đường Google Maps'
              : 'Chỉ đường trên Naver';
          const navBtn = dirUrl
            ? `<div style="margin-top:8px;"><a href="${escapeHtml(dirUrl)}" target="_blank" rel="noreferrer" style="display:inline-block;padding:5px 10px;border-radius:6px;background:#059669;color:#fff;font-size:11px;font-weight:600;text-decoration:none;">${escapeHtml(dirBtnText)}</a></div>`
            : '';
          const placeSubtitle =
            activeProvider !== 'google' &&
            place.nameKo &&
            place.nameKo !== place.nameEn
              ? `${escapeHtml(place.nameKo)} • ${escapeHtml(place.categoryVi)}`
              : escapeHtml(place.categoryVi);

          marker.bindPopup(
            `<div style="font-family:sans-serif;min-width:210px;">
              <strong style="color:#0f172a;font-size:13px;">${escapeHtml(place.nameEn)}</strong><br/>
              <span style="color:#64748b;font-size:11px;">${placeSubtitle}</span>
              <div style="margin-top:6px;font-size:12px;font-weight:600;color:${color};">${escapeHtml(distLabel)}</div>
              ${walkHtml ? `<div style="font-size:11px;color:#334155;">${escapeHtml(walkHtml)}</div>` : ''}
              ${navBtn}
            </div>`,
          );

          if (focusedPlace) {
            L.polyline([originLatLng, pt], {
              color: '#2563eb',
              weight: 4,
              opacity: 0.85,
              dashArray: '8 6',
            }).addTo(map);

            const midPt: [number, number] = [
              (originLatLng[0] + pt[0]) / 2,
              (originLatLng[1] + pt[1]) / 2,
            ];
            const midIcon = L.divIcon({
              className: 'naver-map-dist-label',
              html: `<div style="white-space:nowrap;padding:4px 10px;border-radius:9999px;background:#1e3a8a;color:#fff;font-size:11px;font-weight:700;border:2px solid #fff;box-shadow:0 2px 8px rgba(0,0,0,.3);transform:translate(-50%,-50%);">${escapeHtml(distLabel)}</div>`,
              iconSize: [0, 0],
            });
            L.marker(midPt, { icon: midIcon }).addTo(map);
            marker.bindTooltip(`${escapeHtml(place.nameEn)}`, {
              permanent: true,
              direction: 'top',
              offset: [0, -12],
            });
            marker.openPopup();
          } else {
            L.polyline([originLatLng, pt], {
              color,
              weight: 2,
              opacity: 0.45,
              dashArray: '4 4',
            }).addTo(map);
          }
        });

        if (boundsPoints.length > 1) {
          map.fitBounds(L.latLngBounds(boundsPoints), { padding: [55, 55] });
        } else {
          map.setView(originLatLng, 16);
        }

        setLoadingMap(false);
      })
      .catch((err) => {
        if (!cancelled) {
          setMapError(
            err instanceof Error
              ? err.message
              : 'Không tải được bản đồ vị trí.',
          );
          setLoadingMap(false);
        }
      });

    return () => {
      cancelled = true;
      if (mapInstanceRef.current) {
        mapInstanceRef.current.remove();
        mapInstanceRef.current = null;
      }
    };
  }, [open, buildingOrigin, places, focusedPlace]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 p-4 backdrop-blur-xs"
      onClick={onClose}
    >
      <div
        className="flex h-[84vh] w-full max-w-5xl flex-col overflow-hidden rounded-3xl border border-slate-200 bg-white shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-6 py-4">
          <div className="flex items-center gap-3.5">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-blue-50 text-blue-600">
              <MapIcon className="h-5 w-5" />
            </div>
            <div>
              <h3 className="text-lg font-bold text-slate-900">
                {focusedPlace
                  ? `Bản đồ vị trí & Khoảng cách: ${focusedPlace.nameEn}`
                  : `Bản đồ tổng quan các địa điểm quanh ${buildingOrigin.nameEn}`}
              </h3>
              <p className="text-[14px] text-slate-500">
                Mốc: <strong>{buildingOrigin.nameEn}</strong>
                {activeProvider !== 'google' &&
                  buildingOrigin.nameKo &&
                  buildingOrigin.nameKo !== buildingOrigin.nameEn && (
                    <> ({buildingOrigin.nameKo})</>
                  )}
                {focusedPlace && focusedPlace.distanceKm !== undefined && (
                  <>
                    {' '}
                    •{' '}
                    <span className="font-semibold text-blue-700">
                      {formatDistLabel(focusedPlace)}
                    </span>
                    {focusedPlace.walkingDistanceKm !== undefined && (
                      <>
                        {' '}
                        • Đi bộ ~{focusedPlace.walkingDistanceKm} km (~
                        {focusedPlace.walkingMinutes} phút)
                      </>
                    )}
                  </>
                )}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {(activeProvider === 'google'
              ? focusedPlace?.googleDirectionsUrl ||
                focusedPlace?.naverDirectionsUrl
              : focusedPlace?.naverDirectionsUrl ||
                focusedPlace?.googleDirectionsUrl) && (
              <a
                href={
                  activeProvider === 'google'
                    ? focusedPlace?.googleDirectionsUrl ||
                      focusedPlace?.naverDirectionsUrl
                    : focusedPlace?.naverDirectionsUrl ||
                      focusedPlace?.googleDirectionsUrl
                }
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-3.5 py-2 text-xs font-semibold text-white shadow-xs transition hover:bg-emerald-700"
              >
                <Navigation className="h-3.5 w-3.5" />
                {providerCopy.directionsCtaLabel}
                <ExternalLink className="h-3 w-3" />
              </a>
            )}
            <button
              type="button"
              onClick={onClose}
              className="rounded-xl border border-slate-200 bg-slate-50 p-2 text-slate-500 transition hover:bg-slate-100 hover:text-slate-900"
              title="Đóng (Esc)"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Map Canvas */}
        <div className="relative flex-1 bg-slate-100">
          {loadingMap && (
            <div className="absolute inset-0 z-10 flex items-center justify-center bg-white/80 text-xs font-medium text-slate-600">
              <Loader2 className="mr-2 h-4 w-4 animate-spin text-blue-600" />
              Đang tải bản đồ trực quan OpenStreetMap...
            </div>
          )}
          {mapError && (
            <div className="absolute inset-0 z-10 flex items-center justify-center bg-white p-6 text-center text-sm text-rose-600">
              {mapError}
            </div>
          )}
          <div ref={mapContainerRef} className="h-full w-full" />
        </div>

        {/* Chú thích */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 bg-slate-50 px-6 py-3 text-[13px] text-slate-600">
          <div className="flex flex-wrap items-center gap-4">
            <span className="inline-flex items-center gap-1.5 font-medium">
              <span className="h-3 w-3 rounded-full bg-red-600" />
              Tòa nhà mốc
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-3 w-3 rounded-full bg-emerald-600" />
              Rất gần (≤ 0.5 km)
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-3 w-3 rounded-full bg-blue-600" />
              Gần (0.51 – 1.5 km)
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-3 w-3 rounded-full bg-amber-600" />
              Xa hơn (&gt; 1.5 km)
            </span>
          </div>
          <span>
            Bấm vào từng điểm ghim để xem chi tiết &amp; mở chỉ đường{' '}
            {providerCopy.shortLabel}
          </span>
        </div>
      </div>
    </div>
  );
}
