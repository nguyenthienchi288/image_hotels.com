import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import JSZip from 'jszip';
import {
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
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
  ShieldCheck,
  Sparkles,
  Trash2,
  X,
  ZoomIn,
} from 'lucide-react';
import {
  cleanDuplicatesOnDisk,
  listDownloadedHotels,
  scanDuplicatesOnDisk,
} from '../services/api';
import {
  DeduplicateScope,
  DownloadedHotelSummary,
  DuplicateCluster,
  ImageFingerprint,
  RenamerHandoffBatch,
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
  clusterDuplicateFingerprints,
  computeBrowserFingerprints,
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
}> = ({ fp, fileObj, className }) => {
  const [src, setSrc] = useState<string>('');

  useEffect(() => {
    if (fileObj) {
      const objUrl = URL.createObjectURL(fileObj);
      setSrc(objUrl);
      return () => URL.revokeObjectURL(objUrl);
    }
    if (fp.localUrl) {
      setSrc(fp.localUrl);
    }
    return undefined;
  }, [fileObj, fp.localUrl]);

  if (!src) {
    return (
      <div
        className={
          className ||
          'flex h-36 w-full items-center justify-center rounded-lg bg-slate-900 text-xs text-slate-600'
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
      className={
        className ||
        'h-36 w-full rounded-lg border border-slate-800 bg-slate-950 object-cover'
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

  // Dữ liệu nguồn (Browser files + fingerprints)
  const [browserFilesById, setBrowserFilesById] = useState<
    Map<string, WorkspaceImageFile>
  >(new Map());
  const [fingerprints, setFingerprints] = useState<ImageFingerprint[]>([]);
  const [scanDurationMs, setScanDurationMs] = useState<number>(0);

  // Danh sách downloads nhanh
  const [downloadedFolders, setDownloadedFolders] = useState<
    DownloadedHotelSummary[]
  >([]);
  const [isLoadingDownloadsList, setIsLoadingDownloadsList] = useState(false);
  const [diskPathInput, setDiskPathInput] = useState('');

  // Trạng thái quét
  const [isDragging, setIsDragging] = useState(false);
  const [isScanning, setIsScanning] = useState(false);
  const [scanProgress, setScanProgress] = useState({ done: 0, total: 0 });

  // Cấu hình thuật toán
  const [scope, setScope] = useState<DeduplicateScope>('all');
  const [similarityThreshold, setSimilarityThreshold] = useState<number>(97);

  // Tùy chọn loại bỏ thủ công của người dùng
  const [removedIds, setRemovedIds] = useState<Set<string>>(new Set());

  // Lightbox phóng to đối chiếu
  const [lightboxState, setLightboxState] = useState<{
    cluster: DuplicateCluster;
    itemIdx: number;
  } | null>(null);

  // Hành động xuất & dọn dẹp
  const [isExportingZip, setIsExportingZip] = useState(false);
  const [exportPct, setExportPct] = useState(0);
  const [diskCleanAction, setDiskCleanAction] = useState<'backup' | 'delete'>(
    'backup',
  );
  const [renumberAiFiles, setRenumberAiFiles] = useState(false);
  const [isCleaningDisk, setIsCleaningDisk] = useState(false);

  const refreshDownloadsList = useCallback(async () => {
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
    refreshDownloadsList();
    return () => {
      scanAbortRef.current?.abort();
    };
  }, [refreshDownloadsList]);

  const fpById = useMemo(
    () => new Map(fingerprints.map((fp) => [fp.id, fp])),
    [fingerprints],
  );

  // Gom cụm tức thì ở client mỗi khi chỉnh slider hoặc phạm vi (0ms lag)
  const clustering = useMemo(() => {
    return clusterDuplicateFingerprints(fingerprints, {
      scope,
      similarityThreshold,
    });
  }, [fingerprints, scope, similarityThreshold]);

  // Đồng bộ lựa chọn mặc định khi cụm thay đổi
  useEffect(() => {
    setRemovedIds(new Set(clustering.recommendedRemoveIds));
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
      onNotify('warning', 'Không tìm thấy file ảnh hợp lệ trong thư mục đã chọn.');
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
      const elapsed = Math.round(performance.now() - t0);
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
      });
      setMode('disk');
      setRootFolderName(res.rootFolderName);
      setSourceHotelFolder(res.hotelFolder);
      setSourceLocalPath(res.localFolderPath);
      setDiskPathInput(res.localFolderPath);
      setSourceLabel(`Từ ổ cứng: ${res.localFolderPath}`);
      setBrowserFilesById(new Map());
      setFingerprints(res.fingerprints);
      setScanDurationMs(res.durationMs);
      onNotify(
        'success',
        `Backend quét xong ${res.totalScanned} ảnh trong ${(res.durationMs / 1000).toFixed(2)}s — phát hiện ${res.duplicateCount} ảnh trùng.`,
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
    setRemovedIds((prev) => {
      const next = new Set(prev);
      for (const item of cluster.items) {
        next.delete(item.fingerprintId);
      }
      return next;
    });
  };

  const resetClusterToRecommended = (cluster: DuplicateCluster) => {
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
      const res = await cleanDuplicatesOnDisk({
        hotelFolder: sourceLocalPath ? undefined : sourceHotelFolder,
        localFolderPath: sourceLocalPath,
        action: diskCleanAction,
        duplicateRelativePaths: dupPaths,
        renumberAiFiles,
      });

      const actionDesc =
        res.action === 'backup'
          ? `Đã chuyển ${res.processedCount} ảnh trùng sang _Duplicates_Backup/`
          : `Đã xóa ${res.processedCount} ảnh trùng`;
      const renumDesc =
        res.renumberedCount > 0
          ? ` • Đánh số lại ${res.renumberedCount} file _ai.jpg`
          : '';
      onNotify(
        'success',
        `${actionDesc} (tiết kiệm ${formatBytes(res.freedBytes)})${renumDesc}.`,
      );

      refreshDownloadsList();
      onDiskCleaned?.();
      // Quét lại để cập nhật giao diện theo trạng thái ổ cứng mới
      await runDiskScan({
        hotelFolder: sourceLocalPath ? undefined : sourceHotelFolder,
        localFolderPath: sourceLocalPath,
      });
    } catch (err) {
      onNotify(
        'error',
        err instanceof Error ? err.message : 'Lỗi dọn dẹp ảnh trùng trên ổ cứng.',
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
      {/* Input Section */}
      <section className="rounded-2xl border border-slate-800 bg-slate-900/80 p-5 shadow-xl">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="flex items-center gap-2 text-base font-bold text-slate-100">
              <CopyCheck className="h-5 w-5 text-emerald-400" />
              Nhận diện &amp; Lọc bỏ Hình Ảnh Trùng Nhau (2 tầng SHA-256 + dHash 256-bit)
            </h2>
            <p className="mt-0.5 text-xs text-slate-400">
              Phát hiện chính xác ảnh trùng byte, trùng sau chuyển đổi/nén hoặc lặp giữa các hạng phòng mà không gom nhầm góc chụp khác.
              {sourceLabel && (
                <span className="ml-2 rounded bg-emerald-500/15 px-2 py-0.5 text-emerald-300">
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
                setBrowserFilesById(new Map());
                setRemovedIds(new Set());
                setSourceLabel('');
                setSourceHotelFolder(undefined);
                setSourceLocalPath(undefined);
              }}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-800 px-3 py-2 text-xs font-medium text-slate-300 hover:bg-slate-700"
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
          className={`flex cursor-pointer flex-col items-center justify-center rounded-2xl border-2 border-dashed p-6 text-center transition ${
            isDragging
              ? 'border-emerald-400 bg-emerald-500/10'
              : 'border-slate-700 bg-slate-950/60 hover:border-emerald-500/60 hover:bg-slate-950'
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
            <Loader2 className="mb-2 h-8 w-8 animate-spin text-emerald-400" />
          ) : (
            <FolderUp className="mb-2 h-8 w-8 text-emerald-400" />
          )}
          <p className="text-sm font-semibold text-slate-200">
            Chế độ 1: Kéo thả hoặc bấm để chọn thư mục từ máy (xử lý bằng Canvas + Web Crypto)
          </p>
          <p className="mt-1 text-xs text-slate-400">
            Hỗ trợ thư mục phẳng lẫn nhiều cấp thư mục con • Tự bỏ qua _Duplicates_Backup &amp; tệp ẩn
          </p>
        </div>

        {/* Mode 2: Windows Disk Path / backend/downloads */}
        <div className="mt-4 rounded-xl border border-slate-800 bg-slate-950/60 p-4">
          <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs font-semibold text-slate-200">
              <HardDrive className="h-4 w-4 text-amber-400" />
              Chế độ 2: Quét trực tiếp đường dẫn ổ cứng Windows bằng Sharp đa luồng (Backend)
            </div>
            <button
              type="button"
              onClick={refreshDownloadsList}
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
                if (e.key === 'Enter' && diskPathInput.trim()) {
                  runDiskScan({ localFolderPath: diskPathInput.trim() });
                }
              }}
              placeholder="Nhập đường dẫn thư mục Windows (VD: C:\Users\...\Brown Suite Busan Station)"
              className="flex-1 rounded-xl border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-slate-100 placeholder-slate-500 focus:border-amber-500 focus:outline-none"
            />
            <button
              type="button"
              disabled={!diskPathInput.trim() || isScanning}
              onClick={() => runDiskScan({ localFolderPath: diskPathInput.trim() })}
              className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-xl border border-amber-500/40 bg-amber-500/15 px-4 py-2 text-xs font-semibold text-amber-200 transition hover:bg-amber-500/25 disabled:opacity-50"
            >
              {isScanning && mode === 'disk' ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <FolderOpen className="h-3.5 w-3.5" />
              )}
              Quét trùng trên ổ cứng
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
                  disabled={isScanning}
                  onClick={() => runDiskScan({ hotelFolder: item.hotelFolder })}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1 text-xs text-slate-200 transition hover:border-emerald-500/60 hover:bg-emerald-500/10"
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

        {/* Scanning progress */}
        {isScanning && (
          <div className="mt-4 rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3.5">
            <div className="mb-1.5 flex items-center justify-between text-xs text-emerald-200">
              <span className="flex items-center gap-2 font-medium">
                <Loader2 className="h-4 w-4 animate-spin" />
                {scanProgress.total > 0
                  ? `Đang băm SHA-256 & 256-bit dHash: ${scanProgress.done}/${scanProgress.total} ảnh...`
                  : 'Backend đang quét đa luồng bằng Sharp...'}
              </span>
              {scanProgress.total > 0 && (
                <span>
                  {Math.round((scanProgress.done / scanProgress.total) * 100)}%
                </span>
              )}
            </div>
            {scanProgress.total > 0 && (
              <div className="h-2 w-full overflow-hidden rounded-full bg-slate-900">
                <div
                  className="h-full rounded-full bg-emerald-500 transition-all duration-150"
                  style={{
                    width: `${Math.round((scanProgress.done / scanProgress.total) * 100)}%`,
                  }}
                />
              </div>
            )}
          </div>
        )}
      </section>

      {/* Config & Sensitivity Bar */}
      <section className="rounded-2xl border border-slate-800 bg-slate-900/80 p-5 shadow-xl">
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
          <div>
            <div className="mb-2 text-xs font-semibold text-slate-300">
              Phạm vi quét &amp; ưu tiên giữ ảnh tốt nhất
            </div>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <label
                className={`flex cursor-pointer items-start gap-2.5 rounded-xl border p-3 text-xs transition ${
                  scope === 'all'
                    ? 'border-emerald-500/60 bg-emerald-500/10 text-emerald-100'
                    : 'border-slate-800 bg-slate-950/60 text-slate-300'
                }`}
              >
                <input
                  type="radio"
                  name="dedupScope"
                  checked={scope === 'all'}
                  onChange={() => setScope('all')}
                  className="mt-0.5 text-emerald-500"
                />
                <span>
                  <strong className="block">Toàn bộ thư mục (Mặc định)</strong>
                  <span className="text-[11px] text-slate-400">
                    Ưu tiên ảnh nét/nặng nhất &amp; thư mục chung (Main Photos, Exterior...)
                  </span>
                </span>
              </label>

              <label
                className={`flex cursor-pointer items-start gap-2.5 rounded-xl border p-3 text-xs transition ${
                  scope === 'per_folder'
                    ? 'border-emerald-500/60 bg-emerald-500/10 text-emerald-100'
                    : 'border-slate-800 bg-slate-950/60 text-slate-300'
                }`}
              >
                <input
                  type="radio"
                  name="dedupScope"
                  checked={scope === 'per_folder'}
                  onChange={() => setScope('per_folder')}
                  className="mt-0.5 text-emerald-500"
                />
                <span>
                  <strong className="block">Chỉ trong từng thư mục con</strong>
                  <span className="text-[11px] text-slate-400">
                    Giữ nguyên nếu ảnh lặp nằm ở 2 hạng phòng khác nhau
                  </span>
                </span>
              </label>
            </div>
          </div>

          <div>
            <div className="mb-2 flex items-center justify-between text-xs">
              <span className="font-semibold text-slate-300">
                Độ nhạy giống nhau dHash + Lưới màu RGB 4x4
              </span>
              <span className="rounded-lg bg-emerald-500/15 px-2.5 py-0.5 font-bold text-emerald-300">
                {similarityThreshold}%
              </span>
            </div>
            <input
              type="range"
              min={90}
              max={100}
              step={1}
              value={similarityThreshold}
              onChange={(e) => setSimilarityThreshold(Number(e.target.value))}
              className="w-full accent-emerald-500"
            />
            <div className="mt-2 flex flex-wrap items-center gap-2 text-[11px]">
              <button
                type="button"
                onClick={() => setSimilarityThreshold(100)}
                className={`rounded-lg border px-2.5 py-1 transition ${
                  similarityThreshold === 100
                    ? 'border-emerald-500 bg-emerald-500/20 text-emerald-200'
                    : 'border-slate-700 bg-slate-900 text-slate-400 hover:text-slate-200'
                }`}
              >
                100%: Trùng tuyệt đối
              </button>
              <button
                type="button"
                onClick={() => setSimilarityThreshold(97)}
                className={`rounded-lg border px-2.5 py-1 transition ${
                  similarityThreshold === 97
                    ? 'border-emerald-500 bg-emerald-500/20 text-emerald-200'
                    : 'border-slate-700 bg-slate-900 text-slate-400 hover:text-slate-200'
                }`}
              >
                97%: Chuẩn khuyên dùng
              </button>
              <button
                type="button"
                onClick={() => setSimilarityThreshold(92)}
                className={`rounded-lg border px-2.5 py-1 transition ${
                  similarityThreshold === 92
                    ? 'border-emerald-500 bg-emerald-500/20 text-emerald-200'
                    : 'border-slate-700 bg-slate-900 text-slate-400 hover:text-slate-200'
                }`}
              >
                92%: Gần giống
              </button>
            </div>
          </div>
        </div>
      </section>

      {/* Results & Interactive Cluster Review */}
      {fingerprints.length > 0 && (
        <>
          {/* 4 Stat cards */}
          <section className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <div className="rounded-2xl border border-slate-800 bg-slate-900/80 p-4">
              <div className="text-xs text-slate-400">Tổng ảnh đã quét</div>
              <div className="mt-1 text-2xl font-bold text-white">
                {stats.total}
              </div>
              <div className="mt-0.5 text-[11px] text-slate-500">
                Thời gian: {(scanDurationMs / 1000).toFixed(2)}s
              </div>
            </div>
            <div className="rounded-2xl border border-emerald-500/30 bg-emerald-500/10 p-4">
              <div className="text-xs text-emerald-300">
                Số ảnh duy nhất giữ lại
              </div>
              <div className="mt-1 text-2xl font-bold text-emerald-200">
                {stats.uniqueCount}
              </div>
              <div className="mt-0.5 text-[11px] text-emerald-400/70">
                Ưu tiên nét &amp; dung lượng cao nhất
              </div>
            </div>
            <div className="rounded-2xl border border-amber-500/30 bg-amber-500/10 p-4">
              <div className="text-xs text-amber-300">
                Số ảnh trùng sẽ loại bỏ
              </div>
              <div className="mt-1 text-2xl font-bold text-amber-200">
                {stats.duplicateCount}
              </div>
              <div className="mt-0.5 text-[11px] text-amber-400/70">
                Trong {clustering.clusters.length} cụm trùng
              </div>
            </div>
            <div className="rounded-2xl border border-sky-500/30 bg-sky-500/10 p-4">
              <div className="text-xs text-sky-300">Dung lượng tiết kiệm</div>
              <div className="mt-1 text-2xl font-bold text-sky-200">
                {formatBytes(stats.savedBytes)}
              </div>
              <div className="mt-0.5 text-[11px] text-sky-400/70">
                Ngưỡng {similarityThreshold}% •{' '}
                {scope === 'all' ? 'Toàn thư mục' : 'Theo thư mục'}
              </div>
            </div>
          </section>

          {/* Safe Export / Disk Action Bar */}
          <section className="rounded-2xl border border-slate-800 bg-slate-900/80 p-5 shadow-xl">
            {mode === 'disk' ? (
              <div className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="text-sm font-semibold text-slate-100">
                    Xử lý ảnh trùng trực tiếp trên ổ cứng Windows
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={handleSendCleanToRenamer}
                      className="inline-flex items-center gap-1.5 rounded-xl border border-violet-500/40 bg-violet-500/15 px-3.5 py-2 text-xs font-semibold text-violet-200 transition hover:bg-violet-500/25"
                    >
                      <Sparkles className="h-4 w-4" />
                      Đẩy ảnh sạch sang Tab Đổi Tên (_ai.jpg)
                    </button>
                    <button
                      type="button"
                      disabled={isExportingZip}
                      onClick={handleExportCleanZip}
                      className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-800 px-3.5 py-2 text-xs font-semibold text-slate-200 transition hover:bg-slate-700 disabled:opacity-50"
                    >
                      <Download className="h-4 w-4" />
                      Tải ZIP sạch
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                  <label
                    className={`flex cursor-pointer items-start gap-2.5 rounded-xl border p-3 text-xs transition ${
                      diskCleanAction === 'backup'
                        ? 'border-emerald-500/60 bg-emerald-500/10 text-emerald-100'
                        : 'border-slate-800 bg-slate-950/60 text-slate-300'
                    }`}
                  >
                    <input
                      type="radio"
                      name="diskCleanAction"
                      checked={diskCleanAction === 'backup'}
                      onChange={() => setDiskCleanAction('backup')}
                      className="mt-0.5 text-emerald-500"
                    />
                    <span>
                      <strong className="block">
                        📦 Di chuyển các ảnh trùng sang thư mục _Duplicates_Backup/ (Khuyên dùng)
                      </strong>
                      <span className="text-[11px] text-slate-400">
                        Giữ nguyên tên file để dễ kiểm tra hoặc khôi phục lại bất cứ lúc nào.
                      </span>
                    </span>
                  </label>

                  <label
                    className={`flex cursor-pointer items-start gap-2.5 rounded-xl border p-3 text-xs transition ${
                      diskCleanAction === 'delete'
                        ? 'border-rose-500/60 bg-rose-500/10 text-rose-100'
                        : 'border-slate-800 bg-slate-950/60 text-slate-300'
                    }`}
                  >
                    <input
                      type="radio"
                      name="diskCleanAction"
                      checked={diskCleanAction === 'delete'}
                      onChange={() => setDiskCleanAction('delete')}
                      className="mt-0.5 text-rose-500"
                    />
                    <span>
                      <strong className="block">
                        🗑️ Xóa trực tiếp các ảnh trùng khỏi ổ cứng
                      </strong>
                      <span className="text-[11px] text-slate-400">
                        Xóa vĩnh viễn khỏi đĩa (sẽ hiển thị hộp thoại xác nhận trước khi chạy).
                      </span>
                    </span>
                  </label>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-800 pt-3">
                  <label className="flex cursor-pointer items-center gap-2 text-xs text-slate-200">
                    <input
                      type="checkbox"
                      checked={renumberAiFiles}
                      onChange={(e) => setRenumberAiFiles(e.target.checked)}
                      className="h-4 w-4 rounded border-slate-600 bg-slate-950 text-emerald-500"
                    />
                    Đánh lại số thứ tự liên tiếp cho các file <code>_ai.jpg</code> còn lại sau khi dọn trùng
                  </label>

                  <button
                    type="button"
                    disabled={
                      isCleaningDisk ||
                      (stats.duplicateCount === 0 && !renumberAiFiles)
                    }
                    onClick={handleCleanOnDisk}
                    className={`inline-flex items-center gap-2 rounded-xl px-5 py-2.5 text-sm font-semibold text-white shadow-lg transition disabled:opacity-50 ${
                      diskCleanAction === 'delete'
                        ? 'bg-rose-600 hover:bg-rose-500'
                        : 'bg-emerald-600 hover:bg-emerald-500'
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
                <div className="text-xs text-slate-300">
                  Còn lại <strong className="text-emerald-300">{stats.uniqueCount}</strong> ảnh sạch (đã bỏ{' '}
                  <strong className="text-amber-300">{stats.duplicateCount}</strong> ảnh trùng).
                </div>
                <div className="flex flex-wrap items-center gap-3">
                  <button
                    type="button"
                    disabled={stats.uniqueCount === 0 || isExportingZip}
                    onClick={handleExportCleanZip}
                    className="inline-flex items-center gap-2 rounded-xl bg-gradient-to-r from-emerald-500 to-teal-600 px-5 py-2.5 text-sm font-semibold text-white shadow-lg transition hover:from-emerald-400 hover:to-teal-500 disabled:opacity-50"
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
                    className="inline-flex items-center gap-2 rounded-xl border border-violet-500/40 bg-violet-500/15 px-4 py-2.5 text-sm font-semibold text-violet-200 transition hover:bg-violet-500/25 disabled:opacity-50"
                  >
                    <Sparkles className="h-4 w-4" />
                    Đẩy danh sách ảnh sạch sang Tab Đổi Tên (_ai.jpg)
                  </button>
                </div>
              </div>
            )}

            {isExportingZip && (
              <div className="mt-3">
                <div className="mb-1 flex justify-between text-xs text-slate-400">
                  <span>Đang đóng gói ZIP sạch (STORE)...</span>
                  <span>{exportPct}%</span>
                </div>
                <div className="h-2 w-full overflow-hidden rounded-full bg-slate-800">
                  <div
                    className="h-full rounded-full bg-emerald-500 transition-all duration-150"
                    style={{ width: `${exportPct}%` }}
                  />
                </div>
              </div>
            )}
          </section>

          {/* Duplicate Clusters Side-by-Side */}
          {clustering.clusters.length === 0 ? (
            <section className="rounded-2xl border border-emerald-500/30 bg-emerald-500/5 p-8 text-center">
              <CheckCircle2 className="mx-auto mb-2 h-9 w-9 text-emerald-400" />
              <h3 className="text-sm font-bold text-emerald-200">
                Tuyệt vời! Không phát hiện ảnh trùng lặp nào ở ngưỡng {similarityThreshold}%
              </h3>
              <p className="mt-1 text-xs text-slate-400">
                Bạn có thể đẩy thẳng {fingerprints.length} ảnh này sang Tab Đổi Tên hoặc hạ nhẹ thanh trượt xuống 92%–95% nếu muốn kiểm tra ảnh gần giống.
              </p>
            </section>
          ) : (
            <section className="space-y-4">
              {clustering.clusters.map((cluster, cIdx) => (
                <div
                  key={cluster.clusterId}
                  className="rounded-2xl border border-slate-800 bg-slate-900/80 p-4 shadow-lg"
                >
                  <div className="mb-3 flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-3">
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <span className="rounded-lg bg-slate-800 px-2.5 py-1 font-bold text-slate-100">
                        Cụm #{cIdx + 1} • {cluster.items.length} ảnh
                      </span>
                      <span
                        className={`rounded-lg px-2.5 py-1 font-semibold ${
                          cluster.matchType === 'exact'
                            ? 'bg-rose-500/20 text-rose-300'
                            : 'bg-amber-500/20 text-amber-300'
                        }`}
                      >
                        {cluster.matchType === 'exact'
                          ? 'SHA-256 Trùng tuyệt đối 100%'
                          : `Thị giác dHash giống ${cluster.maxSimilarity}%`}
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() => resetClusterToRecommended(cluster)}
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1 text-xs text-slate-200 hover:bg-slate-700"
                      >
                        <RotateCcw className="h-3 w-3" />
                        Chọn lại tự động
                      </button>
                      <button
                        type="button"
                        onClick={() => keepAllInCluster(cluster)}
                        className="inline-flex items-center gap-1 rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-2.5 py-1 text-xs text-emerald-200 hover:bg-emerald-500/20"
                      >
                        <CheckCircle2 className="h-3 w-3" />
                        Giữ tất cả nhóm này
                      </button>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
                    {cluster.items.map((item, itemIdx) => {
                      const fp = fpById.get(item.fingerprintId);
                      if (!fp) return null;
                      const isRemoved = removedIds.has(item.fingerprintId);
                      const fileObj = browserFilesById.get(fp.id)?.file;

                      return (
                        <div
                          key={item.fingerprintId}
                          onClick={() => toggleItemRemove(item.fingerprintId)}
                          className={`group relative cursor-pointer rounded-xl border-2 p-2.5 transition ${
                            isRemoved
                              ? 'border-amber-500/60 bg-rose-950/20 hover:border-amber-400'
                              : 'border-emerald-500/80 bg-emerald-950/20 hover:border-emerald-400'
                          }`}
                        >
                          <div className="mb-2 flex items-center justify-between gap-2">
                            <span
                              className={`rounded-md px-2 py-0.5 text-[11px] font-bold ${
                                isRemoved
                                  ? 'bg-amber-500/25 text-amber-200'
                                  : 'bg-emerald-500/25 text-emerald-200'
                              }`}
                            >
                              {isRemoved
                                ? `🗑️ TRÙNG (${item.similarity}%)`
                                : '✅ GIỮ LẠI'}
                            </span>

                            <button
                              type="button"
                              title="Phóng to kiểm tra chi tiết"
                              onClick={(e) => {
                                e.stopPropagation();
                                setLightboxState({ cluster, itemIdx });
                              }}
                              className="rounded-lg border border-slate-700 bg-slate-900/90 p-1 text-slate-300 hover:border-sky-500 hover:text-sky-300"
                            >
                              <ZoomIn className="h-3.5 w-3.5" />
                            </button>
                          </div>

                          <FingerThumb fp={fp} fileObj={fileObj} />

                          <div className="mt-2 space-y-1 text-xs">
                            <div
                              className="truncate font-semibold text-slate-100"
                              title={fp.fileName}
                            >
                              {fp.fileName}
                            </div>
                            <div
                              className="truncate text-[11px] text-amber-300/90"
                              title={fp.parentRelDir}
                            >
                              📂 {fp.folderName}
                            </div>
                            <div className="flex items-center justify-between text-[11px] text-slate-400">
                              <span>
                                {fp.width > 0 && fp.height > 0
                                  ? `${fp.width} × ${fp.height}`
                                  : 'N/A'}
                              </span>
                              <span>{formatBytes(fp.sizeBytes)}</span>
                            </div>
                          </div>

                          {isRemoved && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                keepOnlyInCluster(cluster, item.fingerprintId);
                              }}
                              className="mt-2 w-full rounded-lg border border-slate-700 bg-slate-900 py-1 text-[11px] font-medium text-slate-200 hover:border-emerald-500/60 hover:text-emerald-200"
                            >
                              Đổi sang giữ bản này
                            </button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              ))}
            </section>
          )}
        </>
      )}

      {/* Lightbox Phóng to so sánh */}
      {lightboxState && lightboxFp && lightboxItem && (
        <div
          onClick={() => setLightboxState(null)}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 p-4 backdrop-blur-sm"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="relative flex max-h-[92vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-slate-700 bg-slate-950 p-4 shadow-2xl"
          >
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-3 text-xs">
              <div className="flex flex-wrap items-center gap-2">
                <span
                  className={`rounded-md px-2 py-0.5 font-bold ${
                    removedIds.has(lightboxFp.id)
                      ? 'bg-amber-500/25 text-amber-200'
                      : 'bg-emerald-500/25 text-emerald-200'
                  }`}
                >
                  {removedIds.has(lightboxFp.id)
                    ? `🗑️ TRÙNG (${lightboxItem.similarity}%)`
                    : '✅ GIỮ LẠI'}
                </span>
                <strong className="text-sm text-white">
                  {lightboxFp.fileName}
                </strong>
                <span className="text-slate-400">
                  📂 {lightboxFp.parentRelDir} • {lightboxFp.width}×
                  {lightboxFp.height} • {formatBytes(lightboxFp.sizeBytes)}
                </span>
              </div>

              <button
                type="button"
                onClick={() => setLightboxState(null)}
                className="rounded-lg border border-slate-700 bg-slate-800 p-1.5 text-slate-300 hover:bg-slate-700"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="flex flex-1 items-center justify-center overflow-hidden bg-black/50 rounded-xl">
              <FingerThumb
                fp={lightboxFp}
                fileObj={browserFilesById.get(lightboxFp.id)?.file}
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
                className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-slate-200 hover:bg-slate-700"
              >
                <ArrowLeft className="h-3.5 w-3.5" />
                Ảnh trước ({lightboxState.itemIdx + 1}/
                {lightboxState.cluster.items.length})
              </button>

              <button
                type="button"
                onClick={() => toggleItemRemove(lightboxFp.id)}
                className="rounded-lg border border-emerald-500/50 bg-emerald-500/15 px-3.5 py-1.5 font-semibold text-emerald-200 hover:bg-emerald-500/25"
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
                className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-slate-200 hover:bg-slate-700"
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
