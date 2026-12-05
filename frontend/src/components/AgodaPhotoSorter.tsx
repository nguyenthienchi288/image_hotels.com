import React, { useEffect, useMemo, useRef, useState } from 'react';
import { TaskApiToggleBar } from './TaskApiToggleBar';
import { JobExecutionBar } from './common/JobExecutionBar';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  ArrowUpDown,
  BedDouble,
  Building2,
  CheckCircle2,
  Chrome,
  GripVertical,
  KeyRound,
  Loader2,
  Pin,
  RefreshCw,
  Rocket,
  RotateCcw,
  Search,
  Sparkles,
  Square,
  Star,
  Terminal,
} from 'lucide-react';
import {
  checkAgodaSorterCdp,
  clearAgodaSorterCache,
  createAgodaSorterSocket,
  getActiveAgodaTab,
  getAgodaSorterStatus,
  getAgodaThumbProxyUrl,
  getGeminiConfig,
  launchAgodaWorkingChrome,
  rankAgodaSection,
  startAgodaApplyOrder,
  startAgodaScanAndRank,
  stopAgodaSorterJob,
} from '../services/api';
import {
  AgodaCdpStatus,
  AgodaPhotoItem,
  AgodaPhotoSection,
  AgodaPhotoTierKey,
  AgodaRoomTierKey,
  AgodaSorterLogEntry,
  AgodaSorterState,
  AgodaTierMeta,
  ToastMessage,
} from '../types';
import { AgodaBeddingAuditorPanel } from './AgodaBeddingAuditorPanel';
import { GeminiKeyPoolModal } from './GeminiKeyPoolModal';
import { ListPaginationBar } from './ListPaginationBar';

interface AgodaPhotoSorterProps {
  onNotify: (type: ToastMessage['type'], text: string) => void;
  onGoToGoogleFlow?: (folderPath: string) => void;
}

const AGODA_URL_STORAGE_KEY = 'agoda_sorter_last_url_v1';

const DEFAULT_TIER_ORDER: AgodaPhotoTierKey[] = [
  '1_building_full',
  '2_facade_entrance',
  '3_exterior_scenic',
  '4_lobby_public',
  '5_onsite_facilities',
  '6_dining_services',
  '7_rooms_other',
];

const DEFAULT_ROOM_TIER_ORDER: AgodaRoomTierKey[] = [
  'room_1_bedroom_wide',
  'room_2_living_kitchen',
  'room_3_view_balcony',
  'room_4_bathroom_other',
];

const TIER_META: Record<
  AgodaPhotoTierKey,
  AgodaTierMeta & { badgeClass: string; chipBg: string }
> = {
  '1_building_full': {
    key: '1_building_full',
    orderNumber: 1,
    labelVi: 'Tầng 1 - Tổng thể tòa nhà',
    shortLabelVi: '1. Tổng thể tòa nhà',
    descriptionVi: 'Toàn cảnh tòa nhà từ ngoài (ban ngày sáng đẹp ưu tiên #1)',
    badgeClass: 'border-amber-300 bg-amber-100 text-amber-900',
    chipBg: 'border-amber-200 bg-amber-50/80',
  },
  '2_facade_entrance': {
    key: '2_facade_entrance',
    orderNumber: 2,
    labelVi: 'Tầng 2 - Mặt tiền & Lối vào',
    shortLabelVi: '2. Mặt tiền & Lối vào',
    descriptionVi: 'Cổng vào chính, bảng hiệu tên tòa nhà, tầng trệt',
    badgeClass: 'border-orange-300 bg-orange-100 text-orange-900',
    chipBg: 'border-orange-200 bg-orange-50/70',
  },
  '3_exterior_scenic': {
    key: '3_exterior_scenic',
    orderNumber: 3,
    labelVi: 'Tầng 3 - Ngoại cảnh & View',
    shortLabelVi: '3. Ngoại cảnh & View',
    descriptionVi: 'View thành phố, biển, cầu cảng, đường phố quanh tòa nhà',
    badgeClass: 'border-sky-300 bg-sky-100 text-sky-900',
    chipBg: 'border-sky-200 bg-sky-50/70',
  },
  '4_lobby_public': {
    key: '4_lobby_public',
    orderNumber: 4,
    labelVi: 'Tầng 4 - Sảnh & Khu chung',
    shortLabelVi: '4. Sảnh & Khu chung',
    descriptionVi: 'Quầy lễ tân, sảnh chờ, sảnh thang máy, hành lang',
    badgeClass: 'border-indigo-300 bg-indigo-100 text-indigo-900',
    chipBg: 'border-indigo-200 bg-indigo-50/70',
  },
  '5_onsite_facilities': {
    key: '5_onsite_facilities',
    orderNumber: 5,
    labelVi: 'Tầng 5 - Tiện ích nội khu',
    shortLabelVi: '5. Tiện ích nội khu',
    descriptionVi: 'Gym, hồ bơi, giặt sấy, phòng họp, khu sinh hoạt chung',
    badgeClass: 'border-emerald-300 bg-emerald-100 text-emerald-900',
    chipBg: 'border-emerald-200 bg-emerald-50/70',
  },
  '6_dining_services': {
    key: '6_dining_services',
    orderNumber: 6,
    labelVi: 'Tầng 6 - Ăn uống / Cafe / Dịch vụ',
    shortLabelVi: '6. Cafe / Ăn uống / Dịch vụ',
    descriptionVi: 'Quán cafe, lounge ăn sáng, nhà hàng, cửa hàng tiện lợi',
    badgeClass: 'border-purple-300 bg-purple-100 text-purple-900',
    chipBg: 'border-purple-200 bg-purple-50/70',
  },
  '7_rooms_other': {
    key: '7_rooms_other',
    orderNumber: 7,
    labelVi: 'Tầng 7 - Phòng & Chi tiết khác',
    shortLabelVi: '7. Phòng & Khác',
    descriptionVi: 'Phòng ngủ, phòng khách, bếp, phòng tắm hoặc ảnh chi tiết',
    badgeClass: 'border-slate-300 bg-slate-100 text-slate-700',
    chipBg: 'border-slate-200 bg-slate-50',
  },
};

const ROOM_TIER_META: Record<
  AgodaRoomTierKey,
  {
    key: AgodaRoomTierKey;
    shortLabelVi: string;
    badgeClass: string;
    chipBg: string;
  }
> = {
  room_1_bedroom_wide: {
    key: 'room_1_bedroom_wide',
    shortLabelVi: '1. Phòng ngủ / Giường rộng',
    badgeClass: 'border-amber-300 bg-amber-100 text-amber-900',
    chipBg: 'border-amber-200 bg-amber-50/80',
  },
  room_2_living_kitchen: {
    key: 'room_2_living_kitchen',
    shortLabelVi: '2. Phòng khách / Bếp',
    badgeClass: 'border-sky-300 bg-sky-100 text-sky-900',
    chipBg: 'border-sky-200 bg-sky-50/70',
  },
  room_3_view_balcony: {
    key: 'room_3_view_balcony',
    shortLabelVi: '3. View / Ban công',
    badgeClass: 'border-emerald-300 bg-emerald-100 text-emerald-900',
    chipBg: 'border-emerald-200 bg-emerald-50/70',
  },
  room_4_bathroom_other: {
    key: 'room_4_bathroom_other',
    shortLabelVi: '4. Phòng tắm & Chi tiết',
    badgeClass: 'border-slate-300 bg-slate-100 text-slate-700',
    chipBg: 'border-slate-200 bg-slate-50',
  },
};

