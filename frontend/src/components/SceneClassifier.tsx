import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRightLeft,
  Ban,
  Brain,
  Check,
  CheckCircle2,
  CheckSquare,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Copy,
  FolderClock,
  FolderOpen,
  FolderTree,
  KeyRound,
  Loader2,
  Play,
  PlugZap,
  Settings2,
  Sparkles,
  Square,
  Trash2,
  Undo2,
  Wand2,
  X,
  Zap,
} from 'lucide-react';
import {
  applySceneClassification,
  cancelSceneClassification,
  createSceneClassifierSocket,
  getGeminiConfig,
  getScenePreviewUrl,
  openImageToolsLocalFolder,
  scanSceneClassification,
  testGeminiKey,
} from '../services/api';
import {
  ClassifiedImageItem,
  DownloadedHotelSummary,
  GeminiConfigStatus,
  GeminiTestResult,
  SceneCategoryKey,
  SceneCategoryMeta,
  SceneClassifyApplyResponse,
  SceneClassifyProgressEvent,
  SceneClassifyScanResponse,
  SceneOperationMode,
  SceneStructureMode,
  ToastMessage,
} from '../types';

export const SCENE_CATEGORIES: SceneCategoryMeta[] = [
  {
    key: 'exterior',
    labelVi: 'Ngoại thất',
    shortLabelVi: 'Ngoại thất',
    otaGroupVi: 'Ngoại thất',
    otaFolderPath: '01_Exterior',
    flatFolderPath: 'Exterior',
    fileSlug: 'Exterior',
  },
  {
    key: 'bedroom',
    labelVi: '(Các) phòng • Phòng ngủ',
    shortLabelVi: 'Phòng ngủ',
    otaGroupVi: '(Các) phòng',
    otaFolderPath: '02_Rooms/Bedroom',
    flatFolderPath: 'Bedroom',
    fileSlug: 'Bedroom',
  },
  {
    key: 'living_room',
    labelVi: '(Các) phòng • Phòng khách',
    shortLabelVi: 'Phòng khách',
    otaGroupVi: '(Các) phòng',
    otaFolderPath: '02_Rooms/Living_Room',
    flatFolderPath: 'Living_Room',
    fileSlug: 'Living_Room',
  },
  {
    key: 'bathroom',
    labelVi: '(Các) phòng • Phòng tắm',
    shortLabelVi: 'Phòng tắm',
    otaGroupVi: '(Các) phòng',
    otaFolderPath: '02_Rooms/Bathroom',
    flatFolderPath: 'Bathroom',
    fileSlug: 'Bathroom',
  },
  {
    key: 'kitchen',
    labelVi: '(Các) phòng • Nhà bếp',
    shortLabelVi: 'Nhà bếp',
    otaGroupVi: '(Các) phòng',
    otaFolderPath: '02_Rooms/Kitchen',
    flatFolderPath: 'Kitchen',
    fileSlug: 'Kitchen',
  },
  {
    key: 'dining_area',
    labelVi: '(Các) phòng • Nhà ăn',
    shortLabelVi: 'Nhà ăn',
    otaGroupVi: '(Các) phòng',
    otaFolderPath: '02_Rooms/Dining_Area',
    flatFolderPath: 'Dining_Area',
    fileSlug: 'Dining_Area',
  },
  {
    key: 'dining_food',
    labelVi: 'Ăn uống (Nhà hàng/Bar/Món ăn)',
    shortLabelVi: 'Ăn uống',
    otaGroupVi: 'Ăn uống',
    otaFolderPath: '03_Dining_Food',
    flatFolderPath: 'Dining_Food',
    fileSlug: 'Dining_Food',
  },
  {
    key: 'recreation',
    labelVi: 'Giải trí (Hồ bơi/Gym/Spa)',
    shortLabelVi: 'Giải trí',
    otaGroupVi: 'Giải trí',
    otaFolderPath: '04_Recreation',
    flatFolderPath: 'Recreation',
    fileSlug: 'Recreation',
  },
  {
    key: 'business',
    labelVi: 'Công việc (Phòng họp/Làm việc)',
    shortLabelVi: 'Công việc',
    otaGroupVi: 'Công việc',
    otaFolderPath: '05_Business',
    flatFolderPath: 'Business',
    fileSlug: 'Business',
  },
  {
    key: 'family',
    labelVi: 'Gia đình (Khu trẻ em/Gia đình)',
    shortLabelVi: 'Gia đình',
    otaGroupVi: 'Gia đình',
    otaFolderPath: '06_Family',
    flatFolderPath: 'Family',
    fileSlug: 'Family',
  },
  {
    key: 'public_areas',
    labelVi: 'Khu vực công cộng (Sảnh/Hành lang/Tiện ích chung)',
    shortLabelVi: 'Khu vực công cộng',
    otaGroupVi: 'Khu vực công cộng',
    otaFolderPath: '07_Public_Areas',
    flatFolderPath: 'Public_Areas',
    fileSlug: 'Public_Areas',
  },
  {
    key: 'surrounding_views',
    labelVi: 'Xem xung quanh đây (Ngoại cảnh/View biển phố)',
    shortLabelVi: 'Xem xung quanh đây',
    otaGroupVi: 'Xem xung quanh đây',
    otaFolderPath: '08_Surrounding_Views',
    flatFolderPath: 'Surrounding_Views',
    fileSlug: 'Surrounding_Views',
  },
  {
    key: 'other',
    labelVi: 'Khác',
    shortLabelVi: 'Khác',
    otaGroupVi: 'Khác',
    otaFolderPath: '09_Other',
    flatFolderPath: 'Other',
    fileSlug: 'Other',
  },
];

const SCENE_CAT_MAP: Record<SceneCategoryKey, SceneCategoryMeta> =
  SCENE_CATEGORIES.reduce(
    (acc, c) => {
      acc[c.key] = c;
      return acc;
    },
    {} as Record<SceneCategoryKey, SceneCategoryMeta>,
  );

const MAX_UNDO_STEPS = 50;

type ClassifierUndoEntry =
  | {
      type: 'change_category';
      changes: Array<{
        id: string;
        prevCategory: SceneCategoryKey;
        prevNeedsReview: boolean;
      }>;
      summary: string;
    }
  | {
      type: 'remove_items';
      removedIds: string[];
      summary: string;
    };

type FilterTab = 'ALL' | 'NEEDS_REVIEW' | 'JUNK' | SceneCategoryKey;

const GEMINI_TURBO_STORAGE_KEY = 'scene_classifier_gemini_turbo';

interface SceneClassifierProps {
  defaultFolderPath?: string;
  downloadedHotels?: DownloadedHotelSummary[];
  onNotify: (type: ToastMessage['type'], text: string) => void;
  onGoToGoogleFlow?: (classifiedDirPath: string) => void;
  onDiskUpdated?: () => void;
}

