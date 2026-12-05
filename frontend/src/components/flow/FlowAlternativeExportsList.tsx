import React from 'react';
import {
  AlertTriangle,
  Copy,
  ExternalLink,
  FileSpreadsheet,
  FileText,
  RotateCcw,
  Trash2,
} from 'lucide-react';
import { FlowFallbackRecord } from '../../types';

interface FlowAlternativeExportsListProps {
  fallbackRecords: FlowFallbackRecord[];
  filteredFallbackRecords: FlowFallbackRecord[];
  fallbackFilter: 'all' | '1K' | '4K';
  onChangeFilter: (v: 'all' | '1K' | '4K') => void;
  anyBusy: boolean;
  pending1KCount: number;
  onRetry1KToHigherRes: () => void;
  onExportFallbackFile: (fmt: 'txt' | 'csv') => void;
  onCopyFallbackNames: () => void;
  onClearFallbackRecords: () => void;
  onOpenFallbackUrlOnChrome: (url: string) => void;
}

export const FlowAlternativeExportsList: React.FC<FlowAlternativeExportsListProps> = ({
  fallbackRecords,
  filteredFallbackRecords,
  fallbackFilter,
  onChangeFilter,
  anyBusy,
  pending1KCount,
  onRetry1KToHigherRes,
  onExportFallbackFile,
  onCopyFallbackNames,
  onClearFallbackRecords,
  onOpenFallbackUrlOnChrome,
}) => {
  return (
    <section className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
      <div className="flex flex-col gap-3 border-b border-slate-200 px-5 py-4">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <div>
            <h3 className="flex items-center gap-2 text-sm font-bold text-slate-900">
              <AlertTriangle className="h-4 w-4 text-amber-500" />
              Danh sách file xuất thay thế khi nghẽn 2K ({fallbackRecords.length} file)
            </h3>
            <p className="mt-0.5 text-xs text-slate-500">
              Lưu tại{' '}
              <code className="rounded bg-slate-100 px-1">
                backend/downloads/flow_fallback_files.json
              </code>{' '}
              và{' '}
              <code className="rounded bg-slate-100 px-1">
                danh_sach_anh_fallback.txt
              </code>
              .
            </p>
          </div>

          <div className="inline-flex rounded-xl border border-slate-200 bg-slate-50 p-0.5 text-xs">
            <button
              type="button"
              onClick={() => onChangeFilter('all')}
              className={`rounded-lg px-2.5 py-1 font-medium transition ${
                fallbackFilter === 'all'
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-500 hover:text-slate-900'
              }`}
            >
              Tất cả ({fallbackRecords.length})
            </button>
            <button
              type="button"
              onClick={() => onChangeFilter('1K')}
              className={`rounded-lg px-2.5 py-1 font-medium transition ${
                fallbackFilter === '1K'
                  ? 'bg-amber-100 text-amber-800'
                  : 'text-slate-500 hover:text-amber-700'
              }`}
            >
              Chỉ 1K (
              {fallbackRecords.filter((r) => r.exportedResolution === '1K').length})
            </button>
            <button
              type="button"
              onClick={() => onChangeFilter('4K')}
              className={`rounded-lg px-2.5 py-1 font-medium transition ${
                fallbackFilter === '4K'
                  ? 'bg-purple-100 text-purple-800'
                  : 'text-slate-500 hover:text-purple-700'
              }`}
            >
              Chỉ 4K (
              {fallbackRecords.filter((r) => r.exportedResolution === '4K').length})
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={anyBusy || pending1KCount === 0}
            onClick={onRetry1KToHigherRes}
            className="inline-flex items-center gap-1.5 rounded-xl bg-amber-500 px-3 py-2 text-xs font-semibold text-white shadow-sm transition hover:bg-amber-600 disabled:cursor-not-allowed disabled:opacity-50"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            Tải lại lên 2K/4K cho các file 1K ({pending1KCount})
          </button>

          <button
            type="button"
            disabled={filteredFallbackRecords.length === 0}
            onClick={() => onExportFallbackFile('txt')}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
          >
            <FileText className="h-3.5 w-3.5 text-blue-600" />
            Xuất .TXT
          </button>

          <button
            type="button"
            disabled={filteredFallbackRecords.length === 0}
            onClick={() => onExportFallbackFile('csv')}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
          >
            <FileSpreadsheet className="h-3.5 w-3.5 text-emerald-600" />
            Xuất .CSV
          </button>

          <button
            type="button"
            disabled={filteredFallbackRecords.length === 0}
            onClick={onCopyFallbackNames}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
          >
            <Copy className="h-3.5 w-3.5 text-blue-600" />
            Copy tên file
          </button>

          <button
            type="button"
            disabled={fallbackRecords.length === 0 || anyBusy}
            onClick={onClearFallbackRecords}
            className="inline-flex items-center gap-1.5 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-medium text-rose-700 hover:bg-rose-100 disabled:opacity-50"
          >
            <Trash2 className="h-3.5 w-3.5" />
            Xóa lịch sử
          </button>
        </div>
      </div>

      {filteredFallbackRecords.length === 0 ? (
        <div className="px-5 py-6 text-center text-xs text-slate-400">
          Chưa có file nào ở bộ lọc này.
        </div>
      ) : (
        <div className="max-h-72 overflow-x-auto overflow-y-auto">
          <table className="w-full text-left text-xs">
            <thead className="sticky top-0 border-b border-slate-200 bg-slate-50 text-[11px] uppercase text-slate-500">
              <tr>
                <th className="px-4 py-2.5">STT</th>
                <th className="px-4 py-2.5">Tên ảnh gốc</th>
                <th className="px-4 py-2.5">Thư mục</th>
                <th className="px-4 py-2.5">Độ phân giải</th>
                <th className="px-4 py-2.5">Tên file đã lưu</th>
                <th className="px-4 py-2.5">Thời gian</th>
                <th className="px-4 py-2.5 text-right">Thao tác</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-slate-700">
              {filteredFallbackRecords.map((rec, index) => (
                <tr key={rec.id} className="hover:bg-slate-50">
                  <td className="px-4 py-2.5 text-slate-400">{index + 1}</td>
                  <td className="px-4 py-2.5 font-semibold text-slate-900">
                    {rec.imageName}
                  </td>
                  <td className="px-4 py-2.5 text-slate-600">
                    {rec.collectionName}
                  </td>
                  <td className="px-4 py-2.5">
                    <div className="flex flex-wrap items-center gap-1">
                      {rec.exportedResolution === '4K' ? (
                        <span className="inline-flex items-center rounded-full border border-purple-200 bg-purple-50 px-2.5 py-0.5 text-[11px] font-bold text-purple-700">
                          4K
                        </span>
                      ) : (
                        <span className="inline-flex items-center rounded-full border border-amber-200 bg-amber-50 px-2.5 py-0.5 text-[11px] font-bold text-amber-800">
                          1K
                        </span>
                      )}
                      {rec.resolvedTo2K && (
                        <span className="inline-flex items-center rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[10px] font-semibold text-emerald-700">
                          Đã lên 2K
                        </span>
                      )}
                    </div>
                  </td>
                  <td
                    className="max-w-[220px] truncate px-4 py-2.5 font-mono text-[11px] text-slate-700"
                    title={rec.savedFileName}
                  >
                    {rec.savedFileName}
                  </td>
                  <td className="px-4 py-2.5 whitespace-nowrap text-slate-500">
                    {rec.timestamp}
                  </td>
                  <td className="px-4 py-2.5 text-right">
                    <button
                      type="button"
                      onClick={() => onOpenFallbackUrlOnChrome(rec.editUrl)}
                      className="inline-flex items-center gap-1 rounded-lg border border-blue-200 bg-blue-50 px-2.5 py-1 text-[11px] font-medium text-blue-700 hover:bg-blue-100"
                    >
                      <ExternalLink className="h-3 w-3" />
                      Mở ảnh trên Chrome
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
};
