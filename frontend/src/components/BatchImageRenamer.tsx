import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import JSZip from 'jszip';
import {
  Check,
  ChevronDown,
  ChevronRight,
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
  Sparkles,
  Trash2,
} from 'lucide-react';
import {
  applyRenameOnDisk,
  cleanDuplicatesOnDisk,
  fetchHotelFilesForRenamer,
  fetchLocalFolderFilesForRenamer,
  listDownloadedHotels,
  scanDuplicatesOnDisk,
  translateFolderNames,
} from '../services/api';
import {
  AutoRenameConfig,
  DeduplicateScope,
  DownloadedHotelSummary,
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
  // 'pascal': Bỏ khoảng trắng & dấu '-', giữ nguyên acronym (TV, VIP...)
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

function needsTranslationOrCleanup(names: string[], stripCount: boolean): boolean {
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
      setSrc(item.remoteUrl);
    }
    return undefined;
  }, [item]);

  if (!src) {
    return <div className="h-10 w-14 shrink-0 rounded bg-slate-800" />;
  }

  return (
    <img
      src={src}
      alt={alt}
      loading="lazy"
      className="h-10 w-14 shrink-0 rounded border border-slate-700 bg-slate-900 object-cover"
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

  // Nạp trực tiếp từ ổ cứng / backend/downloads
  const [downloadedFolders, setDownloadedFolders] = useState<
    DownloadedHotelSummary[]
  >([]);
  const [isLoadingDownloadsList, setIsLoadingDownloadsList] = useState(false);
  const [diskPathInput, setDiskPathInput] = useState('');
  const [isLoadingDiskFolder, setIsLoadingDiskFolder] = useState(false);

  // Cấu hình công thức & dịch thuật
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

  // Tích hợp lọc ảnh trùng tự động trước khi đổi tên
  const [autoDedupEnabled, setAutoDedupEnabled] = useState(false);
  const [dedupScope, setDedupScope] = useState<DeduplicateScope>('all');
  const [dedupFingerprints, setDedupFingerprints] = useState<
    ImageFingerprint[]
  >([]);
  const [isScanningDedup, setIsScanningDedup] = useState(false);
  const [dedupProgress, setDedupProgress] = useState({ done: 0, total: 0 });

  const [searchQuery, setSearchQuery] = useState('');
  const [expandedGroups, setExpandedGroups] = useState<Record<string, boolean>>(
    {},
  );
  const [isExporting, setIsExporting] = useState(false);
  const [exportPct, setExportPct] = useState(0);
  const [isApplyingDisk, setIsApplyingDisk] = useState(false);

  const refreshLocalDownloadsList = useCallback(async () => {
    setIsLoadingDownloadsList(true);
    try {
      const list = await listDownloadedHotels();
      setDownloadedFolders(list);
    } catch {
      // Bỏ qua lỗi im lặng khi khởi tạo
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

  // Nhận batch chuyển từ Tab 1, Tab 2 hoặc Tab 5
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

  // Quét băm ảnh 2 tầng khi người dùng bật công tắc lọc trùng trên Tab 3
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
            similarityThreshold: 97,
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
            : 'Lỗi khi tự động lọc ảnh trùng trong Tab Đổi Tên.',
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
      };
    }
    return clusterDuplicateFingerprints(dedupFingerprints, {
      scope: dedupScope,
      similarityThreshold: 97,
    });
  }, [
    autoDedupEnabled,
    dedupFingerprints,
    dedupScope,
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

  // Trích danh sách tên thư mục duy nhất (gốc + tất cả thư mục con)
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

  // Tự động dịch khi nạp thư mục mới hoặc bật dịch / đổi stripTrailingCount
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

  // Tính tên thư mục gốc xuất ra (Ưu tiên Sửa tay > Dịch tự động > Tên gốc)
  const effectiveRootName = useMemo(() => {
    const manual = sanitizeFolderSegment(manualRootName);
    if (manual) return manual;
    if (autoTranslateEnabled) {
      const translated = translatedFolderMap[rootFolderName];
      if (translated) return sanitizeFolderSegment(translated) || rootFolderName;
    }
    return sanitizeFolderSegment(rootFolderName) || rootFolderName;
  }, [manualRootName, autoTranslateEnabled, translatedFolderMap, rootFolderName]);

  // Tính danh sách nhóm + tên file theo đúng thứ tự: Dịch thư mục -> Đổi tên file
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

      // Xây dựng lại đường dẫn thư mục đã dịch
      const translatedSegments = segments.map((seg, idx) => {
        if (idx === segments.length - 1) {
          // Nếu folder gốc trùng với folder hiện tại (ảnh nằm thẳng ở gốc)
          if (segments.length === 1 && seg === rootFolderName) {
            return effectiveDirectFolderName;
          }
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

  // Mặc định mở 2 nhóm đầu tiên khi có danh sách mới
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
    setSourceLabel('Từ thư mục trên máy (kéo thả / chọn)');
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
      setSourceLabel(`Từ backend/downloads: ${res.hotelFolder}`);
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
          : 'Không thể nạp thư mục từ backend/downloads.',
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
      const zipBaseName = sanitizeFolderSegment(effectiveRootName) || 'RenamedPhotos';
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
      // Nếu bật tự động lọc trùng: chuyển ảnh trùng vào _Duplicates_Backup/ trước khi đổi tên
      let backedUpCount = 0;
      if (
        autoDedupEnabled &&
        dedupClustering.recommendedRemovePaths.size > 0
      ) {
        const cleanRes = await cleanDuplicatesOnDisk({
          hotelFolder: sourceLocalPath ? undefined : sourceHotelFolder,
          localFolderPath: sourceLocalPath,
          action: 'backup',
          duplicateRelativePaths: Array.from(
            dedupClustering.recommendedRemovePaths,
          ),
          renumberAiFiles: false,
        });
        backedUpCount = cleanRes.processedCount;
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

      // Đồng bộ lại danh sách tệp trực tiếp từ ổ cứng sau khi đổi tên thư mục & file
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
      {/* Input Zone */}
      <section className="rounded-2xl border border-slate-800 bg-slate-900/80 p-5 shadow-xl">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="flex items-center gap-2 text-base font-bold text-slate-100">
              <Sparkles className="h-5 w-5 text-violet-400" />
              Đổi tên ảnh hàng loạt theo tên thư mục Tiếng Anh (_ai.jpg)
            </h2>
            <p className="mt-0.5 text-xs text-slate-400">
              Tự động dịch tên thư mục Hàn / Việt / Nhật / Trung sang Tiếng Anh trước khi đổi tên thư mục &amp; file ảnh bên trong.
              {sourceLabel && (
                <span className="ml-2 rounded bg-violet-500/15 px-2 py-0.5 text-violet-300">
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
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-800 px-3 py-2 text-xs font-medium text-slate-300 hover:bg-slate-700"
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
          className={`flex cursor-pointer flex-col items-center justify-center rounded-2xl border-2 border-dashed p-7 text-center transition ${
            isDragging
              ? 'border-violet-400 bg-violet-500/10'
              : 'border-slate-700 bg-slate-950/60 hover:border-violet-500/60 hover:bg-slate-950'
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
            <Loader2 className="mb-2 h-8 w-8 animate-spin text-violet-400" />
          ) : (
            <FolderUp className="mb-2 h-8 w-8 text-violet-400" />
          )}
          <p className="text-sm font-semibold text-slate-200">
            Kéo thả thư mục gốc chứa các thư mục con hoặc bấm để chọn
          </p>
          <p className="mt-1 text-xs text-slate-400">
            Hỗ trợ thư mục tiếng Hàn / Việt / Nhật / Trung • Tự động dịch sang Tiếng Anh chuẩn khách sạn và sắp xếp số tự nhiên
          </p>
        </div>

        {/* Nạp trực tiếp từ ổ cứng / backend/downloads để đổi tên trực tiếp không cần ZIP */}
        <div className="mt-4 rounded-xl border border-slate-800 bg-slate-950/60 p-4">
          <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs font-semibold text-slate-200">
              <FolderOpen className="h-4 w-4 text-amber-400" />
              Hoặc nạp trực tiếp từ ổ cứng Windows / thư mục đã tải (để đổi tên trực tiếp không cần tải ZIP)
            </div>
            <button
              type="button"
              onClick={refreshLocalDownloadsList}
              disabled={isLoadingDownloadsList}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1 text-[11px] text-slate-300 hover:bg-slate-700"
            >
              <RefreshCw
                className={`h-3 w-3 ${isLoadingDownloadsList ? 'animate-spin' : ''}`}
              />
              Làm mới danh sách
            </button>
          </div>

          <div className="flex flex-col gap-2 sm:flex-row">
            <input
              type="text"
              value={diskPathInput}
              onChange={(e) => setDiskPathInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') handleLoadFromDiskPath();
              }}
              placeholder="Nhập đường dẫn thư mục trên máy (VD: D:\Hotels\브라운스위트 부산역)"
              className="flex-1 rounded-xl border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-slate-100 placeholder-slate-500 focus:border-amber-500 focus:outline-none"
            />
            <button
              type="button"
              disabled={!diskPathInput.trim() || isLoadingDiskFolder}
              onClick={handleLoadFromDiskPath}
              className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-xl border border-amber-500/40 bg-amber-500/15 px-4 py-2 text-xs font-semibold text-amber-200 transition hover:bg-amber-500/25 disabled:opacity-50"
            >
              {isLoadingDiskFolder ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <FolderOpen className="h-3.5 w-3.5" />
              )}
              Nạp từ ổ cứng
            </button>
          </div>

          {downloadedFolders.length > 0 && (
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1 text-[11px] text-slate-400">
                <FolderClock className="h-3.5 w-3.5 text-amber-400" />
                Chọn nhanh trong backend/downloads:
              </span>
              {downloadedFolders.map((item) => (
                <button
                  key={item.hotelFolder}
                  type="button"
                  disabled={isLoadingDiskFolder}
                  onClick={() => handleLoadDownloadedHotel(item.hotelFolder)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1 text-xs text-slate-200 transition hover:border-violet-500/60 hover:bg-violet-500/10"
                >
                  <Folder className="h-3.5 w-3.5 text-amber-400" />
                  <span className="font-medium">{item.hotelFolder}</span>
                  <span className="text-[11px] text-slate-400">
                    ({item.tabCount} nhóm • {item.imageCount} ảnh)
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>
      </section>

      {/* Formula Config & Live Preview */}
      <section className="rounded-2xl border border-slate-800 bg-slate-900/80 p-5 shadow-xl">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-3">
            <h3 className="text-sm font-semibold text-slate-100">
              Cấu hình dịch thuật &amp; công thức đổi tên (Live Preview)
            </h3>
            <span className="rounded-lg border border-violet-500/30 bg-violet-500/10 px-3 py-1 text-xs text-violet-200">
              <code>
                {autoTranslateEnabled
                  ? '패밀리 스위트 마리나 A (31)/001.jpg'
                  : 'ThuMucCha/PhongNgu/IMG_01.jpg'}
              </code>{' '}
              ➔{' '}
              {autoTranslateEnabled && (
                <>
                  <span className="text-amber-300">{sampleFolder}/</span>
                </>
              )}
              <strong>{sampleResult}</strong>
            </span>
          </div>

          <button
            type="button"
            onClick={handleResetDefault}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-700"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            Mặc định gốc
          </button>
        </div>

        {/* Bộ điều khiển Dịch Thuật Tiếng Anh */}
        <div className="mb-5 rounded-xl border border-sky-500/30 bg-sky-500/5 p-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <label className="flex cursor-pointer items-center gap-3 text-sm font-semibold text-slate-100">
              <button
                type="button"
                role="switch"
                aria-checked={autoTranslateEnabled}
                onClick={() => setAutoTranslateEnabled((prev) => !prev)}
                className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition ${
                  autoTranslateEnabled ? 'bg-sky-500' : 'bg-slate-700'
                }`}
              >
                <span
                  className={`inline-block h-4 w-4 transform rounded-full bg-white transition ${
                    autoTranslateEnabled ? 'translate-x-6' : 'translate-x-1'
                  }`}
                />
              </button>
              <span className="flex items-center gap-1.5">
                <Globe className="h-4 w-4 text-sky-400" />
                Tự động dịch tên thư mục sang Tiếng Anh trước khi đổi tên
              </span>
            </label>

            <button
              type="button"
              disabled={isTranslating || uniqueFolderSegments.length === 0}
              onClick={handleRetranslateAll}
              className="inline-flex items-center gap-1.5 rounded-xl border border-sky-500/40 bg-sky-500/15 px-3.5 py-1.5 text-xs font-semibold text-sky-200 transition hover:bg-sky-500/25 disabled:opacity-50"
            >
              {isTranslating ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  Đang dịch {translatingCount} thư mục sang Tiếng Anh...
                </>
              ) : (
                <>
                  <RefreshCw className="h-3.5 w-3.5" />
                  Dịch lại tên thư mục
                </>
              )}
            </button>
          </div>

          <div className="mt-3.5 grid grid-cols-1 gap-4 lg:grid-cols-2">
            <label className="flex cursor-pointer items-center gap-2.5 rounded-xl border border-slate-800 bg-slate-950/60 px-3.5 py-2.5 text-xs text-slate-200">
              <input
                type="checkbox"
                checked={stripTrailingCount}
                onChange={(e) => setStripTrailingCount(e.target.checked)}
                className="h-4 w-4 rounded border-slate-600 bg-slate-950 text-sky-500"
              />
              <span>
                Loại bỏ số lượng <code>(N)</code> ở cuối tên thư mục (VD:{' '}
                <code>(31)</code>)
              </span>
            </label>

            <label className="space-y-1 text-xs">
              <span className="text-slate-400">
                Định dạng tên thư mục khi ghép vào tên file ảnh
              </span>
              <select
                value={folderPrefixFormat}
                onChange={(e) =>
                  setFolderPrefixFormat(e.target.value as FolderPrefixFormat)
                }
                className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100"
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
        </div>

        {/* Bộ điều khiển Tự động lọc ảnh trùng trước khi đổi tên */}
        <div className="mb-5 rounded-xl border border-emerald-500/30 bg-emerald-500/5 p-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <label className="flex cursor-pointer items-center gap-3 text-sm font-semibold text-slate-100">
              <input
                type="checkbox"
                checked={autoDedupEnabled}
                onChange={(e) => setAutoDedupEnabled(e.target.checked)}
                className="h-4 w-4 rounded border-slate-600 bg-slate-950 text-emerald-500"
              />
              <span className="flex items-center gap-1.5">
                <CopyCheck className="h-4 w-4 text-emerald-400" />
                Tự động lọc bỏ ảnh trùng nhau trước khi đánh số đổi tên (SHA-256 + dHash 256-bit)
              </span>
            </label>

            {autoDedupEnabled && (
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <select
                  value={dedupScope}
                  onChange={(e) =>
                    setDedupScope(e.target.value as DeduplicateScope)
                  }
                  className="rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1 text-xs text-slate-100"
                >
                  <option value="all">Lọc trùng trên toàn bộ khách sạn</option>
                  <option value="per_folder">
                    Chỉ lọc trong từng thư mục con
                  </option>
                </select>

                {isScanningDedup ? (
                  <span className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500/20 px-2.5 py-1 text-emerald-200">
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    Đang lọc ảnh trùng {dedupProgress.done}/
                    {dedupProgress.total}...
                  </span>
                ) : (
                  rawFiles.length > 0 && (
                    <span className="rounded-lg bg-emerald-500/15 px-2.5 py-1 text-emerald-200">
                      Đã lọc bỏ{' '}
                      <strong>{dedupClustering.duplicateCount}</strong> ảnh trùng •
                      Tiết kiệm{' '}
                      <strong>{formatBytes(dedupClustering.savedBytes)}</strong>
                    </span>
                  )
                )}
              </div>
            )}
          </div>
          {autoDedupEnabled && (
            <p className="mt-1.5 text-[11px] text-slate-400">
              Ảnh trùng lặp sẽ được loại bỏ trước khi đánh số <code>1, 2, 3...</code> (khi lưu trực tiếp trên ổ cứng sẽ chuyển bản trùng sang <code>_Duplicates_Backup/</code>).
            </p>
          )}
        </div>

        {/* Công thức đổi tên file */}
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <label className="space-y-1.5 text-xs">
            <span className="text-slate-400">Ký tự nối (Thư mục - Số)</span>
            <select
              value={formula.separator}
              onChange={(e) =>
                setFormula({
                  ...formula,
                  separator: e.target.value as AutoRenameConfig['separator'],
                })
              }
              className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2.5 text-sm text-slate-100"
            >
              <option value="">Viết liền (&quot;&quot;) — Mặc định</option>
              <option value="_">Gạch dưới (&quot;_&quot;)</option>
              <option value="-">Gạch ngang (&quot;-&quot;)</option>
              <option value=" ">Khoảng trắng (&quot; &quot;)</option>
            </select>
          </label>

          <label className="space-y-1.5 text-xs">
            <span className="text-slate-400">Định dạng số tăng dần</span>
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
              className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2.5 text-sm text-slate-100"
            >
              <option value={1}>1, 2, 3... (Mặc định)</option>
              <option value={2}>01, 02, 03...</option>
              <option value={3}>001, 002, 003...</option>
            </select>
          </label>

          <label className="space-y-1.5 text-xs">
            <span className="text-slate-400">
              Bắt đầu đếm từ số (mỗi thư mục con)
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
              className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2.5 text-sm text-slate-100"
            />
          </label>

          <label className="space-y-1.5 text-xs">
            <span className="text-slate-400">Hậu tố + Đuôi ảnh</span>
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
              className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2.5 text-sm text-slate-100"
            />
          </label>
        </div>

        <div className="mt-4 flex flex-wrap items-center justify-between gap-4 border-t border-slate-800 pt-4 text-sm">
          <div className="flex flex-wrap items-center gap-5">
            <label className="flex cursor-pointer items-center gap-2 text-slate-200">
              <input
                type="checkbox"
                checked={includeJpeg}
                onChange={(e) => setIncludeJpeg(e.target.checked)}
                className="h-4 w-4 rounded border-slate-600 bg-slate-950 text-violet-500"
              />
              Lấy cả đuôi <code>.jpeg</code>
            </label>

            <label className="flex cursor-pointer items-center gap-2 text-slate-200">
              <input
                type="radio"
                name="zipMode"
                checked={zipMode === 'preserve'}
                onChange={() => setZipMode('preserve')}
                className="text-violet-500"
              />
              Giữ nguyên cấu trúc các thư mục con
            </label>

            <label className="flex cursor-pointer items-center gap-2 text-slate-200">
              <input
                type="radio"
                name="zipMode"
                checked={zipMode === 'flatten'}
                onChange={() => setZipMode('flatten')}
                className="text-violet-500"
              />
              Gộp tất cả ảnh đã đổi tên vào 1 thư mục duy nhất
            </label>
          </div>
        </div>
      </section>

      {/* Stats + Preview + Export */}
      {rawFiles.length > 0 && (
        <section className="rounded-2xl border border-slate-800 bg-slate-900/80 p-5 shadow-xl">
          {/* Root folder bilingual banner */}
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-800 bg-slate-950/70 px-4 py-3">
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <Folder className="h-4 w-4 text-sky-400" />
              <span className="text-slate-400">Thư mục gốc xuất ra:</span>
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
                    className="w-64 rounded-lg border border-sky-500 bg-slate-900 px-2.5 py-1 text-xs font-semibold text-white focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => setIsEditingRoot(false)}
                    className="inline-flex items-center gap-1 rounded-lg bg-sky-500 px-2.5 py-1 text-xs font-semibold text-white hover:bg-sky-400"
                  >
                    <Check className="h-3.5 w-3.5" />
                    Xong
                  </button>
                </div>
              ) : (
                <>
                  <strong className="text-sm text-sky-300">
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
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1 text-[11px] text-slate-300 hover:bg-slate-700"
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
                className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1 text-xs text-slate-200 hover:bg-slate-700"
              >
                <Pencil className="h-3 w-3" />
                Sửa tên thư mục gốc
              </button>
            </div>
          </div>

          {/* Stats & Export actions */}
          <div className="mb-4 flex flex-wrap items-center justify-between gap-4 border-b border-slate-800 pb-4">
            <div className="flex flex-wrap items-center gap-3 text-sm">
              <span className="rounded-lg bg-slate-800 px-3 py-1.5 text-slate-200">
                Thư mục con: <strong>{groups.length}</strong>
              </span>
              <span className="rounded-lg bg-violet-500/15 px-3 py-1.5 text-violet-200">
                Ảnh hợp lệ: <strong>{flatEntries.length}</strong>
              </span>
              <span className="rounded-lg bg-sky-500/15 px-3 py-1.5 text-sky-200">
                Tổng dung lượng: <strong>{formatBytes(totalBytes)}</strong>
              </span>
              {isTranslating && (
                <span className="inline-flex items-center gap-1.5 rounded-lg bg-sky-500/20 px-3 py-1.5 text-xs font-medium text-sky-200">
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
                  className="inline-flex items-center gap-2 rounded-xl border border-amber-500/40 bg-amber-500/15 px-4 py-2.5 text-sm font-semibold text-amber-200 transition hover:bg-amber-500/25 disabled:opacity-50"
                >
                  {isApplyingDisk ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <HardDriveDownload className="h-4 w-4" />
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
                className="inline-flex items-center gap-2 rounded-xl bg-gradient-to-r from-violet-500 to-indigo-600 px-5 py-2.5 text-sm font-semibold text-white shadow-lg shadow-violet-500/20 transition hover:from-violet-400 hover:to-indigo-500 disabled:opacity-50"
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
              <div className="mb-1 flex justify-between text-xs text-slate-400">
                <span>Đang đóng gói ZIP (STORE / stream)...</span>
                <span>{exportPct}%</span>
              </div>
              <div className="h-2 w-full overflow-hidden rounded-full bg-slate-800">
                <div
                  className="h-full rounded-full bg-violet-500 transition-all duration-200"
                  style={{ width: `${exportPct}%` }}
                />
              </div>
            </div>
          )}

          {/* Search + Expand/Collapse */}
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
            <div className="relative min-w-[260px] flex-1">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Tìm nhanh theo tên thư mục Tiếng Anh, tên gốc hoặc tên ảnh..."
                className="w-full rounded-xl border border-slate-700 bg-slate-950 py-2 pl-9 pr-3 text-xs text-slate-100 placeholder-slate-500 focus:border-violet-500 focus:outline-none"
              />
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => handleExpandCollapseAll(true)}
                className="rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs text-slate-200 hover:bg-slate-700"
              >
                Mở rộng hết
              </button>
              <button
                type="button"
                onClick={() => handleExpandCollapseAll(false)}
                className="rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs text-slate-200 hover:bg-slate-700"
              >
                Thu gọn hết
              </button>
            </div>
          </div>

          {/* Grouped Preview List */}
          {visibleGroups.length === 0 ? (
            <div className="rounded-xl border border-dashed border-slate-800 py-8 text-center text-sm text-slate-500">
              Không có ảnh .jpg nào khớp điều kiện lọc.
            </div>
          ) : (
            <div className="space-y-3">
              {visibleGroups.map((group) => {
                const isOpen = Boolean(expandedGroups[group.groupKey]);
                const isEditingThis = editingGroupKey === group.groupKey;
                const currentEditVal =
                  manualFolderOverrides[group.groupKey] ??
                  group.directFolderName;
                const showOriginalDiff =
                  group.directFolderName !== group.originalDirectFolderName;

                return (
                  <div
                    key={group.groupKey}
                    className="overflow-hidden rounded-xl border border-slate-800 bg-slate-950/60"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 transition hover:bg-slate-900/80">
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
                        <Folder className="h-4 w-4 shrink-0 text-amber-400" />
                        <span className="truncate text-sm font-semibold text-slate-100">
                          {group.directFolderName}
                        </span>
                        {showOriginalDiff && (
                          <span className="truncate text-xs text-slate-400">
                            (Gốc: <code>{group.originalDirectFolderName}</code>)
                          </span>
                        )}
                        {group.isManuallyEdited && (
                          <span className="shrink-0 rounded bg-sky-500/20 px-1.5 py-0.5 text-[10px] font-medium text-sky-300">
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
                              className="w-56 rounded-lg border border-violet-500 bg-slate-900 px-2.5 py-1 text-xs font-medium text-white focus:outline-none"
                            />
                            <button
                              type="button"
                              onClick={() => setEditingGroupKey(null)}
                              className="inline-flex items-center gap-1 rounded-lg bg-violet-600 px-2.5 py-1 text-xs font-semibold text-white hover:bg-violet-500"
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
                            className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1 text-xs text-slate-200 hover:border-violet-500/50 hover:bg-slate-700"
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
                            className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-2 py-1 text-xs text-slate-300 hover:bg-slate-700"
                          >
                            <RotateCcw className="h-3 w-3" />
                          </button>
                        )}

                        <span className="rounded-md bg-slate-800 px-2 py-0.5 text-xs text-slate-300">
                          {group.entries.length} ảnh
                        </span>
                      </div>
                    </div>

                    {isOpen && (
                      <div className="divide-y divide-slate-800/70 border-t border-slate-800">
                        {group.entries.map((entry) => (
                          <div
                            key={entry.item.id}
                            className="flex flex-wrap items-center gap-3 px-4 py-2 text-xs"
                          >
                            <LazyThumb
                              item={entry.item}
                              alt={entry.item.name}
                            />
                            <div className="min-w-0 flex-1">
                              <div className="truncate text-slate-400">
                                {entry.item.name}{' '}
                                <span className="text-slate-600">
                                  ({formatBytes(entry.item.size)})
                                </span>
                              </div>
                              <div className="mt-0.5 truncate font-medium text-emerald-300">
                                ➔ {entry.newRelativePath}
                              </div>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </section>
      )}
    </div>
  );
};
