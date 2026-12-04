import React, { useEffect, useState } from 'react';
import {
  CopyCheck,
  Download,
  FileImage,
  FolderOpen,
  Images,
  Maximize2,
  Sparkles,
  X,
} from 'lucide-react';
import { getLightThumbUrl, getZipUrl, openLocalFolder } from '../services/api';
import { DownloadedImage, JobState } from '../types';
import { ListPaginationBar } from './ListPaginationBar';

interface GalleryPreviewProps {
  job: JobState;
  onOpenInRenamer?: (hotelFolder: string) => void;
  onOpenInConverter?: (hotelFolder: string) => void;
  onOpenInDeduplicator?: (hotelFolder: string) => void;
  onOpenFolderOverride?: () => Promise<{ path: string }>;
  getZipUrlOverride?: (tabFolder?: string) => string;
}

export const GalleryPreview: React.FC<GalleryPreviewProps> = ({
  job,
  onOpenInRenamer,
  onOpenInConverter,
  onOpenInDeduplicator,
  onOpenFolderOverride,
  getZipUrlOverride,
}) => {
  const [activeTabIdx, setActiveTabIdx] = useState(0);
  const [visibleCount, setVisibleCount] = useState(60);
  const [lightboxImg, setLightboxImg] = useState<DownloadedImage | null>(null);
  const [openNotice, setOpenNotice] = useState<string | null>(null);

  useEffect(() => {
    setVisibleCount(60);
  }, [activeTabIdx, job.jobId]);

  useEffect(() => {
    if (activeTabIdx >= job.tabs.length) {
      setActiveTabIdx(0);
    }
  }, [job.tabs.length, activeTabIdx]);

  if (!job.tabs || job.tabs.length === 0) return null;

  const activeTab = job.tabs[activeTabIdx] || job.tabs[0];
  const hasAnyDownloaded = job.downloadedImages > 0;

  const handleOpenFolder = async () => {
    try {
      const res = onOpenFolderOverride
        ? await onOpenFolderOverride()
        : await openLocalFolder(job.jobId);
      setOpenNotice(`Đã mở thư mục: ${res.path}`);
      setTimeout(() => setOpenNotice(null), 4000);
    } catch (err) {
      setOpenNotice(
        err instanceof Error ? err.message : 'Không mở được thư mục.',
      );
    }
  };

  const resolveZipUrl = (tabFolder?: string) =>
    getZipUrlOverride
      ? getZipUrlOverride(tabFolder)
      : getZipUrl(job.jobId, tabFolder);

  return (
    <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
      {/* Header + Action Buttons */}
      <div className="mb-5 flex flex-col justify-between gap-4 border-b border-slate-200 pb-4 lg:flex-row lg:items-center">
        <div>
          <div className="flex items-center gap-2">
            <Images className="h-5 w-5 text-blue-600" />
            <h2 className="text-base font-bold text-slate-900">
              {job.hotelName || 'Thư viện ảnh theo Tab'}
            </h2>
          </div>
          {job.outputPath && (
            <p className="mt-1 break-all font-mono text-xs text-slate-500">
              Thư mục lưu local:{' '}
              <span className="font-medium text-slate-800">{job.outputPath}</span>
            </p>
          )}
          {openNotice && (
            <p className="mt-1 text-xs text-blue-700">{openNotice}</p>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {hasAnyDownloaded && job.hotelFolder && onOpenInConverter && (
            <button
              type="button"
              onClick={() => onOpenInConverter(job.hotelFolder)}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 transition hover:bg-slate-50"
            >
              <FileImage className="h-4 w-4 text-blue-600" />
              Đẩy sang Bước 2 (.JPG)
            </button>
          )}

          {hasAnyDownloaded && job.hotelFolder && onOpenInDeduplicator && (
            <button
              type="button"
              onClick={() => onOpenInDeduplicator(job.hotelFolder)}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 transition hover:bg-slate-50"
            >
              <CopyCheck className="h-4 w-4 text-emerald-600" />
              Lọc trùng (Bước 2)
            </button>
          )}

          {hasAnyDownloaded && job.hotelFolder && onOpenInRenamer && (
            <button
              type="button"
              onClick={() => onOpenInRenamer(job.hotelFolder)}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 transition hover:bg-slate-50"
            >
              <Sparkles className="h-4 w-4 text-blue-600" />
              Chuyển sang Bước 2 (Đổi tên)
            </button>
          )}

          <button
            type="button"
            onClick={handleOpenFolder}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 transition hover:bg-slate-50"
          >
            <FolderOpen className="h-4 w-4 text-amber-500" />
            Mở thư mục trên máy
          </button>

          {hasAnyDownloaded && (
            <a
              href={resolveZipUrl()}
              className="inline-flex items-center gap-1.5 rounded-xl bg-blue-600 px-4 py-2 text-xs font-semibold text-white shadow-sm transition hover:bg-blue-700"
            >
              <Download className="h-4 w-4" />
              Tải tất cả (.ZIP)
            </a>
          )}
        </div>
      </div>

      {/* Category Tabs */}
      <div className="mb-4 flex items-center gap-2 overflow-x-auto pb-2">
        {job.tabs.map((tab, idx) => {
          const isActive = idx === activeTabIdx;
          return (
            <button
              key={tab.folderName}
              type="button"
              onClick={() => setActiveTabIdx(idx)}
              className={`shrink-0 rounded-xl border px-3 py-1.5 text-xs font-medium transition ${
                isActive
                  ? 'border-blue-600 bg-blue-50 text-blue-700'
                  : 'border-slate-200 bg-slate-50 text-slate-600 hover:bg-slate-100 hover:text-slate-900'
              }`}
            >
              {tab.categoryName}{' '}
              <span className="ml-1 rounded-md bg-white px-1.5 py-0.5 text-[11px] text-slate-600 border border-slate-200">
                {tab.images.length}/{tab.total}
              </span>
            </button>
          );
        })}
      </div>

      {/* Active Tab Info */}
      {activeTab && (
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-slate-50 px-4 py-2.5 text-xs text-slate-600">
          <div>
            Đang xem:{' '}
            <strong className="text-slate-900">{activeTab.categoryName}</strong>{' '}
            <span className="text-slate-400">
              (Folder: {activeTab.folderName})
            </span>
          </div>
          {activeTab.images.length > 0 && (
            <a
              href={resolveZipUrl(activeTab.folderName)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-blue-200 bg-white px-3 py-1 font-medium text-blue-700 transition hover:bg-blue-50"
            >
              <Download className="h-3.5 w-3.5" />
              Tải riêng tab này (.ZIP)
            </a>
          )}
        </div>
      )}

      {/* Images Grid */}
      {activeTab && activeTab.images.length > 0 ? (
        <>
          <div className="grid grid-cols-2 gap-3.5 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5">
            {activeTab.images.slice(0, visibleCount).map((img) => (
              <div
                key={`${activeTab.folderName}-${img.fileName}`}
                onClick={() => setLightboxImg(img)}
                className="group cursor-pointer overflow-hidden rounded-xl border border-slate-200 bg-white transition hover:border-blue-400 hover:shadow-sm"
              >
                <div className="relative aspect-[4/3] overflow-hidden bg-slate-100">
                  <img
                    src={getLightThumbUrl(img.localUrl, 280)}
                    alt={img.description || img.fileName}
                    loading="lazy"
                    decoding="async"
                    className="h-full w-full object-cover transition duration-300 group-hover:scale-105"
                  />
                  <div className="absolute right-2 top-2 rounded-md bg-white/90 p-1 text-slate-700 opacity-0 shadow transition group-hover:opacity-100">
                    <Maximize2 className="h-3.5 w-3.5" />
                  </div>
                </div>
                <div className="p-2.5">
                  <p
                    className="truncate text-xs font-medium text-slate-800"
                    title={img.description || img.fileName}
                  >
                    {img.description || img.fileName}
                  </p>
                  <div className="mt-1 flex items-center justify-between text-[11px] text-slate-400">
                    <span className="truncate">{img.fileName}</span>
                    <span className="shrink-0">
                      {(img.sizeBytes / 1024).toFixed(1)} KB
                    </span>
                  </div>
                </div>
              </div>
            ))}
          </div>
          <ListPaginationBar
            shownCount={visibleCount}
            totalCount={activeTab.images.length}
            step={60}
            itemLabel="ảnh"
            onShowMore={() => setVisibleCount((c) => c + 60)}
            onShowAll={() => setVisibleCount(activeTab.images.length)}
            onCollapse={() => setVisibleCount(60)}
          />
        </>
      ) : (
        <div className="rounded-xl border border-dashed border-slate-200 py-10 text-center text-sm text-slate-400">
          Chưa có ảnh nào được tải xong trong tab này...
        </div>
      )}

      {/* Lightbox Modal */}
      {lightboxImg && (
        <div
          onClick={() => setLightboxImg(null)}
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 backdrop-blur-sm"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="relative max-h-[90vh] max-w-5xl overflow-hidden rounded-2xl border border-slate-200 bg-white p-3 shadow-2xl"
          >
            <button
              type="button"
              onClick={() => setLightboxImg(null)}
              className="absolute right-4 top-4 z-10 rounded-full border border-slate-200 bg-white p-2 text-slate-600 shadow hover:bg-slate-50"
            >
              <X className="h-5 w-5" />
            </button>
            <img
              src={lightboxImg.localUrl}
              alt={lightboxImg.description || lightboxImg.fileName}
              className="max-h-[78vh] w-full rounded-xl bg-slate-50 object-contain"
            />
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2 px-2 text-xs text-slate-700">
              <span>{lightboxImg.description || lightboxImg.fileName}</span>
              <span className="text-slate-500">
                {lightboxImg.fileName} •{' '}
                {(lightboxImg.sizeBytes / 1024).toFixed(1)} KB
              </span>
            </div>
          </div>
        </div>
      )}
    </section>
  );
};
