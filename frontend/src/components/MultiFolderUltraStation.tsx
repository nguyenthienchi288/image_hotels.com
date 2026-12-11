import React, { useEffect, useMemo, useRef, useState } from 'react';
import { io } from 'socket.io-client';
import { TaskApiToggleBar } from './TaskApiToggleBar';
import {
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Download,
  ExternalLink,
  FolderClock,
  FolderOpen,
  FolderSearch,
  Link2,
  Loader2,
  Pin,
  Play,
  RotateCcw,
  Settings2,
  Square,
  Wand2,
} from 'lucide-react';
import {
  exportGoogleFlowDual,
  getActiveFlowUrl,
  getMultiStationState,
  getPromptTemplates,
  openImageToolsLocalFolder,
  openMultiStationUrl,
  saveMultiStationLinks,
  scanMultiStationFolders,
  startMultiStationRun,
  stopMultiStationRun,
} from '../services/api';
import { useActiveFolder } from '../context/ActiveFolderContext';
import { FolderDualActionBar } from './common/FolderDualActionBar';
import {
  BananaRoutingMode,
  DownloadedHotelSummary,
  FolderModelOverride,
  FolderOutputMode,
  FolderPromptMatrixEntry,
  MultiStationConfig,
  MultiStationRunMode,
  MultiStationScanResponse,
  MultiStationScannedFolder,
  MultiStationState,
  PromptTemplateItem,
  PromptTimeSelectionMode,
  SavedFolderLinkEntry,
  StudioAspectRatio,
  StudioLightingPreset,
  StudioOutputResolution,
  StudioSaveMode,
  ToastMessage,
} from '../types';
import {
  FALLBACK_PROMPT_TEMPLATES,
  PROMPT_LIBRARY_UPDATED_EVENT,
  PROMPT_PRESET_VERSION,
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

interface MultiFolderUltraStationProps {
  cdpUrl: string;
  targetTabId?: string;
  cdpConnected: boolean;
  defaultFolderPath?: string;
  downloadedHotels: DownloadedHotelSummary[];
  onNotify: (type: ToastMessage['type'], text: string) => void;
  onDiskUpdated?: () => void;
}

const CONFIG_STORAGE_KEY =
  'flow_ultra_multi_station_config_v5_nano_banana_3';
const LEGACY_CONFIG_STORAGE_KEY =
  'flow_ultra_multi_station_config_v4_flat_bed_editable';
const LINKS_STORAGE_PREFIX = 'flow_ultra_links_v5_nano_banana_3_';
const LEGACY_V3_LINKS_STORAGE_PREFIX = 'flow_ultra_links_v4_flat_bed_editable_';
const LEGACY_LINKS_STORAGE_PREFIX = 'flow_ultra_links_';

const DEFAULT_CONFIG: MultiStationConfig = {
  aspectRatio: '16:9',
  syncAspectRatioToPrompt: true,
  minimalistDeclutter: true,
  outputResolution: '2K',
  nativeResolution: '2K',
  thinkingLevel: 'medium',
  mergedOneStepDownload: true,
  globalLightingPreset: 'default',
  timeOfDayMode: 'morning_sun',
  keepBathroomWarm3200k: true,
  routingMode: 'banana_3_all',
  fallbackPolicy: 'auto_4k_then_1k',
  task2DownloadMode: 'wait_complete',
  delayMs: 2000,
  waitAfterTask1Sec: 25,
  jpegQuality: 95,
  safeWaitMode: true,
  maxWaitTimeoutSec: 180,
  retryOnGenError: true,
};

const ASPECT_RATIO_OPTIONS: Array<{
  id: StudioAspectRatio;
  label: string;
  shortLabel: string;
}> = [
  { id: '16:9', label: 'Ngang 16:9 (Mặc định)', shortLabel: 'Khung ngang 16:9' },
  { id: '4:3', label: 'Ngang 4:3', shortLabel: 'Khung ngang 4:3' },
  { id: '3:2', label: 'Ngang 3:2', shortLabel: 'Khung ngang 3:2' },
  { id: '1:1', label: 'Vuông 1:1', shortLabel: 'Khung vuông 1:1' },
  { id: '9:16', label: 'Dọc 9:16', shortLabel: 'Khung dọc 9:16' },
  { id: '3:4', label: 'Dọc 3:4', shortLabel: 'Khung dọc 3:4' },
  { id: 'original', label: 'Giữ tỷ lệ gốc', shortLabel: 'Giữ tỷ lệ gốc' },
];

const RESOLUTION_OPTIONS: Array<{ id: StudioOutputResolution; label: string }> = [
  { id: '1K', label: '1K (Nhanh)' },
  { id: '2K', label: '2K (2560x1440 - Mặc định)' },
  { id: '4K', label: '4K (Siêu nét)' },
];

const LIGHTING_OPTIONS: Array<{ id: StudioLightingPreset; label: string }> = [
  { id: 'default', label: 'Mặc định theo từng phòng' },
  { id: 'morning_sun', label: 'Nắng sáng sớm' },
  { id: 'warm_sunset', label: 'Hoàng hôn ấm' },
  { id: 'blue_hour', label: 'Buổi tối Giờ xanh' },
  { id: 'spa_warm_3200k', label: 'Đèn vàng nhẹ 3200K' },
];

interface FolderUiRow extends MultiStationScannedFolder {
  enabled: boolean;
  flowUrl: string;
  modelOverride: FolderModelOverride;
  aspectRatioOverride: StudioAspectRatio | 'inherit';
  lightingPresetOverride: StudioLightingPreset | 'inherit';
  promptText: string;
  expanded: boolean;
}

export const MultiFolderUltraStation: React.FC<MultiFolderUltraStationProps> = ({
  cdpUrl,
  targetTabId,
  cdpConnected,
  defaultFolderPath,
  downloadedHotels,
  onNotify,
  onDiskUpdated,
}) => {
  const hasManualPathRef = useRef(false);
  const { activeRootFolderPath, refreshFolderInfo, refreshSnapshots } =
    useActiveFolder();
  const [rootDirPath, setRootDirPath] = useState(
    activeRootFolderPath || defaultFolderPath || '',
  );
  const [configExpanded, setConfigExpanded] = useState(false);
  const [dualBusy, setDualBusy] = useState<FolderOutputMode | null>(null);
  const [lastSnapshotId, setLastSnapshotId] = useState<string | null>(null);
  const [lastDualStatus, setLastDualStatus] = useState<string | null>(null);

  useEffect(() => {
    if (activeRootFolderPath && !hasManualPathRef.current) {
      setRootDirPath(activeRootFolderPath);
    }
  }, [activeRootFolderPath]);

  const [config, setConfig] = useState<MultiStationConfig>(() => {
    try {
      const saved =
        localStorage.getItem(CONFIG_STORAGE_KEY) ||
        localStorage.getItem(LEGACY_CONFIG_STORAGE_KEY);
      if (saved) return { ...DEFAULT_CONFIG, ...JSON.parse(saved) };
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
    setConfig((p) => ({ ...p, timeOfDayMode: nextMode }));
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

  const [scanning, setScanning] = useState(false);
  const [scanSummary, setScanSummary] =
    useState<MultiStationScanResponse | null>(null);
  const [folderRows, setFolderRows] = useState<FolderUiRow[]>([]);

  const [capturingIdx, setCapturingIdx] = useState<number | null>(null);
  const [saveMode, setSaveMode] = useState<StudioSaveMode>('in_place_backup');
  const [resumeSkipCompleted, setResumeSkipCompleted] = useState(true);
  const [startingMode, setStartingMode] = useState<MultiStationRunMode | null>(
    null,
  );
  const [stationState, setStationState] = useState<MultiStationState | null>(
    null,
  );

  useEffect(() => {
    try {
      localStorage.setItem(CONFIG_STORAGE_KEY, JSON.stringify(config));
    } catch {
      // ignore
    }
  }, [config]);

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
        const isUsingDefault =
          row.promptText.trim() === prevEffectiveDefault.trim() ||
          row.promptText.trim() === row.defaultPrompt.trim();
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

    getMultiStationState()
      .then(setStationState)
      .catch(() => undefined);

    const socket = io('/google-flow', {
      path: '/socket.io',
      transports: ['websocket', 'polling'],
    });
    socket.on('multi-station:sync', (s: MultiStationState) => {
      if (s) setStationState(s);
    });
    socket.on('multi-station:state', (s: MultiStationState) => {
      if (s) {
        setStationState(s);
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

  // Tự đồng bộ 2 chiều vào Prompt khi đổi tỷ lệ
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

  // Tự đồng bộ Chế độ Tối Giản vào Prompt các phòng trong nhà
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

  const isRunning = stationState?.status === 'running';

  const persistLinks = async (dir: string, rows: FolderUiRow[]) => {
    if (!dir) return;
    const payload: Record<string, SavedFolderLinkEntry> = {};
    for (const r of rows) {
      payload[r.relativePath] = {
        flowUrl: r.flowUrl.trim(),
        modelOverride: r.modelOverride,
        aspectRatioOverride: r.aspectRatioOverride,
        lightingPresetOverride: r.lightingPresetOverride,
        customPrompt: r.promptText,
        promptVersion: PROMPT_PRESET_VERSION,
      };
    }
    try {
      localStorage.setItem(LINKS_STORAGE_PREFIX + dir, JSON.stringify(payload));
    } catch {
      // ignore
    }
    await saveMultiStationLinks(dir, payload).catch(() => undefined);
  };

  const handleScan = async (targetPath?: string) => {
    const dir = (targetPath ?? rootDirPath).trim();
    if (!dir) {
      onNotify('warning', 'Vui lòng nhập hoặc chọn đường dẫn thư mục dự án.');
      return;
    }
    setScanning(true);
    try {
      const res = await scanMultiStationFolders({
        rootDirPath: dir,
        cdpUrl,
        targetTabId,
        aspectRatio: config.aspectRatio,
        outputResolution: config.outputResolution,
        saveMode,
      });
      setScanSummary(res);
      setRootDirPath(res.rootDirPath);

      let localSaved: Record<string, SavedFolderLinkEntry> = {};
      let legacyV3Links: Record<string, SavedFolderLinkEntry> = {};
      let legacyLinks: Record<string, SavedFolderLinkEntry> = {};
      try {
        const raw = localStorage.getItem(LINKS_STORAGE_PREFIX + res.rootDirPath);
        if (raw) localSaved = JSON.parse(raw);
        const v3Raw = localStorage.getItem(
          LEGACY_V3_LINKS_STORAGE_PREFIX + res.rootDirPath,
        );
        if (v3Raw) legacyV3Links = JSON.parse(v3Raw);
        const legacyRaw = localStorage.getItem(
          LEGACY_LINKS_STORAGE_PREFIX + res.rootDirPath,
        );
        if (legacyRaw) legacyLinks = JSON.parse(legacyRaw);
      } catch {
        // ignore
      }

      setFolderRows(
        res.folders.map((f) => {
          const cached = localSaved[f.relativePath] || {};
          const v3 = legacyV3Links[f.relativePath] || {};
          const legacy = legacyLinks[f.relativePath] || {};
          const flowUrl =
            f.savedFlowUrl || cached.flowUrl || v3.flowUrl || legacy.flowUrl || '';
          const ratioOvr =
            f.savedAspectRatioOverride ||
            cached.aspectRatioOverride ||
            v3.aspectRatioOverride ||
            legacy.aspectRatioOverride ||
            'inherit';
          const resolvedRatio =
            ratioOvr === 'inherit' ? config.aspectRatio : ratioOvr;
          // Chỉ dùng customPrompt nếu đúng phiên bản v4_flat_bed_editable; bản cũ nạp f.defaultPrompt mới (Bedroom 0 nhăn / 0 gợn sóng)
          const cachedCurrentPrompt =
            cached.promptVersion === PROMPT_PRESET_VERSION
              ? cached.customPrompt
              : undefined;
          const basePrompt =
            f.savedCustomPrompt || cachedCurrentPrompt || f.defaultPrompt;
          const withMinimalist = applyMinimalistDeclutterToPrompt(
            basePrompt,
            f.category,
            config.minimalistDeclutter,
          );

          return {
            ...f,
            enabled: true,
            flowUrl,
            modelOverride:
              f.savedModelOverride ||
              cached.modelOverride ||
              v3.modelOverride ||
              legacy.modelOverride ||
              'auto',
            aspectRatioOverride: ratioOvr,
            lightingPresetOverride:
              f.savedLightingOverride ||
              cached.lightingPresetOverride ||
              v3.lightingPresetOverride ||
              legacy.lightingPresetOverride ||
              'inherit',
            promptText: config.syncAspectRatioToPrompt
              ? syncPromptAspectRatio(withMinimalist, resolvedRatio)
              : withMinimalist,
            expanded: false,
          };
        }),
      );
      onNotify(
        'success',
        `Đã quét ${res.folders.length} thư mục (${res.totalImages} ảnh)${res.cdpLibraryScanned ? ' & dò cột Thư viện Chrome' : ''}.`,
      );
    } catch (err) {
      onNotify(
        'error',
        err instanceof Error ? err.message : 'Không quét được thư mục dự án.',
      );
    } finally {
      setScanning(false);
    }
  };

  const handleCaptureActiveUrl = async (idx: number) => {
    setCapturingIdx(idx);
    try {
      const res = await getActiveFlowUrl(cdpUrl, targetTabId);
      const nextRows = folderRows.map((r, i) =>
        i === idx ? { ...r, flowUrl: res.url } : r,
      );
      setFolderRows(nextRows);
      if (scanSummary?.rootDirPath || rootDirPath.trim()) {
        await persistLinks(
          scanSummary?.rootDirPath || rootDirPath.trim(),
          nextRows,
        );
      }
      onNotify(
        'success',
        `Đã gán link đang mở trên Chrome vào "${folderRows[idx].displayName}"!`,
      );
    } catch (err) {
      onNotify(
        'error',
        err instanceof Error
          ? err.message
          : 'Không đọc được URL tab Chrome đang mở.',
      );
    } finally {
      setCapturingIdx(null);
    }
  };

  const handleTestOpenUrl = async (url: string) => {
    const clean = url.trim();
    if (!clean) return;
    try {
      await openMultiStationUrl({ cdpUrl, targetTabId, url: clean });
      onNotify('success', 'Đã chuyển tab Chrome 9222 tới link thư mục!');
    } catch (err) {
      onNotify(
        'error',
        err instanceof Error ? err.message : 'Không mở được link trên Chrome.',
      );
    }
  };

  const handleStart = async (runMode: MultiStationRunMode) => {
    const dir = (scanSummary?.rootDirPath || rootDirPath).trim();
    if (!dir) {
      onNotify('warning', 'Vui lòng chọn & quét thư mục dự án trước.');
      return;
    }
    const enabled = folderRows.filter((r) => r.enabled);
    if (enabled.length === 0) {
      onNotify('warning', 'Hãy chọn ít nhất 1 thư mục để chạy.');
      return;
    }

    setStartingMode(runMode);
    try {
      await persistLinks(dir, folderRows);
      const st = await startMultiStationRun({
        rootDirPath: dir,
        cdpUrl,
        targetTabId,
        runMode,
        saveMode,
        resumeSkipCompleted,
        config,
        folders: folderRows.map((r) => ({
          relativePath: r.relativePath,
          displayName: r.displayName,
          enabled: r.enabled,
          category: r.category,
          flowUrl: r.flowUrl.trim() || undefined,
          modelOverride: r.modelOverride,
          aspectRatioOverride: r.aspectRatioOverride,
          lightingPresetOverride: r.lightingPresetOverride,
          customPrompt: r.promptText,
        })),
      });
      setStationState(st);
      onNotify('success', 'Đã khởi chạy Trạm Tự Động Hóa Đa Thư Mục ULTRA!');
    } catch (err) {
      onNotify(
        'error',
        err instanceof Error
          ? err.message
          : 'Không khởi chạy được Trạm Đa Thư Mục.',
      );
    } finally {
      setStartingMode(null);
    }
  };

  const handleStop = async () => {
    try {
      const st = await stopMultiStationRun();
      setStationState(st);
      onNotify('info', 'Đã gửi lệnh dừng an toàn.');
    } catch (err) {
      onNotify(
        'error',
        err instanceof Error ? err.message : 'Không dừng được tiến trình.',
      );
    }
  };

  const handleResetDefaults = () => {
    setConfig(DEFAULT_CONFIG);
    setFolderRows((prev) =>
      prev.map((row) => ({
        ...row,
        modelOverride: 'auto',
        aspectRatioOverride: 'inherit',
        lightingPresetOverride: 'inherit',
        promptText: syncPromptAspectRatio(row.defaultPrompt, '16:9'),
      })),
    );
    onNotify('info', 'Đã khôi phục cấu hình mặc định (16:9 • 2K • Smart Hybrid).');
  };

  const activeRatioMeta =
    ASPECT_RATIO_OPTIONS.find((x) => x.id === config.aspectRatio) ||
    ASPECT_RATIO_OPTIONS[0];

  const directLinkCount = useMemo(
    () => folderRows.filter((r) => r.enabled && r.flowUrl.trim()).length,
    [folderRows],
  );
  const enabledCount = useMemo(
    () => folderRows.filter((r) => r.enabled).length,
    [folderRows],
  );

  return (
    <div className="space-y-5">
      <TaskApiToggleBar workflowKey="step3_flow_smart_match" />
      <FlowTimeOfDayQuickBar
        value={config.timeOfDayMode || 'morning_sun'}
        onChange={(nextMode) => handleSelectTimeOfDayMode(nextMode)}
        onOpenVisualStudio={() => setPromptModalOpen(true)}
        disabled={isRunning}
      />
      {/* 1. CẤU HÌNH TẠO ẢNH & PROMPT MẶC ĐỊNH */}
      <section className="bento-card-compact">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <span className="rounded-xl bg-indigo-100 px-3 py-1 font-bold text-indigo-900">
              {activeRatioMeta.shortLabel} • Chất lượng {config.outputResolution}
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
              {config.routingMode === 'banana_3_all'
                ? '100% Nano Banana 3'
                : config.routingMode === 'smart_hybrid'
                  ? 'Smart Hybrid (Banana 3 phòng chính + 2.1 phụ)'
                  : config.routingMode === 'quality_pro'
                    ? 'Nano Banana Pro (Ngừng 22/12)'
                    : config.routingMode === 'eco_2_lite'
                      ? '100% Nano Banana 2 Lite'
                      : '100% Nano Banana 2.1'}
            </span>
            <span className="rounded-xl border border-indigo-200 bg-indigo-50 px-3 py-1 font-semibold text-indigo-800">
              {config.nativeResolution || '2K'} •{' '}
              {BENTO_UI_MASTER_CONFIG.modules.flow.thinkingLevelLabel}:{' '}
              {BENTO_UI_MASTER_CONFIG.modules.flow.thinkingLevels[
                config.thinkingLevel || 'medium'
              ]}
            </span>
            {config.mergedOneStepDownload && (
              <span className="rounded-xl border border-emerald-300 bg-emerald-50 px-3 py-1 font-semibold text-emerald-800">
                {BENTO_UI_MASTER_CONFIG.modules.flow.mergedOneStepLabel}
              </span>
            )}
            <span
              className={`rounded-xl border px-3 py-1 font-semibold ${
                config.safeWaitMode
                  ? 'border-emerald-300 bg-emerald-50 text-emerald-800'
                  : 'border-slate-200 bg-slate-50 text-slate-600'
              }`}
            >
              {config.safeWaitMode
                ? `An toàn: Đợi 100% (${config.maxWaitTimeoutSec}s)`
                : `Liên hoàn nhanh (${config.delayMs}ms)`}
            </span>
            <span className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-1 font-medium text-slate-600">
              Đợi sau Task 1: {config.waitAfterTask1Sec}s
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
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
                    setConfig((p) => ({
                      ...p,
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

            <div>
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                <span className="font-bold text-slate-800">
                  Tỷ lệ khung hình đồng bộ 2 chiều (Prompt + Toolbar Google Flow)
                </span>
                <label className="inline-flex cursor-pointer items-center gap-2 font-medium text-indigo-700 select-none">
                  <input
                    type="checkbox"
                    checked={config.syncAspectRatioToPrompt}
                    onChange={(e) =>
                      setConfig((p) => ({
                        ...p,
                        syncAspectRatioToPrompt: e.target.checked,
                      }))
                    }
                    className="h-4 w-4 rounded border-slate-300 text-indigo-600"
                  />
                  Tự động đồng bộ câu chữ tỷ lệ vào toàn bộ 13 Prompt
                </label>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {ASPECT_RATIO_OPTIONS.map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    disabled={isRunning}
                    onClick={() =>
                      setConfig((p) => ({ ...p, aspectRatio: opt.id }))
                    }
                    className={`rounded-lg border px-3 py-1.5 text-xs font-semibold transition cursor-pointer ${
                      config.aspectRatio === opt.id
                        ? 'border-indigo-600 bg-indigo-600 text-white'
                        : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
              <div>
                <span className="mb-2 block font-bold text-slate-800">
                  {BENTO_UI_MASTER_CONFIG.modules.flow.nativeResolutionLabel} &amp; Tải Task 2
                </span>
                <div className="flex flex-wrap gap-1.5">
                  {(['2K', '1K'] as const).map((nativeRes) => (
                    <button
                      key={nativeRes}
                      type="button"
                      disabled={isRunning}
                      onClick={() =>
                        setConfig((p) => ({
                          ...p,
                          nativeResolution: nativeRes,
                          outputResolution: nativeRes,
                        }))
                      }
                      className={`rounded-lg border px-3 py-1.5 text-xs font-semibold transition cursor-pointer ${
                        config.nativeResolution === nativeRes
                          ? 'border-indigo-600 bg-indigo-600 text-white'
                          : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100'
                      }`}
                    >
                      {nativeRes === '2K'
                        ? BENTO_UI_MASTER_CONFIG.modules.flow.nativeResolution2K
                        : BENTO_UI_MASTER_CONFIG.modules.flow.nativeResolution1K}
                    </button>
                  ))}
                  {RESOLUTION_OPTIONS.filter((opt) => opt.id === '4K').map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      disabled={isRunning}
                      onClick={() =>
                        setConfig((p) => ({ ...p, outputResolution: opt.id }))
                      }
                      className={`rounded-lg border px-3 py-1.5 text-xs font-semibold transition cursor-pointer ${
                        config.outputResolution === opt.id
                          ? 'border-emerald-600 bg-emerald-600 text-white'
                          : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>

                <div className="mt-3 space-y-1.5">
                  <span className="block font-bold text-slate-800">
                    {BENTO_UI_MASTER_CONFIG.modules.flow.thinkingLevelLabel}
                  </span>
                  <div className="flex flex-wrap gap-1.5">
                    {(['low', 'medium', 'high'] as const).map((lvl) => (
                      <button
                        key={lvl}
                        type="button"
                        disabled={isRunning}
                        onClick={() =>
                          setConfig((p) => ({ ...p, thinkingLevel: lvl }))
                        }
                        className={`rounded-lg border px-3 py-1.5 text-xs font-semibold transition cursor-pointer ${
                          config.thinkingLevel === lvl
                            ? 'border-indigo-600 bg-indigo-600 text-white'
                            : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100'
                        }`}
                      >
                        {BENTO_UI_MASTER_CONFIG.modules.flow.thinkingLevels[lvl]}
                      </button>
                    ))}
                  </div>
                </div>

                <label className="mt-3 flex cursor-pointer items-start gap-2 rounded-xl border border-emerald-200 bg-emerald-50/70 p-2.5 text-xs select-none">
                  <input
                    type="checkbox"
                    disabled={isRunning}
                    checked={config.mergedOneStepDownload}
                    onChange={(e) =>
                      setConfig((p) => ({
                        ...p,
                        mergedOneStepDownload: e.target.checked,
                      }))
                    }
                    className="mt-0.5 h-4 w-4 rounded border-emerald-400 text-emerald-600"
                  />
                  <span>
                    <span className="block font-bold text-emerald-950">
                      {BENTO_UI_MASTER_CONFIG.modules.flow.mergedOneStepLabel}
                    </span>
                    <span className="mt-0.5 block text-[11px] text-emerald-800">
                      {BENTO_UI_MASTER_CONFIG.modules.flow.mergedOneStepDesc}
                    </span>
                  </span>
                </label>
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
                        setConfig((p) => ({
                          ...p,
                          keepBathroomWarm3200k: e.target.checked,
                        }))
                      }
                      className="h-3.5 w-3.5 rounded border-slate-300 text-indigo-600"
                    />
                    Giữ đèn vàng nhẹ 3200K cho Bathroom
                  </label>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {LIGHTING_OPTIONS.map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      disabled={isRunning}
                      onClick={() =>
                        setConfig((p) => ({ ...p, globalLightingPreset: opt.id }))
                      }
                      className={`rounded-lg border px-2.5 py-1.5 text-[11px] font-medium transition cursor-pointer ${
                        config.globalLightingPreset === opt.id
                          ? 'border-amber-500 bg-amber-100 text-amber-900 font-bold'
                          : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 rounded-xl border border-slate-200 bg-slate-50 p-3 sm:grid-cols-2 lg:grid-cols-4">
              <label className="block">
                <span className="font-semibold text-slate-700">
                  Điều phối Model tổng
                </span>
                <select
                  value={config.routingMode}
                  disabled={isRunning}
                  onChange={(e) =>
                    setConfig((p) => ({
                      ...p,
                      routingMode: e.target.value as BananaRoutingMode,
                    }))
                  }
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-semibold"
                >
                  <option value="banana_3_all">
                    100% Nano Banana 3 (Mặc định khuyên dùng)
                  </option>
                  <option value="smart_hybrid">
                    Smart Hybrid (Nano Banana 3 chính + 2.1 phụ)
                  </option>
                  <option value="eco_2_1">100% Nano Banana 2.1</option>
                  <option value="eco_2_lite">100% Nano Banana 2 Lite</option>
                  <option value="quality_pro">
                    Nano Banana Pro (Ngừng hoạt động 22/12)
                  </option>
                </select>
                {config.routingMode === 'quality_pro' && (
                  <p className="mt-1 rounded-lg border border-amber-300 bg-amber-50 px-2 py-1 text-[11px] font-semibold text-amber-900">
                    {BENTO_UI_MASTER_CONFIG.modules.flow.modelDeprecatedWarning}
                  </p>
                )}
              </label>

              <label className="block">
                <span className="font-semibold text-slate-700">
                  Khi 2K nghẽn (Fallback)
                </span>
                <select
                  value={config.fallbackPolicy}
                  disabled={isRunning}
                  onChange={(e) =>
                    setConfig((p) => ({
                      ...p,
                      fallbackPolicy: e.target
                        .value as MultiStationConfig['fallbackPolicy'],
                    }))
                  }
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                >
                  <option value="auto_4k_then_1k">Tự thử 4K rồi 1K</option>
                  <option value="auto_4k">Tự chuyển sang 4K</option>
                  <option value="auto_1k">Tự xuất 1K</option>
                  <option value="ask">Hỏi trực tiếp</option>
                  <option value="skip">Bỏ qua ảnh nghẽn</option>
                </select>
              </label>

              <label className="block">
                <span className="font-semibold text-slate-700">
                  Đợi sau Task 1 (giây)
                </span>
                <input
                  type="number"
                  min={5}
                  max={180}
                  value={config.waitAfterTask1Sec}
                  disabled={isRunning}
                  onChange={(e) =>
                    setConfig((p) => ({
                      ...p,
                      waitAfterTask1Sec: Number(e.target.value),
                    }))
                  }
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                />
              </label>

              <label className="block">
                <span className="font-semibold text-slate-700">
                  Delay mỗi ảnh (ms)
                </span>
                <input
                  type="number"
                  min={500}
                  max={10000}
                  step={250}
                  value={config.delayMs}
                  disabled={isRunning}
                  onChange={(e) =>
                    setConfig((p) => ({
                      ...p,
                      delayMs: Number(e.target.value),
                    }))
                  }
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                />
              </label>
            </div>

            <div className="flex justify-end">
              <button
                type="button"
                disabled={isRunning}
                onClick={handleResetDefaults}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100 cursor-pointer"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                Khôi phục cấu hình &amp; Prompt mặc định (16:9 • 2K)
              </button>
            </div>
          </div>
        )}
      </section>

      {/* 2. QUÉT THƯ MỤC & Ô NHẬP LINK GOOGLE FLOW RIÊNG TỪNG THƯ MỤC */}
      <section className="bento-card space-y-4">
        <div className="flex flex-col gap-3 sm:flex-row">
          <input
            type="text"
            value={rootDirPath}
            disabled={isRunning}
            onChange={(e) => {
              hasManualPathRef.current = true;
              setRootDirPath(e.target.value);
            }}
            placeholder="Nhập đường dẫn thư mục dự án (VD: C:\...\Ten_Khach_San)"
            className="bento-input flex-1 font-mono"
          />
          <button
            type="button"
            disabled={scanning || isRunning || !rootDirPath.trim()}
            onClick={() => handleScan()}
            className="bento-btn-dark shrink-0"
          >
            {scanning ? (
              <Loader2 className="h-5 w-5 animate-spin" />
            ) : (
              <FolderSearch className="h-5 w-5" />
            )}
            Quét Thư Mục &amp; Khớp Flow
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
                disabled={isRunning || scanning}
                onClick={() => {
                  hasManualPathRef.current = true;
                  setRootDirPath(h.outputPath);
                  void handleScan(h.outputPath);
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

        {folderRows.length > 0 && (
          <div className="space-y-2.5 rounded-xl border border-slate-200 bg-slate-50/70 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2 px-1 text-xs">
              <span className="font-bold text-slate-800">
                {enabledCount}/{folderRows.length} thư mục được chọn •{' '}
                <span className="text-emerald-700">
                  {directLinkCount} theo Link trực tiếp
                </span>{' '}
                •{' '}
                <span className="text-slate-600">
                  {Math.max(0, enabledCount - directLinkCount)} dò cột Thư viện
                </span>
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() =>
                    setFolderRows((p) => p.map((r) => ({ ...r, enabled: true })))
                  }
                  className="text-[11px] font-semibold text-indigo-600 hover:underline cursor-pointer"
                >
                  Chọn tất cả
                </button>
                <span className="text-slate-300">|</span>
                <button
                  type="button"
                  onClick={() =>
                    setFolderRows((p) => p.map((r) => ({ ...r, enabled: false })))
                  }
                  className="text-[11px] font-semibold text-slate-500 hover:underline cursor-pointer"
                >
                  Bỏ chọn
                </button>
              </div>
            </div>

            <div className="space-y-2.5 max-h-[500px] overflow-y-auto pr-1">
              {folderRows.map((row, idx) => {
                const hasDirectUrl = Boolean(row.flowUrl.trim());
                return (
                  <div
                    key={row.relativePath}
                    className={`rounded-xl border bg-white p-3 transition ${
                      row.enabled
                        ? 'border-slate-200 shadow-2xs'
                        : 'border-slate-200/60 opacity-60'
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2 min-w-0">
                        <input
                          type="checkbox"
                          checked={row.enabled}
                          disabled={isRunning}
                          onChange={(e) =>
                            setFolderRows((p) =>
                              p.map((r, i) =>
                                i === idx ? { ...r, enabled: e.target.checked } : r,
                              ),
                            )
                          }
                          className="h-4 w-4 rounded border-slate-300 text-indigo-600"
                        />
                        <button
                          type="button"
                          onClick={() =>
                            setFolderRows((p) =>
                              p.map((r, i) =>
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
                        {hasDirectUrl ? (
                          <span className="rounded-full bg-emerald-100 px-2.5 py-0.5 text-xs font-bold text-emerald-800">
                            Chạy theo Link trực tiếp
                          </span>
                        ) : (
                          <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-medium text-slate-600">
                            Dò cột Thư viện
                            {row.libraryMatched ? ' (Đã khớp)' : ''}
                          </span>
                        )}
                        {row.task1Completed && (
                          <span className="rounded-full bg-blue-100 px-2 py-0.5 text-xs font-semibold text-blue-800">
                            Task 1 xong
                          </span>
                        )}
                        {row.task2CompletedCount > 0 && (
                          <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-xs font-semibold text-emerald-800">
                            2K ({row.task2CompletedCount})
                          </span>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5 text-xs">
                        <select
                          value={row.modelOverride}
                          disabled={isRunning}
                          onChange={(e) => {
                            const val = e.target.value as FolderModelOverride;
                            const next = folderRows.map((r, i) =>
                              i === idx ? { ...r, modelOverride: val } : r,
                            );
                            setFolderRows(next);
                            if (scanSummary?.rootDirPath) {
                              void persistLinks(scanSummary.rootDirPath, next);
                            }
                          }}
                          className="rounded-xl border border-indigo-200 bg-indigo-50 px-2.5 py-1.5 text-xs font-semibold text-indigo-800"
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
                          <option value="banana_2_lite">Nano Banana 2 Lite</option>
                          <option value="banana_pro">
                            Nano Banana Pro (Ngừng 22/12)
                          </option>
                        </select>

                        <select
                          value={row.aspectRatioOverride}
                          disabled={isRunning}
                          onChange={(e) => {
                            const nextRatio = e.target.value as
                              | StudioAspectRatio
                              | 'inherit';
                            setFolderRows((p) =>
                              p.map((r, i) => {
                                if (i !== idx) return r;
                                const eff =
                                  nextRatio === 'inherit'
                                    ? config.aspectRatio
                                    : nextRatio;
                                return {
                                  ...r,
                                  aspectRatioOverride: nextRatio,
                                  promptText: config.syncAspectRatioToPrompt
                                    ? syncPromptAspectRatio(r.promptText, eff)
                                    : r.promptText,
                                };
                              }),
                            );
                          }}
                          className="rounded-lg border border-slate-200 bg-slate-50 px-2 py-1 text-[11px] font-medium"
                        >
                          <option value="inherit">
                            Theo cấu hình ({config.aspectRatio})
                          </option>
                          <option value="16:9">16:9</option>
                          <option value="4:3">4:3</option>
                          <option value="3:2">3:2</option>
                          <option value="1:1">1:1</option>
                          <option value="9:16">9:16</option>
                          <option value="3:4">3:4</option>
                          <option value="original">Giữ gốc</option>
                        </select>
                      </div>
                    </div>

                    {/* Ô NHẬP LINK GOOGLE FLOW RIÊNG CHO TỪNG THƯ MỤC */}
                    <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                      <div className="relative flex-1 min-w-[240px]">
                        <Link2 className="h-3.5 w-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                        <input
                          type="url"
                          disabled={isRunning}
                          value={row.flowUrl}
                          onChange={(e) => {
                            const val = e.target.value;
                            setFolderRows((p) =>
                              p.map((r, i) =>
                                i === idx ? { ...r, flowUrl: val } : r,
                              ),
                            );
                          }}
                          onBlur={() => {
                            if (scanSummary?.rootDirPath) {
                              void persistLinks(scanSummary.rootDirPath, folderRows);
                            }
                          }}
                          placeholder="Dán link thư mục/chỉnh sửa trên Google Flow (https://flow.google.com/...)"
                          className="h-11 w-full rounded-xl border border-slate-200 bg-slate-50 pl-9 pr-3 font-mono text-xs text-slate-800 focus:border-indigo-500 focus:bg-white focus:outline-none"
                        />
                      </div>

                      <button
                        type="button"
                        disabled={!cdpConnected || capturingIdx !== null || isRunning}
                        onClick={() => void handleCaptureActiveUrl(idx)}
                        title="Đọc URL tab Google Flow đang mở trên Chrome Port 9222"
                        className="inline-flex h-11 items-center gap-1.5 rounded-xl border border-amber-200 bg-amber-50 px-3 text-xs font-bold text-amber-900 hover:bg-amber-100 cursor-pointer disabled:opacity-50"
                      >
                        {capturingIdx === idx ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Pin className="h-3.5 w-3.5" />
                        )}
                        Lấy link đang mở
                      </button>

                      <button
                        type="button"
                        disabled={!cdpConnected || !hasDirectUrl || isRunning}
                        onClick={() => void handleTestOpenUrl(row.flowUrl)}
                        title="Mở thử link này trên Chrome Port 9222"
                        className="inline-flex h-11 items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 text-xs font-bold text-slate-700 hover:bg-slate-50 cursor-pointer disabled:opacity-40"
                      >
                        <ExternalLink className="h-3.5 w-3.5" />
                        Mở thử
                      </button>
                    </div>

                    {row.expanded && (
                      <div className="mt-2.5 space-y-1.5 border-t border-slate-100 pt-2.5">
                        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                          <span className="font-semibold text-slate-600">
                            Prompt tiếng Anh ({row.categoryLabelVi})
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
                                setFolderRows((p) =>
                                  p.map((r, i) =>
                                    i === idx ? { ...r, promptText: applied } : r,
                                  ),
                                );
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
                                const eff =
                                  row.aspectRatioOverride === 'inherit'
                                    ? config.aspectRatio
                                    : row.aspectRatioOverride;
                                const resetText = syncPromptAspectRatio(
                                  row.defaultPrompt,
                                  eff,
                                );
                                setFolderRows((p) =>
                                  p.map((r, i) =>
                                    i === idx ? { ...r, promptText: resetText } : r,
                                  ),
                                );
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
                            setFolderRows((p) =>
                              p.map((r, i) =>
                                i === idx ? { ...r, promptText: val } : r,
                              ),
                            );
                          }}
                          className="w-full rounded-lg border border-slate-300 bg-slate-50 p-2.5 font-mono text-[11px] leading-relaxed text-slate-800 focus:border-indigo-500 focus:bg-white focus:outline-none"
                        />
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </section>

      {/* 3. ĐIỀU KHIỂN CHẠY ĐA THƯ MỤC & THEO DÕI TIẾN ĐỘ */}
      <section className="bento-card space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3 text-xs">
          <div className="flex flex-wrap items-center gap-3">
            <label className="inline-flex items-center gap-2 font-semibold text-slate-700">
              Lưu file 2K về máy:
              <select
                value={saveMode}
                disabled={isRunning}
                onChange={(e) => setSaveMode(e.target.value as StudioSaveMode)}
                className="rounded-lg border border-slate-300 bg-slate-50 px-2.5 py-1.5 text-xs font-medium"
              >
                <option value="in_place_backup">
                  Lưu thẳng vào từng thư mục con (tự backup _raw_backup)
                </option>
                <option value="parallel_2k_flow">
                  Xuất cây thư mục bản sao (_2K_Flow)
                </option>
              </select>
            </label>

            <label className="inline-flex items-center gap-1.5 font-medium text-slate-700 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={resumeSkipCompleted}
                disabled={isRunning}
                onChange={(e) => setResumeSkipCompleted(e.target.checked)}
                className="h-4 w-4 rounded border-slate-300 text-indigo-600"
              />
              Bỏ qua thư mục/ảnh đã xong trước đó (Resume)
            </label>
          </div>

          {stationState?.outputRootDir && (
            <button
              type="button"
              onClick={() =>
                void openImageToolsLocalFolder(stationState.outputRootDir).catch(
                  (e) =>
                    onNotify(
                      'error',
                      e instanceof Error ? e.message : 'Lỗi mở thư mục',
                    ),
                )
              }
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
            >
              <FolderOpen className="h-4 w-4 text-amber-500" />
              Mở thư mục đầu ra
            </button>
          )}
        </div>

        {/* Công tắc Chế độ An Toàn (Safe Sequential Mode) cho Task 1 Đa Thư Mục */}
        <div
          className={`rounded-xl border px-3.5 py-2.5 transition ${
            config.safeWaitMode
              ? 'border-emerald-300 bg-emerald-50/70'
              : 'border-slate-200 bg-slate-50'
          }`}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2.5">
              <button
                type="button"
                role="switch"
                aria-checked={config.safeWaitMode}
                disabled={isRunning}
                onClick={() =>
                  setConfig((p) => ({ ...p, safeWaitMode: !p.safeWaitMode }))
                }
                className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors cursor-pointer disabled:opacity-50 ${
                  config.safeWaitMode ? 'bg-emerald-600' : 'bg-slate-300'
                }`}
              >
                <span
                  className={`inline-block h-4 w-4 transform rounded-full bg-white shadow-xs transition-transform ${
                    config.safeWaitMode ? 'translate-x-4' : 'translate-x-0.5'
                  }`}
                />
              </button>
              <button
                type="button"
                disabled={isRunning}
                onClick={() =>
                  setConfig((p) => ({ ...p, safeWaitMode: !p.safeWaitMode }))
                }
                className="text-left text-xs font-bold text-slate-900 cursor-pointer disabled:opacity-60"
              >
                Chế độ An Toàn (Đợi từng ảnh tạo xong 100% rồi mới qua ảnh kế tiếp)
              </button>
            </div>

            <span
              className={`rounded-full px-2.5 py-0.5 text-xs font-bold ${
                config.safeWaitMode
                  ? 'bg-emerald-600 text-white'
                  : 'bg-slate-200 text-slate-700'
              }`}
            >
              {config.safeWaitMode ? 'ĐANG BẬT' : 'ĐANG TẮT'}
            </span>
          </div>

          {config.safeWaitMode ? (
            <div className="mt-2 flex flex-wrap items-center gap-4 border-t border-emerald-200/70 pt-2 text-xs text-emerald-950">
              <label className="inline-flex items-center gap-1.5 font-semibold">
                <span>Chờ tối đa:</span>
                <input
                  type="number"
                  min={30}
                  max={600}
                  step={10}
                  disabled={isRunning}
                  value={config.maxWaitTimeoutSec}
                  onChange={(e) =>
                    setConfig((p) => ({
                      ...p,
                      maxWaitTimeoutSec: Math.min(
                        600,
                        Math.max(30, Number(e.target.value) || 180),
                      ),
                    }))
                  }
                  className="w-16 rounded-lg border border-emerald-300 bg-white px-2 py-0.5 text-center font-mono text-xs font-bold text-slate-900"
                />
                <span>giây/ảnh</span>
              </label>

              <label className="inline-flex cursor-pointer items-center gap-1.5 font-semibold select-none">
                <span>Thử lại nếu lỗi:</span>
                <input
                  type="checkbox"
                  disabled={isRunning}
                  checked={config.retryOnGenError}
                  onChange={(e) =>
                    setConfig((p) => ({
                      ...p,
                      retryOnGenError: e.target.checked,
                    }))
                  }
                  className="h-3.5 w-3.5 rounded border-emerald-400 text-emerald-600"
                />
                <span>1 lần</span>
              </label>
            </div>
          ) : (
            <p className="mt-1.5 text-xs text-slate-500">
              Chế độ Liên hoàn nhanh: gửi Prompt xong nghỉ {config.delayMs}ms rồi qua ảnh kế tiếp.
            </p>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-3 pt-1">
          {!isRunning ? (
            <>
              <button
                type="button"
                disabled={!cdpConnected || startingMode !== null || enabledCount === 0}
                onClick={() => void handleStart('full_auto')}
                className="bento-btn-primary"
              >
                {startingMode === 'full_auto' ? (
                  <Loader2 className="h-5 w-5 animate-spin" />
                ) : (
                  <Play className="h-5 w-5 fill-current" />
                )}
                Chạy Trọn Gói Đa Thư Mục
              </button>

              <button
                type="button"
                disabled={!cdpConnected || startingMode !== null || enabledCount === 0}
                onClick={() => void handleStart('task1_only')}
                className="bento-btn-secondary"
              >
                <Wand2 className="h-4 w-4 text-indigo-600" />
                Chỉ chạy Task 1
              </button>

              <button
                type="button"
                disabled={!cdpConnected || startingMode !== null || enabledCount === 0}
                onClick={() => void handleStart('task2_only')}
                className="bento-btn-secondary"
              >
                <Download className="h-4 w-4 text-emerald-600" />
                Chỉ chạy Task 2 ({config.outputResolution})
              </button>
            </>
          ) : (
            <button
              type="button"
              onClick={() => void handleStop()}
              className="inline-flex h-14 items-center gap-2 rounded-2xl bg-rose-600 px-6 text-base font-bold text-white shadow-sm hover:bg-rose-700 cursor-pointer"
            >
              <Square className="h-4 w-4 fill-current" />
              Dừng an toàn
            </button>
          )}
        </div>

        {stationState && stationState.status !== 'idle' && (
          <div className="space-y-3 rounded-xl border border-indigo-200 bg-indigo-50/40 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="font-bold text-indigo-950">
                {stationState.step}
              </span>
              <span className="font-semibold text-indigo-800">
                Thư mục: {stationState.completedFolders}/{stationState.totalFolders}{' '}
                • Prompt: {stationState.totalTask1Processed} • Ảnh tải về:{' '}
                {stationState.totalTask2Downloaded}
              </span>
            </div>

            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
              {stationState.folders.map((fp) => (
                <div
                  key={fp.relativePath}
                  className="rounded-lg border border-slate-200 bg-white p-2.5 text-[11px] space-y-1"
                >
                  <div className="flex items-center justify-between gap-1 font-bold text-slate-800">
                    <span className="truncate font-mono">{fp.displayName}</span>
                    <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] uppercase">
                      {fp.status}
                    </span>
                  </div>
                  <div className="text-[10px] text-slate-500">
                    {fp.targetModel} • {fp.targetAspectRatio} •{' '}
                    {fp.navMode === 'direct_url' ? 'Link trực tiếp' : 'Cột Thư viện'}
                  </div>
                  <div className="text-[11px] text-slate-700 truncate">
                    {fp.message}
                  </div>
                </div>
              ))}
            </div>

            {stationState.logs.length > 0 && (
              <div className="max-h-36 overflow-y-auto rounded-lg border border-slate-200 bg-slate-900 p-2.5 font-mono text-[11px] text-slate-200 space-y-0.5">
                {stationState.logs.slice(0, 30).map((l, i) => (
                  <div
                    key={`${l.timestamp}_${i}`}
                    className={
                      l.level === 'error'
                        ? 'text-rose-400'
                        : l.level === 'warn'
                          ? 'text-amber-300'
                          : l.level === 'success'
                            ? 'text-emerald-300'
                            : 'text-slate-300'
                    }
                  >
                    [{l.timestamp}] {l.message}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </section>

      <FolderDualActionBar
        targetRootPath={activeRootFolderPath || rootDirPath}
        actionSummary="Xuất .ZIP bộ ảnh 2K Đa Thư Mục hoặc ghi cập nhật ảnh 2K vào từng thư mục con của thư mục gốc"
        zipDisabled={!(stationState?.outputRootDir || rootDirPath.trim() || activeRootFolderPath)}
        inPlaceDisabled={!(stationState?.outputRootDir || rootDirPath.trim() || activeRootFolderPath)}
        busyMode={dualBusy}
        lastSnapshotId={lastSnapshotId}
        lastStatusText={lastDualStatus}
        onExportZip={async () => {
          const src = (
            stationState?.outputRootDir ||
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
              err instanceof Error ? err.message : 'Lỗi xuất .ZIP Đa Thư Mục.',
            );
          } finally {
            setDualBusy(null);
          }
        }}
        onApplyInPlace={async () => {
          const src = (
            stationState?.outputRootDir ||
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
                : 'Lỗi cập nhật ảnh 2K vào thư mục gốc.',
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
