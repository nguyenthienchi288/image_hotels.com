import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import JSZip from 'jszip';
import { TaskApiToggleBar } from './TaskApiToggleBar';
import { JobExecutionBar } from './common/JobExecutionBar';
import {
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  CopyCheck,
  Download,
  Folder,
  FolderClock,
  FolderOpen,
  FolderUp,
  HardDrive,
  Loader2,
  RefreshCw,
  RotateCcw,
  Settings2,
  ShieldCheck,
  Sparkles,
  Trash2,
  X,
  ZoomIn,
} from 'lucide-react';
import {
  cleanDuplicatesOnDisk,
  dedupFolderDual,
  exportRootFolderZip,
  getLightThumbUrl,
  listDownloadedHotels,
  recordActivityLog,
  scanDuplicatesOnDisk,
} from '../services/api';
import { useActiveFolder } from '../context/ActiveFolderContext';
import { FolderDualActionBar } from './common/FolderDualActionBar';
import { ListPaginationBar } from './ListPaginationBar';
import {
  ClusterSortOrder,
  DeduplicateScope,
  DownloadedHotelSummary,
  DuplicateCluster,
  FolderOutputMode,
  ImageFingerprint,
  KeeperPriorityMode,
  RenamerHandoffBatch,
  SimilarityEdge,
  ToastMessage,
  WorkspaceImageFile,
} from '../types';
import {
  formatBytes,
  getExtension,
  scanDataTransferItems,
  scanInputFileList,
} from '../utils/folderScanner';
import {
  buildSparseSimilarityEdges,
  clusterDuplicateFingerprints,
  computeBrowserFingerprints,
  computeDiffTagsAgainstKeeper,
} from '../utils/imageHasher';

interface DuplicateImageFinderProps {
  onSendToRenamer: (batch: RenamerHandoffBatch) => void;
  onNotify: (type: ToastMessage['type'], text: string) => void;
  onDiskCleaned?: () => void;
}

const IMAGE_EXTENSIONS = new Set([
  '.jpg',
  '.jpeg',
  '.png',
  '.webp',
  '.avif',
  '.jfif',
  '.bmp',
  '.gif',
  '.svg',
  '.ico',
  '.tif',
  '.tiff',
]);

const FingerThumb: React.FC<{
  fp: ImageFingerprint;
  fileObj?: File;
  className?: string;
  fullRes?: boolean;
}> = ({ fp, fileObj, className, fullRes = false }) => {
  const [src, setSrc] = useState<string>('');

  useEffect(() => {
    if (fileObj) {
      const objUrl = URL.createObjectURL(fileObj);
      setSrc(objUrl);
      return () => URL.revokeObjectURL(objUrl);
    }
    if (fp.localUrl) {
      setSrc(fullRes ? fp.localUrl : getLightThumbUrl(fp.localUrl, 280));
    }
    return undefined;
  }, [fileObj, fp.localUrl, fullRes]);

  if (!src) {
    return (
      <div
        className={
          className ||
          'flex h-36 w-full items-center justify-center rounded-lg bg-slate-100 text-xs text-slate-400'
        }
      >
        Đang tải...
      </div>
    );
  }

  return (
    <img
      src={src}
      alt={fp.fileName}
      loading="lazy"
      decoding="async"
      className={
        className ||
        'h-36 w-full rounded-lg border border-slate-200 bg-slate-100 object-cover'
      }
    />
  );
};

