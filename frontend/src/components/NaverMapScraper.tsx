import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Archive,
  Check,
  ChevronLeft,
  ChevronRight,
  Chrome,
  Coffee,
  Compass,
  Copy,
  ExternalLink,
  FolderOpen,
  Image as ImageIcon,
  Landmark,
  Loader2,
  MapPin,
  Martini,
  Play,
  RefreshCw,
  Search,
  Square,
  Star,
  Trash2,
  Utensils,
  Wine,
  X,
} from 'lucide-react';
import {
  checkNaverMapCdp,
  createNaverMapSocket,
  deleteNaverMapPhoto,
  getNaverMapStatus,
  getNaverMapZipUrl,
  openNaverMapChrome,
  openNaverMapFolder,
  startNaverMapJob,
  stopNaverMapJob,
} from '../services/api';
import {
  NaverMapCdpStatus,
  NaverMapJobState,
  NaverMapLogEntry,
  NaverMapPhoto,
  NaverMapPlace,
  NaverMapPresetCategory,
  NaverMapScanMode,
  ToastMessage,
} from '../types';

interface NaverMapScraperProps {
  onNotify?: (type: ToastMessage['type'], text: string) => void;
}

const CATEGORY_OPTIONS: Array<{
  id: NaverMapPresetCategory;
  labelVi: string;
  labelKo: string;
  icon: React.ReactNode;
}> = [
  {
    id: 'restaurants',
    labelVi: 'Nhà hàng / Quán ăn',
    labelKo: '음식점',
    icon: <Utensils className="h-4 w-4" />,
  },
  {
    id: 'cafes',
    labelVi: 'Cafe / Bakery / Lounge',
    labelKo: '카페',
    icon: <Coffee className="h-4 w-4" />,
  },
  {
    id: 'bars',
    labelVi: 'Quán Bar / Pub',
    labelKo: '술집',
    icon: <Martini className="h-4 w-4" />,
  },
  {
    id: 'cocktail_wine',
    labelVi: 'Cocktail & Wine Bar',
    labelKo: '칵테일바',
    icon: <Wine className="h-4 w-4" />,
  },
  {
    id: 'attractions',
    labelVi: 'Địa điểm nổi tiếng / Tham quan',
    labelKo: '명소',
    icon: <Landmark className="h-4 w-4" />,
  },
];

const INITIAL_JOB_STATE: NaverMapJobState = {
  jobId: '',
  status: 'idle',
  mode: 'building_around',
  buildingQuery: '',
  buildingNameEn: '',
  outputPath: '',
  step: 'Sẵn sàng quét Naver Map',
  currentCategoryLabel: '',
  currentCategoryIndex: 0,
  totalCategories: 0,
  currentPlaceIndex: 0,
  currentPlaceTotal: 0,
  totalPlacesFound: 0,
  totalPhotosSaved: 0,
  places: [],
  logs: [],
  startedAt: 0,
};

