import React, { useEffect, useMemo, useRef, useState } from 'react';
import JSZip from 'jszip';
import {
  ArrowRight,
  ChevronDown,
  ChevronUp,
  Download,
  FileImage,
  FolderUp,
  Loader2,
  Play,
  Settings2,
  Terminal,
  Trash2,
} from 'lucide-react';
import {
  convertFileViaBackend,
  convertFolderToJpgDual,
  recordActivityLog,
} from '../services/api';
import { useActiveFolder } from '../context/ActiveFolderContext';
import { FolderDualActionBar } from './common/FolderDualActionBar';
import {
  FolderOutputMode,
  RenamerHandoffBatch,
  ToastMessage,
  WorkspaceImageFile,
} from '../types';
import {
  formatBytes,
  getExtension,
  NON_JPG_IMAGE_EXTENSIONS,
  replaceExtensionWithJpg,
  replaceRelativePathExtWithJpg,
  scanDataTransferItems,
  scanInputFileList,
} from '../utils/folderScanner';

interface ConverterLog {
  tag: 'OK' | 'GIỮ NGUYÊN' | 'LỖI';
  message: string;
}

interface ProcessedOutputItem {
  id: string;
  relativePath: string;
  name: string;
  size: number;
  isJpg: boolean;
  file: File;
}

interface ImageToJpgConverterProps {
  incomingBatch?: RenamerHandoffBatch | null;
  onSendToRenamer: (batch: RenamerHandoffBatch) => void;
  onNotify: (type: ToastMessage['type'], text: string) => void;
}

async function convertViaCanvas(file: File, quality: number): Promise<Blob> {
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = () =>
        reject(new Error('Trình duyệt không giải mã được ảnh'));
      image.src = objectUrl;
    });

    const width = img.naturalWidth || img.width;
    const height = img.naturalHeight || img.height;
    if (!width || !height) {
      throw new Error('Kích thước ảnh không hợp lệ');
    }

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Không khởi tạo được Canvas 2D');
    }

    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(img, 0, 0, width, height);

    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(
        resolve,
        'image/jpeg',
        Math.min(1, Math.max(0.1, quality / 100)),
      ),
    );
    if (!blob) {
      throw new Error('Không xuất được JPEG từ Canvas');
    }
    return blob;
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

