import React, { useEffect, useState } from 'react';
import {
  Check,
  ExternalLink,
  ImagePlus,
  Loader2,
  RefreshCw,
  Search,
  Sparkles,
  X,
} from 'lucide-react';
import {
  getPinterestProxyUrl,
  searchPinterestWeb,
} from '../services/api';
import {
  NaverMapPlace,
  NearbyMapProvider,
  PinterestSearchResultItem,
} from '../types';

export interface PinterestModalSubmitItem {
  imageUrl: string;
  highResUrl?: string;
  pinUrl?: string;
  wideShotReason?: string;
}

interface PinterestSearchModalProps {
  open: boolean;
  mode: 'place' | 'free_search';
  place: NaverMapPlace | null;
  buildingQuery?: string;
  mapProvider?: NearbyMapProvider;
  cityRegionHint?: string;
  onClose: () => void;
  onApplyToPlace: (
    place: NaverMapPlace,
    applyMode: 'append' | 'replace',
    items: PinterestModalSubmitItem[],
  ) => Promise<void>;
  onAddCustomPlace: (
    placeNameEn: string,
    searchQuery: string,
    items: PinterestModalSubmitItem[],
  ) => Promise<void>;
}

export function PinterestSearchModal({
  open,
  mode,
  place,
  buildingQuery,
  mapProvider,
  cityRegionHint,
  onClose,
  onApplyToPlace,
  onAddCustomPlace,
}: PinterestSearchModalProps) {
  const effectiveProvider: NearbyMapProvider =
    mapProvider || place?.mapProvider || 'naver';
  const [query, setQuery] = useState('');
  const [customPlaceNameEn, setCustomPlaceNameEn] = useState('');
  const [wideShotOnly, setWideShotOnly] = useState(true);
  const [aiVerifyWideShot, setAiVerifyWideShot] = useState(false);

  const [searching, setSearching] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [results, setResults] = useState<PinterestSearchResultItem[]>([]);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [usedFallback, setUsedFallback] = useState(false);

  const runSearch = async (overrideQuery?: string) => {
    const targetQ = (overrideQuery ?? query).trim();
    if (!targetQ && !place) {
      setError('Vui lòng nhập từ khóa địa điểm hoặc khu vực muốn tìm trên Pinterest.');
      return;
    }
    setSearching(true);
    setError(null);
    setSelectedIds([]);
    try {
      const res = await searchPinterestWeb({
        query: targetQ || undefined,
        nameEn: place?.nameEn,
        nameKo: place?.nameKo,
        addressEn: place?.addressEn,
        addressKo: place?.roadAddressKo || place?.addressKo,
        buildingQuery,
        cityRegionHint: cityRegionHint || undefined,
        mapProvider: effectiveProvider,
        categoryKey: place?.categoryKey,
        limit: 20,
        wideShotOnly,
        aiVerifyWideShot,
      });
      setResults(res.results || []);
      setUsedFallback(Boolean(res.usedFallbackSearch));
      if (!targetQ && res.query) {
        setQuery(res.query);
      }
      if ((res.results || []).length === 0) {
        setError(
          'Chưa tìm thấy ảnh góc rộng phù hợp. Hãy thử bỏ bớt từ khóa hoặc tắt lọc AI.',
        );
      }
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Lỗi khi tìm kiếm ảnh trên Web Pinterest.',
      );
    } finally {
      setSearching(false);
    }
  };

  useEffect(() => {
    if (!open) return;
    setResults([]);
    setSelectedIds([]);
    setError(null);

    if (mode === 'place' && place) {
      const regionSuffix =
        effectiveProvider === 'google' && cityRegionHint
          ? ` ${cityRegionHint}`
          : '';
      const initialQ = `${place.nameEn}${regionSuffix} architecture exterior interior wide view`;
      setQuery(initialQ);
      setCustomPlaceNameEn(place.nameEn);
      void runSearch(initialQ);
    } else {
      const baseHint = buildingQuery
        ? `${buildingQuery} architecture exterior wide view`
        : '';
      setQuery(baseHint);
      setCustomPlaceNameEn('');
      if (baseHint) {
        void runSearch(baseHint);
      }
    }
  }, [open, mode, place?.placeId]);

  if (!open) return null;

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
    );
  };

  const selectedItems: PinterestModalSubmitItem[] = results
    .filter((r) => selectedIds.includes(r.id))
    .map((r) => ({
      imageUrl: r.imageUrl,
      highResUrl: r.highResUrl,
      pinUrl: r.pinUrl,
      wideShotReason: r.wideShotReason,
    }));

  const handlePlaceSubmit = async (applyMode: 'append' | 'replace') => {
    if (!place || selectedItems.length === 0) return;
    setSubmitting(true);
    setError(null);
    try {
      await onApplyToPlace(place, applyMode, selectedItems);
      onClose();
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Không tải và lưu được ảnh Pinterest cho địa điểm.',
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleFreeSearchSubmit = async () => {
    if (selectedItems.length === 0) return;
    const nameEn = (customPlaceNameEn || query).trim();
    if (!nameEn) {
      setError('Vui lòng nhập Tên tiếng Anh cho mục ảnh mới.');
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      await onAddCustomPlace(nameEn, query.trim(), selectedItems);
      onClose();
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Không lưu được ảnh Pinterest vào danh sách.',
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 p-4 backdrop-blur-xs"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-[92vh] w-full max-w-6xl flex-col overflow-hidden rounded-3xl border border-slate-200 bg-white shadow-2xl"
      >
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 bg-gradient-to-r from-blue-50/70 via-white to-slate-50 px-6 py-4">
          <div>
            <h3 className="text-lg font-bold text-slate-900">
              {mode === 'place' && place
                ? `Tìm ảnh góc rộng trên Web Pinterest cho "${place.nameEn}"`
                : 'Tìm kiếm tự do ảnh tổng thể / góc rộng trên Web Pinterest'}
            </h3>
            <p className="text-[14px] text-slate-500">
              Tự động nâng cấp URL lên độ phân giải gốc cao nhất (/originals/ -&gt; /1200x/ -&gt; /736x/), lọc bỏ ảnh ghép dọc và đồ ăn cận cảnh.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl border border-slate-200 bg-white p-2 text-slate-500 hover:bg-slate-100 hover:text-slate-800"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Search Controls */}
        <div className="space-y-3 border-b border-slate-100 bg-slate-50/70 px-6 py-4 text-[14px]">
          <div className="flex flex-wrap items-center gap-2.5">
            <div className="relative min-w-[260px] flex-1">
              <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={query}
                disabled={searching}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    void runSearch();
                  }
                }}
                placeholder={
                  effectiveProvider === 'google'
                    ? 'VD: CN Tower Toronto architecture wide view / Coffee house interior wide...'
                    : 'VD: Haeundae Blueline Park architecture wide view / 서울 카페 외관 전경...'
                }
                className="bento-input h-12 pl-10 pr-4 text-[15px]"
              />
            </div>

            {mode === 'free_search' && (
              <input
                type="text"
                value={customPlaceNameEn}
                disabled={searching || submitting}
                onChange={(e) => setCustomPlaceNameEn(e.target.value)}
                placeholder="Tên EN lưu thư mục (VD: Haeundae_Sky_Capsule)"
                className="bento-input h-12 w-full sm:w-64 text-[15px]"
              />
            )}

            <button
              type="button"
              disabled={searching}
              onClick={() => void runSearch()}
              className="bento-btn-primary h-12 px-5 text-[15px]"
            >
              {searching ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Search className="h-4 w-4" />
              )}
              {searching ? 'Đang tìm...' : 'Tìm trên Pinterest'}
            </button>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-4">
              <label className="inline-flex cursor-pointer items-center gap-2 text-[14px] font-medium text-slate-700 select-none">
                <input
                  type="checkbox"
                  checked={wideShotOnly}
                  onChange={(e) => setWideShotOnly(e.target.checked)}
                  className="h-4 w-4 rounded border-slate-300 text-blue-600"
                />
                <span>Chỉ lấy hình tổng thể / khung ngang (bỏ ảnh ghép dọc)</span>
              </label>

              <label className="inline-flex cursor-pointer items-center gap-1.5 font-medium text-indigo-700 select-none">
                <input
                  type="checkbox"
                  checked={aiVerifyWideShot}
                  onChange={(e) => setAiVerifyWideShot(e.target.checked)}
                  className="h-3.5 w-3.5 rounded border-indigo-300 text-indigo-600"
                />
                <Sparkles className="h-3.5 w-3.5 text-indigo-600" />
                <span>Lọc AI góc rộng sâu (chặt hơn, tải chậm hơn chút)</span>
              </label>
            </div>

            {mode === 'place' && place && (
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[11px] text-slate-500">Gợi ý nhanh:</span>
                <button
                  type="button"
                  onClick={() => {
                    const regionPart =
                      effectiveProvider === 'google' && cityRegionHint
                        ? ` ${cityRegionHint}`
                        : '';
                    const q = `${place.nameEn}${regionPart} architecture exterior interior wide view`;
                    setQuery(q);
                    void runSearch(q);
                  }}
                  className="rounded-lg border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-100"
                >
                  EN + Góc rộng
                </button>
                {effectiveProvider !== 'google' &&
                  place.nameKo &&
                  place.nameKo !== place.nameEn && (
                    <button
                      type="button"
                      onClick={() => {
                        const q = `${place.nameKo} 외관 내부 전경`;
                        setQuery(q);
                        void runSearch(q);
                      }}
                      className="rounded-lg border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-100"
                    >
                      Hàn + 외관 내부
                    </button>
                  )}
                {effectiveProvider === 'google' && (
                  <button
                    type="button"
                    onClick={() => {
                      const q = `${place.nameEn} interior architecture design`;
                      setQuery(q);
                      void runSearch(q);
                    }}
                    className="rounded-lg border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-100"
                  >
                    EN + Nội thất
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setQuery(place.nameEn);
                    void runSearch(place.nameEn);
                  }}
                  className="rounded-lg border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-100"
                >
                  Tên thuần
                </button>
              </div>
            )}
          </div>

          {error && (
            <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
              {error}
            </div>
          )}
        </div>

        {/* Grid Results */}
        <div className="flex-1 overflow-y-auto p-5">
          {searching ? (
            <div className="flex flex-col items-center justify-center gap-3 py-16 text-xs text-slate-500">
              <Loader2 className="h-7 w-7 animate-spin text-rose-600" />
              <span>Đang tìm ảnh góc rộng chất lượng cao trên Web Pinterest...</span>
            </div>
          ) : results.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-slate-200 py-14 text-center text-xs text-slate-500">
              <span>Nhập từ khóa địa điểm/khu vực và bấm &quot;Tìm trên Pinterest&quot;.</span>
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5">
              {results.map((item) => {
                const selected = selectedIds.includes(item.id);
                return (
                  <div
                    key={item.id}
                    onClick={() => toggleSelect(item.id)}
                    className={`group relative cursor-pointer overflow-hidden rounded-xl border transition ${
                      selected
                        ? 'border-rose-600 ring-2 ring-rose-500/30 bg-rose-50/20'
                        : 'border-slate-200 bg-white hover:border-slate-300'
                    }`}
                  >
                    <div className="aspect-[4/3] w-full overflow-hidden bg-slate-100">
                      <img
                        src={getPinterestProxyUrl(item.imageUrl)}
                        alt={item.title || 'Pinterest wide view'}
                        loading="lazy"
                        className="h-full w-full object-cover transition duration-200 group-hover:scale-105"
                      />
                    </div>

                    <div
                      className={`absolute left-2 top-2 flex h-5 w-5 items-center justify-center rounded-full border text-white shadow ${
                        selected
                          ? 'border-rose-600 bg-rose-600'
                          : 'border-white/80 bg-slate-900/50'
                      }`}
                    >
                      {selected && <Check className="h-3.5 w-3.5" />}
                    </div>

                    <div className="absolute right-2 top-2 flex items-center gap-1">
                      <span className="rounded bg-slate-900/75 px-1.5 py-0.5 text-[9px] font-semibold text-white">
                        {item.isWideAspect ? 'Góc rộng' : 'Dọc'}
                      </span>
                      {item.pinUrl && (
                        <a
                          href={item.pinUrl}
                          target="_blank"
                          rel="noreferrer"
                          onClick={(e) => e.stopPropagation()}
                          title="Mở trang Pin gốc"
                          className="rounded bg-white/90 p-1 text-slate-700 hover:bg-white"
                        >
                          <ExternalLink className="h-2.5 w-2.5" />
                        </a>
                      )}
                    </div>

                    <div className="space-y-0.5 px-2 py-1.5 text-[10px] text-slate-600">
                      <div className="truncate font-medium text-slate-800">
                        {item.title || 'Pinterest architecture / space'}
                      </div>
                      <div className="flex items-center justify-between text-[9px] text-slate-400">
                        <span>
                          {item.width > 0 && item.height > 0
                            ? `${item.width}×${item.height}`
                            : 'Auto HD'}
                        </span>
                        <span>
                          {item.sourceProvider === 'pinterest_web'
                            ? 'Pinterest Direct'
                            : 'Web Index'}
                        </span>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Footer Actions */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 bg-slate-50 px-6 py-4 text-[14px]">
          <div className="text-slate-600">
            Đã chọn <strong className="text-blue-700">{selectedItems.length}</strong> ảnh
            {usedFallback && (
              <span className="ml-2 text-[13px] text-slate-400">
                (có bổ sung kết quả qua index Web Pinterest)
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              onClick={onClose}
              className="bento-btn-secondary h-11 px-4 text-[15px]"
            >
              Đóng
            </button>

            {mode === 'place' && place ? (
              <>
                <button
                  type="button"
                  disabled={submitting || selectedItems.length === 0}
                  onClick={() => void handlePlaceSubmit('append')}
                  className="inline-flex h-11 items-center gap-2 rounded-2xl bg-emerald-600 px-5 text-[15px] font-bold text-white shadow-xs transition hover:bg-emerald-700 disabled:opacity-50"
                >
                  {submitting ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <ImagePlus className="h-4 w-4" />
                  )}
                  Thêm {selectedItems.length} ảnh vào địa điểm
                </button>

                <button
                  type="button"
                  disabled={submitting || selectedItems.length === 0}
                  onClick={() => void handlePlaceSubmit('replace')}
                  className="bento-btn-primary h-11 px-5 text-[15px]"
                >
                  {submitting ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <RefreshCw className="h-4 w-4" />
                  )}
                  Thay thế ảnh bằng {selectedItems.length} ảnh này
                </button>
              </>
            ) : (
              <button
                type="button"
                disabled={submitting || selectedItems.length === 0}
                onClick={() => void handleFreeSearchSubmit()}
                className="bento-btn-primary h-11 px-5 text-[15px]"
              >
                {submitting ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <ImagePlus className="h-4 w-4" />
                )}
                Tải {selectedItems.length} ảnh góc rộng vào danh sách đã chốt
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
