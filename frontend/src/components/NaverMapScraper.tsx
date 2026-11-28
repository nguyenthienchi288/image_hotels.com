import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  AlertCircle,
  Archive,
  Building2,
  Check,
  CheckSquare,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Chrome,
  Clock,
  Coffee,
  Compass,
  Copy,
  Edit3,
  ExternalLink,
  FolderOpen,
  Image as ImageIcon,
  Landmark,
  Loader2,
  Map as MapIcon,
  MapPin,
  Martini,
  Navigation,
  Phone,
  Play,
  RefreshCw,
  RotateCcw,
  Ruler,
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
  clearNaverMapSession,
  createNaverMapSocket,
  deleteNaverMapPhoto,
  getNaverMapSession,
  getNaverMapZipUrl,
  openNaverMapChrome,
  openNaverMapFolder,
  recalculateNaverMapDistance,
  renameNaverMapPlace,
  startNaverMapJob,
  stopNaverMapJob,
  toggleAllNaverMapPlaces,
  toggleNaverMapPlace,
} from '../services/api';
import { NaverMapDistanceModal } from './NaverMapDistanceModal';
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
  parsedInputKeyword: '',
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
  lastUpdatedAt: 0,
};

const INITIAL_CDP_STATE: NaverMapCdpStatus = {
  connected: false,
  cdpUrl: 'http://127.0.0.1:9222',
  allTabsCount: 0,
  naverTabs: [],
  message: 'Chưa kiểm tra kết nối Chrome (9222)',
};