const INITIAL_CDP_STATE: NaverMapCdpStatus = {
  connected: false,
  cdpUrl: 'http://127.0.0.1:9222',
  allTabsCount: 0,
  naverTabs: [],
  message: 'Chưa kiểm tra kết nối Chrome (9222)',
};

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function NaverMapScraper({ onNotify }: NaverMapScraperProps) {
  const [cdp, setCdp] = useState<NaverMapCdpStatus>(INITIAL_CDP_STATE);
  const [cdpBusy, setCdpBusy] = useState(false);

  const [mode, setMode] = useState<NaverMapScanMode>('building_around');
  const [buildingQuery, setBuildingQuery] = useState('');
  const [selectedCategories, setSelectedCategories] = useState<
    NaverMapPresetCategory[]
  >(['restaurants', 'cafes', 'bars']);
  const [customKeyword, setCustomKeyword] = useState('');
  const [maxPlacesPerCategory, setMaxPlacesPerCategory] = useState(10);
  const [maxPhotosPerPlace, setMaxPhotosPerPlace] = useState(8);
  const [preferOfficialPhotos, setPreferOfficialPhotos] = useState(true);

  const [job, setJob] = useState<NaverMapJobState>(INITIAL_JOB_STATE);
  const [starting, setStarting] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [activeCategoryFilter, setActiveCategoryFilter] =
    useState<string>('ALL');
  const [copiedPlaceId, setCopiedPlaceId] = useState<string | null>(null);

  // Lightbox state
  const [lightbox, setLightbox] = useState<{
    placeId: string;
    photoIndex: number;
  } | null>(null);
  const [deletingPhotoId, setDeletingPhotoId] = useState<string | null>(null);

  const logBoxRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    getNaverMapStatus()
      .then((res) => {
        if (res?.job) setJob(res.job);
        if (res?.cdp) setCdp(res.cdp);
      })
      .catch(() => undefined);

    checkNaverMapCdp().then(setCdp).catch(() => undefined);

    const socket = createNaverMapSocket();

    socket.on(
      'naver-map:sync',
      (payload: { job?: NaverMapJobState; cdp?: NaverMapCdpStatus }) => {
        if (payload?.job) setJob(payload.job);
        if (payload?.cdp) setCdp(payload.cdp);
      },
    );

    socket.on('naver-map:cdp', (nextCdp: NaverMapCdpStatus) => {
      if (nextCdp) setCdp(nextCdp);
    });

    socket.on('naver-map:status', (nextJob: NaverMapJobState) => {
      if (nextJob) setJob(nextJob);
    });

    socket.on('naver-map:log', (entry: NaverMapLogEntry) => {
      setJob((prev) => ({
        ...prev,
        logs: [...prev.logs.slice(-499), entry],
      }));
    });

    socket.on('naver-map:place', (place: NaverMapPlace) => {
      setJob((prev) => {
        const exists = prev.places.some(
          (p) =>
            p.placeId === place.placeId &&
            p.categoryKey === place.categoryKey &&
            p.indexInCategory === place.indexInCategory,
        );
        const nextPlaces = exists
          ? prev.places.map((p) =>
              p.placeId === place.placeId && p.categoryKey === place.categoryKey
                ? place
                : p,
            )
          : [...prev.places, place];
        return {
          ...prev,
          places: nextPlaces,
          totalPlacesFound: nextPlaces.length,
          totalPhotosSaved: nextPlaces.reduce(
            (sum, item) => sum + item.photos.length,
            0,
          ),
        };
      });
    });

    socket.on('naver-map:complete', (finalJob: NaverMapJobState) => {
      if (finalJob) setJob(finalJob);
      setStopping(false);
    });

    socket.on('naver-map:error', (payload: { message?: string }) => {
      if (payload?.message) {
        onNotify?.('error', payload.message);
      }
      setStopping(false);
    });

    return () => {
      socket.disconnect();
    };
  }, [onNotify]);

  useEffect(() => {
    if (logBoxRef.current) {
      logBoxRef.current.scrollTop = logBoxRef.current.scrollHeight;
    }
  }, [job.logs.length]);

  const isRunning = job.status === 'running';

  const handleCheckCdp = async () => {
    setCdpBusy(true);
    try {
      const next = await checkNaverMapCdp();
      setCdp(next);
      onNotify?.(
        next.connected ? 'success' : 'warning',
        next.message,
      );
    } catch (err) {
      onNotify?.(
        'error',
        err instanceof Error ? err.message : 'Không kiểm tra được cổng 9222.',
      );
    } finally {
      setCdpBusy(false);
    }
  };

  const handleOpenNaverChrome = async () => {
    setCdpBusy(true);
    try {
      const next = await openNaverMapChrome();
      setCdp(next);
      onNotify?.(
        'success',
        'Đã mở hoặc chuyển sang tab Naver Map trên Chrome 9222!',
      );
    } catch (err) {
      onNotify?.(
        'error',
        err instanceof Error
          ? err.message
          : 'Không mở được Naver Map trên Chrome 9222.',
      );
    } finally {
      setCdpBusy(false);
    }
  };

  const toggleCategory = (catId: NaverMapPresetCategory) => {
    setSelectedCategories((prev) =>
      prev.includes(catId)
        ? prev.filter((item) => item !== catId)
        : [...prev, catId],
    );
  };

  const handleStart = async () => {
    if (mode === 'building_around' && !buildingQuery.trim()) {
      onNotify?.(
        'warning',
        'Vui lòng nhập Tên hoặc Địa chỉ tòa nhà bằng tiếng Hàn.',
      );
      return;
    }
    if (
      mode === 'building_around' &&
      selectedCategories.length === 0 &&
      !customKeyword.trim()
    ) {
      onNotify?.(
        'warning',
        'Vui lòng chọn ít nhất 1 nhóm địa điểm hoặc nhập từ khóa tùy chọn.',
      );
      return;
    }

    setStarting(true);
    setActiveCategoryFilter('ALL');
    try {
      const started = await startNaverMapJob({
        mode,
        buildingQuery: buildingQuery.trim(),
        categories: selectedCategories,
        customKeyword: customKeyword.trim(),
        maxPlacesPerCategory,
        maxPhotosPerPlace,
        preferOfficialPhotos,
      });
      setJob(started);
      onNotify?.('info', 'Đã bắt đầu quét địa điểm & tải ảnh trên Naver Map!');
    } catch (err) {
      onNotify?.(
        'error',
        err instanceof Error ? err.message : 'Không bắt đầu được tiến trình.',
      );
    } finally {
      setStarting(false);
    }
  };

  const handleStop = async () => {
    setStopping(true);
    try {
      await stopNaverMapJob();
      onNotify?.(
        'info',
        'Đã gửi lệnh dừng — hệ thống sẽ dừng an toàn sau địa điểm hiện tại.',
      );
    } catch (err) {
      setStopping(false);
      onNotify?.(
        'error',
        err instanceof Error ? err.message : 'Không thể dừng tiến trình.',
      );
    }
  };

  const handleCopyEnglishName = async (place: NaverMapPlace) => {
    try {
      await navigator.clipboard.writeText(place.nameEn);
      setCopiedPlaceId(place.placeId);
      onNotify?.('success', `Đã copy tên tiếng Anh: "${place.nameEn}"`);
      setTimeout(() => {
        setCopiedPlaceId((curr) => (curr === place.placeId ? null : curr));
      }, 1800);
    } catch {
      onNotify?.('warning', 'Không copy được vào clipboard.');
    }
  };

  const handleOpenFolder = async () => {
    try {
      await openNaverMapFolder(job.jobId || undefined);
    } catch {
      onNotify?.('error', 'Không mở được thư mục lưu trữ.');
    }
  };

  // Bộ lọc danh mục trong kết quả
  const categoryFilters = useMemo(() => {
    const map = new Map<string, { label: string; count: number }>();
    for (const place of job.places) {
      const existing = map.get(place.categoryGroupEn);
      if (existing) {
        existing.count += 1;
      } else {
        map.set(place.categoryGroupEn, {
          label: place.categoryGroupVi,
          count: 1,
        });
      }
    }
    return Array.from(map.entries()).map(([key, val]) => ({
      key,
      ...val,
    }));
  }, [job.places]);

  const filteredPlaces = useMemo(() => {
    if (activeCategoryFilter === 'ALL') return job.places;
    return job.places.filter((p) => p.categoryGroupEn === activeCategoryFilter);
  }, [job.places, activeCategoryFilter]);

  const activeLightboxPlace = useMemo(() => {
    if (!lightbox) return null;
    return job.places.find((p) => p.placeId === lightbox.placeId) || null;
  }, [job.places, lightbox]);

  const activeLightboxPhoto: NaverMapPhoto | null = useMemo(() => {
    if (!activeLightboxPlace || !lightbox) return null;
    return activeLightboxPlace.photos[lightbox.photoIndex] || null;
  }, [activeLightboxPlace, lightbox]);

  const stepLightbox = useCallback(
    (delta: number) => {
      if (!activeLightboxPlace || !lightbox) return;
      const total = activeLightboxPlace.photos.length;
      if (total <= 0) {
        setLightbox(null);
        return;
      }
      const nextIdx = (lightbox.photoIndex + delta + total) % total;
      setLightbox({ placeId: activeLightboxPlace.placeId, photoIndex: nextIdx });
    },
    [activeLightboxPlace, lightbox],
  );

  useEffect(() => {
    if (!lightbox) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setLightbox(null);
      } else if (e.key === 'ArrowLeft') {
        stepLightbox(-1);
      } else if (e.key === 'ArrowRight') {
        stepLightbox(1);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [lightbox, stepLightbox]);

  const handleDeletePhoto = async (place: NaverMapPlace, photo: NaverMapPhoto) => {
    setDeletingPhotoId(photo.photoId);
    try {
      const updated = await deleteNaverMapPhoto({
        jobId: job.jobId || undefined,
        placeId: place.placeId,
        photoId: photo.photoId,
      });
      setJob(updated);
      onNotify?.('success', `Đã xóa ảnh ${photo.fileName}`);

      const updatedPlace = updated.places.find((p) => p.placeId === place.placeId);
      if (!updatedPlace || updatedPlace.photos.length === 0) {
        setLightbox(null);
      } else if (lightbox) {
        setLightbox({
          placeId: place.placeId,
          photoIndex: Math.min(lightbox.photoIndex, updatedPlace.photos.length - 1),
        });
      }
    } catch (err) {
      onNotify?.(
        'error',
        err instanceof Error ? err.message : 'Không thể xóa ảnh.',
      );
    } finally {
      setDeletingPhotoId(null);
    }
  };

  const progressPercent = useMemo(() => {
    if (job.totalCategories <= 0) return 0;
    const catWeight = 100 / job.totalCategories;
    const completedCats = Math.max(0, job.currentCategoryIndex - 1);
    const currentCatFraction =
      job.currentPlaceTotal > 0
        ? job.currentPlaceIndex / job.currentPlaceTotal
        : 0;
    if (job.status === 'completed') return 100;
    return Math.min(
      99,
      Math.round((completedCats + currentCatFraction) * catWeight),
    );
  }, [job]);

  return (
    <div className="space-y-5">
      {/* 1. Thanh công cụ kết nối Chrome 9222 */}
      <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-emerald-50 text-emerald-600">
              <MapPin className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-base font-bold text-slate-900">
                Naver Map Nearby Scraper
              </h2>
              <p className="text-xs text-slate-500">
                Quét địa điểm quanh tòa nhà Hàn Quốc, tự dịch tên sang Tiếng Anh &amp; tải ảnh gốc .jpg chất lượng cao
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <span
              className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-medium ${
                cdp.connected
                  ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                  : 'border-amber-200 bg-amber-50 text-amber-700'
              }`}
            >
              <span
                className={`h-2 w-2 rounded-full ${
                  cdp.connected ? 'bg-emerald-500' : 'bg-amber-500'
                }`}
              />
              {cdp.message}
            </span>

            <button
              type="button"
              onClick={handleCheckCdp}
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
              onClick={handleOpenNaverChrome}
              disabled={cdpBusy}
              className="inline-flex items-center gap-2 rounded-xl bg-emerald-600 px-4 py-2 text-xs font-semibold text-white shadow-sm transition hover:bg-emerald-700 disabled:opacity-50"
            >
              <Chrome className="h-4 w-4" />
              Mở Naver Map trên Chrome 9222
            </button>
          </div>
        </div>
      </section>

      {/* 2. Bảng Cấu Hình Quét Địa Điểm */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        {/* Bộ chọn 2 chế độ */}
        <div className="mb-5 grid grid-cols-1 gap-2.5 sm:grid-cols-2">
          <button
            type="button"
            disabled={isRunning}
            onClick={() => setMode('building_around')}
            className={`flex items-start gap-3 rounded-xl border p-3.5 text-left transition ${
              mode === 'building_around'
                ? 'border-blue-600 bg-blue-50/70 shadow-sm'
                : 'border-slate-200 bg-slate-50/50 hover:bg-slate-50'
            }`}
          >
            <span
              className={`mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${
                mode === 'building_around'
                  ? 'bg-blue-600 text-white'
                  : 'bg-white text-slate-500 border border-slate-200'
              }`}
            >
              <Search className="h-4 w-4" />
            </span>
            <span>
              <span className="block text-sm font-semibold text-slate-900">
                Chế độ 1: Tự động tìm quanh tòa nhà
              </span>
              <span className="block text-xs text-slate-500">
                Nhập tên tòa nhà tiếng Hàn, tự định tâm bản đồ &amp; quét các nhóm dịch vụ
              </span>
            </span>
          </button>

          <button
            type="button"
            disabled={isRunning}
            onClick={() => setMode('current_view')}
            className={`flex items-start gap-3 rounded-xl border p-3.5 text-left transition ${
              mode === 'current_view'
                ? 'border-blue-600 bg-blue-50/70 shadow-sm'
                : 'border-slate-200 bg-slate-50/50 hover:bg-slate-50'
            }`}
          >
            <span
              className={`mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${
                mode === 'current_view'
                  ? 'bg-blue-600 text-white'
                  : 'bg-white text-slate-500 border border-slate-200'
              }`}
            >
              <Compass className="h-4 w-4" />
            </span>
            <span>
              <span className="block text-sm font-semibold text-slate-900">
                Chế độ 2: Quét danh sách đang mở sẵn trên Chrome
              </span>
              <span className="block text-xs text-slate-500">
                Đọc trực tiếp danh sách kết quả đang hiển thị trên cửa sổ Chrome 9222
              </span>
            </span>
          </button>
        </div>

        {mode === 'building_around' ? (
          <div className="space-y-4">
            {/* Tên tòa nhà */}
            <div>
              <label className="mb-1.5 block text-xs font-semibold text-slate-700">
                Tên / Địa chỉ tòa nhà bằng tiếng Hàn
              </label>
              <input
                type="text"
                value={buildingQuery}
                disabled={isRunning}
                onChange={(e) => setBuildingQuery(e.target.value)}
                placeholder="로이움지젤 서초애비뉴"
                className="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500/20"
              />
            </div>

            {/* Nhóm địa điểm */}
            <div>
              <span className="mb-2 block text-xs font-semibold text-slate-700">
                Chọn nhóm địa điểm cần tìm quanh tòa nhà
              </span>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
                {CATEGORY_OPTIONS.map((cat) => {
                  const checked = selectedCategories.includes(cat.id);
                  return (
                    <label
                      key={cat.id}
                      className={`flex cursor-pointer items-center gap-2.5 rounded-xl border px-3.5 py-2.5 text-xs font-medium transition ${
                        checked
                          ? 'border-blue-500 bg-blue-50/70 text-blue-900'
                          : 'border-slate-200 bg-slate-50/60 text-slate-700 hover:bg-slate-100/70'
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        disabled={isRunning}
                        onChange={() => toggleCategory(cat.id)}
                        className="h-4 w-4 rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                      />
                      <span className={checked ? 'text-blue-600' : 'text-slate-500'}>
                        {cat.icon}
                      </span>
                      <span className="truncate">
                        {cat.labelVi}{' '}
                        <span className="text-slate-400">({cat.labelKo})</span>
                      </span>
                    </label>
                  );
                })}
              </div>
            </div>

            {/* Từ khóa tùy chọn */}
            <div>
              <label className="mb-1.5 block text-xs font-semibold text-slate-700">
                Từ khóa tùy chọn (có thể gõ Tiếng Việt hoặc Tiếng Anh, hệ thống tự dịch sang tiếng Hàn)
              </label>
              <input
                type="text"
                value={customKeyword}
                disabled={isRunning}
                onChange={(e) => setCustomKeyword(e.target.value)}
                placeholder="Ví dụ: Tiệm bánh ngọt, Brunch, Rooftop Bar, Gym..."
                className="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500/20"
              />
            </div>
          </div>
        ) : (
          <div className="rounded-xl border border-blue-200 bg-blue-50/60 px-4 py-3 text-xs text-blue-900">
            Tự zoom bản đồ &amp; chọn danh mục trên cửa sổ Chrome 9222, sau đó bấm{' '}
            <strong>Bắt đầu quét &amp; Tải ảnh</strong>.
          </div>
        )}

        {/* Thông số & Nút hành động */}
        <div className="mt-5 grid grid-cols-1 gap-4 border-t border-slate-100 pt-4 sm:grid-cols-3">
          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-700">
              Số địa điểm tối đa / danh mục
            </label>
            <input
              type="number"
              min={1}
              max={50}
              disabled={isRunning}
              value={maxPlacesPerCategory}
              onChange={(e) =>
                setMaxPlacesPerCategory(
                  Math.min(50, Math.max(1, Number(e.target.value) || 10)),
                )
              }
              className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-blue-500 focus:outline-none"
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-700">
              Số ảnh gốc .jpg tối đa / địa điểm
            </label>
            <input
              type="number"
              min={1}
              max={30}
              disabled={isRunning}
              value={maxPhotosPerPlace}
              onChange={(e) =>
                setMaxPhotosPerPlace(
                  Math.min(30, Math.max(1, Number(e.target.value) || 8)),
                )
              }
              className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-blue-500 focus:outline-none"
            />
          </div>

          <div className="flex items-end">
            <label className="flex cursor-pointer items-center gap-2.5 rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2 text-xs font-medium text-slate-700">
              <input
                type="checkbox"
                checked={preferOfficialPhotos}
                disabled={isRunning}
                onChange={(e) => setPreferOfficialPhotos(e.target.checked)}
                className="h-4 w-4 rounded border-slate-300 text-blue-600 focus:ring-blue-500"
              />
              <span>
                Ưu tiên ảnh chính thức của quán &amp; nội thất, tự động lọc ảnh trùng lặp
              </span>
            </label>
          </div>
        </div>

        <div className="mt-5 flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={handleStart}
            disabled={isRunning || starting}
            className="inline-flex items-center gap-2 rounded-xl bg-blue-600 px-5 py-2.5 text-sm font-semibold text-white shadow-sm transition hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {starting || isRunning ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Play className="h-4 w-4" />
            )}
            {isRunning ? 'Đang quét & tải ảnh...' : 'Bắt đầu quét & Tải ảnh'}
          </button>

          {isRunning && (
            <button
              type="button"
              onClick={handleStop}
              disabled={stopping}
              className="inline-flex items-center gap-2 rounded-xl border border-rose-200 bg-rose-50 px-4 py-2.5 text-sm font-semibold text-rose-700 transition hover:bg-rose-100 disabled:opacity-50"
            >
              <Square className="h-4 w-4 fill-current" />
              {stopping ? 'Đang dừng...' : 'Dừng lại'}
            </button>
          )}
        </div>
      </section>

      {/* 3. Thanh Tiến Trình & Log Thời Gian Thực */}
      {(job.status !== 'idle' || job.logs.length > 0) && (
        <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div className="space-y-0.5">
              <div className="text-xs font-semibold uppercase tracking-wide text-slate-400">
                Tiến trình thời gian thực
              </div>
              <div className="text-sm font-semibold text-slate-900">
                {job.step}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 text-xs">
              {job.currentCategoryLabel && (
                <span className="rounded-lg bg-slate-100 px-2.5 py-1 font-medium text-slate-700">
                  {job.currentCategoryLabel}
                </span>
              )}
              <span className="rounded-lg bg-blue-50 px-2.5 py-1 font-semibold text-blue-700">
                {job.totalPlacesFound} địa điểm
              </span>
              <span className="rounded-lg bg-emerald-50 px-2.5 py-1 font-semibold text-emerald-700">
                {job.totalPhotosSaved} ảnh .jpg
              </span>
            </div>
          </div>

          {/* Progress bar */}
          <div className="mb-4 h-2 w-full overflow-hidden rounded-full bg-slate-100">
            <div
              className={`h-full transition-all duration-300 ${
                job.status === 'error'
                  ? 'bg-rose-500'
                  : job.status === 'completed'
                    ? 'bg-emerald-500'
                    : 'bg-blue-600'
              }`}
              style={{ width: `${progressPercent}%` }}
            />
          </div>

          {/* Log box */}
          <div
            ref={logBoxRef}
            className="max-h-48 space-y-1 overflow-y-auto rounded-xl border border-slate-200 bg-slate-50 p-3 font-mono text-[11px]"
          >
            {job.logs.length === 0 ? (
              <div className="text-slate-400">Chưa có log hoạt động...</div>
            ) : (
              job.logs.map((entry, idx) => (
                <div
                  key={`${entry.timestamp}_${idx}`}
                  className={
                    entry.level === 'error'
                      ? 'text-rose-600'
                      : entry.level === 'warn'
                        ? 'text-amber-700'
                        : entry.level === 'success'
                          ? 'text-emerald-700'
                          : 'text-slate-700'
                  }
                >
                  <span className="mr-2 text-slate-400">
                    [{entry.timestamp}]
                  </span>
                  {entry.message}
                </div>
              ))
            )}
          </div>
        </section>
      )}

      {/* 4. Khu Vực Hiển Thị Kết Quả */}
      {job.places.length > 0 && (
        <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
          {/* Header xuất file */}
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-4">
            <div>
              <h3 className="text-base font-bold text-slate-900">
                Kết quả địa điểm quanh{' '}
                <span className="text-blue-600">
                  {job.buildingNameEn || job.buildingQuery || 'Naver Map'}
                </span>
              </h3>
              <p className="text-xs text-slate-500">
                {job.totalPlacesFound} địa điểm • {job.totalPhotosSaved} ảnh gốc .jpg đã lọc trùng &amp; lưu tại thư mục dự án
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {job.jobId && (
                <a
                  href={getNaverMapZipUrl(job.jobId)}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-blue-600 px-3.5 py-2 text-xs font-semibold text-white shadow-sm transition hover:bg-blue-700"
                >
                  <Archive className="h-3.5 w-3.5" />
                  Tải toàn bộ (.ZIP)
                </a>
              )}
              <button
                type="button"
                onClick={handleOpenFolder}
                className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2 text-xs font-semibold text-slate-700 transition hover:bg-slate-100"
              >
                <FolderOpen className="h-3.5 w-3.5" />
                Mở thư mục lưu trữ
              </button>
            </div>
          </div>

          {/* Bộ lọc nhóm danh mục */}
          <div className="mb-5 flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => setActiveCategoryFilter('ALL')}
              className={`rounded-full px-3.5 py-1.5 text-xs font-semibold transition ${
                activeCategoryFilter === 'ALL'
                  ? 'bg-blue-600 text-white shadow-sm'
                  : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
              }`}
            >
              Tất cả ({job.places.length})
            </button>
            {categoryFilters.map((f) => (
              <button
                key={f.key}
                type="button"
                onClick={() => setActiveCategoryFilter(f.key)}
                className={`rounded-full px-3.5 py-1.5 text-xs font-semibold transition ${
                  activeCategoryFilter === f.key
                    ? 'bg-blue-600 text-white shadow-sm'
                    : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                }`}
              >
                {f.label} ({f.count})
              </button>
            ))}
          </div>

          {/* Grid Place Cards */}
          <div className="space-y-4">
            {filteredPlaces.map((place) => (
              <article
                key={`${place.categoryKey}_${place.placeId}_${place.indexInCategory}`}
                className="rounded-xl border border-slate-200 bg-slate-50/40 p-4"
              >
                <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <h4 className="text-base font-bold text-slate-900">
                        {place.nameEn}
                      </h4>
                      <button
                        type="button"
                        onClick={() => handleCopyEnglishName(place)}
                        title="Copy tên Tiếng Anh"
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-600 transition hover:bg-slate-100"
                      >
                        {copiedPlaceId === place.placeId ? (
                          <>
                            <Check className="h-3 w-3 text-emerald-600" />
                            Đã copy
                          </>
                        ) : (
                          <>
                            <Copy className="h-3 w-3" />
                            Copy tên EN
                          </>
                        )}
                      </button>

                      <span className="rounded-full bg-blue-50 px-2.5 py-0.5 text-[11px] font-semibold text-blue-700">
                        {place.categoryVi} / {place.categoryEn}
                      </span>

                      {place.rating && (
                        <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-2 py-0.5 text-[11px] font-semibold text-amber-700">
                          <Star className="h-3 w-3 fill-amber-400 text-amber-400" />
                          {place.rating}
                        </span>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-3 text-xs text-slate-500">
                      <span>
                        Tên gốc Hàn:{' '}
                        <strong className="font-medium text-slate-700">
                          {place.nameKo}
                        </strong>
                      </span>
                      {place.addressKo && (
                        <span className="truncate max-w-md">
                          • {place.addressKo}
                        </span>
                      )}
                      <a
                        href={place.naverUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 font-medium text-emerald-700 hover:underline"
                      >
                        Mở trên Naver Map
                        <ExternalLink className="h-3 w-3" />
                      </a>
                    </div>
                  </div>

                  <span className="rounded-lg bg-white px-2.5 py-1 text-xs font-medium text-slate-600 border border-slate-200">
                    {place.photos.length} ảnh .jpg
                  </span>
                </div>

                {place.photos.length > 0 ? (
                  <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4 md:grid-cols-6 lg:grid-cols-8">
                    {place.photos.map((photo, pIdx) => (
                      <button
                        key={photo.photoId}
                        type="button"
                        onClick={() =>
                          setLightbox({
                            placeId: place.placeId,
                            photoIndex: pIdx,
                          })
                        }
                        className="group relative overflow-hidden rounded-lg border border-slate-200 bg-white text-left shadow-xs transition hover:border-blue-400"
                      >
                        <div className="aspect-[4/3] w-full overflow-hidden bg-slate-100">
                          <img
                            src={photo.localUrl}
                            alt={`${place.nameEn} ${pIdx + 1}`}
                            loading="lazy"
                            className="h-full w-full object-cover transition duration-200 group-hover:scale-105"
                          />
                        </div>
                        {photo.isOfficial && (
                          <span className="absolute left-1 top-1 rounded bg-emerald-600/90 px-1.5 py-0.5 text-[9px] font-semibold text-white">
                            Chính thức
                          </span>
                        )}
                        <div className="truncate px-1.5 py-1 text-[10px] text-slate-500">
                          {photo.width}×{photo.height}
                        </div>
                      </button>
                    ))}
                  </div>
                ) : (
                  <div className="flex items-center gap-2 rounded-lg border border-dashed border-slate-200 bg-white px-3 py-2 text-xs text-slate-400">
                    <ImageIcon className="h-4 w-4" />
                    Không tải được ảnh đủ chuẩn cho địa điểm này.
                  </div>
                )}
              </article>
            ))}
          </div>
        </section>
      )}

      {/* 5. Modal Xem Ảnh Phóng To (Lightbox) */}
      {activeLightboxPlace && activeLightboxPhoto && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/85 p-4 backdrop-blur-xs"
          onClick={() => setLightbox(null)}
        >
          <div
            className="relative flex max-h-[92vh] w-full max-w-5xl flex-col overflow-hidden rounded-2xl bg-slate-900 text-white shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Header Modal */}
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 px-4 py-3">
              <div className="min-w-0">
                <div className="truncate text-sm font-bold text-white">
                  {activeLightboxPlace.nameEn}{' '}
                  <span className="font-normal text-slate-400">
                    ({activeLightboxPlace.nameKo})
                  </span>
                </div>
                <div className="text-xs text-slate-400">
                  Ảnh {(lightbox?.photoIndex ?? 0) + 1}/
                  {activeLightboxPlace.photos.length} •{' '}
                  {activeLightboxPhoto.width}×{activeLightboxPhoto.height}px •{' '}
                  {formatFileSize(activeLightboxPhoto.sizeBytes)} •{' '}
                  {activeLightboxPhoto.fileName}
                </div>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={deletingPhotoId === activeLightboxPhoto.photoId}
                  onClick={() =>
                    handleDeletePhoto(activeLightboxPlace, activeLightboxPhoto)
                  }
                  className="inline-flex items-center gap-1.5 rounded-lg bg-rose-600/90 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-rose-600 disabled:opacity-50"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  {deletingPhotoId === activeLightboxPhoto.photoId
                    ? 'Đang xóa...'
                    : 'Xóa ảnh này'}
                </button>
                <button
                  type="button"
                  onClick={() => setLightbox(null)}
                  className="rounded-lg bg-slate-800 p-1.5 text-slate-300 transition hover:bg-slate-700 hover:text-white"
                  title="Đóng (Esc)"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>

            {/* Body Ảnh */}
            <div className="relative flex flex-1 items-center justify-center bg-black p-4">
              {activeLightboxPlace.photos.length > 1 && (
                <button
                  type="button"
                  onClick={() => stepLightbox(-1)}
                  className="absolute left-3 top-1/2 -translate-y-1/2 rounded-full bg-slate-900/80 p-2 text-white transition hover:bg-slate-800"
                  title="Ảnh trước (←)"
                >
                  <ChevronLeft className="h-6 w-6" />
                </button>
              )}

              <img
                src={activeLightboxPhoto.localUrl}
                alt={activeLightboxPhoto.fileName}
                className="max-h-[75vh] max-w-full rounded-lg object-contain"
              />

              {activeLightboxPlace.photos.length > 1 && (
                <button
                  type="button"
                  onClick={() => stepLightbox(1)}
                  className="absolute right-3 top-1/2 -translate-y-1/2 rounded-full bg-slate-900/80 p-2 text-white transition hover:bg-slate-800"
                  title="Ảnh tiếp theo (→)"
                >
                  <ChevronRight className="h-6 w-6" />
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
