import React, { useEffect, useState } from 'react';
import {
  CheckCircle2,
  ChevronDown,
  FolderOpen,
  History,
  Loader2,
  RotateCcw,
  ShieldCheck,
  X,
} from 'lucide-react';
import { FOLDER_DUAL_ACTION_UI_CONFIG } from '../../config/folderDualActionUiConfig';
import { useActiveFolder } from '../../context/ActiveFolderContext';
import { formatBytes, scanDataTransferItems } from '../../utils/folderScanner';

export const WorkspaceRootFolderBar: React.FC = () => {
  const ui = FOLDER_DUAL_ACTION_UI_CONFIG.rootBar;
  const flags = FOLDER_DUAL_ACTION_UI_CONFIG.visibilityFlags;

  const {
    activeRootFolderPath,
    folderInfo,
    inspectLoading,
    pickingNative,
    snapshots,
    rollingBack,
    setRootFolderPath,
    pickNativeFolder,
    tryResolveDroppedFolder,
    rollbackSnapshot,
    clearActiveFolder,
  } = useActiveFolder();

  const [pathInput, setPathInput] = useState(activeRootFolderPath);
  const [dragging, setDragging] = useState(false);
  const [showSnapshots, setShowSnapshots] = useState(false);

  useEffect(() => {
    setPathInput(activeRootFolderPath);
  }, [activeRootFolderPath]);

  if (!flags.showRootFolderBar) return null;

  const handleApplyPath = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pathInput.trim()) return;
    await setRootFolderPath(pathInput);
  };

  const handleDrop = async (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragging(false);
    if (!e.dataTransfer?.items || e.dataTransfer.items.length === 0) return;
    try {
      const scanned = await scanDataTransferItems(e.dataTransfer.items);
      if (scanned.files.length > 0) {
        await tryResolveDroppedFolder(scanned.rootFolderName, scanned.files);
      }
    } catch {
      // Bỏ qua lỗi khi đọc tệp kéo thả
    }
  };

  const latestSnapshot = snapshots[0];

  return (
    <section
      onDragOver={(e) => {
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={handleDrop}
      className={`mb-6 rounded-3xl border bg-white p-5 shadow-[0_2px_12px_rgba(15,23,42,0.03)] transition lg:p-6 ${
        dragging
          ? 'border-blue-500 bg-blue-50/40'
          : 'border-slate-200/80'
      }`}
    >
      <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
        <div className="min-w-0 flex-1 space-y-1.5">
          <div className="flex flex-wrap items-center gap-2.5">
            <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-2xl bg-[#0F172A] text-white">
              <FolderOpen className="h-4 w-4" />
            </span>
            <h2 className="text-lg font-extrabold tracking-tight text-slate-900 sm:text-xl">
              {ui.title}
            </h2>
            <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-200 bg-emerald-50 px-3 py-1 text-xs font-bold text-emerald-800">
              <ShieldCheck className="h-3.5 w-3.5" />
              {ui.autoBackupBadge}
            </span>
          </div>

          {folderInfo ? (
            <div className="flex flex-wrap items-center gap-2 pt-1 text-base">
              <span className="inline-flex items-center gap-1.5 rounded-xl border border-blue-200 bg-blue-50 px-3 py-1 font-bold text-blue-900">
                <CheckCircle2 className="h-4 w-4 shrink-0 text-blue-600" />
                {folderInfo.name}
              </span>
              {flags.showSubfolderCountBadge && (
                <span className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-1 text-sm font-semibold text-slate-700 tabular-nums">
                  {folderInfo.subfolderCount} {ui.subfoldersLabel}
                </span>
              )}
              <span className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-1 text-sm font-semibold text-slate-700 tabular-nums">
                {folderInfo.imageCount} {ui.imagesLabel}
              </span>
              {folderInfo.nonJpgImageCount > 0 && (
                <span className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-1 text-sm font-semibold text-amber-800 tabular-nums">
                  {folderInfo.nonJpgImageCount} {ui.nonJpgLabel}
                </span>
              )}
              <span className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-1 text-sm font-medium text-slate-600 tabular-nums">
                {formatBytes(folderInfo.totalSizeBytes)}
              </span>
            </div>
          ) : (
            <p className="text-base text-slate-600">
              {ui.subtitleEmpty} {ui.dropHint}.
            </p>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            disabled={pickingNative}
            onClick={() => void pickNativeFolder()}
            className="inline-flex min-h-[52px] cursor-pointer items-center justify-center gap-2 rounded-2xl bg-[#2563EB] px-5 text-[16px] font-bold text-white shadow-sm transition hover:bg-[#1D4ED8] disabled:cursor-not-allowed disabled:opacity-50"
          >
            {pickingNative ? (
              <Loader2 className="h-5 w-5 animate-spin" />
            ) : (
              <FolderOpen className="h-5 w-5" />
            )}
            <span>{pickingNative ? ui.pickingButtonLabel : ui.pickButtonLabel}</span>
          </button>

          {flags.showRollbackButton && latestSnapshot && (
            <div className="relative flex items-center">
              <button
                type="button"
                disabled={rollingBack}
                onClick={() => void rollbackSnapshot(latestSnapshot.snapshotId)}
                title={`${latestSnapshot.toolName} (${latestSnapshot.rootFolderName})`}
                className="inline-flex min-h-[52px] cursor-pointer items-center justify-center gap-2 rounded-2xl border border-slate-300 bg-white px-4 text-[15px] font-bold text-slate-800 transition hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {rollingBack ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <RotateCcw className="h-4 w-4 text-amber-600" />
                )}
                <span>{rollingBack ? ui.rollingBackLabel : ui.rollbackLatestLabel}</span>
              </button>
              {flags.showSnapshotHistoryDropdown && snapshots.length > 1 && (
                <button
                  type="button"
                  onClick={() => setShowSnapshots((p) => !p)}
                  aria-label={ui.snapshotsHistoryLabel}
                  className="ml-1.5 inline-flex min-h-[52px] cursor-pointer items-center justify-center rounded-2xl border border-slate-200 bg-slate-50 px-3 text-slate-700 hover:bg-slate-100"
                >
                  <ChevronDown className="h-4 w-4" />
                </button>
              )}
            </div>
          )}
        </div>
      </div>

      <form
        onSubmit={handleApplyPath}
        className="mt-4 flex flex-col gap-2.5 sm:flex-row sm:items-center"
      >
        <input
          type="text"
          value={pathInput}
          onChange={(e) => setPathInput(e.target.value)}
          placeholder={ui.pathInputPlaceholder}
          className="h-[52px] w-full min-w-0 flex-1 rounded-2xl border border-slate-200 bg-slate-50 px-4 text-base text-slate-900 placeholder:text-slate-400 focus:border-blue-500 focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-500/20"
        />
        <div className="flex shrink-0 items-center gap-2">
          <button
            type="submit"
            disabled={inspectLoading || !pathInput.trim()}
            className="inline-flex min-h-[52px] cursor-pointer items-center justify-center gap-2 rounded-2xl bg-[#0F172A] px-5 text-[16px] font-bold text-white transition hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {inspectLoading ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
            <span>{ui.applyPathButtonLabel}</span>
          </button>
          {activeRootFolderPath && (
            <button
              type="button"
              onClick={clearActiveFolder}
              className="inline-flex min-h-[52px] cursor-pointer items-center justify-center gap-1.5 rounded-2xl border border-slate-200 bg-white px-4 text-[15px] font-semibold text-slate-700 hover:bg-slate-50"
            >
              <X className="h-4 w-4" />
              <span>{ui.clearButtonLabel}</span>
            </button>
          )}
        </div>
      </form>

      {showSnapshots && snapshots.length > 0 && (
        <div className="mt-3 rounded-2xl border border-slate-200 bg-slate-50 p-3.5">
          <div className="mb-2 flex items-center gap-2 text-sm font-bold text-slate-700">
            <History className="h-4 w-4 text-blue-600" />
            <span>{ui.snapshotsHistoryLabel} ({snapshots.length})</span>
          </div>
          <div className="space-y-2">
            {snapshots.map((snap) => (
              <div
                key={snap.snapshotId}
                className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-sm"
              >
                <div className="min-w-0 flex-1">
                  <div className="truncate font-bold text-slate-900">
                    {snap.toolName} - {snap.rootFolderName}
                  </div>
                  <div className="truncate text-xs text-slate-500">
                    {new Date(snap.createdAt).toLocaleString('vi-VN')} • {snap.fileCount} tệp ({snap.linkMode})
                  </div>
                </div>
                <button
                  type="button"
                  disabled={rollingBack}
                  onClick={() => {
                    setShowSnapshots(false);
                    void rollbackSnapshot(snap.snapshotId);
                  }}
                  className="cursor-pointer rounded-xl border border-amber-200 bg-amber-50 px-3 py-1.5 text-xs font-bold text-amber-800 hover:bg-amber-100"
                >
                  Khôi phục điểm này
                </button>
              </div>
            ))}
          </div>
        </div>
      )}
    </section>
  );
};
