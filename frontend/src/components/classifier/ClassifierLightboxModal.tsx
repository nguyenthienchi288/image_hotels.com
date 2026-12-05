import React from 'react';
import { ChevronLeft, ChevronRight, X } from 'lucide-react';
import { getScenePreviewUrl } from '../../services/api';
import {
  ClassifiedImageItem,
  SceneCategoryKey,
  SceneCategoryMeta,
} from '../../types';

interface ClassifierLightboxModalProps {
  item: ClassifiedImageItem | null;
  totalFiltered: number;
  isExcluded: boolean;
  onToggleExclude: (item: ClassifiedImageItem) => void;
  onChangeCategory: (id: string, cat: SceneCategoryKey) => void;
  categories: SceneCategoryMeta[];
  onClose: () => void;
  onPrev: () => void;
  onNext: () => void;
}

export const ClassifierLightboxModal: React.FC<ClassifierLightboxModalProps> = ({
  item,
  totalFiltered,
  isExcluded,
  onToggleExclude,
  onChangeCategory,
  categories,
  onClose,
  onPrev,
  onNext,
}) => {
  if (!item) return null;

  return (
    <div
      onClick={onClose}
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/90 p-4 backdrop-blur-xs"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-[94vh] w-full max-w-5xl flex-col overflow-hidden rounded-2xl bg-slate-900 text-white shadow-2xl"
      >
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 px-4 py-3">
          <div className="min-w-0">
            <div className="truncate text-sm font-bold">{item.fileName}</div>
            <div className="text-xs text-slate-400">
              Nguồn: {item.sourceFolder} - {item.width}x{item.height} - Tin cậy{' '}
              {Math.round(item.confidence * 100)}%
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => onToggleExclude(item)}
              className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-semibold transition ${
                isExcluded
                  ? 'bg-emerald-600 text-white hover:bg-emerald-700'
                  : 'bg-rose-600 text-white hover:bg-rose-700'
              }`}
            >
              {isExcluded ? 'Khôi phục ảnh' : 'Loại bỏ ảnh'}
            </button>
            <select
              value={item.category}
              onChange={(e) =>
                onChangeCategory(item.id, e.target.value as SceneCategoryKey)
              }
              className="rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-xs font-semibold text-white"
            >
              {categories.map((c) => (
                <option key={c.key} value={c.key}>
                  {c.labelVi}
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg bg-slate-800 p-1.5 text-slate-300 hover:bg-slate-700 hover:text-white"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        <div className="relative flex flex-1 items-center justify-center bg-black p-4">
          {totalFiltered > 1 && (
            <button
              type="button"
              onClick={onPrev}
              className="absolute left-3 top-1/2 -translate-y-1/2 rounded-full bg-slate-900/80 p-2 text-white hover:bg-slate-800"
            >
              <ChevronLeft className="h-6 w-6" />
            </button>
          )}

          <img
            src={getScenePreviewUrl(item.filePath, { full: true })}
            alt={item.fileName}
            className="max-h-[78vh] max-w-full rounded-lg object-contain"
          />

          {totalFiltered > 1 && (
            <button
              type="button"
              onClick={onNext}
              className="absolute right-3 top-1/2 -translate-y-1/2 rounded-full bg-slate-900/80 p-2 text-white hover:bg-slate-800"
            >
              <ChevronRight className="h-6 w-6" />
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
