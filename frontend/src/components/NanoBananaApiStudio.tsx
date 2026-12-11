import React, { useEffect, useMemo, useRef, useState } from 'react';
import { io } from 'socket.io-client';
import {
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  FolderClock,
  FolderOpen,
  FolderSearch,
  KeyRound,
  Loader2,
  Play,
  PlugZap,
  RotateCcw,
  Settings2,
  Sparkles,
  Square,
  Zap,
} from 'lucide-react';
import {
  checkNanoBananaQuota,
  exportGoogleFlowDual,
  getGeminiConfig,
  getNanoBananaState,
  getPromptTemplates,
  openImageToolsLocalFolder,
  scanNanoBananaFolders,
  startNanoBananaBatch,
  stopNanoBananaBatch,
} from '../services/api';
import { useActiveFolder } from '../context/ActiveFolderContext';
import { FolderDualActionBar } from './common/FolderDualActionBar';
import {
  BananaRoutingMode,
  DownloadedHotelSummary,
  FolderModelOverride,
  FolderOutputMode,
  FolderPromptMatrixEntry,
  GeminiConfigStatus,
  NanoBananaJobState,
  NanoBananaQuotaCheckResponse,
  PromptTemplateItem,
  PromptTimeSelectionMode,
  ScanStudioFoldersResponse,
  ScannedStudioFolder,
  SceneCategoryKey,
  StudioAspectRatio,
  StudioGenerationConfig,
  StudioLightingPreset,
  StudioOutputResolution,
  StudioSaveMode,
  ToastMessage,
} from '../types';
import {
  FALLBACK_PROMPT_TEMPLATES,
  PROMPT_LIBRARY_UPDATED_EVENT,
  applyMinimalistDeclutterToPrompt,
  dispatchPromptLibraryUpdated,
  readCachedPromptMatrix,
  readCachedPromptTemplates,
  resolvePromptFromMatrix,
  syncPromptAspectRatio,
} from '../utils/minimalistPrompts';
import { BENTO_UI_MASTER_CONFIG } from '../config/bentoUiMasterConfig';
import { stripEmojis } from './bento/BentoPrimitives';
import { FlowTimeOfDayQuickBar } from './flow/FlowTimeOfDayQuickBar';
import { PromptLibraryModal } from './PromptLibraryModal';

interface NanoBananaApiStudioProps {
  defaultFolderPath?: string;
  downloadedHotels: DownloadedHotelSummary[];
  onNotify: (type: ToastMessage['type'], text: string) => void;
  onSwitchToChromeTab: () => void;
  onDiskUpdated?: () => void;
}

const CONFIG_STORAGE_KEY = 'nano_banana_studio_config_v5_nano_banana_3';
const LEGACY_CONFIG_STORAGE_KEY = 'nano_banana_studio_config_v4_flat_bed_editable';
const PROMPTS_STORAGE_KEY = 'nano_banana_custom_prompts_v5_nano_banana_3';

const DEFAULT_CONFIG: StudioGenerationConfig = {
  aspectRatio: '16:9',
  syncAspectRatioToPrompt: true,
  minimalistDeclutter: true,
  outputResolution: '2K',
  thinkingLevel: 'medium',
  globalLightingPreset: 'default',
  timeOfDayMode: 'morning_sun',
  keepBathroomWarm3200k: true,
  jpegQuality: 95,
  concurrency: 2,
  delayBetweenRequestsMs: 500,
  temperature: 0.2,
};

const ASPECT_RATIO_OPTIONS: Array<{
  id: StudioAspectRatio;
  label: string;
  shortLabel: string;
}> = [
  { id: '16:9', label: 'Ngang 16:9 (Mặc định)', shortLabel: 'Khung ngang 16:9 (Mặc định)' },
  { id: '4:3', label: 'Ngang 4:3', shortLabel: 'Khung ngang 4:3' },
  { id: '3:2', label: 'Ngang 3:2', shortLabel: 'Khung ngang 3:2' },
  { id: '1:1', label: 'Vuông 1:1', shortLabel: 'Khung vuông 1:1' },
  { id: '9:16', label: 'Dọc 9:16', shortLabel: 'Khung dọc 9:16' },
  { id: '3:4', label: 'Dọc 3:4', shortLabel: 'Khung dọc 3:4' },
  { id: 'original', label: 'Giữ tỷ lệ gốc', shortLabel: 'Giữ tỷ lệ gốc' },
];

const RESOLUTION_OPTIONS: Array<{
  id: StudioOutputResolution;
  label: string;
  hint169: string;
}> = [
  { id: '1K', label: '1K (Nhanh)', hint169: '1920x1080' },
  { id: '2K', label: '2K (2560x1440 - Mặc định)', hint169: '2560x1440' },
  { id: '4K', label: '4K (Siêu nét)', hint169: '3840x2160' },
];

const LIGHTING_OPTIONS: Array<{ id: StudioLightingPreset; label: string }> = [
  { id: 'default', label: 'Mặc định theo từng phòng' },
  { id: 'morning_sun', label: 'Nắng sáng sớm' },
  { id: 'warm_sunset', label: 'Hoàng hôn ấm' },
  { id: 'blue_hour', label: 'Buổi tối Giờ xanh' },
  { id: 'spa_warm_3200k', label: 'Đèn vàng nhẹ 3200K' },
];

interface FolderUiRow extends ScannedStudioFolder {
  enabled: boolean;
  aspectRatioOverride: StudioAspectRatio | 'inherit';
  lightingPresetOverride: StudioLightingPreset | 'inherit';
  modelOverride: FolderModelOverride;
  promptText: string;
  expanded: boolean;
}