function parseNaverInputPreview(raw: string): {
  isUrl: boolean;
  keyword: string;
  zoomLevel?: number;
} {
  const trimmed = (raw || '').trim();
  if (!/^https?:\/\/(m\.)?map\.naver\.com/i.test(trimmed)) {
    return { isUrl: false, keyword: trimmed };
  }
  try {
    const parsed = new URL(trimmed);
    const m = parsed.pathname.match(/\/(?:p|v5)\/search\/([^/?#]+)/i);
    const keyword = m?.[1]
      ? decodeURIComponent(m[1]).replace(/\+/g, ' ').trim()
      : '';
    const cParam = parsed.searchParams.get('c');
    const zoom = cParam ? Number(cParam.split(',')[0]) : undefined;
    return {
      isUrl: true,
      keyword,
      zoomLevel: Number.isFinite(zoom) && zoom && zoom > 0 ? zoom : undefined,
    };
  } catch {
    return { isUrl: false, keyword: trimmed };
  }
}

const REF_BUILDING_STORAGE_KEY = 'naver_map_ref_building';

type NaverSortMode = 'original' | 'distance_asc' | 'rating_desc';

export function NaverMapScraper({ onNotify }: NaverMapScraperProps) {
  const [cdp, setCdp] = useState<NaverMapCdpStatus>(INITIAL_CDP_STATE);
  const [cdpBusy, setCdpBusy] = useState(false);

  const [mode, setMode] = useState<NaverMapScanMode>('building_around');
  const [buildingQuery, setBuildingQuery] = useState('');
  const [referenceBuilding, setReferenceBuilding] = useState(() => {
    try {
      return localStorage.getItem(REF_BUILDING_STORAGE_KEY) || '';
    } catch {
      return '';
    }
  });
  const [directUrl, setDirectUrl] = useState('');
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
  const [recalculatingDist, setRecalculatingDist] = useState(false);
  const [logsExpanded, setLogsExpanded] = useState(true);

  // Inspection, distance filter & editing state
  const [activeCategoryFilter, setActiveCategoryFilter] =
    useState<string>('ALL');
  const [searchText, setSearchText] = useState('');
  const [sortBy, setSortBy] = useState<NaverSortMode>('distance_asc');
  const [maxRadiusKm, setMaxRadiusKm] = useState<number | null>(null);
  const [copiedPlaceId, setCopiedPlaceId] = useState<string | null>(null);
  const [editingPlaceId, setEditingPlaceId] = useState<string | null>(null);
  const [editingNameValue, setEditingNameValue] = useState('');
  const [savingRename, setSavingRename] = useState(false);

  // Map Modal state
  const [mapModal, setMapModal] = useState<{
    open: boolean;
    focusedPlace: NaverMapPlace | null;
  }>({ open: false, focusedPlace: null });

  // Lightbox state
  const [lightbox, setLightbox] = useState<{
    placeId: string;
    photoIndex: number;
  } | null>(null);
  const [deletingPhotoId, setDeletingPhotoId] = useState<string | null>(null);

  const logBoxRef = useRef<HTMLDivElement | null>(null);

  const parsedBuildingPreview = useMemo(
    () => parseNaverInputPreview(buildingQuery),
    [buildingQuery],
  );
  const parsedDirectPreview = useMemo(
    () => parseNaverInputPreview(directUrl),
    [directUrl],
  );

  // Khôi phục phiên gần nhất + lắng nghe WebSocket real-time
  useEffect(() => {
    getNaverMapSession()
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
        logs: [...prev.logs.slice(-599), entry],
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

  // Đồng bộ kép: REST polling 2.5s khi tiến trình đang chạy để đảm bảo 100% UI luôn cập nhật
  useEffect(() => {
    if (job.status !== 'running') return;
    const timer = window.setInterval(() => {
      getNaverMapSession()
        .then((res) => {
          if (res?.job) setJob(res.job);
          if (res?.cdp) setCdp(res.cdp);
        })
        .catch(() => undefined);
    }, 2500);
    return () => window.clearInterval(timer);
  }, [job.status]);

  useEffect(() => {
    if (logsExpanded && logBoxRef.current) {
      logBoxRef.current.scrollTop = logBoxRef.current.scrollHeight;
    }
  }, [job.logs.length, logsExpanded]);

  const isRunning = job.status === 'running';

  const handleCheckCdp = async () => {
    setCdpBusy(true);
    try {
      const next = await checkNaverMapCdp();
      setCdp(next);
      onNotify?.(next.connected ? 'success' : 'warning', next.message);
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
      onNotify?.('success', 'Đã mở Chrome thật (cổng 9222) với Naver Map!');
    } catch (err) {
      onNotify?.(
        'error',
        err instanceof Error
          ? err.message
          : 'Không mở được Chrome Naver Map.',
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
        'Vui lòng nhập Tên tòa nhà tiếng Hàn hoặc dán link Naver Map.',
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
    setSearchText('');
    setLogsExpanded(true);
    try {
      const refToSend =
        mode === 'building_around'
          ? buildingQuery.trim()
          : referenceBuilding.trim();
      if (refToSend) {
        try {
          localStorage.setItem(REF_BUILDING_STORAGE_KEY, refToSend);
        } catch {
          // ignore
        }
      }
      const started = await startNaverMapJob({
        mode,
        buildingQuery: mode === 'building_around' ? buildingQuery.trim() : '',
        referenceBuilding: refToSend,
        directUrl: mode === 'current_view' ? directUrl.trim() : '',
        categories: selectedCategories,
        customKeyword: customKeyword.trim(),
        maxPlacesPerCategory,
        maxPhotosPerPlace,
        preferOfficialPhotos,
      });
      setJob(started);
      onNotify?.('info', 'Đã bắt đầu quét Naver Map & tải ảnh gốc!');
    } catch (err) {
      onNotify?.(
        'error',
        err instanceof Error ? err.message : 'Không bắt đầu được tiến trình.',
      );
    } finally {
      setStarting(false);
    }
  };

  const handleRecalculateDistance = async (customRef?: string) => {
    const targetRef = (
      customRef ??
      (mode === 'building_around'
        ? referenceBuilding || buildingQuery
        : referenceBuilding || buildingQuery)
    ).trim();

    if (!targetRef) {
      onNotify?.(
        'warning',
        'Vui lòng nhập Tên hoặc Link tòa nhà gốc để đo khoảng cách km.',
      );
      return;
    }

    try {
      localStorage.setItem(REF_BUILDING_STORAGE_KEY, targetRef);
    } catch {
      // ignore
    }

    setRecalculatingDist(true);
    try {
      const updated = await recalculateNaverMapDistance({
        jobId: job.jobId || undefined,
        referenceBuilding: targetRef,
      });
      setJob(updated);
      onNotify?.(
        'success',
        `Đã tính khoảng cách km từ "${updated.buildingOrigin?.nameEn || targetRef}" cho ${updated.places.length} địa điểm!`,
      );
    } catch (err) {
      onNotify?.(
        'error',
        err instanceof Error
          ? err.message
          : 'Không tính được khoảng cách km từ tòa nhà gốc.',
      );
    } finally {
      setRecalculatingDist(false);
    }
  };

  const handleStop = async () => {
    setStopping(true);
    try {
      await stopNaverMapJob();
      onNotify?.('info', 'Đã gửi lệnh dừng an toàn...');
    } catch (err) {
      setStopping(false);
      onNotify?.(
        'error',
        err instanceof Error ? err.message : 'Không thể dừng tiến trình.',
      );
    }
  };

  const handleClearSession = async () => {
    try {
      const reset = await clearNaverMapSession();
      setJob(reset);
      setActiveCategoryFilter('ALL');
      setSearchText('');
      onNotify?.('info', 'Đã xóa dữ liệu phiên cũ.');
    } catch (err) {
      onNotify?.(
        'error',
        err instanceof Error ? err.message : 'Không xóa được phiên.',
      );
    }
  };

  const handleCopyEnglishName = async (place: NaverMapPlace) => {
    try {
      await navigator.clipboard.writeText(place.nameEn);
      setCopiedPlaceId(place.placeId);
      onNotify?.('success', `Đã copy tên Tiếng Anh: "${place.nameEn}"`);
      setTimeout(() => {
        setCopiedPlaceId((curr) => (curr === place.placeId ? null : curr));
      }, 1800);
    } catch {
      onNotify?.('warning', 'Không copy được vào clipboard.');
    }
  };

  const handleTogglePlace = async (place: NaverMapPlace) => {
    try {
      const updated = await toggleNaverMapPlace({
        jobId: job.jobId || undefined,
        placeId: place.placeId,
        selected: !(place.selected !== false),
      });
      setJob(updated);
    } catch (err) {
      onNotify?.(
        'error',
        err instanceof Error ? err.message : 'Không cập nhật được lựa chọn.',
      );
    }
  };

  const handleToggleAll = async (selected: boolean) => {
    try {
      const updated = await toggleAllNaverMapPlaces({
        jobId: job.jobId || undefined,
        selected,
      });
      setJob(updated);
    } catch (err) {
      onNotify?.(
        'error',
        err instanceof Error ? err.message : 'Không cập nhật được tất cả.',
      );
    }
  };

  const beginRename = (place: NaverMapPlace) => {
    setEditingPlaceId(place.placeId);
    setEditingNameValue(place.nameEn);
  };

  const submitRename = async (place: NaverMapPlace) => {
    const clean = editingNameValue.trim();
    if (!clean) {
      onNotify?.('warning', 'Tên tiếng Anh không được để trống.');
      return;
    }
    setSavingRename(true);
    try {
      const updated = await renameNaverMapPlace({
        jobId: job.jobId || undefined,
        placeId: place.placeId,
        newNameEn: clean,
      });
      setJob(updated);
      setEditingPlaceId(null);
      onNotify?.('success', `Đã đổi tên thành "${clean}" và cập nhật thư mục/file .jpg!`);
    } catch (err) {
      onNotify?.(
        'error',
        err instanceof Error ? err.message : 'Không đổi được tên địa điểm.',
      );
    } finally {
      setSavingRename(false);
    }
  };

  const handleOpenFolder = async () => {
    try {
      await openNaverMapFolder(job.jobId || undefined);
    } catch {
      onNotify?.('error', 'Không mở được thư mục lưu trữ.');
    }
  };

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
    const q = searchText.trim().toLowerCase();
    const matched = job.places.filter((p) => {
      if (
        activeCategoryFilter !== 'ALL' &&
        p.categoryGroupEn !== activeCategoryFilter
      ) {
        return false;
      }
      if (maxRadiusKm !== null) {
        const km =
          p.distanceKm ??
          (p.distanceMeters !== undefined ? p.distanceMeters / 1000 : null);
        if (km === null || km > maxRadiusKm) {
          return false;
        }
      }
      if (!q) return true;
      const hay = [
        p.nameEn,
        p.nameKo,
        p.categoryVi,
        p.categoryEn,
        p.addressEn || '',
        p.roadAddressKo || '',
        p.addressKo || '',
      ]
        .join(' ')
        .toLowerCase();
      return hay.includes(q);
    });

    if (sortBy === 'original') {
      return matched;
    }

    if (sortBy === 'rating_desc') {
      return [...matched].sort((a, b) => {
        const ra = Number(a.rating || 0);
        const rb = Number(b.rating || 0);
        return rb - ra;
      });
    }

    return [...matched].sort((a, b) => {
      const da = a.distanceMeters ?? Number.MAX_SAFE_INTEGER;
      const db = b.distanceMeters ?? Number.MAX_SAFE_INTEGER;
      return da - db;
    });
  }, [job.places, activeCategoryFilter, maxRadiusKm, searchText, sortBy]);

  const selectedCount = useMemo(
    () => job.places.filter((p) => p.selected !== false).length,
    [job.places],
  );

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
      if (e.key === 'Escape') setLightbox(null);
      else if (e.key === 'ArrowLeft') stepLightbox(-1);
      else if (e.key === 'ArrowRight') stepLightbox(1);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [lightbox, stepLightbox]);

  const handleDeletePhoto = async (
    place: NaverMapPlace,
    photo: NaverMapPhoto,
    e?: React.MouseEvent,
  ) => {
    e?.stopPropagation();
    setDeletingPhotoId(photo.photoId);
    try {
      const updated = await deleteNaverMapPhoto({
        jobId: job.jobId || undefined,
        placeId: place.placeId,
        photoId: photo.photoId,
      });
      setJob(updated);
      onNotify?.('success', `Đã xóa ảnh ${photo.fileName}`);

      const updatedPlace = updated.places.find(
        (p) => p.placeId === place.placeId,
      );
      if (!updatedPlace || updatedPlace.photos.length === 0) {
        setLightbox(null);
      } else if (lightbox && lightbox.placeId === place.placeId) {
        setLightbox({
          placeId: place.placeId,
          photoIndex: Math.min(
            lightbox.photoIndex,
            updatedPlace.photos.length - 1,
          ),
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
    if (job.status === 'completed') return 100;
    const catWeight = 100 / job.totalCategories;
    const completedCats = Math.max(0, job.currentCategoryIndex - 1);
    const currentCatFraction =
      job.currentPlaceTotal > 0
        ? job.currentPlaceIndex / job.currentPlaceTotal
        : 0;
    return Math.min(
      99,
      Math.round((completedCats + currentCatFraction) * catWeight),
    );
  }, [job]);

  return (
    <div className="space-y-5">
      {/* 1. Thanh công cụ Chrome 9222 */}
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
                Hỗ trợ tên tiếng Hàn hoặc dán trực tiếp link map.naver.com — tự định tâm, lấy thông tin chi tiết &amp; ảnh gốc .jpg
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
              Mở Chrome Naver Map
            </button>
          </div>
        </div>
      </section>

      {/* 2. Khu vực Điều khiển & Nhập liệu thông minh */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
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
                  : 'border border-slate-200 bg-white text-slate-500'
              }`}
            >
              <Search className="h-4 w-4" />
            </span>
            <span>
              <span className="block text-sm font-semibold text-slate-900">
                Chế độ 1: Định vị tòa nhà ➔ Quét quanh tòa nhà
              </span>
              <span className="block text-xs text-slate-500">
                Nhập tên tiếng Hàn hoặc dán link tòa nhà, giữ nguyên tâm bản đồ &amp; tìm trực tiếp từng nhóm dịch vụ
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
                  : 'border border-slate-200 bg-white text-slate-500'
              }`}
            >
              <Compass className="h-4 w-4" />
            </span>
            <span>
              <span className="block text-sm font-semibold text-slate-900">
                Chế độ 2: Quét trực tiếp Chrome (hoặc link danh mục)
              </span>
              <span className="block text-xs text-slate-500">
                Quét danh sách đang mở trên tab Chrome 9222 hoặc dán thẳng 1 link danh mục Naver Map
              </span>
            </span>
          </button>
        </div>

        {mode === 'building_around' ? (
          <div className="space-y-4">
            <div>
              <label className="mb-1.5 block text-xs font-semibold text-slate-700">
                Tên tòa nhà tiếng Hàn HOẶC Dán trực tiếp link https://map.naver.com/...
              </label>
              <input
                type="text"
                value={buildingQuery}
                disabled={isRunning}
                onChange={(e) => {
                  const val = e.target.value;
                  setBuildingQuery(val);
                  if (val.trim()) {
                    setReferenceBuilding(val);
                    try {
                      localStorage.setItem(REF_BUILDING_STORAGE_KEY, val);
                    } catch {
                      // ignore
                    }
                  }
                }}
                placeholder="로이움지젤 서초애비뉴 hoặc https://map.naver.com/p/search/..."
                className="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500/20"
              />
              {parsedBuildingPreview.isUrl && (
                <div className="mt-2 inline-flex flex-wrap items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-xs text-emerald-800">
                  <Check className="h-3.5 w-3.5 text-emerald-600" />
                  <span>
                    Đã nhận diện link Naver Map — Từ khóa tách được:{' '}
                    <strong>
                      {parsedBuildingPreview.keyword || '(Trang địa điểm)'}
                    </strong>
                    {parsedBuildingPreview.zoomLevel
                      ? ` • Zoom=${parsedBuildingPreview.zoomLevel}`
                      : ''}
                  </span>
                </div>
              )}
            </div>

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
                      <span
                        className={checked ? 'text-blue-600' : 'text-slate-500'}
                      >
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
          <div className="space-y-3">
            <div className="rounded-xl border border-blue-200 bg-blue-50/60 px-4 py-3 text-xs text-blue-900">
              Tự zoom bản đồ &amp; chọn danh mục trên cửa sổ Chrome 9222, hoặc dán trực tiếp 1 link danh mục Naver Map bên dưới rồi bấm{' '}
              <strong>Bắt đầu quét</strong>.
            </div>
            <div>
              <label className="mb-1.5 block text-xs font-semibold text-slate-700">
                Link danh mục Naver Map (tùy chọn — để trống để đọc thẳng tab đang mở trên Chrome)
              </label>
              <input
                type="text"
                value={directUrl}
                disabled={isRunning}
                onChange={(e) => setDirectUrl(e.target.value)}
                placeholder="https://map.naver.com/p/search/%EC%9D%8C%EC%8B%9D%EC%A0%90?c=17.00,0,0,2,dh"
                className="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500/20"
              />
              {parsedDirectPreview.isUrl && parsedDirectPreview.keyword && (
                <div className="mt-2 inline-flex items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-xs text-emerald-800">
                  <Check className="h-3.5 w-3.5 text-emerald-600" />
                  <span>
                    Từ khóa danh mục tách được:{' '}
                    <strong>{parsedDirectPreview.keyword}</strong>
                  </span>
                </div>
              )}
            </div>

            <div>
              <label className="mb-1.5 block text-xs font-semibold text-slate-700">
                🏢 Tên / Link tòa nhà gốc (để đo khoảng cách km)
              </label>
              <div className="flex flex-wrap gap-2">
                <input
                  type="text"
                  value={referenceBuilding}
                  disabled={isRunning}
                  onChange={(e) => {
                    const val = e.target.value;
                    setReferenceBuilding(val);
                    try {
                      localStorage.setItem(REF_BUILDING_STORAGE_KEY, val);
                    } catch {
                      // ignore
                    }
                  }}
                  placeholder="로이움지젤 서초애비뉴 hoặc dán link tòa nhà Naver Map"
                  className="min-w-0 flex-1 rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500/20"
                />
                {job.places.length > 0 && !isRunning && (
                  <button
                    type="button"
                    disabled={recalculatingDist}
                    onClick={() => handleRecalculateDistance(referenceBuilding)}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-blue-200 bg-blue-50 px-3.5 py-2 text-xs font-semibold text-blue-700 transition hover:bg-blue-100 disabled:opacity-50"
                  >
                    {recalculatingDist ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Ruler className="h-3.5 w-3.5" />
                    )}
                    Tính khoảng cách km
                  </button>
                )}
              </div>
            </div>
          </div>
        )}

        {/* Thông số + Nút hành động */}
        <div className="mt-5 grid grid-cols-1 gap-4 border-t border-slate-100 pt-4 sm:grid-cols-3">
          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-700">
              Số quán tối đa / danh mục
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
              Số ảnh gốc .jpg tối đa / quán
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
                Ưu tiên ảnh chính chủ &amp; nội thất, tự động lọc trùng lặp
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
            {isRunning ? 'Đang quét & tải ảnh...' : 'Bắt đầu quét'}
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

          {!isRunning && (job.places.length > 0 || job.logs.length > 0) && (
            <button
              type="button"
              onClick={handleClearSession}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-xs font-semibold text-slate-600 transition hover:bg-slate-50"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              Xóa phiên cũ
            </button>
          )}
        </div>

        {/* Thông báo lỗi rõ ràng nếu tiến trình gặp sự cố */}
        {job.status === 'error' && job.error && (
          <div className="mt-4 flex items-start gap-2.5 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs text-rose-800">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600" />
            <div>
              <div className="font-semibold">Lỗi thực thi Naver Map</div>
              <div className="mt-0.5">{job.error}</div>
            </div>
          </div>
        )}
      </section>

      {/* 3. Bảng Nhật ký Hoạt động Trực tiếp (Có thể thu gọn) */}
      {(job.status !== 'idle' || job.logs.length > 0) && (
        <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="space-y-0.5">
              <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">
                Nhật ký hoạt động trực tiếp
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
              <button
                type="button"
                onClick={() => setLogsExpanded((prev) => !prev)}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 font-medium text-slate-600 hover:bg-slate-100"
              >
                {logsExpanded ? (
                  <>
                    Thu gọn <ChevronUp className="h-3.5 w-3.5" />
                  </>
                ) : (
                  <>
                    Mở log ({job.logs.length}){' '}
                    <ChevronDown className="h-3.5 w-3.5" />
                  </>
                )}
              </button>
            </div>
          </div>

          <div className="mt-3 h-2 w-full overflow-hidden rounded-full bg-slate-100">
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

          {logsExpanded && (
            <div
              ref={logBoxRef}
              className="mt-3 max-h-52 space-y-1 overflow-y-auto rounded-xl border border-slate-200 bg-slate-50 p-3 font-mono text-[11px]"
            >
              {job.logs.length === 0 ? (
                <div className="text-slate-400">Chưa có nhật ký...</div>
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
          )}
        </section>
      )}

      {/* 4. Không gian Kiểm tra & Duyệt Kết quả Chi tiết */}
      {job.places.length > 0 && (
        <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
          {/* Thanh thông tin Tòa nhà mốc đo khoảng cách (km) */}
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-slate-50/80 px-4 py-3">
            <div className="flex items-center gap-2.5 text-xs text-slate-700">
              <Building2 className="h-4 w-4 shrink-0 text-rose-600" />
              {job.buildingOrigin ? (
                <span>
                  🏢 Mốc đo khoảng cách:{' '}
                  <strong className="text-slate-900">
                    {job.buildingOrigin.nameEn}
                  </strong>{' '}
                  <span className="text-slate-500">
                    ({job.buildingOrigin.nameKo})
                  </span>{' '}
                  •{' '}
                  <span className="font-medium text-emerald-700">
                    Đã xác định tọa độ GPS ({job.buildingOrigin.lat.toFixed(4)},{' '}
                    {job.buildingOrigin.lng.toFixed(4)})
                  </span>
                </span>
              ) : (
                <span className="text-amber-800">
                  Chưa có mốc Tòa nhà gốc — nhập tên hoặc link tòa nhà bên phải rồi bấm{' '}
                  <strong>Tính khoảng cách km</strong>.
                </span>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <input
                type="text"
                value={referenceBuilding}
                disabled={isRunning || recalculatingDist}
                onChange={(e) => {
                  const val = e.target.value;
                  setReferenceBuilding(val);
                  try {
                    localStorage.setItem(REF_BUILDING_STORAGE_KEY, val);
                  } catch {
                    // ignore
                  }
                }}
                placeholder="Đổi tòa nhà mốc (Hàn hoặc Link)..."
                className="w-56 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-800 placeholder:text-slate-400 focus:border-blue-500 focus:outline-none"
              />
              <button
                type="button"
                disabled={isRunning || recalculatingDist}
                onClick={() => handleRecalculateDistance(referenceBuilding)}
                className="inline-flex items-center gap-1 rounded-lg border border-blue-200 bg-blue-50 px-3 py-1.5 text-xs font-semibold text-blue-700 transition hover:bg-blue-100 disabled:opacity-50"
              >
                {recalculatingDist ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Ruler className="h-3.5 w-3.5" />
                )}
                Tính khoảng cách km
              </button>
              {job.buildingOrigin && (
                <button
                  type="button"
                  onClick={() =>
                    setMapModal({ open: true, focusedPlace: null })
                  }
                  className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white shadow-xs transition hover:bg-emerald-700"
                >
                  <MapIcon className="h-3.5 w-3.5" />
                  🗺️ Xem toàn bộ quán quanh Tòa nhà trên Bản đồ
                </button>
              )}
            </div>
          </div>

          {/* Thanh thống kê & Xuất file */}
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-4">
            <div>
              <h3 className="text-base font-bold text-slate-900">
                Kiểm duyệt kết quả quanh{' '}
                <span className="text-blue-600">
                  {job.buildingNameEn ||
                    job.parsedInputKeyword ||
                    job.buildingQuery ||
                    'Naver Map'}
                </span>
              </h3>
              <p className="text-xs text-slate-500">
                Đã lấy <strong>{job.totalPlacesFound}</strong> địa điểm •{' '}
                <strong>{job.totalPhotosSaved}</strong> ảnh .jpg • Đang chọn duyệt{' '}
                <strong className="text-blue-700">
                  {selectedCount}/{job.totalPlacesFound}
                </strong>{' '}
                địa điểm
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => handleToggleAll(true)}
                className="inline-flex items-center gap-1 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                <CheckSquare className="h-3.5 w-3.5 text-blue-600" />
                Chọn tất cả
              </button>
              <button
                type="button"
                onClick={() => handleToggleAll(false)}
                className="inline-flex items-center gap-1 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-50"
              >
                Bỏ chọn
              </button>
              <button
                type="button"
                onClick={handleOpenFolder}
                className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2 text-xs font-semibold text-slate-700 transition hover:bg-slate-100"
              >
                <FolderOpen className="h-3.5 w-3.5" />
                Mở thư mục trên máy
              </button>
              {job.jobId && selectedCount > 0 && (
                <a
                  href={getNaverMapZipUrl(job.jobId)}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-blue-600 px-3.5 py-2 text-xs font-semibold text-white shadow-sm transition hover:bg-blue-700"
                >
                  <Archive className="h-3.5 w-3.5" />
                  Tải file .ZIP ({selectedCount} quán đã duyệt)
                </a>
              )}
            </div>
          </div>

          {/* Bộ lọc danh mục + Tìm kiếm nhanh */}
          <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap gap-2">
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

            <div className="relative w-full sm:w-64">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={searchText}
                onChange={(e) => setSearchText(e.target.value)}
                placeholder="Tìm nhanh tên quán, địa chỉ..."
                className="w-full rounded-xl border border-slate-200 bg-slate-50 py-1.5 pl-8 pr-3 text-xs text-slate-800 placeholder:text-slate-400 focus:border-blue-500 focus:bg-white focus:outline-none"
              />
            </div>
          </div>

          {/* Thanh Sắp xếp & Lọc theo bán kính km */}
          <div className="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-slate-50/70 px-3.5 py-2.5 text-xs">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-semibold text-slate-600">Sắp xếp:</span>
              {(
                [
                  { id: 'original', label: 'Thứ tự gốc' },
                  { id: 'distance_asc', label: 'Khoảng cách: Gần ➔ Xa (km)' },
                  { id: 'rating_desc', label: 'Đánh giá cao nhất' },
                ] as Array<{ id: NaverSortMode; label: string }>
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setSortBy(opt.id)}
                  className={`rounded-lg px-2.5 py-1 font-medium transition ${
                    sortBy === opt.id
                      ? 'bg-blue-600 text-white shadow-xs'
                      : 'bg-white text-slate-600 border border-slate-200 hover:bg-slate-100'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <span className="font-semibold text-slate-600">
                Lọc bán kính:
              </span>
              {(
                [
                  { val: null, label: 'Tất cả' },
                  { val: 0.5, label: '≤ 0.5 km' },
                  { val: 1, label: '≤ 1 km' },
                  { val: 2, label: '≤ 2 km' },
                  { val: 5, label: '≤ 5 km' },
                ] as Array<{ val: number | null; label: string }>
              ).map((rad) => (
                <button
                  key={String(rad.val)}
                  type="button"
                  onClick={() => setMaxRadiusKm(rad.val)}
                  className={`rounded-lg px-2.5 py-1 font-medium transition ${
                    maxRadiusKm === rad.val
                      ? 'bg-emerald-600 text-white shadow-xs'
                      : 'bg-white text-slate-600 border border-slate-200 hover:bg-slate-100'
                  }`}
                >
                  {rad.label}
                </button>
              ))}
            </div>
          </div>

          {/* Danh sách Thẻ Địa điểm Chi tiết */}
          <div className="space-y-4">
            {filteredPlaces.map((place, displayIdx) => {
              const isSelected = place.selected !== false;
              const isEditing = editingPlaceId === place.placeId;
              return (
                <article
                  key={`${place.categoryKey}_${place.placeId}_${place.indexInCategory}`}
                  className={`rounded-2xl border p-4 transition ${
                    isSelected
                      ? 'border-slate-200 bg-slate-50/40'
                      : 'border-slate-200/70 bg-slate-100/40 opacity-75'
                  }`}
                >
                  {/* Header Card */}
                  <div className="mb-3 flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0 flex-1 space-y-1.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <input
                          type="checkbox"
                          checked={isSelected}
                          onChange={() => handleTogglePlace(place)}
                          title="Chọn đưa địa điểm này vào file .ZIP"
                          className="h-4 w-4 rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                        />
                        <span className="rounded-md bg-slate-200/80 px-2 py-0.5 text-[11px] font-bold text-slate-700">
                          #{String(displayIdx + 1).padStart(2, '0')}
                        </span>

                        {isEditing ? (
                          <div className="flex flex-wrap items-center gap-1.5">
                            <input
                              type="text"
                              value={editingNameValue}
                              onChange={(e) =>
                                setEditingNameValue(e.target.value)
                              }
                              className="rounded-lg border border-blue-400 bg-white px-2.5 py-1 text-sm font-semibold text-slate-900 focus:outline-none"
                            />
                            <button
                              type="button"
                              disabled={savingRename}
                              onClick={() => submitRename(place)}
                              className="rounded-lg bg-blue-600 px-2.5 py-1 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-50"
                            >
                              {savingRename ? 'Đang lưu...' : 'Lưu tên'}
                            </button>
                            <button
                              type="button"
                              onClick={() => setEditingPlaceId(null)}
                              className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-600 hover:bg-slate-50"
                            >
                              Hủy
                            </button>
                          </div>
                        ) : (
                          <>
                            <h4 className="text-base font-bold text-slate-900">
                              {place.nameEn}
                            </h4>
                            <button
                              type="button"
                              onClick={() => beginRename(place)}
                              title="Sửa tên Tiếng Anh (cập nhật luôn thư mục & file .jpg)"
                              className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-600 transition hover:bg-slate-100"
                            >
                              <Edit3 className="h-3 w-3" />
                              Sửa tên
                            </button>
                            <button
                              type="button"
                              onClick={() => handleCopyEnglishName(place)}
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
                                  Copy EN
                                </>
                              )}
                            </button>
                          </>
                        )}

                        <span className="rounded-full bg-blue-50 px-2.5 py-0.5 text-[11px] font-semibold text-blue-700">
                          {place.categoryVi} / {place.categoryEn}
                          {place.categoryKo ? ` • ${place.categoryKo}` : ''}
                        </span>

                        {place.rating && (
                          <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-2 py-0.5 text-[11px] font-semibold text-amber-700">
                            <Star className="h-3 w-3 fill-amber-400 text-amber-400" />
                            {place.rating}
                            {place.reviewCount
                              ? ` (${place.reviewCount} review)`
                              : ''}
                          </span>
                        )}

                        {(place.distanceKm !== undefined ||
                          place.distanceMeters !== undefined) &&
                          (() => {
                            const km =
                              place.distanceKm ??
                              Number(
                                ((place.distanceMeters || 0) / 1000).toFixed(2),
                              );
                            const badgeStyle =
                              km <= 0.5
                                ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                                : km <= 1.5
                                  ? 'border-blue-200 bg-blue-50 text-blue-800'
                                  : 'border-amber-200 bg-amber-50 text-amber-800';
                            const walkKm =
                              place.walkingDistanceKm ??
                              Number((km * 1.28).toFixed(2));
                            const walkMin =
                              place.walkingMinutes ??
                              Math.max(1, Math.round((km * 1280) / 75));
                            return (
                              <span
                                className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${badgeStyle}`}
                              >
                                📍 Cách tòa nhà: {km.toFixed(2)} km
                                {km < 1 && place.distanceMeters !== undefined
                                  ? ` (${place.distanceMeters} m)`
                                  : ''}{' '}
                                • 🚶 Đi bộ ~{walkKm.toFixed(2)} km (~{walkMin}{' '}
                                phút)
                              </span>
                            );
                          })()}
                      </div>

                      {/* Thông tin đối chiếu chi tiết */}
                      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-600">
                        <span>
                          Tên Hàn gốc:{' '}
                          <strong className="font-semibold text-slate-800">
                            {place.nameKo}
                          </strong>
                        </span>
                        {place.businessHours && (
                          <span className="inline-flex items-center gap-1 text-emerald-700">
                            <Clock className="h-3.5 w-3.5" />
                            {place.businessHours}
                          </span>
                        )}
                        {place.phone && (
                          <span className="inline-flex items-center gap-1">
                            <Phone className="h-3.5 w-3.5 text-slate-400" />
                            {place.phone}
                          </span>
                        )}
                        <a
                          href={place.naverUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 font-semibold text-emerald-700 hover:underline"
                        >
                          Xem gốc trên Naver Map
                          <ExternalLink className="h-3 w-3" />
                        </a>
                        {place.naverDirectionsUrl && (
                          <a
                            href={place.naverDirectionsUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 rounded-lg border border-blue-200 bg-blue-50 px-2.5 py-1 text-[11px] font-semibold text-blue-700 transition hover:bg-blue-100"
                          >
                            <Navigation className="h-3 w-3" />
                            🗺️ Chỉ đường từ Tòa nhà (Naver)
                          </a>
                        )}
                        {job.buildingOrigin &&
                          place.lat !== undefined &&
                          place.lng !== undefined && (
                            <button
                              type="button"
                              onClick={() =>
                                setMapModal({ open: true, focusedPlace: place })
                              }
                              className="inline-flex items-center gap-1 rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-[11px] font-semibold text-emerald-700 transition hover:bg-emerald-100"
                            >
                              <Ruler className="h-3 w-3" />
                              📐 Bản đồ vị trí &amp; Khoảng cách (Tiếng Việt)
                            </button>
                          )}
                      </div>

                      {(place.addressEn ||
                        place.roadAddressKo ||
                        place.addressKo) && (
                        <div className="text-xs text-slate-500">
                          {place.addressEn && (
                            <div>
                              <span className="font-medium text-slate-700">
                                Địa chỉ EN:
                              </span>{' '}
                              {place.addressEn}
                            </div>
                          )}
                          {(place.roadAddressKo || place.addressKo) && (
                            <div className="text-[11px] text-slate-400">
                              Hàn gốc: {place.roadAddressKo || place.addressKo}
                            </div>
                          )}
                        </div>
                      )}

                      {(place.summaryVi || place.descriptionKo) && (
                        <p className="rounded-lg border border-slate-200/80 bg-white px-3 py-1.5 text-xs text-slate-600">
                          {place.summaryVi || place.descriptionKo}
                        </p>
                      )}
                    </div>

                    <span className="shrink-0 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-semibold text-slate-700">
                      {place.photos.length} ảnh .jpg
                    </span>
                  </div>

                  {/* Lưới Hình ảnh .jpg */}
                  {place.photos.length > 0 ? (
                    <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4 md:grid-cols-6 lg:grid-cols-8">
                      {place.photos.map((photo, pIdx) => (
                        <div
                          key={photo.photoId}
                          onClick={() =>
                            setLightbox({
                              placeId: place.placeId,
                              photoIndex: pIdx,
                            })
                          }
                          className="group relative cursor-pointer overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xs transition hover:border-blue-400"
                        >
                          <div className="aspect-[4/3] w-full overflow-hidden bg-slate-100">
                            <img
                              src={photo.previewUrl || photo.localUrl}
                              alt={`${place.nameEn} ${pIdx + 1}`}
                              loading="lazy"
                              className="h-full w-full object-cover transition duration-200 group-hover:scale-105"
                            />
                          </div>

                          {photo.isOfficial && (
                            <span className="absolute left-1.5 top-1.5 rounded bg-emerald-600/90 px-1.5 py-0.5 text-[9px] font-semibold text-white">
                              Chính chủ
                            </span>
                          )}

                          <button
                            type="button"
                            disabled={deletingPhotoId === photo.photoId}
                            onClick={(e) => handleDeletePhoto(place, photo, e)}
                            title="Xóa ảnh này"
                            className="absolute right-1.5 top-1.5 flex h-6 w-6 items-center justify-center rounded-full bg-rose-600/90 text-white opacity-0 shadow-sm transition hover:bg-rose-700 group-hover:opacity-100 disabled:opacity-50"
                          >
                            <Trash2 className="h-3 w-3" />
                          </button>

                          <div className="flex items-center justify-between px-1.5 py-1 text-[10px] text-slate-500">
                            <span>
                              {photo.width}×{photo.height}
                            </span>
                            <span>{photo.sizeKB} KB</span>
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="flex items-center gap-2 rounded-xl border border-dashed border-slate-200 bg-white px-3 py-2.5 text-xs text-slate-400">
                      <ImageIcon className="h-4 w-4" />
                      Chưa tải được ảnh đủ chuẩn cho địa điểm này.
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        </section>
      )}

      {/* 5. Modal Lightbox Kiểm tra Ảnh Lớn */}
      {activeLightboxPlace && activeLightboxPhoto && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/90 p-4 backdrop-blur-xs"
          onClick={() => setLightbox(null)}
        >
          <div
            className="relative flex max-h-[94vh] w-full max-w-5xl flex-col overflow-hidden rounded-2xl bg-slate-900 text-white shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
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
                  {activeLightboxPhoto.fileName} •{' '}
                  {activeLightboxPhoto.width}×{activeLightboxPhoto.height}px •{' '}
                  {activeLightboxPhoto.sizeKB} KB
                </div>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={deletingPhotoId === activeLightboxPhoto.photoId}
                  onClick={() =>
                    handleDeletePhoto(activeLightboxPlace, activeLightboxPhoto)
                  }
                  className="inline-flex items-center gap-1.5 rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-rose-700 disabled:opacity-50"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  {deletingPhotoId === activeLightboxPhoto.photoId
                    ? 'Đang xóa...'
                    : 'Xóa ảnh này & chuyển ảnh kế'}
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
                src={
                  activeLightboxPhoto.previewUrl || activeLightboxPhoto.localUrl
                }
                alt={activeLightboxPhoto.fileName}
                className="max-h-[76vh] max-w-full rounded-lg object-contain"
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

      {/* 6. Modal Bản đồ Vị trí & Khoảng cách Trực quan (Leaflet + OSM) */}
      {job.buildingOrigin && (
        <NaverMapDistanceModal
          open={mapModal.open}
          onClose={() => setMapModal({ open: false, focusedPlace: null })}
          buildingOrigin={job.buildingOrigin}
          places={filteredPlaces}
          focusedPlace={mapModal.focusedPlace}
        />
      )}
    </div>
  );
}
