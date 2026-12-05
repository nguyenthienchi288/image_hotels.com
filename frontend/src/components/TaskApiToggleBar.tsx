import React from 'react';
import { Power, Settings2, Zap } from 'lucide-react';
import {
  AI_HUB_UI_CONFIG,
  AI_WORKFLOW_META_MAP,
} from '../config/aiHubUiConfig';
import { BENTO_UI_MASTER_CONFIG } from '../config/bentoUiMasterConfig';
import { useAiHub } from '../context/AiHubContext';
import { AiWorkflowKey } from '../types';

interface TaskApiToggleBarProps {
  workflowKey: AiWorkflowKey;
}

export const TaskApiToggleBar: React.FC<TaskApiToggleBarProps> = ({
  workflowKey,
}) => {
  const { status, mutating, toggleWorkflow, openDrawer } = useAiHub();

  if (!BENTO_UI_MASTER_CONFIG.visibilityFlags.showInlineApiBar) {
    return null;
  }

  const meta = AI_WORKFLOW_META_MAP[workflowKey];
  const copy = AI_HUB_UI_CONFIG.taskToggleBar;

  const masterOn = status?.masterEnabled ?? true;
  const wfEnabled = status?.workflowSwitches[workflowKey]?.enabled ?? true;
  const active = masterOn && wfEnabled;
  const tel = status?.telemetry;

  return (
    <div
      className={`flex flex-wrap items-center justify-between gap-2 rounded-xl border px-3 py-2 text-xs transition ${
        active
          ? 'border-blue-200/80 bg-blue-50/50 text-slate-800'
          : 'border-slate-200 bg-slate-50 text-slate-600'
      }`}
    >
      <div className="flex flex-wrap items-center gap-2 min-w-0">
        <button
          type="button"
          disabled={mutating || !status}
          onClick={() => void toggleWorkflow(workflowKey)}
          title={meta.description}
          className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-[11px] font-bold shadow-xs transition cursor-pointer disabled:opacity-50 ${
            active
              ? 'bg-blue-600 text-white hover:bg-blue-700'
              : wfEnabled && !masterOn
                ? 'bg-slate-600 text-white hover:bg-slate-700'
                : 'bg-slate-200 text-slate-700 hover:bg-slate-300'
          }`}
        >
          {active ? (
            <Zap className="h-3 w-3 shrink-0" />
          ) : (
            <Power className="h-3 w-3 shrink-0" />
          )}
          <span>{copy.prefixLabel}</span>
          <span>
            {!masterOn
              ? copy.masterOffBadge
              : wfEnabled
                ? copy.onBadge
                : copy.offBadge}
          </span>
        </button>

        <span className="text-[11px] text-slate-700 font-medium truncate">
          {active && tel
            ? `${tel.enabledKeys} Keys × ${tel.enabledModels} Models • Tải TB ${tel.avgLoadPct}%`
            : meta.shortTitle}
        </span>

        {AI_HUB_UI_CONFIG.visibilityFlags.showOfflineFallbackHintOnTaskBar && (
          <span className="hidden md:inline text-[11px] text-slate-500 truncate">
            • {copy.fallbackPrefix} {meta.offlineFallbackLabel}
          </span>
        )}
      </div>

      <button
        type="button"
        onClick={openDrawer}
        className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-100 cursor-pointer"
      >
        <Settings2 className="h-3 w-3 text-slate-500" />
        {copy.openDrawerButton}
      </button>
    </div>
  );
};