export const NanoBananaApiStudio: React.FC<NanoBananaApiStudioProps> = ({
  defaultFolderPath,
  downloadedHotels,
  onNotify,
  onSwitchToChromeTab,
  onDiskUpdated,
}) => {
  const hasManualPathRef = useRef(false);
  const { activeRootFolderPath, refreshFolderInfo, refreshSnapshots } =
    useActiveFolder();
  const [rootDirPath, setRootDirPath] = useState(
    activeRootFolderPath || defaultFolderPath || '',
  );
  const [dualBusy, setDualBusy] = useState<FolderOutputMode | null>(null);
  const [lastSnapshotId, setLastSnapshotId] = useState<string | null>(null);
  const [lastDualStatus, setLastDualStatus] = useState<string | null>(null);

  useEffect(() => {
    if (activeRootFolderPath && !hasManualPathRef.current) {
      setRootDirPath(activeRootFolderPath);
    }
  }, [activeRootFolderPath]);

  const [config, setConfig] = useState<StudioGenerationConfig>(() => {
    try {
      const saved =
        localStorage.getItem(CONFIG_STORAGE_KEY) ||
        localStorage.getItem(LEGACY_CONFIG_STORAGE_KEY);
      if (saved) {
        return { ...DEFAULT_CONFIG, ...JSON.parse(saved) };
      }
    } catch {
      // ignore
    }
    return DEFAULT_CONFIG;
  });

  const [promptTemplates, setPromptTemplates] = useState<PromptTemplateItem[]>(
    () => readCachedPromptTemplates() || FALLBACK_PROMPT_TEMPLATES,
  );
  const [promptMatrix, setPromptMatrix] = useState<FolderPromptMatrixEntry[] | null>(
    () => readCachedPromptMatrix(),
  );
  const [promptModalOpen, setPromptModalOpen] = useState(false);

  const handleSelectTimeOfDayMode = (
    nextMode: PromptTimeSelectionMode,
    matrixOverride?: FolderPromptMatrixEntry[] | null,
  ) => {
    setConfig((prev) => ({ ...prev, timeOfDayMode: nextMode }));
    const activeMatrix = matrixOverride ?? promptMatrix;
    setFolderRows((prev) =>
      prev.map((row) => {
        const effRatio =
          row.aspectRatioOverride === 'inherit'
            ? config.aspectRatio
            : row.aspectRatioOverride;
        const resolved = resolvePromptFromMatrix(
          row.relativePath || row.category,
          nextMode,
          effRatio,
          activeMatrix,
        );
        return {
          ...row,
          defaultPrompt: resolved.prompt,
          promptText: resolved.prompt,
        };
      }),
    );
  };

  const [customPromptsMap, setCustomPromptsMap] = useState<Record<string, string>>(
    () => {
      try {
        const raw = localStorage.getItem(PROMPTS_STORAGE_KEY);
        return raw ? JSON.parse(raw) : {};
      } catch {
        return {};
      }
    },
  );

  const [configExpanded, setConfigExpanded] = useState(false);
  const [geminiConfig, setGeminiConfig] = useState<GeminiConfigStatus | null>(
    null,
  );
  const [geminiConfigError, setGeminiConfigError] = useState<string | null>(
    null,
  );
  const [geminiApiKey, setGeminiApiKey] = useState('');

  const [quotaChecking, setQuotaChecking] = useState(false);
  const [quotaResult, setQuotaResult] =
    useState<NanoBananaQuotaCheckResponse | null>(null);

  const [scanningFolders, setScanningFolders] = useState(false);
  const [scanSummary, setScanSummary] =
    useState<ScanStudioFoldersResponse | null>(null);
  const [folderRows, setFolderRows] = useState<FolderUiRow[]>([]);

  const [routingMode, setRoutingMode] =
    useState<BananaRoutingMode>('banana_3_all');
  const [maxTokenBudgetText, setMaxTokenBudgetText] = useState('');
  const [saveMode, setSaveMode] = useState<StudioSaveMode>('in_place_backup');
  const [resumeSkipCompleted, setResumeSkipCompleted] = useState(true);

  const [jobState, setJobState] = useState<NanoBananaJobState | null>(null);
  const [startingBatch, setStartingBatch] = useState(false);

  useEffect(() => {
    try {
      localStorage.setItem(CONFIG_STORAGE_KEY, JSON.stringify(config));
    } catch {
      // ignore
    }
  }, [config]);

  useEffect(() => {
    try {
      localStorage.setItem(PROMPTS_STORAGE_KEY, JSON.stringify(customPromptsMap));
    } catch {
      // ignore
    }
  }, [customPromptsMap]);

  useEffect(() => {
    if (!hasManualPathRef.current && defaultFolderPath) {
      setRootDirPath(defaultFolderPath);
    }
  }, [defaultFolderPath]);

  const syncFolderRowsWithTemplates = (nextTemplates: PromptTemplateItem[]) => {
    setPromptTemplates(nextTemplates);
    setFolderRows((prev) =>
      prev.map((row) => {
        const matched = nextTemplates.find(
          (t) => t.group === 'room_preset' && t.id === row.category,
        );
        if (!matched) return row;
        const nextDefault = config.syncAspectRatioToPrompt
          ? syncPromptAspectRatio(matched.prompt, config.aspectRatio)
          : matched.prompt;
        const effRatio =
          row.aspectRatioOverride === 'inherit'
            ? config.aspectRatio
            : row.aspectRatioOverride;
        const prevEffectiveDefault = syncPromptAspectRatio(
          applyMinimalistDeclutterToPrompt(
            row.defaultPrompt,
            row.category,
            config.minimalistDeclutter,
          ),
          effRatio,
        );
        const hasLocalOverride = Boolean(customPromptsMap[row.category]);
        const isUsingDefault =
          !hasLocalOverride &&
          (row.promptText.trim() === prevEffectiveDefault.trim() ||
            row.promptText.trim() === row.defaultPrompt.trim());
        const nextRowPrompt = syncPromptAspectRatio(
          applyMinimalistDeclutterToPrompt(
            matched.prompt,
            row.category,
            config.minimalistDeclutter,
          ),
          effRatio,
        );
        return {
          ...row,
          defaultPrompt: nextDefault,
          promptText: isUsingDefault
            ? config.syncAspectRatioToPrompt
              ? nextRowPrompt
              : applyMinimalistDeclutterToPrompt(
                  matched.prompt,
                  row.category,
                  config.minimalistDeclutter,
                )
            : row.promptText,
        };
      }),
    );
  };

  useEffect(() => {
    getPromptTemplates()
      .then((res) => {
        if (Array.isArray(res?.templates) && res.templates.length > 0) {
          setPromptTemplates(res.templates);
          dispatchPromptLibraryUpdated(res.templates);
        }
      })
      .catch(() => undefined);

    const onLibraryUpdated = (ev: Event) => {
      const detail = (ev as CustomEvent<PromptTemplateItem[]>).detail;
      if (Array.isArray(detail) && detail.length > 0) {
        syncFolderRowsWithTemplates(detail);
      }
    };
    window.addEventListener(PROMPT_LIBRARY_UPDATED_EVENT, onLibraryUpdated);

    getGeminiConfig()
      .then((cfg) => {
        setGeminiConfig(cfg);
        setGeminiConfigError(null);
      })
      .catch((err) => {
        setGeminiConfigError(
          err instanceof Error
            ? err.message
            : 'Không kết nối được tới máy chủ Backend.',
        );
      });

    getNanoBananaState()
      .then(setJobState)
      .catch(() => undefined);

    const socket = io('/google-flow', {
      path: '/socket.io',
      transports: ['websocket', 'polling'],
    });
    socket.on('api-studio:sync', (s: NanoBananaJobState) => {
      if (s) setJobState(s);
    });
    socket.on('api-studio:state', (s: NanoBananaJobState) => {
      if (s) {
        setJobState(s);
        if (s.status === 'completed' || s.status === 'stopped') {
          onDiskUpdated?.();
        }
      }
    });
    return () => {
      window.removeEventListener(PROMPT_LIBRARY_UPDATED_EVENT, onLibraryUpdated);
      socket.disconnect();
    };
  }, []);

  // Tự đồng bộ Prompt khi đổi Tỷ lệ khung hình hoặc bật syncAspectRatioToPrompt
  useEffect(() => {
    if (!config.syncAspectRatioToPrompt) return;
    setFolderRows((prev) =>
      prev.map((row) => {
        const effRatio =
          row.aspectRatioOverride === 'inherit'
            ? config.aspectRatio
            : row.aspectRatioOverride;
        return {
          ...row,
          promptText: syncPromptAspectRatio(row.promptText, effRatio),
        };
      }),
    );
  }, [config.aspectRatio, config.syncAspectRatioToPrompt]);

  // Tự đồng bộ Chế độ Tối Giản vào Prompt các thư mục trong nhà
  useEffect(() => {
    setFolderRows((prev) =>
      prev.map((row) => ({
        ...row,
        promptText: applyMinimalistDeclutterToPrompt(
          row.promptText,
          row.category,
          config.minimalistDeclutter,
        ),
      })),
    );
  }, [config.minimalistDeclutter]);

  const isRunning = jobState?.status === 'running';

  const handleScanFolders = async (targetPath?: string) => {
    const dir = (targetPath ?? rootDirPath).trim();
    if (!dir) {
      onNotify('warning', 'Vui lòng nhập hoặc chọn đường dẫn thư mục ảnh.');
      return;
    }
    setScanningFolders(true);
    try {
      const res = await scanNanoBananaFolders({
        rootDirPath: dir,
        aspectRatio: config.aspectRatio,
        outputResolution: config.outputResolution,
        saveMode,
      });
      setScanSummary(res);
      setRootDirPath(res.rootDirPath);
      setFolderRows(
        res.folders.map((f) => {
          const savedCustom = customPromptsMap[f.category];
          const basePrompt = applyMinimalistDeclutterToPrompt(
            savedCustom || f.defaultPrompt,
            f.category,
            config.minimalistDeclutter,
          );
          const synced = config.syncAspectRatioToPrompt
            ? syncPromptAspectRatio(basePrompt, config.aspectRatio)
            : basePrompt;
          return {
            ...f,
            enabled: true,
            aspectRatioOverride: 'inherit',
            lightingPresetOverride: 'inherit',
            modelOverride: 'auto',
            promptText: synced,
            expanded: false,
          };
        }),
      );
      onNotify(
        'success',
        `Đã quét ${res.folders.length} thư mục (${res.totalImages} ảnh) trong "${res.rootFolderName}".`,
      );
    } catch (err) {
      onNotify(
        'error',
        err instanceof Error ? err.message : 'Không quét được thư mục ảnh.',
      );
    } finally {
      setScanningFolders(false);
    }
  };

  const handleCheckQuota = async () => {
    setQuotaChecking(true);
    try {
      const res = await checkNanoBananaQuota(geminiApiKey.trim() || undefined);
      setQuotaResult(res);
      if (res.freeTierBlocked) {
        onNotify(
          'warning',
          'Free Tier hiện khóa 0/0 RPM cho model tạo ảnh — cần bật Billing hoặc chuyển Tab 2 (Chrome 9222).',
        );
      } else if (res.banana21.ok || res.bananaPro.ok) {
        onNotify('success', 'Quota tạo ảnh Gemini Image / Nano Banana đã sẵn sàng!');
      } else {
        onNotify('error', res.warningMessage || 'Kiểm tra Quota thất bại.');
      }
    } catch (err) {
      onNotify(
        'error',
        err instanceof Error ? err.message : 'Không kiểm tra được Quota tạo ảnh.',
      );
    } finally {
      setQuotaChecking(false);
    }
  };

  const handleResetDefaultConfig = () => {
    setConfig(DEFAULT_CONFIG);
    setCustomPromptsMap({});
    setFolderRows((prev) =>
      prev.map((row) => ({
        ...row,
        aspectRatioOverride: 'inherit',
        lightingPresetOverride: 'inherit',
        modelOverride: 'auto',
        promptText: syncPromptAspectRatio(row.defaultPrompt, '16:9'),
      })),
    );
    onNotify('info', 'Đã khôi phục cấu hình & Prompt mặc định (16:9 • 2K).');
  };

  const handleStartBatch = async () => {
    if (!rootDirPath.trim()) {
      onNotify('warning', 'Vui lòng chọn thư mục gốc trước khi chạy.');
      return;
    }
    const enabledRows = folderRows.filter((r) => r.enabled);
    if (folderRows.length > 0 && enabledRows.length === 0) {
      onNotify('warning', 'Hãy chọn ít nhất 1 thư mục để xử lý.');
      return;
    }

    const parsedBudget = Number(maxTokenBudgetText.trim());
    const maxTokenBudget =
      maxTokenBudgetText.trim() && Number.isFinite(parsedBudget) && parsedBudget > 0
        ? Math.round(parsedBudget)
        : null;

    setStartingBatch(true);
    try {
      const state = await startNanoBananaBatch({
        rootDirPath: rootDirPath.trim(),
        config,
        routingMode,
        maxTokenBudget,
        saveMode,
        resumeSkipCompleted,
        geminiApiKey: geminiApiKey.trim() || undefined,
        folders: folderRows.map((r) => ({
          relativePath: r.relativePath,
          enabled: r.enabled,
          category: r.category,
          aspectRatioOverride: r.aspectRatioOverride,
          lightingPresetOverride: r.lightingPresetOverride,
          modelOverride: r.modelOverride,
          customPrompt: r.promptText,
        })),
      });
      setJobState(state);
      onNotify('success', 'Đã bắt đầu chạy Nano Banana 2K API Studio!');
    } catch (err) {
      onNotify(
        'error',
        err instanceof Error ? err.message : 'Không thể bắt đầu xử lý hàng loạt.',
      );
    } finally {
      setStartingBatch(false);
    }
  };

  const handleStopBatch = async () => {
    try {
      const state = await stopNanoBananaBatch();
      setJobState(state);
      onNotify('info', 'Đã gửi lệnh dừng an toàn.');
    } catch (err) {
      onNotify(
        'error',
        err instanceof Error ? err.message : 'Không dừng được tiến trình.',
      );
    }
  };

  const activeRatioMeta =
    ASPECT_RATIO_OPTIONS.find((x) => x.id === config.aspectRatio) ||
    ASPECT_RATIO_OPTIONS[0];

  const selectedImageTotal = useMemo(
    () =>
      folderRows
        .filter((r) => r.enabled)
        .reduce((sum, r) => sum + r.imageCount, 0),
    [folderRows],
  );

  const progressPercent = useMemo(() => {
    if (!jobState || jobState.total <= 0) return 0;
    return Math.min(100, Math.round((jobState.processed / jobState.total) * 100));
  }, [jobState]);

  return (
    <div className="space-y-5">
      <FlowTimeOfDayQuickBar
        value={config.timeOfDayMode || 'morning_sun'}
        onChange={(nextMode) => handleSelectTimeOfDayMode(nextMode)}
        onOpenVisualStudio={() => setPromptModalOpen(true)}
        disabled={isRunning}
      />
      {/* 1. KHUNG CHỈNH CẤU HÌNH TẠO ẢNH & PROMPT */}
      <section className="bento-card-compact">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <span className="inline-flex items-center gap-1.5 rounded-xl bg-amber-100 px-3 py-1 font-bold text-amber-900">
              Cấu hình mặc định:
            </span>
            <span className="rounded-xl border border-indigo-200 bg-indigo-50 px-3 py-1 font-semibold text-indigo-800">
              {activeRatioMeta.shortLabel}
            </span>
            <span
              className={`rounded-xl border px-3 py-1 font-semibold ${
                config.minimalistDeclutter
                  ? 'border-emerald-300 bg-emerald-50 text-emerald-800'
                  : 'border-slate-200 bg-slate-50 text-slate-600'
              }`}
            >
              {config.minimalistDeclutter
                ? 'Tối Giản: Xóa hoa/tranh/decor'
                : 'Giữ nguyên đồ vật gốc'}
            </span>
            <span className="rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-1 font-semibold text-emerald-800">
              Chất lượng {config.outputResolution}
              {config.aspectRatio === '16:9' && config.outputResolution === '2K'
                ? ' (2560x1440)'
                : ''}
            </span>
            <span className="rounded-xl border border-indigo-200 bg-indigo-50 px-3 py-1 font-semibold text-indigo-800">
              {BENTO_UI_MASTER_CONFIG.modules.flow.thinkingLevelLabel}:{' '}
              {BENTO_UI_MASTER_CONFIG.modules.flow.thinkingLevels[
                config.thinkingLevel || 'medium'
              ]}
            </span>
            <span className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-1 font-medium text-slate-700">
              {config.concurrency} luồng • JPG {config.jpegQuality}% • Temp{' '}
              {config.temperature}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {geminiConfig?.hasDefaultKey ? (
              <span className="inline-flex items-center gap-1 rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-1 text-xs font-semibold text-emerald-800">
                <KeyRound className="h-3.5 w-3.5" />
                Khóa .env: {geminiConfig.maskedKey}
              </span>
            ) : geminiConfigError ? (
              <span className="inline-flex items-center gap-1 rounded-xl border border-rose-200 bg-rose-50 px-3 py-1 text-xs font-medium text-rose-700">
                {geminiConfigError}
              </span>
            ) : null}

            <button
              type="button"
              disabled={isRunning}
              onClick={() => setPromptModalOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-xl border border-indigo-300 bg-indigo-50 px-3.5 py-2 text-sm font-bold text-indigo-800 hover:bg-indigo-100 cursor-pointer disabled:opacity-50"
            >
              <Settings2 className="h-4 w-4 text-indigo-600" />
              Quản lý Prompt
            </button>

            <button
              type="button"
              onClick={() => setConfigExpanded((p) => !p)}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-sm font-semibold text-slate-800 hover:bg-slate-50 cursor-pointer"
            >
              <Settings2 className="h-4 w-4 text-indigo-600" />
              Chỉnh cấu hình
              {configExpanded ? (
                <ChevronUp className="h-4 w-4" />
              ) : (
                <ChevronDown className="h-4 w-4" />
              )}
            </button>
          </div>
        </div>

        {configExpanded && (
          <div className="mt-4 space-y-4 border-t border-slate-100 pt-4 text-sm">
            {/* Công tắc Chế độ Tối Giản */}
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-200 bg-emerald-50/50 px-4 py-3">
              <label className="inline-flex cursor-pointer items-center gap-2.5 font-semibold text-emerald-950 select-none">
                <input
                  type="checkbox"
                  disabled={isRunning}
                  checked={config.minimalistDeclutter}
                  onChange={(e) =>
                    setConfig((prev) => ({
                      ...prev,
                      minimalistDeclutter: e.target.checked,
                    }))
                  }
                  className="h-5 w-5 rounded border-emerald-400 text-emerald-600"
                />
                <span>
                  Chế độ Tối Giản: Tự động xóa hoa, tranh treo tường &amp; đồ trang trí thừa
                </span>
              </label>
              <span
                className={`rounded-full px-2.5 py-0.5 text-xs font-bold ${
                  config.minimalistDeclutter
                    ? 'bg-emerald-600 text-white'
                    : 'bg-slate-200 text-slate-700'
                }`}
              >
                {config.minimalistDeclutter ? 'ĐANG BẬT' : 'ĐANG TẮT'}
              </span>
            </div>

            {/* Tỷ lệ khung hình */}
            <div>
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                <span className="font-bold text-slate-800">
                  Tỷ lệ khung hình đầu ra (Aspect Ratio)
                </span>
                <label className="inline-flex cursor-pointer items-center gap-2 text-sm font-medium text-indigo-700 select-none">
                  <input
                    type="checkbox"
                    checked={config.syncAspectRatioToPrompt}
                    onChange={(e) =>
                      setConfig((prev) => ({
                        ...prev,
                        syncAspectRatioToPrompt: e.target.checked,
                      }))
                    }
                    className="h-4 w-4 rounded border-slate-300 text-indigo-600"
                  />
                  Tự động đồng bộ tỷ lệ khung hình vào toàn bộ nội dung Prompt
                </label>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {ASPECT_RATIO_OPTIONS.map((opt) => {
                  const active = config.aspectRatio === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      disabled={isRunning}
                      onClick={() =>
                        setConfig((prev) => ({ ...prev, aspectRatio: opt.id }))
                      }
                      className={`rounded-lg border px-3 py-1.5 text-xs font-semibold transition cursor-pointer disabled:opacity-50 ${
                        active
                          ? 'border-indigo-600 bg-indigo-600 text-white shadow-xs'
                          : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100'
                      }`}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Độ phân giải + Ánh sáng */}
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
              <div>
                <span className="mb-2 block font-bold text-slate-800">
                  Độ phân giải đầu ra
                </span>
                <div className="flex flex-wrap gap-1.5">
                  {RESOLUTION_OPTIONS.map((resOpt) => {
                    const active = config.outputResolution === resOpt.id;
                    return (
                      <button
                        key={resOpt.id}
                        type="button"
                        disabled={isRunning}
                        onClick={() =>
                          setConfig((prev) => ({
                            ...prev,
                            outputResolution: resOpt.id,
                          }))
                        }
                        className={`rounded-lg border px-3 py-1.5 text-xs font-semibold transition cursor-pointer disabled:opacity-50 ${
                          active
                            ? 'border-emerald-600 bg-emerald-600 text-white shadow-xs'
                            : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100'
                        }`}
                      >
                        {resOpt.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div>
                <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                  <span className="font-bold text-slate-800">
                    Khung giờ ánh sáng áp dụng nhanh
                  </span>
                  <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] text-slate-600 select-none">
                    <input
                      type="checkbox"
                      checked={config.keepBathroomWarm3200k}
                      onChange={(e) =>
                        setConfig((prev) => ({
                          ...prev,
                          keepBathroomWarm3200k: e.target.checked,
                        }))
                      }
                      className="h-3.5 w-3.5 rounded border-slate-300 text-indigo-600"
                    />
                    Giữ nguyên đèn vàng nhẹ 3200K cho Bathroom
                  </label>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {LIGHTING_OPTIONS.map((l) => {
                    const active = config.globalLightingPreset === l.id;
                    return (
                      <button
                        key={l.id}
                        type="button"
                        disabled={isRunning}
                        onClick={() =>
                          setConfig((prev) => ({
                            ...prev,
                            globalLightingPreset: l.id,
                          }))
                        }
                        className={`rounded-lg border px-2.5 py-1.5 text-[11px] font-medium transition cursor-pointer disabled:opacity-50 ${
                          active
                            ? 'border-amber-500 bg-amber-100 text-amber-900 font-bold'
                            : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100'
                        }`}
                      >
                        {l.label}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>

            {/* Thông số kỹ thuật nâng cao */}
            <div className="grid grid-cols-1 gap-3 rounded-xl border border-slate-200 bg-slate-50 p-3 sm:grid-cols-2 lg:grid-cols-4">
              <label className="block">
                <span className="font-semibold text-slate-700">
                  Chất lượng JPG: {config.jpegQuality}%
                </span>
                <input
                  type="range"
                  min={80}
                  max={100}
                  value={config.jpegQuality}
                  disabled={isRunning}
                  onChange={(e) =>
                    setConfig((prev) => ({
                      ...prev,
                      jpegQuality: Number(e.target.value),
                    }))
                  }
                  className="mt-1.5 w-full accent-indigo-600"
                />
              </label>

              <label className="block">
                <span className="font-semibold text-slate-700">
                  Luồng song song: {config.concurrency}
                </span>
                <input
                  type="range"
                  min={1}
                  max={4}
                  value={config.concurrency}
                  disabled={isRunning}
                  onChange={(e) =>
                    setConfig((prev) => ({
                      ...prev,
                      concurrency: Number(e.target.value),
                    }))
                  }
                  className="mt-1.5 w-full accent-indigo-600"
                />
              </label>

              <label className="block">
                <span className="font-semibold text-slate-700">
                  Delay giữa các request (ms)
                </span>
                <input
                  type="number"
                  min={0}
                  max={5000}
                  step={100}
                  value={config.delayBetweenRequestsMs}
                  disabled={isRunning}
                  onChange={(e) =>
                    setConfig((prev) => ({
                      ...prev,
                      delayBetweenRequestsMs: Number(e.target.value),
                    }))
                  }
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs"
                />
              </label>

              <label className="block">
                <span className="font-semibold text-slate-700">
                  {BENTO_UI_MASTER_CONFIG.modules.flow.thinkingLevelLabel}
                </span>
                <select
                  value={config.thinkingLevel}
                  disabled={isRunning}
                  onChange={(e) =>
                    setConfig((prev) => ({
                      ...prev,
                      thinkingLevel: e.target.value as StudioGenerationConfig['thinkingLevel'],
                    }))
                  }
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs font-semibold"
                >
                  <option value="low">
                    {BENTO_UI_MASTER_CONFIG.modules.flow.thinkingLevels.low}
                  </option>
                  <option value="medium">
                    {BENTO_UI_MASTER_CONFIG.modules.flow.thinkingLevels.medium}
                  </option>
                  <option value="high">
                    {BENTO_UI_MASTER_CONFIG.modules.flow.thinkingLevels.high}
                  </option>
                </select>
              </label>

              <label className="block">
                <span className="font-semibold text-slate-700">
                  Temperature ({config.temperature})
                </span>
                <input
                  type="range"
                  min={0}
                  max={0.8}
                  step={0.05}
                  value={config.temperature}
                  disabled={isRunning}
                  onChange={(e) =>
                    setConfig((prev) => ({
                      ...prev,
                      temperature: Number(e.target.value),
                    }))
                  }
                  className="mt-1.5 w-full accent-indigo-600"
                />
              </label>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <input
                type="password"
                value={geminiApiKey}
                onChange={(e) => setGeminiApiKey(e.target.value)}
                placeholder="Gemini API Key tùy chỉnh (để trống dùng khóa mặc định trong backend/.env)"
                className="w-full max-w-md rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs"
              />
              <button
                type="button"
                disabled={isRunning}
                onClick={handleResetDefaultConfig}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100 cursor-pointer disabled:opacity-50"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                Khôi phục cấu hình &amp; Prompt mặc định (16:9 • 2K)
              </button>
            </div>
          </div>
        )}
      </section>

      {/* 2. QUÉT THƯ MỤC & TÙY CHỈNH CHI TIẾT TỪNG MỤC */}
      <section className="bento-card space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-4">
          <div>
            <h2 className="text-xl font-bold text-slate-900 sm:text-2xl">
              Nano Banana 2K API Batch Studio
            </h2>
            <p className="mt-1 text-base text-slate-500">
              Quét cây thư mục phòng đã phân loại từ Bước 2 và điều phối Token giữa Nano Banana 3 và Nano Banana 2.1.
            </p>
          </div>
          <button
            type="button"
            disabled={quotaChecking || isRunning}
            onClick={handleCheckQuota}
            className="inline-flex items-center gap-1.5 rounded-xl border border-indigo-200 bg-indigo-50 px-4 py-2 text-sm font-bold text-indigo-700 hover:bg-indigo-100 cursor-pointer disabled:opacity-50"
          >
            {quotaChecking ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <PlugZap className="h-4 w-4" />
            )}
            Kiểm tra Quota
          </button>
        </div>

        {quotaResult && (
          <div
            className={`rounded-2xl border p-4 text-sm space-y-2 ${
              quotaResult.freeTierBlocked
                ? 'border-rose-300 bg-rose-50 text-rose-800'
                : quotaResult.banana21.ok || quotaResult.bananaPro.ok
                  ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
                  : 'border-amber-200 bg-amber-50 text-amber-900'
            }`}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-3 font-semibold">
                {quotaResult.banana3 && (
                  <span>
                    Banana 3:{' '}
                    {quotaResult.banana3.ok
                      ? `OK (${quotaResult.banana3.model} • ${quotaResult.banana3.latencyMs}ms)`
                      : `Lỗi (${quotaResult.banana3.freeTierBlocked ? '0/0 RPM Free Tier' : 'Không khả dụng'})`}
                  </span>
                )}
                <span>
                  Banana 2.1:{' '}
                  {quotaResult.banana21.ok
                    ? `OK (${quotaResult.banana21.model} • ${quotaResult.banana21.latencyMs}ms)`
                    : `Lỗi (${quotaResult.banana21.freeTierBlocked ? '0/0 RPM Free Tier' : 'Không khả dụng'})`}
                </span>
                <span>
                  Banana Pro:{' '}
                  {quotaResult.bananaPro.ok
                    ? `OK (${quotaResult.bananaPro.model} • ${quotaResult.bananaPro.latencyMs}ms)`
                    : `Lỗi (${quotaResult.bananaPro.freeTierBlocked ? '0/0 RPM Free Tier' : 'Không khả dụng'})`}
                </span>
              </div>
              {quotaResult.freeTierBlocked && (
                <button
                  type="button"
                  onClick={onSwitchToChromeTab}
                  className="rounded-xl bg-slate-900 px-3.5 py-1.5 text-sm font-bold text-white hover:bg-slate-800 cursor-pointer"
                >
                  Chuyển sang Chrome Flow 9222
                </button>
              )}
            </div>
            {quotaResult.warningMessage && (
              <p className="flex items-start gap-1.5 leading-relaxed">
                <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
                <span>{quotaResult.warningMessage}</span>
              </p>
            )}
          </div>
        )}

        {/* Thanh nhập đường dẫn + Chọn nhanh */}
        <div className="flex flex-col gap-3 sm:flex-row">
          <input
            type="text"
            value={rootDirPath}
            disabled={isRunning}
            onChange={(e) => {
              hasManualPathRef.current = true;
              setRootDirPath(e.target.value);
            }}
            placeholder="Nhập đường dẫn thư mục đã phân loại (VD: C:\...\Ten_Khach_San)"
            className="bento-input flex-1 font-mono"
          />
          <button
            type="button"
            disabled={scanningFolders || isRunning || !rootDirPath.trim()}
            onClick={() => handleScanFolders()}
            className="bento-btn-dark shrink-0"
          >
            {scanningFolders ? (
              <Loader2 className="h-5 w-5 animate-spin" />
            ) : (
              <FolderSearch className="h-5 w-5" />
            )}
            Quét cấu trúc thư mục
          </button>
        </div>

        {downloadedHotels.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5 text-xs">
            <span className="inline-flex items-center gap-1 font-medium text-slate-500">
              <FolderClock className="h-3.5 w-3.5 text-amber-500" />
              Chọn nhanh:
            </span>
            {downloadedHotels.slice(0, 6).map((h) => (
              <button
                key={h.hotelFolder}
                type="button"
                disabled={isRunning || scanningFolders}
                onClick={() => {
                  hasManualPathRef.current = true;
                  setRootDirPath(h.outputPath);
                  void handleScanFolders(h.outputPath);
                }}
                className={`rounded-lg border px-2.5 py-1 text-[11px] font-medium transition cursor-pointer ${
                  rootDirPath === h.outputPath
                    ? 'border-indigo-500 bg-indigo-50 text-indigo-700 font-semibold'
                    : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100'
                }`}
              >
                {h.hotelFolder} ({h.imageCount})
              </button>
            ))}
          </div>
        )}

        {/* Bảng từng thư mục */}
        {folderRows.length > 0 && (
          <div className="space-y-2 rounded-xl border border-slate-200 bg-slate-50/70 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2 px-1 text-xs">
              <span className="font-bold text-slate-800">
                Đã nhận diện {folderRows.length} thư mục • Đang chọn{' '}
                {selectedImageTotal}/{scanSummary?.totalImages ?? 0} ảnh
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() =>
                    setFolderRows((prev) =>
                      prev.map((r) => ({ ...r, enabled: true })),
                    )
                  }
                  className="text-[11px] font-semibold text-indigo-600 hover:underline cursor-pointer"
                >
                  Chọn tất cả
                </button>
                <span className="text-slate-300">|</span>
                <button
                  type="button"
                  onClick={() =>
                    setFolderRows((prev) =>
                      prev.map((r) => ({ ...r, enabled: false })),
                    )
                  }
                  className="text-[11px] font-semibold text-slate-500 hover:underline cursor-pointer"
                >
                  Bỏ chọn
                </button>
              </div>
            </div>

            <div className="space-y-2 max-h-[430px] overflow-y-auto pr-1">
              {folderRows.map((row, idx) => (
                <div
                  key={row.relativePath}
                  className={`rounded-xl border bg-white p-3 transition ${
                    row.enabled
                      ? 'border-slate-200 shadow-2xs'
                      : 'border-slate-200/60 opacity-60'
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <input
                        type="checkbox"
                        checked={row.enabled}
                        disabled={isRunning}
                        onChange={(e) =>
                          setFolderRows((prev) =>
                            prev.map((r, i) =>
                              i === idx ? { ...r, enabled: e.target.checked } : r,
                            ),
                          )
                        }
                        className="h-4 w-4 rounded border-slate-300 text-indigo-600"
                      />
                      <button
                        type="button"
                        onClick={() =>
                          setFolderRows((prev) =>
                            prev.map((r, i) =>
                              i === idx ? { ...r, expanded: !r.expanded } : r,
                            ),
                          )
                        }
                        className="inline-flex items-center gap-1 text-left font-bold text-xs text-slate-900 hover:text-indigo-700 cursor-pointer"
                      >
                        {row.expanded ? (
                          <ChevronDown className="h-3.5 w-3.5" />
                        ) : (
                          <ChevronRight className="h-3.5 w-3.5" />
                        )}
                        <span className="font-mono">{row.displayName}</span>
                      </button>
                      <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-semibold text-slate-700">
                        {row.imageCount} ảnh
                      </span>
                      {row.alreadyCompletedCount > 0 && (
                        <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-semibold text-emerald-800">
                          Đã xong {row.alreadyCompletedCount}
                        </span>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                      <select
                        value={row.aspectRatioOverride}
                        disabled={isRunning}
                        onChange={(e) => {
                          const nextRatio = e.target.value as
                            | StudioAspectRatio
                            | 'inherit';
                          setFolderRows((prev) =>
                            prev.map((r, i) => {
                              if (i !== idx) return r;
                              const resolved =
                                nextRatio === 'inherit'
                                  ? config.aspectRatio
                                  : nextRatio;
                              return {
                                ...r,
                                aspectRatioOverride: nextRatio,
                                promptText: config.syncAspectRatioToPrompt
                                  ? syncPromptAspectRatio(r.promptText, resolved)
                                  : r.promptText,
                              };
                            }),
                          );
                        }}
                        className="rounded-lg border border-slate-200 bg-slate-50 px-2 py-1 text-[11px] font-medium"
                      >
                        <option value="inherit">
                          Theo cấu hình chung ({config.aspectRatio})
                        </option>
                        <option value="16:9">Ngang 16:9</option>
                        <option value="4:3">Ngang 4:3</option>
                        <option value="3:2">Ngang 3:2</option>
                        <option value="1:1">Vuông 1:1</option>
                        <option value="9:16">Dọc 9:16</option>
                        <option value="3:4">Dọc 3:4</option>
                        <option value="original">Giữ tỷ lệ gốc</option>
                      </select>

                      <select
                        value={row.lightingPresetOverride}
                        disabled={isRunning}
                        onChange={(e) => {
                          const nextLight = e.target.value as
                            | StudioLightingPreset
                            | 'inherit';
                          setFolderRows((prev) =>
                            prev.map((r, i) =>
                              i === idx
                                ? { ...r, lightingPresetOverride: nextLight }
                                : r,
                            ),
                          );
                        }}
                        className="rounded-lg border border-slate-200 bg-slate-50 px-2 py-1 text-[11px] font-medium"
                      >
                        <option value="inherit">Ánh sáng chung</option>
                        <option value="default">Mặc định phòng</option>
                        <option value="morning_sun">Nắng sớm</option>
                        <option value="warm_sunset">Hoàng hôn ấm</option>
                        <option value="blue_hour">Giờ xanh</option>
                        <option value="spa_warm_3200k">Spa 3200K</option>
                      </select>

                      <select
                        value={row.modelOverride}
                        disabled={isRunning}
                        onChange={(e) =>
                          setFolderRows((prev) =>
                            prev.map((r, i) =>
                              i === idx
                                ? {
                                    ...r,
                                    modelOverride: e.target
                                      .value as FolderModelOverride,
                                  }
                                : r,
                            ),
                          )
                        }
                        className="rounded-lg border border-indigo-200 bg-indigo-50 px-2 py-1 text-[11px] font-semibold text-indigo-800"
                      >
                        <option value="auto">
                          Tự động (
                          {row.recommendedSlot === 'banana_3'
                            ? 'Banana 3'
                            : row.recommendedSlot === 'banana_pro'
                              ? 'Pro'
                              : '2.1'}
                          )
                        </option>
                        <option value="banana_3">Nano Banana 3</option>
                        <option value="banana_2_1">Nano Banana 2.1</option>
                        <option value="banana_pro">
                          Nano Banana Pro (Ngừng 22/12)
                        </option>
                      </select>
                    </div>
                  </div>

                  {row.expanded && (
                    <div className="mt-2.5 space-y-1.5 border-t border-slate-100 pt-2.5">
                      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                        <span className="font-semibold text-slate-600">
                          Prompt tiếng Anh cho <code>{row.displayName}</code> (
                          {row.categoryLabelVi})
                        </span>
                        <div className="flex flex-wrap items-center gap-2">
                          <select
                            disabled={isRunning}
                            value=""
                            onChange={(e) => {
                              const tpl = promptTemplates.find(
                                (t) => t.id === e.target.value,
                              );
                              if (!tpl) return;
                              const eff =
                                row.aspectRatioOverride === 'inherit'
                                  ? config.aspectRatio
                                  : row.aspectRatioOverride;
                              const applied = config.syncAspectRatioToPrompt
                                ? syncPromptAspectRatio(
                                    applyMinimalistDeclutterToPrompt(
                                      tpl.prompt,
                                      row.category,
                                      config.minimalistDeclutter,
                                    ),
                                    eff,
                                  )
                                : applyMinimalistDeclutterToPrompt(
                                    tpl.prompt,
                                    row.category,
                                    config.minimalistDeclutter,
                                  );
                              setFolderRows((prev) =>
                                prev.map((r, i) =>
                                  i === idx ? { ...r, promptText: applied } : r,
                                ),
                              );
                              setCustomPromptsMap((prev) => ({
                                ...prev,
                                [row.category]: applied,
                              }));
                            }}
                            className="rounded border border-slate-300 bg-white px-2 py-0.5 text-[11px] font-medium text-slate-700"
                          >
                            <option value="">Áp mẫu từ Thư viện...</option>
                            {promptTemplates
                              .filter((t) => t.group !== 'lighting')
                              .map((t) => (
                                <option key={t.id} value={t.id}>
                                  {stripEmojis(t.labelVi)}
                                </option>
                              ))}
                          </select>
                          <button
                            type="button"
                            onClick={() => {
                              const resetText = config.syncAspectRatioToPrompt
                                ? syncPromptAspectRatio(
                                    row.defaultPrompt,
                                    row.aspectRatioOverride === 'inherit'
                                      ? config.aspectRatio
                                      : row.aspectRatioOverride,
                                  )
                                : row.defaultPrompt;
                              setFolderRows((prev) =>
                                prev.map((r, i) =>
                                  i === idx ? { ...r, promptText: resetText } : r,
                                ),
                              );
                              setCustomPromptsMap((prev) => {
                                const next = { ...prev };
                                delete next[row.category];
                                return next;
                              });
                            }}
                            className="text-indigo-600 hover:underline font-medium cursor-pointer"
                          >
                            Khôi phục Prompt gốc
                          </button>
                        </div>
                      </div>
                      <textarea
                        rows={4}
                        disabled={isRunning}
                        value={row.promptText}
                        onChange={(e) => {
                          const val = e.target.value;
                          setFolderRows((prev) =>
                            prev.map((r, i) =>
                              i === idx ? { ...r, promptText: val } : r,
                            ),
                          );
                          setCustomPromptsMap((prev) => ({
                            ...prev,
                            [row.category]: val,
                          }));
                        }}
                        className="w-full rounded-lg border border-slate-300 bg-slate-50 p-2.5 font-mono text-[11px] leading-relaxed text-slate-800 focus:border-indigo-500 focus:bg-white focus:outline-none"
                      />
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}
      </section>

      {/* 3. QUẢN LÝ NGÂN SÁCH TOKEN, CHẾ ĐỘ LƯU & TIẾN ĐỘ THỜI GIAN THỰC */}
      <section className="bento-card space-y-5">
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-3 text-sm">
          {/* Chế độ điều phối model */}
          <div className="space-y-1.5">
            <span className="font-bold text-slate-800 block">
              Điều phối Model &amp; Token
            </span>
            <select
              value={routingMode}
              disabled={isRunning}
              onChange={(e) => setRoutingMode(e.target.value as BananaRoutingMode)}
              className="bento-select"
            >
              <option value="banana_3_all">
                100% Nano Banana 3 (Mặc định khuyên dùng)
              </option>
              <option value="smart_hybrid">
                Tự động tối ưu Token (Banana 3 chính + 2.1 phụ)
              </option>
              <option value="eco_2_1">100% Nano Banana 2.1 (Tiết kiệm)</option>
              <option value="quality_pro">
                Nano Banana Pro (Ngừng hoạt động 22/12)
              </option>
            </select>
            {routingMode === 'quality_pro' && (
              <p className="rounded-lg border border-amber-300 bg-amber-50 px-2.5 py-1.5 text-xs font-semibold text-amber-900">
                {BENTO_UI_MASTER_CONFIG.modules.flow.modelDeprecatedWarning}
              </p>
            )}
          </div>

          {/* Trần ngân sách Token */}
          <div className="space-y-1.5">
            <span className="font-bold text-slate-800 block">
              Giới hạn Token tối đa cho phiên (tùy chọn)
            </span>
            <input
              type="number"
              min={0}
              step={10000}
              disabled={isRunning}
              value={maxTokenBudgetText}
              onChange={(e) => setMaxTokenBudgetText(e.target.value)}
              placeholder="VD: 300000 (để trống = không giới hạn)"
              className="w-full rounded-xl border border-slate-300 bg-slate-50 px-3 py-2 text-xs"
            />
          </div>

          {/* Chế độ lưu file + Resume */}
          <div className="space-y-1.5">
            <span className="font-bold text-slate-800 block">
              Chế độ lưu ảnh &amp; Checkpoint
            </span>
            <select
              value={saveMode}
              disabled={isRunning}
              onChange={(e) => setSaveMode(e.target.value as StudioSaveMode)}
              className="w-full rounded-xl border border-slate-300 bg-slate-50 px-3 py-2 text-xs font-medium text-slate-800"
            >
              <option value="in_place_backup">
                Lưu đè đúng thư mục gốc (tự sao lưu _raw_backup)
              </option>
              <option value="parallel_2k_flow">
                Xuất cây thư mục bản sao (_2K_Flow)
              </option>
            </select>
            <label className="inline-flex items-center gap-1.5 pt-1 text-[11px] font-medium text-slate-600 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={resumeSkipCompleted}
                disabled={isRunning}
                onChange={(e) => setResumeSkipCompleted(e.target.checked)}
                className="h-3.5 w-3.5 rounded border-slate-300 text-indigo-600"
              />
              Bỏ qua các ảnh đã tạo thành công cùng cấu hình trước đó (Resume)
            </label>
          </div>
        </div>

        {/* Nút hành động */}
        <div className="flex flex-wrap items-center gap-2.5 pt-1">
          {!isRunning ? (
            <button
              type="button"
              disabled={startingBatch || !rootDirPath.trim()}
              onClick={handleStartBatch}
              className="bento-btn-primary"
            >
              {startingBatch ? (
                <Loader2 className="h-5 w-5 animate-spin" />
              ) : (
                <Play className="h-5 w-5 fill-current" />
              )}
              Bắt đầu tạo ảnh ({config.aspectRatio} • {config.outputResolution})
            </button>
          ) : (
            <button
              type="button"
              onClick={handleStopBatch}
              className="inline-flex h-14 items-center gap-2 rounded-2xl bg-rose-600 px-6 text-base font-bold text-white shadow-sm hover:bg-rose-700 cursor-pointer"
            >
              <Square className="h-4 w-4 fill-current" />
              Dừng an toàn
            </button>
          )}

          {jobState?.outputRootDir && (
            <button
              type="button"
              onClick={() =>
                void openImageToolsLocalFolder(jobState.outputRootDir).catch((e) =>
                  onNotify('error', e instanceof Error ? e.message : 'Lỗi mở thư mục'),
                )
              }
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
            >
              <FolderOpen className="h-4 w-4 text-amber-500" />
              Mở thư mục đầu ra
            </button>
          )}
        </div>

        {/* Tiến độ + Bộ đếm Token + So sánh Before/After */}
        {jobState && jobState.status !== 'idle' && (
          <div className="space-y-4 rounded-xl border border-indigo-200 bg-indigo-50/40 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="font-bold text-indigo-950">{jobState.step}</span>
              <div className="flex flex-wrap items-center gap-2 font-semibold">
                <span className="rounded bg-white px-2 py-0.5 text-indigo-700 border border-indigo-200">
                  {jobState.processed}/{jobState.total} ảnh ({progressPercent}%)
                </span>
                <span className="rounded bg-emerald-100 px-2 py-0.5 text-emerald-800">
                  Xong: {jobState.succeeded}
                </span>
                {jobState.skipped > 0 && (
                  <span className="rounded bg-slate-200 px-2 py-0.5 text-slate-700">
                    {jobState.skipped} bỏ qua
                  </span>
                )}
                {jobState.failed > 0 && (
                  <span className="rounded bg-rose-100 px-2 py-0.5 text-rose-800">
                    Lỗi: {jobState.failed}
                  </span>
                )}
              </div>
            </div>

            <div className="h-2.5 w-full overflow-hidden rounded-full bg-indigo-100">
              <div
                className={`h-full transition-all duration-200 ${
                  jobState.status === 'completed'
                    ? 'bg-emerald-500'
                    : jobState.status === 'error'
                      ? 'bg-rose-500'
                      : 'bg-indigo-600'
                }`}
                style={{ width: `${progressPercent}%` }}
              />
            </div>

            {/* Bộ đếm Token & Model */}
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className="inline-flex items-center gap-1 rounded-lg bg-white border border-slate-200 px-2.5 py-1 font-bold text-slate-800">
                <Zap className="h-3.5 w-3.5 text-amber-500" />
                Tổng Token: {jobState.usedTokens.toLocaleString()}
                {jobState.maxTokenBudget
                  ? ` / ${jobState.maxTokenBudget.toLocaleString()}`
                  : ''}
              </span>
              <span className="inline-flex items-center gap-1 rounded-lg bg-white border border-slate-200 px-2.5 py-1 font-semibold text-indigo-700">
                <Sparkles className="h-3.5 w-3.5" />
                Banana 3 / Pro: {jobState.proCount} ảnh • Banana 2.1:{' '}
                {jobState.eco21Count} ảnh
              </span>
              {jobState.budgetDowngraded && (
                <span className="rounded-lg bg-amber-100 px-2.5 py-1 font-semibold text-amber-900">
                  Chạm 75% ngân sách -&gt; đã chuyển sang Banana 2.1
                </span>
              )}
            </div>

            {/* So sánh Trước / Sau */}
            {jobState.latestPreview && (
              <div className="rounded-xl border border-slate-200 bg-white p-3 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="font-bold text-slate-800">
                    Ảnh mới nhất: {jobState.latestPreview.folderPath}/
                    {jobState.latestPreview.fileName}
                  </span>
                  <span className="rounded-full bg-indigo-100 px-2.5 py-0.5 font-bold text-indigo-800">
                    {jobState.latestPreview.width}×{jobState.latestPreview.height}{' '}
                    • {jobState.latestPreview.aspectRatio} •{' '}
                    {jobState.latestPreview.modelUsed} (+
                    {jobState.latestPreview.tokensUsed.toLocaleString()} tok)
                  </span>
                </div>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div className="space-y-1">
                    <span className="text-[11px] font-semibold text-slate-500">
                      Ảnh gốc (Before)
                    </span>
                    <img
                      src={jobState.latestPreview.beforeUrl}
                      alt="Before"
                      className="h-44 w-full rounded-lg border border-slate-200 object-contain bg-slate-50"
                    />
                  </div>
                  <div className="space-y-1">
                    <span className="text-[11px] font-semibold text-emerald-700">
                      Sau Nano Banana 2K (After)
                    </span>
                    <img
                      src={jobState.latestPreview.afterUrl}
                      alt="After"
                      className="h-44 w-full rounded-lg border border-emerald-200 object-contain bg-slate-50"
                    />
                  </div>
                </div>
              </div>
            )}

            {/* Logs */}
            {jobState.logs.length > 0 && (
              <div className="max-h-36 overflow-y-auto rounded-lg border border-slate-200 bg-slate-900 p-2.5 font-mono text-[11px] text-slate-200 space-y-0.5">
                {jobState.logs.slice(0, 30).map((log, i) => (
                  <div
                    key={`${log.timestamp}_${i}`}
                    className={
                      log.level === 'error'
                        ? 'text-rose-400'
                        : log.level === 'warn'
                          ? 'text-amber-300'
                          : log.level === 'success'
                            ? 'text-emerald-300'
                            : 'text-slate-300'
                    }
                  >
                    [{log.timestamp}] {log.message}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </section>

      <FolderDualActionBar
        targetRootPath={activeRootFolderPath || rootDirPath}
        actionSummary="Xuất .ZIP bộ ảnh Nano Banana 2K hoặc ghi cập nhật trực tiếp ảnh 2K vào từng thư mục con của thư mục gốc"
        zipDisabled={!(jobState?.outputRootDir || rootDirPath.trim() || activeRootFolderPath)}
        inPlaceDisabled={!(jobState?.outputRootDir || rootDirPath.trim() || activeRootFolderPath)}
        busyMode={dualBusy}
        lastSnapshotId={lastSnapshotId}
        lastStatusText={lastDualStatus}
        onExportZip={async () => {
          const src = (
            jobState?.outputRootDir ||
            rootDirPath ||
            activeRootFolderPath
          ).trim();
          if (!src) return;
          setDualBusy('zip');
          try {
            const res = await exportGoogleFlowDual({
              mode: 'zip',
              sourceDir: src,
              targetRootFolderPath: activeRootFolderPath || rootDirPath || src,
            });
            if (res.mode === 'zip') {
              const msg = `Đã xuất file ${res.fileName}.`;
              setLastDualStatus(msg);
              onNotify('success', msg);
            }
          } catch (err) {
            onNotify(
              'error',
              err instanceof Error ? err.message : 'Lỗi xuất .ZIP Nano Banana.',
            );
          } finally {
            setDualBusy(null);
          }
        }}
        onApplyInPlace={async () => {
          const src = (
            jobState?.outputRootDir ||
            rootDirPath ||
            activeRootFolderPath
          ).trim();
          const target = (activeRootFolderPath || rootDirPath || src).trim();
          if (!src || !target) return;
          setDualBusy('inplace');
          try {
            const res = await exportGoogleFlowDual({
              mode: 'inplace',
              sourceDir: src,
              targetRootFolderPath: target,
              verify2k: config.outputResolution === '2K' || config.outputResolution === '4K',
              require16x9: config.aspectRatio === '16:9',
            });
            if (res.mode === 'inplace') {
              setLastSnapshotId(res.data.snapshotId);
              setLastDualStatus(res.data.message);
              onNotify('success', res.data.message);
              onDiskUpdated?.();
              await refreshFolderInfo();
              await refreshSnapshots();
            }
          } catch (err) {
            onNotify(
              'error',
              err instanceof Error
                ? err.message
                : 'Lỗi cập nhật ảnh 2K Nano Banana vào thư mục gốc.',
            );
          } finally {
            setDualBusy(null);
          }
        }}
      />

      <PromptLibraryModal
        open={promptModalOpen}
        initialTimeOfDay={
          config.timeOfDayMode && config.timeOfDayMode !== 'per_folder'
            ? config.timeOfDayMode
            : 'morning_sun'
        }
        onClose={() => setPromptModalOpen(false)}
        onNotify={onNotify}
        onMatrixUpdated={(entries) => {
          setPromptMatrix(entries);
          handleSelectTimeOfDayMode(config.timeOfDayMode || 'morning_sun', entries);
        }}
        onTemplatesChanged={syncFolderRowsWithTemplates}
      />
    </div>
  );
};