export const DuplicateImageFinder: React.FC<DuplicateImageFinderProps> = ({
  onSendToRenamer,
  onNotify,
  onDiskCleaned,
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const scanAbortRef = useRef<AbortController | null>(null);

  const [mode, setMode] = useState<'none' | 'browser' | 'disk'>('none');
  const [rootFolderName, setRootFolderName] = useState('ThuMucAnh');
  const [sourceLabel, setSourceLabel] = useState('');
  const [sourceHotelFolder, setSourceHotelFolder] = useState<
    string | undefined
  >(undefined);
  const [sourceLocalPath, setSourceLocalPath] = useState<string | undefined>(
    undefined,
  );

  const [browserFilesById, setBrowserFilesById] = useState<
    Map<string, WorkspaceImageFile>
  >(new Map());
  const [fingerprints, setFingerprints] = useState<ImageFingerprint[]>([]);
  const [sparseEdges, setSparseEdges] = useState<SimilarityEdge[] | undefined>(
    undefined,
  );
  const [scanDurationMs, setScanDurationMs] = useState<number>(0);

  const [downloadedFolders, setDownloadedFolders] = useState<
    DownloadedHotelSummary[]
  >([]);
  const [isLoadingDownloadsList, setIsLoadingDownloadsList] = useState(false);
  const [diskPathInput, setDiskPathInput] = useState('');

  const [isDragging, setIsDragging] = useState(false);
  const [isScanning, setIsScanning] = useState(false);
  const [scanProgress, setScanProgress] = useState({ done: 0, total: 0 });

  const [scope, setScope] = useState<DeduplicateScope>('all');
  const [similarityThreshold, setSimilarityThreshold] = useState<number>(82);
  const [keeperMode, setKeeperMode] = useState<KeeperPriorityMode>(
    'balanced_sharp_size',
  );
  const [clusterSortOrder, setClusterSortOrder] =
    useState<ClusterSortOrder>('asc');
  const [showAdvanced, setShowAdvanced] = useState(false);

  const [removedIds, setRemovedIds] = useState<Set<string>>(new Set());
  const manualKeepIdsRef = useRef<Set<string>>(new Set());
  const manualKeepAllIdsRef = useRef<Set<string>>(new Set());

  const [lightboxState, setLightboxState] = useState<{
    cluster: DuplicateCluster;
    itemIdx: number;
  } | null>(null);

  const [isExportingZip, setIsExportingZip] = useState(false);
  const [exportPct, setExportPct] = useState(0);
  const [diskCleanAction, setDiskCleanAction] = useState<'backup' | 'delete'>(
    'backup',
  );
  const [renumberAiFiles, setRenumberAiFiles] = useState(false);
  const [isCleaningDisk, setIsCleaningDisk] = useState(false);
  const [visibleClusterCount, setVisibleClusterCount] = useState(25);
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

  useEffect(() => {
    setVisibleClusterCount(25);
  }, [fingerprints, clusterSortOrder, scope, similarityThreshold]);

  const refreshDownloadsList = useCallback(async () => {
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
    refreshDownloadsList();
    return () => {
      scanAbortRef.current?.abort();
    };
  }, [refreshDownloadsList]);

  const fpById = useMemo(
    () => new Map(fingerprints.map((fp) => [fp.id, fp])),
    [fingerprints],
  );

  const clustering = useMemo(() => {
    return clusterDuplicateFingerprints(fingerprints, {
      scope,
      similarityThreshold,
      keeperMode,
      edges: sparseEdges,
    });
  }, [fingerprints, scope, similarityThreshold, keeperMode, sparseEdges]);

  const sortedClusters = useMemo(() => {
    const list = [...clustering.clusters];
    list.sort((a, b) => {
      if (clusterSortOrder === 'asc') {
        if (a.minSimilarity !== b.minSimilarity) {
          return a.minSimilarity - b.minSimilarity;
        }
        return a.avgSimilarity - b.avgSimilarity;
      }
      if (b.maxSimilarity !== a.maxSimilarity) {
        return b.maxSimilarity - a.maxSimilarity;
      }
      return b.avgSimilarity - a.avgSimilarity;
    });
    return list;
  }, [clustering.clusters, clusterSortOrder]);

  useEffect(() => {
    const nextRemoved = new Set<string>();
    const manualKeepIds = manualKeepIdsRef.current;
    const manualKeepAllIds = manualKeepAllIdsRef.current;

    for (const cluster of clustering.clusters) {
      const hasManualKeepAll = cluster.items.some((it) =>
        manualKeepAllIds.has(it.fingerprintId),
      );
      if (hasManualKeepAll) {
        continue;
      }
      const manualKeepItem = cluster.items.find((it) =>
        manualKeepIds.has(it.fingerprintId),
      );
      if (manualKeepItem) {
        for (const it of cluster.items) {
          if (it.fingerprintId !== manualKeepItem.fingerprintId) {
            nextRemoved.add(it.fingerprintId);
          }
        }
      } else {
        for (const it of cluster.items) {
          if (!it.isRecommendedKeep) {
            nextRemoved.add(it.fingerprintId);
          }
        }
      }
    }

    setRemovedIds(nextRemoved);
  }, [clustering]);

  const stats = useMemo(() => {
    let savedBytes = 0;
    for (const id of removedIds) {
      savedBytes += fpById.get(id)?.sizeBytes || 0;
    }
    const total = fingerprints.length;
    const duplicateCount = removedIds.size;
    return {
      total,
      uniqueCount: Math.max(0, total - duplicateCount),
      duplicateCount,
      savedBytes,
    };
  }, [fingerprints.length, removedIds, fpById]);

  const runBrowserScan = async (root: string, files: WorkspaceImageFile[]) => {
    const validImages = files.filter((f) => {
      const ext = getExtension(f.name);
      const norm = (f.relativePath || '').replace(/\\/g, '/');
      return (
        IMAGE_EXTENSIONS.has(ext) &&
        !norm.startsWith('_Duplicates_Backup/') &&
        !norm.includes('/_Duplicates_Backup/')
      );
    });
    if (validImages.length === 0) {
      onNotify(
        'warning',
        'Không tìm thấy file ảnh hợp lệ trong thư mục đã chọn.',
      );
      return;
    }

    scanAbortRef.current?.abort();
    const controller = new AbortController();
    scanAbortRef.current = controller;

    setMode('browser');
    setRootFolderName(root);
    setSourceLabel(`Từ thư mục trình duyệt (${validImages.length} ảnh)`);
    setSourceHotelFolder(undefined);
    setSourceLocalPath(undefined);
    setBrowserFilesById(new Map(validImages.map((f) => [f.id, f])));
    setFingerprints([]);
    setSparseEdges(undefined);
    manualKeepIdsRef.current = new Set();
    manualKeepAllIdsRef.current = new Set();
    setIsScanning(true);
    setScanProgress({ done: 0, total: validImages.length });

    const t0 = performance.now();
    try {
      const fps = await computeBrowserFingerprints(
        validImages,
        root,
        (done, total) => setScanProgress({ done, total }),
        controller.signal,
      );
      if (controller.signal.aborted) return;
      const precomputedEdges = buildSparseSimilarityEdges(fps);
      const elapsed = Math.round(performance.now() - t0);
      setSparseEdges(precomputedEdges);
      setFingerprints(fps);
      setScanDurationMs(elapsed);
      onNotify(
        'success',
        `Đã quét xong ${fps.length} ảnh trong ${(elapsed / 1000).toFixed(1)}s.`,
      );
    } catch (err) {
      if (controller.signal.aborted) return;
      onNotify(
        'error',
        err instanceof Error ? err.message : 'Lỗi khi băm ảnh trên trình duyệt.',
      );
    } finally {
      if (!controller.signal.aborted) {
        setIsScanning(false);
      }
    }
  };

  const runDiskScan = async (params: {
    hotelFolder?: string;
    localFolderPath?: string;
  }) => {
    if (isScanning) return;
    scanAbortRef.current?.abort();
    setIsScanning(true);
    setScanProgress({ done: 0, total: 0 });
    try {
      const res = await scanDuplicatesOnDisk({
        hotelFolder: params.hotelFolder,
        localFolderPath: params.localFolderPath,
        scope,
        similarityThreshold,
        keeperMode,
      });
      setMode('disk');
      setRootFolderName(res.rootFolderName);
      setSourceHotelFolder(res.hotelFolder);
      setSourceLocalPath(res.localFolderPath);
      setDiskPathInput(res.localFolderPath);
      setSourceLabel(`Từ ổ cứng: ${res.localFolderPath}`);
      setBrowserFilesById(new Map());
      manualKeepIdsRef.current = new Set();
      manualKeepAllIdsRef.current = new Set();
      setSparseEdges(res.edges ?? []);
      setFingerprints(res.fingerprints);
      setScanDurationMs(res.durationMs);
      onNotify(
        'success',
        `Backend quét xong ${res.totalScanned} ảnh trong ${(res.durationMs / 1000).toFixed(2)}s — phát hiện ${res.duplicateCount} ảnh trùng/na ná.`,
      );
    } catch (err) {
      onNotify(
        'error',
        err instanceof Error ? err.message : 'Không thể quét thư mục trên ổ cứng.',
      );
    } finally {
      setIsScanning(false);
    }
  };

  const handleInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const fileList = e.target.files;
    if (!fileList || fileList.length === 0) return;
    const scanned = scanInputFileList(fileList);
    e.target.value = '';
    runBrowserScan(scanned.rootFolderName, scanned.files);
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
        setIsScanning(false);
        await runDiskScan({ localFolderPath: resolvedPath });
        return;
      }
      await runBrowserScan(scanned.rootFolderName, scanned.files);
    } catch (err) {
      setIsScanning(false);
      onNotify(
        'error',
        `Lỗi đọc thư mục kéo thả: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  };

  const toggleItemRemove = (fpId: string) => {
    setRemovedIds((prev) => {
      const next = new Set(prev);
      if (next.has(fpId)) next.delete(fpId);
      else next.add(fpId);
      return next;
    });
  };

  const keepOnlyInCluster = (cluster: DuplicateCluster, keepId: string) => {
    const nextManualKeep = new Set(manualKeepIdsRef.current);
    const nextManualAll = new Set(manualKeepAllIdsRef.current);
    for (const item of cluster.items) {
      nextManualKeep.delete(item.fingerprintId);
      nextManualAll.delete(item.fingerprintId);
    }
    nextManualKeep.add(keepId);
    manualKeepIdsRef.current = nextManualKeep;
    manualKeepAllIdsRef.current = nextManualAll;

    setRemovedIds((prev) => {
      const next = new Set(prev);
      for (const item of cluster.items) {
        if (item.fingerprintId === keepId) next.delete(item.fingerprintId);
        else next.add(item.fingerprintId);
      }
      return next;
    });
  };

  const keepAllInCluster = (cluster: DuplicateCluster) => {
    const nextManualKeep = new Set(manualKeepIdsRef.current);
    const nextManualAll = new Set(manualKeepAllIdsRef.current);
    for (const item of cluster.items) {
      nextManualKeep.delete(item.fingerprintId);
      nextManualAll.add(item.fingerprintId);
    }
    manualKeepIdsRef.current = nextManualKeep;
    manualKeepAllIdsRef.current = nextManualAll;

    setRemovedIds((prev) => {
      const next = new Set(prev);
      for (const item of cluster.items) {
        next.delete(item.fingerprintId);
      }
      return next;
    });
  };

  const resetClusterToRecommended = (cluster: DuplicateCluster) => {
    const nextManualKeep = new Set(manualKeepIdsRef.current);
    const nextManualAll = new Set(manualKeepAllIdsRef.current);
    for (const item of cluster.items) {
      nextManualKeep.delete(item.fingerprintId);
      nextManualAll.delete(item.fingerprintId);
    }
    manualKeepIdsRef.current = nextManualKeep;
    manualKeepAllIdsRef.current = nextManualAll;

    setRemovedIds((prev) => {
      const next = new Set(prev);
      for (const item of cluster.items) {
        if (item.isRecommendedKeep) next.delete(item.fingerprintId);
        else next.add(item.fingerprintId);
      }
      return next;
    });
  };

  const getKeptFingerprints = (): ImageFingerprint[] =>
    fingerprints.filter((fp) => !removedIds.has(fp.id));

  const handleExportCleanZip = async () => {
    const kept = getKeptFingerprints();
    if (kept.length === 0 || isExportingZip) return;

    setIsExportingZip(true);
    setExportPct(0);
    try {
      const zip = new JSZip();
      for (let i = 0; i < kept.length; i++) {
        const fp = kept[i];
        const browserItem = browserFilesById.get(fp.id);
        let payload: Blob | File | null = null;
        if (browserItem?.file) {
          payload = browserItem.file;
        } else if (fp.localUrl) {
          const resp = await fetch(fp.localUrl);
          if (resp.ok) payload = await resp.blob();
        }
        if (payload) {
          zip.file(fp.relativePath, payload);
        }
        setExportPct(Math.round(((i + 1) / kept.length) * 55));
      }

      const blob = await zip.generateAsync(
        { type: 'blob', compression: 'STORE', streamFiles: true },
        (meta) => setExportPct(55 + Math.round((meta.percent / 100) * 45)),
      );

      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${rootFolderName}_deduped.zip`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 1000);

      onNotify(
        'success',
        `Đã xuất ${rootFolderName}_deduped.zip (${kept.length} ảnh sạch, đã loại bỏ ${stats.duplicateCount} ảnh trùng).`,
      );
      recordActivityLog({
        step: 'step2',
        toolName: 'Lọc Ảnh Trùng (Xuất ZIP)',
        targetName: rootFolderName,
        inputSummary: `Ngưỡng ${similarityThreshold}% (${scope === 'all' ? 'Toàn thư mục' : 'Theo thư mục'})`,
        statsText: `Ngưỡng ${similarityThreshold}% • Giữ ${kept.length} ảnh • Loại ${stats.duplicateCount} ảnh trùng`,
        status: 'success',
      }).catch(() => {});
    } catch (err) {
      onNotify(
        'error',
        `Lỗi xuất ZIP: ${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      setIsExportingZip(false);
    }
  };

  const handleSendCleanToRenamer = () => {
    const kept = getKeptFingerprints();
    if (kept.length === 0) return;

    const cleanFiles: WorkspaceImageFile[] = kept.map((fp) => {
      const originalBrowser = browserFilesById.get(fp.id);
      if (originalBrowser) return originalBrowser;
      return {
        id: fp.id,
        name: fp.fileName,
        relativePath: fp.relativePath,
        size: fp.sizeBytes,
        type: 'image/jpeg',
        remoteUrl: fp.localUrl,
        sourceHotelFolder,
      };
    });

    onSendToRenamer({
      batchId: `dedup_${Date.now()}`,
      rootFolderName,
      sourceLabel: `Đã lọc trùng (${cleanFiles.length}/${fingerprints.length} ảnh từ ${rootFolderName})`,
      sourceHotelFolder,
      sourceLocalPath,
      includeJpeg: true,
      files: cleanFiles,
    });
  };

  const handleCleanOnDisk = async () => {
    if (mode !== 'disk' || isCleaningDisk) return;
    if (stats.duplicateCount === 0 && !renumberAiFiles) {
      onNotify('info', 'Không có ảnh trùng nào được đánh dấu để xử lý.');
      return;
    }

    const dupPaths = Array.from(removedIds)
      .map((id) => fpById.get(id)?.relativePath)
      .filter((p): p is string => Boolean(p));

    if (diskCleanAction === 'delete') {
      const confirmed = window.confirm(
        `Bạn có chắc muốn XÓA VĨNH VIỄN ${dupPaths.length} ảnh trùng khỏi ổ cứng?\n\nGợi ý: Hãy chọn "_Duplicates_Backup/" nếu muốn giữ bản dự phòng an toàn.`,
      );
      if (!confirmed) return;
    }

    setIsCleaningDisk(true);
    try {
      const CHUNK_SIZE = 200;
      let totalProcessed = 0;
      let totalFreed = 0;
      let totalRenumbered = 0;
      let finalAction = diskCleanAction;

      for (let i = 0; i < dupPaths.length; i += CHUNK_SIZE) {
        const chunk = dupPaths.slice(i, i + CHUNK_SIZE);
        const isLastChunk = i + CHUNK_SIZE >= dupPaths.length;
        const res = await cleanDuplicatesOnDisk({
          hotelFolder: sourceLocalPath ? undefined : sourceHotelFolder,
          localFolderPath: sourceLocalPath,
          action: diskCleanAction,
          duplicateRelativePaths: chunk,
          renumberAiFiles: isLastChunk ? renumberAiFiles : false,
          similarityThreshold,
          totalScanned: fingerprints.length,
          keeperMode,
        });
        totalProcessed += res.processedCount;
        totalFreed += res.freedBytes;
        totalRenumbered += res.renumberedCount;
        finalAction = res.action;
      }

      const actionDesc =
        finalAction === 'backup'
          ? `Đã chuyển ${totalProcessed} ảnh trùng sang _Duplicates_Backup/`
          : `Đã xóa ${totalProcessed} ảnh trùng`;
      const renumDesc =
        totalRenumbered > 0
          ? ` • Đánh số lại ${totalRenumbered} file _ai.jpg`
          : '';
      onNotify(
        'success',
        `${actionDesc} (tiết kiệm ${formatBytes(totalFreed)})${renumDesc}.`,
      );

      refreshDownloadsList();
      onDiskCleaned?.();
      await runDiskScan({
        hotelFolder: sourceLocalPath ? undefined : sourceHotelFolder,
        localFolderPath: sourceLocalPath,
      });
    } catch (err) {
      onNotify(
        'error',
        err instanceof Error
          ? err.message
          : 'Lỗi dọn dẹp ảnh trùng trên ổ cứng.',
      );
    } finally {
      setIsCleaningDisk(false);
    }
  };

  const lightboxItem = lightboxState
    ? lightboxState.cluster.items[lightboxState.itemIdx]
    : null;
  const lightboxFp = lightboxItem
    ? fpById.get(lightboxItem.fingerprintId)
    : undefined;

  return (
    <div className="space-y-6">
      <TaskApiToggleBar workflowKey="step2_dedup_verify" />
      <JobExecutionBar
        jobType="duplicate_finder"
        title="Tiến trình Lọc trùng"
        active={isScanning}
        onJobAction={(msg, lvl) => onNotify?.(lvl || 'info', msg)}
      />
      {/* Input Section */}
      <section className="bento-card">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="flex items-center gap-2.5 text-xl font-bold text-slate-900 sm:text-2xl">
              <CopyCheck className="h-6 w-6 text-blue-600" />
              Nhận diện &amp; Lọc ảnh trùng
            </h2>
            <p className="mt-1 text-base text-slate-500">
              Kéo thanh trượt 55%–100% để điều chỉnh ngưỡng tương đồng tức thì.
              {sourceLabel && (
                <span className="ml-2 rounded-lg bg-blue-50 px-2.5 py-0.5 text-sm font-semibold text-blue-700 border border-blue-200">
                  {sourceLabel}
                </span>
              )}
            </p>
          </div>

          {fingerprints.length > 0 && (
            <button
              type="button"
              onClick={() => {
                scanAbortRef.current?.abort();
                setMode('none');
                setFingerprints([]);
                setSparseEdges(undefined);
                setBrowserFilesById(new Map());
                setRemovedIds(new Set());
                manualKeepIdsRef.current = new Set();
                manualKeepAllIdsRef.current = new Set();
                setSourceLabel('');
                setSourceHotelFolder(undefined);
                setSourceLocalPath(undefined);
              }}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              <Trash2 className="h-3.5 w-3.5" />
              Làm mới
            </button>
          )}
        </div>

        {/* Mode 1: Browser Drop / Picker */}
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
          {isScanning && mode === 'browser' ? (
            <Loader2 className="mb-2 h-8 w-8 animate-spin text-blue-600" />
          ) : (
            <FolderUp className="mb-2 h-8 w-8 text-blue-600" />
          )}
          <p className="text-sm font-semibold text-slate-900">
            Chế độ 1: Kéo thả hoặc bấm để chọn thư mục từ máy (Canvas + Web Crypto)
          </p>
          <p className="mt-1 text-xs text-slate-500">
            Hỗ trợ thư mục phẳng &amp; nhiều cấp con • Tự bỏ qua _Duplicates_Backup &amp; tệp ẩn
          </p>
        </div>

        {/* Mode 2: Windows Disk Path / backend/downloads */}
        <div className="mt-4 rounded-xl border border-slate-200 bg-slate-50 p-4">
          <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs font-semibold text-slate-800">
              <HardDrive className="h-4 w-4 text-blue-600" />
              Chế độ 2: Quét trực tiếp đường dẫn ổ cứng Windows bằng Sharp đa luồng
            </div>
            <button
              type="button"
              onClick={refreshDownloadsList}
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
                if (e.key === 'Enter' && diskPathInput.trim()) {
                  runDiskScan({ localFolderPath: diskPathInput.trim() });
                }
              }}
              placeholder="Nhập đường dẫn thư mục Windows (VD: C:\Users\...\Hotel)"
              className="bento-input flex-1"
            />
            <button
              type="button"
              disabled={!diskPathInput.trim() || isScanning}
              onClick={() =>
                runDiskScan({ localFolderPath: diskPathInput.trim() })
              }
              className="bento-btn-primary shrink-0"
            >
              {isScanning && mode === 'disk' ? (
                <Loader2 className="h-5 w-5 animate-spin" />
              ) : (
                <FolderOpen className="h-5 w-5" />
              )}
              Quét trùng trên ổ cứng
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
                  disabled={isScanning}
                  onClick={() => runDiskScan({ hotelFolder: item.hotelFolder })}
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

        {/* Scanning progress */}
        {isScanning && (
          <div className="mt-4 rounded-xl border border-blue-200 bg-blue-50 p-3.5">
            <div className="mb-1.5 flex items-center justify-between text-xs text-blue-800">
              <span className="flex items-center gap-2 font-medium">
                <Loader2 className="h-4 w-4 animate-spin" />
                {scanProgress.total > 0
                  ? `Đang trích xuất chữ ký 4 tầng (DCT pHash + ZNCC + HSV + Sobel): ${scanProgress.done}/${scanProgress.total} ảnh...`
                  : 'Backend đang trích xuất chữ ký 4 tầng đa luồng bằng Sharp...'}
              </span>
              {scanProgress.total > 0 && (
                <span>
                  {Math.round((scanProgress.done / scanProgress.total) * 100)}%
                </span>
              )}
            </div>
            {scanProgress.total > 0 && (
              <div className="h-2 w-full overflow-hidden rounded-full bg-blue-100">
                <div
                  className="h-full rounded-full bg-blue-600 transition-all duration-150"
                  style={{
                    width: `${Math.round((scanProgress.done / scanProgress.total) * 100)}%`,
                  }}
                />
              </div>
            )}
          </div>
        )}
      </section>

      {/* Sensitivity Slider & Presets + Keeper Priority Mode + Collapsible Scope */}
      <section className="bento-card space-y-4">
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-12 lg:items-end">
          <div className="lg:col-span-7">
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-base">
              <span className="font-bold text-slate-800">
                Ngưỡng tương đồng (55% – 100%)
              </span>
              <div className="flex items-center gap-2">
                {fingerprints.length > 0 && (
                  <span className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-0.5 text-sm text-slate-600">
                    Tái phân cụm: {clustering.durationMs}ms
                  </span>
                )}
                <span className="rounded-xl border border-blue-200 bg-blue-50 px-3 py-1 text-base font-extrabold text-blue-700 tabular-nums">
                  {similarityThreshold}%
                </span>
              </div>
            </div>
            <input
              type="range"
              min={55}
              max={100}
              step={1}
              value={similarityThreshold}
              onChange={(e) => setSimilarityThreshold(Number(e.target.value))}
              className="w-full accent-blue-600"
            />
          </div>

          <div className="lg:col-span-5">
            <label className="block text-base">
              <span className="mb-1.5 block font-bold text-slate-800">
                Chế độ ưu tiên giữ lại
              </span>
              <select
                value={keeperMode}
                onChange={(e) =>
                  setKeeperMode(e.target.value as KeeperPriorityMode)
                }
                className="bento-select"
              >
                <option value="balanced_sharp_size">
                  Độ nét + Kích thước lớn nhất (Mặc định)
                </option>
                <option value="resolution_first">
                  Ưu tiên Độ phân giải (WxH) lớn nhất
                </option>
                <option value="sharpness_first">
                  Ưu tiên Độ nét thực cao nhất
                </option>
                <option value="filesize_first">
                  Ưu tiên Dung lượng gốc (KB) lớn nhất
                </option>
              </select>
            </label>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setSimilarityThreshold(92)}
              className={`rounded-xl border px-3.5 py-2 font-semibold transition cursor-pointer ${
                similarityThreshold === 92
                  ? 'border-blue-600 bg-blue-50 text-blue-700'
                  : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
              }`}
            >
              Trùng khít (92%)
            </button>
            <button
              type="button"
              onClick={() => setSimilarityThreshold(82)}
              className={`rounded-xl border px-3.5 py-2 font-semibold transition cursor-pointer ${
                similarityThreshold === 82
                  ? 'border-blue-600 bg-blue-50 text-blue-700'
                  : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
              }`}
            >
              Trùng góc &amp; Cắt cúp (82% - Mặc định)
            </button>
            <button
              type="button"
              onClick={() => setSimilarityThreshold(73)}
              className={`rounded-xl border px-3.5 py-2 font-semibold transition cursor-pointer ${
                similarityThreshold === 73
                  ? 'border-amber-500 bg-amber-50 text-amber-800'
                  : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
              }`}
            >
              Lọc mạnh ảnh gần giống (73%)
            </button>
          </div>

          <button
            type="button"
            onClick={() => setShowAdvanced((prev) => !prev)}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-100 cursor-pointer"
          >
            <Settings2 className="h-4 w-4 text-slate-500" />
            <span>Tùy chọn nâng cao</span>
            <span className="text-slate-400">
              ({scope === 'all' ? 'Toàn bộ' : 'Theo thư mục'})
            </span>
            {showAdvanced ? (
              <ChevronUp className="h-4 w-4 text-slate-400" />
            ) : (
              <ChevronDown className="h-4 w-4 text-slate-400" />
            )}
          </button>
        </div>

        {showAdvanced && (
          <div className="grid grid-cols-1 gap-3 border-t border-slate-100 pt-3 sm:grid-cols-2">
            <label
              className={`flex cursor-pointer items-start gap-2.5 rounded-xl border p-3 text-xs transition ${
                scope === 'all'
                  ? 'border-blue-500 bg-blue-50 text-blue-900'
                  : 'border-slate-200 bg-slate-50 text-slate-700'
              }`}
            >
              <input
                type="radio"
                name="dedupScope"
                checked={scope === 'all'}
                onChange={() => setScope('all')}
                className="mt-0.5 text-blue-600"
              />
              <span>
                <strong className="block">Toàn bộ thư mục (Mặc định)</strong>
                <span className="text-[11px] text-slate-500">
                  Ưu tiên ảnh nét/kích thước lớn nhất &amp; thư mục phòng cụ thể (Bedroom, Suite...)
                </span>
              </span>
            </label>

            <label
              className={`flex cursor-pointer items-start gap-2.5 rounded-xl border p-3 text-xs transition ${
                scope === 'per_folder'
                  ? 'border-blue-500 bg-blue-50 text-blue-900'
                  : 'border-slate-200 bg-slate-50 text-slate-700'
              }`}
            >
              <input
                type="radio"
                name="dedupScope"
                checked={scope === 'per_folder'}
                onChange={() => setScope('per_folder')}
                className="mt-0.5 text-blue-600"
              />
              <span>
                <strong className="block">Chỉ trong từng thư mục con</strong>
                <span className="text-[11px] text-slate-500">
                  Giữ nguyên nếu ảnh lặp nằm ở 2 hạng phòng khác nhau
                </span>
              </span>
            </label>
          </div>
        )}
      </section>

      {/* Results & Interactive Cluster Review */}
      {fingerprints.length > 0 && (
        <>
          {/* 4 Stat cards */}
          <section className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
              <div className="text-xs text-slate-500">Tổng ảnh đã quét</div>
              <div className="mt-1 text-2xl font-bold text-slate-900">
                {stats.total}
              </div>
              <div className="mt-0.5 text-[11px] text-slate-400">
                Thời gian: {(scanDurationMs / 1000).toFixed(2)}s
              </div>
            </div>
            <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-4 shadow-sm">
              <div className="text-xs text-emerald-700">
                Số ảnh duy nhất giữ lại
              </div>
              <div className="mt-1 text-2xl font-bold text-emerald-800">
                {stats.uniqueCount}
              </div>
              <div className="mt-0.5 text-[11px] text-emerald-600">
                Ưu tiên nét &amp; độ phân giải cao
              </div>
            </div>
            <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 shadow-sm">
              <div className="text-xs text-amber-700">
                Số ảnh trùng / na ná loại bỏ
              </div>
              <div className="mt-1 text-2xl font-bold text-amber-800">
                {stats.duplicateCount}
              </div>
              <div className="mt-0.5 text-[11px] text-amber-600">
                Trong {clustering.clusters.length} cụm
              </div>
            </div>
            <div className="rounded-xl border border-blue-200 bg-blue-50 p-4 shadow-sm">
              <div className="text-xs text-blue-700">Dung lượng tiết kiệm</div>
              <div className="mt-1 text-2xl font-bold text-blue-800">
                {formatBytes(stats.savedBytes)}
              </div>
              <div className="mt-0.5 text-[11px] text-blue-600">
                Ngưỡng {similarityThreshold}% •{' '}
                {scope === 'all' ? 'Toàn thư mục' : 'Theo thư mục'}
              </div>
            </div>
          </section>

          {/* Safe Export / Disk Action Bar */}
          <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
            {mode === 'disk' ? (
              <div className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="text-sm font-semibold text-slate-900">
                    Xử lý ảnh trùng trực tiếp trên ổ cứng Windows
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={handleSendCleanToRenamer}
                      className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 transition hover:bg-slate-50"
                    >
                      <Sparkles className="h-4 w-4 text-blue-600" />
                      Đẩy ảnh sạch sang Đổi Tên (_ai.jpg)
                    </button>
                    <button
                      type="button"
                      disabled={isExportingZip}
                      onClick={handleExportCleanZip}
                      className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 transition hover:bg-slate-50 disabled:opacity-50"
                    >
                      <Download className="h-4 w-4 text-blue-600" />
                      Tải ZIP sạch
                    </button>
                  </div>
                </div>

                {showAdvanced && (
                  <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                    <label
                      className={`flex cursor-pointer items-start gap-2.5 rounded-xl border p-3 text-xs transition ${
                        diskCleanAction === 'backup'
                          ? 'border-blue-500 bg-blue-50 text-blue-900'
                          : 'border-slate-200 bg-slate-50 text-slate-700'
                      }`}
                    >
                      <input
                        type="radio"
                        name="diskCleanAction"
                        checked={diskCleanAction === 'backup'}
                        onChange={() => setDiskCleanAction('backup')}
                        className="mt-0.5 text-blue-600"
                      />
                      <span>
                        <strong className="block">
                          Di chuyển ảnh trùng sang _Duplicates_Backup/ (An toàn)
                        </strong>
                        <span className="text-xs text-slate-500">
                          Giữ nguyên tên file để dễ kiểm tra hoặc khôi phục lại bất cứ lúc nào.
                        </span>
                      </span>
                    </label>

                    <label
                      className={`flex cursor-pointer items-start gap-2.5 rounded-xl border p-3 text-xs transition ${
                        diskCleanAction === 'delete'
                          ? 'border-rose-400 bg-rose-50 text-rose-900'
                          : 'border-slate-200 bg-slate-50 text-slate-700'
                      }`}
                    >
                      <input
                        type="radio"
                        name="diskCleanAction"
                        checked={diskCleanAction === 'delete'}
                        onChange={() => setDiskCleanAction('delete')}
                        className="mt-0.5 text-rose-600"
                      />
                      <span>
                        <strong className="block">
                          Xóa trực tiếp khỏi ổ cứng
                        </strong>
                        <span className="text-xs text-slate-500">
                          Xóa vĩnh viễn khỏi đĩa (có hộp thoại xác nhận).
                        </span>
                      </span>
                    </label>
                  </div>
                )}

                <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-3">
                  <label className="flex cursor-pointer items-center gap-2 text-xs text-slate-700">
                    <input
                      type="checkbox"
                      checked={renumberAiFiles}
                      onChange={(e) => setRenumberAiFiles(e.target.checked)}
                      className="h-4 w-4 rounded border-slate-300 text-blue-600"
                    />
                    Đánh lại số thứ tự liên tiếp cho các file{' '}
                    <code className="rounded bg-slate-100 px-1">_ai.jpg</code>{' '}
                    còn lại sau khi dọn trùng
                  </label>

                  <button
                    type="button"
                    disabled={
                      isCleaningDisk ||
                      (stats.duplicateCount === 0 && !renumberAiFiles)
                    }
                    onClick={handleCleanOnDisk}
                    className={`inline-flex items-center gap-2 rounded-xl px-5 py-2.5 text-sm font-semibold text-white shadow-sm transition disabled:opacity-50 ${
                      diskCleanAction === 'delete'
                        ? 'bg-rose-600 hover:bg-rose-700'
                        : 'bg-blue-600 hover:bg-blue-700'
                    }`}
                  >
                    {isCleaningDisk ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <ShieldCheck className="h-4 w-4" />
                    )}
                    {diskCleanAction === 'backup'
                      ? `Chuyển ${stats.duplicateCount} ảnh trùng vào _Duplicates_Backup`
                      : `Xóa ${stats.duplicateCount} ảnh trùng khỏi ổ cứng`}
                  </button>
                </div>
              </div>
            ) : (
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="text-xs text-slate-600">
                  Còn lại{' '}
                  <strong className="text-emerald-700">
                    {stats.uniqueCount}
                  </strong>{' '}
                  ảnh sạch (đã bỏ{' '}
                  <strong className="text-amber-700">
                    {stats.duplicateCount}
                  </strong>{' '}
                  ảnh trùng/na ná).
                </div>
                <div className="flex flex-wrap items-center gap-3">
                  <button
                    type="button"
                    disabled={stats.uniqueCount === 0 || isExportingZip}
                    onClick={handleExportCleanZip}
                    className="inline-flex items-center gap-2 rounded-xl bg-blue-600 px-5 py-2.5 text-sm font-semibold text-white shadow-sm transition hover:bg-blue-700 disabled:opacity-50"
                  >
                    {isExportingZip ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <Download className="h-4 w-4" />
                    )}
                    Tải xuống ZIP sạch (Đã loại bỏ ảnh trùng)
                  </button>

                  <button
                    type="button"
                    disabled={stats.uniqueCount === 0}
                    onClick={handleSendCleanToRenamer}
                    className="inline-flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700 transition hover:bg-slate-50 disabled:opacity-50"
                  >
                    <Sparkles className="h-4 w-4 text-blue-600" />
                    Đẩy sang Đổi Tên (_ai.jpg)
                  </button>
                </div>
              </div>
            )}

            {isExportingZip && (
              <div className="mt-3">
                <div className="mb-1 flex justify-between text-xs text-slate-500">
                  <span>Đang đóng gói ZIP sạch (STORE)...</span>
                  <span>{exportPct}%</span>
                </div>
                <div className="h-2 w-full overflow-hidden rounded-full bg-slate-100">
                  <div
                    className="h-full rounded-full bg-blue-600 transition-all duration-150"
                    style={{ width: `${exportPct}%` }}
                  />
                </div>
              </div>
            )}
          </section>

      {/* Duplicate Clusters Side-by-Side */}
          {clustering.clusters.length === 0 ? (
            <section className="rounded-xl border border-emerald-200 bg-emerald-50 p-8 text-center">
              <CheckCircle2 className="mx-auto mb-2 h-9 w-9 text-emerald-600" />
              <h3 className="text-sm font-bold text-emerald-900">
                Tuyệt vời! Không phát hiện ảnh trùng / na ná nào ở ngưỡng{' '}
                {similarityThreshold}%
              </h3>
              <p className="mt-1 text-xs text-emerald-700">
                Bạn có thể đẩy thẳng {fingerprints.length} ảnh này sang Đổi Tên hoặc kéo thanh trượt xuống mức 73%–80%.
              </p>
            </section>
          ) : (
            <section className="space-y-4">
              {/* Bộ lọc sắp xếp danh sách cụm */}
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white px-4 py-3 shadow-sm">
                <div className="text-xs text-slate-600">
                  Hiển thị <strong>{sortedClusters.length}</strong> cụm trùng / na ná (Complete-Linkage Anti-Chaining)
                </div>
                <label className="flex items-center gap-2 text-xs text-slate-700">
                  <span>Sắp xếp cụm:</span>
                  <select
                    value={clusterSortOrder}
                    onChange={(e) =>
                      setClusterSortOrder(e.target.value as ClusterSortOrder)
                    }
                    className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs text-slate-900"
                  >
                    <option value="asc">
                      Xem cụm &quot;na ná&quot; sát ngưỡng trước (Thấp ➔ Cao)
                    </option>
                    <option value="desc">
                      Xem cụm giống nhất trước (Cao ➔ Thấp)
                    </option>
                  </select>
                </label>
              </div>

              {sortedClusters.slice(0, visibleClusterCount).map((cluster, cIdx) => {
                const displayItems = [...cluster.items].sort((a, b) => {
                  const aKept = !removedIds.has(a.fingerprintId);
                  const bKept = !removedIds.has(b.fingerprintId);
                  if (aKept !== bKept) return aKept ? -1 : 1;
                  if (b.similarity !== a.similarity) {
                    return b.similarity - a.similarity;
                  }
                  return (b.qualityScore ?? 0) - (a.qualityScore ?? 0);
                });

                const activeKeepItem = displayItems.find(
                  (it) => !removedIds.has(it.fingerprintId),
                );
                const activeKeeperFp = activeKeepItem
                  ? fpById.get(activeKeepItem.fingerprintId)
                  : undefined;
                const isManualKeepOverride =
                  activeKeepItem && !activeKeepItem.isRecommendedKeep;
                const displayCluster: DuplicateCluster = {
                  ...cluster,
                  items: displayItems,
                };

                return (
                <div
                  key={cluster.clusterId}
                  className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm"
                >
                  <div className="mb-3 flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3">
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <span className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 font-bold text-slate-900">
                        Cụm #{cIdx + 1} • {displayItems.length} ảnh
                      </span>
                      <span
                        className={`rounded-lg px-2.5 py-1 font-semibold border ${
                          cluster.matchType === 'exact'
                            ? 'border-rose-200 bg-rose-50 text-rose-700'
                            : cluster.minSimilarity >= 85
                              ? 'border-rose-200 bg-rose-50 text-rose-700'
                              : 'border-amber-200 bg-amber-50 text-amber-800'
                        }`}
                      >
                        {cluster.matchType === 'exact'
                          ? 'SHA-256 Trùng tuyệt đối 100%'
                          : `Tương đồng ${cluster.minSimilarity}% – ${cluster.maxSimilarity}%`}
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() => resetClusterToRecommended(cluster)}
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs text-slate-700 hover:bg-slate-50"
                      >
                        <RotateCcw className="h-3 w-3" />
                        Chọn lại tự động
                      </button>
                      <button
                        type="button"
                        onClick={() => keepAllInCluster(cluster)}
                        className="inline-flex items-center gap-1 rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-xs font-medium text-emerald-700 hover:bg-emerald-100"
                      >
                        <CheckCircle2 className="h-3 w-3" />
                        Giữ lại toàn bộ cụm này
                      </button>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
                    {displayItems.map((item, itemIdx) => {
                      const fp = fpById.get(item.fingerprintId);
                      if (!fp) return null;
                      const isRemoved = removedIds.has(item.fingerprintId);
                      const isHighDup = item.similarity >= 85;
                      const fileObj = browserFilesById.get(fp.id)?.file;
                      const resolvedDiffTags = isRemoved
                        ? isManualKeepOverride && activeKeeperFp
                          ? computeDiffTagsAgainstKeeper(fp, activeKeeperFp)
                          : item.diffTags || []
                        : [];

                      return (
                        <div
                          key={item.fingerprintId}
                          onClick={() => toggleItemRemove(item.fingerprintId)}
                          className={`group relative cursor-pointer rounded-xl border-2 p-2.5 transition ${
                            !isRemoved
                              ? 'border-emerald-400 bg-emerald-50/50 hover:border-emerald-500'
                              : isHighDup
                                ? 'border-rose-400 bg-rose-50/50 hover:border-rose-500'
                                : 'border-amber-400 bg-amber-50/50 hover:border-amber-500'
                          }`}
                        >
                          <div className="mb-2 flex items-center justify-between gap-2">
                            <span
                              className={`rounded-md px-2 py-0.5 text-[11px] font-bold ${
                                !isRemoved
                                  ? 'bg-emerald-100 text-emerald-800'
                                  : isHighDup
                                    ? 'bg-rose-100 text-rose-800'
                                    : 'bg-amber-100 text-amber-800'
                              }`}
                            >
                              {!isRemoved
                                ? 'GIỮ LẠI'
                                : `TƯƠNG TỰ (${item.similarity}%)`}
                            </span>

                            <button
                              type="button"
                              title="Phóng to kiểm tra chi tiết"
                              onClick={(e) => {
                                e.stopPropagation();
                                setLightboxState({
                                  cluster: displayCluster,
                                  itemIdx,
                                });
                              }}
                              className="rounded-lg border border-slate-200 bg-white p-1 text-slate-600 shadow-sm hover:border-blue-400 hover:text-blue-600"
                            >
                              <ZoomIn className="h-3.5 w-3.5" />
                            </button>
                          </div>

                          <FingerThumb fp={fp} fileObj={fileObj} />

                          <div className="mt-2 space-y-1 text-xs">
                            <div
                              className="truncate font-semibold text-slate-900"
                              title={fp.fileName}
                            >
                              {fp.fileName}
                            </div>
                            <div
                              className="truncate text-xs text-slate-600"
                              title={fp.parentRelDir}
                            >
                              Thư mục: {fp.folderName}
                            </div>
                            <div className="flex items-center justify-between text-xs text-slate-500">
                              <span>
                                {fp.width > 0 && fp.height > 0
                                  ? `${fp.width} x ${fp.height}`
                                  : 'N/A'}
                              </span>
                              <span>
                                Nét: {Math.round(fp.sharpnessScore || 0)} •{' '}
                                {formatBytes(fp.sizeBytes)}
                              </span>
                            </div>

                            {!isRemoved && (
                              <div className="flex flex-wrap items-center gap-1 pt-0.5">
                                {typeof item.qualityScore === 'number' && (
                                  <span className="inline-flex items-center rounded bg-amber-100 px-1.5 py-0.5 text-[11px] font-bold text-amber-900 border border-amber-200">
                                    Điểm CL: {item.qualityScore}
                                  </span>
                                )}
                                <span className="inline-flex items-center rounded bg-emerald-100 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-800 border border-emerald-200">
                                  {item.keeperBadge || 'Nét & Khung lớn nhất'}
                                </span>
                              </div>
                            )}

                            {isRemoved && resolvedDiffTags.length > 0 && (
                              <div className="flex flex-wrap items-center gap-1 pt-0.5">
                                {resolvedDiffTags.map((tag) => (
                                  <span
                                    key={tag}
                                    className="inline-flex items-center rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-700 border border-slate-200"
                                  >
                                    {tag}
                                  </span>
                                ))}
                              </div>
                            )}
                          </div>

                          {isRemoved && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                keepOnlyInCluster(cluster, item.fingerprintId);
                              }}
                              className="mt-2 w-full rounded-lg border border-slate-200 bg-white py-1 text-[11px] font-medium text-slate-700 hover:border-emerald-400 hover:text-emerald-700"
                            >
                              Đổi sang giữ bản này
                            </button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
                );
              })}
              <ListPaginationBar
                shownCount={visibleClusterCount}
                totalCount={sortedClusters.length}
                step={25}
                itemLabel="cụm ảnh trùng"
                onShowMore={() => setVisibleClusterCount((c) => c + 25)}
                onShowAll={() => setVisibleClusterCount(sortedClusters.length)}
                onCollapse={() => setVisibleClusterCount(25)}
              />
            </section>
          )}
        </>
      )}

      {/* Safe Export / Disk Action Bar + Dual Output */}
      <FolderDualActionBar
        targetRootPath={sourceLocalPath || activeRootFolderPath}
        actionSummary={
          fingerprints.length > 0
            ? `Xóa trực tiếp ${stats.duplicateCount} ảnh trùng khỏi thư mục gốc (giữ lại ${stats.uniqueCount} ảnh nét nhất)`
            : 'Quét thư mục để tìm ảnh trùng rồi xuất .ZIP hoặc xóa trực tiếp trong thư mục gốc'
        }
        zipDisabled={fingerprints.length === 0 && !activeRootFolderPath}
        inPlaceDisabled={
          !(sourceLocalPath || sourceHotelFolder || activeRootFolderPath) ||
          (stats.duplicateCount === 0 && !renumberAiFiles)
        }
        busyMode={dualBusy}
        lastSnapshotId={lastDualSnapshotId}
        lastStatusText={lastDualStatus}
        onExportZip={async () => {
          const targetDisk = sourceLocalPath || activeRootFolderPath;
          if (targetDisk && fingerprints.length > 0) {
            setDualBusy('zip');
            try {
              const dupPaths = Array.from(removedIds)
                .map((id) => fpById.get(id)?.relativePath)
                .filter((p): p is string => Boolean(p));
              const res = await dedupFolderDual({
                mode: 'zip',
                localFolderPath: targetDisk,
                duplicateRelativePaths: dupPaths,
                renumberAiFiles,
                similarityThreshold,
                totalScanned: fingerprints.length,
                zipFileName: `${rootFolderName || 'Folder'}_deduped.zip`,
              });
              if (res.mode === 'zip') {
                const msg = `Đã xuất file ${res.fileName} (${stats.uniqueCount} ảnh sạch).`;
                setLastDualStatus(msg);
                onNotify('success', msg);
              }
            } catch (err) {
              onNotify(
                'error',
                err instanceof Error ? err.message : 'Lỗi xuất .ZIP lọc trùng.',
              );
            } finally {
              setDualBusy(null);
            }
          } else if (fingerprints.length > 0) {
            await handleExportCleanZip();
          } else if (activeRootFolderPath) {
            setDualBusy('zip');
            try {
              const name = await exportRootFolderZip({
                rootFolderPath: activeRootFolderPath,
              });
              setLastDualStatus(`Đã xuất ${name}.`);
            } finally {
              setDualBusy(null);
            }
          }
        }}
        onApplyInPlace={async () => {
          const targetDisk = sourceLocalPath || activeRootFolderPath;
          const dupPaths = Array.from(removedIds)
            .map((id) => fpById.get(id)?.relativePath)
            .filter((p): p is string => Boolean(p));
          if (!targetDisk && !sourceHotelFolder) return;
          setDualBusy('inplace');
          try {
            const res = await dedupFolderDual({
              mode: 'inplace',
              hotelFolder: targetDisk ? undefined : sourceHotelFolder,
              localFolderPath: targetDisk || undefined,
              duplicateRelativePaths: dupPaths,
              renumberAiFiles,
              similarityThreshold,
              totalScanned: fingerprints.length,
            });
            if (res.mode === 'inplace') {
              setLastDualSnapshotId(res.data.snapshotId);
              setLastDualStatus(res.data.message);
              onNotify('success', res.data.message);
              refreshDownloadsList();
              onDiskCleaned?.();
              await refreshFolderInfo();
              await refreshSnapshots();
              await runDiskScan({
                hotelFolder: targetDisk ? undefined : sourceHotelFolder,
                localFolderPath: targetDisk || undefined,
              });
            }
          } catch (err) {
            onNotify(
              'error',
              err instanceof Error
                ? err.message
                : 'Lỗi xóa ảnh trùng trực tiếp trên thư mục gốc.',
            );
          } finally {
            setDualBusy(null);
          }
        }}
      />

      {/* Lightbox Phóng to so sánh */}
      {lightboxState && lightboxFp && lightboxItem && (
        <div
          onClick={() => setLightboxState(null)}
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 backdrop-blur-sm"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="relative flex max-h-[92vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white p-4 shadow-2xl"
          >
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-3 text-xs">
              <div className="flex flex-wrap items-center gap-2">
                <span
                  className={`rounded-md px-2 py-0.5 font-bold ${
                    removedIds.has(lightboxFp.id)
                      ? 'bg-amber-100 text-amber-800'
                      : 'bg-emerald-100 text-emerald-800'
                  }`}
                >
                  {removedIds.has(lightboxFp.id)
                    ? `TƯƠNG TỰ (${lightboxItem.similarity}%)`
                    : 'GIỮ LẠI'}
                </span>
                <strong className="text-sm text-slate-900">
                  {lightboxFp.fileName}
                </strong>
                <span className="text-slate-500">
                  {lightboxFp.parentRelDir} • {lightboxFp.width}x
                  {lightboxFp.height} • {formatBytes(lightboxFp.sizeBytes)}
                </span>
              </div>

              <button
                type="button"
                onClick={() => setLightboxState(null)}
                className="rounded-lg border border-slate-200 bg-white p-1.5 text-slate-600 hover:bg-slate-50"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="flex flex-1 items-center justify-center overflow-hidden rounded-xl bg-slate-50">
              <FingerThumb
                fp={lightboxFp}
                fileObj={browserFilesById.get(lightboxFp.id)?.file}
                fullRes
                className="max-h-[68vh] max-w-full object-contain"
              />
            </div>

            <div className="mt-3 flex items-center justify-between text-xs">
              <button
                type="button"
                onClick={() =>
                  setLightboxState((prev) =>
                    prev
                      ? {
                          ...prev,
                          itemIdx:
                            (prev.itemIdx - 1 + prev.cluster.items.length) %
                            prev.cluster.items.length,
                        }
                      : null,
                  )
                }
                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-slate-700 hover:bg-slate-50"
              >
                <ArrowLeft className="h-3.5 w-3.5" />
                Ảnh trước ({lightboxState.itemIdx + 1}/
                {lightboxState.cluster.items.length})
              </button>

              <button
                type="button"
                onClick={() => toggleItemRemove(lightboxFp.id)}
                className="rounded-lg bg-blue-600 px-3.5 py-1.5 font-semibold text-white hover:bg-blue-700"
              >
                {removedIds.has(lightboxFp.id)
                  ? 'Đánh dấu GIỮ LẠI ảnh này'
                  : 'Đánh dấu LOẠI BỎ ảnh này'}
              </button>

              <button
                type="button"
                onClick={() =>
                  setLightboxState((prev) =>
                    prev
                      ? {
                          ...prev,
                          itemIdx:
                            (prev.itemIdx + 1) % prev.cluster.items.length,
                        }
                      : null,
                  )
                }
                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-slate-700 hover:bg-slate-50"
              >
                Ảnh kế
                <ArrowRight className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
