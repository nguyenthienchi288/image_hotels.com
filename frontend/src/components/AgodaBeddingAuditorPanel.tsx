import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  BedDouble,
  Check,
  CheckSquare,
  Chrome,
  Copy,
  Download,
  FolderOpen,
  KeyRound,
  Loader2,
  Pin,
  RefreshCw,
  Rocket,
  RotateCcw,
  Search,
  Square,
  Terminal,
  X,
  ZoomIn,
} from 'lucide-react';
import {
  createAgodaSorterSocket,
  exportBeddingAuditDual,
  exportWrinkledPhotos,
  getAgodaThumbProxyUrl,
  getBeddingAuditStatus,
  getGeminiConfig,
  markBeddingPhotoAsPass,
  openBeddingExportFolder,
  selectWrinkledOnAgoda,
  startBeddingAuditScan,
  stopBeddingAuditJob,
} from '../services/api';
import { useActiveFolder } from '../context/ActiveFolderContext';
import { FolderDualActionBar } from './common/FolderDualActionBar';
import {
  AgodaCdpStatus,
  BeddingAuditMode,
  BeddingAuditPhotoItem,
  BeddingAuditState,
  BeddingDefectZone,
  ExportWrinkledResponse,
  FolderOutputMode,
  ToastMessage,
} from '../types';
import { GeminiKeyPoolModal } from './GeminiKeyPoolModal';
import { ListPaginationBar } from './ListPaginationBar';
import { BentoStatTile, stripEmojis } from './bento/BentoPrimitives';

interface AgodaBeddingAuditorPanelProps {
  agodaUrl: string;
  onAgodaUrlChange: (nextUrl: string) => void;
  cdp: AgodaCdpStatus;
  cdpUrl: string;
  selectedTabId: string;
  geminiApiKey: string;
  onGeminiApiKeyChange: (nextKey: string) => void;
  launchingChrome: boolean;
  checkingCdp: boolean;
  restartingChrome?: boolean;
  onLaunchChrome: () => void;
  onCheckCdp: () => void;
  onRestartChrome?: () => void;
  onCaptureActiveAgodaTab: () => void;
  onNotify: (type: ToastMessage['type'], text: string) => void;
  onGoToGoogleFlow?: (folderPath: string) => void;
}

type BeddingFilterKey =
  | 'all_unflat'
  | 'fail_wrinkled'
  | 'warn_wavy'
  | 'pass_flat'
  | 'not_bedroom';

const ZONE_LABELS_VI: Record<BeddingDefectZone, string> = {
  sheet: 'Ga giường',
  duvet: 'Chăn phủ',
  pillow: 'Gối',
  edge: 'Mép giường',
};

const DEFAULT_AUDIT_STATE: BeddingAuditState = {
  jobId: '',
  status: 'idle',
  auditMode: 'balanced_6keys',
  agodaUrl: '',
  propertyId: '',
  hotelTitle: '',
  step: 'Sẵn sàng quét các Hạng phòng trên Agoda để kiểm tra độ phẳng ga giường.',
  loadBalanceBanner: '',
  offlineFallbackCount: 0,
  totalRoomSections: 0,
  totalPhotos: 0,
  auditedPhotos: 0,
  progressPct: 0,
  failCount: 0,
  warnCount: 0,
  passCount: 0,
  notBedroomCount: 0,
  errorCount: 0,
  modelsUsed: [],
  roomSections: [],
  items: [],
  logs: [],
  startedAt: 0,
};

export const AgodaBeddingAuditorPanel: React.FC<
  AgodaBeddingAuditorPanelProps
