import React, { useEffect, useState } from 'react';
import {
  Download,
  FolderOpen,
  Images,
  Maximize2,
  Sparkles,
  X,
} from 'lucide-react';
import { getZipUrl, openLocalFolder } from '../services/api';
import { DownloadedImage, JobState } from '../types';

interface GalleryPreviewProps {
  job: JobState;
  onOpenInRenamer?: (hotelFolder: string) => void;
}

export const GalleryPreview: React.FC<GalleryPreviewProps> = ({
  job,
  onOpenInRenamer,
}) => {
  const [activeTabIdx, setActiveTabIdx] = useState(0);
  const [lightboxImg, setLightboxImg] = useState<DownloadedImage | null>(null);
  const [openNotice, setOpenNotice] = useState<string | null>(null);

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
      const res = await openLocalFolder(job.jobId);
      setOpenNotice(`Đã mở thư mục: ${res.path}`);
      setTimeout(() => setOpenNotice(null), 4000);
    } catch (err) {
      setOpenNotice(
        err instanceof Error ? err.message : 'Không mở được thư mục.',
      );
    }
  };

  return (
    <section className="rounded-2xl border border-slate-800 bg-slate-900/80 p-5 shadow-xl">
      {/* Header + Action Buttons */}
      <div className="mb-5 flex flex-col justify-between gap-4 border-b border-slate-800 pb-4 lg:flex-row lg:items-center">
        <div>
          <div className="flex items-center gap-2">
            <Images className="h-5 w-5 text-sky-400" />
            <h2 className="text-lg font-bold text-slate-100">
              {job.hotelName || 'Thư viện ảnh theo Tab'}
            </h2>
          </div>
          {job.outputPath && (
            <p className="mt-1 break-all font-mono text-xs text-slate-400">
              Thư mục lưu local:{' '}
              <span className="text-emerald-400">{job.outputPath}</span>
            </p>
          )}
          {openNotice && (
            <p className="mt-1 text-xs text-sky-300">{openNotice}</p>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {hasAnyDownloaded && job.hotelFolder && onOpenInRenamer && (
            <button
              type="button"
              onClick={() => onOpenInRenamer(job.hotelFolder)}
              className="inline-flex items-center gap-2 rounded-xl border border-violet-500/40 bg-violet-500/15 px-4 py-2.5 text-sm font-semibold text-violet-200 transition hover:bg-violet-500/25"
            >
              <Sparkles className="h-4 w-4 text-violet-400" />
              Mở thư mục này trong Tool Đổi Tên
            </button>
          )}

          <button
            type="button"
            onClick={handleOpenFolder}
            className="inline-flex items-center gap-2 rounded-xl border border-slate-700 bg-slate-800 px-4 py-2.5 text-sm font-medium text-slate-200 transition hover:bg-slate-700"
          >
            <FolderOpen className="h-4 w-4 text-amber-400" />
            Mở thư mục trên máy
          </button>

          {hasAnyDownloaded && (
            <a
              href={getZipUrl(job.jobId)}
              className="inline-flex items-center gap-2 rounded-xl bg-emerald-600 px-4 py-2.5 text-sm font-semibold text-white shadow-lg shadow-emerald-600/20 transition hover:bg-emerald-500"
            >
              <Download className="h-4 w-4" />
              Tải xuống tất cả (.ZIP theo từng Folder)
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
              className={`shrink-0 rounded-xl border px-3.5 py-2 text-xs font-medium transition ${
                isActive
                  ? 'border-sky-500 bg-sky-500/20 text-sky-200'
                  : 'border-slate-800 bg-slate-950/60 text-slate-400 hover:border-slate-700 hover:text-slate-200'
              }`}
            >
              {tab.categoryName}{' '}
              <span className="ml-1 rounded-md bg-slate-800/90 px-1.5 py-0.5 text-[11px] text-slate-300">
                {tab.images.length}/{tab.total}
              </span>
            </button>
          );
        })}
      </div>

      {/* Active Tab Info + Individual Zip Download */}
      {activeTab && (
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl bg-slate-950/60 px-4 py-2.5 text-xs text-slate-300">
          <div>
            Đang xem tab:{' '}
            <strong className="text-slate-100">{activeTab.categoryName}</strong>{' '}
            <span className="text-slate-500">
              (Folder: {activeTab.folderName})
            </span>
          </div>
          {activeTab.images.length > 0 && (
            <a
              href={getZipUrl(job.jobId, activeTab.folderName)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-sky-500/40 bg-sky-500/15 px-3 py-1.5 font-medium text-sky-300 transition hover:bg-sky-500/25"
            >
              <Download className="h-3.5 w-3.5" />
              Tải riêng tab này (.ZIP)
            </a>
          )}
        </div>
      )}

      {/* Images Grid */}
      {activeTab && activeTab.images.length > 0 ? (
        <div className="grid grid-cols-2 gap-3.5 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5">
          {activeTab.images.map((img) => (
            <div
              key={`${activeTab.folderName}-${img.fileName}`}
              onClick={() => setLightboxImg(img)}
              className="group cursor-pointer overflow-hidden rounded-xl border border-slate-800 bg-slate-950 transition hover:border-sky-500/60"
            >
              <div className="relative aspect-[4/3] overflow-hidden bg-slate-900">
                <img
                  src={img.localUrl}
                  alt={img.description || img.fileName}
                  loading="lazy"
                  className="h-full w-full object-cover transition duration-300 group-hover:scale-105"
                />
                <div className="absolute right-2 top-2 rounded-md bg-slate-950/75 p-1 text-slate-200 opacity-0 transition group-hover:opacity-100">
                  <Maximize2 className="h-3.5 w-3.5" />
                </div>
              </div>
              <div className="p-2.5">
                <p
                  className="truncate text-xs font-medium text-slate-200"
                  title={img.description || img.fileName}
                >
                  {img.description || img.fileName}
                </p>
                <div className="mt-1 flex items-center justify-between text-[11px] text-slate-500">
                  <span className="truncate">{img.fileName}</span>
                  <span className="shrink-0">
                    {(img.sizeBytes / 1024).toFixed(1)} KB
                  </span>
                </div>
              </div>
            </div>
          ))}
        </div>
      ) : (
        <div className="rounded-xl border border-dashed border-slate-800 py-10 text-center text-sm text-slate-500">
          Chưa có ảnh nào được tải xong trong tab này...
        </div>
      )}

      {/* Lightbox Modal */}
      {lightboxImg && (
        <div
          onClick={() => setLightboxImg(null)}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 p-4 backdrop-blur-sm"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="relative max-h-[90vh] max-w-5xl overflow-hidden rounded-2xl border border-slate-700 bg-slate-900 p-3 shadow-2xl"
          >
            <button
              type="button"
              onClick={() => setLightboxImg(null)}
              className="absolute right-4 top-4 z-10 rounded-full bg-slate-950/80 p-2 text-slate-200 hover:bg-slate-800"
            >
              <X className="h-5 w-5" />
            </button>
            <img
              src={lightboxImg.localUrl}
              alt={lightboxImg.description || lightboxImg.fileName}
              className="max-h-[78vh] w-full rounded-xl object-contain"
            />
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2 px-2 text-xs text-slate-300">
              <span>{lightboxImg.description || lightboxImg.fileName}</span>
              <span className="text-slate-400">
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
