import React, { useEffect, useMemo, useRef, useState } from 'react';
import JSZip from 'jszip';
import {
  ArrowRight,
  Download,
  FileImage,
  FolderUp,
  Loader2,
  Play,
  Sliders,
  Terminal,
  Trash2,
} from 'lucide-react';
import { convertFileViaBackend } from '../services/api';
import {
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
      image.onerror = () => reject(new Error('Trình duyệt không giải mã được ảnh'));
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

    // Tô nền trắng #FFFFFF để xử lý vùng trong suốt của PNG/WebP/AVIF/SVG
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(img, 0, 0, width, height);

    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, 'image/jpeg', Math.min(1, Math.max(0.1, quality / 100))),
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

  const [isProcessing, setIsProcessing] = useState(false);
  const [progressPct, setProgressPct] = useState(0);
  const [processedCount, setProcessedCount] = useState(0);
  const [totalToProcess, setTotalToProcess] = useState(0);
  const [logs, setLogs] = useState<ConverterLog[]>([]);
  const [outputs, setOutputs] = useState<ProcessedOutputItem[]>([]);
  const [isZipping, setIsZipping] = useState(false);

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
    if (!incomingBatch || incomingBatch.batchId === lastIncomingBatchIdRef.current) {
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
      onNotify('warning', 'Không có ảnh .jpg nào để chuyển sang Tool Đổi Tên.');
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
      <section className="rounded-2xl border border-slate-800 bg-slate-900/80 p-5 shadow-xl">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="flex items-center gap-2 text-base font-bold text-slate-100">
              <FileImage className="h-5 w-5 text-emerald-400" />
              Chuyển đổi mọi định dạng ảnh sang .JPG chuẩn
            </h2>
            <p className="mt-0.5 text-xs text-slate-400">
              Hỗ trợ .avif, .webp, .png, .jpeg, .jfif, .bmp, .gif, .svg, .ico, .tif/.tiff, .heic/.heif — tự xử lý nền trắng &amp; fallback Sharp Backend khi cần.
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
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-800 px-3 py-2 text-xs font-medium text-slate-300 hover:bg-slate-700 disabled:opacity-50"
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
          className={`flex cursor-pointer flex-col items-center justify-center rounded-2xl border-2 border-dashed p-8 text-center transition ${
            isDragging
              ? 'border-emerald-400 bg-emerald-500/10'
              : 'border-slate-700 bg-slate-950/60 hover:border-sky-500/60 hover:bg-slate-950'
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
            <Loader2 className="mb-2 h-9 w-9 animate-spin text-sky-400" />
          ) : (
            <FolderUp className="mb-2 h-9 w-9 text-sky-400" />
          )}
          <p className="text-sm font-semibold text-slate-200">
            Kéo thả thư mục cha vào đây hoặc bấm để chọn thư mục
          </p>
          <p className="mt-1 text-xs text-slate-400">
            Tự động quét đệ quy mọi cấp thư mục con (vượt giới hạn 100 tệp/lần đọc) và bỏ qua file ẩn
          </p>
        </div>

        {/* Thống kê định dạng phát hiện */}
        {sourceFiles.length > 0 && (
          <div className="mt-4 flex flex-wrap items-center gap-2 rounded-xl border border-slate-800 bg-slate-950/70 p-3.5 text-xs">
            <span className="font-semibold text-slate-300">
              Thư mục <code className="text-sky-300">{rootFolderName}</code> (
              {sourceFiles.length} tệp):
            </span>
            {extStats.entries.map(([ext, count]) => (
              <span
                key={ext}
                className={`rounded-lg px-2.5 py-1 font-medium ${
                  ext === '.jpg'
                    ? 'bg-slate-800 text-slate-300'
                    : 'bg-emerald-500/15 text-emerald-300'
                }`}
              >
                {count} {ext}
              </span>
            ))}
            {extStats.otherCount > 0 && (
              <span className="rounded-lg bg-slate-800 px-2.5 py-1 text-slate-400">
                {extStats.otherCount} tệp khác
              </span>
            )}
          </div>
        )}
      </section>

      {/* Tùy chỉnh & Nút thực thi */}
      <section className="rounded-2xl border border-slate-800 bg-slate-900/80 p-5 shadow-xl">
        <div className="mb-4 flex items-center gap-2 text-sm font-semibold text-slate-100">
          <Sliders className="h-4 w-4 text-sky-400" />
          Tùy chỉnh chuyển đổi
        </div>

        <div className="grid grid-cols-1 gap-5 lg:grid-cols-12 lg:items-center">
          <div className="space-y-2 lg:col-span-5">
            <div className="flex items-center justify-between text-xs">
              <span className="text-slate-300">Chất lượng JPEG</span>
              <span className="rounded bg-sky-500/15 px-2 py-0.5 font-semibold text-sky-300">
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
              className="w-full accent-sky-500"
            />
            <div className="flex justify-between text-[11px] text-slate-500">
              <span>10% (Nhẹ nhất)</span>
              <span>90% (Khuyên dùng)</span>
              <span>100% (Tối đa)</span>
            </div>
          </div>

          <div className="space-y-2.5 text-sm lg:col-span-4">
            <label className="flex cursor-pointer items-center gap-2.5 select-none text-slate-200">
              <input
                type="checkbox"
                disabled={isProcessing}
                checked={keepExistingJpg}
                onChange={(e) => setKeepExistingJpg(e.target.checked)}
                className="h-4 w-4 rounded border-slate-600 bg-slate-950 text-emerald-500"
              />
              Giữ lại các ảnh đã có sẵn đuôi .jpg trong thư mục xuất ra
            </label>

            <label className="flex cursor-pointer items-center gap-2.5 select-none text-slate-200">
              <input
                type="checkbox"
                disabled={isProcessing}
                checked={keepNonImageFiles}
                onChange={(e) => setKeepNonImageFiles(e.target.checked)}
                className="h-4 w-4 rounded border-slate-600 bg-slate-950 text-sky-500"
              />
              Giữ lại các tệp không phải hình ảnh khác
            </label>
          </div>

          <div className="flex justify-end lg:col-span-3">
            <button
              type="button"
              disabled={sourceFiles.length === 0 || isProcessing}
              onClick={handleProcessAll}
              className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-emerald-500 to-teal-600 px-5 py-3 text-sm font-semibold text-white shadow-lg shadow-emerald-500/20 transition hover:from-emerald-400 hover:to-teal-500 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {isProcessing ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Đang xử lý ({processedCount}/{totalToProcess})
                </>
              ) : (
                <>
                  <Play className="h-4 w-4 fill-current" />
                  Bắt đầu chuyển sang .JPG
                </>
              )}
            </button>
          </div>
        </div>

        {/* Thanh tiến trình & Action sau khi xong */}
        {(isProcessing || totalToProcess > 0) && (
          <div className="mt-5 space-y-4 border-t border-slate-800 pt-4">
            <div>
              <div className="mb-1.5 flex justify-between text-xs text-slate-400">
                <span>
                  Tiến trình xử lý ({processedCount}/{totalToProcess})
                </span>
                <span className="font-semibold text-slate-200">
                  {progressPct}%
                </span>
              </div>
              <div className="h-2.5 w-full overflow-hidden rounded-full bg-slate-800">
                <div
                  className="h-full rounded-full bg-gradient-to-r from-emerald-500 to-sky-500 transition-all duration-200"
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
                  className="inline-flex items-center gap-2 rounded-xl bg-emerald-600 px-5 py-2.5 text-sm font-semibold text-white shadow-lg shadow-emerald-600/20 transition hover:bg-emerald-500 disabled:opacity-50"
                >
                  {isZipping ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Download className="h-4 w-4" />
                  )}
                  Tải về file .ZIP ({rootFolderName}_JPG.zip)
                </button>

                <button
                  type="button"
                  onClick={handleSendToRenamer}
                  className="inline-flex items-center gap-2 rounded-xl bg-gradient-to-r from-violet-500 to-indigo-600 px-5 py-2.5 text-sm font-semibold text-white shadow-lg shadow-violet-500/25 transition hover:from-violet-400 hover:to-indigo-500"
                >
                  Chuyển thẳng sang Tool Đổi Tên (_ai.jpg) ({jpgOutputCount} ảnh)
                  <ArrowRight className="h-4 w-4" />
                </button>
              </div>
            )}
          </div>
        )}
      </section>

      {/* Console Log nền tối */}
      <section className="overflow-hidden rounded-2xl border border-slate-800 bg-slate-900/80 shadow-xl">
        <div className="flex items-center justify-between border-b border-slate-800 px-4 py-3">
          <div className="flex items-center gap-2 text-sm font-semibold text-slate-100">
            <Terminal className="h-4 w-4 text-emerald-400" />
            Console Log Chuyển Đổi
          </div>
          <span className="text-xs text-slate-400">{logs.length} mục</span>
        </div>

        <div
          ref={logBoxRef}
          className="h-64 overflow-y-auto bg-slate-950 p-4 font-mono text-xs leading-relaxed"
        >
          {logs.length === 0 ? (
            <div className="text-slate-600">
              Chọn thư mục và nhấn &quot;Bắt đầu chuyển sang .JPG&quot; để theo dõi nhật ký...
            </div>
          ) : (
            logs.map((entry, idx) => (
              <div key={idx} className="mb-1 break-words">
                <span
                  className={`font-semibold ${
                    entry.tag === 'OK'
                      ? 'text-emerald-400'
                      : entry.tag === 'GIỮ NGUYÊN'
                        ? 'text-sky-400'
                        : 'text-rose-400'
                  }`}
                >
                  [{entry.tag}]
                </span>{' '}
                <span className="text-slate-300">{entry.message}</span>
              </div>
            ))
          )}
        </div>
      </section>
    </div>
  );
};
