import React, { createContext, useContext, useState } from 'react';
import {
  Archive,
  CheckCircle2,
  FolderCheck,
  Loader2,
  RotateCcw,
  ShieldAlert,
} from 'lucide-react';
import { FOLDER_DUAL_ACTION_UI_CONFIG } from '../../config/folderDualActionUiConfig';
import { useActiveFolder } from '../../context/ActiveFolderContext';
import { FolderOutputMode } from '../../types';

const DualActionBarScopeContext = createContext<boolean>(true);

export const DualActionBarScope: React.FC<{
  active: boolean;
  children: React.ReactNode;
}> = ({ active, children }) => {
  const parentActive = useContext(DualActionBarScopeContext);
  return (
    <DualActionBarScopeContext.Provider value={parentActive && active}>
      {children}
    </DualActionBarScopeContext.Provider>
  );
};

export interface FolderDualActionBarProps {
  title?: string;
  subtitle?: string;
  targetRootPath?: string;
  actionSummary: string;
  zipDisabled?: boolean;
  inPlaceDisabled?: boolean;
  busyMode?: FolderOutputMode | null;
  lastSnapshotId?: string | null;
  lastStatusText?: string | null;
  onExportZip: () => void | Promise<void>;
  onApplyInPlace: () => void | Promise<void>;
  zipButtonLabel?: string;
  inPlaceButtonLabel?: string;
  className?: string;
}

