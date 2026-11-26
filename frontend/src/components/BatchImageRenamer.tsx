import React, { useEffect, useMemo, useRef, useState } from 'react';
import JSZip from 'jszip';
import {
  ChevronDown,
  ChevronRight,
  Download,
  Folder,
  FolderUp,
  HardDriveDownload,
  Loader2,
  RotateCcw,
  Search,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { applyRenameOnDisk } from '../services/api';
import {
  AutoRenameConfig,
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

interface BatchImageRenamerProps {
  incomingBatch: RenamerHandoffBatch | null;
  onNotify: (type: ToastMessage['type'], text: string) => void;
}

interface PreviewEntry {
  item: WorkspaceImageFile;
  parentRelDir: string;
  directFolderName: string;
  newFileName: string;
  newRelativePath: string;
}

interface FolderGroup {
  groupKey: string;
  directFolderName: string;
  entries: PreviewEntry[];
}

const DEFAULT_FORMULA: AutoRenameConfig = {
  enabled: true,
  separator: '',
  padLength: 1,
  startNumber: 1,
  suffix: '_ai.jpg',
};

function sanitizeSuffix(raw: string): string {
  const cleaned = (raw || '_ai.jpg')
    .normalize('NFC')
    .replace(/[<>:"/\\|?*]+/g, '')
    .trim();
  if (!cleaned) return '_ai.jpg';
  if (/\.(jpe?g)$/i.test(cleaned)) return cleaned;
  return `${cleaned.replace(/\.+$/, '')}.jpg`;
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
      className="h-10 w-14 shrink-0 rounded border border-slate-700 object-cover bg-slate-900"
    />
  );
};

export const BatchImageRenamer: React.FC<BatchImageRenamerProps> = ({
  incomingBatch,
  onNotify,
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [rootFolderName, setRootFolderName] = useState('ThuMucAnh');
  const [sourceLabel, setSourceLabel] = useState<string>('');
  const [sourceHotelFolder, setSourceHotelFolder] = useState<
    string | undefined
  >(undefined);
  const [rawFiles, setRawFiles] = useState<WorkspaceImageFile[]>([]);
  const [isDragging, setIsDragging] = useState(false);
  const [isScanning, setIsScanning] = useState(false);

  const [includeJpeg, setIncludeJpeg] = useState(false);
  const [formula, setFormula] = useState<AutoRenameConfig>(DEFAULT_FORMULA);
  const [zipMode, setZipMode] = useState<'preserve' | 'flatten'>('preserve');

  const [searchQuery, setSearchQuery] = useState('');
  const [expandedGroups, setExpandedGroups] = useState<Record<string, boolean>>(
    {},
  );
  const [isExporting, setIsExporting] = useState(false);
  const [exportPct, setExportPct] = useState(0);
  const [isApplyingDisk, setIsApplyingDisk] = useState(false);

  // Nhận batch chuyển từ Tab 1 hoặc Tab 2
  useEffect(() => {
    if (!incomingBatch) return;
    setRootFolderName(incomingBatch.rootFolderName);
    setSourceLabel(incomingBatch.sourceLabel);
    setSourceHotelFolder(incomingBatch.sourceHotelFolder);
    setRawFiles(incomingBatch.files);
    if (typeof incomingBatch.includeJpeg === 'boolean') {
      setIncludeJpeg(incomingBatch.includeJpeg);
    }
    setSearchQuery('');
    setExpandedGroups({});
  }, [incomingBatch]);

  const filteredFiles = useMemo(() => {
    return rawFiles.filter((f) => {
      const ext = getExtension(f.name);
      if (ext === '.jpg') return true;
      if (includeJpeg && ext === '.jpeg') return true;
      return false;
    });
  }, [rawFiles, includeJpeg]);

  const { groups, flatEntries, totalBytes } = useMemo(() => {
    const byDir = new Map<string, WorkspaceImageFile[]>();
    let bytesSum = 0;

    for (const f of filteredFiles) {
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
      const directFolderName =
        segments[segments.length - 1] || rootFolderName || 'ThuMuc';

      const groupEntries: PreviewEntry[] = [];

      items.forEach((item, idx) => {
        const num = startNum + idx;
        const numStr = pad > 1 ? String(num).padStart(pad, '0') : String(num);
        let newFileName = `${directFolderName}${formula.separator}${numStr}${safeSuffix}`;
        let newRelativePath =
          dirPath === rootFolderName && !item.relativePath.includes('/')
            ? newFileName
            : `${dirPath}/${newFileName}`;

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
          directFolderName,
          newFileName,
          newRelativePath,
        };
        groupEntries.push(entry);
        allEntries.push(entry);
      });

      builtGroups.push({
        groupKey: dirPath,
        directFolderName,
        entries: groupEntries,
      });
    }

    return {
      groups: builtGroups,
      flatEntries: allEntries,
      totalBytes: bytesSum,
    };
  }, [filteredFiles, formula, zipMode, rootFolderName]);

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
        if (g.groupKey.toLowerCase().includes(q)) return g;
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
    setRawFiles(files);
    setExpandedGroups({});
    setSearchQuery('');
    onNotify('info', `Đã nạp thư mục "${root}" (${files.length} tệp).`);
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
    setIncludeJpeg(false);
    onNotify('info', 'Đã khôi phục công thức đổi tên mặc định.');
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
      a.download = `${rootFolderName}_renamed.zip`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 1000);

      onNotify(
        'success',
        `Đã xuất thành công ${rootFolderName}_renamed.zip (${flatEntries.length} ảnh).`,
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

  const handleApplyOnDisk = async () => {
    if (!sourceHotelFolder || flatEntries.length === 0 || isApplyingDisk) return;
    setIsApplyingDisk(true);
    try {
      const operations = flatEntries.map((entry) => ({
        oldRelativePath: entry.item.relativePath,
        newRelativePath:
          zipMode === 'flatten'
            ? `${sourceHotelFolder}/${entry.newFileName}`
            : entry.newRelativePath,
      }));
      const res = await applyRenameOnDisk(sourceHotelFolder, operations);

      // Cập nhật lại relativePath hiện tại trong state sau khi đổi tên trên ổ cứng
      const updatedMap = new Map(
        operations.map((op) => [op.oldRelativePath, op.newRelativePath]),
      );
      setRawFiles((prev) =>
        prev.map((item) => {
          const updatedRel = updatedMap.get(item.relativePath);
          if (!updatedRel) return item;
          const parts = updatedRel.split('/');
          const newName = parts[parts.length - 1];
          const encoded = parts.map((s) => encodeURIComponent(s)).join('/');
          return {
            ...item,
            name: newName,
            relativePath: updatedRel,
            remoteUrl: `/downloads/${encoded}`,
          };
        }),
      );

      onNotify(
        'success',
        `Đã đổi tên trực tiếp ${res.renamedCount} ảnh trên ổ cứng (${res.outputPath}).`,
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
  const sampleResult = `PhongNgu${formula.separator}${sampleNum}${sanitizeSuffix(formula.suffix)}`;

  return (
    <div className="space-y-6">
      {/* Input Zone */}
      <section className="rounded-2xl border border-slate-800 bg-slate-900/80 p-5 shadow-xl">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="flex items-center gap-2 text-base font-bold text-slate-100">
              <Sparkles className="h-5 w-5 text-violet-400" />
              Đổi tên ảnh hàng loạt theo tên thư mục con (_ai.jpg)
            </h2>
            <p className="mt-0.5 text-xs text-slate-400">
              Chọn/kéo thả thư mục từ máy hoặc nhận trực tiếp từ Tab Hotels.com / Tab Chuyển đổi .JPG.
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
            Đọc đệ quy toàn bộ các thư mục con, sắp xếp số tự nhiên theo tiếng Việt và bỏ qua tệp ẩn
          </p>
        </div>
      </section>

      {/* Formula Config & Live Preview */}
      <section className="rounded-2xl border border-slate-800 bg-slate-900/80 p-5 shadow-xl">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <h3 className="text-sm font-semibold text-slate-100">
              Cấu hình công thức đổi tên (Live Preview)
            </h3>
            <span className="rounded-lg border border-violet-500/30 bg-violet-500/10 px-3 py-1 text-xs text-violet-200">
              <code>ThuMucCha/PhongNgu/IMG_01.jpg</code> ➔{' '}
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
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              {sourceHotelFolder && (
                <button
                  type="button"
                  disabled={flatEntries.length === 0 || isApplyingDisk}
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
                disabled={flatEntries.length === 0 || isExporting}
                onClick={handleExportZip}
                className="inline-flex items-center gap-2 rounded-xl bg-gradient-to-r from-violet-500 to-indigo-600 px-5 py-2.5 text-sm font-semibold text-white shadow-lg shadow-violet-500/20 transition hover:from-violet-400 hover:to-indigo-500 disabled:opacity-50"
              >
                {isExporting ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Download className="h-4 w-4" />
                )}
                Xuất {rootFolderName}_renamed.zip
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
                placeholder="Tìm nhanh theo tên thư mục hoặc tên ảnh..."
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
                return (
                  <div
                    key={group.groupKey}
                    className="overflow-hidden rounded-xl border border-slate-800 bg-slate-950/60"
                  >
                    <button
                      type="button"
                      onClick={() =>
                        setExpandedGroups((prev) => ({
                          ...prev,
                          [group.groupKey]: !isOpen,
                        }))
                      }
                      className="flex w-full items-center justify-between px-4 py-3 text-left transition hover:bg-slate-900/80"
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        {isOpen ? (
                          <ChevronDown className="h-4 w-4 shrink-0 text-slate-400" />
                        ) : (
                          <ChevronRight className="h-4 w-4 shrink-0 text-slate-400" />
                        )}
                        <Folder className="h-4 w-4 shrink-0 text-amber-400" />
                        <span className="truncate text-sm font-semibold text-slate-100">
                          {group.directFolderName}
                        </span>
                        <span className="truncate text-xs text-slate-500">
                          ({group.groupKey})
                        </span>
                      </div>
                      <span className="shrink-0 rounded-md bg-slate-800 px-2 py-0.5 text-xs text-slate-300">
                        {group.entries.length} ảnh
                      </span>
                    </button>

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
