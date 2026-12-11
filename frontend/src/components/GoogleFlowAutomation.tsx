import React, { useEffect, useRef, useState } from 'react';
import { BENTO_UI_MASTER_CONFIG } from '../config/bentoUiMasterConfig';
import {
  BentoSegmentedTabs,
  BentoStatTile,
  stripEmojis,
} from './bento/BentoPrimitives';
import { TaskApiToggleBar } from './TaskApiToggleBar';
import { JobExecutionBar } from './common/JobExecutionBar';
import { FlowAlternativeExportsList } from './flow/FlowAlternativeExportsList';
import { FlowChromeStatusBar } from './flow/FlowChromeStatusBar';
import { FlowLogsAndModals } from './flow/FlowLogsAndModals';
import {
  AlertTriangle,
  Bell,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Chrome,
  Copy,
  Download,
  ExternalLink,
  FileSpreadsheet,
  FileText,
  Loader2,
  Pause,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  Settings2,
  ShieldCheck,
  Sparkles,
  Square,
  Terminal,
  Trash2,
  Wand2,
  X,
  Zap,
} from 'lucide-react';
import { Socket } from 'socket.io-client';
import {
  checkGoogleFlowCdp,
  clearFlowFallbackRecords,
  clearGoogleFlowLogs,
  controlFlowTask,
  createGoogleFlowSocket,
  createPromptTemplate,
  deleteOrResetPromptTemplate,
  exportGoogleFlowDual,
  getGoogleFlowStatus,
  getPendingChromeDownloadsCount,
  getPromptTemplates,
  harvestChromeDownloads,
  launchWorkingChrome,
  openFlowEditUrl,
  replyTask2ResolutionFallback,
  retry1KRecordsToHigherRes,
  setTask2DownloadMode,
  updatePromptTemplate,
} from '../services/api';
import { useActiveFolder } from '../context/ActiveFolderContext';
import { FolderDualActionBar } from './common/FolderDualActionBar';
import {
  AskResolutionFallbackPayload,
  CdpStatusResponse,
  DownloadedHotelSummary,
  FallbackResolutionChoice,
  FallbackResolutionPolicy,
  FlowFallbackRecord,
  FlowGlobalState,
  FlowLogEntry,
  FlowTask1Config,
  FlowTask2Config,
  FlowTaskState,
  FolderOutputMode,
  FolderPromptMatrixEntry,
  PromptTemplateItem,
  PromptTimeSelectionMode,
  SceneCategoryKey,
  StudioAspectRatio,
  Task2DownloadMode,
  ToastMessage,
} from '../types';
import {
  FALLBACK_PROMPT_TEMPLATES,
  PROMPT_LIBRARY_UPDATED_EVENT,
  PROMPT_MATRIX_UPDATED_EVENT,
  SINGLE_FLOW_DEFAULT_MINIMALIST_PROMPT,
  applyMinimalistDeclutterToPrompt,
  dispatchPromptLibraryUpdated,
  readCachedPromptMatrix,
  readCachedPromptTemplates,
  resolvePromptFromMatrix,
  syncPromptAspectRatio,
} from '../utils/minimalistPrompts';
import {
  playCompletionChime,
  requestDesktopNotificationPermission,
  sendDesktopNotification,
} from '../utils/notifications';
import { FlowTimeOfDayQuickBar } from './flow/FlowTimeOfDayQuickBar';
import { MultiFolderUltraStation } from './MultiFolderUltraStation';
import { PromptLibraryModal } from './PromptLibraryModal';

interface GoogleFlowAutomationProps {
  onNotify: (type: ToastMessage['type'], text: string) => void;
  defaultFolderPath?: string;
  downloadedHotels?: DownloadedHotelSummary[];
  onDiskUpdated?: () => void;
}

const DEFAULT_TASK_STATE: FlowTaskState = {
  status: 'idle',
  step: 'Sẵn sàng',
  processed: 0,
  total: 0,
  failed: 0,
  skipped: 0,
  triggeredCount: 0,
  savedCount: 0,
  saved4KCount: 0,
  inFlightCount: 0,
  saved1KCount: 0,
  currentItemName: '',
};

const DEFAULT_CDP: CdpStatusResponse = {
  connected: false,
  cdpUrl: 'http://127.0.0.1:9222',
  flowTabs: [],
  allTabsCount: 0,
  message: 'Chưa phát hiện cổng kết nối Chrome (9222)',
};

const MULTI_STATION_STORAGE_KEY = 'google_flow_ultra_multi_station_enabled';
const LEGACY_TASK1_SETTINGS_STORAGE_KEYS = [
  'google_flow_task1_settings_v4_flat_bed_editable',
  'google_flow_task1_settings_v3_minimalist',
  'google_flow_task1_settings_v1',
];
const TASK1_SETTINGS_STORAGE_KEY =
  'google_flow_task1_settings_v5_nano_banana_3';

function toStudioAspectRatio(
  ratio: FlowTask1Config['aspectRatio'],
): StudioAspectRatio {
  if (ratio === 'Gốc') return 'original';
  if (
    ratio === '16:9' ||
    ratio === '4:3' ||
    ratio === '3:2' ||
    ratio === '1:1' ||
    ratio === '9:16' ||
    ratio === '3:4'
  ) {
    return ratio;
  }
  return '16:9';
}

interface SavedTask1Settings {
  prompt?: string;
  model?: string;
  aspectRatio?: FlowTask1Config['aspectRatio'];
  nativeResolution?: '1K' | '2K';
  thinkingLevel?: 'low' | 'medium' | 'high';
  mergedOneStepDownload?: boolean;
  task1DelayMs?: number;
  skipAiAndExisting?: boolean;
  skipAlreadyEdited?: boolean;
  task1StartFromFirst?: boolean;
  task1SmartBoundaryStop?: boolean;
  minimalistDeclutter?: boolean;
  selectedPresetId?: string;
  timeOfDayMode?: PromptTimeSelectionMode;
  autoMatchPromptByFileName?: boolean;
  safeWaitMode?: boolean;
  maxWaitTimeoutSec?: number;
  retryOnGenError?: boolean;
}

function readSavedTask1Settings(): SavedTask1Settings {
  try {
    const raw = localStorage.getItem(TASK1_SETTINGS_STORAGE_KEY);
    if (raw) {
      return JSON.parse(raw) as SavedTask1Settings;
    }
    // Di tru cau hinh tu ban cu & tu dong chuyen Nano Banana Pro -> Nano Banana 3
    for (const legacyKey of LEGACY_TASK1_SETTINGS_STORAGE_KEYS) {
      const legacyRaw = localStorage.getItem(legacyKey);
      if (legacyRaw) {
        const legacy = JSON.parse(legacyRaw) as SavedTask1Settings;
        const upgradedModel =
          !legacy.model || /nano\s*banana\s*pro/i.test(legacy.model)
            ? 'Nano Banana 3'
            : legacy.model;
        return {
          model: upgradedModel,
          aspectRatio: legacy.aspectRatio || '16:9',
          nativeResolution: legacy.nativeResolution || '2K',
          thinkingLevel: legacy.thinkingLevel || 'medium',
          mergedOneStepDownload: legacy.mergedOneStepDownload ?? true,
          task1DelayMs: legacy.task1DelayMs,
          skipAiAndExisting: legacy.skipAiAndExisting,
          task1StartFromFirst: legacy.task1StartFromFirst,
          task1SmartBoundaryStop: legacy.task1SmartBoundaryStop,
          minimalistDeclutter: legacy.minimalistDeclutter ?? true,
          selectedPresetId: legacy.selectedPresetId || 'general_indoor',
          safeWaitMode: legacy.safeWaitMode ?? true,
          maxWaitTimeoutSec: legacy.maxWaitTimeoutSec ?? 180,
          retryOnGenError: legacy.retryOnGenError ?? true,
        };
      }
    }
    return {};
  } catch {
    return {};
  }
}