export const ImageToJpgConverter: React.FC<ImageToJpgConverterProps> = ({
  incomingBatch,
  onSendToRenamer,
  onNotify,
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const logBoxRef = useRef<HTMLDivElement | null>(null);
  const lastIncomingBatchIdRef = useRef<string | null>(null);

  const [rootFolderName, setRootFolderName] = useState('ThuMucAnh');
  const [sourceFiles, setSourceFiles] = useState<WorkspaceImageFile[]>([]);
  const [isDragging, setIsDragging] = useState(false);
  const [isScanning, setIsScanning] = useState(false);

  const [quality, setQuality] = useState(90);
  const [keepExistingJpg, setKeepExistingJpg] = useState(true);
  const [keepNonImageFiles, setKeepNonImageFiles] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);

  const [isProcessing, setIsProcessing] = useState(false);
  const [progressPct, setProgressPct] = useState(0);
  const [processedCount, setProcessedCount] = useState(0);
  const [totalToProcess, setTotalToProcess] = useState(0);
  const [logs, setLogs] = useState<ConverterLog[]>([]);
  const [visibleLogCount, setVisibleLogCount] = useState(60);
  const [outputs, setOutputs] = useState<ProcessedOutputItem[]>([]);

  useEffect(() => {
    if (logs.length === 0) {
      setVisibleLogCount(60);
    }
  }, [logs.length]);
  const [isZipping, setIsZipping] = useState(false);
  const {
    activeRootFolderPath,
    folderInfo,
    pickNativeFolder,
    tryResolveDroppedFolder,
    refreshFolderInfo,
    refreshSnapshots,
  } = useActiveFolder();
  const [dualBusy, setDualBusy] = useState<FolderOutputMode | null>(null);
  const [lastSnapshotId, setLastSnapshotId] = useState<string | null>(null);
  const [lastDualStatus, setLastDualStatus] = useState<string | null>(null);
  const [diskPathOverride, setDiskPathOverride] = useState('');

  const effectiveDiskPath = (
    diskPathOverride ||
    incomingBatch?.sourceLocalPath ||
    activeRootFolderPath ||
    ''
  ).trim();

  useEffect(() => {
    if (activeRootFolderPath) {
      setDiskPathOverride(activeRootFolderPath);
      if (folderInfo?.name) {
        setRootFolderName(folderInfo.name);
      }
    }
  }, [activeRootFolderPath, folderInfo?.name]);

  const extStats = useMemo(() => {
    const counts = new Map<string, number>();
    let otherCount = 0;

    for (const f of sourceFiles) {
      const ext = getExtension(f.name);
      if (ext === '.jpg' || NON_JPG_IMAGE_EXTENSIONS.has(ext)) {
        counts.set(ext, (counts.get(ext) || 0) + 1);
      } else {
        otherCount += 1;
      }
    }

    const entries = Array.from(counts.entries()).sort((a, b) => b[1] - a[1]);
    return { entries, otherCount };
  }, [sourceFiles]);

  const jpgOutputCount = useMemo(
    () => outputs.filter((o) => o.isJpg).length,
    [outputs],
  );

  const appendLog = (tag: ConverterLog['tag'], message: string) => {
    setLogs((prev) => [...prev, { tag, message }]);
    requestAnimationFrame(() => {
      if (logBoxRef.current) {
        logBoxRef.current.scrollTop = logBoxRef.current.scrollHeight;
      }
    });
  };

  const handleLoadFolder = (root: string, files: WorkspaceImageFile[]) => {
    setRootFolderName(root);
    setSourceFiles(files);
    setOutputs([]);
    setLogs([]);
    setProgressPct(0);
    setProcessedCount(0);
    setTotalToProcess(0);
    onNotify(
      'info',
      `Đã quét thư mục "${root}": phát hiện ${files.length} tệp.`,
    );
  };

  useEffect(() => {
    if (
      !incomingBatch ||
      incomingBatch.batchId === lastIncomingBatchIdRef.current
    ) {
      return;
    }
    lastIncomingBatchIdRef.current = incomingBatch.batchId;
    handleLoadFolder(incomingBatch.rootFolderName, incomingBatch.files);
  }, [incomingBatch]);

  const handleInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const fileList = e.target.files;
    if (!fileList || fileList.length === 0) return;
    const scanned = scanInputFileList(fileList);
    handleLoadFolder(scanned.rootFolderName, scanned.files);
    e.target.value = '';
  };

  const handleDrop = async (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragging(false);
    if (!e.dataTransfer?.items || e.dataTransfer.items.length === 0) return;
    setIsScanning(true);
    try {
      const scanned = await scanDataTransferItems(e.dataTransfer.items);
      handleLoadFolder(scanned.rootFolderName, scanned.files);
      const resolved = await tryResolveDroppedFolder(
        scanned.rootFolderName,
        scanned.files,
      );
      if (resolved) {
        setDiskPathOverride(resolved);
      }
    } catch (err) {
      onNotify(
        'error',
        `Lỗi quét thư mục kéo thả: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    } finally {
      setIsScanning(false);
    }
  };

  const handleProcessAll = async () => {
    if (sourceFiles.length === 0 || isProcessing) return;

    setIsProcessing(true);
    setOutputs([]);
    setLogs([]);
    setProgressPct(0);
    setProcessedCount(0);
    setTotalToProcess(sourceFiles.length);

    const results: ProcessedOutputItem[] = [];
    let okCount = 0;
    let keptCount = 0;
    let errCount = 0;

    for (let i = 0; i < sourceFiles.length; i++) {
      const item = sourceFiles[i];
      const file = item.file;
      if (!file) continue;

      const ext = getExtension(item.name);

      try {
        if (NON_JPG_IMAGE_EXTENSIONS.has(ext)) {
          let jpgBlob: Blob;
          let method = 'Canvas';
          try {
            jpgBlob = await convertViaCanvas(file, quality);
          } catch {
            method = 'Backend Sharp';
            jpgBlob = await convertFileViaBackend(file, quality);
          }

          const newName = replaceExtensionWithJpg(item.name);
          const newRelPath = replaceRelativePathExtWithJpg(item.relativePath);
          const newFile = new File([jpgBlob], newName, {
            type: 'image/jpeg',
            lastModified: file.lastModified,
          });

          results.push({
            id: `out_${i}_${newRelPath}`,
            relativePath: newRelPath,
            name: newName,
            size: newFile.size,
            isJpg: true,
            file: newFile,
          });
          okCount += 1;
          appendLog(
            'OK',
            `${item.relativePath} ➔ ${newRelPath} (${method}, ${formatBytes(newFile.size)})`,
          );
        } else if (ext === '.jpg') {
          if (keepExistingJpg) {
            results.push({
              id: `out_${i}_${item.relativePath}`,
              relativePath: item.relativePath,
              name: item.name,
              size: file.size,
              isJpg: true,
              file,
            });
            keptCount += 1;
            appendLog('GIỮ NGUYÊN', `${item.relativePath} (đã là .jpg)`);
          }
        } else if (keepNonImageFiles) {
          results.push({
            id: `out_${i}_${item.relativePath}`,
            relativePath: item.relativePath,
            name: item.name,
            size: file.size,
            isJpg: false,
            file,
          });
          keptCount += 1;
          appendLog('GIỮ NGUYÊN', `${item.relativePath} (tệp khác)`);
        }
      } catch (err) {
        errCount += 1;
        appendLog(
          'LỖI',
          `${item.relativePath}: ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      }

      const done = i + 1;
      setProcessedCount(done);
      setProgressPct(Math.round((done / sourceFiles.length) * 100));
    }

    setOutputs(results);
    setIsProcessing(false);
    onNotify(
      errCount > 0 ? 'warning' : 'success',
      `Hoàn tất chuyển đổi: ${okCount} ảnh mới, ${keptCount} tệp giữ nguyên${
        errCount > 0 ? `, ${errCount} lỗi` : ''
      }.`,
    );
  };

  const handleDownloadZip = async () => {
    if (outputs.length === 0 || isZipping) return;
    setIsZipping(true);
    try {
      const zip = new JSZip();
      for (const item of outputs) {
        zip.file(item.relativePath, item.file);
      }
      const blob = await zip.generateAsync({
        type: 'blob',
        compression: 'STORE',
        streamFiles: true,
      });

      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${rootFolderName}_JPG.zip`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      onNotify('success', `Đã xuất file ${rootFolderName}_JPG.zip`);
      recordActivityLog({
        step: 'step2',
        toolName: 'Chuyển sang .JPG',
        targetName: rootFolderName,
        outputDir: `${rootFolderName}_JPG.zip`,
        statsText: `${outputs.length} ảnh (.JPG)`,
        status: 'success',
      }).catch(() => undefined);
    } catch (err) {
      onNotify(
        'error',
        `Lỗi tạo file ZIP: ${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      setIsZipping(false);
    }
  };

  const handleSendToRenamer = () => {
    const jpgFiles: WorkspaceImageFile[] = outputs
      .filter((o) => o.isJpg)
      .map((o) => ({
        id: o.id,
        name: o.name,
        relativePath: o.relativePath,
        size: o.size,
        type: 'image/jpeg',
        file: o.file,
      }));

    if (jpgFiles.length === 0) {
      onNotify(
        'warning',
        'Không có ảnh .jpg nào để chuyển sang Tool Đổi Tên.',
      );
      return;
    }

    onSendToRenamer({
      batchId: `conv_${Date.now()}`,
      rootFolderName,
      sourceLabel: `Từ Tool Chuyển đổi .JPG (${jpgFiles.length} ảnh)`,
      includeJpeg: false,
      files: jpgFiles,
    });
  };

  return (
    <div className="space-y-6">
      {/* Dropzone & Folder Input */}
      <section className="bento-card">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="flex items-center gap-2.5 text-xl font-bold text-slate-900 sm:text-2xl">
              <FileImage className="h-6 w-6 text-blue-600" />
              Chuyển đổi định dạng ảnh sang .JPG chuẩn
            </h2>
            <p className="mt-1 text-base text-slate-500">
              Hỗ trợ ảnh .avif, .webp, .png, .heic, .tif, .bmp sang định dạng .JPG đồng bộ.
            </p>
          </div>

          {sourceFiles.length > 0 && (
            <button
              type="button"
              disabled={isProcessing}
              onClick={() => {
                setSourceFiles([]);
                setOutputs([]);
                setLogs([]);
                setProgressPct(0);
              }}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
            >
              <Trash2 className="h-3.5 w-3.5" />
              Xóa danh sách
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
          onClick={() => !isProcessing && fileInputRef.current?.click()}
          className={`flex cursor-pointer flex-col items-center justify-center rounded-xl border-2 border-dashed p-8 text-center transition ${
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
            <Loader2 className="mb-2 h-9 w-9 animate-spin text-blue-600" />
          ) : (
            <FolderUp className="mb-2 h-9 w-9 text-blue-600" />
          )}
          <p className="text-lg font-bold text-slate-900">
            Kéo thả thư mục ảnh hoặc bấm để chọn thư mục
          </p>
          <p className="mt-1 text-base text-slate-500">
            Quét toàn bộ thư mục con và bỏ qua tệp ẩn
          </p>
        </div>

        {/* Thống kê định dạng phát hiện */}
        {sourceFiles.length > 0 && (
          <div className="mt-4 flex flex-wrap items-center gap-2 rounded-xl border border-slate-200 bg-slate-50 p-3.5 text-xs">
            <span className="font-semibold text-slate-700">
              Thư mục{' '}
              <code className="rounded bg-white px-1.5 py-0.5 text-blue-700 border border-slate-200">
                {rootFolderName}
              </code>{' '}
              ({sourceFiles.length} tệp):
            </span>
            {extStats.entries.map(([ext, count]) => (
              <span
                key={ext}
                className={`rounded-lg border px-2.5 py-1 font-medium ${
                  ext === '.jpg'
                    ? 'border-slate-200 bg-white text-slate-700'
                    : 'border-emerald-200 bg-emerald-50 text-emerald-700'
                }`}
              >
                {count} {ext}
              </span>
            ))}
            {extStats.otherCount > 0 && (
              <span className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-slate-500">
                {extStats.otherCount} tệp khác
              </span>
            )}
          </div>
        )}
      </section>

      {/* Nút thực thi & Tùy chọn nâng cao */}
      <section className="bento-card">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              onClick={() => void pickNativeFolder()}
              className="bento-btn-secondary"
            >
              <FolderUp className="h-4 w-4 text-blue-600" />
              <span>Chọn thư mục trên máy</span>
            </button>
            <button
              type="button"
              onClick={() => setShowAdvanced((prev) => !prev)}
              className="bento-btn-secondary"
            >
              <Settings2 className="h-4 w-4 text-slate-500" />
              <span>Tùy chọn nâng cao</span>
              <span className="text-sm font-normal text-slate-500">(JPEG {quality}%)</span>
              {showAdvanced ? (
                <ChevronUp className="h-4 w-4 text-slate-500" />
              ) : (
                <ChevronDown className="h-4 w-4 text-slate-500" />
              )}
            </button>
          </div>

          <button
            type="button"
            disabled={sourceFiles.length === 0 || isProcessing}
            onClick={handleProcessAll}
            className="bento-btn-primary"
          >
            {isProcessing ? (
              <>
                <Loader2 className="h-5 w-5 animate-spin" />
                Đang xử lý ({processedCount}/{totalToProcess})
              </>
            ) : (
              <>
                <Play className="h-5 w-5 fill-current" />
                Bắt đầu chuyển sang .JPG
              </>
            )}
          </button>
        </div>

        {showAdvanced && (
          <div className="mt-4 grid grid-cols-1 gap-5 rounded-xl border border-slate-200 bg-slate-50 p-4 lg:grid-cols-12 lg:items-center">
            <div className="space-y-2 lg:col-span-6">
              <div className="flex items-center justify-between text-xs">
                <span className="font-medium text-slate-700">
                  Chất lượng JPEG
                </span>
                <span className="rounded bg-blue-50 px-2 py-0.5 font-semibold text-blue-700 border border-blue-200">
                  {quality}%
                </span>
              </div>
              <input
                type="range"
                min={10}
                max={100}
                step={1}
                disabled={isProcessing}
                value={quality}
                onChange={(e) => setQuality(Number(e.target.value))}
                className="w-full accent-blue-600"
              />
              <div className="flex justify-between text-[11px] text-slate-500">
                <span>10% (Nhẹ nhất)</span>
                <span>90% (Khuyên dùng)</span>
                <span>100% (Tối đa)</span>
              </div>
            </div>

            <div className="space-y-2.5 text-xs text-slate-700 lg:col-span-6">
              <label className="flex cursor-pointer items-center gap-2.5 select-none">
                <input
                  type="checkbox"
                  disabled={isProcessing}
                  checked={keepExistingJpg}
                  onChange={(e) => setKeepExistingJpg(e.target.checked)}
                  className="h-4 w-4 rounded border-slate-300 text-blue-600"
                />
                Giữ lại các ảnh đã có sẵn đuôi .jpg trong thư mục xuất ra
              </label>

              <label className="flex cursor-pointer items-center gap-2.5 select-none">
                <input
                  type="checkbox"
                  disabled={isProcessing}
                  checked={keepNonImageFiles}
                  onChange={(e) => setKeepNonImageFiles(e.target.checked)}
                  className="h-4 w-4 rounded border-slate-300 text-blue-600"
                />
                Giữ lại các tệp không phải hình ảnh khác
              </label>
            </div>
          </div>
        )}

        {/* Thanh tiến trình & Action sau khi xong */}
        {(isProcessing || totalToProcess > 0) && (
          <div className="mt-5 space-y-4 border-t border-slate-100 pt-4">
            <div>
              <div className="mb-1.5 flex justify-between text-xs text-slate-500">
                <span>
                  Tiến trình xử lý ({processedCount}/{totalToProcess})
                </span>
                <span className="font-semibold text-slate-900">
                  {progressPct}%
                </span>
              </div>
              <div className="h-2.5 w-full overflow-hidden rounded-full bg-slate-100">
                <div
                  className="h-full rounded-full bg-blue-600 transition-all duration-200"
                  style={{ width: `${progressPct}%` }}
                />
              </div>
            </div>

            {outputs.length > 0 && !isProcessing && (
              <div className="flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  disabled={isZipping}
                  onClick={handleDownloadZip}
                  className="inline-flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700 shadow-sm transition hover:bg-slate-50 disabled:opacity-50"
                >
                  {isZipping ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Download className="h-4 w-4 text-blue-600" />
                  )}
                  Tải về file .ZIP ({rootFolderName}_JPG.zip)
                </button>

                <button
                  type="button"
                  onClick={handleSendToRenamer}
                  className="inline-flex items-center gap-2 rounded-xl bg-blue-600 px-5 py-2.5 text-sm font-semibold text-white shadow-sm transition hover:bg-blue-700"
                >
                  Chuyển thẳng sang Đổi Tên (_ai.jpg) ({jpgOutputCount} ảnh)
                  <ArrowRight className="h-4 w-4" />
                </button>
              </div>
            )}
          </div>
        )}

        <div className="mt-5">
          <FolderDualActionBar
            targetRootPath={effectiveDiskPath}
            actionSummary={
              effectiveDiskPath
                ? `Chuyển đổi toàn bộ ảnh trong các thư mục con sang .JPG chuẩn (JPEG ${quality}%) và dọn file cũ khác đuôi`
                : 'Chọn thư mục gốc hoặc xử lý các tệp đã kéo vào trình duyệt'
            }
            zipDisabled={!effectiveDiskPath && outputs.length === 0}
            inPlaceDisabled={!effectiveDiskPath && sourceFiles.length === 0}
            busyMode={dualBusy}
            lastSnapshotId={lastSnapshotId}
            lastStatusText={lastDualStatus}
            onExportZip={async () => {
              if (!effectiveDiskPath) {
                await handleDownloadZip();
                return;
              }
              setDualBusy('zip');
              try {
                const res = await convertFolderToJpgDual({
                  mode: 'zip',
                  localFolderPath: effectiveDiskPath,
                  quality,
                  keepExistingJpg,
                  keepNonImageFiles,
                  zipFileName: `${folderInfo?.name || rootFolderName}_JPG.zip`,
                });
                if (res.mode === 'zip') {
                  const msg = `Đã xuất file ${res.fileName} (giữ nguyên thư mục gốc).`;
                  setLastDualStatus(msg);
                  onNotify('success', msg);
                }
              } catch (err) {
                onNotify(
                  'error',
                  err instanceof Error
                    ? err.message
                    : 'Lỗi xuất file .ZIP đã chuyển .JPG.',
                );
              } finally {
                setDualBusy(null);
              }
            }}
            onApplyInPlace={async () => {
              if (!effectiveDiskPath) return;
              setDualBusy('inplace');
              try {
                const res = await convertFolderToJpgDual({
                  mode: 'inplace',
                  localFolderPath: effectiveDiskPath,
                  quality,
                  keepExistingJpg,
                  keepNonImageFiles,
                });
                if (res.mode === 'inplace') {
                  setLastSnapshotId(res.data.snapshotId);
                  setLastDualStatus(res.data.message);
                  appendLog('OK', res.data.message);
                  onNotify('success', res.data.message);
                  await refreshFolderInfo();
                  await refreshSnapshots();
                }
              } catch (err) {
                onNotify(
                  'error',
                  err instanceof Error
                    ? err.message
                    : 'Lỗi chuyển đổi .JPG trực tiếp trên thư mục gốc.',
                );
              } finally {
                setDualBusy(null);
              }
            }}
          />
        </div>
      </section>

      {/* Console Log nền sáng */}
      <section className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
        <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3">
          <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
            <Terminal className="h-4 w-4 text-blue-600" />
            Nhật ký chuyển đổi
          </div>
          <span className="text-xs text-slate-500">{logs.length} mục</span>
        </div>

        <div
          ref={logBoxRef}
          className="h-56 overflow-y-auto bg-slate-50 p-4 font-mono text-xs leading-relaxed text-slate-700"
        >
          {logs.length === 0 ? (
            <div className="text-slate-400">
              Chọn thư mục và nhấn &quot;Bắt đầu chuyển sang .JPG&quot; để theo dõi nhật ký...
            </div>
          ) : (
            <>
              {logs.slice(0, visibleLogCount).map((entry, idx) => (
                <div key={idx} className="mb-1 flex items-start gap-2 break-words">
                  <span
                    className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${
                      entry.tag === 'OK'
                        ? 'bg-emerald-500'
                        : entry.tag === 'GIỮ NGUYÊN'
                          ? 'bg-blue-500'
                          : 'bg-rose-500'
                    }`}
                  />
                  <span
                    className={`shrink-0 font-semibold ${
                      entry.tag === 'OK'
                        ? 'text-emerald-700'
                        : entry.tag === 'GIỮ NGUYÊN'
                          ? 'text-blue-700'
                          : 'text-rose-700'
                    }`}
                  >
                    [{entry.tag}]
                  </span>
                  <span className="text-slate-700">{entry.message}</span>
                </div>
              ))}
              {logs.length > visibleLogCount && (
                <div className="mt-2 flex flex-wrap items-center gap-2 border-t border-slate-200 pt-2 text-[11px] text-slate-500">
                  <span>
                    Đang hiện {visibleLogCount}/{logs.length} dòng nhật ký.
                  </span>
                  <button
                    type="button"
                    onClick={() => setVisibleLogCount((c) => c + 120)}
                    className="rounded border border-slate-300 bg-white px-2 py-0.5 font-medium text-slate-700 hover:bg-slate-100"
                  >
                    + Xem thêm 120 dòng
                  </button>
                  <button
                    type="button"
                    onClick={() => setVisibleLogCount(logs.length)}
                    className="rounded border border-slate-300 bg-white px-2 py-0.5 font-medium text-slate-700 hover:bg-slate-100"
                  >
                    Hiện tất cả ({logs.length})
                  </button>
                </div>
              )}
            </>
          )}
        </div>
      </section>
    </div>
  );
};
