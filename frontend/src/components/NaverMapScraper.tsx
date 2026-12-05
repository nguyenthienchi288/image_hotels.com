import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { TaskApiToggleBar } from './TaskApiToggleBar';
import {
  AlertCircle,
  Archive,
  Building2,
  Check,
  CheckCircle2,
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
  FolderCheck,
  FolderOpen,
  Globe,
  Image as ImageIcon,
  Landmark,
  Loader2,
  Map as MapIcon,
  MapPin,
  Martini,
  Navigation,
  Phone,
  Pin,
  Play,
  RefreshCw,
  RotateCcw,
  Ruler,
  Search,
  Square,
  Star,
  Trash2,
  Undo2,
  Utensils,
  Wine,
  X,
} from 'lucide-react';
import {
  addCustomPinterestPlace,
  addPinterestPhotosToPlace,
  checkNaverMapCdp,
  clearNaverMapSession,
  createNaverMapSocket,
  getLightThumbUrl,
  finalizeNaverMapImages,
  getNaverMapSession,
  getNaverMapZipUrl,
  NaverMapApiError,
  openNaverMapChrome,
  openNaverMapFolder,
  recalculateNaverMapDistance,
  renameNaverMapPlace,
  restoreNaverMapPlacePhotos,
  restoreNaverMapSelection,
  startNaverMapJob,
  stopNaverMapJob,
  toggleAllNaverMapPlaces,
  toggleNaverMapPlace,
} from '../services/api';
import {
  finalizeImagesOfflineFallback,
  sanitizeExportFolderName,
} from '../utils/naverMapFinalize';
import { NaverMapDistanceModal } from './NaverMapDistanceModal';
import {
  PinterestModalSubmitItem,
  PinterestSearchModal,
} from './PinterestSearchModal';
import {
  NaverMapCdpStatus,
  NaverMapJobState,
  NaverMapLogEntry,
  NaverMapPhoto,
  NaverMapPlace,
  NaverMapPresetCategory,
  NaverMapScanMode,
  NearbyMapProvider,
  ToastMessage,
} from '../types';
import {
  NEARBY_CATEGORY_CONFIG,
  NEARBY_MAP_PROVIDER_CONFIG,
  NEARBY_MAP_VISIBILITY_FLAGS,
} from '../config/nearbyMapUiConfig';

interface NaverMapScraperProps {
  onNotify?: (type: ToastMessage['type'], text: string) => void;
}

const CATEGORY_ICONS: Record<NaverMapPresetCategory, React.ReactNode> = {
  restaurants: <Utensils className="h-4 w-4" />,
  cafes: <Coffee className="h-4 w-4" />,
  bars: <Martini className="h-4 w-4" />,
  cocktail_wine: <Wine className="h-4 w-4" />,
  attractions: <Landmark className="h-4 w-4" />,
};

const CATEGORY_OPTIONS = NEARBY_CATEGORY_CONFIG.map((cat) => ({
  ...cat,
  icon: CATEGORY_ICONS[cat.id],
}));

const INITIAL_JOB_STATE: NaverMapJobState = {
  jobId: '',
  status: 'idle',
  mode: 'building_around',
  mapProvider: 'naver',
  buildingQuery: '',
  parsedInputKeyword: '',
  buildingNameEn: '',
  outputPath: '',
  step: 'Sẵn sàng quét địa điểm quanh tòa nhà',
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
  googleTabs: [],
  message: 'Chưa kiểm tra kết nối Chrome (9222)',
};

function detectMapProviderFromText(raw: string): NearbyMapProvider | null {
  const trimmed = (raw || '').trim();
  if (!trimmed) return null;
  if (
    /(?:google\.[^/]+\/maps|maps\.app\.goo\.gl|goo\.gl\/maps)/i.test(trimmed) ||
    /,\s*(?:canada|usa|united states|united kingdom|australia|ontario|british columbia|quebec|alberta)\b/i.test(
      trimmed,
    )
  ) {
    return 'google';
  }
  if (
    /(?:map\.naver\.com|naver\.me)/i.test(trimmed) ||
    /[\uAC00-\uD7A3]/.test(trimmed)
  ) {
    return 'naver';
  }
  return null;
}

function parseNaverInputPreview(raw: string): {
  isUrl: boolean;
  provider?: NearbyMapProvider;
  keyword: string;
  zoomLevel?: number;
} {
  const trimmed = (raw || '').trim();
  if (/^https?:\/\/(?:www\.)?(?:google\.[^/]+\/maps|maps\.app\.goo\.gl|goo\.gl\/maps)/i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed);
      const placeMatch = parsed.pathname.match(/\/maps\/(?:place|search)\/([^/@?#]+)/i);
      const keyword = placeMatch?.[1]
        ? decodeURIComponent(placeMatch[1]).replace(/\+/g, ' ').trim()
        : parsed.searchParams.get('q') || '';
      const zMatch = trimmed.match(/@[-0-9.]+,[-0-9.]+,([0-9.]+)z/i);
      const zoom = zMatch?.[1] ? Number(zMatch[1]) : undefined;
      return {
        isUrl: true,
        provider: 'google',
        keyword,
        zoomLevel: Number.isFinite(zoom) && zoom && zoom > 0 ? zoom : undefined,
      };
    } catch {
      return { isUrl: true, provider: 'google', keyword: '' };
    }
  }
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
      provider: 'naver',
      keyword,
      zoomLevel: Number.isFinite(zoom) && zoom && zoom > 0 ? zoom : undefined,
    };
  } catch {
    return { isUrl: false, keyword: trimmed };
  }
}

import { ListPaginationBar } from './ListPaginationBar';

const MAP_PROVIDER_STORAGE_KEY = 'nearby_map_provider';
const REF_BUILDING_STORAGE_KEY = 'naver_map_ref_building';
const CURATE_STATE_STORAGE_PREFIX = 'naver_map_curate_';
const MAX_UNDO_STEPS = 50;

type NaverSortMode = 'original' | 'distance_asc' | 'rating_desc';

type UndoEntry =
  | {
      type: 'delete_place';
      placeId: string;
      placeName: string;
    }
  | {
      type: 'remove_photo';
      placeId: string;
      photoId: string;
      placeName: string;
      fileName: string;
    }
  | {
      type: 'rename_place';
      placeId: string;
      prevNameEn: string;
      nextNameEn: string;
    }
  | {
      type: 'bulk_selection';
      prevSelectionMap: Record<string, boolean>;
      actionLabel: string;
    }
  | {
      type: 'pinterest_photos';
      placeId: string;
      placeName: string;
      prevPhotos: NaverMapPhoto[];
      addedFilePaths: string[];
    }
  | {
      type: 'pinterest_custom_place';
      placeId: string;
      placeName: string;
    };

interface FinalizeBannerState {
  mode: 'backend' | 'directory_picker' | 'zip';
  folderName: string;
  outputPath: string;
  totalPlaces: number;
  totalPhotosCopied: number;
  skippedMissingPhotos: number;
}