> = ({
  agodaUrl,
  onAgodaUrlChange,
  cdp,
  cdpUrl,
  selectedTabId,
  geminiApiKey,
  onGeminiApiKeyChange,
  launchingChrome,
  checkingCdp,
  restartingChrome,
  onLaunchChrome,
  onCheckCdp,
  onRestartChrome,
  onCaptureActiveAgodaTab,
  onNotify,
  onGoToGoogleFlow,
}) => {
  const [auditState, setAuditState] =
    useState<BeddingAuditState>(DEFAULT_AUDIT_STATE);
  const [auditMode, setAuditMode] =
    useState<BeddingAuditMode>('balanced_6keys');
  const [showKeyPoolModal, setShowKeyPoolModal] = useState(false);
  const [poolBanner, setPoolBanner] = useState('');
  const [logsExpanded, setLogsExpanded] = useState(true);

  const [activeFilter, setActiveFilter] =
    useState<BeddingFilterKey>('all_unflat');
  const [selectedRoomId, setSelectedRoomId] = useState<string>('ALL');
  const [visibleCount, setVisibleCount] = useState(60);

  const [selectedPhotoIds, setSelectedPhotoIds] = useState<string[]>([]);
  const lastAutoSelectedJobRef = useRef<string>('');

  const [selectingOnAgoda, setSelectingOnAgoda] = useState(false);
  const [markingPassId, setMarkingPassId] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  const [exportResult, setExportResult] =
    useState<ExportWrinkledResponse | null>(null);
  const [copiedPath, setCopiedPath] = useState(false);
  const { activeRootFolderPath, refreshFolderInfo, refreshSnapshots } =
    useActiveFolder();
  const [dualBusy, setDualBusy] = useState<FolderOutputMode | null>(null);
  const [lastSnapshotId, setLastSnapshotId] = useState<string | null>(null);
  const [lastDualStatus, setLastDualStatus] = useState<string | null>(null);

  const [fallbackThumbIds, setFallbackThumbIds] = useState<
    Record<string, boolean>
  >({});
  const [fallbackModalUrl, setFallbackModalUrl] = useState(false);
  const [inspectIdx, setInspectIdx] = useState<number | null>(null);
  const [zoomPct, setZoomPct] = useState<100 | 150 | 225 | 300>(150);

  useEffect(() => {
    getGeminiConfig()
      .then((cfg) => {
        if (cfg.loadBalanceBanner) setPoolBanner(cfg.loadBalanceBanner);
      })
      .catch(() => undefined);

    getBeddingAuditStatus()
      .then((st) => {
        setAuditState(st);
      })
      .catch(() => undefined);

    const socket = createAgodaSorterSocket();

    socket.on('agoda-sorter:bedding-sync', (st: BeddingAuditState) => {
      if (st) setAuditState(st);
    });

    socket.on('agoda-sorter:bedding-state', (st: BeddingAuditState) => {
      if (st) setAuditState(st);
    });

    socket.on(
      'agoda-sorter:bedding-log',
      (entry: BeddingAuditState['logs'][number]) => {
        if (!entry) return;
        setAuditState((prev) => ({
          ...prev,
          logs: [...prev.logs.slice(-249), entry],
        }));
      },
    );

    return () => {
      socket.disconnect();
    };
  }, []);

  // Auto-select fail_wrinkled + warn_wavy items once when a scan completes cleanly
  useEffect(() => {
    if (
      auditState.status === 'ready' &&
      auditState.jobId &&
      auditState.jobId !== lastAutoSelectedJobRef.current
    ) {
      lastAutoSelectedJobRef.current = auditState.jobId;
      const failIds = auditState.items
        .filter((it) => it.status === 'fail_wrinkled')
        .map((it) => it.id);
      const fallbackWarn =
        failIds.length > 0
          ? failIds
          : auditState.items
              .filter((it) => it.status === 'warn_wavy')
              .map((it) => it.id);
      setSelectedPhotoIds(fallbackWarn);
      setExportResult(null);
      setFallbackThumbIds({});
    }
  }, [auditState.status, auditState.jobId, auditState.items]);

  useEffect(() => {
    setVisibleCount(60);
  }, [activeFilter, selectedRoomId, auditState.jobId]);

  const isBusy =
    auditState.status === 'scanning' ||
    auditState.status === 'auditing' ||
    auditState.status === 'selecting' ||
    auditState.status === 'exporting' ||
    selectingOnAgoda ||
    exporting;

  const selectedSet = useMemo(
    () => new Set(selectedPhotoIds),
    [selectedPhotoIds],
  );

  const filteredItems = useMemo(() => {
    return auditState.items.filter((it) => {
      if (selectedRoomId !== 'ALL' && it.roomSectionId !== selectedRoomId) {
        return false;
      }
      if (activeFilter === 'all_unflat') {
        return it.status === 'fail_wrinkled' || it.status === 'warn_wavy';
      }
      if (activeFilter === 'fail_wrinkled') {
        return it.status === 'fail_wrinkled';
      }
      if (activeFilter === 'warn_wavy') {
        return it.status === 'warn_wavy';
      }
      if (activeFilter === 'pass_flat') {
        return it.status === 'pass_flat';
      }
      return it.status === 'not_bedroom' || it.status === 'error';
    });
  }, [auditState.items, activeFilter, selectedRoomId]);

  const unflatCount = auditState.failCount + auditState.warnCount;
  const otherOrErrCount = auditState.notBedroomCount + auditState.errorCount;

  // Keyboard navigation in high-res inspect modal
  useEffect(() => {
    if (inspectIdx === null) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setInspectIdx(null);
      } else if (e.key === 'ArrowLeft' && filteredItems.length > 0) {
        setFallbackModalUrl(false);
        setInspectIdx(
          (prev) =>
            ((prev ?? 0) - 1 + filteredItems.length) % filteredItems.length,
        );
      } else if (e.key === 'ArrowRight' && filteredItems.length > 0) {
        setFallbackModalUrl(false);
        setInspectIdx((prev) => ((prev ?? 0) + 1) % filteredItems.length);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [inspectIdx, filteredItems.length]);

  const inspectItem: BeddingAuditPhotoItem | null =
    inspectIdx !== null ? filteredItems[inspectIdx] || null : null;

  const handleStartScan = async () => {
    setExportResult(null);
    setInspectIdx(null);
    setSelectedRoomId('ALL');
    setActiveFilter('all_unflat');
    setSelectedPhotoIds([]);
    try {
      const next = await startBeddingAuditScan({
        agodaUrl: agodaUrl.trim() || undefined,
        cdpUrl,
        targetTabId: selectedTabId || undefined,
        geminiApiKey: geminiApiKey.trim() || undefined,
        auditMode,
      });
      setAuditState(next);
    } catch (err) {
      onNotify(
        'error',
        err instanceof Error
          ? err.message
          : 'Không bắt đầu được Kiểm tra Ga Giường Agoda.',
      );
    }
  };

  const handleStop = async () => {
    try {
      const st = await stopBeddingAuditJob();
      setAuditState(st);
      onNotify('info', 'Đã gửi lệnh dừng Kiểm tra Ga Giường.');
    } catch (err) {
      onNotify(
        'error',
        err instanceof Error ? err.message : 'Không dừng được tiến trình.',
      );
    }
  };

  const toggleSelectPhoto = (id: string) => {
    setSelectedPhotoIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
    );
  };

  const selectByMode = (mode: 'fail_only' | 'all_unflat' | 'none') => {
    if (mode === 'none') {
      setSelectedPhotoIds([]);
      return;
    }
    const scoped =
      selectedRoomId === 'ALL'
        ? auditState.items
        : auditState.items.filter((i) => i.roomSectionId === selectedRoomId);
    const ids = scoped
      .filter((it) =>
        mode === 'fail_only'
          ? it.status === 'fail_wrinkled'
          : it.status === 'fail_wrinkled' || it.status === 'warn_wavy',
      )
      .map((it) => it.id);
    setSelectedPhotoIds(ids);
  };

  const handleSelectOnAgoda = async () => {
    if (selectedPhotoIds.length === 0) {
      onNotify(
        'warning',
        'Hãy tích chọn ít nhất 1 ảnh ga nhăn để đánh dấu trên Agoda.',
      );
      return;
    }
    setSelectingOnAgoda(true);
    try {
      const res = await selectWrinkledOnAgoda({
        agodaUrl: agodaUrl.trim() || auditState.agodaUrl || undefined,
        cdpUrl,
        targetTabId: selectedTabId || undefined,
        photoIds: selectedPhotoIds,
      });
      if (res.rolledBack) {
        onNotify('warning', res.message);
      } else if (!res.ok) {
        onNotify('warning', res.message);
      } else {
        onNotify('success', res.message);
      }
    } catch (err) {
      onNotify(
        'error',
        err instanceof Error
          ? err.message
          : 'Không tích chọn được ảnh lỗi trên Agoda.',
      );
    } finally {
      setSelectingOnAgoda(false);
    }
  };

  const handleMarkAsPass = async (item: BeddingAuditPhotoItem) => {
    setMarkingPassId(item.id);
    try {
      const nextState = await markBeddingPhotoAsPass(item.id);
      setAuditState(nextState);
      setSelectedPhotoIds((prev) => prev.filter((id) => id !== item.id));
      if (inspectIdx !== null) {
        const nextLen = filteredItems.length - 1;
        if (nextLen <= 0) {
          setInspectIdx(null);
        } else if (inspectIdx >= nextLen) {
          setInspectIdx(nextLen - 1);
        }
      }
      onNotify(
        'success',
        `Đã đánh dấu Đạt chuẩn phẳng cho ${item.roomBaseName} • Ảnh #${item.indexInRoom}.`,
      );
    } catch (err) {
      onNotify(
        'error',
        err instanceof Error
          ? err.message
          : 'Không đánh dấu Đạt chuẩn được cho ảnh này.',
      );
    } finally {
      setMarkingPassId(null);
    }
  };

  const handleExportWrinkled = async () => {
    if (selectedPhotoIds.length === 0) {
      onNotify('warning', 'Hãy chọn ít nhất 1 ảnh ga nhăn để xuất thư mục.');
      return;
    }
    setExporting(true);
    try {
      const res = await exportWrinkledPhotos({
        propertyId: auditState.propertyId || undefined,
        photoIds: selectedPhotoIds,
      });
      setExportResult(res);
      onNotify('success', res.message);
    } catch (err) {
      onNotify(
        'error',
        err instanceof Error
          ? err.message
          : 'Không xuất được thư mục ảnh ga nhăn.',
      );
    } finally {
      setExporting(false);
    }
  };

  const handleCopyExportPath = async () => {
    if (!exportResult?.outputDir) return;
    try {
      await navigator.clipboard.writeText(exportResult.outputDir);
      setCopiedPath(true);
      onNotify('success', 'Đã copy đường dẫn thư mục ảnh cần làm phẳng!');
      setTimeout(() => setCopiedPath(false), 1800);
    } catch {
      onNotify('error', 'Không copy được vào clipboard.');
    }
  };

  const handleOpenFolder = async () => {
    try {
      await openBeddingExportFolder(exportResult?.outputDir);
    } catch (err) {
      onNotify(
        'error',
        err instanceof Error ? err.message : 'Không mở được thư mục.',
      );
    }
  };

  const renderSeverityBadge = (item: BeddingAuditPhotoItem) => {
    if (item.status === 'fail_wrinkled') {
      return (
        <span className="inline-flex items-center gap-1 rounded-lg border border-rose-300 bg-rose-100 px-2.5 py-0.5 text-[12px] font-bold text-rose-800">
          Nhăn rõ • {item.flatnessScore}/100
        </span>
      );
    }
    if (item.status === 'warn_wavy') {
      return (
        <span className="inline-flex items-center gap-1 rounded-lg border border-amber-300 bg-amber-100 px-2.5 py-0.5 text-[12px] font-bold text-amber-900">
          Hơi gợn sóng • {item.flatnessScore}/100
        </span>
      );
    }
    if (item.status === 'pass_flat') {
      return (
        <span className="inline-flex items-center gap-1 rounded-lg border border-emerald-300 bg-emerald-100 px-2.5 py-0.5 text-[12px] font-bold text-emerald-800">
          Đạt chuẩn phẳng • {item.flatnessScore}/100
        </span>
      );
    }
    if (item.status === 'not_bedroom') {
      return (
        <span className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-slate-100 px-2.5 py-0.5 text-[12px] font-semibold text-slate-600">
          Ảnh khác (không có giường)
        </span>
      );
    }
    return (
      <span className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-slate-100 px-2.5 py-0.5 text-[12px] font-semibold text-slate-600">
        Chưa đọc được ảnh
      </span>
    );
  };

  return (
    <div className="min-w-0 max-w-full space-y-6">
      {/* 1. THANH ĐIỀU KHIỂN QUÉT HẠNG PHÒNG (12-COL BENTO) */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <section className="bento-card flex flex-col justify-between gap-5 lg:col-span-8">
          <div className="space-y-4">
            <div>
              <h2 className="flex items-center gap-2.5 text-xl font-bold tracking-tight text-slate-900">
                <BedDouble className="h-5 w-5 shrink-0 text-blue-600" />
                <span>
                  Kiểm tra Ga Giường Nhăn &amp; Gợn Sóng (Riêng các Hạng phòng
                  trên Agoda)
                </span>
              </h2>
              <p className="mt-1 text-[15px] text-slate-500">
                Tự động bỏ qua khối Ảnh cơ sở lưu trú, tải nét cao (960px •
                Q84) từng hạng phòng để soi ga giường, chăn phủ, gối &amp; chống
                báo lỗi giả do nắng rèm hay sọc vải.
              </p>
            </div>

            <div>
              <label className="mb-2 block text-[15px] font-bold text-slate-800">
                Link trang ảnh Agoda Extranet
              </label>
              <input
                type="url"
                value={agodaUrl}
                disabled={isBusy}
                onChange={(e) => onAgodaUrlChange(e.target.value)}
                placeholder="Dán link trang ảnh Agoda Extranet (VD: https://portal.agoda.com/vi-vn/app/setting/photos/99795917)"
                className="bento-input w-full h-14 font-mono text-base"
              />
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <button
                type="button"
                disabled={isBusy}
                onClick={handleStartScan}
                className="bento-btn-primary cursor-pointer"
              >
                {auditState.status === 'scanning' ||
                auditState.status === 'auditing' ? (
                  <Loader2 className="h-5 w-5 animate-spin" />
                ) : (
                  <Search className="h-5 w-5" />
                )}
                Quét &amp; Kiểm tra độ phẳng toàn bộ Phòng ngủ
              </button>

              {isBusy && (
                <button
                  type="button"
                  onClick={handleStop}
                  className="inline-flex h-14 items-center gap-2 rounded-2xl bg-rose-600 px-5 text-base font-bold text-white hover:bg-rose-700 cursor-pointer"
                >
                  <Square className="h-4 w-4 fill-current" />
                  Dừng
                </button>
              )}

              <button
                type="button"
                disabled={!cdp.connected || isBusy}
                onClick={onCaptureActiveAgodaTab}
                className="bento-btn-secondary h-14 px-4 text-[15px] cursor-pointer"
              >
                <Pin className="h-4 w-4 text-blue-600" />
                Lấy link tab Agoda đang mở
              </button>

              <button
                type="button"
                onClick={() => setShowKeyPoolModal(true)}
                className="bento-btn-secondary h-14 px-4 text-[15px] cursor-pointer"
                title="Quản lý Pool 6 API Keys & theo dõi Ma trận Cân bằng tải"
              >
                <KeyRound className="h-4 w-4 text-indigo-600" />
                {auditState.loadBalanceBanner || poolBanner
                  ? stripEmojis(auditState.loadBalanceBanner || poolBanner)
                  : 'Quản lý 6 API Keys'}
              </button>
            </div>
          </div>

          {/* 3 Chế độ quét & Cân bằng tải 48 Ngăn */}
          <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-2xl border border-slate-200 bg-slate-50/80 p-3 text-[14px]">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-bold text-slate-700 mr-1">Chế độ AI:</span>
              {(
                [
                  {
                    id: 'balanced_6keys',
                    label: 'Cân bằng 6 Keys (Mặc định)',
                    desc: 'Ma trận 48 ô + Cứu hộ Offline',
                  },
                  {
                    id: 'hybrid_saver',
                    label: 'Hybrid Siêu Tiết Kiệm',
                    desc: 'SigLIP lọc phòng 0 token trước',
                  },
                  {
                    id: 'offline_only',
                    label: '100% Offline 0 Token',
                    desc: 'Local SigLIP + DoG không tốn Quota',
                  },
                ] as const
              ).map((opt) => {
                const active = auditMode === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    disabled={isBusy}
                    onClick={() => setAuditMode(opt.id)}
                    title={opt.desc}
                    className={`rounded-xl border px-3.5 py-2 text-[14px] font-bold transition cursor-pointer disabled:opacity-50 ${
                      active
                        ? 'border-blue-600 bg-blue-600 text-white shadow-xs'
                        : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-100'
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
            {(auditState.offlineFallbackCount ?? 0) > 0 && (
              <span className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-1 text-[13px] font-bold text-amber-800">
                Đã cứu hộ Offline: {auditState.offlineFallbackCount} ảnh
              </span>
            )}
          </div>
        </section>

        <section className="bento-card flex flex-col justify-between gap-4 lg:col-span-4">
          <div className="space-y-3">
            <div className="text-[13px] font-bold uppercase tracking-wider text-slate-400">
              Kết nối Chrome &amp; Tổng quan
            </div>
            <div className="grid grid-cols-2 gap-3">
              <BentoStatTile
                label="Lỗi nhăn / gợn"
                value={unflatCount}
                tone={unflatCount > 0 ? 'rose' : 'slate'}
              />
              <BentoStatTile
                label="Đạt chuẩn phẳng"
                value={auditState.passCount}
                tone="emerald"
              />
            </div>
            <div
              className={`flex w-full items-start gap-2.5 rounded-2xl border px-3.5 py-2.5 text-[13.5px] font-semibold leading-snug ${
                cdp.connected
                  ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                  : cdp.isGhostProcess ||
                      cdp.reason === 'hidden_or_headless_process'
                    ? 'border-rose-200 bg-rose-50 text-rose-800'
                    : 'border-amber-200 bg-amber-50 text-amber-900'
              }`}
            >
              <Chrome className="mt-0.5 h-4 w-4 shrink-0" />
              <span className="min-w-0 flex-1 whitespace-normal break-words">
                {cdp.connected
                  ? `Chrome cổng ${cdp.port || 9222} sẵn sàng (${cdp.agodaTabs.length} tab Agoda)`
                  : stripEmojis(cdp.message || '') ||
                    'Chưa kết nối Chrome làm việc'}
              </span>
            </div>

            <button
              type="button"
              disabled={launchingChrome || restartingChrome || isBusy}
              onClick={onLaunchChrome}
              className="bento-btn-dark h-11 w-full px-3 text-[14px] cursor-pointer disabled:opacity-50"
            >
              {launchingChrome ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Chrome className="h-4 w-4" />
              )}
              Mở Chrome
            </button>

            <div className={onRestartChrome ? 'grid grid-cols-2 gap-2' : ''}>
              <button
                type="button"
                disabled={checkingCdp || restartingChrome || isBusy}
                onClick={onCheckCdp}
                className="bento-btn-secondary h-11 w-full px-3 text-[13.5px] cursor-pointer disabled:opacity-50"
              >
                <RefreshCw
                  className={`h-4 w-4 shrink-0 ${checkingCdp ? 'animate-spin' : ''}`}
                />
                Kiểm tra
              </button>

              {onRestartChrome && (
                <button
                  type="button"
                  disabled={restartingChrome || launchingChrome || isBusy}
                  onClick={onRestartChrome}
                  className="bento-btn-secondary h-11 w-full px-2.5 text-[13px] cursor-pointer disabled:opacity-50"
                >
                  {restartingChrome ? (
                    <Loader2 className="h-4 w-4 shrink-0 animate-spin" />
                  ) : (
                    <RotateCcw className="h-4 w-4 shrink-0" />
                  )}
                  <span className="whitespace-nowrap">Khởi động lại Chrome</span>
                </button>
              )}
            </div>
          </div>
        </section>
      </div>

      {auditState.status === 'login_required' && (
        <div className="flex items-start gap-2.5 rounded-2xl border border-amber-300 bg-amber-50 p-4 text-[15px] text-amber-950">
          <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-600" />
          <div>
            <p className="font-bold">
              Cần đăng nhập Agoda Extranet trên cửa sổ Chrome làm việc
            </p>
            <p className="mt-0.5 text-[14px] text-amber-900">
              {auditState.step ||
                'Đã mở cửa sổ Chrome làm việc. Vui lòng đăng nhập tài khoản Agoda Extranet trên cửa sổ vừa hiện ra rồi bấm Quét lại.'}
            </p>
          </div>
        </div>
      )}

      {/* Thanh tiến trình & nhật ký live */}
      {(auditState.startedAt > 0 || auditState.logs.length > 0) && (
        <section className="bento-card-compact space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 text-[15px]">
            <span className="font-bold text-slate-800">
              {stripEmojis(auditState.step || '')}
            </span>
            <div className="flex flex-wrap items-center gap-2 text-[13px] font-semibold text-slate-600">
              {auditState.totalPhotos > 0 && (
                <span className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-1 tabular-nums">
                  Đã soi: {auditState.auditedPhotos}/{auditState.totalPhotos}{' '}
                  ảnh ({auditState.totalRoomSections} hạng phòng)
                </span>
              )}
              {auditState.modelsUsed.length > 0 && (
                <span className="rounded-xl border border-indigo-200 bg-indigo-50 px-3 py-1 text-indigo-800">
                  Model: {auditState.modelsUsed.join(', ')}
                </span>
              )}
            </div>
          </div>

          <div className="h-2.5 w-full overflow-hidden rounded-full bg-slate-200">
            <div
              className="h-full rounded-full bg-blue-600 transition-all duration-300"
              style={{ width: `${Math.min(100, auditState.progressPct)}%` }}
            />
          </div>

          {auditState.logs.length > 0 && (
            <div>
              <button
                type="button"
                onClick={() => setLogsExpanded((p) => !p)}
                className="inline-flex items-center gap-1.5 text-[14px] font-semibold text-slate-600 hover:text-slate-900 cursor-pointer"
              >
                <Terminal className="h-4 w-4" />
                {logsExpanded
                  ? `Thu gọn nhật ký (${auditState.logs.length})`
                  : `Xem nhật ký (${auditState.logs.length})`}
              </button>
              {logsExpanded && (
                <div className="mt-2 max-h-36 overflow-y-auto rounded-2xl border border-slate-200 bg-white p-3 font-mono text-[13px] space-y-1">
                  {auditState.logs.slice(-40).map((log, i) => (
                    <div
                      key={i}
                      className={
                        log.level === 'error'
                          ? 'text-rose-700'
                          : log.level === 'warn'
                            ? 'text-amber-700'
                            : log.level === 'success'
                              ? 'text-emerald-700'
                              : 'text-slate-600'
                      }
                    >
                      <span className="text-slate-400">[{log.timestamp}]</span>{' '}
                      {stripEmojis(log.message || '')}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </section>
      )}

      {/* 2. THỐNG KÊ, BỘ LỌC NHANH & HÀNH ĐỘNG KHÉP KÍN */}
      {auditState.items.length > 0 && (
        <section className="bento-card space-y-5">
          {/* Pill bộ lọc theo mức độ */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setActiveFilter('all_unflat')}
                className={`rounded-full border px-3.5 py-1.5 text-[14px] font-bold transition cursor-pointer ${
                  activeFilter === 'all_unflat'
                    ? 'border-rose-600 bg-rose-600 text-white shadow-xs'
                    : 'border-rose-200 bg-rose-50 text-rose-800 hover:bg-rose-100'
                }`}
              >
                Tất cả chưa phẳng ({unflatCount})
              </button>
              <button
                type="button"
                onClick={() => setActiveFilter('fail_wrinkled')}
                className={`rounded-full border px-3.5 py-1.5 text-[14px] font-bold transition cursor-pointer ${
                  activeFilter === 'fail_wrinkled'
                    ? 'border-red-700 bg-red-700 text-white shadow-xs'
                    : 'border-red-200 bg-red-50 text-red-800 hover:bg-red-100'
                }`}
              >
                Nhăn rõ ({auditState.failCount})
              </button>
              <button
                type="button"
                onClick={() => setActiveFilter('warn_wavy')}
                className={`rounded-full border px-3.5 py-1.5 text-[14px] font-bold transition cursor-pointer ${
                  activeFilter === 'warn_wavy'
                    ? 'border-amber-600 bg-amber-600 text-white shadow-xs'
                    : 'border-amber-200 bg-amber-50 text-amber-900 hover:bg-amber-100'
                }`}
              >
                Hơi gợn sóng ({auditState.warnCount})
              </button>
              <button
                type="button"
                onClick={() => setActiveFilter('pass_flat')}
                className={`rounded-full border px-3.5 py-1.5 text-[14px] font-bold transition cursor-pointer ${
                  activeFilter === 'pass_flat'
                    ? 'border-emerald-600 bg-emerald-600 text-white shadow-xs'
                    : 'border-emerald-200 bg-emerald-50 text-emerald-800 hover:bg-emerald-100'
                }`}
              >
                Đạt chuẩn phẳng ({auditState.passCount})
              </button>
              <button
                type="button"
                onClick={() => setActiveFilter('not_bedroom')}
                className={`rounded-full border px-3.5 py-1.5 text-[14px] font-semibold transition cursor-pointer ${
                  activeFilter === 'not_bedroom'
                    ? 'border-slate-700 bg-slate-700 text-white shadow-xs'
                    : 'border-slate-200 bg-slate-100 text-slate-700 hover:bg-slate-200'
                }`}
              >
                Ảnh khác trong phòng - Tắm/Bếp ({otherOrErrCount})
              </button>
            </div>

            {/* Dropdown lọc riêng theo Tên Hạng Phòng */}
            <div className="flex items-center gap-2 text-[14px]">
              <span className="font-bold text-slate-600">Hạng phòng:</span>
              <select
                value={selectedRoomId}
                onChange={(e) => setSelectedRoomId(e.target.value)}
                className="max-w-[300px] rounded-xl border border-slate-300 bg-slate-50 px-3 py-2 text-[14px] font-semibold text-slate-800"
              >
                <option value="ALL">
                  Tất cả hạng phòng ({auditState.roomSections.length} phòng •{' '}
                  {unflatCount} lỗi)
                </option>
                {auditState.roomSections.map((sec) => {
                  const errCnt = sec.failCount + sec.warnCount;
                  return (
                    <option key={sec.sectionId} value={sec.sectionId}>
                      {sec.baseName} ({errCnt} lỗi / {sec.bedroomPhotos} giường
                      {sec.expectedCount ? ` / ${sec.expectedCount} ảnh` : ''})
                    </option>
                  );
                })}
              </select>
            </div>
          </div>

          {/* Thanh chọn nhanh + 2 nút hành động khép kín */}
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-blue-200 bg-blue-50/50 p-4">
            <div className="flex flex-wrap items-center gap-2 text-[14px]">
              <span className="font-bold text-slate-800">
                Đang chọn xử lý: {selectedPhotoIds.length} ảnh
              </span>
              <button
                type="button"
                onClick={() => selectByMode('fail_only')}
                className="rounded-xl border border-slate-300 bg-white px-3 py-1.5 text-[13px] font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                Chọn Nhăn rõ
              </button>
              <button
                type="button"
                onClick={() => selectByMode('all_unflat')}
                className="rounded-xl border border-slate-300 bg-white px-3 py-1.5 text-[13px] font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                Chọn Nhăn + Gợn sóng
              </button>
              <button
                type="button"
                onClick={() => selectByMode('none')}
                className="rounded-xl border border-slate-300 bg-white px-3 py-1.5 text-[13px] font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                Bỏ chọn hết
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              <button
                type="button"
                disabled={isBusy || selectedPhotoIds.length === 0}
                onClick={handleSelectOnAgoda}
                className="inline-flex h-11 items-center gap-2 rounded-2xl bg-amber-600 px-4 text-[14px] font-bold text-white shadow-xs hover:bg-amber-700 cursor-pointer disabled:opacity-50"
              >
                {selectingOnAgoda ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <CheckSquare className="h-4 w-4" />
                )}
                Tích chọn các ảnh lỗi trực tiếp trên trang Agoda (
                {selectedPhotoIds.length} ảnh)
              </button>

              <button
                type="button"
                disabled={isBusy || selectedPhotoIds.length === 0}
                onClick={handleExportWrinkled}
                className="inline-flex h-11 items-center gap-2 rounded-2xl bg-emerald-600 px-4 text-[14px] font-bold text-white shadow-xs hover:bg-emerald-700 cursor-pointer disabled:opacity-50"
              >
                {exporting ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Download className="h-4 w-4" />
                )}
                Xuất ảnh nhăn ra thư mục để chạy Google Flow ủi phẳng
              </button>
            </div>
          </div>

          {exportResult && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-emerald-300 bg-emerald-50 p-4 text-[14px] text-emerald-950">
              <div className="min-w-0 flex-1 space-y-0.5">
                <div className="font-bold">{stripEmojis(exportResult.message || '')}</div>
                <div className="truncate font-mono text-[13px] text-emerald-800">
                  {exportResult.outputDir}
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={handleCopyExportPath}
                  className="inline-flex h-10 items-center gap-1.5 rounded-xl border border-emerald-300 bg-white px-3 font-semibold text-emerald-800 hover:bg-emerald-100 cursor-pointer"
                >
                  {copiedPath ? (
                    <Check className="h-4 w-4" />
                  ) : (
                    <Copy className="h-4 w-4" />
                  )}
                  Copy đường dẫn
                </button>
                <button
                  type="button"
                  onClick={handleOpenFolder}
                  className="inline-flex h-10 items-center gap-1.5 rounded-xl border border-emerald-300 bg-white px-3 font-semibold text-emerald-800 hover:bg-emerald-100 cursor-pointer"
                >
                  <FolderOpen className="h-4 w-4" />
                  Mở thư mục
                </button>
                {onGoToGoogleFlow && (
                  <button
                    type="button"
                    onClick={() => onGoToGoogleFlow(exportResult.outputDir)}
                    className="inline-flex h-10 items-center gap-1.5 rounded-xl bg-blue-600 px-3.5 font-bold text-white hover:bg-blue-700 cursor-pointer"
                  >
                    <Rocket className="h-4 w-4" />
                    Chuyển sang Bước 3 (Google Flow)
                  </button>
                )}
              </div>
            </div>
          )}

          {/* Lưới Thẻ Ảnh Soi Chi Tiết (Phân trang 60 ảnh/lượt) */}
          {filteredItems.length > 0 ? (
            <>
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
                {filteredItems.slice(0, visibleCount).map((item, idx) => {
                  const isChecked = selectedSet.has(item.id);
                  const imgSrc = fallbackThumbIds[item.id]
                    ? getAgodaThumbProxyUrl(item.thumbUrl)
                    : item.thumbUrl;

                  return (
                    <div
                      key={item.id}
                      className={`group flex flex-col overflow-hidden rounded-2xl border bg-white transition ${
                        isChecked
                          ? 'border-blue-500 ring-2 ring-blue-500/20 shadow-xs'
                          : 'border-slate-200 hover:border-slate-300'
                      }`}
                    >
                      <div className="relative aspect-[4/3] overflow-hidden bg-slate-100">
                        <img
                          src={imgSrc}
                          alt={`${item.roomBaseName} #${item.indexInRoom}`}
                          referrerPolicy="no-referrer"
                          loading="lazy"
                          decoding="async"
                          onError={() => {
                            if (!fallbackThumbIds[item.id]) {
                              setFallbackThumbIds((prev) => ({
                                ...prev,
                                [item.id]: true,
                              }));
                            }
                          }}
                          onClick={() => {
                            setFallbackModalUrl(false);
                            setZoomPct(150);
                            setInspectIdx(idx);
                          }}
                          className="h-full w-full cursor-zoom-in object-cover transition duration-200 group-hover:scale-105"
                        />

                        {/* Checkbox chọn xử lý */}
                        <label className="absolute left-2 top-2 inline-flex cursor-pointer items-center rounded-lg bg-white/95 p-1.5 shadow">
                          <input
                            type="checkbox"
                            checked={isChecked}
                            onChange={() => toggleSelectPhoto(item.id)}
                            className="h-4 w-4 accent-blue-600"
                          />
                        </label>

                        {/* Nhãn phòng + vị trí # */}
                        <div className="absolute bottom-2 left-2 right-2 flex items-center justify-between gap-1 rounded-lg bg-slate-900/80 px-2.5 py-1 text-[11px] font-semibold text-white">
                          <span className="truncate">{item.roomBaseName}</span>
                          <span className="shrink-0">#{item.indexInRoom}</span>
                        </div>
                      </div>

                      <div className="flex flex-1 flex-col justify-between space-y-2.5 p-3 text-[13px]">
                        <div className="space-y-1.5">
                          <div className="flex flex-wrap items-center gap-1">
                            {renderSeverityBadge(item)}
                            {item.verifiedSecondPass && !item.manualOverridePass && (
                              <span
                                title="Đã kiểm chứng lại ở độ phân giải 1024px"
                                className="rounded-md border border-indigo-200 bg-indigo-50 px-1.5 py-0.5 text-[11px] font-semibold text-indigo-700"
                              >
                                V2
                              </span>
                            )}
                            {item.manualOverridePass && (
                              <span className="rounded-md border border-emerald-200 bg-emerald-50 px-1.5 py-0.5 text-[11px] font-semibold text-emerald-700">
                                Duyệt tay
                              </span>
                            )}
                          </div>
                          <p className="text-[13px] font-medium leading-snug text-slate-800">
                            {stripEmojis(item.issueVi || '')}
                          </p>
                          {item.zones.length > 0 && (
                            <div className="flex flex-wrap gap-1">
                              {item.zones.map((z) => (
                                <span
                                  key={z}
                                  className="rounded-md border border-slate-200 bg-slate-50 px-1.5 py-0.5 text-[11px] font-semibold text-slate-600"
                                >
                                  {ZONE_LABELS_VI[z] || z}
                                </span>
                              ))}
                            </div>
                          )}
                        </div>

                        <div className="space-y-1.5">
                          {(item.status === 'fail_wrinkled' ||
                            item.status === 'warn_wavy') && (
                            <button
                              type="button"
                              disabled={markingPassId === item.id || isBusy}
                              onClick={() => handleMarkAsPass(item)}
                              className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl border border-emerald-300 bg-emerald-50 px-2.5 py-2 text-[13px] font-bold text-emerald-800 hover:bg-emerald-100 cursor-pointer disabled:opacity-50"
                            >
                              {markingPassId === item.id ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                              ) : (
                                <Check className="h-3.5 w-3.5" />
                              )}
                              Đánh dấu Đạt chuẩn (Bỏ lỗi)
                            </button>
                          )}

                          <button
                            type="button"
                            onClick={() => {
                              setFallbackModalUrl(false);
                              setZoomPct(150);
                              setInspectIdx(idx);
                            }}
                            className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl border border-blue-200 bg-blue-50 px-2.5 py-2 text-[13px] font-bold text-blue-800 hover:bg-blue-100 cursor-pointer"
                          >
                            <ZoomIn className="h-3.5 w-3.5" />
                            Phóng to soi kỹ bề mặt ga
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>

              <ListPaginationBar
                shownCount={visibleCount}
                totalCount={filteredItems.length}
                step={60}
                itemLabel="ảnh phòng"
                onShowMore={() => setVisibleCount((c) => c + 60)}
                onShowAll={() => setVisibleCount(filteredItems.length)}
                onCollapse={() => setVisibleCount(60)}
              />
            </>
          ) : (
            <div className="rounded-2xl border border-dashed border-slate-200 py-10 text-center text-[15px] text-slate-500">
              Không có ảnh phòng nào khớp với bộ lọc hiện tại.
            </div>
          )}
        </section>
      )}

      <FolderDualActionBar
        targetRootPath={activeRootFolderPath}
        actionSummary="Xuất .ZIP bộ ảnh ga giường cần ủi phẳng hoặc đồng bộ vào thư mục con Bedding_To_Fix của thư mục gốc"
        zipDisabled={!(exportResult?.outputDir || auditState.lastExportDir)}
        inPlaceDisabled={!(exportResult?.outputDir || auditState.lastExportDir)}
        busyMode={dualBusy}
        lastSnapshotId={lastSnapshotId}
        lastStatusText={lastDualStatus}
        onExportZip={async () => {
          const src = exportResult?.outputDir || auditState.lastExportDir;
          if (!src) return;
          setDualBusy('zip');
          try {
            const res = await exportBeddingAuditDual({
              mode: 'zip',
              sourceDir: src,
            });
            if (res.mode === 'zip') {
              const msg = `Đã xuất file ${res.fileName}.`;
              setLastDualStatus(msg);
              onNotify('success', msg);
            }
          } catch (err) {
            onNotify(
              'error',
              err instanceof Error ? err.message : 'Lỗi xuất .ZIP ảnh ga giường.',
            );
          } finally {
            setDualBusy(null);
          }
        }}
        onApplyInPlace={async () => {
          const src = exportResult?.outputDir || auditState.lastExportDir;
          if (!src || !activeRootFolderPath) return;
          setDualBusy('inplace');
          try {
            const res = await exportBeddingAuditDual({
              mode: 'inplace',
              sourceDir: src,
              targetRootFolderPath: activeRootFolderPath,
              targetSubfolder: 'Bedding_To_Fix',
            });
            if (res.mode === 'inplace') {
              setLastSnapshotId(res.data.snapshotId);
              setLastDualStatus(res.data.message);
              onNotify('success', res.data.message);
              await refreshFolderInfo();
              await refreshSnapshots();
            }
          } catch (err) {
            onNotify(
              'error',
              err instanceof Error
                ? err.message
                : 'Lỗi đồng bộ ảnh ga giường vào thư mục gốc.',
            );
          } finally {
            setDualBusy(null);
          }
        }}
      />

      {/* 3. MODAL PHÓNG TO SOI BỀ MẶT GA GIƯỜNG (ĐỘ PHÂN GIẢI CAO) */}
      {inspectItem && (
        <div
          onClick={() => setInspectIdx(null)}
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/85 p-4 backdrop-blur-xs"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="flex max-h-[94vh] w-full max-w-5xl flex-col overflow-hidden rounded-3xl border border-slate-700 bg-white shadow-2xl"
          >
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-5 py-4 text-[14px]">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-bold text-slate-900">
                  {inspectItem.roomBaseName} • Ảnh #{inspectItem.indexInRoom}
                </span>
                {renderSeverityBadge(inspectItem)}
                <span className="text-slate-600">{stripEmojis(inspectItem.issueVi || '')}</span>
              </div>

              <div className="flex items-center gap-2">
                {([100, 150, 225, 300] as const).map((pct) => (
                  <button
                    key={pct}
                    type="button"
                    onClick={() => setZoomPct(pct)}
                    className={`rounded-xl border px-2.5 py-1 text-[13px] font-bold cursor-pointer ${
                      zoomPct === pct
                        ? 'border-blue-600 bg-blue-600 text-white'
                        : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    {pct}%
                  </button>
                ))}
                <button
                  type="button"
                  onClick={() => setInspectIdx(null)}
                  className="rounded-xl border border-slate-300 bg-white p-1.5 text-slate-600 hover:bg-slate-50 cursor-pointer"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>

            <div className="flex-1 overflow-auto bg-slate-900 p-4">
              <div className="flex min-h-full items-center justify-center">
                <img
                  src={
                    fallbackModalUrl
                      ? getAgodaThumbProxyUrl(inspectItem.highResUrl)
                      : inspectItem.highResUrl
                  }
                  alt={`${inspectItem.roomBaseName} #${inspectItem.indexInRoom}`}
                  referrerPolicy="no-referrer"
                  onError={() => {
                    if (!fallbackModalUrl) setFallbackModalUrl(true);
                  }}
                  style={{ width: `${zoomPct}%`, maxWidth: 'none' }}
                  className="rounded-lg object-contain shadow-xl transition-all duration-150"
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 px-5 py-3.5 text-[14px]">
              <button
                type="button"
                onClick={() => {
                  setFallbackModalUrl(false);
                  setInspectIdx(
                    ((inspectIdx ?? 0) - 1 + filteredItems.length) %
                      filteredItems.length,
                  );
                }}
                className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3.5 py-2 font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                <ArrowLeft className="h-4 w-4" />
                Ảnh trước ({(inspectIdx ?? 0) + 1}/{filteredItems.length})
              </button>

              <div className="flex flex-wrap items-center gap-2">
                {(inspectItem.status === 'fail_wrinkled' ||
                  inspectItem.status === 'warn_wavy') && (
                  <button
                    type="button"
                    disabled={markingPassId === inspectItem.id || isBusy}
                    onClick={() => handleMarkAsPass(inspectItem)}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-2 font-bold text-white hover:bg-emerald-700 cursor-pointer disabled:opacity-50"
                  >
                    <Check className="h-4 w-4" />
                    Đánh dấu Đạt chuẩn (Bỏ lỗi)
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => toggleSelectPhoto(inspectItem.id)}
                  className={`rounded-xl px-4 py-2 font-bold text-white cursor-pointer ${
                    selectedSet.has(inspectItem.id)
                      ? 'bg-rose-600 hover:bg-rose-700'
                      : 'bg-blue-600 hover:bg-blue-700'
                  }`}
                >
                  {selectedSet.has(inspectItem.id)
                    ? 'Đang chọn xử lý — Bấm để bỏ chọn'
                    : '+ Đánh dấu chọn xử lý ảnh này'}
                </button>
              </div>

              <button
                type="button"
                onClick={() => {
                  setFallbackModalUrl(false);
                  setInspectIdx(((inspectIdx ?? 0) + 1) % filteredItems.length);
                }}
                className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3.5 py-2 font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                Ảnh kế
                <ArrowRight className="h-4 w-4" />
              </button>
            </div>
          </div>
        </div>
      )}
      <GeminiKeyPoolModal
        open={showKeyPoolModal}
        onClose={() => setShowKeyPoolModal(false)}
        overrideApiKey={geminiApiKey}
        onOverrideApiKeyChange={onGeminiApiKeyChange}
        onPoolUpdated={(st) => setPoolBanner(st.telemetry.summaryBanner)}
        onNotify={onNotify}
      />
    </div>
  );
};
