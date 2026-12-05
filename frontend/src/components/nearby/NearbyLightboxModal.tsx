import React from 'react';
import { ChevronLeft, ChevronRight, Trash2, X } from 'lucide-react';
import { NaverMapPhoto, NaverMapPlace } from '../../types';

interface NearbyLightboxModalProps {
  place: NaverMapPlace | null;
  photo: NaverMapPhoto | null;
  photoIndex: number;
  onClose: () => void;
  onStep: (delta: number) => void;
  onSoftRemove: (place: NaverMapPlace, photo: NaverMapPhoto) => void;
}

export const NearbyLightboxModal: React.FC<NearbyLightboxModalProps> = ({
  place,
  photo,
  photoIndex,
  onClose,
  onStep,
  onSoftRemove,
}) => {
  if (!place || !photo) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/90 p-4 backdrop-blur-xs"
      onClick={onClose}
    >
      <div
        className="relative flex max-h-[94vh] w-full max-w-5xl flex-col overflow-hidden rounded-2xl bg-slate-900 text-white shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 px-4 py-3">
          <div className="min-w-0">
            <div className="truncate text-sm font-bold text-white">
              {place.nameEn}{' '}
              {place.mapProvider !== 'google' &&
                place.nameKo &&
                place.nameKo !== place.nameEn && (
                  <span className="font-normal text-slate-400">
                    ({place.nameKo})
                  </span>
                )}
            </div>
            <div className="text-xs text-slate-400">
              Ảnh {photoIndex + 1}/{place.photos.length} - {photo.fileName} -{' '}
              {photo.width}x{photo.height}px - {photo.sizeKB} KB
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => onSoftRemove(place, photo)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-rose-700"
            >
              <Trash2 className="h-3.5 w-3.5" />
              Loại bỏ ảnh này &amp; chuyển ảnh kế
            </button>
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg bg-slate-800 p-1.5 text-slate-300 transition hover:bg-slate-700 hover:text-white"
              title="Đóng (Esc)"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        <div className="relative flex flex-1 items-center justify-center bg-black p-4">
          {place.photos.length > 1 && (
            <button
              type="button"
              onClick={() => onStep(-1)}
              className="absolute left-3 top-1/2 -translate-y-1/2 rounded-full bg-slate-900/80 p-2 text-white transition hover:bg-slate-800"
              title="Ảnh trước"
            >
              <ChevronLeft className="h-6 w-6" />
            </button>
          )}

          <img
            src={photo.previewUrl || photo.localUrl}
            alt={photo.fileName}
            className="max-h-[76vh] max-w-full rounded-lg object-contain"
          />

          {place.photos.length > 1 && (
            <button
              type="button"
              onClick={() => onStep(1)}
              className="absolute right-3 top-1/2 -translate-y-1/2 rounded-full bg-slate-900/80 p-2 text-white transition hover:bg-slate-800"
              title="Ảnh tiếp theo"
            >
              <ChevronRight className="h-6 w-6" />
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