export const SceneClassifier: React.FC<SceneClassifierProps> = ({
  defaultFolderPath,
  downloadedHotels = [],
  onNotify,
  onGoToGoogleFlow,
  onDiskUpdated,
}) => {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const hasManualPathRef = useRef(false);

  const [rootDirPath, setRootDirPath] = useState(defaultFolderPath || '');
  const [geminiTurbo, setGeminiTurbo] = useState<boolean>(() => {
    try {
      return localStorage.getItem(GEMINI_TURBO_STORAGE_KEY) === 'true';
    } catch {
      return false;
    }
  });
  const [geminiConfig, setGeminiConfig] = useState<GeminiConfigStatus | null>(
    null,
  );
  const [geminiConfigError, setGeminiConfigError] = useState<string | null>(
    null,
  );
  const [testingKey, setTestingKey] = useState(false);
  const [keyTestResult, setKeyTestResult] = useState<GeminiTestResult | null>(
    null,
  );
  const [useCenterCrop, setUseCenterCrop] = useState(true);
  const [enableGemini, setEnableGemini] = useState(false);
  const [geminiApiKey, setGeminiApiKey] = useState('');
  const [showAdvanced, setShowAdvanced] = useState(false);

  const [scanning, setScanning] = useState(false);
  const [progress, setProgress] = useState<SceneClassifyProgressEvent | null>(
    null,
  );
  const [scanResult, setScanResult] =
    useState<SceneClassifyScanResponse | null>(null);
  const [scanError, setScanError] = useState<string | null>(null);

  // Curating & Review State
  const [items, setItems] = useState<ClassifiedImageItem[]>([]);
  const [removedIds, setRemovedIds] = useState<string[]>([]);
  const [junkExcludedIds, setJunkExcludedIds] = useState<string[]>([]);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [activeFilter, setActiveFilter] = useState<FilterTab>('ALL');
  const [bulkTargetCategory, setBulkTargetCategory] =
    useState<SceneCategoryKey>('bedroom');

  const [undoStack, setUndoStack] = useState<ClassifierUndoEntry[]>([]);
  const undoStackRef = useRef<ClassifierUndoEntry[]>([]);
  const [undoToast, setUndoToast] = useState<{
    id: number;
    message: string;
  } | null>(null);
  const undoToastTimerRef = useRef<number | null>(null);

  // Lightbox
  const [lightboxIdx, setLightboxIdx] = useState<number | null>(null);

  // Export State
  const [structureMode, setStructureMode] =
    useState<SceneStructureMode>('ota_tree');
  const [operationMode, setOperationMode] =
    useState<SceneOperationMode>('copy');
  const [keepRoomFolderPrefix, setKeepRoomFolderPrefix] = useState(true);
  const [applying, setApplying] = useState(false);
  const [applyResult, setApplyResult] =
    useState<SceneClassifyApplyResponse | null>(null);
  const [copiedOutPath, setCopiedOutPath] = useState(false);

  useEffect(() => {
    undoStackRef.current = undoStack;
  }, [undoStack]);

  useEffect(() => {
    if (!hasManualPathRef.current && defaultFolderPath) {
      setRootDirPath(defaultFolderPath);
    }
  }, [defaultFolderPath]);

  useEffect(() => {
    getGeminiConfig()
      .then((cfg) => {
        setGeminiConfig(cfg);
        setGeminiConfigError(null);
      })
      .catch((err) => {
        setGeminiConfigError(
          err instanceof Error
            ? err.message
            : 'Không kết nối được tới máy chủ Backend.',
        );
      });

    const socket = createSceneClassifierSocket();
    socket.on('classify:progress', (evt: SceneClassifyProgressEvent) => {
      if (evt) setProgress(evt);
    });
    return () => {
      socket.disconnect();
    };
  }, []);

  const handleToggleGeminiTurbo = () => {
    setGeminiTurbo((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(GEMINI_TURBO_STORAGE_KEY, String(next));
      } catch {
        // ignore
      }
      return next;
    });
  };

  const handleTestGeminiKey = async () => {
    setTestingKey(true);
    setKeyTestResult(null);
    try {
      const cfg = await getGeminiConfig().catch(() => null);
      if (cfg) {
        setGeminiConfig(cfg);
        setGeminiConfigError(null);
      }
      const res = await testGeminiKey(geminiApiKey.trim() || undefined);
      setKeyTestResult(res);
      if (res.ok) {
        onNotify(
          'success',
          `Kết nối Gemini OK (${res.provider} • ${res.model} • ${res.latencyMs}ms)`,
        );
      } else {
        onNotify('error', res.error || 'Gemini Key không hợp lệ.');
      }
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'Không kiểm tra được Gemini Key.';
      setKeyTestResult({
        ok: false,
        maskedKey: '',
        latencyMs: 0,
        error: msg,
      });
      onNotify('error', msg);
    } finally {
      setTestingKey(false);
    }
  };

  useEffect(() => {
    return () => {
      if (undoToastTimerRef.current) {
        window.clearTimeout(undoToastTimerRef.current);
      }
    };
  }, []);

  const pushUndo = useCallback((entry: ClassifierUndoEntry) => {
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

  const removedIdSet = useMemo(() => new Set(removedIds), [removedIds]);
  const junkExcludedIdSet = useMemo(
    () => new Set(junkExcludedIds),
    [junkExcludedIds],
  );
  const selectedIdSet = useMemo(() => new Set(selectedIds), [selectedIds]);

  const activeItems = useMemo(
    () => items.filter((it) => !removedIdSet.has(it.id)),
    [items, removedIdSet],
  );

  const exportableItems = useMemo(
    () => activeItems.filter((it) => !junkExcludedIdSet.has(it.id)),
    [activeItems, junkExcludedIdSet],
  );

  const categoryCounts = useMemo(() => {
    const map: Record<SceneCategoryKey, number> = {} as Record<
      SceneCategoryKey,
      number
    >;
    for (const c of SCENE_CATEGORIES) {
      map[c.key] = 0;
    }
    for (const it of activeItems) {
      map[it.category] = (map[it.category] || 0) + 1;
    }
    return map;
  }, [activeItems]);

  const needsReviewCount = useMemo(
    () => activeItems.filter((it) => it.needsReview).length,
    [activeItems],
  );

  const junkCount = useMemo(
    () => activeItems.filter((it) => it.isJunk || junkExcludedIdSet.has(it.id)).length,
    [activeItems, junkExcludedIdSet],
  );

  const filteredItems = useMemo(() => {
    if (activeFilter === 'ALL') return activeItems;
    if (activeFilter === 'NEEDS_REVIEW') {
      return activeItems.filter((it) => it.needsReview);
    }
    if (activeFilter === 'JUNK') {
      return activeItems.filter((it) => it.isJunk || junkExcludedIdSet.has(it.id));
    }
    return activeItems.filter((it) => it.category === activeFilter);
  }, [activeItems, activeFilter, junkExcludedIdSet]);

  const handleStartScan = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const target = rootDirPath.trim();
    if (!target) {
      onNotify('warning', 'Vui lòng nhập hoặc chọn đường dẫn thư mục ảnh gốc.');
      return;
    }

    setScanning(true);
    setScanError(null);
    setApplyResult(null);
    setProgress({
      scanId: '',
      phase: geminiTurbo ? 'scanning' : 'loading_model',
      modelName: geminiTurbo
        ? 'Gemini Flash Turbo'
        : 'Xenova/siglip-base-patch16-224',
      processed: 0,
      total: 0,
      percent: 0,
      imagesPerSecond: 0,
      message: geminiTurbo
        ? '⚡ Đang chuẩn bị gửi lô đa ảnh lên Gemini Turbo...'
        : 'Đang chuẩn bị model AI local...',
    });

    try {
      const res = await scanSceneClassification({
        rootDirPath: target,
        useCenterCrop,
        geminiTurbo,
        geminiApiKey:
          geminiTurbo || enableGemini
            ? geminiApiKey.trim() || undefined
            : undefined,
      });
      setScanResult(res);
      setItems(res.items);
      setRemovedIds([]);
      setJunkExcludedIds(res.items.filter((i) => i.isJunk).map((i) => i.id));
      setSelectedIds([]);
      setUndoStack([]);
      setUndoToast(null);
      setActiveFilter('ALL');
      setLightboxIdx(null);
      onNotify(
        'success',
        res.usedGeminiTurbo
          ? `⚡ Gemini Turbo hoàn tất ${res.totalScanned} ảnh trong ${(res.durationMs / 1000).toFixed(1)}s (${res.junkCount} ảnh rác/QC tự loại)!`
          : `Đã phân loại ${res.totalScanned} ảnh (${res.needsReviewCount} ảnh cần kiểm tra) bằng ${res.modelUsed}!`,
      );
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'Lỗi khi quét phân loại ảnh AI.';
      setScanError(msg);
      onNotify('error', msg);
    } finally {
      setScanning(false);
    }
  };

  const handleCancelScan = async () => {
    try {
      await cancelSceneClassification(progress?.scanId);
      onNotify('warning', 'Đã gửi lệnh dừng quét phân loại AI.');
    } catch {
      // ignore
    }
  };

  const changeItemCategory = useCallback(
    (itemId: string, nextCategory: SceneCategoryKey) => {
      const target = activeItems.find((it) => it.id === itemId);
      if (!target || target.category === nextCategory) return;

      pushUndo({
        type: 'change_category',
        changes: [
          {
            id: target.id,
            prevCategory: target.category,
            prevNeedsReview: target.needsReview,
          },
        ],
        summary: `Đổi "${target.fileName}" sang ${SCENE_CAT_MAP[nextCategory].shortLabelVi}`,
      });

      setItems((prev) =>
        prev.map((it) =>
          it.id === itemId
            ? { ...it, category: nextCategory, needsReview: false }
            : it,
        ),
      );
    },
    [activeItems, pushUndo],
  );

  const handleBulkMoveCategory = () => {
    const targets = activeItems.filter(
      (it) => selectedIdSet.has(it.id) && it.category !== bulkTargetCategory,
    );
    if (targets.length === 0) {
      onNotify('info', 'Các ảnh đang chọn đã nằm trong danh mục này.');
      return;
    }

    pushUndo({
      type: 'change_category',
      changes: targets.map((t) => ({
        id: t.id,
        prevCategory: t.category,
        prevNeedsReview: t.needsReview,
      })),
      summary: `Chuyển ${targets.length} ảnh sang ${SCENE_CAT_MAP[bulkTargetCategory].shortLabelVi}`,
    });

    const targetIdSet = new Set(targets.map((t) => t.id));
    setItems((prev) =>
      prev.map((it) =>
        targetIdSet.has(it.id)
          ? { ...it, category: bulkTargetCategory, needsReview: false }
          : it,
      ),
    );
    setSelectedIds([]);
    onNotify(
      'success',
      `Đã chuyển ${targets.length} ảnh sang "${SCENE_CAT_MAP[bulkTargetCategory].shortLabelVi}".`,
    );
  };

  const handleSoftRemoveItems = useCallback(
    (idsToRemove: string[], label: string) => {
      if (idsToRemove.length === 0) return;
      setRemovedIds((prev) => Array.from(new Set([...prev, ...idsToRemove])));
      setSelectedIds((prev) => prev.filter((id) => !idsToRemove.includes(id)));
      pushUndo({
        type: 'remove_items',
        removedIds: idsToRemove,
        summary: label,
      });
      showUndoToast(`Đã bỏ ${label}`);
    },
    [pushUndo, showUndoToast],
  );

  const handleUndo = useCallback(() => {
    const stack = undoStackRef.current;
    if (stack.length === 0) return;

    const last = stack[stack.length - 1];
    const nextStack = stack.slice(0, -1);
    undoStackRef.current = nextStack;
    setUndoStack(nextStack);

    if (undoToastTimerRef.current) {
      window.clearTimeout(undoToastTimerRef.current);
      undoToastTimerRef.current = null;
    }
    setUndoToast(null);

    if (last.type === 'remove_items') {
      const restoreSet = new Set(last.removedIds);
      setRemovedIds((prev) => prev.filter((id) => !restoreSet.has(id)));
      onNotify('info', `Đã hoàn tác: ${last.summary}`);
      return;
    }

    if (last.type === 'change_category') {
      const changeMap = new Map(last.changes.map((c) => [c.id, c]));
      setItems((prev) =>
        prev.map((it) => {
          const ch = changeMap.get(it.id);
          return ch
            ? {
                ...it,
                category: ch.prevCategory,
                needsReview: ch.prevNeedsReview,
              }
            : it;
        }),
      );
      onNotify('info', `Đã hoàn tác: ${last.summary}`);
    }
  }, [onNotify]);

  // Ctrl+Z / Cmd+Z shortcut (chỉ kích hoạt khi tab Phân loại đang hiển thị và không gõ trong input)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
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
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleUndo]);

  // Lightbox keyboard navigation
  useEffect(() => {
    if (lightboxIdx === null) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setLightboxIdx(null);
      } else if (e.key === 'ArrowLeft' && filteredItems.length > 0) {
        setLightboxIdx(
          (lightboxIdx - 1 + filteredItems.length) % filteredItems.length,
        );
      } else if (e.key === 'ArrowRight' && filteredItems.length > 0) {
        setLightboxIdx((lightboxIdx + 1) % filteredItems.length);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [lightboxIdx, filteredItems.length]);

  const activeLightboxItem =
    lightboxIdx !== null ? filteredItems[lightboxIdx] || null : null;

  const toggleSelectItem = (id: string) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
    );
  };

  const handleSelectAllFiltered = () => {
    const ids = filteredItems.map((it) => it.id);
    setSelectedIds((prev) => Array.from(new Set([...prev, ...ids])));
  };

  const handleClearSelection = () => {
    setSelectedIds([]);
  };

  const handleApplyExport = async () => {
    if (!scanResult || exportableItems.length === 0) {
      onNotify('warning', 'Không có ảnh hợp lệ nào để xuất phân loại.');
      return;
    }

    setApplying(true);
    try {
      const res = await applySceneClassification({
        rootDirPath: scanResult.rootDirPath,
        structureMode,
        operationMode,
        keepRoomFolderPrefix,
        items: exportableItems.map((it) => ({
          id: it.id,
          filePath: it.filePath,
          sourceFolder: it.sourceFolder,
          category: it.category,
        })),
      });
      setApplyResult(res);
      onDiskUpdated?.();
      onNotify(
        'success',
        `Đã xuất ${res.totalProcessed} ảnh vào "${res.outputDir}"!`,
      );
    } catch (err) {
      onNotify(
        'error',
        err instanceof Error ? err.message : 'Không thể xuất thư mục phân loại.',
      );
    } finally {
      setApplying(false);
    }
  };

  const handleCopyOutputPath = async () => {
    if (!applyResult?.outputDir) return;
    try {
      await navigator.clipboard.writeText(applyResult.outputDir);
      setCopiedOutPath(true);
      onNotify('success', 'Đã copy đường dẫn thư mục đã phân loại!');
      setTimeout(() => setCopiedOutPath(false), 1800);
    } catch {
      onNotify('warning', 'Không copy được vào clipboard.');
    }
  };

  return (
    <div ref={rootRef} className="space-y-5">
      {/* 1. Thanh điều khiển quét AI Local */}
      <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
        <div className="mb-4 flex flex-wrap items-start justify-between gap-3 border-b border-slate-100 pb-4">
          <div className="flex items-start gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-indigo-50 text-indigo-600">
              <Brain className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-base font-bold text-slate-900">
                Phân loại Ảnh Khách sạn theo Không gian &amp; Danh mục OTA (AI Local)
              </h2>
              <p className="mt-0.5 text-xs text-slate-500">
                Sử dụng AI Vision offline (<code>SigLIP</code> / <code>CLIP</code>) +{' '}
                <strong>Dual-Crop trung tâm</strong> để phân tách chuẩn 13 không gian OTA (Phòng ngủ, Phòng khách, Phòng tắm, Nhà bếp, Ngoại thất, View...).
              </p>
            </div>
          </div>
        </div>

        <form onSubmit={handleStartScan} className="space-y-4">
          <div className="flex flex-col gap-3 lg:flex-row lg:items-end">
            <div className="flex-1">
              <label
                htmlFor="scene-classifier-dir"
                className="mb-1.5 block text-xs font-semibold text-slate-700"
              >
                Đường dẫn thư mục ảnh gốc trên máy (quét đệ quy mọi thư mục con)
              </label>
              <input
                id="scene-classifier-dir"
                type="text"
                disabled={scanning}
                value={rootDirPath}
                onChange={(e) => {
                  hasManualPathRef.current = true;
                  setRootDirPath(e.target.value);
                }}
                placeholder="VD: C:\Users\...\backend\downloads\Ten_Khach_San"
                className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 font-mono text-xs text-slate-900 placeholder-slate-400 transition focus:border-indigo-500 focus:bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500/20 disabled:opacity-60"
              />
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="submit"
                disabled={scanning || !rootDirPath.trim()}
                className="inline-flex items-center gap-2 rounded-xl bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white shadow-sm transition hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {scanning ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    Đang phân loại AI...
                  </>
                ) : (
                  <>
                    <Play className="h-4 w-4 fill-current" />
                    🧠 Bắt đầu quét phân loại AI
                  </>
                )}
              </button>

              {scanning && (
                <button
                  type="button"
                  onClick={handleCancelScan}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-rose-200 bg-rose-50 px-4 py-2.5 text-sm font-semibold text-rose-700 transition hover:bg-rose-100"
                >
                  <Square className="h-4 w-4 fill-current" />
                  Dừng quét
                </button>
              )}
            </div>
          </div>

          {/* Công tắc bật/tắt ⚡ Lọc nhanh bằng Gemini Turbo + Trạng thái Khóa & Nút Test Key */}
          <div className="flex flex-col gap-3 rounded-xl border border-amber-200/80 bg-gradient-to-r from-amber-50/70 via-white to-indigo-50/50 p-3.5 lg:flex-row lg:items-center lg:justify-between">
            <div className="flex items-start gap-3">
              <button
                type="button"
                role="switch"
                aria-checked={geminiTurbo}
                disabled={scanning}
                onClick={handleToggleGeminiTurbo}
                className={`relative mt-0.5 inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors focus:outline-none disabled:opacity-50 ${
                  geminiTurbo ? 'bg-amber-500' : 'bg-slate-300'
                }`}
              >
                <span
                  className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform ${
                    geminiTurbo ? 'translate-x-6' : 'translate-x-1'
                  }`}
                />
              </button>
              <div>
                <div className="flex flex-wrap items-center gap-2 text-xs font-bold text-slate-900">
                  <Zap
                    className={`h-4 w-4 ${
                      geminiTurbo ? 'fill-amber-500 text-amber-500' : 'text-slate-400'
                    }`}
                  />
                  <span>⚡ Lọc nhanh bằng Gemini Turbo</span>
                  <span
                    className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                      geminiTurbo
                        ? 'bg-amber-100 text-amber-800 border border-amber-300'
                        : 'bg-slate-100 text-slate-600'
                    }`}
                  >
                    {geminiTurbo ? 'ĐANG BẬT' : 'ĐANG TẮT'}
                  </span>
                </div>
                <p className="mt-0.5 text-[11px] text-slate-600">
                  {geminiTurbo
                    ? 'Gửi lô 16 ảnh nén 320px qua Gemini Multi-Model Router — xoay vòng đa model chống nghẽn 429/503 & tự lọc ảnh rác.'
                    : 'Chạy AI Local Offline trên máy (kèm tùy chọn hỏi Gemini Router riêng các ảnh khó).'}
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 text-xs">
              {geminiConfig?.hasDefaultKey ? (
                <span className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 py-1.5 text-[11px] font-semibold text-emerald-800">
                  <KeyRound className="h-3.5 w-3.5 text-emerald-600" />
                  ✅ Đã nạp sẵn khóa Gemini từ máy chủ ({geminiConfig.maskedKey})
                </span>
              ) : geminiConfigError ? (
                <span
                  title={geminiConfigError}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1.5 text-[11px] font-medium text-rose-700"
                >
                  <KeyRound className="h-3.5 w-3.5" />
                  ⚠️ {geminiConfigError}
                </span>
              ) : (
                <span className="inline-flex items-center gap-1.5 rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-[11px] font-medium text-amber-800">
                  <KeyRound className="h-3.5 w-3.5" />
                  Chưa có khóa mặc định trong backend/.env
                </span>
              )}

              <button
                type="button"
                disabled={testingKey || scanning}
                onClick={handleTestGeminiKey}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-[11px] font-semibold text-slate-700 shadow-xs transition hover:bg-slate-50 disabled:opacity-50"
              >
                {testingKey ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-indigo-600" />
                ) : (
                  <PlugZap className="h-3.5 w-3.5 text-indigo-600" />
                )}
                🔌 Kiểm tra Key
              </button>
            </div>
          </div>

          {keyTestResult && (
            <div
              className={`rounded-xl border px-3.5 py-2 text-xs ${
                keyTestResult.ok
                  ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                  : 'border-rose-200 bg-rose-50 text-rose-700'
              }`}
            >
              {keyTestResult.ok ? (
                <span>
                  ✅ Kết nối Gemini thành công! Giao thức:{' '}
                  <strong>{keyTestResult.provider}</strong> • Model:{' '}
                  <strong>{keyTestResult.model}</strong> • Độ trễ:{' '}
                  <strong>{keyTestResult.latencyMs}ms</strong>
                  {keyTestResult.poolSummary && (
                    <>
                      {' '}
                      • Router Pool:{' '}
                      <strong className="text-indigo-700">
                        {keyTestResult.poolSummary}
                      </strong>
                    </>
                  )}
                </span>
              ) : (
                <span>❌ Lỗi kiểm tra Key: {keyTestResult.error}</span>
              )}
            </div>
          )}

          {/* Chọn nhanh thư mục đã tải trong backend/downloads */}
          {downloadedHotels.length > 0 && (
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className="inline-flex items-center gap-1 font-medium text-slate-500">
                <FolderClock className="h-3.5 w-3.5 text-amber-500" />
                Chọn nhanh:
              </span>
              {downloadedHotels.slice(0, 6).map((h) => {
                const isActive = rootDirPath === h.outputPath;
                return (
                  <button
                    key={h.hotelFolder}
                    type="button"
                    disabled={scanning}
                    onClick={() => {
                      hasManualPathRef.current = true;
                      setRootDirPath(h.outputPath);
                    }}
                    className={`rounded-lg border px-2.5 py-1 text-[11px] font-medium transition ${
                      isActive
                        ? 'border-indigo-500 bg-indigo-50 text-indigo-700'
                        : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100'
                    }`}
                  >
                    {h.hotelFolder} ({h.imageCount})
                  </button>
                );
              })}
            </div>
          )}

          {/* Tùy chọn nâng cao (Dual-Crop & Gemini Vision fallback) */}
          <div className="border-t border-slate-100 pt-3">
            <button
              type="button"
              onClick={() => setShowAdvanced((p) => !p)}
              className="inline-flex items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100"
            >
              <Settings2 className="h-3.5 w-3.5 text-slate-500" />
              <span>⚙️ Tùy chọn AI nâng cao</span>
              <span className="text-slate-400">
                ({useCenterCrop ? 'Dual-Crop BẬT' : 'Single-Crop'} •{' '}
                {enableGemini ? 'Gemini Fallback BẬT' : '100% Offline'})
              </span>
              {showAdvanced ? (
                <ChevronUp className="h-3.5 w-3.5 text-slate-400" />
              ) : (
                <ChevronDown className="h-3.5 w-3.5 text-slate-400" />
              )}
            </button>

            {showAdvanced && (
              <div className="mt-3 space-y-3 rounded-xl border border-slate-200 bg-slate-50 p-4 text-xs text-slate-700">
                <label className="flex cursor-pointer items-center gap-2.5 select-none">
                  <input
                    type="checkbox"
                    disabled={scanning}
                    checked={useCenterCrop}
                    onChange={(e) => setUseCenterCrop(e.target.checked)}
                    className="h-4 w-4 rounded border-slate-300 text-indigo-600"
                  />
                  <span>
                    Bật <strong>Dual-Crop vùng trung tâm (70%)</strong> — giúp tách chính xác ảnh Studio/Căn hộ có cả giường ngủ lẫn bếp hoặc sofa
                  </span>
                </label>

                <div className="space-y-2 border-t border-slate-200 pt-3">
                  <label className="flex cursor-pointer items-center gap-2.5 select-none">
                    <input
                      type="checkbox"
                      disabled={scanning}
                      checked={enableGemini}
                      onChange={(e) => setEnableGemini(e.target.checked)}
                      className="h-4 w-4 rounded border-slate-300 text-indigo-600"
                    />
                    <span>
                      Dùng <strong>Gemini Flash</strong> kiểm tra lại riêng các ảnh khó (<code>⚠️ Cần kiểm tra</code>) — không bắt buộc
                    </span>
                  </label>

                  {enableGemini && (
                    <input
                      type="password"
                      disabled={scanning}
                      value={geminiApiKey}
                      onChange={(e) => setGeminiApiKey(e.target.value)}
                      placeholder="Khóa tùy chỉnh (AQ.... hoặc AIza...) — để trống sẽ dùng khóa mặc định từ máy chủ"
                      className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-800 placeholder-slate-400 focus:border-indigo-500 focus:outline-none"
                    />
                  )}
                </div>
              </div>
            )}
          </div>
        </form>

        {/* Thanh tiến độ thời gian thực */}
        {progress && (scanning || progress.phase === 'completed') && (
          <div className="mt-4 space-y-2 rounded-xl border border-indigo-200 bg-indigo-50/50 p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex items-center gap-2 font-semibold text-indigo-950">
                {scanning && (
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-indigo-600" />
                )}
                <span>{progress.message}</span>
              </div>
              <div className="flex flex-wrap items-center gap-2 text-[11px] font-semibold">
                <span className="rounded bg-white px-2 py-0.5 text-indigo-700 border border-indigo-200">
                  {progress.modelName}
                </span>
                {typeof progress.congestionCount === 'number' &&
                  progress.congestionCount > 0 && (
                    <span className="rounded bg-amber-100 px-2 py-0.5 text-amber-800 border border-amber-200">
                      Chuyển tải nghẽn: {progress.congestionCount}
                    </span>
                  )}
                {progress.total > 0 && (
                  <span className="text-indigo-800">
                    {progress.processed}/{progress.total} ảnh ({progress.percent}%)
                  </span>
                )}
                {progress.imagesPerSecond > 0 && (
                  <span className="text-emerald-700">
                    {progress.imagesPerSecond} ảnh/giây
                  </span>
                )}
              </div>
            </div>

            <div className="h-2 w-full overflow-hidden rounded-full bg-indigo-100">
              <div
                className={`h-full transition-all duration-200 ${
                  progress.phase === 'completed'
                    ? 'bg-emerald-500'
                    : 'bg-indigo-600'
                }`}
                style={{ width: `${Math.min(100, progress.percent || 0)}%` }}
              />
            </div>
          </div>
        )}

        {scanError && (
          <div className="mt-4 rounded-xl border border-rose-200 bg-rose-50 px-4 py-2.5 text-xs text-rose-700">
            {scanError}
          </div>
        )}
      </section>

      {/* 2. Không gian duyệt & chỉnh sửa phân loại */}
      {scanResult && activeItems.length > 0 && (
        <section className="space-y-4 rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
          {/* Header & Thanh Undo + Chuyển hàng loạt */}
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-4">
            <div>
              <h3 className="text-base font-bold text-slate-900">
                Kết quả phân loại:{' '}
                <span className="text-indigo-600">{scanResult.rootFolderName}</span>
              </h3>
              <p className="text-xs text-slate-500">
                Tổng <strong>{activeItems.length}</strong> ảnh đang giữ
                {removedIds.length > 0 && (
                  <span className="text-rose-600">
                    {' '}
                    (đã bỏ {removedIds.length})
                  </span>
                )}{' '}
                • Model: <code>{scanResult.modelUsed}</code> •{' '}
                {(scanResult.durationMs / 1000).toFixed(1)}s
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={handleUndo}
                disabled={undoStack.length === 0}
                title="Hoàn tác (Ctrl+Z / Cmd+Z)"
                className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-semibold transition ${
                  undoStack.length > 0
                    ? 'border-amber-300 bg-amber-50 text-amber-800 hover:bg-amber-100'
                    : 'cursor-not-allowed border-slate-200 bg-slate-50 text-slate-400 opacity-60'
                }`}
              >
                <Undo2 className="h-3.5 w-3.5" />
                ↩️ Hoàn tác{undoStack.length > 0 ? ` (${undoStack.length})` : ''}
              </button>

              <button
                type="button"
                onClick={handleSelectAllFiltered}
                className="inline-flex items-center gap-1 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                <CheckSquare className="h-3.5 w-3.5 text-indigo-600" />
                Chọn tất cả ({filteredItems.length})
              </button>

              {selectedIds.length > 0 && (
                <button
                  type="button"
                  onClick={handleClearSelection}
                  className="inline-flex items-center gap-1 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-50"
                >
                  Bỏ chọn ({selectedIds.length})
                </button>
              )}
            </div>
          </div>

          {/* Thanh chuyển nhóm hàng loạt khi đã chọn nhiều ảnh */}
          {selectedIds.length > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-indigo-200 bg-indigo-50/70 px-4 py-2.5 text-xs">
              <div className="font-semibold text-indigo-950">
                Đang chọn <strong>{selectedIds.length}</strong> ảnh:
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <select
                  value={bulkTargetCategory}
                  onChange={(e) =>
                    setBulkTargetCategory(e.target.value as SceneCategoryKey)
                  }
                  className="rounded-lg border border-indigo-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-800 focus:outline-none"
                >
                  {SCENE_CATEGORIES.map((c) => (
                    <option key={c.key} value={c.key}>
                      {c.labelVi}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={handleBulkMoveCategory}
                  className="inline-flex items-center gap-1 rounded-lg bg-indigo-600 px-3 py-1.5 font-semibold text-white hover:bg-indigo-700"
                >
                  <ArrowRightLeft className="h-3.5 w-3.5" />
                  Chuyển nhóm hàng loạt
                </button>
                <button
                  type="button"
                  onClick={() =>
                    handleSoftRemoveItems(
                      selectedIds,
                      `${selectedIds.length} ảnh đã chọn`,
                    )
                  }
                  className="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-rose-50 px-3 py-1.5 font-semibold text-rose-700 hover:bg-rose-100"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  Bỏ {selectedIds.length} ảnh
                </button>
              </div>
            </div>
          )}

          {/* Thanh Filter Pills khớp chuẩn OTA + Cần kiểm tra */}
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => setActiveFilter('ALL')}
              className={`rounded-full px-3.5 py-1.5 text-xs font-semibold transition ${
                activeFilter === 'ALL'
                  ? 'bg-indigo-600 text-white shadow-xs'
                  : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
              }`}
            >
              Tất cả ({activeItems.length})
            </button>

            <button
              type="button"
              onClick={() => setActiveFilter('NEEDS_REVIEW')}
              className={`inline-flex items-center gap-1 rounded-full border px-3.5 py-1.5 text-xs font-semibold transition ${
                activeFilter === 'NEEDS_REVIEW'
                  ? 'border-amber-600 bg-amber-500 text-white shadow-xs'
                  : needsReviewCount > 0
                    ? 'border-amber-300 bg-amber-50 text-amber-800 hover:bg-amber-100'
                    : 'border-slate-200 bg-slate-50 text-slate-400'
              }`}
            >
              <AlertTriangle className="h-3.5 w-3.5" />
              Cần kiểm tra ({needsReviewCount})
            </button>

            {junkCount > 0 && (
              <button
                type="button"
                onClick={() => setActiveFilter('JUNK')}
                className={`inline-flex items-center gap-1 rounded-full border px-3.5 py-1.5 text-xs font-semibold transition ${
                  activeFilter === 'JUNK'
                    ? 'border-rose-600 bg-rose-600 text-white shadow-xs'
                    : 'border-rose-300 bg-rose-50 text-rose-700 hover:bg-rose-100'
                }`}
              >
                <Ban className="h-3.5 w-3.5" />
                Ảnh rác / QC ({junkCount})
              </button>
            )}

            {SCENE_CATEGORIES.map((cat) => {
              const count = categoryCounts[cat.key] || 0;
              const isActive = activeFilter === cat.key;
              return (
                <button
                  key={cat.key}
                  type="button"
                  onClick={() => setActiveFilter(cat.key)}
                  className={`rounded-full px-3 py-1.5 text-xs font-semibold transition ${
                    isActive
                      ? 'bg-blue-600 text-white shadow-xs'
                      : count > 0
                        ? 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                        : 'bg-slate-50 text-slate-400 hover:bg-slate-100'
                  }`}
                >
                  {cat.shortLabelVi} ({count})
                </button>
              );
            })}
          </div>

          {/* Lưới thẻ ảnh phân loại */}
          {filteredItems.length > 0 ? (
            <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
              {filteredItems.map((item, idx) => {
                const isSelected = selectedIdSet.has(item.id);
                const isExcludedJunk = junkExcludedIdSet.has(item.id);
                const confPct = Math.round(item.confidence * 100);
                const runnerPct = Math.round(item.runnerUpConfidence * 100);
                const runnerMeta = SCENE_CAT_MAP[item.runnerUpCategory];

                return (
                  <div
                    key={item.id}
                    className={`group flex flex-col overflow-hidden rounded-xl border bg-white transition ${
                      isExcludedJunk
                        ? 'border-rose-300 bg-rose-50/30 opacity-75'
                        : isSelected
                          ? 'border-indigo-500 ring-2 ring-indigo-500/20'
                          : item.needsReview
                            ? 'border-amber-300 bg-amber-50/20'
                            : 'border-slate-200 hover:border-slate-300'
                    }`}
                  >
                    {/* Thumbnail */}
                    <div
                      onClick={() => setLightboxIdx(idx)}
                      className="relative aspect-[4/3] cursor-pointer overflow-hidden bg-slate-100"
                    >
                      <img
                        src={item.previewUrl}
                        alt={item.fileName}
                        loading="lazy"
                        className="h-full w-full object-cover transition duration-200 group-hover:scale-105"
                      />

                      {/* Checkbox multi-select */}
                      <input
                        type="checkbox"
                        checked={isSelected}
                        onClick={(e) => e.stopPropagation()}
                        onChange={() => toggleSelectItem(item.id)}
                        className="absolute left-2 top-2 h-4 w-4 cursor-pointer rounded border-slate-300 text-indigo-600 shadow"
                      />

                      {/* Nút bỏ ảnh */}
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleSoftRemoveItems([item.id], `"${item.fileName}"`);
                        }}
                        title="Bỏ ảnh này khỏi danh sách xuất (Ctrl+Z để hoàn tác)"
                        className="absolute right-2 top-2 flex h-6 w-6 items-center justify-center rounded-full bg-rose-600/90 text-white opacity-0 shadow transition hover:bg-rose-700 group-hover:opacity-100"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>

                      {/* Badge độ tin cậy & Gemini */}
                      <div className="absolute bottom-2 left-2 flex flex-wrap items-center gap-1">
                        <span
                          className={`rounded-md px-1.5 py-0.5 text-[10px] font-bold shadow-xs ${
                            item.needsReview
                              ? 'bg-amber-500 text-white'
                              : confPct >= 65
                                ? 'bg-emerald-600/90 text-white'
                                : 'bg-slate-900/80 text-white'
                          }`}
                        >
                          {confPct}%
                        </span>
                        {item.refinedByGemini && (
                          <span className="inline-flex items-center gap-0.5 rounded-md bg-indigo-600/90 px-1.5 py-0.5 text-[10px] font-semibold text-white">
                            <Sparkles className="h-2.5 w-2.5" />
                            Gemini
                          </span>
                        )}
                        {isExcludedJunk && (
                          <span className="inline-flex items-center gap-0.5 rounded-md bg-rose-600/95 px-1.5 py-0.5 text-[10px] font-bold text-white">
                            Rác/QC
                          </span>
                        )}
                      </div>
                    </div>

                    {/* Metadata + Dropdown đổi nhóm */}
                    <div className="flex flex-1 flex-col justify-between gap-2 p-2.5 text-xs">
                      <div className="space-y-1">
                        <div className="flex items-center justify-between gap-1.5">
                          <span
                            className="truncate rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold text-slate-700"
                            title={`Thư mục gốc: ${item.sourceFolder}`}
                          >
                            📁 {item.sourceFolder}
                          </span>
                          <span className="shrink-0 text-[10px] text-slate-400">
                            {item.width}×{item.height}
                          </span>
                        </div>
                        <div
                          className="truncate text-[11px] font-medium text-slate-700"
                          title={item.relativePath}
                        >
                          {item.fileName}
                        </div>
                      </div>

                      <div className="space-y-1.5">
                        <select
                          value={item.category}
                          onChange={(e) => {
                            const nextCat = e.target.value as SceneCategoryKey;
                            changeItemCategory(item.id, nextCat);
                            if (nextCat !== 'other' && isExcludedJunk) {
                              setJunkExcludedIds((prev) =>
                                prev.filter((id) => id !== item.id),
                              );
                            }
                          }}
                          className="w-full rounded-lg border border-slate-200 bg-slate-50 px-2 py-1.5 text-[11px] font-semibold text-slate-800 focus:border-indigo-500 focus:bg-white focus:outline-none"
                        >
                          {SCENE_CATEGORIES.map((c) => (
                            <option key={c.key} value={c.key}>
                              {c.labelVi}
                            </option>
                          ))}
                        </select>

                        {(item.isJunk || isExcludedJunk) && (
                          <button
                            type="button"
                            onClick={() =>
                              setJunkExcludedIds((prev) =>
                                prev.includes(item.id)
                                  ? prev.filter((id) => id !== item.id)
                                  : [...prev, item.id],
                              )
                            }
                            className={`w-full rounded-lg border px-2 py-1 text-[10px] font-semibold transition ${
                              isExcludedJunk
                                ? 'border-emerald-300 bg-emerald-50 text-emerald-700 hover:bg-emerald-100'
                                : 'border-rose-300 bg-rose-50 text-rose-700 hover:bg-rose-100'
                            }`}
                          >
                            {isExcludedJunk
                              ? '↩️ Giữ lại ảnh này khi xuất'
                              : '🚫 Loại ảnh rác khi xuất'}
                          </button>
                        )}

                        {item.runnerUpCategory !== item.category &&
                          runnerMeta && (
                            <button
                              type="button"
                              onClick={() =>
                                changeItemCategory(
                                  item.id,
                                  item.runnerUpCategory,
                                )
                              }
                              title={`Đổi nhanh sang nhóm đứng thứ 2 (${runnerMeta.labelVi})`}
                              className="w-full truncate rounded-lg border border-slate-200 bg-white px-2 py-1 text-left text-[10px] font-medium text-slate-600 transition hover:border-indigo-300 hover:bg-indigo-50 hover:text-indigo-700"
                            >
                              ➔ Gợi ý #2: {runnerMeta.shortLabelVi} ({runnerPct}%)
                            </button>
                          )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="rounded-xl border border-dashed border-slate-200 py-10 text-center text-xs text-slate-500">
              Không có ảnh nào trong bộ lọc hiện tại.
            </div>
          )}

          {/* 3. Khu vực Xuất thư mục đã phân loại */}
          <div className="mt-4 space-y-4 rounded-xl border border-emerald-200 bg-emerald-50/50 p-4">
            <div className="flex items-center gap-2 text-sm font-bold text-emerald-950">
              <FolderTree className="h-4 w-4 text-emerald-600" />
              Xuất thư mục kết quả đã phân loại
            </div>

            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              <label
                className={`flex cursor-pointer items-start gap-2.5 rounded-xl border p-3 text-xs transition ${
                  structureMode === 'ota_tree'
                    ? 'border-emerald-600 bg-white shadow-xs'
                    : 'border-slate-200 bg-white/60 hover:bg-white'
                }`}
              >
                <input
                  type="radio"
                  name="structureMode"
                  checked={structureMode === 'ota_tree'}
                  onChange={() => setStructureMode('ota_tree')}
                  className="mt-0.5 text-emerald-600"
                />
                <span>
                  <span className="block font-bold text-slate-900">
                    Chế độ 1: Cây danh mục chuẩn OTA (Mặc định)
                  </span>
                  <span className="mt-0.5 block text-[11px] text-slate-500">
                    <code>01_Exterior</code>, <code>02_Rooms/Bedroom</code>,{' '}
                    <code>02_Rooms/Living_Room</code>, <code>03_Dining_Food</code>...
                  </span>
                </span>
              </label>

              <label
                className={`flex cursor-pointer items-start gap-2.5 rounded-xl border p-3 text-xs transition ${
                  structureMode === 'flat_space'
                    ? 'border-emerald-600 bg-white shadow-xs'
                    : 'border-slate-200 bg-white/60 hover:bg-white'
                }`}
              >
                <input
                  type="radio"
                  name="structureMode"
                  checked={structureMode === 'flat_space'}
                  onChange={() => setStructureMode('flat_space')}
                  className="mt-0.5 text-emerald-600"
                />
                <span>
                  <span className="block font-bold text-slate-900">
                    Chế độ 2: Phẳng theo không gian (Tiện cho Google Flow)
                  </span>
                  <span className="mt-0.5 block text-[11px] text-slate-500">
                    <code>Exterior</code>, <code>Bedroom</code>,{' '}
                    <code>Living_Room</code>, <code>Bathroom</code>... (chỉ tạo thư mục có ảnh)
                  </span>
                </span>
              </label>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-4 border-t border-emerald-200/70 pt-3 text-xs">
              <div className="flex flex-wrap items-center gap-5">
                <label className="flex cursor-pointer items-center gap-2 select-none text-slate-700">
                  <input
                    type="checkbox"
                    checked={keepRoomFolderPrefix}
                    onChange={(e) => setKeepRoomFolderPrefix(e.target.checked)}
                    className="h-4 w-4 rounded border-slate-300 text-emerald-600"
                  />
                  <span>
                    Giữ tiền tố tên hạng phòng gốc trong tên file (VD:{' '}
                    <code>Deluxe_Double_Bedroom_001.jpg</code>)
                  </span>
                </label>

                <label className="flex items-center gap-2 text-slate-700">
                  <span className="font-medium">Thao tác:</span>
                  <select
                    value={operationMode}
                    onChange={(e) =>
                      setOperationMode(e.target.value as SceneOperationMode)
                    }
                    className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs font-semibold text-slate-800"
                  >
                    <option value="copy">
                      Copy sang thư mục mới (&lt;root&gt;_Classified) — An toàn
                    </option>
                    <option value="move">
                      Move (Di chuyển vào &lt;root&gt;_Classified)
                    </option>
                  </select>
                </label>
              </div>

              <button
                type="button"
                disabled={applying || exportableItems.length === 0}
                onClick={handleApplyExport}
                className="inline-flex items-center gap-2 rounded-xl bg-emerald-600 px-5 py-2.5 text-xs font-bold text-white shadow-sm transition hover:bg-emerald-700 disabled:opacity-50"
              >
                {applying ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <CheckCircle2 className="h-4 w-4" />
                )}
                {applying
                  ? 'Đang xuất thư mục...'
                  : `✅ Áp dụng & Xuất thư mục đã phân loại (${exportableItems.length} ảnh${
                      junkExcludedIds.length > 0
                        ? `, bỏ ${junkExcludedIds.length} rác`
                        : ''
                    })`}
              </button>
            </div>

            {applyResult && (
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-emerald-300 bg-white p-3.5 text-xs text-slate-800">
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="font-bold text-emerald-800">
                    🎉 Đã xuất {applyResult.totalProcessed} ảnh vào{' '}
                    {Object.keys(applyResult.folderCounts).length} thư mục!
                  </div>
                  <div className="truncate font-mono text-[11px] text-slate-600">
                    {applyResult.outputDir}
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={handleCopyOutputPath}
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 font-semibold text-slate-700 hover:bg-slate-100"
                  >
                    {copiedOutPath ? (
                      <>
                        <Check className="h-3.5 w-3.5 text-emerald-600" />
                        Đã copy
                      </>
                    ) : (
                      <>
                        <Copy className="h-3.5 w-3.5" />
                        Copy đường dẫn
                      </>
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => openImageToolsLocalFolder(applyResult.outputDir)}
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 font-semibold text-slate-700 hover:bg-slate-100"
                  >
                    <FolderOpen className="h-3.5 w-3.5 text-amber-500" />
                    Mở thư mục
                  </button>
                  {onGoToGoogleFlow && (
                    <button
                      type="button"
                      onClick={() => onGoToGoogleFlow(applyResult.outputDir)}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3.5 py-1.5 font-semibold text-white hover:bg-blue-700"
                    >
                      <Wand2 className="h-3.5 w-3.5" />
                      Chuyển sang Bước 3 (Google Flow)
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>
        </section>
      )}

      {/* Lightbox xem ảnh lớn & chỉnh nhanh */}
      {activeLightboxItem && (
        <div
          onClick={() => setLightboxIdx(null)}
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/90 p-4 backdrop-blur-xs"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="flex max-h-[94vh] w-full max-w-5xl flex-col overflow-hidden rounded-2xl bg-slate-900 text-white shadow-2xl"
          >
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 px-4 py-3">
              <div className="min-w-0">
                <div className="truncate text-sm font-bold">
                  {activeLightboxItem.fileName}
                </div>
                <div className="text-xs text-slate-400">
                  Nguồn: {activeLightboxItem.sourceFolder} •{' '}
                  {activeLightboxItem.width}×{activeLightboxItem.height} • Tin cậy{' '}
                  {Math.round(activeLightboxItem.confidence * 100)}%
                </div>
              </div>

              <div className="flex items-center gap-2">
                <select
                  value={activeLightboxItem.category}
                  onChange={(e) =>
                    changeItemCategory(
                      activeLightboxItem.id,
                      e.target.value as SceneCategoryKey,
                    )
                  }
                  className="rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-xs font-semibold text-white"
                >
                  {SCENE_CATEGORIES.map((c) => (
                    <option key={c.key} value={c.key}>
                      {c.labelVi}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={() => setLightboxIdx(null)}
                  className="rounded-lg bg-slate-800 p-1.5 text-slate-300 hover:bg-slate-700 hover:text-white"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>

            <div className="relative flex flex-1 items-center justify-center bg-black p-4">
              {filteredItems.length > 1 && (
                <button
                  type="button"
                  onClick={() =>
                    setLightboxIdx(
                      ((lightboxIdx ?? 0) - 1 + filteredItems.length) %
                        filteredItems.length,
                    )
                  }
                  className="absolute left-3 top-1/2 -translate-y-1/2 rounded-full bg-slate-900/80 p-2 text-white hover:bg-slate-800"
                >
                  <ChevronLeft className="h-6 w-6" />
                </button>
              )}

              <img
                src={getScenePreviewUrl(activeLightboxItem.filePath, {
                  full: true,
                })}
                alt={activeLightboxItem.fileName}
                className="max-h-[78vh] max-w-full rounded-lg object-contain"
              />

              {filteredItems.length > 1 && (
                <button
                  type="button"
                  onClick={() =>
                    setLightboxIdx(
                      ((lightboxIdx ?? 0) + 1) % filteredItems.length,
                    )
                  }
                  className="absolute right-3 top-1/2 -translate-y-1/2 rounded-full bg-slate-900/80 p-2 text-white hover:bg-slate-800"
                >
                  <ChevronRight className="h-6 w-6" />
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Toast Hoàn tác */}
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
            className="shrink-0 rounded-lg bg-amber-400 px-2.5 py-1 font-bold text-slate-950 hover:bg-amber-300"
          >
            Hoàn tác
          </button>
          <button
            type="button"
            onClick={() => setUndoToast(null)}
            className="rounded p-0.5 text-slate-400 hover:bg-slate-800 hover:text-white"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}
    </div>
  );
};
