import React from 'react';
import { Clock, SlidersHorizontal, Sparkles } from 'lucide-react';
import { BENTO_UI_MASTER_CONFIG } from '../../config/bentoUiMasterConfig';
import type { PromptTimeSelectionMode } from '../../types';

interface FlowTimeOfDayQuickBarProps {
  value: PromptTimeSelectionMode;
  onChange: (nextMode: PromptTimeSelectionMode) => void;
  onOpenVisualStudio: () => void;
  disabled?: boolean;
  compactSummaryExtra?: string;
}

export const FlowTimeOfDayQuickBar: React.FC<FlowTimeOfDayQuickBarProps> = ({
  value,
  onChange,
  onOpenVisualStudio,
  disabled = false,
  compactSummaryExtra,
}) => {
  const ui = BENTO_UI_MASTER_CONFIG.modules.flow.promptStudio;
  const flags = BENTO_UI_MASTER_CONFIG.visibilityFlags;

  if (!flags.showPromptTimeQuickBar) {
    return null;
  }

  const visibleButtons = flags.showPerFolderTimeOption
    ? ui.timeOfDayButtons
    : ui.timeOfDayButtons.filter((b) => b.id !== 'per_folder');

  const activeMeta =
    ui.timeOfDayButtons.find((b) => b.id === value) || ui.timeOfDayButtons[0];

  return (
    <section
      data-testid="flow-time-of-day-quick-bar"
      className="bento-card border border-indigo-200/80 bg-gradient-to-br from-white via-indigo-50/40 to-amber-50/30 p-4 sm:p-5 space-y-3.5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-indigo-100 text-indigo-700">
            <Clock className="h-4 w-4" />
          </span>
          <h3 className="text-base sm:text-lg font-bold text-slate-900 truncate">
            {ui.sectionTitle}
          </h3>
        </div>
        <button
          type="button"
          data-testid="open-prompt-studio-btn"
          disabled={disabled}
          onClick={onOpenVisualStudio}
          className="inline-flex items-center gap-2 rounded-xl bg-indigo-600 px-3.5 py-2 text-sm font-bold text-white shadow-sm hover:bg-indigo-700 transition cursor-pointer disabled:opacity-50"
        >
          <SlidersHorizontal className="h-4 w-4 shrink-0" />
          <span>{ui.openVisualStudioButton}</span>
        </button>
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
        {visibleButtons.map((btn) => {
          const isActive = value === btn.id;
          return (
            <button
              key={btn.id}
              type="button"
              data-testid={`time-of-day-btn-${btn.id}`}
              aria-pressed={isActive}
              disabled={disabled}
              onClick={() => onChange(btn.id)}
              className={`flex flex-col items-start rounded-2xl border p-3 text-left transition cursor-pointer disabled:opacity-50 ${
                isActive
                  ? 'border-indigo-600 bg-indigo-600 text-white shadow-sm'
                  : 'border-slate-200 bg-white text-slate-800 hover:border-indigo-300 hover:bg-indigo-50/60'
              }`}
            >
              <span className="text-sm sm:text-base font-extrabold leading-tight">
                {btn.label}
              </span>
              <span
                className={`mt-1 text-xs leading-snug line-clamp-2 ${
                  isActive ? 'text-indigo-100' : 'text-slate-500'
                }`}
              >
                {btn.shortDesc}
              </span>
            </button>
          );
        })}
      </div>

      <div
        data-testid="time-of-day-summary-line"
        className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-xl border border-slate-200/80 bg-white/90 px-3.5 py-2 text-sm text-slate-700"
      >
        <Sparkles className="h-4 w-4 shrink-0 text-indigo-600" />
        <span className="font-semibold text-slate-600">
          {ui.activeSummaryPrefix}
        </span>
        <span className="font-bold text-slate-900">{ui.activeMatrixName}</span>
        <span className="text-slate-400">|</span>
        <span className="font-bold text-indigo-700">
          Thời gian: {activeMeta.label}
        </span>
        {compactSummaryExtra && (
          <>
            <span className="text-slate-400">|</span>
            <span className="text-slate-600">{compactSummaryExtra}</span>
          </>
        )}
      </div>
    </section>
  );
};
