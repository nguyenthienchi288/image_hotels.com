import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import JSZip from 'jszip';
import { TaskApiToggleBar } from './TaskApiToggleBar';
import { JobExecutionBar } from './common/JobExecutionBar';
import {
  Check,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  CopyCheck,
  Download,
  Folder,
  FolderClock,
  FolderOpen,
  FolderUp,
  Globe,
  HardDriveDownload,
  Loader2,
  Pencil,
  RefreshCw,
  RotateCcw,
  Search,
  Settings2,
  Sparkles,
  Trash2,
} from 'lucide-react';
import {
  applyRenameOnDisk,
  cleanDuplicatesOnDisk,
  exportRootFolderZip,
  fetchHotelFilesForRenamer,
  fetchLocalFolderFilesForRenamer,
  getLightThumbUrl,
  listDownloadedHotels,
  scanDuplicatesOnDisk,
  translateFolderNames,
  translateRenameFolderDual,
} from '../services/api';
import { useActiveFolder } from '../context/ActiveFolderContext';
import { FolderDualActionBar } from './common/FolderDualActionBar';
import { ListPaginationBar } from './ListPaginationBar';
import {
  AutoRenameConfig,
  DeduplicateScope,
  DownloadedHotelSummary,
  FolderOutputMode,
  FolderPrefixFormat,
  ImageFingerprint,
  RenamerHandoffBatch,
  ToastMessage,
  WorkspaceImageFile,
} from '../types';
import {
  formatBytes,
  getExtension,
  naturalCompareVi,
  scanDataTransferItems,
  scanInputFileList,
} from '../utils/folderScanner';
import {
  clusterDuplicateFingerprints,
  computeBrowserFingerprints,
} from '../utils/imageHasher';

interface BatchImageRenamerProps {
  incomingBatch: RenamerHandoffBatch | null;
  onNotify: (type: ToastMessage['type'], text: string) => void;
  onDiskRenamed?: () => void;
}

interface PreviewEntry {
  item: WorkspaceImageFile;
  parentRelDir: string;
  originalDirectFolderName: string;
  directFolderName: string;
  translatedDirPath: string;
  newFileName: string;
  newRelativePath: string;
}

interface FolderGroup {
  groupKey: string;
  originalDirectFolderName: string;
  directFolderName: string;
  translatedDirPath: string;
  isManuallyEdited: boolean;
  entries: PreviewEntry[];
}

const DEFAULT_FORMULA: AutoRenameConfig = {
  enabled: true,
  separator: '',
  padLength: 1,
  startNumber: 1,
  suffix: '_ai.jpg',
};

const PRESERVED_ACRONYMS = new Set([
  'TV',
  'TVs',
  'VIP',
  'SPA',
  'BBQ',
  'AI',
  'AC',
  'LED',
  'USB',
  '1K',
  '2K',
  '4K',
]);

