import React from 'react';
import {
  Check,
  CheckCircle2,
  Copy,
  FolderOpen,
  FolderTree,
  Loader2,
  Wand2,
} from 'lucide-react';
import {
  FolderOutputMode,
  SceneClassifyApplyResponse,
  SceneOperationMode,
  SceneStructureMode,
} from '../../types';
import { FolderDualActionBar } from '../common/FolderDualActionBar';

interface ClassifierExportSectionProps {
  targetRootPath?: string;
  structureMode: SceneStructureMode;
  onChangeStructureMode: (m: SceneStructureMode) => void;
  keepRoomFolderPrefix: boolean;
  onChangeKeepPrefix: (v: boolean) => void;
  operationMode: SceneOperationMode;
  onChangeOperationMode: (m: SceneOperationMode) => void;
  applying: boolean;
  dualBusy?: FolderOutputMode | null;
  lastSnapshotId?: string | null;
  lastDualStatus?: string | null;
  applyProgress: { done: number; total: number } | null;
  exportableCount: number;
  rejectTotal: number;
  onApplyExport: () => void;
  onExportZip: () => void | Promise<void>;
  onApplyInPlace: () => void | Promise<void>;
  applyResult: SceneClassifyApplyResponse | null;
  copiedOutPath: boolean;
  onCopyOutputPath: () => void;
  onOpenFolder: (dir: string) => void;
  onGoToGoogleFlow?: (dir: string) => void;
}

export const ClassifierExportSection: React.FC<ClassifierExportSectionProps> = ({
  targetRootPath,
  structureMode,
  onChangeStructureMode,
  keepRoomFolderPrefix,
  onChangeKeepPrefix,
  operationMode,
  onChangeOperationMode,
  applying,
  dualBusy = null,
  lastSnapshotId = null,
  lastDualStatus = null,
  applyProgress,
  exportableCount,
  rejectTotal,
  onApplyExport,
  onExportZip,
  onApplyInPlace,
  applyResult,
  copiedOutPath,
  onCopyOutputPath,
  onOpenFolder,
  onGoToGoogleFlow,
}) => {
  return (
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
            onChange={() => onChangeStructureMode('ota_tree')}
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
            onChange={() => onChangeStructureMode('flat_space')}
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
              onChange={(e) => onChangeKeepPrefix(e.target.checked)}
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
                onChangeOperationMode(e.target.value as SceneOperationMode)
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
          disabled={applying || exportableCount === 0}
          onClick={onApplyExport}
          className="inline-flex items-center gap-2 rounded-xl bg-emerald-600 px-5 py-2.5 text-xs font-bold text-white shadow-sm transition hover:bg-emerald-700 disabled:opacity-50"
        >
          {applying ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : (
            <CheckCircle2 className="h-4 w-4" />
          )}
          {applying
            ? applyProgress
              ? `Đang xuất (${applyProgress.done}/${applyProgress.total})...`
              : 'Đang xuất thư mục...'
            : `Áp dụng & Xuất thư mục đã phân loại (${exportableCount} ảnh sạch${
                rejectTotal > 0 ? `, đã lọc bỏ ${rejectTotal} ảnh rác` : ''
              })`}
        </button>
      </div>

      <FolderDualActionBar
        targetRootPath={targetRootPath}
        actionSummary={`Phân loại ${exportableCount} ảnh sạch vào ${structureMode === 'flat_space' ? 'thư mục phẳng theo không gian' : 'cây danh mục OTA'}${rejectTotal > 0 ? ` và xóa ${rejectTotal} ảnh rác/đồ vật/có chữ` : ''}`}
        zipDisabled={exportableCount === 0}
        inPlaceDisabled={exportableCount === 0}
        busyMode={dualBusy}
        lastSnapshotId={lastSnapshotId}
        lastStatusText={lastDualStatus}
        onExportZip={onExportZip}
        onApplyInPlace={onApplyInPlace}
      />

      {applyResult && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-emerald-300 bg-white p-3.5 text-xs text-slate-800">
          <div className="min-w-0 flex-1 space-y-1">
            <div className="font-bold text-emerald-800">
              Đã xuất {applyResult.totalProcessed} ảnh vào{' '}
              {Object.keys(applyResult.folderCounts).length} thư mục!
            </div>
            <div className="truncate font-mono text-[11px] text-slate-600">
              {applyResult.outputDir}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={onCopyOutputPath}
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
              onClick={() => onOpenFolder(applyResult.outputDir)}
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
  );
};