export const FolderDualActionBar: React.FC<FolderDualActionBarProps> = ({
  title,
  subtitle,
  targetRootPath,
  actionSummary,
  zipDisabled = false,
  inPlaceDisabled = false,
  busyMode = null,
  lastSnapshotId = null,
  lastStatusText = null,
  onExportZip,
  onApplyInPlace,
  zipButtonLabel,
  inPlaceButtonLabel,
  className = '',
}) => {
  const isScopeActive = useContext(DualActionBarScopeContext);
  const ui = FOLDER_DUAL_ACTION_UI_CONFIG.dualBar;
  const modalUi = FOLDER_DUAL_ACTION_UI_CONFIG.confirmModal;
  const requireConfirm =
    FOLDER_DUAL_ACTION_UI_CONFIG.visibilityFlags.requireConfirmBeforeInPlace;

  const {
    activeRootFolderPath,
    pickNativeFolder,
    rollbackSnapshot,
    rollingBack,
  } = useActiveFolder();

  const [confirmOpen, setConfirmOpen] = useState(false);

  if (!isScopeActive) {
    return null;
  }

  const effectiveTarget = (targetRootPath || activeRootFolderPath || '').trim();
  const isBusy = busyMode !== null;

  const handleInPlaceClick = async () => {
    if (isBusy || inPlaceDisabled) return;
    if (!effectiveTarget) {
      await pickNativeFolder();
      return;
    }
    if (requireConfirm) {
      setConfirmOpen(true);
      return;
    }
    await onApplyInPlace();
  };

  const handleConfirmApply = async () => {
    setConfirmOpen(false);
    await onApplyInPlace();
  };

  return (
    <div
      data-folder-dual-action-bar="true"
      className={`rounded-3xl border border-slate-200/90 bg-slate-50/80 p-5 ${className}`}
    >
      <div className="mb-4 space-y-1">
        <h3 className="text-lg font-extrabold text-slate-900">
          {title || ui.sectionTitle}
        </h3>
        <p className="text-base text-slate-600">
          {subtitle || ui.sectionSubtitle}
        </p>
      </div>

      <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
        {/* Nút 1: Xuất file .ZIP */}
        <div className="flex flex-col justify-between gap-2.5 rounded-2xl border border-slate-200 bg-white p-4">
          <p className="text-[15px] text-slate-600">{ui.exportZipHint}</p>
          <button
            type="button"
            disabled={zipDisabled || isBusy}
            onClick={() => void onExportZip()}
            className="inline-flex min-h-[54px] w-full cursor-pointer items-center justify-center gap-2.5 rounded-2xl bg-[#2563EB] px-5 text-[17px] font-bold text-white shadow-sm transition hover:bg-[#1D4ED8] disabled:cursor-not-allowed disabled:opacity-50"
          >
            {busyMode === 'zip' ? (
              <Loader2 className="h-5 w-5 animate-spin" />
            ) : (
              <Archive className="h-5 w-5" />
            )}
            <span>
              {busyMode === 'zip'
                ? ui.exportZipBusyLabel
                : zipButtonLabel || ui.exportZipLabel}
            </span>
          </button>
        </div>

        {/* Nút 2: Áp dụng trực tiếp vào thư mục gốc */}
        <div className="flex flex-col justify-between gap-2.5 rounded-2xl border border-slate-200 bg-white p-4">
          <div className="space-y-1">
            <p className="text-[15px] text-slate-600">{ui.applyInPlaceHint}</p>
            {effectiveTarget ? (
              <p className="truncate font-mono text-xs font-semibold text-slate-700">
                Đích: {effectiveTarget}
              </p>
            ) : (
              <p className="text-sm font-semibold text-amber-700">
                {ui.noRootFolderWarning}
              </p>
            )}
          </div>
          <button
            type="button"
            disabled={inPlaceDisabled || isBusy}
            onClick={() => void handleInPlaceClick()}
            className="inline-flex min-h-[54px] w-full cursor-pointer items-center justify-center gap-2.5 rounded-2xl bg-[#0F172A] px-5 text-[17px] font-bold text-white shadow-sm transition hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {busyMode === 'inplace' ? (
              <Loader2 className="h-5 w-5 animate-spin" />
            ) : (
              <FolderCheck className="h-5 w-5" />
            )}
            <span>
              {busyMode === 'inplace'
                ? ui.applyInPlaceBusyLabel
                : inPlaceButtonLabel || ui.applyInPlaceLabel}
            </span>
          </button>
        </div>
      </div>

      {(lastStatusText || lastSnapshotId) && (
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-[15px] text-emerald-900">
          <div className="flex min-w-0 flex-1 items-center gap-2 font-semibold">
            <CheckCircle2 className="h-5 w-5 shrink-0 text-emerald-600" />
            <span className="truncate">{lastStatusText}</span>
          </div>
          {lastSnapshotId && (
            <button
              type="button"
              disabled={rollingBack}
              onClick={() => void rollbackSnapshot(lastSnapshotId)}
              className="inline-flex min-h-[42px] cursor-pointer items-center gap-1.5 rounded-xl border border-emerald-300 bg-white px-3.5 text-sm font-bold text-emerald-900 transition hover:bg-emerald-100 disabled:opacity-50"
            >
              {rollingBack ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <RotateCcw className="h-4 w-4" />
              )}
              <span>{ui.rollbackInlineButton}</span>
            </button>
          )}
        </div>
      )}

      {confirmOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 backdrop-blur-sm">
          <div className="w-full max-w-lg rounded-3xl border border-slate-200 bg-white p-6 shadow-2xl">
            <div className="flex items-start gap-3">
              <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-amber-50 text-amber-600">
                <ShieldAlert className="h-6 w-6" />
              </div>
              <div className="min-w-0 flex-1">
                <h4 className="text-xl font-extrabold text-slate-900">
                  {modalUi.title}
                </h4>
                <p className="mt-1.5 text-base text-slate-600">
                  {modalUi.description}
                </p>
              </div>
            </div>

            <div className="mt-4 space-y-2.5 rounded-2xl border border-slate-200 bg-slate-50 p-4 text-[15px]">
              <div>
                <div className="text-xs font-bold uppercase tracking-wider text-slate-500">
                  {modalUi.targetFolderLabel}
                </div>
                <div className="mt-0.5 break-all font-mono text-sm font-bold text-slate-900">
                  {effectiveTarget}
                </div>
              </div>
              <div>
                <div className="text-xs font-bold uppercase tracking-wider text-slate-500">
                  {modalUi.actionSummaryLabel}
                </div>
                <div className="mt-0.5 font-semibold text-slate-800">
                  {actionSummary}
                </div>
              </div>
              <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm font-medium text-emerald-900">
                {modalUi.safetyNotice}
              </div>
            </div>

            <div className="mt-5 flex flex-col-reverse gap-2.5 sm:flex-row sm:justify-end">
              <button
                type="button"
                onClick={() => setConfirmOpen(false)}
                className="inline-flex min-h-[52px] cursor-pointer items-center justify-center rounded-2xl border border-slate-300 bg-white px-5 text-base font-bold text-slate-700 hover:bg-slate-50"
              >
                {modalUi.cancelLabel}
              </button>
              <button
                type="button"
                onClick={() => void handleConfirmApply()}
                className="inline-flex min-h-[52px] cursor-pointer items-center justify-center rounded-2xl bg-[#0F172A] px-6 text-base font-bold text-white hover:bg-slate-800"
              >
                {modalUi.confirmLabel}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