export function NaverMapScraper({ onNotify }: NaverMapScraperProps) {
  const [cdp, setCdp] = useState<NaverMapCdpStatus>(INITIAL_CDP_STATE);
  const [cdpBusy, setCdpBusy] = useState(false);

  const [mapProvider, setMapProvider] = useState<NearbyMapProvider>(() => {
    try {
      return localStorage.getItem(MAP_PROVIDER_STORAGE_KEY) === 'google'
        ? 'google'
        : 'naver';
    } catch {
      return 'naver';
    }
  });
  const [scanRadiusKm, setScanRadiusKm] = useState<number>(3.0);

  const selectMapProvider = useCallback((next: NearbyMapProvider) => {
    setMapProvider(next);
    try {
      localStorage.setItem(MAP_PROVIDER_STORAGE_KEY, next);
    } catch {
      // ignore
    }
  }, []);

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
  const [preferPinterestWidePhotos, setPreferPinterestWidePhotos] =
    useState(true);
  const [wideShotOnly, setWideShotOnly] = useState(true);

  const [pinterestModal, setPinterestModal] = useState<{
    open: boolean;
    mode: 'place' | 'free_search';
    place: NaverMapPlace | null;
  }>({ open: false, mode: 'free_search', place: null });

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
  const [visiblePlaceCount, setVisiblePlaceCount] = useState(25);

  useEffect(() => {
    setVisiblePlaceCount(25);
  }, [activeCategoryFilter, searchText, sortBy, maxRadiusKm, job.jobId]);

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

  // Soft-delete, Undo stack (50 bước LIFO) & Chốt thư mục ảnh tổng hợp
  const [deletedPlaceIds, setDeletedPlaceIds] = useState<string[]>([]);
  const [deletedPhotoIds, setDeletedPhotoIds] = useState<string[]>([]);
  const [undoStack, setUndoStack] = useState<UndoEntry[]>([]);
  const undoStackRef = useRef<UndoEntry[]>([]);
  const [undoToast, setUndoToast] = useState<{
    id: number;
    message: string;
  } | null>(null);
  const undoToastTimerRef = useRef<number | null>(null);

  const [finalizeFolderName, setFinalizeFolderName] = useState(
    'final_selected_images',
  );
  const [finalizing, setFinalizing] = useState(false);
  const [finalizeResult, setFinalizeResult] =
    useState<FinalizeBannerState | null>(null);
  const [copiedFinalizePath, setCopiedFinalizePath] = useState(false);
  const [stickyTopOffset, setStickyTopOffset] = useState<number | null>(null);

  const rootRef = useRef<HTMLDivElement | null>(null);
  const logBoxRef = useRef<HTMLDivElement | null>(null);
  const loadedCurateJobIdRef = useRef<string>('');

  useEffect(() => {
    undoStackRef.current = undoStack;
  }, [undoStack]);

  // Đo chiều cao header ứng dụng để thanh công cụ duyệt bám sát phía dưới khi cuộn
  useEffect(() => {
    const headerEl = document.querySelector('header');
    if (!headerEl) return;

    const updateOffset = () => {
      const h = Math.round(headerEl.getBoundingClientRect().height);
      setStickyTopOffset(h > 0 && h <= 200 ? h + 8 : null);
    };
    updateOffset();

    const ro =
      typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(updateOffset)
        : null;
    ro?.observe(headerEl);
    window.addEventListener('resize', updateOffset);
    return () => {
      ro?.disconnect();
      window.removeEventListener('resize', updateOffset);
    };
  }, []);

  // Khôi phục danh sách soft-delete theo jobId (chỉ trong giao diện, giữ nguyên dữ liệu gốc)
  useEffect(() => {
    const jobId = job.jobId || '';
    if (!jobId) {
      if (loadedCurateJobIdRef.current) {
        loadedCurateJobIdRef.current = '';
        setDeletedPlaceIds([]);
        setDeletedPhotoIds([]);
        setUndoStack([]);
        setFinalizeResult(null);
      }
      return;
    }

    if (loadedCurateJobIdRef.current === jobId) return;
    loadedCurateJobIdRef.current = jobId;
    setUndoStack([]);
    setFinalizeResult(null);

    try {
      const raw = localStorage.getItem(`${CURATE_STATE_STORAGE_PREFIX}${jobId}`);
      if (raw) {
        const parsed = JSON.parse(raw) as {
          deletedPlaceIds?: string[];
          deletedPhotoIds?: string[];
        };
        setDeletedPlaceIds(
          Array.isArray(parsed.deletedPlaceIds) ? parsed.deletedPlaceIds : [],
        );
        setDeletedPhotoIds(
          Array.isArray(parsed.deletedPhotoIds) ? parsed.deletedPhotoIds : [],
        );
      } else {
        setDeletedPlaceIds([]);
        setDeletedPhotoIds([]);
      }
    } catch {
      setDeletedPlaceIds([]);
      setDeletedPhotoIds([]);
    }
  }, [job.jobId]);

  useEffect(() => {
    if (!job.jobId || loadedCurateJobIdRef.current !== job.jobId) return;
    try {
      localStorage.setItem(
        `${CURATE_STATE_STORAGE_PREFIX}${job.jobId}`,
        JSON.stringify({ deletedPlaceIds, deletedPhotoIds }),
      );
    } catch {
      // ignore
    }
  }, [job.jobId, deletedPlaceIds, deletedPhotoIds]);

  useEffect(() => {
    return () => {
      if (undoToastTimerRef.current) {
        window.clearTimeout(undoToastTimerRef.current);
      }
    };
  }, []);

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
        if (res?.job) {
          setJob(res.job);
          if (res.job.mapProvider) {
            setMapProvider(res.job.mapProvider);
          }
          if (typeof res.job.radiusKm === 'number' && res.job.radiusKm > 0) {
            setScanRadiusKm(res.job.radiusKm);
          }
        }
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
      const hasWindow = Boolean(next.hwnd || next.mainWindowHandle);
      if (next.connected && hasWindow) {
        onNotify?.('success', next.message);
      } else if (
        next.isGhostProcess ||
        next.reason === 'hidden_or_headless_process'
      ) {
        onNotify?.('error', next.message);
      } else {
        onNotify?.('warning', next.message);
      }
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
      const targetUrl =
        mapProvider === 'google'
          ? 'https://www.google.com/maps?hl=en'
          : 'https://map.naver.com';
      const next = await openNaverMapChrome(undefined, mapProvider, targetUrl);
      setCdp(next);
      const copy = NEARBY_MAP_PROVIDER_CONFIG[mapProvider];
      const hwndVal = next.hwnd || next.mainWindowHandle;
      if (next.ok !== false && next.connected && hwndVal && next.pid) {
        onNotify?.(
          'success',
          `Đã mở Chrome thật (PID=${next.pid}, HWND=${hwndVal}, ${next.allTabsCount} tab) với ${copy.shortLabel}!`,
        );
      } else {
        onNotify?.(
          'error',
          next.message ||
            `Chrome 9222 chưa hiển thị cửa sổ thật (HWND=${hwndVal || 0}).`,
        );
      }
    } catch (err) {
      await checkNaverMapCdp().then(setCdp).catch(() => undefined);
      onNotify?.(
        'error',
        err instanceof Error
          ? err.message
          : `Không mở được Chrome ${NEARBY_MAP_PROVIDER_CONFIG[mapProvider].shortLabel}.`,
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
    const providerCopy = NEARBY_MAP_PROVIDER_CONFIG[mapProvider];
    if (mode === 'building_around' && !buildingQuery.trim()) {
      onNotify?.(
        'warning',
        mapProvider === 'google'
          ? 'Vui lòng nhập Tên/địa chỉ tòa nhà hoặc dán link Google Maps.'
          : 'Vui lòng nhập Tên tòa nhà tiếng Hàn hoặc dán link Naver Map.',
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
        mapProvider,
        radiusKm: scanRadiusKm,
        buildingQuery: mode === 'building_around' ? buildingQuery.trim() : '',
        referenceBuilding: refToSend,
        directUrl: mode === 'current_view' ? directUrl.trim() : '',
        categories: selectedCategories,
        customKeyword: customKeyword.trim(),
        maxPlacesPerCategory,
        maxPhotosPerPlace,
        preferOfficialPhotos,
        preferPinterestWidePhotos,
        wideShotOnly,
      });
      setDeletedPlaceIds([]);
      setDeletedPhotoIds([]);
      setUndoStack([]);
      setUndoToast(null);
      setFinalizeResult(null);
      loadedCurateJobIdRef.current = started.jobId || '';
      setJob(started);
      onNotify?.(
        'info',
        `Đã bắt đầu quét ${providerCopy.shortLabel} & tải ảnh góc rộng!`,
      );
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
        mapProvider: job.mapProvider || mapProvider,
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
      const prevJobId = job.jobId;
      const reset = await clearNaverMapSession();
      if (prevJobId) {
        try {
          localStorage.removeItem(`${CURATE_STATE_STORAGE_PREFIX}${prevJobId}`);
        } catch {
          // ignore
        }
      }
      loadedCurateJobIdRef.current = '';
      setDeletedPlaceIds([]);
      setDeletedPhotoIds([]);
      setUndoStack([]);
      setUndoToast(null);
      setFinalizeResult(null);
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

  const pushUndo = useCallback((entry: UndoEntry) => {
    setUndoStack((prev) => {
      const next = [...prev.slice(-(MAX_UNDO_STEPS - 1)), entry];
      undoStackRef.current = next;
      return next;
    });
  }, []);

  const showUndoToast = useCallback((message: string) => {
    if (undoToastTimerRef.current) {
      window.clearTimeout(undoToastTimerRef.current);
    }
    setUndoToast({ id: Date.now(), message });
    undoToastTimerRef.current = window.setTimeout(() => {
      setUndoToast(null);
      undoToastTimerRef.current = null;
    }, 4500);
  }, []);

  const deletedPlaceIdSet = useMemo(
    () => new Set(deletedPlaceIds),
    [deletedPlaceIds],
  );
  const deletedPhotoIdSet = useMemo(
    () => new Set(deletedPhotoIds),
    [deletedPhotoIds],
  );

  // Danh sách địa điểm & ảnh đang hiển thị (đã lọc soft-delete, giữ nguyên dữ liệu gốc)
  const activePlaces = useMemo(() => {
    return job.places
      .filter((p) => !deletedPlaceIdSet.has(p.placeId))
      .map((p) => {
        if (deletedPhotoIdSet.size === 0) return p;
        const keptPhotos = p.photos.filter(
          (ph) => !deletedPhotoIdSet.has(ph.photoId),
        );
        return keptPhotos.length === p.photos.length
          ? p
          : { ...p, photos: keptPhotos };
      });
  }, [job.places, deletedPlaceIdSet, deletedPhotoIdSet]);

  const handleTogglePlace = async (place: NaverMapPlace) => {
    const nextSelected = !(place.selected !== false);
    setJob((prev) => ({
      ...prev,
      places: prev.places.map((p) =>
        p.placeId === place.placeId ? { ...p, selected: nextSelected } : p,
      ),
    }));
    try {
      const updated = await toggleNaverMapPlace({
        jobId: job.jobId || undefined,
        placeId: place.placeId,
        selected: nextSelected,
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
    const prevSelectionMap: Record<string, boolean> = {};
    let hasChange = false;
    for (const p of activePlaces) {
      const curr = p.selected !== false;
      prevSelectionMap[p.placeId] = curr;
      if (curr !== selected) hasChange = true;
    }

    if (hasChange) {
      pushUndo({
        type: 'bulk_selection',
        prevSelectionMap,
        actionLabel: selected ? 'Chọn tất cả' : 'Bỏ chọn hàng loạt',
      });
    }

    setJob((prev) => ({
      ...prev,
      places: prev.places.map((p) => ({ ...p, selected })),
    }));

    try {
      const updated = await toggleAllNaverMapPlaces({
        jobId: job.jobId || undefined,
        selected,
      });
      setJob(updated);
    } catch {
      // Giữ trạng thái local nếu offline hoặc mất kết nối tạm thời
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
    const prevNameEn = place.nameEn;
    if (clean === prevNameEn) {
      setEditingPlaceId(null);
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
      pushUndo({
        type: 'rename_place',
        placeId: place.placeId,
        prevNameEn,
        nextNameEn: clean,
      });
      onNotify?.(
        'success',
        `Đã đổi tên thành "${clean}" và cập nhật thư mục/file .jpg!`,
      );
    } catch {
      // Fallback cập nhật tên ngay trên State giao diện nếu mở HTML offline / mất server
      setJob((prev) => ({
        ...prev,
        places: prev.places.map((p) =>
          p.placeId === place.placeId ? { ...p, nameEn: clean } : p,
        ),
      }));
      setEditingPlaceId(null);
      pushUndo({
        type: 'rename_place',
        placeId: place.placeId,
        prevNameEn,
        nextNameEn: clean,
      });
      onNotify?.('success', `Đã đổi tên thành "${clean}" trên giao diện.`);
    } finally {
      setSavingRename(false);
    }
  };

  const handleOpenFolder = async (customPath?: string) => {
    try {
      await openNaverMapFolder(job.jobId || undefined, customPath);
    } catch {
      onNotify?.('error', 'Không mở được thư mục lưu trữ.');
    }
  };

  const categoryFilters = useMemo(() => {
    const map = new Map<string, { label: string; count: number }>();
    for (const place of job.places) {
      if (!map.has(place.categoryGroupEn)) {
        map.set(place.categoryGroupEn, {
          label: place.categoryGroupVi,
          count: 0,
        });
      }
    }
    for (const place of activePlaces) {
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
  }, [job.places, activePlaces]);

  const filteredPlaces = useMemo(() => {
    const q = searchText.trim().toLowerCase();
    const matched = activePlaces.filter((p) => {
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
  }, [activePlaces, activeCategoryFilter, maxRadiusKm, searchText, sortBy]);

  const totalActivePhotos = useMemo(
    () => activePlaces.reduce((sum, p) => sum + p.photos.length, 0),
    [activePlaces],
  );

  const selectedCount = useMemo(
    () => activePlaces.filter((p) => p.selected !== false).length,
    [activePlaces],
  );

  const finalizablePlaces = useMemo(
    () => activePlaces.filter((p) => p.selected !== false),
    [activePlaces],
  );

  const finalizablePhotoCount = useMemo(
    () => finalizablePlaces.reduce((sum, p) => sum + p.photos.length, 0),
    [finalizablePlaces],
  );

  const activeLightboxPlace = useMemo(() => {
    if (!lightbox) return null;
    return activePlaces.find((p) => p.placeId === lightbox.placeId) || null;
  }, [activePlaces, lightbox]);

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

  // Soft-delete địa điểm ngay lập tức (1 chạm, KHÔNG window.confirm, KHÔNG xóa file gốc)
  const handleSoftDeletePlace = useCallback(
    (place: NaverMapPlace) => {
      setDeletedPlaceIds((prev) =>
        prev.includes(place.placeId) ? prev : [...prev, place.placeId],
      );
      pushUndo({
        type: 'delete_place',
        placeId: place.placeId,
        placeName: place.nameEn,
      });
      if (editingPlaceId === place.placeId) {
        setEditingPlaceId(null);
      }
      if (lightbox?.placeId === place.placeId) {
        setLightbox(null);
      }
      showUndoToast(`Đã xóa "${place.nameEn}"`);
    },
    [editingPlaceId, lightbox, pushUndo, showUndoToast],
  );

  // Soft-remove 1 ảnh .jpg lẻ bị lỗi/xấu (giữ lại địa điểm và giữ nguyên ảnh gốc trên đĩa)
  const handleSoftRemovePhoto = useCallback(
    (place: NaverMapPlace, photo: NaverMapPhoto, e?: React.MouseEvent) => {
      e?.stopPropagation();
      setDeletedPhotoIds((prev) =>
        prev.includes(photo.photoId) ? prev : [...prev, photo.photoId],
      );
      pushUndo({
        type: 'remove_photo',
        placeId: place.placeId,
        photoId: photo.photoId,
        placeName: place.nameEn,
        fileName: photo.fileName,
      });

      const remainingCount = place.photos.filter(
        (ph) => ph.photoId !== photo.photoId,
      ).length;
      if (remainingCount <= 0) {
        if (lightbox?.placeId === place.placeId) {
          setLightbox(null);
        }
      } else if (lightbox && lightbox.placeId === place.placeId) {
        setLightbox({
          placeId: place.placeId,
          photoIndex: Math.min(lightbox.photoIndex, remainingCount - 1),
        });
      }
      showUndoToast(`Đã loại bỏ ảnh "${photo.fileName}" (${place.nameEn})`);
    },
    [lightbox, pushUndo, showUndoToast],
  );

  // Hoàn tác (LIFO tối đa 50 bước)
  const handleUndo = useCallback(() => {
    const stack = undoStackRef.current;
    if (stack.length === 0) return;

    const lastEntry = stack[stack.length - 1];
    const nextStack = stack.slice(0, -1);
    undoStackRef.current = nextStack;
    setUndoStack(nextStack);

    if (undoToastTimerRef.current) {
      window.clearTimeout(undoToastTimerRef.current);
      undoToastTimerRef.current = null;
    }
    setUndoToast(null);

    if (lastEntry.type === 'delete_place') {
      setDeletedPlaceIds((prev) =>
        prev.filter((id) => id !== lastEntry.placeId),
      );
      onNotify?.('info', `Đã khôi phục "${lastEntry.placeName}"`);
      return;
    }

    if (lastEntry.type === 'remove_photo') {
      setDeletedPhotoIds((prev) =>
        prev.filter((id) => id !== lastEntry.photoId),
      );
      onNotify?.(
        'info',
        `Đã khôi phục ảnh "${lastEntry.fileName}" (${lastEntry.placeName})`,
      );
      return;
    }

    if (lastEntry.type === 'rename_place') {
      setJob((prev) => ({
        ...prev,
        places: prev.places.map((p) =>
          p.placeId === lastEntry.placeId
            ? { ...p, nameEn: lastEntry.prevNameEn }
            : p,
        ),
      }));
      renameNaverMapPlace({
        jobId: job.jobId || undefined,
        placeId: lastEntry.placeId,
        newNameEn: lastEntry.prevNameEn,
      })
        .then((updated) => setJob(updated))
        .catch(() => undefined);
      onNotify?.(
        'info',
        `Đã hoàn tác đổi tên về "${lastEntry.prevNameEn}"`,
      );
      return;
    }

    if (lastEntry.type === 'bulk_selection') {
      const selMap = lastEntry.prevSelectionMap;
      setJob((prev) => ({
        ...prev,
        places: prev.places.map((p) =>
          Object.prototype.hasOwnProperty.call(selMap, p.placeId)
            ? { ...p, selected: selMap[p.placeId] }
            : p,
        ),
      }));
      restoreNaverMapSelection({
        jobId: job.jobId || undefined,
        selections: selMap,
      })
        .then((updated) => setJob(updated))
        .catch(() => undefined);
      onNotify?.('info', `Đã hoàn tác thao tác "${lastEntry.actionLabel}"`);
      return;
    }

    if (lastEntry.type === 'pinterest_photos') {
      restoreNaverMapPlacePhotos({
        jobId: job.jobId || undefined,
        placeId: lastEntry.placeId,
        photos: lastEntry.prevPhotos,
        removeAddedFilePaths: lastEntry.addedFilePaths,
      })
        .then((updated) => setJob(updated))
        .catch(() => undefined);
      onNotify?.(
        'info',
        `Đã hoàn tác ảnh Pinterest cho "${lastEntry.placeName}"`,
      );
      return;
    }

    if (lastEntry.type === 'pinterest_custom_place') {
      setDeletedPlaceIds((prev) =>
        prev.includes(lastEntry.placeId) ? prev : [...prev, lastEntry.placeId],
      );
      onNotify?.(
        'info',
        `Đã hoàn tác thêm mục Pinterest "${lastEntry.placeName}"`,
      );
    }
  }, [job.jobId, onNotify]);

  // Phím tắt Ctrl+Z / Cmd+Z (bỏ qua khi đang gõ trong input/textarea/select)
  useEffect(() => {
    const onGlobalKeyDown = (e: KeyboardEvent) => {
      if (!rootRef.current || rootRef.current.offsetParent === null) return;
      if (
        !(e.ctrlKey || e.metaKey) ||
        e.shiftKey ||
        e.altKey ||
        e.key.toLowerCase() !== 'z'
      ) {
        return;
      }

      const target = e.target as HTMLElement | null;
      if (target) {
        const tag = target.tagName;
        if (
          tag === 'INPUT' ||
          tag === 'TEXTAREA' ||
          tag === 'SELECT' ||
          target.isContentEditable
        ) {
          return;
        }
      }

      if (undoStackRef.current.length > 0) {
        e.preventDefault();
        handleUndo();
      }
    };

    window.addEventListener('keydown', onGlobalKeyDown);
    return () => window.removeEventListener('keydown', onGlobalKeyDown);
  }, [handleUndo]);

  const handleFinalizeImages = async () => {
    if (finalizablePlaces.length === 0) {
      onNotify?.(
        'warning',
        'Chưa có địa điểm nào đang được tích chọn để chốt danh sách.',
      );
      return;
    }
    if (finalizablePhotoCount === 0) {
      onNotify?.(
        'warning',
        'Các địa điểm đang chọn chưa có ảnh .jpg hợp lệ nào để tổng hợp.',
      );
      return;
    }

    const cleanFolder = sanitizeExportFolderName(
      finalizeFolderName,
      'final_selected_images',
    );
    setFinalizeFolderName(cleanFolder);
    setFinalizing(true);

    try {
      const canTryBackend =
        window.location.protocol !== 'file:' && Boolean(job.jobId);

      if (canTryBackend) {
        try {
          const result = await finalizeNaverMapImages({
            jobId: job.jobId,
            folderName: cleanFolder,
            places: finalizablePlaces.map((p) => ({
              placeId: p.placeId,
              nameEn: p.nameEn,
              photoIds: p.photos.map((ph) => ph.photoId),
            })),
          });
          setFinalizeResult({
            mode: 'backend',
            folderName: result.folderName,
            outputPath: result.outputDir,
            totalPlaces: result.totalPlaces,
            totalPhotosCopied: result.totalPhotosCopied,
            skippedMissingPhotos: result.skippedMissingPhotos,
          });
          onNotify?.(
            'success',
            `Đã chốt & tạo thư mục "${result.folderName}" với ${result.totalPhotosCopied} ảnh từ ${result.totalPlaces} địa điểm!`,
          );
          return;
        } catch (err) {
          if (err instanceof NaverMapApiError && !err.isNetworkError) {
            onNotify?.('error', err.message);
            return;
          }
          // Lỗi mạng / server chưa bật -> tự động chuyển sang Fallback offline
        }
      }

      const fallback = await finalizeImagesOfflineFallback({
        places: finalizablePlaces,
        folderName: cleanFolder,
        jobMeta: {
          jobId: job.jobId,
          buildingNameEn: job.buildingNameEn,
          buildingQuery: job.buildingQuery,
        },
      });
      if (fallback.cancelled) {
        onNotify?.('info', 'Đã hủy chọn thư mục lưu ảnh tổng hợp.');
        return;
      }

      setFinalizeResult({
        mode: fallback.mode || 'zip',
        folderName: fallback.folderName,
        outputPath: fallback.displayPath,
        totalPlaces: fallback.totalPlaces,
        totalPhotosCopied: fallback.totalPhotosCopied,
        skippedMissingPhotos: fallback.skippedMissingPhotos,
      });
      onNotify?.(
        'success',
        fallback.mode === 'directory_picker'
          ? `Đã tạo thư mục "${fallback.folderName}" (${fallback.totalPhotosCopied} ảnh .jpg)!`
          : `Đã tải xuống "${fallback.displayPath}" chứa thư mục ảnh tổng hợp!`,
      );
    } catch (err) {
      onNotify?.(
        'error',
        err instanceof Error
          ? err.message
          : 'Không thể tạo thư mục ảnh tổng hợp.',
      );
    } finally {
      setFinalizing(false);
    }
  };

  const handleApplyPinterestToPlace = async (
    place: NaverMapPlace,
    applyMode: 'append' | 'replace',
    items: PinterestModalSubmitItem[],
  ) => {
    const res = await addPinterestPhotosToPlace({
      jobId: job.jobId || undefined,
      placeId: place.placeId,
      mode: applyMode,
      items,
    });
    setJob(res.job);
    pushUndo({
      type: 'pinterest_photos',
      placeId: place.placeId,
      placeName: place.nameEn,
      prevPhotos: res.previousPhotos,
      addedFilePaths: res.addedPhotos.map((ph) => ph.filePath),
    });
    showUndoToast(
      `📌 Đã ${applyMode === 'replace' ? 'thay thế bằng' : 'thêm'} ${res.addedPhotos.length} ảnh Pinterest cho "${place.nameEn}"`,
    );
    onNotify?.(
      'success',
      `Đã lưu ${res.addedPhotos.length} ảnh Pinterest góc rộng cho "${place.nameEn}"!`,
    );
  };

  const handleAddCustomPinterestPlace = async (
    placeNameEn: string,
    searchQuery: string,
    items: PinterestModalSubmitItem[],
  ) => {
    const res = await addCustomPinterestPlace({
      jobId: job.jobId || undefined,
      placeNameEn,
      searchQuery,
      items,
    });
    setJob(res.job);
    pushUndo({
      type: 'pinterest_custom_place',
      placeId: res.place.placeId,
      placeName: res.place.nameEn,
    });
    showUndoToast(
      `🔎 Đã thêm mục Pinterest "${res.place.nameEn}" (${res.place.photos.length} ảnh)`,
    );
    onNotify?.(
      'success',
      `Đã tạo mục "${res.place.nameEn}" với ${res.place.photos.length} ảnh Pinterest góc rộng!`,
    );
  };

  const handleCopyFinalizePath = async () => {
    if (!finalizeResult?.outputPath) return;
    try {
      await navigator.clipboard.writeText(finalizeResult.outputPath);
      setCopiedFinalizePath(true);
      onNotify?.('success', 'Đã copy đường dẫn thư mục tổng hợp!');
      setTimeout(() => setCopiedFinalizePath(false), 1800);
    } catch {
      onNotify?.('warning', 'Không copy được vào clipboard.');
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

  const providerCopy = NEARBY_MAP_PROVIDER_CONFIG[mapProvider];
  const activeJobProvider: NearbyMapProvider = job.mapProvider || mapProvider;
  const activeJobProviderCopy = NEARBY_MAP_PROVIDER_CONFIG[activeJobProvider];

  return (
    <div ref={rootRef} className="min-w-0 max-w-full space-y-5 overflow-x-clip">
      <TaskApiToggleBar workflowKey="tool_naver_pinterest_wide" />
      {/* 1. Thanh công cụ Chrome 9222 & Nguồn Bản đồ */}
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
              onClick={() =>
                setPinterestModal({
                  open: true,
                  mode: 'free_search',
                  place: null,
                })
              }
              className="inline-flex items-center gap-1.5 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2 text-xs font-bold text-rose-700 transition hover:bg-rose-100"
            >
              <Pin className="h-3.5 w-3.5" />
              Tìm tự do Pinterest Web
            </button>

            <button
              type="button"
              onClick={handleOpenNaverChrome}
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
                    onClick={() => selectMapProvider(providerKey)}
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
                        <div className="truncate text-xs font-bold">
                          {cfg.label}
                        </div>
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

      {/* 2. Khu vực Điều khiển & Nhập liệu thông minh */}
      <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5">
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
            <span className="min-w-0">
              <span className="block text-sm font-semibold text-slate-900">
                {providerCopy.mode1Title}
              </span>
              <span className="block text-xs text-slate-500">
                {providerCopy.mode1Desc}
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
            <span className="min-w-0">
              <span className="block text-sm font-semibold text-slate-900">
                {providerCopy.mode2Title}
              </span>
              <span className="block text-xs text-slate-500">
                {providerCopy.mode2Desc}
              </span>
            </span>
          </button>
        </div>

        {mode === 'building_around' ? (
          <div className="space-y-4">
            <div>
              <label className="mb-1.5 block text-xs font-semibold text-slate-700">
                {providerCopy.buildingLabel}
              </label>
              <input
                type="text"
                value={buildingQuery}
                disabled={isRunning}
                onChange={(e) => {
                  const val = e.target.value;
                  setBuildingQuery(val);
                  const detected = detectMapProviderFromText(val);
                  if (detected && !isRunning) {
                    selectMapProvider(detected);
                  }
                  if (val.trim()) {
                    setReferenceBuilding(val);
                    try {
                      localStorage.setItem(REF_BUILDING_STORAGE_KEY, val);
                    } catch {
                      // ignore
                    }
                  }
                }}
                placeholder={providerCopy.buildingPlaceholder}
                className="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500/20"
              />
              {parsedBuildingPreview.isUrl && (
                <div className="mt-2 inline-flex max-w-full flex-wrap items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-xs text-emerald-800">
                  <Check className="h-3.5 w-3.5 shrink-0 text-emerald-600" />
                  <span>
                    Đã nhận diện link{' '}
                    {parsedBuildingPreview.provider === 'google'
                      ? 'Google Maps'
                      : 'Naver Map'}{' '}
                    — Từ khóa:{' '}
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
                  const catHint =
                    mapProvider === 'google'
                      ? cat.googleQueryHint
                      : cat.naverQueryHint;
                  return (
                    <label
                      key={cat.id}
                      className={`flex min-w-0 cursor-pointer items-center gap-2.5 rounded-xl border px-3.5 py-2.5 text-xs font-medium transition ${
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
                        className="h-4 w-4 shrink-0 rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                      />
                      <span
                        className={`shrink-0 ${
                          checked ? 'text-blue-600' : 'text-slate-500'
                        }`}
                      >
                        {cat.icon}
                      </span>
                      <span className="truncate">
                        {cat.label}{' '}
                        <span className="text-slate-400">({catHint})</span>
                      </span>
                    </label>
                  );
                })}
              </div>
            </div>

            {NEARBY_MAP_VISIBILITY_FLAGS.showCustomKeywordInput && (
              <div>
                <label className="mb-1.5 block text-xs font-semibold text-slate-700">
                  {providerCopy.customKeywordLabel}
                </label>
                <input
                  type="text"
                  value={customKeyword}
                  disabled={isRunning}
                  onChange={(e) => setCustomKeyword(e.target.value)}
                  placeholder={providerCopy.customKeywordPlaceholder}
                  className="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500/20"
                />
              </div>
            )}
          </div>
        ) : (
          <div className="space-y-3">
            <div className="rounded-xl border border-blue-200 bg-blue-50/60 px-4 py-3 text-xs text-blue-900">
              Tự zoom bản đồ &amp; chọn danh mục trên cửa sổ Chrome 9222, hoặc dán trực tiếp link {providerCopy.shortLabel} bên dưới rồi bấm{' '}
              <strong>{providerCopy.startButtonLabel}</strong>.
            </div>
            <div>
              <label className="mb-1.5 block text-xs font-semibold text-slate-700">
                {providerCopy.mode2UrlLabel}
              </label>
              <input
                type="text"
                value={directUrl}
                disabled={isRunning}
                onChange={(e) => {
                  const val = e.target.value;
                  setDirectUrl(val);
                  const detected = detectMapProviderFromText(val);
                  if (detected && !isRunning) {
                    selectMapProvider(detected);
                  }
                }}
                placeholder={providerCopy.mode2UrlPlaceholder}
                className="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500/20"
              />
              {parsedDirectPreview.isUrl && parsedDirectPreview.keyword && (
                <div className="mt-2 inline-flex max-w-full items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-xs text-emerald-800">
                  <Check className="h-3.5 w-3.5 shrink-0 text-emerald-600" />
                  <span className="truncate">
                    Từ khóa danh mục tách được:{' '}
                    <strong>{parsedDirectPreview.keyword}</strong>
                  </span>
                </div>
              )}
            </div>

            <div>
              <label className="mb-1.5 block text-xs font-semibold text-slate-700">
                {providerCopy.mode2OriginLabel}
              </label>
              <div className="flex flex-wrap gap-2">
                <input
                  type="text"
                  value={referenceBuilding}
                  disabled={isRunning}
                  onChange={(e) => {
                    const val = e.target.value;
                    setReferenceBuilding(val);
                    const detected = detectMapProviderFromText(val);
                    if (detected && !isRunning) {
                      selectMapProvider(detected);
                    }
                    try {
                      localStorage.setItem(REF_BUILDING_STORAGE_KEY, val);
                    } catch {
                      // ignore
                    }
                  }}
                  placeholder={providerCopy.mode2OriginPlaceholder}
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
        <div
          className={`mt-5 grid grid-cols-1 gap-4 border-t border-slate-100 pt-4 sm:grid-cols-2 ${
            NEARBY_MAP_VISIBILITY_FLAGS.showRadiusInput
              ? 'lg:grid-cols-4'
              : 'lg:grid-cols-3'
          }`}
        >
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

          {NEARBY_MAP_VISIBILITY_FLAGS.showRadiusInput && (
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">
                Bán kính quét tối đa (km)
              </label>
              <input
                type="number"
                min={0.5}
                max={15}
                step={0.5}
                disabled={isRunning}
                value={scanRadiusKm}
                onChange={(e) =>
                  setScanRadiusKm(
                    Math.min(15, Math.max(0.5, Number(e.target.value) || 3.0)),
                  )
                }
                className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-blue-500 focus:outline-none"
              />
            </div>
          )}

          <div className="flex items-end">
            <label className="flex w-full cursor-pointer items-center gap-2.5 rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2 text-xs font-medium text-slate-700">
              <input
                type="checkbox"
                checked={preferOfficialPhotos}
                disabled={isRunning}
                onChange={(e) => setPreferOfficialPhotos(e.target.checked)}
                className="h-4 w-4 shrink-0 rounded border-slate-300 text-blue-600 focus:ring-blue-500"
              />
              <span>{providerCopy.officialPhotosLabel}</span>
            </label>
          </div>
        </div>

        {/* Chế độ Nguồn ảnh Pinterest Góc Rộng & Lọc ảnh tổng thể */}
        <div className="mt-4 grid grid-cols-1 gap-3 rounded-xl border border-rose-200/80 bg-gradient-to-r from-rose-50/60 via-white to-amber-50/50 p-3.5 lg:grid-cols-2">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-start gap-2.5">
              <button
                type="button"
                role="switch"
                aria-checked={preferPinterestWidePhotos}
                disabled={isRunning}
                onClick={() => setPreferPinterestWidePhotos((p) => !p)}
                className={`relative mt-0.5 inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors focus:outline-none disabled:opacity-50 ${
                  preferPinterestWidePhotos ? 'bg-rose-600' : 'bg-slate-300'
                }`}
              >
                <span
                  className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform ${
                    preferPinterestWidePhotos ? 'translate-x-6' : 'translate-x-1'
                  }`}
                />
              </button>
              <div className="text-xs">
                <div className="font-bold text-slate-900">
                  Ưu tiên lấy ảnh Pinterest góc rộng
                </div>
                <div className="text-[11px] text-slate-500">
                  Tìm ảnh góc rộng trên Pinterest trước, nếu thiếu sẽ tự bù từ{' '}
                  {providerCopy.shortLabel} (ngoại thất/nội thất/toàn cảnh).
                </div>
              </div>
            </div>
          </div>

          <label className="flex cursor-pointer items-center gap-2.5 rounded-xl border border-emerald-200 bg-emerald-50/60 px-3.5 py-2.5 text-xs font-semibold text-emerald-950 select-none">
            <input
              type="checkbox"
              checked={wideShotOnly}
              disabled={isRunning}
              onChange={(e) => setWideShotOnly(e.target.checked)}
              className="h-4 w-4 shrink-0 rounded border-emerald-400 text-emerald-600 focus:ring-emerald-500"
            />
            <span>
              Chỉ lấy hình tổng thể / bao quát (Loại ảnh đồ ăn, ly cốc &amp; chi tiết cận cảnh)
            </span>
          </label>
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
            {isRunning ? 'Đang quét & tải ảnh...' : providerCopy.startButtonLabel}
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
              <div className="font-semibold">
                Lỗi thực thi {activeJobProviderCopy.shortLabel}
              </div>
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
              {((job.pinterestPhotosCount || 0) > 0 ||
                (job.naverPhotosCount || 0) > 0 ||
                (job.googlePhotosCount || 0) > 0) && (
                <span className="rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1 font-semibold text-rose-700">
                  Pinterest: {job.pinterestPhotosCount || 0} •{' '}
                  {activeJobProvider === 'google' ||
                  (job.googlePhotosCount || 0) > 0
                    ? `Google Maps: ${job.googlePhotosCount || 0}`
                    : `Naver: ${job.naverPhotosCount || 0}`}
                </span>
              )}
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
                <span className="min-w-0">
                  Mốc đo khoảng cách:{' '}
                  <strong className="text-slate-900">
                    {job.buildingOrigin.nameEn}
                  </strong>{' '}
                  {(activeJobProvider !== 'google' ||
                    NEARBY_MAP_VISIBILITY_FLAGS.showKoreanDualNameWhenGoogle) &&
                    job.buildingOrigin.nameKo &&
                    job.buildingOrigin.nameKo !== job.buildingOrigin.nameEn && (
                      <span className="text-slate-500">
                        ({job.buildingOrigin.nameKo}){' '}
                      </span>
                    )}
                  •{' '}
                  <span className="font-medium text-emerald-700">
                    Tọa độ ({job.buildingOrigin.lat.toFixed(4)},{' '}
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
                placeholder="Đổi tòa nhà mốc (tên/địa chỉ hoặc Link)..."
                className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-800 placeholder:text-slate-400 focus:border-blue-500 focus:outline-none sm:w-56"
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
                  Xem bản đồ toàn bộ quán quanh Tòa nhà
                </button>
              )}
            </div>
          </div>

          {/* Thanh thống kê, Hoàn tác & Chốt thư mục tổng hợp (cố định khi cuộn) */}
          <div
            className={`mb-4 space-y-3 border-b border-slate-100 bg-white/95 pb-4 backdrop-blur ${
              stickyTopOffset !== null ? 'sticky z-20 -mx-2 rounded-xl px-2 pt-2 shadow-xs' : ''
            }`}
            style={
              stickyTopOffset !== null ? { top: `${stickyTopOffset}px` } : undefined
            }
          >
            <div className="flex flex-wrap items-center justify-between gap-3">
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
                  Còn lại <strong>{activePlaces.length}</strong> địa điểm
                  {deletedPlaceIds.length > 0 && (
                    <span className="text-rose-600">
                      {' '}
                      (đã ẩn {deletedPlaceIds.length})
                    </span>
                  )}{' '}
                  • <strong>{totalActivePhotos}</strong> ảnh .jpg • Đang chọn duyệt{' '}
                  <strong className="text-blue-700">
                    {selectedCount}/{activePlaces.length}
                  </strong>{' '}
                  địa điểm
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={handleUndo}
                  disabled={undoStack.length === 0}
                  title="Hoàn tác thao tác vừa rồi (Ctrl+Z / Cmd+Z)"
                  className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-semibold transition ${
                    undoStack.length > 0
                      ? 'border-amber-300 bg-amber-50 text-amber-800 shadow-xs hover:bg-amber-100'
                      : 'cursor-not-allowed border-slate-200 bg-slate-50 text-slate-400 opacity-60'
                  }`}
                >
                  <Undo2 className="h-3.5 w-3.5" />
                  ↩️ Hoàn tác{undoStack.length > 0 ? ` (${undoStack.length})` : ''}
                </button>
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
                  onClick={() => handleOpenFolder()}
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

            {/* Thanh Chốt danh sách & Tạo thư mục phẳng chứa ảnh tổng hợp */}
            <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-xl border border-emerald-200/80 bg-emerald-50/50 px-3.5 py-2.5">
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <label
                  htmlFor="naver-finalize-folder-name"
                  className="font-semibold text-emerald-900"
                >
                  📁 Thư mục tổng hợp:
                </label>
                <input
                  id="naver-finalize-folder-name"
                  type="text"
                  value={finalizeFolderName}
                  disabled={finalizing}
                  onChange={(e) => setFinalizeFolderName(e.target.value)}
                  placeholder="final_selected_images"
                  className="w-full rounded-lg border border-emerald-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-800 placeholder:text-slate-400 focus:border-emerald-500 focus:outline-none sm:w-52"
                />
                <span className="hidden text-[11px] text-emerald-800/80 sm:inline">
                  Chỉ chứa duy nhất file .jpg theo tên Tiếng Anh (giữ nguyên dữ liệu gốc)
                </span>
              </div>

              <button
                type="button"
                disabled={
                  finalizing ||
                  finalizablePlaces.length === 0 ||
                  finalizablePhotoCount === 0
                }
                onClick={handleFinalizeImages}
                className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-2 text-xs font-bold text-white shadow-sm transition hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {finalizing ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <CheckCircle2 className="h-3.5 w-3.5" />
                )}
                {finalizing
                  ? 'Đang tạo thư mục tổng hợp...'
                  : `✅ Chốt & Tạo thư mục ảnh tổng hợp (${finalizablePlaces.length} địa điểm • ${finalizablePhotoCount} ảnh)`}
              </button>
            </div>
          </div>

          {/* Thông báo kết quả sau khi Chốt thư mục tổng hợp */}
          {finalizeResult && (
            <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-emerald-300 bg-emerald-50 px-4 py-3 text-xs text-emerald-950">
              <div className="flex min-w-0 flex-1 items-start gap-2.5">
                <FolderCheck className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" />
                <div className="min-w-0 space-y-0.5">
                  <div className="font-bold">
                    Đã chốt thành công {finalizeResult.totalPhotosCopied} ảnh .jpg từ{' '}
                    {finalizeResult.totalPlaces} địa điểm vào thư mục{' '}
                    <span className="text-emerald-700">
                      {finalizeResult.folderName}
                    </span>
                    {finalizeResult.skippedMissingPhotos > 0 && (
                      <span className="ml-1 font-normal text-amber-700">
                        (bỏ qua {finalizeResult.skippedMissingPhotos} ảnh thiếu file)
                      </span>
                    )}
                  </div>
                  <div className="truncate font-mono text-[11px] text-emerald-800">
                    {finalizeResult.outputPath}
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={handleCopyFinalizePath}
                  className="inline-flex items-center gap-1 rounded-lg border border-emerald-300 bg-white px-2.5 py-1.5 text-xs font-semibold text-emerald-800 transition hover:bg-emerald-100"
                >
                  {copiedFinalizePath ? (
                    <>
                      <Check className="h-3.5 w-3.5 text-emerald-600" />
                      Đã copy
                    </>
                  ) : (
                    <>
                      <Copy className="h-3.5 w-3.5" />
                      📋 Copy đường dẫn
                    </>
                  )}
                </button>
                {finalizeResult.mode === 'backend' && (
                  <button
                    type="button"
                    onClick={() => handleOpenFolder(finalizeResult.outputPath)}
                    className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-emerald-700"
                  >
                    <FolderOpen className="h-3.5 w-3.5" />
                    📂 Mở thư mục
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setFinalizeResult(null)}
                  title="Đóng thông báo"
                  className="rounded-lg p-1 text-emerald-700 hover:bg-emerald-100"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>
          )}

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
                Tất cả ({activePlaces.length})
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
            {filteredPlaces.slice(0, visiblePlaceCount).map((place, displayIdx) => {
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
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') {
                                  e.preventDefault();
                                  submitRename(place);
                                } else if (e.key === 'Escape') {
                                  e.preventDefault();
                                  setEditingPlaceId(null);
                                }
                              }}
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
                          {place.mapProvider !== 'google' && place.categoryKo
                            ? ` • ${place.categoryKo}`
                            : ''}
                        </span>
                        {place.mapProvider === 'google' && (
                          <span className="rounded-full border border-blue-200 bg-white px-2 py-0.5 text-[10px] font-semibold text-blue-700">
                            Google Maps
                          </span>
                        )}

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
                                Cách tòa nhà: {km.toFixed(2)} km
                                {km < 1 && place.distanceMeters !== undefined
                                  ? ` (${place.distanceMeters} m)`
                                  : ''}{' '}
                                • Đi bộ ~{walkKm.toFixed(2)} km (~{walkMin}{' '}
                                phút)
                              </span>
                            );
                          })()}
                      </div>

                      {/* Thông tin đối chiếu chi tiết */}
                      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-600">
                        {place.mapProvider !== 'google' &&
                          place.nameKo &&
                          place.nameKo !== place.nameEn && (
                            <span>
                              Tên Hàn gốc:{' '}
                              <strong className="font-semibold text-slate-800">
                                {place.nameKo}
                              </strong>
                            </span>
                          )}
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
                          href={
                            place.mapProvider === 'google'
                              ? place.googleMapsUrl || place.naverUrl
                              : place.naverUrl
                          }
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 font-semibold text-emerald-700 hover:underline"
                        >
                          {place.mapProvider === 'google'
                            ? 'Xem trên Google Maps'
                            : 'Xem gốc trên Naver Map'}
                          <ExternalLink className="h-3 w-3" />
                        </a>
                        {(place.mapProvider === 'google'
                          ? place.googleDirectionsUrl || place.naverDirectionsUrl
                          : place.naverDirectionsUrl ||
                            place.googleDirectionsUrl) && (
                          <a
                            href={
                              place.mapProvider === 'google'
                                ? place.googleDirectionsUrl ||
                                  place.naverDirectionsUrl
                                : place.naverDirectionsUrl ||
                                  place.googleDirectionsUrl
                            }
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 rounded-lg border border-blue-200 bg-blue-50 px-2.5 py-1 text-[11px] font-semibold text-blue-700 transition hover:bg-blue-100"
                          >
                            <Navigation className="h-3 w-3" />
                            {place.mapProvider === 'google'
                              ? 'Chỉ đường Google Maps'
                              : 'Chỉ đường từ Tòa nhà (Naver)'}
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
                              Bản đồ vị trí &amp; Khoảng cách
                            </button>
                          )}
                      </div>

                      {(place.addressEn ||
                        (place.mapProvider !== 'google' &&
                          (place.roadAddressKo || place.addressKo))) && (
                        <div className="text-xs text-slate-500">
                          {place.addressEn && (
                            <div>
                              <span className="font-medium text-slate-700">
                                Địa chỉ:
                              </span>{' '}
                              {place.addressEn}
                            </div>
                          )}
                          {place.mapProvider !== 'google' &&
                            (place.roadAddressKo || place.addressKo) && (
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

                    <div className="flex shrink-0 flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() =>
                          setPinterestModal({
                            open: true,
                            mode: 'place',
                            place,
                          })
                        }
                        title="Tìm & thêm/thay ảnh góc rộng từ Web Pinterest cho địa điểm này"
                        className="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1 text-xs font-bold text-rose-700 transition hover:bg-rose-100"
                      >
                        <Pin className="h-3.5 w-3.5" />
                        Tìm ảnh Pinterest
                      </button>
                      <span className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-semibold text-slate-700">
                        {place.photos.length} ảnh .jpg
                      </span>
                      <button
                        type="button"
                        onClick={() => handleSoftDeletePlace(place)}
                        title="Xóa địa điểm này khỏi danh sách (không xóa ảnh gốc, có thể Hoàn tác)"
                        className="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-rose-50/80 px-2.5 py-1 text-xs font-semibold text-rose-600 transition hover:border-rose-500 hover:bg-rose-600 hover:text-white"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        Xóa
                      </button>
                    </div>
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
                              src={getLightThumbUrl(
                                photo.previewUrl || photo.localUrl,
                                280,
                              )}
                              alt={`${place.nameEn} ${pIdx + 1}`}
                              loading="lazy"
                              decoding="async"
                              className="h-full w-full object-cover transition duration-200 group-hover:scale-105"
                            />
                          </div>

                          {photo.source === 'pinterest' ? (
                            <span className="absolute left-1.5 top-1.5 rounded bg-rose-600/95 px-1.5 py-0.5 text-[9px] font-bold text-white shadow-xs">
                              Pinterest
                            </span>
                          ) : photo.source === 'google_maps' ? (
                            <span className="absolute left-1.5 top-1.5 rounded bg-blue-600/90 px-1.5 py-0.5 text-[9px] font-semibold text-white">
                              Google Maps
                            </span>
                          ) : photo.isOfficial ? (
                            <span className="absolute left-1.5 top-1.5 rounded bg-emerald-600/90 px-1.5 py-0.5 text-[9px] font-semibold text-white">
                              Chính chủ
                            </span>
                          ) : null}

                          <button
                            type="button"
                            onClick={(e) =>
                              handleSoftRemovePhoto(place, photo, e)
                            }
                            title="Loại bỏ ảnh này (giữ lại địa điểm & ảnh gốc, có thể Hoàn tác)"
                            className="absolute right-1.5 top-1.5 flex h-6 w-6 items-center justify-center rounded-full bg-rose-600/90 text-white opacity-0 shadow-sm transition hover:bg-rose-700 group-hover:opacity-100"
                          >
                            <X className="h-3.5 w-3.5" />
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

            <ListPaginationBar
              shownCount={visiblePlaceCount}
              totalCount={filteredPlaces.length}
              step={25}
              itemLabel="địa điểm"
              onShowMore={() => setVisiblePlaceCount((c) => c + 25)}
              onShowAll={() => setVisiblePlaceCount(filteredPlaces.length)}
              onCollapse={() => setVisiblePlaceCount(25)}
            />

            {filteredPlaces.length === 0 && (
              <div className="flex flex-col items-center justify-center gap-2.5 rounded-2xl border border-dashed border-slate-300 bg-slate-50/70 px-4 py-8 text-center text-xs text-slate-500">
                <p>
                  {activePlaces.length === 0
                    ? 'Tất cả địa điểm hiện tại đã bị xóa khỏi danh sách hiển thị.'
                    : 'Không có địa điểm nào khớp với bộ lọc hiện tại.'}
                </p>
                {undoStack.length > 0 && (
                  <button
                    type="button"
                    onClick={handleUndo}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-amber-300 bg-amber-50 px-3.5 py-1.5 font-semibold text-amber-800 transition hover:bg-amber-100"
                  >
                    <Undo2 className="h-3.5 w-3.5" />
                    ↩️ Hoàn tác thao tác gần nhất
                  </button>
                )}
              </div>
            )}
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
                  {activeLightboxPlace.mapProvider !== 'google' &&
                    activeLightboxPlace.nameKo &&
                    activeLightboxPlace.nameKo !==
                      activeLightboxPlace.nameEn && (
                      <span className="font-normal text-slate-400">
                        ({activeLightboxPlace.nameKo})
                      </span>
                    )}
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
                  onClick={() =>
                    handleSoftRemovePhoto(
                      activeLightboxPlace,
                      activeLightboxPhoto,
                    )
                  }
                  className="inline-flex items-center gap-1.5 rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-rose-700"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  Loại bỏ ảnh này &amp; chuyển ảnh kế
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
          mapProvider={activeJobProvider}
        />
      )}

      {/* 6.5 Modal Tìm kiếm Web Pinterest (Theo từng địa điểm hoặc Tìm tự do) */}
      <PinterestSearchModal
        open={pinterestModal.open}
        mode={pinterestModal.mode}
        place={pinterestModal.place}
        buildingQuery={job.buildingNameEn || job.buildingQuery || buildingQuery}
        mapProvider={activeJobProvider}
        cityRegionHint={
          job.countryOrCityHint ||
          job.buildingOrigin?.formattedAddress ||
          buildingQuery
        }
        onClose={() =>
          setPinterestModal({ open: false, mode: 'free_search', place: null })
        }
        onApplyToPlace={handleApplyPinterestToPlace}
        onAddCustomPlace={handleAddCustomPinterestPlace}
      />

      {/* 7. Toast Hoàn tác nhanh ở góc dưới màn hình (4.5 giây) */}
      {undoToast && (
        <div
          key={undoToast.id}
          role="status"
          className="fixed bottom-5 left-1/2 z-50 flex max-w-[92vw] -translate-x-1/2 items-center gap-3 rounded-2xl border border-slate-700 bg-slate-900 px-4 py-2.5 text-xs text-white shadow-xl"
        >
          <span className="truncate font-medium">{undoToast.message}</span>
          <button
            type="button"
            onClick={handleUndo}
            className="shrink-0 rounded-lg bg-amber-400 px-2.5 py-1 font-bold text-slate-950 transition hover:bg-amber-300"
          >
            Hoàn tác
          </button>
          <button
            type="button"
            onClick={() => setUndoToast(null)}
            title="Đóng"
            className="rounded p-0.5 text-slate-400 transition hover:bg-slate-800 hover:text-white"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}
    </div>
  );
}