function extractPropertyIdFromUrl(rawUrl: string): string {
  const clean = (rawUrl || '').trim();
  if (!clean) return '';
  const m =
    clean.match(/\/photos\/(\d+)/i) ||
    clean.match(/[?&](?:hotelId|propertyId)=(\d+)/i) ||
    clean.match(/\/(\d{5,})(?:[/?#]|$)/);
  return m?.[1] || '';
}

function normalizeClientPhotoKey(rawUrl: string): string {
  const clean = (rawUrl || '').trim().split('?')[0].split('#')[0];
  return clean
    .replace(/^https?:\/\//i, '')
    .replace(/^\/\/+/, '')
    .replace(/^(?:pix\d+|q-xx)\./i, 'pix.')
    .toLowerCase();
}

function computeClientRankedOrder(
  photos: AgodaPhotoItem[],
  tierOrder: AgodaPhotoTierKey[],
): AgodaPhotoItem[] {
  const rankMap = new Map<AgodaPhotoTierKey, number>(
    tierOrder.map((k, idx) => [k, idx]),
  );
  const sorted = [...photos].sort((a, b) => {
    const pinA = a.manualPinnedMain ? 0 : 1;
    const pinB = b.manualPinnedMain ? 0 : 1;
    if (pinA !== pinB) return pinA - pinB;

    const rA = rankMap.get(a.tier) ?? 99;
    const rB = rankMap.get(b.tier) ?? 99;
    if (rA !== rB) return rA - rB;

    if (a.tier === '7_rooms_other' && b.tier === '7_rooms_other') {
      return a.currentIndex - b.currentIndex;
    }

    if (a.tier === '1_building_full' && b.tier === '1_building_full') {
      const nightA = a.isNightShot ? 1 : 0;
      const nightB = b.isNightShot ? 1 : 0;
      if (nightA !== nightB) return nightA - nightB;
    }

    if (a.subScore !== b.subScore) return a.subScore - b.subScore;
    return a.currentIndex - b.currentIndex;
  });
  return sorted.map((p, idx) => ({ ...p, targetIndex: idx }));
}

function computeClientRoomRankedOrder(
  photos: AgodaPhotoItem[],
  roomTierOrder: AgodaRoomTierKey[],
): AgodaPhotoItem[] {
  const rankMap = new Map<AgodaRoomTierKey, number>(
    roomTierOrder.map((k, idx) => [k, idx]),
  );
  const sorted = [...photos].sort((a, b) => {
    const pinA = a.manualPinnedMain ? 0 : 1;
    const pinB = b.manualPinnedMain ? 0 : 1;
    if (pinA !== pinB) return pinA - pinB;

    const rA = rankMap.get(a.roomTier || 'room_4_bathroom_other') ?? 99;
    const rB = rankMap.get(b.roomTier || 'room_4_bathroom_other') ?? 99;
    if (rA !== rB) return rA - rB;

    const roomTierA = a.roomTier || 'room_4_bathroom_other';
    const roomTierB = b.roomTier || 'room_4_bathroom_other';
    if (
      roomTierA === 'room_4_bathroom_other' &&
      roomTierB === 'room_4_bathroom_other'
    ) {
      return a.currentIndex - b.currentIndex;
    }

    const nightA = a.isNightShot ? 1 : 0;
    const nightB = b.isNightShot ? 1 : 0;
    if (nightA !== nightB) return nightA - nightB;

    if (a.subScore !== b.subScore) return a.subScore - b.subScore;
    return a.currentIndex - b.currentIndex;
  });
  return sorted.map((p, idx) => ({ ...p, targetIndex: idx }));
}

const DEFAULT_CDP: AgodaCdpStatus = {
  connected: false,
  cdpUrl: 'http://127.0.0.1:9222',
  allTabsCount: 0,
  agodaTabs: [],
  message: 'Chưa kiểm tra cổng kết nối Chrome (9222)',
};

const DEFAULT_STATE: AgodaSorterState = {
  jobId: '',
  status: 'idle',
  phase: 'idle',
  phaseProgressPct: 0,
  agodaUrl: '',
  propertyId: '',
  hotelTitle: '',
  step: 'Sẵn sàng kết nối Chrome Port 9222 để quét ảnh Agoda Extranet.',
  totalPhotos: 0,
  rankedPhotos: 0,
  cacheHitsCount: 0,
  cacheMissesCount: 0,
  skippedTailCount: 0,
  elapsedMs: undefined,
  appliedCount: 0,
  totalApplySteps: 0,
  applyMethod: 'none',
  modelsUsed: [],
  tierOrder: DEFAULT_TIER_ORDER,
  activeSectionId: '',
  sections: [],
  photos: [],
  movedSuccessCount: 0,
  totalMovesNeeded: 0,
  exactMatchesCount: 0,
  auditTotalCount: 0,
  mainPhotoExactMatch: false,
  mainPhotoUpdated: false,
  aiSortLocked: false,
  warningModalDismissed: false,
  dragProtocolUsed: undefined,
  applyWarning: undefined,
  logs: [],
  startedAt: 0,
};

export const AgodaPhotoSorter: React.FC<AgodaPhotoSorterProps> = ({
  onNotify,
  onGoToGoogleFlow,
}) => {
  const [activeToolTab, setActiveToolTab] = useState<
    'sort_7_tiers' | 'bedding_audit'
  >('sort_7_tiers');
  const [cdpUrl] = useState('http://127.0.0.1:9222');
  const [cdp, setCdp] = useState<AgodaCdpStatus>(DEFAULT_CDP);
  const [selectedTabId, setSelectedTabId] = useState('');
  const [checkingCdp, setCheckingCdp] = useState(false);
  const [launchingChrome, setLaunchingChrome] = useState(false);

  const [agodaUrl, setAgodaUrl] = useState(() => {
    try {
      return localStorage.getItem(AGODA_URL_STORAGE_KEY) || '';
    } catch {
      return '';
    }
  });
  const [geminiApiKey, setGeminiApiKey] = useState('');
  const [showKeyPoolModal, setShowKeyPoolModal] = useState(false);
  const [poolBanner, setPoolBanner] = useState('');
  const [forceReanalyze, setForceReanalyze] = useState(false);
  const [clearingCache, setClearingCache] = useState(false);

  const [sorterState, setSorterState] = useState<AgodaSorterState>(DEFAULT_STATE);
  const [tierOrder, setTierOrder] =
    useState<AgodaPhotoTierKey[]>(DEFAULT_TIER_ORDER);
  const [roomTierOrder, setRoomTierOrder] = useState<AgodaRoomTierKey[]>(
    DEFAULT_ROOM_TIER_ORDER,
  );
  const [sections, setSections] = useState<AgodaPhotoSection[]>([]);
  const [activeSectionId, setActiveSectionId] = useState('');
  const [previewPhotos, setPreviewPhotos] = useState<AgodaPhotoItem[]>([]);
  const [filterTier, setFilterTier] = useState<'all' | AgodaPhotoTierKey>('all');
  const [filterRoomTier, setFilterRoomTier] = useState<
    'all' | AgodaRoomTierKey
  >('all');

  const [fallbackThumbIds, setFallbackThumbIds] = useState<Record<string, boolean>>(
    {},
  );
  const [draggedTierIdx, setDraggedTierIdx] = useState<number | null>(null);
  const [draggedRoomTierIdx, setDraggedRoomTierIdx] = useState<number | null>(
    null,
  );
  const [draggedPhotoId, setDraggedPhotoId] = useState<string | null>(null);
  const [dragOverPhotoId, setDragOverPhotoId] = useState<string | null>(null);
  const [visiblePhotoCount, setVisiblePhotoCount] = useState(60);

  useEffect(() => {
    setVisiblePhotoCount(60);
  }, [activeSectionId, filterTier, filterRoomTier, sorterState.propertyId]);

  useEffect(() => {
    getGeminiConfig()
      .then((cfg) => {
        if (cfg.loadBalanceBanner) setPoolBanner(cfg.loadBalanceBanner);
      })
      .catch(() => undefined);
  }, []);

  const hasSyncedInitialRef = useRef(false);
  const urlPropertyId = useMemo(
    () => extractPropertyIdFromUrl(agodaUrl),
    [agodaUrl],
  );
  const urlPropIdRef = useRef(urlPropertyId);
  urlPropIdRef.current = urlPropertyId;

  const activeSection = useMemo(
    () =>
      sections.find((s) => s.sectionId === activeSectionId) ||
      sections[0] ||
      null,
    [sections, activeSectionId],
  );
  const isRoomSection = activeSection?.kind === 'room';

  const clearLoadedHotelPreview = (nextPropId = '') => {
    setPreviewPhotos([]);
    setSections([]);
    setActiveSectionId('');
    setFilterTier('all');
    setFilterRoomTier('all');
    setFallbackThumbIds({});
    setDraggedPhotoId(null);
    setDragOverPhotoId(null);
    setSorterState((prev) => ({
      ...prev,
      status: 'idle',
      phase: 'idle',
      phaseProgressPct: 0,
      propertyId: nextPropId || '',
      hotelTitle: '',
      totalPhotos: 0,
      rankedPhotos: 0,
      cacheHitsCount: 0,
      cacheMissesCount: 0,
      skippedTailCount: 0,
      elapsedMs: undefined,
      appliedCount: 0,
      totalApplySteps: 0,
      movedSuccessCount: 0,
      totalMovesNeeded: 0,
      exactMatchesCount: 0,
      auditTotalCount: 0,
      mainPhotoExactMatch: false,
      mainPhotoUpdated: false,
      aiSortLocked: false,
      warningModalDismissed: false,
      dragProtocolUsed: undefined,
      applyWarning: undefined,
      activeSectionId: '',
      sections: [],
      photos: [],
    }));
  };

  useEffect(() => {
    try {
      localStorage.setItem(AGODA_URL_STORAGE_KEY, agodaUrl);
    } catch {
      // ignore
    }
  }, [agodaUrl]);

  useEffect(() => {
    const syncSectionsFromState = (st: AgodaSorterState) => {
      const nextSections = Array.isArray(st.sections) ? st.sections : [];
      setSections(nextSections);
      if (nextSections.length > 0) {
        const defaultProp =
          nextSections.find((s) => s.kind === 'property') || nextSections[0];
        const chosenId =
          st.activeSectionId &&
          nextSections.some((s) => s.sectionId === st.activeSectionId)
            ? st.activeSectionId
            : defaultProp.sectionId;
        setActiveSectionId(chosenId);
        const secObj =
          nextSections.find((s) => s.sectionId === chosenId) || defaultProp;
        setPreviewPhotos(secObj.photos || st.photos || []);
      } else {
        setActiveSectionId('');
        setPreviewPhotos(st.photos || []);
      }
      setFilterTier('all');
      setFilterRoomTier('all');
      setFallbackThumbIds({});
    };

    getAgodaSorterStatus()
      .then((res) => {
        if (res.cdp) setCdp(res.cdp);
        if (res.state) {
          const curUrlProp = urlPropIdRef.current;
          // Chỉ khôi phục dữ liệu cũ nếu khớp với mã KS trong ô link (hoặc ô link đang trống)
          if (
            curUrlProp &&
            res.state.propertyId &&
            curUrlProp !== res.state.propertyId
          ) {
            return;
          }
          setSorterState(res.state);
          if (res.state.tierOrder?.length) {
            setTierOrder(res.state.tierOrder);
          }
          if (
            (res.state.sections?.length > 0 || res.state.photos?.length > 0) &&
            !hasSyncedInitialRef.current
          ) {
            syncSectionsFromState(res.state);
            hasSyncedInitialRef.current = true;
          }
          if (res.state.agodaUrl && !agodaUrl) {
            setAgodaUrl(res.state.agodaUrl);
          }
        }
      })
      .catch(() => undefined);

    checkAgodaSorterCdp(cdpUrl)
      .then((nextCdp) => {
        setCdp(nextCdp);
        if (nextCdp.selectedTab) {
          setSelectedTabId(nextCdp.selectedTab.id);
        }
      })
      .catch(() => undefined);

    const socket = createAgodaSorterSocket();

    socket.on(
      'agoda-sorter:sync',
      (payload: { state: AgodaSorterState; cdp: AgodaCdpStatus }) => {
        if (payload?.cdp) setCdp(payload.cdp);
        if (payload?.state) {
          const st = payload.state;
          setSorterState(st);
          if (st.status === 'scanning') {
            setPreviewPhotos([]);
            setSections([]);
            setActiveSectionId('');
          } else if (st.sections?.length > 0 || st.photos?.length > 0) {
            syncSectionsFromState(st);
          }
        }
      },
    );

    socket.on('agoda-sorter:cdp', (nextCdp: AgodaCdpStatus) => {
      if (nextCdp) setCdp(nextCdp);
    });

    socket.on('agoda-sorter:state', (nextState: AgodaSorterState) => {
      if (!nextState) return;
      setSorterState(nextState);
      if (nextState.status === 'scanning') {
        setPreviewPhotos([]);
        setSections([]);
        setActiveSectionId('');
        setFilterTier('all');
        setFilterRoomTier('all');
        setFallbackThumbIds({});
      } else if (
        nextState.status === 'ready' &&
        (nextState.sections?.length > 0 || nextState.photos.length > 0)
      ) {
        syncSectionsFromState(nextState);
      } else if (nextState.status === 'completed') {
        const isPerfectAudit =
          !nextState.aiSortLocked &&
          !nextState.applyWarning &&
          (nextState.auditTotalCount === 0 ||
            nextState.exactMatchesCount === nextState.auditTotalCount);
        if (!isPerfectAudit) {
          onNotify('warning', nextState.applyWarning || nextState.step);
        } else {
          const totalAudit =
            nextState.auditTotalCount || nextState.photos.length;
          const exactAudit =
            nextState.auditTotalCount > 0
              ? nextState.exactMatchesCount
              : totalAudit;
          onNotify(
            'success',
            `Đã đối chiếu khớp ${exactAudit}/${totalAudit} vị trí trên Agoda (Ảnh chính #1: ${
              nextState.mainPhotoExactMatch ? 'CÓ ✅' : 'KHÔNG ❌'
            })!`,
          );
        }
      } else if (nextState.status === 'login_required') {
        onNotify('warning', nextState.step);
      } else if (nextState.status === 'error' && nextState.error) {
        onNotify('error', nextState.error);
      }
    });

    socket.on('agoda-sorter:log', (entry: AgodaSorterLogEntry) => {
      if (!entry) return;
      setSorterState((prev) => ({
        ...prev,
        logs: [entry, ...prev.logs].slice(0, 220),
      }));
    });

    return () => {
      socket.disconnect();
    };
  }, []);

  const isBusy =
    sorterState.status === 'scanning' ||
    sorterState.status === 'ranking' ||
    sorterState.status === 'applying';

  // Chỉ truyền targetTabId khi tab đó thực sự khớp với propertyId trong URL người dùng nhập
  const resolveMatchingTabId = (): string | undefined => {
    if (!cdp.agodaTabs.length) return undefined;
    if (urlPropertyId) {
      const exactTab = cdp.agodaTabs.find(
        (t) => t.propertyId === urlPropertyId,
      );
      return exactTab?.id;
    }
    return selectedTabId || undefined;
  };

  const handleUrlInputChange = (nextUrl: string) => {
    const nextPropId = extractPropertyIdFromUrl(nextUrl);
    const activeLoadedProp = sorterState.propertyId || urlPropertyId;
    setAgodaUrl(nextUrl);
    if (nextPropId && activeLoadedProp && nextPropId !== activeLoadedProp) {
      setSelectedTabId('');
      clearLoadedHotelPreview(nextPropId);
    }
  };

  const handleCheckCdp = async () => {
    setCheckingCdp(true);
    try {
      const next = await checkAgodaSorterCdp(cdpUrl, selectedTabId);
      setCdp(next);
      if (next.selectedTab) setSelectedTabId(next.selectedTab.id);
    } catch (err) {
      onNotify(
        'error',
        err instanceof Error ? err.message : 'Lỗi kiểm tra Chrome Port 9222.',
      );
    } finally {
      setCheckingCdp(false);
    }
  };

  const handleLaunchChrome = async () => {
    setLaunchingChrome(true);
    try {
      const targetUrl = agodaUrl.trim() || 'https://portal.agoda.com/';
      const next = await launchAgodaWorkingChrome(
        cdpUrl,
        agodaUrl.trim() || undefined,
        targetUrl,
      );
      setCdp(next);
      if (next.selectedTab) setSelectedTabId(next.selectedTab.id);
      const hwndVal = next.hwnd || next.mainWindowHandle;
      if (next.ok !== false && next.connected && hwndVal && next.pid) {
        onNotify(
          'success',
          `Chrome Port 9222 thật đã sẵn sàng (PID=${next.pid}, HWND=${hwndVal})! Đăng nhập Agoda Extranet 1 lần nếu cần.`,
        );
      } else {
        onNotify(
          next.isGhostProcess || next.reason === 'hidden_or_headless_process'
            ? 'error'
            : 'warning',
          next.message || 'Không phát hiện cửa sổ Chrome thật trên cổng 9222.',
        );
      }
    } catch (err) {
      await checkAgodaSorterCdp(cdpUrl, selectedTabId).then(setCdp).catch(() => undefined);
      onNotify(
        'error',
        err instanceof Error ? err.message : 'Không mở được Chrome làm việc.',
      );
    } finally {
      setLaunchingChrome(false);
    }
  };

  const handleCaptureActiveAgodaTab = async () => {
    try {
      const res = await getActiveAgodaTab(cdpUrl);
      if (res.found && res.tab) {
        const capturedPropId =
          res.tab.propertyId || extractPropertyIdFromUrl(res.tab.url);
        const curProp = sorterState.propertyId || urlPropertyId;
        if (capturedPropId && curProp && capturedPropId !== curProp) {
          clearLoadedHotelPreview(capturedPropId);
        }
        setAgodaUrl(res.tab.url);
        setSelectedTabId(res.tab.id);
        onNotify('success', `Đã lấy link tab Agoda: ${res.tab.url}`);
      } else {
        onNotify('warning', res.message);
      }
    } catch (err) {
      onNotify(
        'error',
        err instanceof Error ? err.message : 'Không đọc được tab Agoda đang mở.',
      );
    }
  };

  const handleClearCache = async () => {
    setClearingCache(true);
    try {
      const targetProp = urlPropertyId || sorterState.propertyId || undefined;
      const res = await clearAgodaSorterCache(targetProp);
      onNotify('success', res.message);
    } catch (err) {
      onNotify(
        'error',
        err instanceof Error ? err.message : 'Không xóa được cache Agoda.',
      );
    } finally {
      setClearingCache(false);
    }
  };

  const handleScanAndRank = async () => {
    // Chỉ xóa preview React trên UI khi bắt đầu quét mới; KHÔNG tự xóa cache đĩa
    clearLoadedHotelPreview(urlPropertyId);
    const shouldForce = forceReanalyze;
    if (shouldForce) setForceReanalyze(false);
    try {
      const next = await startAgodaScanAndRank({
        agodaUrl: agodaUrl.trim() || undefined,
        cdpUrl,
        targetTabId: resolveMatchingTabId(),
        geminiApiKey: geminiApiKey.trim() || undefined,
        tierOrder,
        forceReanalyze: shouldForce,
      });
      setSorterState(next);
    } catch (err) {
      onNotify(
        'error',
        err instanceof Error ? err.message : 'Không bắt đầu được quét Agoda.',
      );
    }
  };

  const handleSwitchSection = (targetSecId: string) => {
    if (isBusy || targetSecId === activeSectionId) return;
    // Lưu tạm các chỉnh sửa thủ công hiện tại vào sections state
    const updatedSections = sections.map((s) =>
      s.sectionId === activeSectionId ? { ...s, photos: previewPhotos } : s,
    );
    setSections(updatedSections);
    const nextSec = updatedSections.find((s) => s.sectionId === targetSecId);
    if (nextSec) {
      setActiveSectionId(nextSec.sectionId);
      setPreviewPhotos(nextSec.photos);
      setFilterTier('all');
      setFilterRoomTier('all');
      setDraggedPhotoId(null);
      setDragOverPhotoId(null);
    }
  };

  const handleRankActiveRoomSection = async () => {
    if (!activeSection || isBusy) return;
    const shouldForce = forceReanalyze;
    if (shouldForce) setForceReanalyze(false);
    try {
      const next = await rankAgodaSection({
        sectionId: activeSection.sectionId,
        geminiApiKey: geminiApiKey.trim() || undefined,
        tierOrder,
        roomTierOrder,
        forceReanalyze: shouldForce,
      });
      setSorterState(next);
    } catch (err) {
      onNotify(
        'error',
        err instanceof Error ? err.message : 'Không phân tích AI được khu vực này.',
      );
    }
  };

  const handleApplyToAgoda = async () => {
    if (previewPhotos.length === 0) return;
    const secId = activeSection?.sectionId || 'property_main';
    const secTitle = activeSection?.sectionTitle || 'Ảnh cơ sở lưu trú';
    const secKind = activeSection?.kind || 'property';
    try {
      const next = await startAgodaApplyOrder({
        agodaUrl: agodaUrl.trim() || sorterState.agodaUrl || undefined,
        cdpUrl,
        targetTabId: resolveMatchingTabId(),
        sectionId: secId,
        sectionTitle: secTitle,
        sectionKind: secKind,
        propertyId: sorterState.propertyId || urlPropertyId || undefined,
        tierOrder,
        roomTierOrder,
        orderedItems: previewPhotos,
        targetPhotoKeys: previewPhotos.map((p) =>
          normalizeClientPhotoKey(p.canonicalUrlKey || p.thumbUrl),
        ),
      });
      setSorterState(next);
    } catch (err) {
      onNotify(
        'error',
        err instanceof Error ? err.message : 'Không áp dụng được thứ tự lên Agoda.',
      );
    }
  };

  const handleStop = async () => {
    try {
      const st = await stopAgodaSorterJob();
      setSorterState(st);
      onNotify('info', 'Đã gửi lệnh dừng an toàn.');
    } catch (err) {
      onNotify(
        'error',
        err instanceof Error ? err.message : 'Không dừng được tiến trình.',
      );
    }
  };

  const updatePreviewAndActiveSection = (
    updater: (prev: AgodaPhotoItem[]) => AgodaPhotoItem[],
  ) => {
    setPreviewPhotos((prev) => {
      const nextList = updater(prev);
      setSections((secs) =>
        secs.map((s) =>
          s.sectionId === activeSectionId ? { ...s, photos: nextList } : s,
        ),
      );
      return nextList;
    });
  };

  const applyTierOrderUpdate = (nextOrder: AgodaPhotoTierKey[]) => {
    setTierOrder(nextOrder);
    if (previewPhotos.length > 0 && !isRoomSection) {
      updatePreviewAndActiveSection((prev) =>
        computeClientRankedOrder(prev, nextOrder),
      );
    }
  };

  const applyRoomTierOrderUpdate = (nextOrder: AgodaRoomTierKey[]) => {
    setRoomTierOrder(nextOrder);
    if (previewPhotos.length > 0 && isRoomSection) {
      updatePreviewAndActiveSection((prev) =>
        computeClientRoomRankedOrder(prev, nextOrder),
      );
    }
  };

  const moveTier = (idx: number, dir: -1 | 1) => {
    const targetIdx = idx + dir;
    if (targetIdx < 0 || targetIdx >= tierOrder.length) return;
    const copy = [...tierOrder];
    const [moved] = copy.splice(idx, 1);
    copy.splice(targetIdx, 0, moved);
    applyTierOrderUpdate(copy);
  };

  const moveRoomTier = (idx: number, dir: -1 | 1) => {
    const targetIdx = idx + dir;
    if (targetIdx < 0 || targetIdx >= roomTierOrder.length) return;
    const copy = [...roomTierOrder];
    const [moved] = copy.splice(idx, 1);
    copy.splice(targetIdx, 0, moved);
    applyRoomTierOrderUpdate(copy);
  };

  const handleChangePhotoTier = (
    photoId: string,
    nextTier: AgodaPhotoTierKey,
  ) => {
    updatePreviewAndActiveSection((prev) => {
      const updated = prev.map((p) =>
        p.id === photoId
          ? {
              ...p,
              tier: nextTier,
              manualPinnedMain:
                nextTier === '1_building_full' ? p.manualPinnedMain : false,
              aiReason: 'Chỉnh tay trên xem trước',
            }
          : p,
      );
      return computeClientRankedOrder(updated, tierOrder);
    });
  };

  const handleChangeRoomPhotoTier = (
    photoId: string,
    nextRoomTier: AgodaRoomTierKey,
  ) => {
    updatePreviewAndActiveSection((prev) => {
      const updated = prev.map((p) =>
        p.id === photoId
          ? {
              ...p,
              roomTier: nextRoomTier,
              manualPinnedMain:
                nextRoomTier === 'room_1_bedroom_wide'
                  ? p.manualPinnedMain
                  : false,
              aiReason: 'Chỉnh tay trên xem trước',
            }
          : p,
      );
      return computeClientRoomRankedOrder(updated, roomTierOrder);
    });
  };

  const handlePinAsMainPhoto = (photoId: string) => {
    updatePreviewAndActiveSection((prev) => {
      const updated = prev.map((p) => ({
        ...p,
        manualPinnedMain: p.id === photoId,
      }));
      return isRoomSection
        ? computeClientRoomRankedOrder(updated, roomTierOrder)
        : computeClientRankedOrder(updated, tierOrder);
    });
    onNotify('success', 'Đã ghim ảnh làm ⭐ Ảnh chính (#1)!');
  };

  const handleDropPhotoOnTarget = (targetId: string) => {
    if (!draggedPhotoId || draggedPhotoId === targetId) {
      setDraggedPhotoId(null);
      setDragOverPhotoId(null);
      return;
    }
    updatePreviewAndActiveSection((prev) => {
      const srcIdx = prev.findIndex((p) => p.id === draggedPhotoId);
      const dstIdx = prev.findIndex((p) => p.id === targetId);
      if (srcIdx < 0 || dstIdx < 0) return prev;
      const copy = [...prev];
      const [moved] = copy.splice(srcIdx, 1);
      const nextMoved: AgodaPhotoItem = {
        ...moved,
        manualPinnedMain: dstIdx === 0 ? true : false,
      };
      copy.splice(dstIdx, 0, nextMoved);
      return copy.map((item, idx) => ({
        ...item,
        manualPinnedMain: idx === 0 ? item.manualPinnedMain : false,
        targetIndex: idx,
      }));
    });
    setDraggedPhotoId(null);
    setDragOverPhotoId(null);
  };

  const tierCounts = useMemo(() => {
    const map: Record<AgodaPhotoTierKey, number> = {
      '1_building_full': 0,
      '2_facade_entrance': 0,
      '3_exterior_scenic': 0,
      '4_lobby_public': 0,
      '5_onsite_facilities': 0,
      '6_dining_services': 0,
      '7_rooms_other': 0,
    };
    for (const p of previewPhotos) {
      map[p.tier] = (map[p.tier] || 0) + 1;
    }
    return map;
  }, [previewPhotos]);

  const roomTierCounts = useMemo(() => {
    const map: Record<AgodaRoomTierKey, number> = {
      room_1_bedroom_wide: 0,
      room_2_living_kitchen: 0,
      room_3_view_balcony: 0,
      room_4_bathroom_other: 0,
    };
    for (const p of previewPhotos) {
      const rt = p.roomTier || 'room_4_bathroom_other';
      map[rt] = (map[rt] || 0) + 1;
    }
    return map;
  }, [previewPhotos]);

  const visiblePhotos = useMemo(() => {
    if (isRoomSection) {
      return filterRoomTier === 'all'
        ? previewPhotos
        : previewPhotos.filter(
            (p) => (p.roomTier || 'room_4_bathroom_other') === filterRoomTier,
          );
    }
    return filterTier === 'all'
      ? previewPhotos
      : previewPhotos.filter((p) => p.tier === filterTier);
  }, [previewPhotos, filterTier, filterRoomTier, isRoomSection]);

  const movedCount = useMemo(
    () => previewPhotos.filter((p) => p.currentIndex !== p.targetIndex).length,
    [previewPhotos],
  );

  const progressPct = useMemo(() => {
    if (
      sorterState.status === 'ready' ||
      sorterState.status === 'completed'
    ) {
      return 100;
    }
    if (sorterState.phaseProgressPct > 0) {
      return Math.min(100, Math.round(sorterState.phaseProgressPct));
    }
    if (sorterState.status === 'applying' && sorterState.totalApplySteps > 0) {
      return Math.min(
        100,
        Math.round(
          (sorterState.appliedCount / sorterState.totalApplySteps) * 100,
        ),
      );
    }
    if (sorterState.status === 'ranking' && sorterState.totalPhotos > 0) {
      return Math.min(
        100,
        Math.round((sorterState.rankedPhotos / sorterState.totalPhotos) * 100),
      );
    }
    return 0;
  }, [sorterState]);

  return (
    <div className="space-y-5">
      <TaskApiToggleBar workflowKey="tool_agoda_sorter_audit" />
      <JobExecutionBar
        jobType={activeToolTab === 'bedding_audit' ? 'bedding_auditor' : 'agoda_sorter'}
        title={
          activeToolTab === 'bedding_audit'
            ? 'Tien trinh Kiem tra Ga giuong Agoda'
            : 'Tien trinh Sap xep anh Agoda'
        }
        active={isBusy}
        onJobAction={(msg, lvl) => onNotify?.(lvl || 'info', msg)}
      />
      {/* BỘ CHUYỂN 2 SUB-TAB ĐỘC LẬP */}
      <div className="flex flex-wrap gap-2 rounded-2xl border border-slate-200 bg-white p-2 shadow-sm">
        <button
          type="button"
          onClick={() => setActiveToolTab('sort_7_tiers')}
          className={`flex-1 min-w-[240px] rounded-xl px-4 py-2.5 text-left text-xs font-bold transition cursor-pointer ${
            activeToolTab === 'sort_7_tiers'
              ? 'bg-rose-600 text-white shadow-xs'
              : 'bg-slate-50 text-slate-700 hover:bg-slate-100'
          }`}
        >
          ↕️ Sắp xếp thứ tự 7 tầng
        </button>
        <button
          type="button"
          onClick={() => setActiveToolTab('bedding_audit')}
          className={`flex-1 min-w-[240px] rounded-xl px-4 py-2.5 text-left text-xs font-bold transition cursor-pointer ${
            activeToolTab === 'bedding_audit'
              ? 'bg-indigo-600 text-white shadow-xs'
              : 'bg-slate-50 text-slate-700 hover:bg-slate-100'
          }`}
        >
          🛏️ Kiểm tra Ga Giường Nhăn (Ảnh trong Phòng)
        </button>
      </div>

      {/* TAB 1: Sắp xếp thứ tự 7 tầng */}
      <div className={activeToolTab === 'sort_7_tiers' ? 'block space-y-5' : 'hidden'}>
      {/* 1. KẾT NỐI CHROME PORT 9222 & QUÉT TRANG AGODA EXTRANET */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="flex items-center gap-2 text-base font-bold text-slate-900">
              <ArrowUpDown className="h-5 w-5 text-rose-600" />
              <span>🏨 Sắp xếp ảnh Agoda Extranet tự động (7 Tầng Từ Ngoài Vào Trong)</span>
            </h2>
            <p className="mt-0.5 text-xs text-slate-500">
              Dùng chung Chrome Port 9222 (không đóng tab Google Flow). Tuyệt đối không bấm xóa ảnh để giữ nguyên 100% liên kết thẻ phòng.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <span
              className={`inline-flex max-w-full items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-semibold ${
                cdp.connected && (cdp.hwnd || cdp.mainWindowHandle)
                  ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                  : cdp.isGhostProcess ||
                      cdp.reason === 'hidden_or_headless_process'
                    ? 'border-rose-200 bg-rose-50 text-rose-700'
                    : 'border-amber-200 bg-amber-50 text-amber-800'
              }`}
            >
              <Chrome className="h-3.5 w-3.5 shrink-0" />
              <span className="truncate">
                {cdp.connected && (cdp.hwnd || cdp.mainWindowHandle)
                  ? `CDP 9222 OK (PID=${cdp.pid}, HWND=${cdp.hwnd || cdp.mainWindowHandle} • ${cdp.agodaTabs.length} tab Agoda)`
                  : cdp.isGhostProcess ||
                      cdp.reason === 'hidden_or_headless_process'
                    ? cdp.message
                    : 'Chưa nối Chrome 9222'}
              </span>
            </span>

            <button
              type="button"
              disabled={launchingChrome || isBusy}
              onClick={handleLaunchChrome}
              className="inline-flex items-center gap-1.5 rounded-xl bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-800 cursor-pointer disabled:opacity-50"
            >
              {launchingChrome ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Chrome className="h-3.5 w-3.5" />
              )}
              Mở Chrome làm việc
            </button>

            <button
              type="button"
              disabled={checkingCdp || isBusy}
              onClick={handleCheckCdp}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer disabled:opacity-50"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${checkingCdp ? 'animate-spin' : ''}`}
              />
              Kiểm tra lại
            </button>
          </div>
        </div>

        {/* Ô nhập Link trang ảnh Agoda + Nút lấy link tab đang mở + Nút Quét AI */}
        <div className="flex flex-col gap-2.5 lg:flex-row">
          <div className="flex flex-1 gap-2">
            <input
              type="url"
              value={agodaUrl}
              disabled={isBusy}
              onChange={(e) => handleUrlInputChange(e.target.value)}
              placeholder="Dán link trang ảnh Agoda Extranet (VD: https://portal.agoda.com/vi-vn/app/setting/photos/99795917)"
              className="flex-1 rounded-xl border border-slate-300 bg-slate-50 px-3.5 py-2.5 font-mono text-xs text-slate-900 focus:border-rose-500 focus:bg-white focus:outline-none focus:ring-2 focus:ring-rose-500/20"
            />
            <button
              type="button"
              disabled={!cdp.connected || isBusy}
              onClick={handleCaptureActiveAgodaTab}
              title="Lấy URL từ tab portal.agoda.com đang mở trên Chrome Port 9222"
              className="inline-flex shrink-0 items-center gap-1.5 rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-xs font-bold text-amber-900 hover:bg-amber-100 cursor-pointer disabled:opacity-50"
            >
              <Pin className="h-3.5 w-3.5" />
              📌 Lấy link tab Agoda đang mở
            </button>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setShowKeyPoolModal(true)}
              className="inline-flex items-center gap-1.5 rounded-xl border border-indigo-200 bg-indigo-50 px-3 py-2.5 text-xs font-semibold text-indigo-800 hover:bg-indigo-100 cursor-pointer"
              title="Quản lý Pool 6 API Keys & theo dõi Ma trận Cân bằng tải"
            >
              <KeyRound className="h-3.5 w-3.5 text-indigo-600" />
              {poolBanner ? `🔑 ${poolBanner}` : '🔑 Quản lý 6 API Keys'}
            </button>

            <button
              type="button"
              disabled={isBusy}
              onClick={handleScanAndRank}
              className="inline-flex items-center gap-2 rounded-xl bg-rose-600 px-4 py-2.5 text-xs font-bold text-white shadow-sm hover:bg-rose-700 cursor-pointer disabled:opacity-50"
            >
              {sorterState.status === 'scanning' ||
              sorterState.status === 'ranking' ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Search className="h-4 w-4" />
              )}
              🔍 1. Quét &amp; Phân tích thứ tự bằng AI
            </button>
          </div>
        </div>

        {(urlPropertyId || sorterState.propertyId) && (
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-1 font-bold text-indigo-900">
                🏨 Mã khách sạn đang kết nối: #
                {sorterState.propertyId || urlPropertyId}
                {sorterState.hotelTitle ? ` — ${sorterState.hotelTitle}` : ''}
              </span>
              {urlPropertyId &&
                sorterState.propertyId &&
                urlPropertyId !== sorterState.propertyId && (
                  <span className="inline-flex items-center gap-1 rounded-lg border border-amber-300 bg-amber-50 px-2.5 py-1 font-semibold text-amber-900">
                    <AlertTriangle className="h-3.5 w-3.5 text-amber-600" />
                    Link vừa đổi sang #{urlPropertyId} — bấm Quét lại để nạp ảnh mới
                  </span>
                )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <label className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-[11px] font-semibold text-slate-700 cursor-pointer select-none">
                <input
                  type="checkbox"
                  disabled={isBusy}
                  checked={forceReanalyze}
                  onChange={(e) => setForceReanalyze(e.target.checked)}
                  className="h-3.5 w-3.5 rounded border-slate-300 text-rose-600 focus:ring-rose-500"
                />
                Xóa cache &amp; phân tích lại từ đầu
              </label>
              <button
                type="button"
                disabled={clearingCache || isBusy}
                onClick={handleClearCache}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer disabled:opacity-50"
                title="Xóa cache AI đã lưu trên đĩa của khách sạn này"
              >
                {clearingCache ? (
                  <Loader2 className="h-3 w-3 animate-spin" />
                ) : (
                  <span>🗑️</span>
                )}
                Xóa cache KS này
              </button>
            </div>
          </div>
        )}

        {cdp.agodaTabs.length > 1 && (
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="font-semibold text-slate-600">
              Tab Agoda đang mở:
            </span>
            <select
              value={selectedTabId}
              disabled={isBusy}
              onChange={(e) => setSelectedTabId(e.target.value)}
              className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs"
            >
              {cdp.agodaTabs.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.title} ({t.propertyId || 'Extranet'})
                </option>
              ))}
            </select>
          </div>
        )}

        {sorterState.status === 'login_required' && (
          <div className="flex items-start gap-2.5 rounded-xl border border-amber-300 bg-amber-50 p-3.5 text-xs text-amber-950">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
            <div>
              <p className="font-bold">Cần đăng nhập Agoda Extranet trên Chrome Port 9222</p>
              <p className="mt-0.5 text-amber-900">
                Vui lòng đăng nhập tài khoản Agoda 1 lần ngay trong cửa sổ Chrome làm việc, mở trang <b>Quản lý Ảnh → Mọi ảnh</b> rồi bấm lại nút <b>🔍 1. Quét &amp; Phân tích thứ tự bằng AI</b>.
              </p>
            </div>
          </div>
        )}
      </section>

      {/* THANH CHUYỂN KHU VỰC (KHÔNG TRỘN LẪN ẢNH CƠ SỞ LƯU TRÚ VÀ HẠNG PHÒNG) */}
      {sections.length > 0 && (
        <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-xs font-bold text-slate-900">
              📂 Chọn Khu vực ảnh riêng biệt trên Agoda (TUYỆT ĐỐI không kéo xuyên giữa 2 khung khác nhau)
            </h3>
            <span className="text-[11px] font-medium text-slate-500">
              Tìm thấy {sections.length} khu vực riêng • Tổng{' '}
              {sections.reduce(
                (acc, s) => acc + Math.max(s.photos.length, s.expectedCount || 0),
                0,
              )}{' '}
              ảnh trên trang
            </span>
          </div>

          <div className="flex flex-wrap gap-2">
            {sections.map((sec) => {
              const isActive = sec.sectionId === activeSection?.sectionId;
              const isProp = sec.kind === 'property';
              const displayCount =
                sec.photos.length > 0 ? sec.photos.length : sec.expectedCount;
              return (
                <button
                  key={sec.sectionId}
                  type="button"
                  disabled={isBusy}
                  onClick={() => handleSwitchSection(sec.sectionId)}
                  className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-bold transition cursor-pointer disabled:opacity-60 ${
                    isActive
                      ? 'border-rose-600 bg-rose-600 text-white shadow-xs'
                      : isProp
                        ? 'border-amber-300 bg-amber-50 text-amber-950 hover:bg-amber-100'
                        : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100'
                  }`}
                >
                  {isProp ? (
                    <Building2 className="h-3.5 w-3.5 shrink-0" />
                  ) : (
                    <BedDouble className="h-3.5 w-3.5 shrink-0" />
                  )}
                  <span>
                    {isProp ? '🏢 Khu vực: ' : ''}
                    {sec.sectionTitle}
                    {/\(\s*\d+\s*\)$/.test(sec.sectionTitle)
                      ? ''
                      : ` (${displayCount} ảnh)`}
                  </span>
                  {!sec.aiRanked && (
                    <span
                      className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                        isActive
                          ? 'bg-white/20 text-white'
                          : 'bg-white text-slate-500 border border-slate-200'
                      }`}
                    >
                      Chưa AI
                    </span>
                  )}
                </button>
              );
            })}
          </div>

          {activeSection && isRoomSection && !activeSection.aiRanked && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-indigo-200 bg-indigo-50/70 px-3.5 py-2.5 text-xs">
              <span className="font-semibold text-indigo-950">
                Hạng phòng <b>{activeSection.sectionTitle}</b> chưa chạy AI xếp hạng (Phòng ngủ rộng làm Ảnh chính phòng → Phòng khách/Bếp → View → Phòng tắm cuối).
              </span>
              <button
                type="button"
                disabled={isBusy}
                onClick={handleRankActiveRoomSection}
                className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-3.5 py-1.5 text-xs font-bold text-white hover:bg-indigo-700 cursor-pointer disabled:opacity-50"
              >
                <Sparkles className="h-3.5 w-3.5" />
                🤖 Phân tích AI cho hạng phòng này
              </button>
            </div>
          )}
        </section>
      )}

      {/* 2. THANH TÙY CHỈNH THỨ TỰ ƯU TIÊN (7 TẦNG CƠ SỞ LƯU TRÚ HOẶC 4 TẦNG HẠNG PHÒNG) */}
      <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-xs font-bold text-slate-900">
              {isRoomSection
                ? '🛏️ Thứ tự ưu tiên Hạng phòng (4 Tầng: Phòng ngủ rộng làm #1 → Phòng khách/Bếp → View → Phòng tắm cuối)'
                : '🎯 Thứ tự ưu tiên 7 Tầng Ảnh cơ sở lưu trú (kéo thả hoặc bấm mũi tên để đảo vị trí)'}
            </h3>
          </div>
          <button
            type="button"
            disabled={isBusy}
            onClick={() =>
              isRoomSection
                ? applyRoomTierOrderUpdate([...DEFAULT_ROOM_TIER_ORDER])
                : applyTierOrderUpdate([...DEFAULT_TIER_ORDER])
            }
            className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer disabled:opacity-50"
          >
            <RotateCcw className="h-3 w-3" />
            {isRoomSection ? '↺ Mặc định 4 tầng phòng' : '↺ Mặc định 7 tầng'}
          </button>
        </div>

        {!isRoomSection ? (
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-7">
            {tierOrder.map((tKey, idx) => {
              const meta = TIER_META[tKey];
              const count = tierCounts[tKey] || 0;
              return (
                <div
                  key={tKey}
                  draggable={!isBusy}
                  onDragStart={() => setDraggedTierIdx(idx)}
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={() => {
                    if (draggedTierIdx === null || draggedTierIdx === idx) {
                      setDraggedTierIdx(null);
                      return;
                    }
                    const copy = [...tierOrder];
                    const [moved] = copy.splice(draggedTierIdx, 1);
                    copy.splice(idx, 0, moved);
                    setDraggedTierIdx(null);
                    applyTierOrderUpdate(copy);
                  }}
                  className={`flex flex-col justify-between rounded-xl border p-2.5 text-xs transition select-none ${meta.chipBg} ${
                    draggedTierIdx === idx ? 'opacity-50 ring-2 ring-rose-400' : ''
                  }`}
                >
                  <div className="flex items-start justify-between gap-1">
                    <span className="inline-flex items-center gap-1 font-bold text-slate-900">
                      <GripVertical className="h-3.5 w-3.5 shrink-0 text-slate-400 cursor-grab" />
                      <span>Ưu tiên #{idx + 1}</span>
                    </span>
                    <span className="rounded-full bg-white px-1.5 py-0.5 font-mono text-[10px] font-bold text-slate-700 border border-slate-200">
                      {count}
                    </span>
                  </div>
                  <div className="mt-1 font-semibold text-slate-800 leading-snug">
                    {meta.shortLabelVi}
                  </div>
                  <div className="mt-2 flex items-center justify-between gap-1 border-t border-black/5 pt-1.5">
                    <button
                      type="button"
                      disabled={isBusy || idx === 0}
                      onClick={() => moveTier(idx, -1)}
                      className="rounded border border-slate-300 bg-white p-1 text-slate-600 hover:bg-slate-100 cursor-pointer disabled:opacity-30"
                      title="Ưu tiên sớm hơn"
                    >
                      <ArrowLeft className="h-3 w-3" />
                    </button>
                    <button
                      type="button"
                      disabled={isBusy || idx === tierOrder.length - 1}
                      onClick={() => moveTier(idx, 1)}
                      className="rounded border border-slate-300 bg-white p-1 text-slate-600 hover:bg-slate-100 cursor-pointer disabled:opacity-30"
                      title="Ưu tiên muộn hơn"
                    >
                      <ArrowRight className="h-3 w-3" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
            {roomTierOrder.map((rtKey, idx) => {
              const meta = ROOM_TIER_META[rtKey];
              const count = roomTierCounts[rtKey] || 0;
              return (
                <div
                  key={rtKey}
                  draggable={!isBusy}
                  onDragStart={() => setDraggedRoomTierIdx(idx)}
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={() => {
                    if (
                      draggedRoomTierIdx === null ||
                      draggedRoomTierIdx === idx
                    ) {
                      setDraggedRoomTierIdx(null);
                      return;
                    }
                    const copy = [...roomTierOrder];
                    const [moved] = copy.splice(draggedRoomTierIdx, 1);
                    copy.splice(idx, 0, moved);
                    setDraggedRoomTierIdx(null);
                    applyRoomTierOrderUpdate(copy);
                  }}
                  className={`flex flex-col justify-between rounded-xl border p-2.5 text-xs transition select-none ${meta.chipBg} ${
                    draggedRoomTierIdx === idx
                      ? 'opacity-50 ring-2 ring-rose-400'
                      : ''
                  }`}
                >
                  <div className="flex items-start justify-between gap-1">
                    <span className="inline-flex items-center gap-1 font-bold text-slate-900">
                      <GripVertical className="h-3.5 w-3.5 shrink-0 text-slate-400 cursor-grab" />
                      <span>Ưu tiên #{idx + 1}</span>
                    </span>
                    <span className="rounded-full bg-white px-1.5 py-0.5 font-mono text-[10px] font-bold text-slate-700 border border-slate-200">
                      {count}
                    </span>
                  </div>
                  <div className="mt-1 font-semibold text-slate-800 leading-snug">
                    {meta.shortLabelVi}
                  </div>
                  <div className="mt-2 flex items-center justify-between gap-1 border-t border-black/5 pt-1.5">
                    <button
                      type="button"
                      disabled={isBusy || idx === 0}
                      onClick={() => moveRoomTier(idx, -1)}
                      className="rounded border border-slate-300 bg-white p-1 text-slate-600 hover:bg-slate-100 cursor-pointer disabled:opacity-30"
                      title="Ưu tiên sớm hơn"
                    >
                      <ArrowLeft className="h-3 w-3" />
                    </button>
                    <button
                      type="button"
                      disabled={isBusy || idx === roomTierOrder.length - 1}
                      onClick={() => moveRoomTier(idx, 1)}
                      className="rounded border border-slate-300 bg-white p-1 text-slate-600 hover:bg-slate-100 cursor-pointer disabled:opacity-30"
                      title="Ưu tiên muộn hơn"
                    >
                      <ArrowRight className="h-3 w-3" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* 3. THANH THỰC THI & TIẾN ĐỘ REAL-TIME */}
      <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2.5">
            {!isBusy ? (
              <button
                type="button"
                disabled={previewPhotos.length === 0}
                onClick={handleApplyToAgoda}
                className="inline-flex items-center gap-2 rounded-xl bg-emerald-600 px-5 py-2.5 text-sm font-bold text-white shadow-sm hover:bg-emerald-700 cursor-pointer disabled:opacity-50"
              >
                <Rocket className="h-4 w-4" />
                🚀 2. Tự động Sắp xếp{' '}
                {activeSection
                  ? `"${activeSection.sectionTitle}"`
                  : 'lên Agoda Extranet'}{' '}
                ({previewPhotos.length} ảnh)
              </button>
            ) : (
              <button
                type="button"
                onClick={handleStop}
                className="inline-flex items-center gap-2 rounded-xl bg-rose-600 px-5 py-2.5 text-sm font-bold text-white shadow-sm hover:bg-rose-700 cursor-pointer"
              >
                <Square className="h-4 w-4 fill-current" />
                ⏹ Dừng an toàn
              </button>
            )}

            {previewPhotos.length > 0 && (
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <span className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 font-semibold text-slate-700">
                  Khung này: {previewPhotos.length} ảnh • Cần đổi: {movedCount}{' '}
                  ảnh
                </span>
                {sorterState.auditTotalCount > 0 && (
                  <span
                    className={`rounded-lg border px-2.5 py-1 font-semibold ${
                      sorterState.exactMatchesCount ===
                        sorterState.auditTotalCount &&
                      sorterState.mainPhotoExactMatch
                        ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
                        : 'border-amber-200 bg-amber-50 text-amber-900'
                    }`}
                  >
                    🎯 Đối chiếu Agoda: Khớp {sorterState.exactMatchesCount}/
                    {sorterState.auditTotalCount} (Ảnh #1:{' '}
                    {sorterState.mainPhotoExactMatch ? 'CÓ ✅' : 'KHÔNG ❌'})
                  </span>
                )}
                {sorterState.cacheHitsCount + sorterState.cacheMissesCount > 0 && (
                  <span className="rounded-lg border border-teal-200 bg-teal-50 px-2.5 py-1 font-semibold text-teal-900">
                    💾 Cache: {sorterState.cacheHitsCount} dùng lại •{' '}
                    {sorterState.cacheMissesCount} mới
                  </span>
                )}
                {sorterState.skippedTailCount > 0 && (
                  <span className="rounded-lg border border-sky-200 bg-sky-50 px-2.5 py-1 font-semibold text-sky-900">
                    ⚡ Bỏ qua {sorterState.skippedTailCount} ảnh cuối
                  </span>
                )}
                {typeof sorterState.elapsedMs === 'number' &&
                  sorterState.elapsedMs > 0 && (
                    <span className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 font-mono font-bold text-slate-700">
                      ⏱️ {(sorterState.elapsedMs / 1000).toFixed(1)}s
                    </span>
                  )}
                {sorterState.modelsUsed.length > 0 && (
                  <span className="rounded-lg border border-indigo-200 bg-indigo-50 px-2.5 py-1 font-semibold text-indigo-800">
                    AI: {sorterState.modelsUsed.join(', ')}
                  </span>
                )}
                {sorterState.applyMethod !== 'none' && (
                  <span className="rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 py-1 font-bold text-emerald-800">
                    {sorterState.applyMethod === 'api_replay'
                      ? '⚡ Tầng A: API Replay'
                      : sorterState.applyMethod === 'main_photo_only'
                        ? '⭐ Cập nhật Ảnh chính (#1)'
                        : '🖱️ Tầng B: Kéo thả cảm biến'}
                  </span>
                )}
              </div>
            )}
          </div>
        </div>

        {(sorterState.aiSortLocked || sorterState.applyWarning) && (
          <div className="flex items-start gap-2.5 rounded-xl border border-amber-300 bg-amber-50 p-3.5 text-xs text-amber-950">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
            <div className="space-y-1">
              <p className="font-bold">
                {sorterState.applyWarning || sorterState.step}
              </p>
              <p className="text-[11px] text-amber-900">
                Xác minh thực tế trên DOM: Ảnh chính (#1) ={' '}
                <b>
                  {sorterState.mainPhotoUpdated
                    ? '✅ Đã cập nhật'
                    : '⚠️ Chưa xác nhận đổi'}
                </b>{' '}
                • Số vị trí dịch chuyển được trên DOM ={' '}
                <b>
                  {sorterState.movedSuccessCount}/{sorterState.totalMovesNeeded}
                </b>
                {sorterState.warningModalDismissed && (
                  <>
                    {' '}
                    • Modal cảnh báo: <b>✅ Đã tự đóng</b>
                  </>
                )}
                {sorterState.dragProtocolUsed && (
                  <>
                    {' '}
                    • Giao thức kéo:{' '}
                    <b>{sorterState.dragProtocolUsed.toUpperCase()}</b>
                  </>
                )}
              </p>
            </div>
          </div>
        )}

        {/* Status + Progress */}
        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="font-semibold text-slate-800">
              {sorterState.status === 'completed' &&
                !sorterState.aiSortLocked &&
                !sorterState.applyWarning && (
                  <CheckCircle2 className="mr-1 inline h-4 w-4 text-emerald-600" />
                )}
              {sorterState.step}
            </span>
            <span className="font-mono font-bold text-slate-600">
              {progressPct}%
            </span>
          </div>
          <div className="h-2.5 w-full overflow-hidden rounded-full bg-slate-100">
            <div
              className={`h-full transition-all duration-300 ${
                sorterState.status === 'completed'
                  ? sorterState.aiSortLocked || sorterState.applyWarning
                    ? 'bg-amber-500'
                    : 'bg-emerald-500'
                  : sorterState.status === 'error'
                    ? 'bg-rose-500'
                    : 'bg-rose-600'
              }`}
              style={{ width: `${progressPct}%` }}
            />
          </div>
        </div>

        {/* Log console */}
        {sorterState.logs.length > 0 && (
          <div className="rounded-xl border border-slate-200 bg-slate-900 p-3 text-slate-200">
            <div className="mb-1.5 flex items-center gap-1.5 text-[11px] font-bold text-slate-400">
              <Terminal className="h-3.5 w-3.5" />
              Nhật ký thực thi thời gian thực
            </div>
            <div className="max-h-36 space-y-0.5 overflow-y-auto font-mono text-[11px]">
              {sorterState.logs.slice(0, 40).map((log, i) => (
                <div
                  key={`${log.timestamp}_${i}`}
                  className={
                    log.level === 'error'
                      ? 'text-rose-400'
                      : log.level === 'warn'
                        ? 'text-amber-300'
                        : log.level === 'success'
                          ? 'text-emerald-300'
                          : 'text-slate-300'
                  }
                >
                  [{log.timestamp}] {log.message}
                </div>
              ))}
            </div>
          </div>
        )}
      </section>

      {/* 4. LƯỚI XEM TRƯỚC & TINH CHỈNH THỦ CÔNG TRƯỚC KHI ÁP DỤNG */}
      {previewPhotos.length > 0 && (
        <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3">
            <div>
              <h3 className="text-sm font-bold text-slate-900">
                🖼️ Xem trước Thứ tự Mới —{' '}
                {activeSection?.sectionTitle || 'Ảnh cơ sở lưu trú'} (
                {previewPhotos.length} ảnh — kéo thả thẻ để tinh chỉnh vị trí)
              </h3>
              <p className="text-xs text-slate-500">
                Thẻ đầu tiên (#1) trong khung này sẽ tự động là <b>⭐ Ảnh chính</b>{' '}
                trên Agoda Extranet.
              </p>
            </div>

            <div className="flex flex-wrap gap-1.5 text-[11px]">
              <button
                type="button"
                onClick={() =>
                  isRoomSection
                    ? setFilterRoomTier('all')
                    : setFilterTier('all')
                }
                className={`rounded-full border px-2.5 py-1 font-semibold cursor-pointer ${
                  (isRoomSection ? filterRoomTier : filterTier) === 'all'
                    ? 'border-slate-900 bg-slate-900 text-white'
                    : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100'
                }`}
              >
                Tất cả ({previewPhotos.length})
              </button>
              {!isRoomSection
                ? tierOrder.map((tKey) => (
                    <button
                      key={tKey}
                      type="button"
                      onClick={() => setFilterTier(tKey)}
                      className={`rounded-full border px-2.5 py-1 font-semibold cursor-pointer ${
                        filterTier === tKey
                          ? 'border-rose-600 bg-rose-600 text-white'
                          : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                      }`}
                    >
                      {TIER_META[tKey].shortLabelVi} ({tierCounts[tKey] || 0})
                    </button>
                  ))
                : roomTierOrder.map((rtKey) => (
                    <button
                      key={rtKey}
                      type="button"
                      onClick={() => setFilterRoomTier(rtKey)}
                      className={`rounded-full border px-2.5 py-1 font-semibold cursor-pointer ${
                        filterRoomTier === rtKey
                          ? 'border-rose-600 bg-rose-600 text-white'
                          : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                      }`}
                    >
                      {ROOM_TIER_META[rtKey].shortLabelVi} (
                      {roomTierCounts[rtKey] || 0})
                    </button>
                  ))}
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
            {visiblePhotos.slice(0, visiblePhotoCount).map((photo) => {
              const roomMeta =
                ROOM_TIER_META[photo.roomTier || 'room_4_bathroom_other'];
              const meta = isRoomSection ? roomMeta : TIER_META[photo.tier];
              const isNewMain = photo.targetIndex === 0;
              const movedDiff = photo.currentIndex - photo.targetIndex;
              const imgSrc = fallbackThumbIds[photo.id]
                ? getAgodaThumbProxyUrl(photo.thumbUrl)
                : photo.thumbUrl;

              return (
                <div
                  key={photo.id}
                  draggable={!isBusy}
                  onDragStart={() => setDraggedPhotoId(photo.id)}
                  onDragOver={(e) => {
                    e.preventDefault();
                    setDragOverPhotoId(photo.id);
                  }}
                  onDragLeave={() => {
                    if (dragOverPhotoId === photo.id) setDragOverPhotoId(null);
                  }}
                  onDrop={() => handleDropPhotoOnTarget(photo.id)}
                  onDragEnd={() => {
                    setDraggedPhotoId(null);
                    setDragOverPhotoId(null);
                  }}
                  className={`flex flex-col overflow-hidden rounded-xl border transition ${
                    isNewMain
                      ? 'border-amber-400 bg-amber-50/40 ring-2 ring-amber-300/70 shadow-sm'
                      : dragOverPhotoId === photo.id
                        ? 'border-rose-500 ring-2 ring-rose-300 bg-rose-50/30'
                        : 'border-slate-200 bg-white hover:border-slate-300'
                  }`}
                >
                  <div className="relative aspect-[16/10] bg-slate-100">
                    <img
                      src={imgSrc}
                      alt={`Agoda #${photo.targetIndex + 1}`}
                      referrerPolicy="no-referrer"
                      loading="lazy"
                      decoding="async"
                      onError={() => {
                        if (!fallbackThumbIds[photo.id]) {
                          setFallbackThumbIds((prev) => ({
                            ...prev,
                            [photo.id]: true,
                          }));
                        }
                      }}
                      className="h-full w-full object-cover select-none"
                    />

                    {/* Góc trái trên: So sánh thứ tự cũ -> mới */}
                    <div className="absolute top-1.5 left-1.5 flex items-center gap-1 rounded-md bg-slate-900/85 px-2 py-0.5 font-mono text-[10px] font-bold text-white shadow-xs">
                      <span>Cũ #{photo.currentIndex + 1}</span>
                      <span>→</span>
                      <span className={movedDiff !== 0 ? 'text-emerald-300' : ''}>
                        Mới #{photo.targetIndex + 1}
                      </span>
                    </div>

                    {isNewMain && (
                      <div className="absolute top-1.5 right-1.5 inline-flex items-center gap-1 rounded-md bg-amber-400 px-2 py-0.5 text-[10px] font-extrabold text-amber-950 shadow-xs">
                        <Star className="h-3 w-3 fill-current" />
                        Ảnh chính (#1)
                      </div>
                    )}

                    {photo.isNightShot && (
                      <div className="absolute right-1.5 bottom-1.5 rounded bg-indigo-900/85 px-1.5 py-0.5 text-[10px] font-semibold text-indigo-100">
                        🌙 Ban đêm
                      </div>
                    )}
                  </div>

                  <div className="flex flex-1 flex-col justify-between space-y-2 p-2.5 text-[11px]">
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between gap-1">
                        <span
                          className={`inline-block truncate rounded border px-1.5 py-0.5 text-[10px] font-bold ${meta.badgeClass}`}
                        >
                          {meta.shortLabelVi}
                        </span>
                        <span className="font-mono text-[10px] text-slate-400">
                          s={photo.subScore}
                        </span>
                      </div>

                      {photo.aiReason && (
                        <p className="line-clamp-1 text-[10px] text-slate-500">
                          {photo.aiReason}
                        </p>
                      )}
                    </div>

                    <div className="space-y-1.5 border-t border-slate-100 pt-1.5">
                      {!isRoomSection ? (
                        <select
                          disabled={isBusy}
                          value={photo.tier}
                          onChange={(e) =>
                            handleChangePhotoTier(
                              photo.id,
                              e.target.value as AgodaPhotoTierKey,
                            )
                          }
                          className="w-full rounded-lg border border-slate-300 bg-slate-50 px-2 py-1 text-[11px] font-medium text-slate-800"
                        >
                          {DEFAULT_TIER_ORDER.map((tKey) => (
                            <option key={tKey} value={tKey}>
                              {TIER_META[tKey].shortLabelVi}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <select
                          disabled={isBusy}
                          value={photo.roomTier || 'room_4_bathroom_other'}
                          onChange={(e) =>
                            handleChangeRoomPhotoTier(
                              photo.id,
                              e.target.value as AgodaRoomTierKey,
                            )
                          }
                          className="w-full rounded-lg border border-slate-300 bg-slate-50 px-2 py-1 text-[11px] font-medium text-slate-800"
                        >
                          {DEFAULT_ROOM_TIER_ORDER.map((rtKey) => (
                            <option key={rtKey} value={rtKey}>
                              {ROOM_TIER_META[rtKey].shortLabelVi}
                            </option>
                          ))}
                        </select>
                      )}

                      {!isNewMain && (
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => handlePinAsMainPhoto(photo.id)}
                          className="flex w-full items-center justify-center gap-1 rounded-lg border border-amber-300 bg-amber-50 px-2 py-1 text-[10px] font-bold text-amber-900 hover:bg-amber-100 cursor-pointer disabled:opacity-50"
                        >
                          <Star className="h-3 w-3" />
                          ⭐ Đặt làm Ảnh chính (#1)
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
          <ListPaginationBar
            shownCount={visiblePhotoCount}
            totalCount={visiblePhotos.length}
            step={60}
            itemLabel="ảnh Agoda"
            onShowMore={() => setVisiblePhotoCount((c) => c + 60)}
            onShowAll={() => setVisiblePhotoCount(visiblePhotos.length)}
            onCollapse={() => setVisiblePhotoCount(60)}
          />
        </section>
      )}
      </div>

      {/* TAB 2: Kiểm tra Ga Giường Nhăn (Ảnh trong Phòng) */}
      <div className={activeToolTab === 'bedding_audit' ? 'block space-y-5' : 'hidden'}>
        <AgodaBeddingAuditorPanel
          agodaUrl={agodaUrl}
          onAgodaUrlChange={handleUrlInputChange}
          cdp={cdp}
          cdpUrl={cdpUrl}
          selectedTabId={selectedTabId}
          geminiApiKey={geminiApiKey}
          onGeminiApiKeyChange={setGeminiApiKey}
          launchingChrome={launchingChrome}
          checkingCdp={checkingCdp}
          onLaunchChrome={handleLaunchChrome}
          onCheckCdp={handleCheckCdp}
          onCaptureActiveAgodaTab={handleCaptureActiveAgodaTab}
          onNotify={onNotify}
          onGoToGoogleFlow={onGoToGoogleFlow}
        />
      </div>

      <GeminiKeyPoolModal
        open={showKeyPoolModal}
        onClose={() => setShowKeyPoolModal(false)}
        overrideApiKey={geminiApiKey}
        onOverrideApiKeyChange={setGeminiApiKey}
        onPoolUpdated={(st) => setPoolBanner(st.telemetry.summaryBanner)}
        onNotify={onNotify}
      />
    </div>
  );
};