function sanitizeSuffix(raw: string): string {
  const cleaned = (raw || '_ai.jpg')
    .normalize('NFC')
    .replace(/[<>:"/\\|?*]+/g, '')
    .trim();
  if (!cleaned) return '_ai.jpg';
  if (/\.(jpe?g)$/i.test(cleaned)) return cleaned;
  return `${cleaned.replace(/\.+$/, '')}.jpg`;
}

function sanitizeFolderSegment(raw: string): string {
  return (raw || '')
    .normalize('NFC')
    .replace(/[<>:"/\\|?*]+/g, '-')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[.\s-]+|[.\s-]+$/g, '');
}

function formatFolderPrefixForFile(
  folderName: string,
  format: FolderPrefixFormat,
): string {
  const clean = sanitizeFolderSegment(folderName) || 'Folder';
  if (format === 'keep') {
    return clean;
  }
  if (format === 'underscore') {
    const underscored = clean
      .replace(/[\s\-]+/g, '_')
      .replace(/_+/g, '_')
      .replace(/^_+|_+$/g, '');
    return underscored || 'Folder';
  }
  const tokens = clean.split(/[\s\-_]+/).filter(Boolean);
  const joined = tokens
    .map((token) => {
      if (PRESERVED_ACRONYMS.has(token)) return token;
      const matchedAcronym = Array.from(PRESERVED_ACRONYMS).find(
        (acr) => acr.toLowerCase() === token.toLowerCase(),
      );
      if (matchedAcronym) return matchedAcronym;
      const firstAlpha = token.search(/\p{L}/u);
      if (firstAlpha === -1) return token;
      return (
        token.slice(0, firstAlpha) +
        token.charAt(firstAlpha).toUpperCase() +
        token.slice(firstAlpha + 1)
      );
    })
    .join('');
  return joined || 'Folder';
}

function needsTranslationOrCleanup(
  names: string[],
  stripCount: boolean,
): boolean {
  return names.some((name) => {
    const nfc = (name || '').normalize('NFC');
    if (/[^\x00-\x7F]/.test(nfc)) return true;
    if (stripCount && /\(\d+\)\s*$/.test(nfc)) return true;
    return false;
  });
}

const LazyThumb: React.FC<{
  item: WorkspaceImageFile;
  alt: string;
}> = ({ item, alt }) => {
  const [src, setSrc] = useState<string>('');

  useEffect(() => {
    if (item.file) {
      const objUrl = URL.createObjectURL(item.file);
      setSrc(objUrl);
      return () => {
        URL.revokeObjectURL(objUrl);
      };
    }
    if (item.remoteUrl) {
      setSrc(getLightThumbUrl(item.remoteUrl, 280));
    }
    return undefined;
  }, [item]);

  if (!src) {
    return <div className="h-10 w-14 shrink-0 rounded bg-slate-100" />;
  }

  return (
    <img
      src={src}
      alt={alt}
      loading="lazy"
      decoding="async"
      className="h-10 w-14 shrink-0 rounded border border-slate-200 bg-slate-100 object-cover"
    />
  );
};

export const BatchImageRenamer: React.FC<BatchImageRenamerProps> = ({
  incomingBatch,
  onNotify,
  onDiskRenamed,
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const translateReqIdRef = useRef(0);
  const dedupReqIdRef = useRef(0);

  const [rootFolderName, setRootFolderName] = useState('ThuMucAnh');
  const [sourceLabel, setSourceLabel] = useState<string>('');
  const [sourceHotelFolder, setSourceHotelFolder] = useState<
    string | undefined
  >(undefined);
  const [sourceLocalPath, setSourceLocalPath] = useState<string | undefined>(
    undefined,
  );
  const [rawFiles, setRawFiles] = useState<WorkspaceImageFile[]>([]);
  const [isDragging, setIsDragging] = useState(false);
  const [isScanning, setIsScanning] = useState(false);

  const [downloadedFolders, setDownloadedFolders] = useState<
    DownloadedHotelSummary[]
  >([]);
  const [isLoadingDownloadsList, setIsLoadingDownloadsList] = useState(false);
  const [diskPathInput, setDiskPathInput] = useState('');
  const [isLoadingDiskFolder, setIsLoadingDiskFolder] = useState(false);

  const [showAdvanced, setShowAdvanced] = useState(false);
  const [includeJpeg, setIncludeJpeg] = useState(true);
  const [formula, setFormula] = useState<AutoRenameConfig>(DEFAULT_FORMULA);
  const [zipMode, setZipMode] = useState<'preserve' | 'flatten'>('preserve');

  const [autoTranslateEnabled, setAutoTranslateEnabled] = useState(true);
  const [stripTrailingCount, setStripTrailingCount] = useState(true);
  const [folderPrefixFormat, setFolderPrefixFormat] =
    useState<FolderPrefixFormat>('pascal');

  const [translatedFolderMap, setTranslatedFolderMap] = useState<
    Record<string, string>
  >({});
  const [manualFolderOverrides, setManualFolderOverrides] = useState<
    Record<string, string>
  >({});
  const [manualRootName, setManualRootName] = useState('');
  const [editingGroupKey, setEditingGroupKey] = useState<string | null>(null);
  const [isEditingRoot, setIsEditingRoot] = useState(false);
  const [isTranslating, setIsTranslating] = useState(false);
  const [translatingCount, setTranslatingCount] = useState(0);

  const [autoDedupEnabled, setAutoDedupEnabled] = useState(false);
  const [dedupScope, setDedupScope] = useState<DeduplicateScope>('all');
  const [dedupThreshold, setDedupThreshold] = useState<number>(82);
  const [dedupFingerprints, setDedupFingerprints] = useState<
    ImageFingerprint[]
  >([]);
  const [isScanningDedup, setIsScanningDedup] = useState(false);
  const [dedupProgress, setDedupProgress] = useState({ done: 0, total: 0 });

  const [searchQuery, setSearchQuery] = useState('');
  const [expandedGroups, setExpandedGroups] = useState<Record<string, boolean>>(
    {},
  );
  const [visibleGroupCount, setVisibleGroupCount] = useState(25);
  const [entryLimitsByGroup, setEntryLimitsByGroup] = useState<
    Record<string, number>
  >({});

  useEffect(() => {
    setVisibleGroupCount(25);
    setEntryLimitsByGroup({});
  }, [rawFiles, searchQuery]);
  const [isExporting, setIsExporting] = useState(false);
  const [exportPct, setExportPct] = useState(0);
  const [isApplyingDisk, setIsApplyingDisk] = useState(false);
  const {
    activeRootFolderPath,
    tryResolveDroppedFolder,
    refreshFolderInfo,
    refreshSnapshots,
  } = useActiveFolder();
  const [dualBusy, setDualBusy] = useState<FolderOutputMode | null>(null);
  const [lastDualSnapshotId, setLastDualSnapshotId] = useState<string | null>(null);
  const [lastDualStatus, setLastDualStatus] = useState<string | null>(null);

  useEffect(() => {
    if (activeRootFolderPath && !diskPathInput) {
      setDiskPathInput(activeRootFolderPath);
    }
  }, [activeRootFolderPath, diskPathInput]);

  const refreshLocalDownloadsList = useCallback(async () => {
    setIsLoadingDownloadsList(true);
    try {
      const list = await listDownloadedHotels();
      setDownloadedFolders(list);
    } catch {
      // Bỏ qua lỗi im lặng
    } finally {
      setIsLoadingDownloadsList(false);
    }
  }, []);

  useEffect(() => {
    refreshLocalDownloadsList();
  }, [refreshLocalDownloadsList]);

  const resetTranslationAndEditState = useCallback(() => {
    setTranslatedFolderMap({});
    setManualFolderOverrides({});
    setManualRootName('');
    setEditingGroupKey(null);
    setIsEditingRoot(false);
    setDedupFingerprints([]);
    setIsScanningDedup(false);
    setDedupProgress({ done: 0, total: 0 });
  }, []);

  useEffect(() => {
    if (!incomingBatch) return;
    setRootFolderName(incomingBatch.rootFolderName);
    setSourceLabel(incomingBatch.sourceLabel);
    setSourceHotelFolder(incomingBatch.sourceHotelFolder);
    setSourceLocalPath(incomingBatch.sourceLocalPath);
    if (incomingBatch.sourceLocalPath) {
      setDiskPathInput(incomingBatch.sourceLocalPath);
    }
    setRawFiles(incomingBatch.files);
    if (typeof incomingBatch.includeJpeg === 'boolean') {
      setIncludeJpeg(incomingBatch.includeJpeg);
    }
    resetTranslationAndEditState();
    setSearchQuery('');
    setExpandedGroups({});
  }, [incomingBatch, resetTranslationAndEditState]);

  const filteredFiles = useMemo(() => {
    return rawFiles.filter((f) => {
      const ext = getExtension(f.name);
      if (ext === '.jpg') return true;
      if (includeJpeg && ext === '.jpeg') return true;
      return false;
    });
  }, [rawFiles, includeJpeg]);

  useEffect(() => {
    setDedupFingerprints([]);
  }, [rawFiles, includeJpeg, sourceLocalPath, sourceHotelFolder]);

  useEffect(() => {
    if (!autoDedupEnabled || filteredFiles.length === 0) return;
    if (dedupFingerprints.length > 0) return;

    const reqId = ++dedupReqIdRef.current;
    const abortCtrl = new AbortController();
    setIsScanningDedup(true);
    setDedupProgress({ done: 0, total: filteredFiles.length });

    const run = async () => {
      try {
        if (sourceLocalPath || sourceHotelFolder) {
          const res = await scanDuplicatesOnDisk({
            hotelFolder: sourceLocalPath ? undefined : sourceHotelFolder,
            localFolderPath: sourceLocalPath,
            scope: dedupScope,
            similarityThreshold: dedupThreshold,
          });
          if (reqId !== dedupReqIdRef.current) return;
          const activeSet = new Set(
            filteredFiles.map((f) => f.relativePath.replace(/\\/g, '/')),
          );
          setDedupFingerprints(
            res.fingerprints.filter((fp) => activeSet.has(fp.relativePath)),
          );
        } else {
          const fps = await computeBrowserFingerprints(
            filteredFiles,
            rootFolderName,
            (done, total) => {
              if (reqId === dedupReqIdRef.current) {
                setDedupProgress({ done, total });
              }
            },
            abortCtrl.signal,
          );
          if (reqId !== dedupReqIdRef.current || abortCtrl.signal.aborted) {
            return;
          }
          setDedupFingerprints(fps);
        }
      } catch (err) {
        if (reqId !== dedupReqIdRef.current || abortCtrl.signal.aborted) return;
        onNotify(
          'error',
          err instanceof Error
            ? err.message
            : 'Lỗi khi tự động lọc ảnh trùng trong Bước Đổi Tên.',
        );
      } finally {
        if (reqId === dedupReqIdRef.current) {
          setIsScanningDedup(false);
        }
      }
    };

    run();
    return () => {
      abortCtrl.abort();
    };
  }, [
    autoDedupEnabled,
    filteredFiles,
    dedupFingerprints.length,
    sourceLocalPath,
    sourceHotelFolder,
    dedupScope,
    dedupThreshold,
    rootFolderName,
    onNotify,
  ]);

  const dedupClustering = useMemo(() => {
    if (!autoDedupEnabled || dedupFingerprints.length === 0) {
      return {
        clusters: [],
        recommendedRemoveIds: new Set<string>(),
        recommendedRemovePaths: new Set<string>(),
        uniqueCount: filteredFiles.length,
        duplicateCount: 0,
        savedBytes: 0,
        durationMs: 0,
      };
    }
    return clusterDuplicateFingerprints(dedupFingerprints, {
      scope: dedupScope,
      similarityThreshold: dedupThreshold,
    });
  }, [
    autoDedupEnabled,
    dedupFingerprints,
    dedupScope,
    dedupThreshold,
    filteredFiles.length,
  ]);

  const filesForRename = useMemo(() => {
    if (!autoDedupEnabled || dedupClustering.recommendedRemovePaths.size === 0) {
      return filteredFiles;
    }
    return filteredFiles.filter(
      (f) =>
        !dedupClustering.recommendedRemovePaths.has(
          f.relativePath.replace(/\\/g, '/'),
        ),
    );
  }, [filteredFiles, autoDedupEnabled, dedupClustering]);

  const uniqueFolderSegments = useMemo(() => {
    const set = new Set<string>();
    if (rootFolderName) set.add(rootFolderName);
    for (const f of rawFiles) {
      const parts = f.relativePath.split('/');
      if (parts.length > 1) {
        const dirSegments = parts.slice(0, -1);
        for (const seg of dirSegments) {
          if (seg) set.add(seg);
        }
      }
    }
    return Array.from(set);
  }, [rawFiles, rootFolderName]);

  const runTranslation = useCallback(
    async (
      segments: string[],
      stripCount: boolean,
      options?: { clearManual?: boolean; notifyOnSuccess?: boolean },
    ) => {
      if (segments.length === 0) return;
      const reqId = ++translateReqIdRef.current;
      setIsTranslating(true);
      setTranslatingCount(segments.length);
      try {
        const res = await translateFolderNames(segments, stripCount);
        if (reqId !== translateReqIdRef.current) return;
        setTranslatedFolderMap(res.translations || {});
        if (options?.clearManual) {
          setManualFolderOverrides({});
          setManualRootName('');
        }
        if (options?.notifyOnSuccess) {
          onNotify(
            'success',
            `Đã dịch xong ${segments.length} tên thư mục sang Tiếng Anh.`,
          );
        }
      } catch (err) {
        if (reqId !== translateReqIdRef.current) return;
        onNotify(
          'error',
          err instanceof Error
            ? err.message
            : 'Không thể dịch tên thư mục sang Tiếng Anh.',
        );
      } finally {
        if (reqId === translateReqIdRef.current) {
          setIsTranslating(false);
        }
      }
    },
    [onNotify],
  );

  useEffect(() => {
    if (!autoTranslateEnabled || rawFiles.length === 0) return;
    if (!needsTranslationOrCleanup(uniqueFolderSegments, stripTrailingCount)) {
      return;
    }
    runTranslation(uniqueFolderSegments, stripTrailingCount, {
      clearManual: false,
      notifyOnSuccess: false,
    });
  }, [
    autoTranslateEnabled,
    rawFiles.length,
    uniqueFolderSegments,
    stripTrailingCount,
    runTranslation,
  ]);

  const effectiveRootName = useMemo(() => {
    const manual = sanitizeFolderSegment(manualRootName);
    if (manual) return manual;
    if (autoTranslateEnabled) {
      const translated = translatedFolderMap[rootFolderName];
      if (translated) return sanitizeFolderSegment(translated) || rootFolderName;
    }
    return sanitizeFolderSegment(rootFolderName) || rootFolderName;
  }, [manualRootName, autoTranslateEnabled, translatedFolderMap, rootFolderName]);

  const { groups, flatEntries, totalBytes } = useMemo(() => {
    const byDir = new Map<string, WorkspaceImageFile[]>();
    let bytesSum = 0;

    for (const f of filesForRename) {
      bytesSum += f.size;
      const parts = f.relativePath.split('/');
      const parentRelDir =
        parts.length > 1 ? parts.slice(0, -1).join('/') : rootFolderName;
      const list = byDir.get(parentRelDir) || [];
      list.push(f);
      byDir.set(parentRelDir, list);
    }

    const sortedDirs = Array.from(byDir.keys()).sort(naturalCompareVi);
    const safeSuffix = sanitizeSuffix(formula.suffix);
    const startNum = Number.isFinite(Number(formula.startNumber))
      ? Math.max(0, Math.floor(Number(formula.startNumber)))
      : 1;
    const pad = formula.padLength === 2 ? 2 : formula.padLength === 3 ? 3 : 1;

    const builtGroups: FolderGroup[] = [];
    const allEntries: PreviewEntry[] = [];
    const flattenUsedNames = new Map<string, number>();

    for (const dirPath of sortedDirs) {
      const items = [...(byDir.get(dirPath) || [])].sort((a, b) =>
        naturalCompareVi(a.name, b.name),
      );
      const segments = dirPath.split('/');
      const originalDirectFolderName =
        segments[segments.length - 1] || rootFolderName || 'Folder';

      const autoTranslatedDirectName = autoTranslateEnabled
        ? translatedFolderMap[originalDirectFolderName] ||
          originalDirectFolderName
        : originalDirectFolderName;

      const manualVal = manualFolderOverrides[dirPath];
      const sanitizedManual =
        manualVal !== undefined ? sanitizeFolderSegment(manualVal) : '';
      const isManuallyEdited =
        manualVal !== undefined && sanitizedManual.length > 0;

      const effectiveDirectFolderName = isManuallyEdited
        ? sanitizedManual
        : sanitizeFolderSegment(autoTranslatedDirectName) ||
          autoTranslatedDirectName;

      const translatedSegments = segments.map((seg, idx) => {
        if (idx === segments.length - 1) {
          return effectiveDirectFolderName;
        }
        if (idx === 0 && seg === rootFolderName) {
          return effectiveRootName;
        }
        if (autoTranslateEnabled && translatedFolderMap[seg]) {
          return translatedFolderMap[seg];
        }
        return sanitizeFolderSegment(seg) || seg;
      });
      const translatedDirPath = translatedSegments.join('/');

      const filePrefix = formatFolderPrefixForFile(
        effectiveDirectFolderName,
        folderPrefixFormat,
      );
      const effectiveSeparator =
        folderPrefixFormat === 'underscore' && formula.separator === ''
          ? '_'
          : formula.separator;

      const groupEntries: PreviewEntry[] = [];

      items.forEach((item, idx) => {
        const num = startNum + idx;
        const numStr = pad > 1 ? String(num).padStart(pad, '0') : String(num);
        let newFileName = `${filePrefix}${effectiveSeparator}${numStr}${safeSuffix}`;
        let newRelativePath =
          dirPath === rootFolderName && !item.relativePath.includes('/')
            ? newFileName
            : `${translatedDirPath}/${newFileName}`;

        if (zipMode === 'flatten') {
          const lowerKey = newFileName.toLowerCase();
          const count = flattenUsedNames.get(lowerKey) || 0;
          flattenUsedNames.set(lowerKey, count + 1);
          if (count > 0) {
            const dotIdx = newFileName.lastIndexOf('.');
            const base =
              dotIdx > 0 ? newFileName.slice(0, dotIdx) : newFileName;
            const extPart = dotIdx > 0 ? newFileName.slice(dotIdx) : '.jpg';
            newFileName = `${base}_(${count + 1})${extPart}`;
          }
          newRelativePath = newFileName;
        }

        const entry: PreviewEntry = {
          item,
          parentRelDir: dirPath,
          originalDirectFolderName,
          directFolderName: effectiveDirectFolderName,
          translatedDirPath,
          newFileName,
          newRelativePath,
        };
        groupEntries.push(entry);
        allEntries.push(entry);
      });

      builtGroups.push({
        groupKey: dirPath,
        originalDirectFolderName,
        directFolderName: effectiveDirectFolderName,
        translatedDirPath,
        isManuallyEdited,
        entries: groupEntries,
      });
    }

    return {
      groups: builtGroups,
      flatEntries: allEntries,
      totalBytes: bytesSum,
    };
  }, [
    filesForRename,
    formula,
    zipMode,
    rootFolderName,
    effectiveRootName,
    autoTranslateEnabled,
    translatedFolderMap,
    manualFolderOverrides,
    folderPrefixFormat,
  ]);

  useEffect(() => {
    if (groups.length === 0) return;
    setExpandedGroups((prev) => {
      if (Object.keys(prev).length > 0) return prev;
      const init: Record<string, boolean> = {};
      groups.slice(0, 2).forEach((g) => {
        init[g.groupKey] = true;
      });
      return init;
    });
  }, [groups]);

  const visibleGroups = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return groups;
    return groups
      .map((g) => {
        if (
          g.groupKey.toLowerCase().includes(q) ||
          g.directFolderName.toLowerCase().includes(q) ||
          g.originalDirectFolderName.toLowerCase().includes(q) ||
          g.translatedDirPath.toLowerCase().includes(q)
        ) {
          return g;
        }
        const matched = g.entries.filter(
          (e) =>
            e.item.name.toLowerCase().includes(q) ||
            e.newFileName.toLowerCase().includes(q),
        );
        return { ...g, entries: matched };
      })
      .filter((g) => g.entries.length > 0);
  }, [groups, searchQuery]);

  const handleLoadLocal = (root: string, files: WorkspaceImageFile[]) => {
    setRootFolderName(root);
    setSourceLabel('Từ thư mục trên máy');
    setSourceHotelFolder(undefined);
    setSourceLocalPath(undefined);
    setRawFiles(files);
    resetTranslationAndEditState();
    setExpandedGroups({});
    setSearchQuery('');
    onNotify('info', `Đã nạp thư mục "${root}" (${files.length} tệp).`);
  };

  const handleLoadDownloadedHotel = async (hotelFolder: string) => {
    if (isLoadingDiskFolder) return;
    setIsLoadingDiskFolder(true);
    try {
      const res = await fetchHotelFilesForRenamer(hotelFolder);
      setRootFolderName(res.hotelFolder);
      setSourceLabel(`Từ thư mục đã tải: ${res.hotelFolder}`);
      setSourceHotelFolder(res.hotelFolder);
      setSourceLocalPath(res.outputPath);
      setDiskPathInput(res.outputPath);
      setIncludeJpeg(true);
      setRawFiles(res.files);
      resetTranslationAndEditState();
      setExpandedGroups({});
      setSearchQuery('');
      onNotify(
        'success',
        `Đã nạp "${res.hotelFolder}" (${res.files.length} ảnh) từ ổ cứng.`,
      );
    } catch (err) {
      onNotify(
        'error',
        err instanceof Error
          ? err.message
          : 'Không thể nạp thư mục đã tải.',
      );
    } finally {
      setIsLoadingDiskFolder(false);
    }
  };

  const handleLoadFromDiskPath = async () => {
    const cleanPath = diskPathInput.trim();
    if (!cleanPath || isLoadingDiskFolder) return;
    setIsLoadingDiskFolder(true);
    try {
      const res = await fetchLocalFolderFilesForRenamer(cleanPath);
      setRootFolderName(res.rootFolderName);
      setSourceLabel(`Từ đường dẫn ổ cứng: ${res.localFolderPath}`);
      setSourceHotelFolder(res.hotelFolder);
      setSourceLocalPath(res.localFolderPath);
      setIncludeJpeg(true);
      setRawFiles(res.files);
      resetTranslationAndEditState();
      setExpandedGroups({});
      setSearchQuery('');
      onNotify(
        'success',
        `Đã nạp "${res.rootFolderName}" (${res.files.length} ảnh) từ ổ cứng.`,
      );
    } catch (err) {
      onNotify(
        'error',
        err instanceof Error
          ? err.message
          : 'Không đọc được thư mục từ đường dẫn đã nhập.',
      );
    } finally {
      setIsLoadingDiskFolder(false);
    }
  };

  const handleInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const fileList = e.target.files;
    if (!fileList || fileList.length === 0) return;
    const scanned = scanInputFileList(fileList);
    handleLoadLocal(scanned.rootFolderName, scanned.files);
    e.target.value = '';
  };

  const handleDrop = async (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragging(false);
    if (!e.dataTransfer?.items || e.dataTransfer.items.length === 0) return;
    setIsScanning(true);
    try {
      const scanned = await scanDataTransferItems(e.dataTransfer.items);
      const resolvedPath = await tryResolveDroppedFolder(
        scanned.rootFolderName,
        scanned.files,
      );
      if (resolvedPath) {
        const res = await fetchLocalFolderFilesForRenamer(resolvedPath);
        setRootFolderName(res.rootFolderName);
        setSourceLabel(`Từ đường dẫn ổ cứng: ${res.localFolderPath}`);
        setSourceHotelFolder(res.hotelFolder);
        setSourceLocalPath(res.localFolderPath);
        setDiskPathInput(res.localFolderPath);
        setIncludeJpeg(true);
        setRawFiles(res.files);
        resetTranslationAndEditState();
        setExpandedGroups({});
        setSearchQuery('');
        return;
      }
      handleLoadLocal(scanned.rootFolderName, scanned.files);
    } catch (err) {
      onNotify(
        'error',
        `Lỗi đọc thư mục kéo thả: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    } finally {
      setIsScanning(false);
    }
  };

  const handleResetDefault = () => {
    setFormula(DEFAULT_FORMULA);
    setZipMode('preserve');
    setIncludeJpeg(true);
    setAutoTranslateEnabled(true);
    setStripTrailingCount(true);
    setFolderPrefixFormat('pascal');
    setManualFolderOverrides({});
    setManualRootName('');
    onNotify('info', 'Đã khôi phục công thức đổi tên & dịch Tiếng Anh mặc định.');
  };

  const handleRetranslateAll = () => {
    if (uniqueFolderSegments.length === 0) {
      onNotify('warning', 'Hãy nạp thư mục ảnh trước khi dịch lại.');
      return;
    }
    if (!autoTranslateEnabled) {
      setAutoTranslateEnabled(true);
    }
    runTranslation(uniqueFolderSegments, stripTrailingCount, {
      clearManual: true,
      notifyOnSuccess: true,
    });
  };

  const handleExpandCollapseAll = (open: boolean) => {
    const next: Record<string, boolean> = {};
    for (const g of groups) {
      next[g.groupKey] = open;
    }
    setExpandedGroups(next);
  };

  const handleExportZip = async () => {
    if (flatEntries.length === 0 || isExporting) return;
    setIsExporting(true);
    setExportPct(0);

    try {
      const zip = new JSZip();
      for (let i = 0; i < flatEntries.length; i++) {
        const entry = flatEntries[i];
        let payload: Blob | File;
        if (entry.item.file) {
          payload = entry.item.file;
        } else if (entry.item.remoteUrl) {
          const resp = await fetch(entry.item.remoteUrl);
          if (!resp.ok) {
            throw new Error(`Không tải được ${entry.item.name}`);
          }
          payload = await resp.blob();
        } else {
          continue;
        }

        zip.file(entry.newRelativePath, payload);
        setExportPct(Math.round(((i + 1) / flatEntries.length) * 55));
      }

      const zipBlob = await zip.generateAsync(
        {
          type: 'blob',
          compression: 'STORE',
          streamFiles: true,
        },
        (meta) => {
          setExportPct(55 + Math.round((meta.percent / 100) * 45));
        },
      );

      const url = URL.createObjectURL(zipBlob);
      const a = document.createElement('a');
      a.href = url;
      const zipBaseName =
        sanitizeFolderSegment(effectiveRootName) || 'RenamedPhotos';
      a.download = `${zipBaseName}_renamed.zip`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 1000);

      onNotify(
        'success',
        `Đã xuất thành công ${zipBaseName}_renamed.zip (${flatEntries.length} ảnh).`,
      );
    } catch (err) {
      onNotify(
        'error',
        `Lỗi đóng gói ZIP: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    } finally {
      setIsExporting(false);
    }
  };

  const canApplyOnDisk = Boolean(sourceHotelFolder || sourceLocalPath);

  const handleApplyOnDisk = async () => {
    if (!canApplyOnDisk || flatEntries.length === 0 || isApplyingDisk) return;
    setIsApplyingDisk(true);
    try {
      let backedUpCount = 0;
      if (
        autoDedupEnabled &&
        dedupClustering.recommendedRemovePaths.size > 0
      ) {
        const dedupPaths = Array.from(dedupClustering.recommendedRemovePaths);
        const CHUNK_SIZE = 200;
        for (let i = 0; i < dedupPaths.length; i += CHUNK_SIZE) {
          const cleanRes = await cleanDuplicatesOnDisk({
            hotelFolder: sourceLocalPath ? undefined : sourceHotelFolder,
            localFolderPath: sourceLocalPath,
            action: 'backup',
            duplicateRelativePaths: dedupPaths.slice(i, i + CHUNK_SIZE),
            renumberAiFiles: false,
          });
          backedUpCount += cleanRes.processedCount;
        }
      }

      const stripLeadingRoot = (relPath: string, prefixToStrip: string) => {
        const prefix = `${prefixToStrip}/`;
        return relPath.startsWith(prefix)
          ? relPath.slice(prefix.length)
          : relPath;
      };

      const operations = flatEntries.map((entry) => ({
        oldRelativePath: stripLeadingRoot(
          entry.item.relativePath,
          rootFolderName,
        ),
        newRelativePath:
          zipMode === 'flatten'
            ? entry.newFileName
            : stripLeadingRoot(entry.newRelativePath, effectiveRootName),
      }));

      const res = await applyRenameOnDisk({
        hotelFolder: sourceLocalPath ? undefined : sourceHotelFolder,
        localFolderPath: sourceLocalPath,
        newRootFolderName: effectiveRootName,
        cleanupEmptyDirs: true,
        operations,
      });

      const reloaded = await fetchLocalFolderFilesForRenamer(res.outputPath);
      setRootFolderName(reloaded.rootFolderName);
      setSourceHotelFolder(reloaded.hotelFolder);
      setSourceLocalPath(reloaded.localFolderPath);
      setDiskPathInput(reloaded.localFolderPath);
      setSourceLabel(`Đã đổi tên trên ổ cứng: ${reloaded.localFolderPath}`);
      setRawFiles(reloaded.files);
      resetTranslationAndEditState();
      setExpandedGroups({});

      refreshLocalDownloadsList();
      onDiskRenamed?.();

      const dedupMsg =
        backedUpCount > 0
          ? ` (đã chuyển ${backedUpCount} ảnh trùng sang _Duplicates_Backup)`
          : '';
      onNotify(
        'success',
        `Đã đổi tên trực tiếp ${res.renamedCount} ảnh & thư mục thành "${res.newRootFolderName}" tại ${res.outputPath} (dọn ${res.removedEmptyDirs} thư mục cũ trống)${dedupMsg}.`,
      );
    } catch (err) {
      onNotify(
        'error',
        err instanceof Error
          ? err.message
          : 'Không thể đổi tên trực tiếp trên ổ cứng.',
      );
    } finally {
      setIsApplyingDisk(false);
    }
  };

  const sampleNum =
    formula.padLength > 1
      ? String(formula.startNumber || 1).padStart(formula.padLength, '0')
      : String(formula.startNumber || 1);
  const sampleFolder = autoTranslateEnabled
    ? 'Family Suite Marina A'
    : 'PhongNgu';
  const samplePrefix = formatFolderPrefixForFile(
    sampleFolder,
    folderPrefixFormat,
  );
  const sampleSep =
    folderPrefixFormat === 'underscore' && formula.separator === ''
      ? '_'
      : formula.separator;
  const sampleResult = `${samplePrefix}${sampleSep}${sampleNum}${sanitizeSuffix(formula.suffix)}`;

  return (
    <div className="space-y-6">
      <TaskApiToggleBar workflowKey="step2_folder_translate" />
      <JobExecutionBar
        jobType="batch_renamer"
        title="Tiến trình Đổi tên ảnh"
        onJobAction={(msg, lvl) => onNotify?.(lvl || 'info', msg)}
      />
      {/* Input Zone */}
      <section className="bento-card">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="flex items-center gap-2.5 text-xl font-bold text-slate-900 sm:text-2xl">
              <Sparkles className="h-6 w-6 text-blue-600" />
              Dịch thư mục Tiếng Anh &amp; Đổi tên ảnh (_ai.jpg)
            </h2>
            <p className="mt-1 text-base text-slate-500">
              Tự động dịch tên thư mục sang Tiếng Anh trước khi đổi tên tệp ảnh.
              {sourceLabel && (
                <span className="ml-2 rounded-lg border border-blue-200 bg-blue-50 px-2.5 py-0.5 text-sm font-semibold text-blue-700">
                  Nguồn: {sourceLabel}
                </span>
              )}
            </p>
          </div>

          {rawFiles.length > 0 && (
            <button
              type="button"
              onClick={() => {
                setRawFiles([]);
                setSourceLabel('');
                setSourceHotelFolder(undefined);
                setSourceLocalPath(undefined);
                resetTranslationAndEditState();
              }}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              <Trash2 className="h-3.5 w-3.5" />
              Làm mới
            </button>
          )}
        </div>

        <div
          onDragOver={(e) => {
            e.preventDefault();
            setIsDragging(true);
          }}
          onDragLeave={() => setIsDragging(false)}
          onDrop={handleDrop}
          onClick={() => fileInputRef.current?.click()}
          className={`flex cursor-pointer flex-col items-center justify-center rounded-xl border-2 border-dashed p-6 text-center transition ${
            isDragging
              ? 'border-blue-500 bg-blue-50'
              : 'border-slate-300 bg-slate-50 hover:border-blue-400 hover:bg-blue-50/40'
          }`}
        >
          <input
            ref={fileInputRef}
            type="file"
            multiple
            className="hidden"
            onChange={handleInputChange}
            {...({ webkitdirectory: '', directory: '' } as Record<
              string,
              string
            >)}
          />
          {isScanning ? (
            <Loader2 className="mb-2 h-8 w-8 animate-spin text-blue-600" />
          ) : (
            <FolderUp className="mb-2 h-8 w-8 text-blue-600" />
          )}
          <p className="text-sm font-semibold text-slate-900">
            Kéo thả thư mục gốc chứa các thư mục con hoặc bấm để chọn
          </p>
          <p className="mt-1 text-xs text-slate-500">
            Hỗ trợ thư mục tiếng Hàn / Việt / Nhật / Trung • Tự dịch sang Tiếng Anh &amp; sắp xếp số tự nhiên
          </p>
        </div>

        {/* Nạp trực tiếp từ ổ cứng / backend/downloads */}
        <div className="mt-4 rounded-xl border border-slate-200 bg-slate-50 p-4">
          <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs font-semibold text-slate-800">
              <FolderOpen className="h-4 w-4 text-blue-600" />
              Hoặc nạp trực tiếp từ ổ cứng Windows / thư mục đã tải
            </div>
            <button
              type="button"
              onClick={refreshLocalDownloadsList}
              disabled={isLoadingDownloadsList}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-100"
            >
              <RefreshCw
                className={`h-3 w-3 ${isLoadingDownloadsList ? 'animate-spin' : ''}`}
              />
              Làm mới danh sách
            </button>
          </div>

          <div className="flex flex-col gap-3 sm:flex-row">
            <input
              type="text"
              value={diskPathInput}
              onChange={(e) => setDiskPathInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') handleLoadFromDiskPath();
              }}
              placeholder="Nhập đường dẫn thư mục trên máy (VD: D:\Hotels\Ten_Khach_San)"
              className="bento-input flex-1"
            />
            <button
              type="button"
              disabled={!diskPathInput.trim() || isLoadingDiskFolder}
              onClick={handleLoadFromDiskPath}
              className="bento-btn-primary shrink-0"
            >
              {isLoadingDiskFolder ? (
                <Loader2 className="h-5 w-5 animate-spin" />
              ) : (
                <FolderOpen className="h-5 w-5" />
              )}
              Nạp từ ổ cứng
            </button>
          </div>

          {downloadedFolders.length > 0 && (
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5 text-sm font-semibold text-slate-600">
                <FolderClock className="h-4 w-4 text-blue-600" />
                Chọn nhanh:
              </span>
              {downloadedFolders.map((item) => (
                <button
                  key={item.hotelFolder}
                  type="button"
                  disabled={isLoadingDiskFolder}
                  onClick={() => handleLoadDownloadedHotel(item.hotelFolder)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs text-slate-700 transition hover:border-blue-400 hover:bg-blue-50"
                >
                  <Folder className="h-3.5 w-3.5 text-amber-500" />
                  <span className="font-medium text-slate-900">
                    {item.hotelFolder}
                  </span>
                  <span className="text-[11px] text-slate-400">
                    ({item.tabCount} nhóm • {item.imageCount} ảnh)
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>
      </section>

      {/* Main Controls: Auto-Translate + Auto-Dedup + Collapsible Advanced Naming Formula */}
      <section className="bento-card space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-3">
            <h3 className="text-sm font-bold text-slate-900">
              Cấu hình xử lý &amp; Công thức đổi tên
            </h3>
            <span className="rounded-lg border border-blue-200 bg-blue-50 px-3 py-1 text-xs text-blue-800">
              <code>
                {autoTranslateEnabled
                  ? '패밀리 스위트 마리나 A (31)/001.jpg'
                  : 'ThuMucCha/PhongNgu/IMG_01.jpg'}
              </code>{' '}
              ➔{' '}
              {autoTranslateEnabled && (
                <span className="font-medium text-slate-700">
                  {sampleFolder}/
                </span>
              )}
              <strong>{sampleResult}</strong>
            </span>
          </div>

          <button
            type="button"
            onClick={handleResetDefault}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            Mặc định gốc
          </button>
        </div>

        {/* Công tắc Dịch Thuật Tiếng Anh */}
        <div className="rounded-xl border border-slate-200 bg-slate-50 p-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <label className="flex cursor-pointer items-center gap-3 text-sm font-semibold text-slate-900">
              <button
                type="button"
                role="switch"
                aria-checked={autoTranslateEnabled}
                onClick={() => setAutoTranslateEnabled((prev) => !prev)}
                className={`relative inline-flex h-5 w-10 shrink-0 items-center rounded-full transition ${
                  autoTranslateEnabled ? 'bg-blue-600' : 'bg-slate-300'
                }`}
              >
                <span
                  className={`inline-block h-4 w-4 transform rounded-full bg-white transition ${
                    autoTranslateEnabled ? 'translate-x-5' : 'translate-x-0.5'
                  }`}
                />
              </button>
              <span className="flex items-center gap-1.5">
                <Globe className="h-4 w-4 text-blue-600" />
                Tự động dịch tên thư mục sang Tiếng Anh trước khi đổi tên
              </span>
            </label>

            <button
              type="button"
              disabled={isTranslating || uniqueFolderSegments.length === 0}
              onClick={handleRetranslateAll}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-1.5 text-xs font-semibold text-slate-700 transition hover:bg-slate-100 disabled:opacity-50"
            >
              {isTranslating ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-blue-600" />
                  Đang dịch {translatingCount} thư mục...
                </>
              ) : (
                <>
                  <RefreshCw className="h-3.5 w-3.5 text-blue-600" />
                  Dịch lại tên thư mục
                </>
              )}
            </button>
          </div>
        </div>

        {/* Công tắc Tự động lọc ảnh trùng / na ná */}
        <div className="rounded-xl border border-slate-200 bg-slate-50 p-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <label className="flex cursor-pointer items-center gap-3 text-sm font-semibold text-slate-900">
              <input
                type="checkbox"
                checked={autoDedupEnabled}
                onChange={(e) => setAutoDedupEnabled(e.target.checked)}
                className="h-4 w-4 rounded border-slate-300 text-blue-600"
              />
              <span className="flex items-center gap-1.5">
                <CopyCheck className="h-4 w-4 text-blue-600" />
                Tự động lọc bỏ ảnh trùng / na ná trước khi đánh số đổi tên
              </span>
            </label>

            {autoDedupEnabled && (
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <select
                  value={dedupScope}
                  onChange={(e) =>
                    setDedupScope(e.target.value as DeduplicateScope)
                  }
                  className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs text-slate-900"
                >
                  <option value="all">Lọc trùng trên toàn bộ khách sạn</option>
                  <option value="per_folder">
                    Chỉ lọc trong từng thư mục con
                  </option>
                </select>

                {isScanningDedup ? (
                  <span className="inline-flex items-center gap-1.5 rounded-lg border border-blue-200 bg-blue-50 px-2.5 py-1 text-blue-700">
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    Đang trích xuất {dedupProgress.done}/{dedupProgress.total}...
                  </span>
                ) : (
                  rawFiles.length > 0 && (
                    <span className="rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-emerald-800">
                      Đã lọc bỏ{' '}
                      <strong>{dedupClustering.duplicateCount}</strong> ảnh trùng/na ná •
                      Tiết kiệm{' '}
                      <strong>{formatBytes(dedupClustering.savedBytes)}</strong>
                    </span>
                  )
                )}
              </div>
            )}
          </div>

          {autoDedupEnabled && (
            <div className="mt-3 space-y-2 border-t border-slate-200 pt-3">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="text-slate-600">
                  Ngưỡng tương đồng:{' '}
                  <strong className="text-blue-700">{dedupThreshold}%</strong>
                  <span className="ml-2 text-[11px] text-slate-400">
                    (Tái phân cụm {dedupClustering.durationMs || 1}ms)
                  </span>
                </span>
                <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                  <button
                    type="button"
                    onClick={() => setDedupThreshold(92)}
                    className={`rounded-lg border px-2.5 py-1 font-semibold transition cursor-pointer ${
                      dedupThreshold === 92
                        ? 'border-blue-600 bg-blue-50 text-blue-700'
                        : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-100'
                    }`}
                  >
                    Trùng khít (92%)
                  </button>
                  <button
                    type="button"
                    onClick={() => setDedupThreshold(82)}
                    className={`rounded-lg border px-2.5 py-1 font-semibold transition cursor-pointer ${
                      dedupThreshold === 82
                        ? 'border-blue-600 bg-blue-50 text-blue-700'
                        : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-100'
                    }`}
                  >
                    Trùng góc &amp; Cắt cúp (82%)
                  </button>
                  <button
                    type="button"
                    onClick={() => setDedupThreshold(73)}
                    className={`rounded-lg border px-2.5 py-1 font-semibold transition cursor-pointer ${
                      dedupThreshold === 73
                        ? 'border-amber-500 bg-amber-50 text-amber-800'
                        : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-100'
                    }`}
                  >
                    Lọc mạnh gần giống (73%)
                  </button>
                </div>
              </div>
              <input
                type="range"
                min={55}
                max={100}
                step={1}
                value={dedupThreshold}
                onChange={(e) => setDedupThreshold(Number(e.target.value))}
                className="w-full accent-blue-600"
              />
            </div>
          )}
        </div>

        {/* Tùy chọn nâng cao công thức đổi tên (thu gọn mặc định) */}
        <div>
          <button
            type="button"
            onClick={() => setShowAdvanced((prev) => !prev)}
            className="bento-btn-secondary"
          >
            <Settings2 className="h-4 w-4 text-slate-500" />
            <span>Tùy chọn nâng cao (Công thức đặt tên &amp; ZIP)</span>
            <span className="text-slate-400">
              ({folderPrefixFormat} • bắt đầu {formula.startNumber} •{' '}
              {formula.suffix})
            </span>
            {showAdvanced ? (
              <ChevronUp className="h-3.5 w-3.5 text-slate-400" />
            ) : (
              <ChevronDown className="h-3.5 w-3.5 text-slate-400" />
            )}
          </button>

          {showAdvanced && (
            <div className="mt-3 space-y-4 rounded-xl border border-slate-200 bg-slate-50 p-4 text-xs">
              <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                <label className="flex cursor-pointer items-center gap-2.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-slate-700">
                  <input
                    type="checkbox"
                    checked={stripTrailingCount}
                    onChange={(e) => setStripTrailingCount(e.target.checked)}
                    className="h-4 w-4 rounded border-slate-300 text-blue-600"
                  />
                  <span>
                    Loại bỏ số lượng <code>(N)</code> ở cuối tên thư mục (VD:{' '}
                    <code>(31)</code>)
                  </span>
                </label>

                <label className="space-y-1">
                  <span className="text-slate-500">
                    Định dạng tên thư mục khi ghép vào tên file ảnh
                  </span>
                  <select
                    value={folderPrefixFormat}
                    onChange={(e) =>
                      setFolderPrefixFormat(
                        e.target.value as FolderPrefixFormat,
                      )
                    }
                    className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900"
                  >
                    <option value="pascal">
                      Viết liền PascalCase — Khuyên dùng (VD: FamilySuiteMarinaA1_ai.jpg)
                    </option>
                    <option value="underscore">
                      Nối bằng dấu gạch dưới (VD: Family_Suite_Marina_A_1_ai.jpg)
                    </option>
                    <option value="keep">
                      Giữ nguyên khoảng trắng (VD: Family Suite Marina A1_ai.jpg)
                    </option>
                  </select>
                </label>
              </div>

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
                <label className="space-y-1.5">
                  <span className="text-slate-500">
                    Ký tự nối (Thư mục - Số)
                  </span>
                  <select
                    value={formula.separator}
                    onChange={(e) =>
                      setFormula({
                        ...formula,
                        separator: e.target
                          .value as AutoRenameConfig['separator'],
                      })
                    }
                    className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900"
                  >
                    <option value="">Viết liền (&quot;&quot;) — Mặc định</option>
                    <option value="_">Gạch dưới (&quot;_&quot;)</option>
                    <option value="-">Gạch ngang (&quot;-&quot;)</option>
                    <option value=" ">Khoảng trắng (&quot; &quot;)</option>
                  </select>
                </label>

                <label className="space-y-1.5">
                  <span className="text-slate-500">Định dạng số tăng dần</span>
                  <select
                    value={formula.padLength}
                    onChange={(e) =>
                      setFormula({
                        ...formula,
                        padLength: Number(
                          e.target.value,
                        ) as AutoRenameConfig['padLength'],
                      })
                    }
                    className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900"
                  >
                    <option value={1}>1, 2, 3... (Mặc định)</option>
                    <option value={2}>01, 02, 03...</option>
                    <option value={3}>001, 002, 003...</option>
                  </select>
                </label>

                <label className="space-y-1.5">
                  <span className="text-slate-500">
                    Bắt đầu từ số (mỗi thư mục)
                  </span>
                  <input
                    type="number"
                    min={0}
                    value={formula.startNumber}
                    onChange={(e) =>
                      setFormula({
                        ...formula,
                        startNumber: Math.max(0, Number(e.target.value) || 0),
                      })
                    }
                    className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900"
                  />
                </label>

                <label className="space-y-1.5">
                  <span className="text-slate-500">Hậu tố + Đuôi ảnh</span>
                  <input
                    type="text"
                    value={formula.suffix}
                    onChange={(e) =>
                      setFormula({ ...formula, suffix: e.target.value })
                    }
                    onBlur={() =>
                      setFormula((prev) => ({
                        ...prev,
                        suffix: sanitizeSuffix(prev.suffix),
                      }))
                    }
                    className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900"
                  />
                </label>
              </div>

              <div className="flex flex-wrap items-center gap-5 border-t border-slate-200 pt-3 text-slate-700">
                <label className="flex cursor-pointer items-center gap-2">
                  <input
                    type="checkbox"
                    checked={includeJpeg}
                    onChange={(e) => setIncludeJpeg(e.target.checked)}
                    className="h-4 w-4 rounded border-slate-300 text-blue-600"
                  />
                  Lấy cả đuôi <code>.jpeg</code>
                </label>

                <label className="flex cursor-pointer items-center gap-2">
                  <input
                    type="radio"
                    name="zipMode"
                    checked={zipMode === 'preserve'}
                    onChange={() => setZipMode('preserve')}
                    className="text-blue-600"
                  />
                  Giữ nguyên cấu trúc các thư mục con
                </label>

                <label className="flex cursor-pointer items-center gap-2">
                  <input
                    type="radio"
                    name="zipMode"
                    checked={zipMode === 'flatten'}
                    onChange={() => setZipMode('flatten')}
                    className="text-blue-600"
                  />
                  Gộp tất cả ảnh vào 1 thư mục duy nhất
                </label>
              </div>
            </div>
          )}
        </div>
      </section>

      {/* Stats + Preview + Export */}
      {rawFiles.length > 0 && (
        <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
          {/* Root folder bilingual banner */}
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-slate-50 px-4 py-3">
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <Folder className="h-4 w-4 text-blue-600" />
              <span className="text-slate-500">Thư mục gốc xuất ra:</span>
              {isEditingRoot ? (
                <div className="flex items-center gap-1.5">
                  <input
                    type="text"
                    autoFocus
                    value={manualRootName || effectiveRootName}
                    onChange={(e) => setManualRootName(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === 'Escape') {
                        setIsEditingRoot(false);
                      }
                    }}
                    className="w-64 rounded-lg border border-blue-500 bg-white px-2.5 py-1 text-xs font-semibold text-slate-900 focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => setIsEditingRoot(false)}
                    className="inline-flex items-center gap-1 rounded-lg bg-blue-600 px-2.5 py-1 text-xs font-semibold text-white hover:bg-blue-700"
                  >
                    <Check className="h-3.5 w-3.5" />
                    Xong
                  </button>
                </div>
              ) : (
                <>
                  <strong className="text-sm text-blue-700">
                    {effectiveRootName}
                  </strong>
                  {effectiveRootName !== rootFolderName && (
                    <span className="text-slate-500">
                      (Gốc: <code>{rootFolderName}</code>)
                    </span>
                  )}
                </>
              )}
            </div>

            <div className="flex items-center gap-2">
              {manualRootName && (
                <button
                  type="button"
                  onClick={() => setManualRootName('')}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[11px] text-slate-600 hover:bg-slate-100"
                >
                  <RotateCcw className="h-3 w-3" />
                  Khôi phục tự dịch
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  if (!manualRootName) setManualRootName(effectiveRootName);
                  setIsEditingRoot((prev) => !prev);
                }}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100"
              >
                <Pencil className="h-3 w-3" />
                Sửa tên thư mục gốc
              </button>
            </div>
          </div>

          {/* Stats & Export actions */}
          <div className="mb-4 flex flex-wrap items-center justify-between gap-4 border-b border-slate-100 pb-4">
            <div className="flex flex-wrap items-center gap-2 text-xs font-medium">
              <span className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-slate-700">
                Thư mục con: <strong>{groups.length}</strong>
              </span>
              <span className="rounded-lg border border-blue-200 bg-blue-50 px-3 py-1.5 text-blue-700">
                Ảnh hợp lệ: <strong>{flatEntries.length}</strong>
              </span>
              {autoDedupEnabled && dedupClustering.duplicateCount > 0 && (
                <span className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-emerald-700">
                  Đã lọc na ná/trùng: <strong>-{dedupClustering.duplicateCount}</strong>
                </span>
              )}
              <span className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-slate-700">
                Dung lượng: <strong>{formatBytes(totalBytes)}</strong>
              </span>
              {isTranslating && (
                <span className="inline-flex items-center gap-1.5 rounded-lg border border-blue-200 bg-blue-50 px-3 py-1.5 text-blue-700">
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  Đang dịch {translatingCount} thư mục...
                </span>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              {canApplyOnDisk && (
                <button
                  type="button"
                  disabled={
                    flatEntries.length === 0 ||
                    isApplyingDisk ||
                    isTranslating ||
                    isScanningDedup
                  }
                  onClick={handleApplyOnDisk}
                  className="inline-flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm font-semibold text-slate-800 shadow-sm transition hover:bg-slate-50 disabled:opacity-50"
                >
                  {isApplyingDisk ? (
                    <Loader2 className="h-4 w-4 animate-spin text-blue-600" />
                  ) : (
                    <HardDriveDownload className="h-4 w-4 text-blue-600" />
                  )}
                  Áp dụng đổi tên trực tiếp trên ổ cứng
                </button>
              )}

              <button
                type="button"
                disabled={
                  flatEntries.length === 0 ||
                  isExporting ||
                  isTranslating ||
                  isScanningDedup
                }
                onClick={handleExportZip}
                className="inline-flex items-center gap-2 rounded-xl bg-blue-600 px-5 py-2.5 text-sm font-semibold text-white shadow-sm transition hover:bg-blue-700 disabled:opacity-50"
              >
                {isExporting ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Download className="h-4 w-4" />
                )}
                Xuất {effectiveRootName}_renamed.zip
              </button>
            </div>
          </div>

          {isExporting && (
            <div className="mb-4">
              <div className="mb-1 flex justify-between text-xs text-slate-500">
                <span>Đang đóng gói ZIP (STORE / stream)...</span>
                <span>{exportPct}%</span>
              </div>
              <div className="h-2 w-full overflow-hidden rounded-full bg-slate-100">
                <div
                  className="h-full rounded-full bg-blue-600 transition-all duration-200"
                  style={{ width: `${exportPct}%` }}
                />
              </div>
            </div>
          )}

          <div className="mb-5">
            <FolderDualActionBar
              targetRootPath={sourceLocalPath || activeRootFolderPath}
              actionSummary={`Dịch thư mục con sang Tiếng Anh và đổi tên ${flatEntries.length} ảnh theo chuẩn _ai.jpg trực tiếp trong thư mục gốc`}
              zipDisabled={flatEntries.length === 0 || isTranslating || isScanningDedup}
              inPlaceDisabled={
                !(sourceLocalPath || sourceHotelFolder || activeRootFolderPath) ||
                flatEntries.length === 0 ||
                isTranslating ||
                isScanningDedup
              }
              busyMode={dualBusy}
              lastSnapshotId={lastDualSnapshotId}
              lastStatusText={lastDualStatus}
              onExportZip={async () => {
                const targetDisk = sourceLocalPath || activeRootFolderPath;
                if (targetDisk) {
                  setDualBusy('zip');
                  try {
                    const stripLeadingRoot = (relPath: string, prefixToStrip: string) => {
                      const prefix = `${prefixToStrip}/`;
                      return relPath.startsWith(prefix)
                        ? relPath.slice(prefix.length)
                        : relPath;
                    };
                    const ops = flatEntries.map((entry) => ({
                      oldRelativePath: stripLeadingRoot(entry.item.relativePath, rootFolderName),
                      newRelativePath:
                        zipMode === 'flatten'
                          ? entry.newFileName
                          : stripLeadingRoot(entry.newRelativePath, effectiveRootName),
                    }));
                    const res = await translateRenameFolderDual({
                      mode: 'zip',
                      localFolderPath: targetDisk,
                      newRootFolderName: effectiveRootName,
                      operations: ops,
                      zipFileName: `${sanitizeFolderSegment(effectiveRootName) || 'Renamed'}_renamed.zip`,
                    });
                    if (res.mode === 'zip') {
                      const msg = `Đã xuất file ${res.fileName} (${flatEntries.length} ảnh).`;
                      setLastDualStatus(msg);
                      onNotify('success', msg);
                    }
                  } catch (err) {
                    onNotify(
                      'error',
                      err instanceof Error ? err.message : 'Lỗi xuất .ZIP đổi tên.',
                    );
                  } finally {
                    setDualBusy(null);
                  }
                  return;
                }
                await handleExportZip();
              }}
              onApplyInPlace={async () => {
                const targetDisk = sourceLocalPath || activeRootFolderPath;
                if (!targetDisk && !sourceHotelFolder) return;
                setDualBusy('inplace');
                try {
                  const stripLeadingRoot = (relPath: string, prefixToStrip: string) => {
                    const prefix = `${prefixToStrip}/`;
                    return relPath.startsWith(prefix)
                      ? relPath.slice(prefix.length)
                      : relPath;
                  };
                  const ops = flatEntries.map((entry) => ({
                    oldRelativePath: stripLeadingRoot(entry.item.relativePath, rootFolderName),
                    newRelativePath:
                      zipMode === 'flatten'
                        ? entry.newFileName
                        : stripLeadingRoot(entry.newRelativePath, effectiveRootName),
                  }));
                  const res = await translateRenameFolderDual({
                    mode: 'inplace',
                    hotelFolder: targetDisk ? undefined : sourceHotelFolder,
                    localFolderPath: targetDisk || undefined,
                    newRootFolderName: effectiveRootName,
                    cleanupEmptyDirs: true,
                    operations: ops,
                  });
                  if (res.mode === 'inplace') {
                    setLastDualSnapshotId(res.data.snapshotId);
                    setLastDualStatus(res.data.message);
                    onNotify('success', res.data.message);
                    const nextPath = res.data.rootFolderPath || targetDisk;
                    if (nextPath) {
                      const reloaded = await fetchLocalFolderFilesForRenamer(nextPath);
                      setRootFolderName(reloaded.rootFolderName);
                      setSourceHotelFolder(reloaded.hotelFolder);
                      setSourceLocalPath(reloaded.localFolderPath);
                      setDiskPathInput(reloaded.localFolderPath);
                      setRawFiles(reloaded.files);
                    }
                    refreshLocalDownloadsList();
                    onDiskRenamed?.();
                    await refreshFolderInfo();
                    await refreshSnapshots();
                  }
                } catch (err) {
                  onNotify(
                    'error',
                    err instanceof Error
                      ? err.message
                      : 'Lỗi đổi tên trực tiếp trên thư mục gốc.',
                  );
                } finally {
                  setDualBusy(null);
                }
              }}
            />
          </div>

          {/* Search + Expand/Collapse */}
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
            <div className="relative min-w-[260px] flex-1">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Tìm nhanh theo tên thư mục Tiếng Anh, tên gốc hoặc tên ảnh..."
                className="w-full rounded-xl border border-slate-200 bg-slate-50 py-2 pl-9 pr-3 text-xs text-slate-900 placeholder-slate-400 focus:border-blue-500 focus:bg-white focus:outline-none"
              />
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => handleExpandCollapseAll(true)}
                className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs text-slate-700 hover:bg-slate-50"
              >
                Mở rộng hết
              </button>
              <button
                type="button"
                onClick={() => handleExpandCollapseAll(false)}
                className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs text-slate-700 hover:bg-slate-50"
              >
                Thu gọn hết
              </button>
            </div>
          </div>

          {/* Grouped Preview List */}
          {visibleGroups.length === 0 ? (
            <div className="rounded-xl border border-dashed border-slate-200 py-8 text-center text-sm text-slate-400">
              Không có ảnh .jpg nào khớp điều kiện lọc.
            </div>
          ) : (
            <div className="space-y-3">
              {visibleGroups.slice(0, visibleGroupCount).map((group) => {
                const isOpen = Boolean(expandedGroups[group.groupKey]);
                const entryLimit = entryLimitsByGroup[group.groupKey] ?? 60;
                const isEditingThis = editingGroupKey === group.groupKey;
                const currentEditVal =
                  manualFolderOverrides[group.groupKey] ??
                  group.directFolderName;
                const showOriginalDiff =
                  group.directFolderName !== group.originalDirectFolderName;

                return (
                  <div
                    key={group.groupKey}
                    className="overflow-hidden rounded-xl border border-slate-200 bg-white"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 transition hover:bg-slate-50">
                      <button
                        type="button"
                        onClick={() =>
                          setExpandedGroups((prev) => ({
                            ...prev,
                            [group.groupKey]: !isOpen,
                          }))
                        }
                        className="flex min-w-0 flex-1 items-center gap-2.5 text-left"
                      >
                        {isOpen ? (
                          <ChevronDown className="h-4 w-4 shrink-0 text-slate-400" />
                        ) : (
                          <ChevronRight className="h-4 w-4 shrink-0 text-slate-400" />
                        )}
                        <Folder className="h-4 w-4 shrink-0 text-amber-500" />
                        <span className="truncate text-sm font-semibold text-slate-900">
                          {group.directFolderName}
                        </span>
                        {showOriginalDiff && (
                          <span className="truncate text-xs text-slate-500">
                            (Gốc: <code>{group.originalDirectFolderName}</code>)
                          </span>
                        )}
                        {group.isManuallyEdited && (
                          <span className="shrink-0 rounded border border-blue-200 bg-blue-50 px-1.5 py-0.5 text-[10px] font-medium text-blue-700">
                            Đã sửa tay
                          </span>
                        )}
                      </button>

                      <div className="flex shrink-0 items-center gap-2">
                        {isEditingThis ? (
                          <div
                            className="flex items-center gap-1.5"
                            onClick={(e) => e.stopPropagation()}
                          >
                            <input
                              type="text"
                              autoFocus
                              value={currentEditVal}
                              onChange={(e) => {
                                const val = e.target.value;
                                setManualFolderOverrides((prev) => ({
                                  ...prev,
                                  [group.groupKey]: val,
                                }));
                              }}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter' || e.key === 'Escape') {
                                  setEditingGroupKey(null);
                                }
                              }}
                              placeholder="Nhập tên Tiếng Anh..."
                              className="w-56 rounded-lg border border-blue-500 bg-white px-2.5 py-1 text-xs font-medium text-slate-900 focus:outline-none"
                            />
                            <button
                              type="button"
                              onClick={() => setEditingGroupKey(null)}
                              className="inline-flex items-center gap-1 rounded-lg bg-blue-600 px-2.5 py-1 text-xs font-semibold text-white hover:bg-blue-700"
                            >
                              <Check className="h-3.5 w-3.5" />
                              Xong
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setEditingGroupKey(group.groupKey);
                            }}
                            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs text-slate-700 hover:border-blue-400 hover:bg-slate-50"
                          >
                            <Pencil className="h-3 w-3" />
                            Sửa tên
                          </button>
                        )}

                        {group.isManuallyEdited && (
                          <button
                            type="button"
                            title="Khôi phục tên đã dịch tự động"
                            onClick={(e) => {
                              e.stopPropagation();
                              setManualFolderOverrides((prev) => {
                                const next = { ...prev };
                                delete next[group.groupKey];
                                return next;
                              });
                            }}
                            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs text-slate-600 hover:bg-slate-50"
                          >
                            <RotateCcw className="h-3 w-3" />
                          </button>
                        )}

                        <span className="rounded-md border border-slate-200 bg-slate-50 px-2 py-0.5 text-xs text-slate-600">
                          {group.entries.length} ảnh
                        </span>
                      </div>
                    </div>

                    {isOpen && (
                      <div className="divide-y divide-slate-100 border-t border-slate-200 bg-slate-50/50">
                        {group.entries.slice(0, entryLimit).map((entry) => (
                          <div
                            key={entry.item.id}
                            className="flex flex-wrap items-center gap-3 px-4 py-2 text-xs"
                          >
                            <LazyThumb
                              item={entry.item}
                              alt={entry.item.name}
                            />
                            <div className="min-w-0 flex-1">
                              <div className="truncate text-slate-500">
                                {entry.item.name}{' '}
                                <span className="text-slate-400">
                                  ({formatBytes(entry.item.size)})
                                </span>
                              </div>
                              <div className="mt-0.5 truncate font-semibold text-emerald-700">
                                ➔ {entry.newRelativePath}
                              </div>
                            </div>
                          </div>
                        ))}
                        {group.entries.length > entryLimit && (
                          <div className="flex flex-wrap items-center justify-between gap-2 bg-white px-4 py-2 text-xs text-slate-600">
                            <span>
                              Đang hiển thị {entryLimit}/{group.entries.length}{' '}
                              ảnh trong thư mục này
                            </span>
                            <div className="flex items-center gap-2">
                              <button
                                type="button"
                                onClick={() =>
                                  setEntryLimitsByGroup((prev) => ({
                                    ...prev,
                                    [group.groupKey]: entryLimit + 60,
                                  }))
                                }
                                className="rounded-lg bg-indigo-600 px-2.5 py-1 font-medium text-white hover:bg-indigo-500 cursor-pointer"
                              >
                                + Xem thêm{' '}
                                {Math.min(60, group.entries.length - entryLimit)}{' '}
                                ảnh
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  setEntryLimitsByGroup((prev) => ({
                                    ...prev,
                                    [group.groupKey]: group.entries.length,
                                  }))
                                }
                                className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 font-medium text-slate-700 hover:bg-slate-100 cursor-pointer"
                              >
                                Hiện tất cả ({group.entries.length})
                              </button>
                            </div>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
              <ListPaginationBar
                shownCount={visibleGroupCount}
                totalCount={visibleGroups.length}
                step={25}
                itemLabel="nhóm thư mục"
                onShowMore={() => setVisibleGroupCount((c) => c + 25)}
                onShowAll={() => setVisibleGroupCount(visibleGroups.length)}
                onCollapse={() => setVisibleGroupCount(25)}
              />
            </div>
          )}
        </section>
      )}

      {rawFiles.length === 0 && (
        <FolderDualActionBar
          targetRootPath={activeRootFolderPath}
          actionSummary="Tự động dịch tên thư mục con sang Tiếng Anh và đổi tên toàn bộ ảnh theo chuẩn _ai.jpg"
          zipDisabled={!activeRootFolderPath}
          inPlaceDisabled={!activeRootFolderPath}
          busyMode={dualBusy}
          lastSnapshotId={lastDualSnapshotId}
          lastStatusText={lastDualStatus}
          onExportZip={async () => {
            if (!activeRootFolderPath) return;
            setDualBusy('zip');
            try {
              const res = await translateRenameFolderDual({
                mode: 'zip',
                localFolderPath: activeRootFolderPath,
                stripTrailingCount,
                separator: formula.separator,
                padLength: formula.padLength,
                startNumber: formula.startNumber,
                suffix: formula.suffix,
              });
              if (res.mode === 'zip') {
                setLastDualStatus(`Đã xuất file ${res.fileName}.`);
                onNotify('success', `Đã xuất file ${res.fileName}`);
              }
            } catch (err) {
              onNotify(
                'error',
                err instanceof Error ? err.message : 'Lỗi xuất .ZIP đổi tên.',
              );
            } finally {
              setDualBusy(null);
            }
          }}
          onApplyInPlace={async () => {
            if (!activeRootFolderPath) return;
            setDualBusy('inplace');
            try {
              const res = await translateRenameFolderDual({
                mode: 'inplace',
                localFolderPath: activeRootFolderPath,
                stripTrailingCount,
                separator: formula.separator,
                padLength: formula.padLength,
                startNumber: formula.startNumber,
                suffix: formula.suffix,
                cleanupEmptyDirs: true,
              });
              if (res.mode === 'inplace') {
                setLastDualSnapshotId(res.data.snapshotId);
                setLastDualStatus(res.data.message);
                onNotify('success', res.data.message);
                await refreshFolderInfo();
                await refreshSnapshots();
                onDiskRenamed?.();
              }
            } catch (err) {
              onNotify(
                'error',
                err instanceof Error
                  ? err.message
                  : 'Lỗi đổi tên trực tiếp trên thư mục gốc.',
              );
            } finally {
              setDualBusy(null);
            }
          }}
        />
      )}
    </div>
  );
};