export const GoogleFlowAutomation: React.FC<GoogleFlowAutomationProps> = ({
  onNotify,
  defaultFolderPath,
  downloadedHotels = [],
  onDiskUpdated,
}) => {
  const logBoxRef = useRef<HTMLDivElement | null>(null);
  const socketRef = useRef<Socket | null>(null);

  const [multiStationEnabled, setMultiStationEnabled] = useState<boolean>(() => {
    try {
      return localStorage.getItem(MULTI_STATION_STORAGE_KEY) === 'true';
    } catch {
      return false;
    }
  });
  const [activeTaskTab, setActiveTaskTab] = useState<'task1' | 'task2'>('task1');
  const [showCdpAdvanced, setShowCdpAdvanced] = useState(false);
  const [showTask1Advanced, setShowTask1Advanced] = useState(false);
  const [showTask2Advanced, setShowTask2Advanced] = useState(false);

  const [cdpUrl, setCdpUrl] = useState('http://127.0.0.1:9222');
  const [selectedTabId, setSelectedTabId] = useState<string>('');
  const [cdp, setCdp] = useState<CdpStatusResponse>(DEFAULT_CDP);
  const [isLaunchingChrome, setIsLaunchingChrome] = useState(false);
  const [isCheckingCdp, setIsCheckingCdp] = useState(false);
  const [notifPerm, setNotifPerm] = useState<string>(() =>
    typeof window !== 'undefined' && 'Notification' in window
      ? Notification.permission
      : 'unsupported',
  );

  // Cấu hình Công việc 1 (cố định lưu localStorage v4_flat_bed_editable + đồng bộ backend custom-prompts.json)
  const [savedTask1] = useState<SavedTask1Settings>(() => readSavedTask1Settings());
  const hasUserEditedDraftRef = useRef(false);
  const [promptTemplates, setPromptTemplates] = useState<PromptTemplateItem[]>(
    () => readCachedPromptTemplates() || FALLBACK_PROMPT_TEMPLATES,
  );
  const [promptMatrix, setPromptMatrix] = useState<FolderPromptMatrixEntry[] | null>(
    () => readCachedPromptMatrix(),
  );
  const [timeOfDayMode, setTimeOfDayMode] = useState<PromptTimeSelectionMode>(
    () => savedTask1.timeOfDayMode || 'morning_sun',
  );
  const [autoMatchPromptByFileName, setAutoMatchPromptByFileName] = useState<boolean>(
    () => savedTask1.autoMatchPromptByFileName ?? true,
  );
  const [selectedPresetId, setSelectedPresetId] = useState<string>(
    () => savedTask1.selectedPresetId || 'bedroom',
  );
  const [minimalistDeclutter, setMinimalistDeclutter] = useState<boolean>(
    () => savedTask1.minimalistDeclutter ?? true,
  );
  const [aspectRatio, setAspectRatio] = useState<FlowTask1Config['aspectRatio']>(
    () => savedTask1.aspectRatio || '16:9',
  );
  const [prompt, setPrompt] = useState(() => {
    if (savedTask1.prompt) return savedTask1.prompt;
    const cached = readCachedPromptTemplates() || FALLBACK_PROMPT_TEMPLATES;
    const initialTpl =
      cached.find((t) => t.id === (savedTask1.selectedPresetId || 'general_indoor')) ||
      cached[0];
    const base = initialTpl?.prompt || SINGLE_FLOW_DEFAULT_MINIMALIST_PROMPT;
    const cat = initialTpl?.categoryKey || 'other';
    return syncPromptAspectRatio(
      applyMinimalistDeclutterToPrompt(
        base,
        cat,
        savedTask1.minimalistDeclutter ?? true,
      ),
      toStudioAspectRatio(savedTask1.aspectRatio || '16:9'),
    );
  });
  const [savingInlinePrompt, setSavingInlinePrompt] = useState(false);
  const [showNewPresetForm, setShowNewPresetForm] = useState(false);
  const [newPresetLabel, setNewPresetLabel] = useState('');
  const [newPresetIcon, setNewPresetIcon] = useState('');
  const [promptLibraryModalOpen, setPromptLibraryModalOpen] = useState(false);

  const [model, setModel] = useState(() => savedTask1.model || 'Nano Banana 3');
  const [nativeResolution, setNativeResolution] = useState<'1K' | '2K'>(
    () => savedTask1.nativeResolution || '2K',
  );
  const [thinkingLevel, setThinkingLevel] = useState<'low' | 'medium' | 'high'>(
    () => savedTask1.thinkingLevel || 'medium',
  );
  const [mergedOneStepDownload, setMergedOneStepDownload] = useState<boolean>(
    () => savedTask1.mergedOneStepDownload ?? true,
  );
  const [showDeprecatedModelHint, setShowDeprecatedModelHint] = useState(false);
  const [task1DelayMs, setTask1DelayMs] = useState(
    () => savedTask1.task1DelayMs ?? 2000,
  );
  const [skipAiAndExisting, setSkipAiAndExisting] = useState(
    () => savedTask1.skipAlreadyEdited ?? savedTask1.skipAiAndExisting ?? true,
  );
  const [task1StartFromFirst, setTask1StartFromFirst] = useState(
    () => savedTask1.task1StartFromFirst ?? true,
  );
  const [task1SmartBoundaryStop, setTask1SmartBoundaryStop] = useState(
    () => savedTask1.task1SmartBoundaryStop ?? true,
  );
  const [safeWaitMode, setSafeWaitMode] = useState<boolean>(
    () => savedTask1.safeWaitMode ?? true,
  );
  const [maxWaitTimeoutSec, setMaxWaitTimeoutSec] = useState<number>(
    () => savedTask1.maxWaitTimeoutSec ?? 180,
  );
  const [retryOnGenError, setRetryOnGenError] = useState<boolean>(
    () => savedTask1.retryOnGenError ?? true,
  );

  useEffect(() => {
    getPromptTemplates()
      .then((res) => {
        if (Array.isArray(res?.templates) && res.templates.length > 0) {
          setPromptTemplates(res.templates);
          dispatchPromptLibraryUpdated(res.templates);
          // Nếu trình duyệt vừa nâng cache v4 hoặc chưa từng sửa nháp, đồng bộ mẫu đã lưu từ Backend
          if (!savedTask1.prompt && !hasUserEditedDraftRef.current) {
            const targetTpl =
              res.templates.find((t) => t.id === selectedPresetId) ||
              res.templates.find((t) => t.id === 'general_indoor') ||
              res.templates[0];
            if (targetTpl) {
              const eff =
                targetTpl.group === 'lighting'
                  ? targetTpl.prompt
                  : syncPromptAspectRatio(
                      applyMinimalistDeclutterToPrompt(
                        targetTpl.prompt,
                        targetTpl.categoryKey,
                        minimalistDeclutter,
                      ),
                      toStudioAspectRatio(aspectRatio || '16:9'),
                    );
              setPrompt(eff);
            }
          }
        }
      })
      .catch(() => undefined);

    const onLibraryUpdated = (ev: Event) => {
      const detail = (ev as CustomEvent<PromptTemplateItem[]>).detail;
      if (Array.isArray(detail) && detail.length > 0) {
        setPromptTemplates(detail);
      }
    };
    window.addEventListener(PROMPT_LIBRARY_UPDATED_EVENT, onLibraryUpdated);
    return () => {
      window.removeEventListener(PROMPT_LIBRARY_UPDATED_EVENT, onLibraryUpdated);
    };
  }, []);

  useEffect(() => {
    try {
      const payload: SavedTask1Settings = {
        prompt,
        model,
        aspectRatio,
        nativeResolution,
        thinkingLevel,
        mergedOneStepDownload,
        task1DelayMs,
        skipAiAndExisting,
        skipAlreadyEdited: skipAiAndExisting,
        task1StartFromFirst,
        task1SmartBoundaryStop,
        minimalistDeclutter,
        selectedPresetId,
        timeOfDayMode,
        autoMatchPromptByFileName,
        safeWaitMode,
        maxWaitTimeoutSec,
        retryOnGenError,
      };
      localStorage.setItem(TASK1_SETTINGS_STORAGE_KEY, JSON.stringify(payload));
    } catch {
      // ignore
    }
  }, [
    prompt,
    model,
    aspectRatio,
    nativeResolution,
    thinkingLevel,
    mergedOneStepDownload,
    task1DelayMs,
    skipAiAndExisting,
    task1StartFromFirst,
    task1SmartBoundaryStop,
    minimalistDeclutter,
    selectedPresetId,
    timeOfDayMode,
    autoMatchPromptByFileName,
    safeWaitMode,
    maxWaitTimeoutSec,
    retryOnGenError,
  ]);

  // Cấu hình Công việc 2
  const [downloadMode, setDownloadMode] =
    useState<Task2DownloadMode>('wait_complete');
  const [waitCompleteTimeoutSec, setWaitCompleteTimeoutSec] = useState(90);
  const [resolution, setResolution] =
    useState<FlowTask2Config['resolution']>('2K');
  const [onlyAiGenerated, setOnlyAiGenerated] = useState(true);
  const [saveDirectory, setSaveDirectory] = useState('');
  const { activeRootFolderPath, refreshFolderInfo, refreshSnapshots } =
    useActiveFolder();
  const [dualBusy, setDualBusy] = useState<FolderOutputMode | null>(null);
  const [lastSnapshotId, setLastSnapshotId] = useState<string | null>(null);
  const [lastDualStatus, setLastDualStatus] = useState<string | null>(null);
  const [pendingChromeDownloads, setPendingChromeDownloads] = useState(0);
  const [harvestBusy, setHarvestBusy] = useState(false);

  const refreshPendingChromeDownloads = () => {
    getPendingChromeDownloadsCount()
      .then((res) => setPendingChromeDownloads(res?.count ?? 0))
      .catch(() => undefined);
  };

  useEffect(() => {
    refreshPendingChromeDownloads();
  }, [activeTaskTab]);

  useEffect(() => {
    if (activeRootFolderPath && !saveDirectory) {
      setSaveDirectory(activeRootFolderPath);
    }
  }, [activeRootFolderPath, saveDirectory]);
  const [task2DelayMs, setTask2DelayMs] = useState(800);
  const [maxConcurrent, setMaxConcurrent] = useState(3);
  const [refreshOnUpscaleErrorCount, setRefreshOnUpscaleErrorCount] =
    useState(3);
  const [fallbackPolicy, setFallbackPolicy] =
    useState<FallbackResolutionPolicy>('ask');
  const [task2StartFromFirst, setTask2StartFromFirst] = useState(true);
  const [task2SmartBoundaryStop, setTask2SmartBoundaryStop] = useState(true);

  // State thực thi thời gian thực
  const [task1, setTask1] = useState<FlowTaskState>(DEFAULT_TASK_STATE);
  const [task2, setTask2] = useState<FlowTaskState>(DEFAULT_TASK_STATE);
  const [logs, setLogs] = useState<FlowLogEntry[]>([]);
  const [pendingFallbackPrompt, setPendingFallbackPrompt] =
    useState<AskResolutionFallbackPayload | null>(null);
  const [applyToAllFallback, setApplyToAllFallback] = useState(false);
  const [fallbackRecords, setFallbackRecords] = useState<FlowFallbackRecord[]>(
    [],
  );
  const [fallbackFilter, setFallbackFilter] = useState<'all' | '1K' | '4K'>(
    'all',
  );
  const [completionModal, setCompletionModal] = useState<{
    title: string;
    message: string;
    state: FlowTaskState;
  } | null>(null);

  useEffect(() => {
    getGoogleFlowStatus()
      .then((state: FlowGlobalState) => {
        if (state.cdp) setCdp(state.cdp);
        if (state.task1) setTask1(state.task1);
        if (state.task2) {
          setTask2(state.task2);
          if (state.task2.downloadMode) {
            setDownloadMode(state.task2.downloadMode);
          }
        }
        if (state.logs) setLogs(state.logs);
        if (state.fallbackRecords) setFallbackRecords(state.fallbackRecords);
        if (state.pendingFallbackPrompt !== undefined) {
          setPendingFallbackPrompt(state.pendingFallbackPrompt ?? null);
        }
      })
      .catch(() => undefined);

    checkGoogleFlowCdp('http://127.0.0.1:9222')
      .then((res) => {
        setCdp(res);
        if (res.selectedTab) setSelectedTabId(res.selectedTab.id);
      })
      .catch(() => undefined);

    const socket = createGoogleFlowSocket();
    socketRef.current = socket;

    socket.on('flow:sync', (state: FlowGlobalState) => {
      if (state.cdp) setCdp(state.cdp);
      if (state.task1) setTask1(state.task1);
      if (state.task2) {
        setTask2(state.task2);
        if (state.task2.downloadMode) {
          setDownloadMode(state.task2.downloadMode);
        }
      }
      if (state.logs) setLogs(state.logs);
      if (state.fallbackRecords) setFallbackRecords(state.fallbackRecords);
      if (state.pendingFallbackPrompt !== undefined) {
        setPendingFallbackPrompt(state.pendingFallbackPrompt ?? null);
      }
    });

    socket.on('flow:cdp', (nextCdp: CdpStatusResponse) => {
      setCdp(nextCdp);
      setSelectedTabId((prev) => {
        if (prev && nextCdp.flowTabs.some((t) => t.id === prev)) return prev;
        return nextCdp.selectedTab?.id || nextCdp.flowTabs[0]?.id || '';
      });
    });

    socket.on('flow:task1', (state: FlowTaskState) => setTask1(state));
    socket.on('flow:task2', (state: FlowTaskState) => {
      setTask2(state);
      if (state.downloadMode) {
        setDownloadMode(state.downloadMode);
      }
    });

    socket.on('flow:log', (entry: FlowLogEntry) => {
      setLogs((prev) => [...prev.slice(-599), entry]);
      // Trigger refresh when Task 2 completes or stops
    });

    socket.on('task2:update', (s: FlowTaskState) => {
      if (s && (s.status === 'completed' || s.status === 'stopped')) {
        refreshPendingChromeDownloads();
      }
    });

    socket.on('flow:fallback-records', (records: FlowFallbackRecord[]) => {
      setFallbackRecords(Array.isArray(records) ? records : []);
    });

    socket.on(
      'task2:ask-resolution-fallback',
      (payload: AskResolutionFallbackPayload | null) => {
        if (!payload) {
          setPendingFallbackPrompt(null);
          return;
        }
        playCompletionChime();
        sendDesktopNotification(
          'Ảnh Google Flow bị nghẽn 2K',
          `Ảnh ${payload.imageName} bị nghẽn ở mức 2K. Hãy chọn xuất 1K hoặc 4K.`,
        );
        setApplyToAllFallback(false);
        setPendingFallbackPrompt(payload);
      },
    );

    socket.on(
      'flow:complete',
      (payload: {
        task: 'task1' | 'task2';
        title: string;
        message: string;
        state: FlowTaskState;
      }) => {
        playCompletionChime();
        sendDesktopNotification(payload.title, payload.message);
        setCompletionModal({
          title: payload.title,
          message: payload.message,
          state: payload.state,
        });
        onNotify('success', payload.message);
      },
    );

    return () => {
      socketRef.current = null;
      socket.disconnect();
    };
  }, [onNotify]);

  useEffect(() => {
    if (logBoxRef.current) {
      logBoxRef.current.scrollTop = logBoxRef.current.scrollHeight;
    }
  }, [logs]);

  const handleCheckCdp = async () => {
    setIsCheckingCdp(true);
    try {
      const res = await checkGoogleFlowCdp(cdpUrl, selectedTabId);
      setCdp(res);
      if (res.selectedTab) setSelectedTabId(res.selectedTab.id);
    } catch (err) {
      onNotify(
        'error',
        err instanceof Error ? err.message : 'Lỗi kiểm tra Chrome CDP.',
      );
    } finally {
      setIsCheckingCdp(false);
    }
  };

  const handleLaunchChrome = async () => {
    setIsLaunchingChrome(true);
    try {
      const res = await launchWorkingChrome(cdpUrl, 'https://flow.google.com');
      setCdp(res);
      if (res.selectedTab) setSelectedTabId(res.selectedTab.id);
      const hwndVal = res.hwnd || res.mainWindowHandle;
      if (res.ok !== false && res.connected && hwndVal && res.pid) {
        onNotify(
          'success',
          `Đã mở Chrome Làm Việc thật (PID=${res.pid}, HWND=${hwndVal}). Hãy đăng nhập & mở thư mục Google Flow!`,
        );
      } else {
        onNotify(
          res.isGhostProcess || res.reason === 'hidden_or_headless_process'
            ? 'error'
            : 'warning',
          res.message || 'Không phát hiện cửa sổ Chrome làm việc hiển thị (9222).',
        );
      }
    } catch (err) {
      await checkGoogleFlowCdp(cdpUrl, selectedTabId).then(setCdp).catch(() => undefined);
      onNotify(
        'error',
        err instanceof Error ? err.message : 'Không mở được Chrome làm việc.',
      );
    } finally {
      setIsLaunchingChrome(false);
    }
  };

  const handleEnableNotifications = async () => {
    const res = await requestDesktopNotificationPermission();
    setNotifPerm(res);
    if (res === 'granted') {
      onNotify('success', 'Đã bật Windows Desktop Notification!');
    } else if (res === 'denied') {
      onNotify(
        'warning',
        'Trình duyệt đang chặn thông báo. Hãy cho phép Notification trên thanh địa chỉ.',
      );
    }
  };

  const anyBusy =
    task1.status === 'running' ||
    task1.status === 'paused' ||
    task2.status === 'running' ||
    task2.status === 'paused';

  const quickBarTemplates = promptTemplates.filter(
    (t) => t.group !== 'lighting' && (t.isQuickPreset || !t.isBuiltIn),
  );

  const selectedTemplate = promptTemplates.find(
    (t) => t.id === selectedPresetId,
  );

  const activePresetCategory: SceneCategoryKey =
    selectedTemplate?.categoryKey || 'other';

  const computeEffectiveTemplatePrompt = (
    tpl: PromptTemplateItem,
    nextMinimalist = minimalistDeclutter,
    nextRatio = aspectRatio,
    nextTimeMode = timeOfDayMode,
    matrixOverride = promptMatrix,
  ) => {
    if (tpl.group === 'lighting') return tpl.prompt;
    const baseSource =
      tpl.isBuiltIn && !tpl.isModified
        ? resolvePromptFromMatrix(
            tpl.categoryKey,
            nextTimeMode,
            toStudioAspectRatio(nextRatio || '16:9'),
            matrixOverride,
          ).prompt
        : tpl.prompt;
    const withMinimalist = applyMinimalistDeclutterToPrompt(
      baseSource,
      tpl.categoryKey,
      nextMinimalist,
    );
    return syncPromptAspectRatio(
      withMinimalist,
      toStudioAspectRatio(nextRatio || '16:9'),
    );
  };

  const handleSelectTimeOfDayMode = (nextMode: PromptTimeSelectionMode) => {
    hasUserEditedDraftRef.current = false;
    setTimeOfDayMode(nextMode);
    if (selectedTemplate) {
      setPrompt(
        computeEffectiveTemplatePrompt(
          selectedTemplate,
          minimalistDeclutter,
          aspectRatio,
          nextMode,
          promptMatrix,
        ),
      );
    } else {
      setPrompt(
        resolvePromptFromMatrix(
          activePresetCategory,
          nextMode,
          toStudioAspectRatio(aspectRatio || '16:9'),
          promptMatrix,
        ).prompt,
      );
    }
  };

  const expectedSavedPrompt = selectedTemplate
    ? computeEffectiveTemplatePrompt(selectedTemplate)
    : '';

  const isPromptDirty =
    Boolean(selectedTemplate) &&
    prompt.trim() !== expectedSavedPrompt.trim();

  const handleToggleMinimalistDeclutter = (nextEnabled: boolean) => {
    setMinimalistDeclutter(nextEnabled);
    setPrompt((prev) =>
      syncPromptAspectRatio(
        applyMinimalistDeclutterToPrompt(prev, activePresetCategory, nextEnabled),
        toStudioAspectRatio(aspectRatio || '16:9'),
      ),
    );
  };

  const handleSelectQuickPreset = (tpl: PromptTemplateItem) => {
    hasUserEditedDraftRef.current = false;
    setShowNewPresetForm(false);
    setSelectedPresetId(tpl.id);
    setPrompt(computeEffectiveTemplatePrompt(tpl));
  };

  const handleSaveInlinePromptUpdate = async () => {
    if (!selectedTemplate || !prompt.trim()) return;
    setSavingInlinePrompt(true);
    try {
      const res = await updatePromptTemplate(selectedTemplate.id, {
        prompt: prompt.trim(),
      });
      setPromptTemplates(res.templates);
      dispatchPromptLibraryUpdated(res.templates);
      onNotify(
        'success',
        `Đã lưu cập nhật vào mẫu "${stripEmojis(res.template.labelVi)}" (đồng bộ toàn Bước 3).`,
      );
    } catch (err) {
      onNotify(
        'error',
        err instanceof Error ? err.message : 'Không lưu được cập nhật mẫu.',
      );
    } finally {
      setSavingInlinePrompt(false);
    }
  };

  const handleCreateNewInlinePreset = async () => {
    if (!newPresetLabel.trim()) {
      onNotify('warning', 'Vui lòng nhập tên cho loại Prompt mới.');
      return;
    }
    if (!prompt.trim()) {
      onNotify('warning', 'Nội dung Prompt không được để trống.');
      return;
    }
    setSavingInlinePrompt(true);
    try {
      const res = await createPromptTemplate({
        labelVi: newPresetLabel.trim(),
        icon: stripEmojis(newPresetIcon) || '',
        categoryKey: activePresetCategory,
        prompt: prompt.trim(),
        isQuickPreset: true,
      });
      setPromptTemplates(res.templates);
      dispatchPromptLibraryUpdated(res.templates);
      setSelectedPresetId(res.template.id);
      setPrompt(computeEffectiveTemplatePrompt(res.template));
      setShowNewPresetForm(false);
      setNewPresetLabel('');
      onNotify(
        'success',
        `Đã thêm loại Prompt mới "${stripEmojis(res.template.labelVi)}" vào thanh Preset nhanh!`,
      );
    } catch (err) {
      onNotify(
        'error',
        err instanceof Error ? err.message : 'Không tạo được loại Prompt mới.',
      );
    } finally {
      setSavingInlinePrompt(false);
    }
  };

  const handleRevertDraftToSaved = () => {
    if (!selectedTemplate) return;
    hasUserEditedDraftRef.current = false;
    setShowNewPresetForm(false);
    setPrompt(computeEffectiveTemplatePrompt(selectedTemplate));
  };

  const handleResetSelectedBuiltInDefault = async () => {
    if (!selectedTemplate || !selectedTemplate.isBuiltIn) return;
    setSavingInlinePrompt(true);
    try {
      const res = await deleteOrResetPromptTemplate(selectedTemplate.id);
      setPromptTemplates(res.templates);
      dispatchPromptLibraryUpdated(res.templates);
      const restored =
        res.template ||
        res.templates.find((t) => t.id === selectedTemplate.id);
      if (restored) {
        hasUserEditedDraftRef.current = false;
        setPrompt(computeEffectiveTemplatePrompt(restored));
      }
      onNotify(
        'info',
        `Đã khôi phục "${selectedTemplate.labelVi}" về bản gốc mặc định.`,
      );
    } catch (err) {
      onNotify(
        'error',
        err instanceof Error ? err.message : 'Không khôi phục được mặc định.',
      );
    } finally {
      setSavingInlinePrompt(false);
    }
  };

  const handleAspectRatioChange = (nextRatio: FlowTask1Config['aspectRatio']) => {
    setAspectRatio(nextRatio);
    setPrompt((prev) =>
      prev.trim()
        ? syncPromptAspectRatio(prev, toStudioAspectRatio(nextRatio))
        : prev,
    );
  };

  const handleTask1Action = async (
    action: 'start' | 'pause' | 'resume' | 'stop',
  ) => {
    try {
      if (action === 'start') {
        if (notifPerm === 'default') {
          void requestDesktopNotificationPermission().then(setNotifPerm);
        }
        const effectivePrompt = syncPromptAspectRatio(
          applyMinimalistDeclutterToPrompt(
            prompt.trim() || SINGLE_FLOW_DEFAULT_MINIMALIST_PROMPT,
            activePresetCategory,
            minimalistDeclutter,
          ),
          toStudioAspectRatio(aspectRatio || '16:9'),
        );
        await controlFlowTask('task1', 'start', {
          cdpUrl,
          targetTabId: selectedTabId || undefined,
          prompt: effectivePrompt,
          model: model || 'Nano Banana 3',
          aspectRatio: aspectRatio || '16:9',
          delayMs: task1DelayMs,
          skipAiAndExisting,
          skipAlreadyEdited: skipAiAndExisting,
          startFromFirstInFilmstrip: task1StartFromFirst,
          smartBoundaryStop: false,
          enforceAspectRatioPerImage: true,
          safeWaitMode,
          maxWaitTimeoutSec,
          retryOnGenError,
          delayAfterCompleteMs: 800,
          nativeResolution,
          thinkingLevel,
          mergedOneStepDownload,
          timeOfDayMode,
          autoMatchPromptByFileName,
          saveDirectory: mergedOneStepDownload
            ? saveDirectory.trim() || defaultFolderPath || activeRootFolderPath || undefined
            : undefined,
        });
      } else {
        await controlFlowTask('task1', action);
      }
    } catch (err) {
      onNotify(
        'error',
        err instanceof Error
          ? err.message
          : 'Không thực hiện được Công việc 1.',
      );
    }
  };

  const handleSelectDownloadMode = async (nextMode: Task2DownloadMode) => {
    setDownloadMode(nextMode);
    if (task2.status === 'running' || task2.status === 'paused') {
      try {
        if (socketRef.current?.connected) {
          socketRef.current.emit('task2:set-mode', { mode: nextMode });
        } else {
          await setTask2DownloadMode(nextMode);
        }
        onNotify(
          'info',
          nextMode === 'fast_continue'
            ? 'Đã chuyển sang Chế độ 1: Tải nối tiếp nhanh (áp dụng ngay).'
            : 'Đã chuyển sang Chế độ 2: Đợi hoàn tất từng hình (áp dụng ngay).',
        );
      } catch (err) {
        onNotify(
          'error',
          err instanceof Error
            ? err.message
            : 'Không chuyển được chế độ tải xuống trực tiếp.',
        );
      }
    }
  };

  const handleTask2Action = async (
    action: 'start' | 'pause' | 'resume' | 'stop',
  ) => {
    try {
      if (action === 'start') {
        if (notifPerm === 'default') {
          void requestDesktopNotificationPermission().then(setNotifPerm);
        }
        await controlFlowTask('task2', 'start', {
          cdpUrl,
          targetTabId: selectedTabId || undefined,
          resolution,
          onlyAiGenerated,
          saveDirectory,
          delayMs: task2DelayMs,
          maxConcurrent,
          refreshOnUpscaleErrorCount,
          fallbackPolicy,
          startFromFirstInFilmstrip: task2StartFromFirst,
          smartBoundaryStop: task2SmartBoundaryStop,
          downloadMode,
          waitCompleteTimeoutSec,
        });
      } else {
        await controlFlowTask('task2', action);
      }
    } catch (err) {
      onNotify(
        'error',
        err instanceof Error
          ? err.message
          : 'Không thực hiện được Công việc 2.',
      );
    }
  };

  const handleReplyResolutionFallback = async (
    choice: FallbackResolutionChoice,
  ) => {
    const reqId = pendingFallbackPrompt?.requestId;
    try {
      const payload = {
        requestId: reqId,
        choice,
        applyToAll: choice === 'retry_2K' ? false : applyToAllFallback,
      };
      if (socketRef.current?.connected) {
        socketRef.current.emit('task2:reply-resolution-fallback', payload);
      } else {
        await replyTask2ResolutionFallback(payload);
      }
      setPendingFallbackPrompt(null);
      setApplyToAllFallback(false);
    } catch (err) {
      onNotify(
        'error',
        err instanceof Error
          ? err.message
          : 'Không gửi được lựa chọn độ phân giải.',
      );
    }
  };

  const handleOpenFallbackUrlOnChrome = async (editUrl: string) => {
    try {
      await openFlowEditUrl({
        cdpUrl,
        targetTabId: selectedTabId || undefined,
        editUrl,
      });
      onNotify('success', 'Đã chuyển tab Chrome tới ảnh cần kiểm tra!');
    } catch (err) {
      onNotify(
        'error',
        err instanceof Error ? err.message : 'Không mở được ảnh trên Chrome.',
      );
    }
  };

  const handleRetry1KToHigherRes = async () => {
    try {
      await retry1KRecordsToHigherRes({
        cdpUrl,
        targetTabId: selectedTabId || undefined,
        saveDirectory,
        delayMs: task2DelayMs,
        refreshOnUpscaleErrorCount,
      });
      onNotify(
        'info',
        'Đã bắt đầu thử nâng cấp lên 2K/4K cho riêng các file chỉ có 1K!',
      );
    } catch (err) {
      onNotify(
        'error',
        err instanceof Error
          ? err.message
          : 'Không thử tải lại lên 2K/4K được.',
      );
    }
  };

  const filteredFallbackRecords = fallbackRecords.filter((rec) =>
    fallbackFilter === 'all'
      ? true
      : rec.exportedResolution === fallbackFilter,
  );

  const pending1KCount = fallbackRecords.filter(
    (r) => r.exportedResolution === '1K' && !r.resolvedTo2K,
  ).length;

  const handleExportFallbackFile = (format: 'txt' | 'csv') => {
    const list = filteredFallbackRecords;
    if (list.length === 0) return;
    let content = '';
    let mime = 'text/plain;charset=utf-8';
    const filename = `danh_sach_anh_fallback_${new Date().toISOString().slice(0, 10)}.${format}`;

    if (format === 'txt') {
      content = list
        .map(
          (r, i) =>
            `${i + 1}. [${r.resolvedTo2K ? 'ĐÃ LÊN 2K' : r.exportedResolution}] ${r.imageName} | Thư mục: ${r.collectionName} | File đã lưu: ${r.savedFileName} | Thời gian: ${r.timestamp} | Link: ${r.editUrl}`,
        )
        .join('\r\n');
    } else {
      mime = 'text/csv;charset=utf-8';
      const esc = (s: string) => `"${(s || '').replace(/"/g, '""')}"`;
      const header =
        'STT,Tên ảnh gốc,Tên thư mục,Độ phân giải xuất,Tên file đã lưu,Thời gian,Trạng thái,Lý do,Link Google Flow';
      const rows = list.map((r, i) =>
        [
          i + 1,
          esc(r.imageName),
          esc(r.collectionName),
          esc(r.exportedResolution),
          esc(r.savedFileName),
          esc(r.timestamp),
          esc(
            r.resolvedTo2K
              ? 'Đã lên 2K'
              : r.exportedResolution === '4K'
                ? '4K thay thế'
                : 'Chỉ có 1K',
          ),
          esc(r.reason),
          esc(r.editUrl),
        ].join(','),
      );
      content = '\uFEFF' + [header, ...rows].join('\r\n');
    }

    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleCopyFallbackNames = async () => {
    const list = filteredFallbackRecords;
    if (list.length === 0) return;
    const text = list
      .map(
        (r) => `[${r.exportedResolution}] ${r.imageName} -> ${r.savedFileName}`,
      )
      .join('\n');
    await navigator.clipboard.writeText(text).catch(() => undefined);
    onNotify(
      'success',
      `Đã copy ${list.length} tên file trong danh sách xuất thay thế!`,
    );
  };

  const handleClearFallbackRecords = async () => {
    try {
      const next = await clearFlowFallbackRecords();
      setFallbackRecords(next);
      onNotify('info', 'Đã xóa lịch sử danh sách file fallback 1K/4K.');
    } catch (err) {
      onNotify(
        'error',
        err instanceof Error ? err.message : 'Không xóa được lịch sử fallback.',
      );
    }
  };

  const selectedTabObj =
    cdp.flowTabs.find((t) => t.id === selectedTabId) || cdp.selectedTab;

  const task1Pct =
    task1.total > 0
      ? Math.min(
          100,
          Math.round(
            ((task1.processed + task1.skipped + task1.failed) / task1.total) *
              100,
          ),
        )
      : 0;
  const task2Pct =
    task2.total > 0
      ? Math.min(
          100,
          Math.round(
            ((task2.processed + task2.skipped + task2.failed) / task2.total) *
              100,
          ),
        )
      : 0;

  return (
    <div className="space-y-6">
      <TaskApiToggleBar workflowKey="step3_flow_smart_match" />
      <JobExecutionBar
        jobType={activeTaskTab === 'task2' ? 'google_flow_task2' : 'google_flow_task1'}
        title={
          activeTaskTab === 'task2'
            ? 'Tiến trình Google Flow (Tải 2K/4K)'
            : 'Tiến trình Google Flow (Gửi Prompt)'
        }
        active={anyBusy}
        onJobAction={(msg, lvl) => onNotify(lvl || 'info', msg)}
      />

      {/* Top Bento Row: Chrome 9222 Status + Multi-Station Toggle */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12 lg:items-stretch">
        <div className="lg:col-span-7">
          <FlowChromeStatusBar
            cdp={cdp}
            selectedTabObj={selectedTabObj}
            selectedTabId={selectedTabId}
            onSelectTabId={setSelectedTabId}
            task1={task1}
            task2={task2}
            anyBusy={anyBusy}
            showCdpAdvanced={showCdpAdvanced}
            onToggleCdpAdvanced={() => setShowCdpAdvanced((p) => !p)}
            isCheckingCdp={isCheckingCdp}
            onCheckCdp={handleCheckCdp}
            isLaunchingChrome={isLaunchingChrome}
            onLaunchChrome={handleLaunchChrome}
            cdpUrl={cdpUrl}
            onChangeCdpUrl={setCdpUrl}
            notifPerm={notifPerm}
            onEnableNotifications={handleEnableNotifications}
          />
        </div>

        <section className="bento-card-compact lg:col-span-5 flex items-center justify-between gap-4">
          <div className="flex items-start gap-3.5 min-w-0">
            <button
              type="button"
              role="switch"
              aria-checked={multiStationEnabled}
              onClick={() => {
                setMultiStationEnabled((prev) => {
                  const next = !prev;
                  try {
                    localStorage.setItem(MULTI_STATION_STORAGE_KEY, String(next));
                  } catch {
                    // ignore
                  }
                  return next;
                });
              }}
              className={`relative mt-1 inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors cursor-pointer ${
                multiStationEnabled ? 'bg-indigo-600' : 'bg-slate-300'
              }`}
            >
              <span
                className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform ${
                  multiStationEnabled ? 'translate-x-6' : 'translate-x-1'
                }`}
              />
            </button>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-base font-bold text-slate-900">
                  {BENTO_UI_MASTER_CONFIG.modules.flow.multiStationTitle}
                </span>
                <span
                  className={`rounded-full px-2.5 py-0.5 text-xs font-bold ${
                    multiStationEnabled
                      ? 'bg-indigo-600 text-white'
                      : 'bg-slate-100 text-slate-700'
                  }`}
                >
                  {multiStationEnabled ? 'ĐANG BẬT' : 'ĐANG TẮT'}
                </span>
              </div>
              <p className="mt-1 text-sm text-slate-500">
                {BENTO_UI_MASTER_CONFIG.modules.flow.multiStationDesc}
              </p>
            </div>
          </div>
        </section>
      </div>

      {multiStationEnabled ? (
        <MultiFolderUltraStation
          cdpUrl={cdpUrl}
          targetTabId={selectedTabId || undefined}
          cdpConnected={cdp.connected}
          defaultFolderPath={defaultFolderPath}
          downloadedHotels={downloadedHotels}
          onNotify={onNotify}
          onDiskUpdated={onDiskUpdated}
        />
      ) : (
        <>
          <BentoSegmentedTabs
            value={activeTaskTab}
            onChange={setActiveTaskTab}
            columnsClass="grid-cols-1 sm:grid-cols-2"
            options={[
              {
                id: 'task1',
                label: BENTO_UI_MASTER_CONFIG.modules.flow.task1Tab,
                badge:
                  task1.status !== 'idle'
                    ? task1.status === 'running'
                      ? 'Đang chạy'
                      : task1.status === 'paused'
                        ? 'Tạm dừng'
                        : task1.status === 'completed'
                          ? 'Xong'
                          : 'Lỗi'
                    : undefined,
              },
              {
                id: 'task2',
                label: BENTO_UI_MASTER_CONFIG.modules.flow.task2Tab,
                badge:
                  task2.status !== 'idle'
                    ? task2.status === 'running'
                      ? 'Đang tải'
                      : task2.status === 'paused'
                        ? 'Tạm dừng'
                        : task2.status === 'completed'
                          ? 'Xong'
                          : 'Lỗi'
                    : undefined,
              },
            ]}
          />

      {/* VIEW CÔNG VIỆC 1: Thanh chọn Khung giờ Ánh sáng + Bento 2-Column Layout */}
      {activeTaskTab === 'task1' && (
        <div className="space-y-6">
          <FlowTimeOfDayQuickBar
            value={timeOfDayMode}
            onChange={handleSelectTimeOfDayMode}
            onOpenVisualStudio={() => setPromptLibraryModalOpen(true)}
            disabled={task1.status === 'running' || task1.status === 'paused'}
            compactSummaryExtra={
              autoMatchPromptByFileName
                ? 'Tự khớp theo tên file/thư mục'
                : 'Dùng Prompt cố định trong khung'
            }
          />
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          {/* Cột Trái (4 cols): Presets phòng + Chế độ tối giản + Cấu hình */}
          <section className="bento-card lg:col-span-4 space-y-5 flex flex-col justify-between">
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-lg font-bold text-slate-900">
                  Mẫu Prompt theo phòng
                </h3>
                <button
                  type="button"
                  disabled={task1.status === 'running' || task1.status === 'paused'}
                  onClick={() => setPromptLibraryModalOpen(true)}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-indigo-200 bg-indigo-50 px-3 py-1.5 text-sm font-bold text-indigo-700 hover:bg-indigo-100 cursor-pointer disabled:opacity-50"
                >
                  <Settings2 className="h-4 w-4" />
                  Thư viện Prompt
                </button>
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                {quickBarTemplates.map((tpl) => {
                  const active = selectedPresetId === tpl.id;
                  const cleanLabel = stripEmojis(tpl.labelVi);
                  return (
                    <button
                      key={tpl.id}
                      type="button"
                      disabled={task1.status === 'running' || task1.status === 'paused'}
                      onClick={() => handleSelectQuickPreset(tpl)}
                      title={cleanLabel}
                      className={`flex min-h-[46px] items-center justify-between gap-1.5 rounded-2xl border px-3.5 py-2 text-left text-[15px] font-semibold transition cursor-pointer disabled:opacity-50 ${
                        active
                          ? 'border-[#0F172A] bg-[#0F172A] text-white shadow-sm'
                          : tpl.isModified || !tpl.isBuiltIn
                            ? 'border-blue-300 bg-blue-50/70 text-slate-800 hover:bg-blue-100/70'
                            : 'border-slate-200 bg-slate-50/70 text-slate-800 hover:border-slate-300 hover:bg-white'
                      }`}
                    >
                      <span className="truncate">{cleanLabel}</span>
                      {(tpl.isModified || !tpl.isBuiltIn) && (
                        <span
                          className={`inline-block h-2 w-2 shrink-0 rounded-full ${
                            active ? 'bg-amber-300' : 'bg-blue-500'
                          }`}
                        />
                      )}
                    </button>
                  );
                })}
              </div>

              <label className="flex cursor-pointer items-center gap-3 rounded-2xl border border-indigo-200 bg-indigo-50/50 p-3.5 text-sm font-semibold text-indigo-950 select-none">
                <input
                  type="checkbox"
                  disabled={task1.status === 'running' || task1.status === 'paused'}
                  checked={autoMatchPromptByFileName}
                  onChange={(e) => setAutoMatchPromptByFileName(e.target.checked)}
                  className="h-5 w-5 shrink-0 rounded border-indigo-400 text-indigo-600 focus:ring-indigo-500"
                />
                <span>
                  Tự động khớp Prompt 12 không gian theo tên ảnh / thư mục
                </span>
              </label>

              <label className="flex cursor-pointer items-center gap-3 rounded-2xl border border-emerald-200 bg-emerald-50/50 p-3.5 text-base font-semibold text-emerald-950 select-none">
                <input
                  type="checkbox"
                  disabled={task1.status === 'running' || task1.status === 'paused'}
                  checked={minimalistDeclutter}
                  onChange={(e) => handleToggleMinimalistDeclutter(e.target.checked)}
                  className="h-5 w-5 shrink-0 rounded border-emerald-400 text-emerald-600 focus:ring-emerald-500"
                />
                <span>Tự xóa hoa, tranh &amp; đồ trang trí thừa</span>
              </label>

              <div className="space-y-3 rounded-2xl border border-indigo-200/80 bg-indigo-50/40 p-4 text-sm">
                <label className="block space-y-1">
                  <span className="font-semibold text-slate-800">Mô hình Nano Banana</span>
                  <select
                    disabled={
                      task1.status === 'running' || task1.status === 'paused'
                    }
                    value={model}
                    onMouseEnter={() => {
                      if (model === 'Nano Banana Pro') setShowDeprecatedModelHint(true);
                    }}
                    onFocus={() => setShowDeprecatedModelHint(true)}
                    onBlur={() => setShowDeprecatedModelHint(false)}
                    onChange={(e) => {
                      const val = e.target.value;
                      setModel(val);
                      if (val === 'Nano Banana Pro') {
                        setShowDeprecatedModelHint(true);
                      }
                    }}
                    className="h-12 w-full rounded-xl border border-slate-200 bg-white px-3 text-base font-medium text-slate-900"
                  >
                    <option value="Nano Banana 3">
                      Nano Banana 3 (Mặc định khuyên dùng)
                    </option>
                    <option value="Nano Banana 2.1">Nano Banana 2.1</option>
                    <option value="Nano Banana 2 Lite">Nano Banana 2 Lite</option>
                    <option value="Nano Banana Pro">
                      Nano Banana Pro (Ngừng hoạt động 22/12)
                    </option>
                    <option value="Imagen 4">Imagen 4</option>
                  </select>
                </label>

                {(model === 'Nano Banana Pro' || showDeprecatedModelHint) && (
                  <p className="rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-900">
                    {BENTO_UI_MASTER_CONFIG.modules.flow.modelDeprecatedWarning}
                  </p>
                )}

                <label className="block space-y-1">
                  <span className="font-semibold text-slate-800">
                    {BENTO_UI_MASTER_CONFIG.modules.flow.aspectRatioLabel}
                  </span>
                  <select
                    disabled={
                      task1.status === 'running' || task1.status === 'paused'
                    }
                    value={aspectRatio}
                    onChange={(e) =>
                      handleAspectRatioChange(
                        e.target.value as FlowTask1Config['aspectRatio'],
                      )
                    }
                    className="h-12 w-full rounded-xl border border-slate-200 bg-white px-3 text-base font-medium text-slate-900"
                  >
                    <option value="16:9">
                      {BENTO_UI_MASTER_CONFIG.modules.flow.aspectRatio16x9Label}
                    </option>
                    <option value="Gốc">Gốc (Original)</option>
                    <option value="3:2">3:2 Ảnh</option>
                    <option value="4:3">4:3 TV</option>
                    <option value="21:9">21:9 Điện ảnh</option>
                    <option value="1:1">1:1 Vuông</option>
                    <option value="9:16">9:16 Dọc</option>
                  </select>
                </label>

                <div className="space-y-1.5">
                  <span className="block font-semibold text-slate-800">
                    {BENTO_UI_MASTER_CONFIG.modules.flow.nativeResolutionLabel}
                  </span>
                  <div className="grid grid-cols-2 gap-2">
                    {(['2K', '1K'] as const).map((resOpt) => (
                      <button
                        key={resOpt}
                        type="button"
                        disabled={
                          task1.status === 'running' || task1.status === 'paused'
                        }
                        onClick={() => setNativeResolution(resOpt)}
                        className={`rounded-xl border px-3 py-2 text-xs font-bold transition cursor-pointer disabled:opacity-50 ${
                          nativeResolution === resOpt
                            ? 'border-indigo-600 bg-indigo-600 text-white'
                            : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                        }`}
                      >
                        {resOpt === '2K'
                          ? BENTO_UI_MASTER_CONFIG.modules.flow.nativeResolution2K
                          : BENTO_UI_MASTER_CONFIG.modules.flow.nativeResolution1K}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="space-y-1.5">
                  <span className="block font-semibold text-slate-800">
                    {BENTO_UI_MASTER_CONFIG.modules.flow.thinkingLevelLabel}
                  </span>
                  <div className="grid grid-cols-3 gap-2">
                    {(['low', 'medium', 'high'] as const).map((lvl) => (
                      <button
                        key={lvl}
                        type="button"
                        disabled={
                          task1.status === 'running' || task1.status === 'paused'
                        }
                        onClick={() => setThinkingLevel(lvl)}
                        className={`rounded-xl border px-2 py-2 text-xs font-bold transition cursor-pointer disabled:opacity-50 ${
                          thinkingLevel === lvl
                            ? 'border-indigo-600 bg-indigo-600 text-white'
                            : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                        }`}
                      >
                        {BENTO_UI_MASTER_CONFIG.modules.flow.thinkingLevels[lvl]}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="rounded-xl border border-emerald-200 bg-emerald-50/80 p-3 space-y-2">
                  <label className="flex cursor-pointer items-start gap-2.5 text-slate-800 select-none">
                    <input
                      type="checkbox"
                      disabled={
                        task1.status === 'running' || task1.status === 'paused'
                      }
                      checked={mergedOneStepDownload}
                      onChange={(e) => setMergedOneStepDownload(e.target.checked)}
                      className="mt-0.5 h-4 w-4 rounded border-emerald-400 text-emerald-600"
                    />
                    <span>
                      <span className="block text-xs font-bold text-emerald-950">
                        {BENTO_UI_MASTER_CONFIG.modules.flow.mergedOneStepLabel}
                      </span>
                      <span className="mt-0.5 block text-[11px] leading-snug text-emerald-800">
                        {BENTO_UI_MASTER_CONFIG.modules.flow.mergedOneStepDesc}
                      </span>
                    </span>
                  </label>

                  {mergedOneStepDownload && (
                    <label className="block space-y-1 pt-1">
                      <span className="text-[11px] font-semibold text-emerald-900">
                        Thư mục lưu thẳng ảnh {nativeResolution}:
                      </span>
                      <input
                        type="text"
                        disabled={
                          task1.status === 'running' || task1.status === 'paused'
                        }
                        value={saveDirectory}
                        onChange={(e) => setSaveDirectory(e.target.value)}
                        placeholder="Ví dụ: C:\KhachSan\02_Rooms\Bedroom"
                        className="h-10 w-full rounded-xl border border-emerald-300 bg-white px-3 text-xs text-slate-900"
                      />
                    </label>
                  )}
                </div>

                <div className="rounded-xl border border-blue-200 bg-blue-50/70 p-3">
                  <label className="flex cursor-pointer items-start gap-2.5 text-slate-800 select-none">
                    <input
                      type="checkbox"
                      data-testid="task1-skip-already-edited"
                      disabled={
                        task1.status === 'running' || task1.status === 'paused'
                      }
                      checked={skipAiAndExisting}
                      onChange={(e) => setSkipAiAndExisting(e.target.checked)}
                      className="mt-0.5 h-4 w-4 rounded border-blue-400 text-blue-600"
                    />
                    <span>
                      <span className="block text-xs font-bold text-slate-900">
                        {BENTO_UI_MASTER_CONFIG.modules.flow.skipAlreadyEditedLabel}
                      </span>
                      <span className="mt-0.5 block text-[11px] leading-snug text-slate-600">
                        {BENTO_UI_MASTER_CONFIG.modules.flow.skipAlreadyEditedDesc}
                      </span>
                    </span>
                  </label>
                </div>
              </div>

              <button
                type="button"
                onClick={() => setShowTask1Advanced((p) => !p)}
                className="flex w-full items-center justify-between rounded-2xl border border-slate-200 bg-slate-50 px-4 py-3 text-base font-semibold text-slate-700 hover:bg-slate-100 cursor-pointer"
              >
                <span className="flex items-center gap-2">
                  <Settings2 className="h-4 w-4 text-slate-500" />
                  <span>Cấu hình nâng cao ({model} • {nativeResolution} • {aspectRatio})</span>
                </span>
                {showTask1Advanced ? (
                  <ChevronUp className="h-4 w-4 text-slate-500" />
                ) : (
                  <ChevronDown className="h-4 w-4 text-slate-500" />
                )}
              </button>

              {showTask1Advanced && (
                <div className="space-y-3 rounded-2xl border border-slate-200 bg-slate-50 p-4 text-sm">

                  <label className="block space-y-1">
                    <span className="font-semibold text-slate-700">
                      Độ trễ chuyển ảnh ({task1DelayMs}ms)
                    </span>
                    <input
                      type="range"
                      min={1000}
                      max={10000}
                      step={500}
                      disabled={
                        task1.status === 'running' || task1.status === 'paused'
                      }
                      value={task1DelayMs}
                      onChange={(e) => setTask1DelayMs(Number(e.target.value))}
                      className="mt-1 w-full accent-blue-600"
                    />
                  </label>

                  <label className="flex cursor-pointer items-center gap-2.5 text-slate-700 select-none">
                    <input
                      type="checkbox"
                      disabled={
                        task1.status === 'running' || task1.status === 'paused'
                      }
                      checked={task1StartFromFirst}
                      onChange={(e) => setTask1StartFromFirst(e.target.checked)}
                      className="h-4 w-4 rounded border-slate-300 text-blue-600"
                    />
                    <span>Chạy từ ảnh đầu tiên của dải phim</span>
                  </label>
                </div>
              )}
            </div>
          </section>

          {/* Cột Phải (8 cols): Trình soạn Prompt cỡ lớn + Điều khiển & Tiến độ */}
          <section className="bento-card lg:col-span-8 flex flex-col justify-between gap-5">
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label className="text-xl font-bold text-slate-900">
                  Nội dung Prompt chỉnh sửa
                </label>
                <span
                  className={`rounded-xl border px-3 py-1 text-sm font-semibold ${
                    safeWaitMode
                      ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                      : 'border-blue-200 bg-blue-50 text-blue-700'
                  }`}
                >
                  {safeWaitMode ? 'An toàn: Đợi xong 100%' : 'Liên hoàn nhanh'} •{' '}
                  {model} • {nativeResolution} • {BENTO_UI_MASTER_CONFIG.modules.flow.thinkingLevels[thinkingLevel]} • {aspectRatio}
                </span>
              </div>

              <textarea
                rows={8}
                disabled={task1.status === 'running' || task1.status === 'paused'}
                value={prompt}
                onChange={(e) => {
                  hasUserEditedDraftRef.current = true;
                  setPrompt(e.target.value);
                }}
                placeholder="Nhập câu lệnh Prompt muốn gửi cho các ảnh chưa chỉnh sửa trong thư mục Google Flow..."
                className="min-h-[220px] w-full rounded-2xl border border-slate-200 bg-slate-50 p-4 text-base leading-relaxed text-slate-900 placeholder:text-slate-400 focus:border-blue-500 focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-500/20 disabled:opacity-60"
              />

              {(isPromptDirty ||
                (selectedTemplate?.isBuiltIn && selectedTemplate.isModified)) && (
                <div className="rounded-2xl border border-blue-200 bg-blue-50/70 px-4 py-3 text-sm">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-bold text-blue-900">
                      {isPromptDirty
                        ? `Đã chỉnh sửa khác với mẫu "${stripEmojis(selectedTemplate?.labelVi)}"`
                        : `Đang dùng bản tùy chỉnh của "${stripEmojis(selectedTemplate?.labelVi)}"`}
                    </span>

                    <div className="flex flex-wrap items-center gap-2">
                      {isPromptDirty && selectedTemplate && (
                        <>
                          <button
                            type="button"
                            disabled={savingInlinePrompt}
                            onClick={() => void handleSaveInlinePromptUpdate()}
                            className="inline-flex items-center gap-1.5 rounded-xl bg-blue-600 px-3 py-1.5 text-sm font-bold text-white hover:bg-blue-700 cursor-pointer disabled:opacity-50"
                          >
                            {savingInlinePrompt ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <Save className="h-3.5 w-3.5" />
                            )}
                            Lưu cập nhật
                          </button>

                          <button
                            type="button"
                            disabled={savingInlinePrompt}
                            onClick={() => setShowNewPresetForm((p) => !p)}
                            className="inline-flex items-center gap-1.5 rounded-xl border border-indigo-300 bg-white px-3 py-1.5 text-sm font-bold text-indigo-700 hover:bg-indigo-50 cursor-pointer disabled:opacity-50"
                          >
                            <Plus className="h-3.5 w-3.5" />
                            Lưu mẫu mới
                          </button>

                          <button
                            type="button"
                            disabled={savingInlinePrompt}
                            onClick={handleRevertDraftToSaved}
                            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3 py-1.5 text-sm font-semibold text-slate-700 hover:bg-slate-100 cursor-pointer"
                          >
                            Hoàn nguyên
                          </button>
                        </>
                      )}

                      {selectedTemplate?.isBuiltIn && selectedTemplate.isModified && (
                        <button
                          type="button"
                          disabled={savingInlinePrompt}
                          onClick={() => void handleResetSelectedBuiltInDefault()}
                          className="inline-flex items-center gap-1.5 rounded-xl border border-amber-300 bg-amber-50 px-3 py-1.5 text-sm font-semibold text-amber-800 hover:bg-amber-100 cursor-pointer disabled:opacity-50"
                        >
                          <RotateCcw className="h-3.5 w-3.5" />
                          Khôi phục gốc
                        </button>
                      )}
                    </div>
                  </div>

                  {showNewPresetForm && (
                    <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-blue-200 pt-3">
                      <input
                        type="text"
                        maxLength={80}
                        value={newPresetLabel}
                        onChange={(e) => setNewPresetLabel(e.target.value)}
                        placeholder="Tên loại Prompt mới (VD: Phòng ngủ nắng sớm)..."
                        className="min-w-[220px] flex-1 rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm"
                      />
                      <button
                        type="button"
                        disabled={savingInlinePrompt || !newPresetLabel.trim()}
                        onClick={() => void handleCreateNewInlinePreset()}
                        className="rounded-xl bg-indigo-600 px-3.5 py-2 text-sm font-bold text-white hover:bg-indigo-700 cursor-pointer disabled:opacity-50"
                      >
                        Lưu mẫu mới
                      </button>
                      <button
                        type="button"
                        onClick={() => setShowNewPresetForm(false)}
                        className="rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm text-slate-600 cursor-pointer"
                      >
                        Hủy
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>

            <div className="space-y-4 border-t border-slate-100 pt-4">
              <div
                className={`rounded-2xl border px-4 py-3 transition ${
                  safeWaitMode
                    ? 'border-emerald-300 bg-emerald-50/70'
                    : 'border-slate-200 bg-slate-50'
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-3">
                    <button
                      type="button"
                      role="switch"
                      aria-checked={safeWaitMode}
                      disabled={task1.status === 'running' || task1.status === 'paused'}
                      onClick={() => setSafeWaitMode((p) => !p)}
                      className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors cursor-pointer disabled:opacity-50 ${
                        safeWaitMode ? 'bg-emerald-600' : 'bg-slate-300'
                      }`}
                    >
                      <span
                        className={`inline-block h-4 w-4 transform rounded-full bg-white shadow-xs transition-transform ${
                          safeWaitMode ? 'translate-x-6' : 'translate-x-1'
                        }`}
                      />
                    </button>
                    <button
                      type="button"
                      disabled={task1.status === 'running' || task1.status === 'paused'}
                      onClick={() => setSafeWaitMode((p) => !p)}
                      className="text-left text-base font-bold text-slate-900 cursor-pointer disabled:opacity-60"
                    >
                      Chế độ An Toàn: Đợi ảnh hiện tại tạo xong 100% rồi chuyển tiếp
                    </button>
                  </div>

                  <span
                    className={`rounded-full px-3 py-0.5 text-xs font-bold ${
                      safeWaitMode
                        ? 'bg-emerald-600 text-white'
                        : 'bg-slate-200 text-slate-700'
                    }`}
                  >
                    {safeWaitMode ? 'ĐANG BẬT' : 'ĐANG TẮT'}
                  </span>
                </div>

                {safeWaitMode ? (
                  <div className="mt-3 flex flex-wrap items-center gap-4 border-t border-emerald-200/70 pt-2.5 text-sm text-emerald-950">
                    <label className="inline-flex items-center gap-2 font-semibold">
                      <span>Chờ tối đa:</span>
                      <input
                        type="number"
                        min={30}
                        max={600}
                        step={10}
                        disabled={task1.status === 'running' || task1.status === 'paused'}
                        value={maxWaitTimeoutSec}
                        onChange={(e) =>
                          setMaxWaitTimeoutSec(
                            Math.min(600, Math.max(30, Number(e.target.value) || 180)),
                          )
                        }
                        className="w-20 rounded-xl border border-emerald-300 bg-white px-2.5 py-1 text-center font-mono text-sm font-bold text-slate-900"
                      />
                      <span>giây/ảnh</span>
                    </label>

                    <label className="inline-flex cursor-pointer items-center gap-2 font-semibold select-none">
                      <span>Thử lại nếu lỗi:</span>
                      <input
                        type="checkbox"
                        disabled={task1.status === 'running' || task1.status === 'paused'}
                        checked={retryOnGenError}
                        onChange={(e) => setRetryOnGenError(e.target.checked)}
                        className="h-4 w-4 rounded border-emerald-400 text-emerald-600"
                      />
                      <span>1 lần</span>
                    </label>
                  </div>
                ) : (
                  <p className="mt-2 text-sm text-slate-600">
                    Chế độ Liên hoàn nhanh: gửi Prompt xong chờ {task1DelayMs}ms rồi sang ảnh kế tiếp.
                  </p>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-3">
                {task1.status !== 'running' && task1.status !== 'paused' && (
                  <button
                    type="button"
                    disabled={anyBusy}
                    onClick={() => handleTask1Action('start')}
                    className="bento-btn-primary"
                  >
                    <Play className="h-5 w-5 fill-current" />
                    Bắt đầu gửi Prompt
                  </button>
                )}

                {task1.status === 'running' && (
                  <button
                    type="button"
                    onClick={() => handleTask1Action('pause')}
                    className="inline-flex h-14 items-center gap-2 rounded-2xl border border-amber-200 bg-amber-50 px-5 text-base font-bold text-amber-800 hover:bg-amber-100 cursor-pointer"
                  >
                    <Pause className="h-5 w-5" />
                    Tạm dừng
                  </button>
                )}

                {task1.status === 'paused' && (
                  <button
                    type="button"
                    onClick={() => handleTask1Action('resume')}
                    className="bento-btn-primary"
                  >
                    <Play className="h-5 w-5 fill-current" />
                    Tiếp tục
                  </button>
                )}

                {(task1.status === 'running' || task1.status === 'paused') && (
                  <button
                    type="button"
                    onClick={() => handleTask1Action('stop')}
                    className="inline-flex h-14 items-center gap-2 rounded-2xl border border-rose-200 bg-rose-50 px-5 text-base font-bold text-rose-700 hover:bg-rose-100 cursor-pointer"
                  >
                    <Square className="h-4 w-4 fill-current" />
                    Dừng hẳn
                  </button>
                )}
              </div>

              <div>
                <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-sm text-slate-600">
                  <span className="truncate font-semibold text-slate-800">
                    {stripEmojis(task1.step)}
                  </span>
                  <span className="shrink-0 font-bold text-slate-800">
                    Đã gửi {task1.processed}/{task1.total} (bỏ qua {task1.skipped}
                    {task1.failed > 0 ? `, lỗi ${task1.failed}` : ''})
                  </span>
                </div>
                <div className="h-2.5 w-full overflow-hidden rounded-full bg-slate-100">
                  <div
                    className="h-full rounded-full bg-blue-600 transition-all duration-300"
                    style={{ width: `${task1Pct}%` }}
                  />
                </div>
              </div>
            </div>
          </section>
          </div>
        </div>
      )}

      {/* VIEW CÔNG VIỆC 2: Bento 2-Column Layout */}
      {activeTaskTab === 'task2' && (
        <div className="space-y-6">
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
            {/* Cột Trái (6 cols): Chế độ tải & Độ phân giải & CTA */}
            <section className="bento-card lg:col-span-6 space-y-5 flex flex-col justify-between">
              <div className="space-y-5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-xl font-bold text-slate-900">
                      Chế độ tải xuống &amp; Độ phân giải
                    </h3>
                    <p className="mt-0.5 text-sm font-semibold text-indigo-700">
                      {BENTO_UI_MASTER_CONFIG.modules.flow.task2RecoverySubtitle}
                    </p>
                  </div>
                  <span className="rounded-full border border-slate-200 bg-slate-50 px-3 py-1 text-xs font-semibold text-slate-600">
                    Đổi trực tiếp khi đang chạy
                  </span>
                </div>

                {mergedOneStepDownload && (
                  <div className="rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs font-medium text-amber-900">
                    Lưu ý chống tải trùng: Khi đã bật &quot;{BENTO_UI_MASTER_CONFIG.modules.flow.mergedOneStepLabel}&quot; ở Việc 1, ảnh 2K đã tự động lưu về máy; chỉ dùng Việc 2 khi cần tải thu hồi từ dự án cũ.
                  </div>
                )}

                {pendingChromeDownloads > 0 && (
                  <div
                    data-testid="harvest-chrome-downloads-card"
                    className="rounded-2xl border border-emerald-300 bg-emerald-50/70 p-3.5 space-y-2.5"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-sm font-extrabold text-emerald-950">
                        {BENTO_UI_MASTER_CONFIG.modules.flow.harvestDownloadsTitle}
                      </span>
                      <span className="rounded-full bg-emerald-600 px-2.5 py-0.5 text-xs font-bold text-white">
                        {pendingChromeDownloads} ảnh chờ khớp
                      </span>
                    </div>
                    <p className="text-xs text-emerald-900/90 leading-relaxed">
                      {BENTO_UI_MASTER_CONFIG.modules.flow.harvestDownloadsDesc}
                    </p>
                    <button
                      type="button"
                      data-testid="harvest-chrome-downloads-btn"
                      disabled={harvestBusy || anyBusy}
                      onClick={async () => {
                        setHarvestBusy(true);
                        try {
                          const targetRoot = (
                            activeRootFolderPath ||
                            defaultFolderPath ||
                            saveDirectory ||
                            ''
                          ).trim();
                          const res = await harvestChromeDownloads({
                            targetRootFolderPath: targetRoot || undefined,
                            moveFiles: true,
                          });
                          if (res.outputDir) {
                            setSaveDirectory(res.outputDir);
                          }
                          setLastDualStatus(res.message);
                          refreshPendingChromeDownloads();
                          onNotify('success', res.message);
                        } catch (err) {
                          onNotify(
                            'error',
                            err instanceof Error
                              ? err.message
                              : 'Lỗi thu hồi ảnh từ Downloads.',
                          );
                        } finally {
                          setHarvestBusy(false);
                        }
                      }}
                      className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-emerald-600 px-4 py-2.5 text-sm font-bold text-white hover:bg-emerald-700 cursor-pointer disabled:opacity-60"
                    >
                      <Download className="h-4 w-4 shrink-0" />
                      <span>
                        {harvestBusy
                          ? 'Đang thu hồi & khớp cây thư mục...'
                          : `${BENTO_UI_MASTER_CONFIG.modules.flow.harvestDownloadsCtaPrefix} ${pendingChromeDownloads} ảnh 2K có sẵn trong Downloads`}
                      </span>
                    </button>
                  </div>
                )}

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <button
                    type="button"
                    onClick={() => handleSelectDownloadMode('fast_continue')}
                    aria-pressed={downloadMode === 'fast_continue'}
                    className={`flex items-start gap-3 rounded-2xl p-4 text-left transition cursor-pointer ${
                      downloadMode === 'fast_continue'
                        ? 'border-2 border-blue-600 bg-blue-50/70 shadow-sm'
                        : 'border border-slate-200 bg-slate-50/70 hover:border-slate-300 hover:bg-white'
                    }`}
                  >
                    <div
                      className={`mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${
                        downloadMode === 'fast_continue'
                          ? 'bg-blue-600 text-white'
                          : 'bg-white text-slate-600 border border-slate-200'
                      }`}
                    >
                      <Zap className="h-4 w-4" />
                    </div>
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="text-base font-bold text-slate-900">
                        Tải nối tiếp nhanh
                      </div>
                      <p className="text-sm text-slate-600">
                        Tối đa {maxConcurrent} luồng nâng phân giải song song.
                      </p>
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={() => handleSelectDownloadMode('wait_complete')}
                    aria-pressed={downloadMode === 'wait_complete'}
                    className={`flex items-start gap-3 rounded-2xl p-4 text-left transition cursor-pointer ${
                      downloadMode === 'wait_complete'
                        ? 'border-2 border-blue-600 bg-blue-50/70 shadow-sm'
                        : 'border border-slate-200 bg-slate-50/70 hover:border-slate-300 hover:bg-white'
                    }`}
                  >
                    <div
                      className={`mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${
                        downloadMode === 'wait_complete'
                          ? 'bg-blue-600 text-white'
                          : 'bg-white text-slate-600 border border-slate-200'
                      }`}
                    >
                      <ShieldCheck className="h-4 w-4" />
                    </div>
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="text-base font-bold text-slate-900">
                        Đợi hoàn tất từng hình
                      </div>
                      <p className="text-sm text-slate-600">
                        Khuyên dùng • Chờ tối đa {waitCompleteTimeoutSec}s.
                      </p>
                    </div>
                  </button>
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 sm:items-end">
                  <label className="space-y-1.5">
                    <span className="block text-base font-bold text-slate-800">
                      Độ phân giải tải về
                    </span>
                    <select
                      disabled={
                        task2.status === 'running' || task2.status === 'paused'
                      }
                      value={resolution}
                      onChange={(e) =>
                        setResolution(
                          e.target.value as FlowTask2Config['resolution'],
                        )
                      }
                      className="bento-select"
                    >
                      <option value="2K">
                        2K (Khuyên dùng)
                      </option>
                      <option value="1K">1K (Kích thước gốc)</option>
                      <option value="4K">4K (Siêu nét)</option>
                    </select>
                  </label>

                  <button
                    type="button"
                    onClick={() => setShowTask2Advanced((p) => !p)}
                    className="bento-btn-secondary w-full justify-between"
                  >
                    <span className="flex items-center gap-2">
                      <Settings2 className="h-4 w-4 text-slate-500" />
                      <span>Tùy chọn nâng cao</span>
                    </span>
                    {showTask2Advanced ? (
                      <ChevronUp className="h-4 w-4 text-slate-500" />
                    ) : (
                      <ChevronDown className="h-4 w-4 text-slate-500" />
                    )}
                  </button>
                </div>

                {showTask2Advanced && (
                  <div className="space-y-3 rounded-2xl border border-slate-200 bg-slate-50 p-4 text-sm">
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                      <label className="space-y-1">
                        <span className="font-semibold text-slate-600">
                          Số luồng (1–4)
                        </span>
                        <input
                          type="number"
                          min={1}
                          max={4}
                          disabled={
                            task2.status === 'running' || task2.status === 'paused'
                          }
                          value={maxConcurrent}
                          onChange={(e) => {
                            const val = Number(e.target.value);
                            if (Number.isNaN(val)) return;
                            setMaxConcurrent(
                              Math.min(4, Math.max(1, Math.round(val))),
                            );
                          }}
                          className="h-11 w-full rounded-xl border border-slate-200 bg-white px-3 text-base font-bold text-slate-900"
                        />
                      </label>

                      <label className="space-y-1">
                        <span className="font-semibold text-slate-600">
                          Refresh khi lỗi
                        </span>
                        <select
                          disabled={
                            task2.status === 'running' || task2.status === 'paused'
                          }
                          value={refreshOnUpscaleErrorCount}
                          onChange={(e) =>
                            setRefreshOnUpscaleErrorCount(Number(e.target.value))
                          }
                          className="h-11 w-full rounded-xl border border-slate-200 bg-white px-3 text-base text-slate-900"
                        >
                          <option value={1}>1 lần</option>
                          <option value={2}>2 lần</option>
                          <option value={3}>3 lần (Mặc định)</option>
                          <option value={4}>4 lần</option>
                          <option value={5}>5 lần</option>
                        </select>
                      </label>

                      <label className="space-y-1">
                        <span className="font-semibold text-slate-600">
                          Khi 2K bị nghẽn
                        </span>
                        <select
                          disabled={
                            task2.status === 'running' || task2.status === 'paused'
                          }
                          value={fallbackPolicy}
                          onChange={(e) =>
                            setFallbackPolicy(
                              e.target.value as FallbackResolutionPolicy,
                            )
                          }
                          className="h-11 w-full rounded-xl border border-slate-200 bg-white px-3 text-base text-slate-900"
                        >
                          <option value="ask">Hỏi trực tiếp</option>
                          <option value="auto_4k">Tự chuyển sang 4K</option>
                          <option value="auto_4k_then_1k">Thử 4K rồi 1K</option>
                          <option value="auto_1k">Tự xuất 1K</option>
                          <option value="skip">Bỏ qua ảnh nghẽn</option>
                        </select>
                      </label>
                    </div>

                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                      <label className="space-y-1 sm:col-span-2">
                        <span className="font-semibold text-slate-600">
                          Thư mục lưu riêng (để trống = Downloads)
                        </span>
                        <input
                          type="text"
                          disabled={
                            task2.status === 'running' || task2.status === 'paused'
                          }
                          value={saveDirectory}
                          onChange={(e) => setSaveDirectory(e.target.value)}
                          placeholder="VD: C:\Users\OS\Downloads\GoogleFlow_2K"
                          className="h-11 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-900"
                        />
                      </label>

                      <label className="space-y-1">
                        <span className="font-semibold text-slate-600">
                          Timeout (giây)
                        </span>
                        <input
                          type="number"
                          min={20}
                          max={300}
                          disabled={
                            task2.status === 'running' || task2.status === 'paused'
                          }
                          value={waitCompleteTimeoutSec}
                          onChange={(e) => {
                            const val = Number(e.target.value);
                            if (Number.isNaN(val)) return;
                            setWaitCompleteTimeoutSec(
                              Math.min(300, Math.max(20, Math.round(val))),
                            );
                          }}
                          className="h-11 w-full rounded-xl border border-slate-200 bg-white px-3 text-base font-bold text-slate-900"
                        />
                      </label>
                    </div>

                    <div className="flex flex-wrap items-center gap-5 pt-1 text-slate-700">
                      <label className="flex cursor-pointer items-center gap-2 select-none">
                        <input
                          type="checkbox"
                          disabled={
                            task2.status === 'running' || task2.status === 'paused'
                          }
                          checked={onlyAiGenerated}
                          onChange={(e) => setOnlyAiGenerated(e.target.checked)}
                          className="h-4 w-4 rounded border-slate-300 text-blue-600"
                        />
                        Chỉ tải ảnh AI tạo
                      </label>

                      <label className="flex cursor-pointer items-center gap-2 select-none">
                        <input
                          type="checkbox"
                          disabled={
                            task2.status === 'running' || task2.status === 'paused'
                          }
                          checked={task2StartFromFirst}
                          onChange={(e) => setTask2StartFromFirst(e.target.checked)}
                          className="h-4 w-4 rounded border-slate-300 text-blue-600"
                        />
                        Từ ảnh đầu tiên
                      </label>

                      <label className="flex cursor-pointer items-center gap-2 select-none">
                        <input
                          type="checkbox"
                          disabled={
                            task2.status === 'running' || task2.status === 'paused'
                          }
                          checked={task2SmartBoundaryStop}
                          onChange={(e) =>
                            setTask2SmartBoundaryStop(e.target.checked)
                          }
                          className="h-4 w-4 rounded border-slate-300 text-blue-600"
                        />
                        Tối ưu ranh giới 3 ảnh gốc
                      </label>
                    </div>
                  </div>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-3 border-t border-slate-100 pt-4">
                {task2.status !== 'running' && task2.status !== 'paused' && (
                  <button
                    type="button"
                    disabled={anyBusy}
                    onClick={() => handleTask2Action('start')}
                    className="bento-btn-primary w-full sm:w-auto"
                  >
                    <Download className="h-5 w-5" />
                    Bắt đầu tải ảnh {resolution}
                  </button>
                )}

                {task2.status === 'running' && (
                  <button
                    type="button"
                    onClick={() => handleTask2Action('pause')}
                    className="inline-flex h-14 items-center gap-2 rounded-2xl border border-amber-200 bg-amber-50 px-5 text-base font-bold text-amber-800 hover:bg-amber-100 cursor-pointer"
                  >
                    <Pause className="h-5 w-5" />
                    Tạm dừng
                  </button>
                )}

                {task2.status === 'paused' && (
                  <button
                    type="button"
                    onClick={() => handleTask2Action('resume')}
                    className="bento-btn-primary"
                  >
                    <Play className="h-5 w-5 fill-current" />
                    Tiếp tục
                  </button>
                )}

                {(task2.status === 'running' || task2.status === 'paused') && (
                  <button
                    type="button"
                    onClick={() => handleTask2Action('stop')}
                    className="inline-flex h-14 items-center gap-2 rounded-2xl border border-rose-200 bg-rose-50 px-5 text-base font-bold text-rose-700 hover:bg-rose-100 cursor-pointer"
                  >
                    <Square className="h-4 w-4 fill-current" />
                    Dừng hẳn
                  </button>
                )}
              </div>
            </section>

            {/* Cột Phải (6 cols): 4 ô Thống kê cỡ lớn + Thanh tiến độ */}
            <section className="bento-card lg:col-span-6 flex flex-col justify-between gap-5">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-xl font-bold text-slate-900">
                  Kết quả tải xuống
                </h3>
                <span className="rounded-full border border-blue-200 bg-blue-50 px-3 py-1 text-sm font-semibold text-blue-700">
                  {downloadMode === 'fast_continue'
                    ? 'Tải nối tiếp nhanh'
                    : 'Đợi hoàn tất từng hình'}
                </span>
              </div>

              <div className="grid grid-cols-2 gap-4">
                <BentoStatTile
                  label={`Đã tải ${resolution}`}
                  value={task2.savedCount ?? task2.processed}
                  tone="emerald"
                />
                <BentoStatTile
                  label="Bản 4K thay thế"
                  value={task2.saved4KCount ?? 0}
                  tone="blue"
                />
                <BentoStatTile
                  label="Bản 1K"
                  value={task2.saved1KCount ?? 0}
                  tone="amber"
                />
                <BentoStatTile
                  label="Bỏ qua / Lỗi"
                  value={task2.skipped + task2.failed}
                  sublabel={
                    (task2.inFlightCount ?? 0) > 0
                      ? `Đang xử lý ngầm: ${task2.inFlightCount}`
                      : undefined
                  }
                  tone="slate"
                />
              </div>

              <div>
                <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-sm text-slate-600">
                  <span className="truncate font-semibold text-slate-800 pr-2">
                    {stripEmojis(task2.step)}
                  </span>
                  <span className="font-bold text-slate-900 tabular-nums">
                    {task2Pct}%
                  </span>
                </div>
                <div className="h-2.5 w-full overflow-hidden rounded-full bg-slate-100">
                  <div
                    className="h-full rounded-full bg-blue-600 transition-all duration-300"
                    style={{ width: `${task2Pct}%` }}
                  />
                </div>
              </div>
            </section>
          </div>

          <FlowAlternativeExportsList
            fallbackRecords={fallbackRecords}
            filteredFallbackRecords={filteredFallbackRecords}
            fallbackFilter={fallbackFilter}
            onChangeFilter={setFallbackFilter}
            anyBusy={anyBusy}
            pending1KCount={pending1KCount}
            onRetry1KToHigherRes={handleRetry1KToHigherRes}
            onExportFallbackFile={handleExportFallbackFile}
            onCopyFallbackNames={handleCopyFallbackNames}
            onClearFallbackRecords={handleClearFallbackRecords}
            onOpenFallbackUrlOnChrome={handleOpenFallbackUrlOnChrome}
          />
        </div>
      )}

      <FlowLogsAndModals
        logs={logs}
        logBoxRef={logBoxRef}
        onClearLogs={() => clearGoogleFlowLogs().then(() => setLogs([]))}
        completionModal={completionModal}
        onCloseCompletion={() => setCompletionModal(null)}
        pendingFallbackPrompt={pendingFallbackPrompt}
        applyToAllFallback={applyToAllFallback}
        onChangeApplyToAll={setApplyToAllFallback}
        onReplyResolutionFallback={handleReplyResolutionFallback}
      />

      <FolderDualActionBar
        targetRootPath={activeRootFolderPath || saveDirectory}
        actionSummary="Đóng gói .ZIP hoặc cập nhật ảnh 2K từ Google Flow trực tiếp vào các thư mục con của thư mục gốc (có hậu kiểm sharp)"
        zipDisabled={!(saveDirectory.trim() || activeRootFolderPath)}
        inPlaceDisabled={!(saveDirectory.trim() || activeRootFolderPath)}
        busyMode={dualBusy}
        lastSnapshotId={lastSnapshotId}
        lastStatusText={lastDualStatus}
        onExportZip={async () => {
          const src = (saveDirectory || activeRootFolderPath).trim();
          if (!src) return;
          setDualBusy('zip');
          try {
            const res = await exportGoogleFlowDual({
              mode: 'zip',
              sourceDir: src,
              targetRootFolderPath: activeRootFolderPath || src,
            });
            if (res.mode === 'zip') {
              const msg = `Đã xuất file ${res.fileName}.`;
              setLastDualStatus(msg);
              onNotify('success', msg);
            }
          } catch (err) {
            onNotify(
              'error',
              err instanceof Error ? err.message : 'Lỗi xuất .ZIP Google Flow.',
            );
          } finally {
            setDualBusy(null);
          }
        }}
        onApplyInPlace={async () => {
          const src = (saveDirectory || activeRootFolderPath).trim();
          const target = (activeRootFolderPath || src).trim();
          if (!src || !target) return;
          setDualBusy('inplace');
          try {
            const res = await exportGoogleFlowDual({
              mode: 'inplace',
              sourceDir: src,
              targetRootFolderPath: target,
              verify2k: resolution === '2K' || resolution === '4K',
              require16x9: aspectRatio === '16:9',
            });
            if (res.mode === 'inplace') {
              setLastSnapshotId(res.data.snapshotId);
              setLastDualStatus(res.data.message);
              onNotify('success', res.data.message);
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
        </>
      )}

      <PromptLibraryModal
        open={promptLibraryModalOpen}
        initialTemplateId={selectedPresetId}
        initialTimeOfDay={
          timeOfDayMode === 'per_folder' ? 'morning_sun' : timeOfDayMode
        }
        onClose={() => setPromptLibraryModalOpen(false)}
        onNotify={onNotify}
        onMatrixUpdated={(nextMatrix) => {
          setPromptMatrix(nextMatrix);
          if (!hasUserEditedDraftRef.current) {
            setPrompt(
              resolvePromptFromMatrix(
                activePresetCategory,
                timeOfDayMode,
                toStudioAspectRatio(aspectRatio || '16:9'),
                nextMatrix,
              ).prompt,
            );
          }
        }}
        onTemplatesChanged={(nextTemplates) => {
          setPromptTemplates(nextTemplates);
          const updatedActive = nextTemplates.find(
            (t) => t.id === selectedPresetId,
          );
          if (updatedActive && !hasUserEditedDraftRef.current) {
            setPrompt(computeEffectiveTemplatePrompt(updatedActive));
          }
        }}
        onApplyTemplate={(tpl) => {
          hasUserEditedDraftRef.current = false;
          setSelectedPresetId(tpl.id);
          setPrompt(computeEffectiveTemplatePrompt(tpl));
        }}
      />
    </div>
  );
};
