import React, { useEffect, useRef, useState } from 'react';
import { TaskApiToggleBar } from './TaskApiToggleBar';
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
  getGoogleFlowStatus,
  getPromptTemplates,
  launchWorkingChrome,
  openFlowEditUrl,
  replyTask2ResolutionFallback,
  retry1KRecordsToHigherRes,
  setTask2DownloadMode,
  updatePromptTemplate,
} from '../services/api';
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
  PromptTemplateItem,
  SceneCategoryKey,
  StudioAspectRatio,
  Task2DownloadMode,
  ToastMessage,
} from '../types';
import {
  FALLBACK_PROMPT_TEMPLATES,
  PROMPT_LIBRARY_UPDATED_EVENT,
  SINGLE_FLOW_DEFAULT_MINIMALIST_PROMPT,
  applyMinimalistDeclutterToPrompt,
  dispatchPromptLibraryUpdated,
  readCachedPromptTemplates,
  syncPromptAspectRatio,
} from '../utils/minimalistPrompts';
import {
  playCompletionChime,
  requestDesktopNotificationPermission,
  sendDesktopNotification,
} from '../utils/notifications';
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
  'google_flow_task1_settings_v3_minimalist',
  'google_flow_task1_settings_v1',
];
const TASK1_SETTINGS_STORAGE_KEY =
  'google_flow_task1_settings_v4_flat_bed_editable';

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
  task1DelayMs?: number;
  skipAiAndExisting?: boolean;
  task1StartFromFirst?: boolean;
  task1SmartBoundaryStop?: boolean;
  minimalistDeclutter?: boolean;
  selectedPresetId?: string;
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
    // Di trú cấu hình không phải prompt từ bản cũ (bỏ prompt cũ để nạp bản Bedroom 0 nhăn / 0 gợn sóng mới)
    for (const legacyKey of LEGACY_TASK1_SETTINGS_STORAGE_KEYS) {
      const legacyRaw = localStorage.getItem(legacyKey);
      if (legacyRaw) {
        const legacy = JSON.parse(legacyRaw) as SavedTask1Settings;
        return {
          model: legacy.model,
          aspectRatio: legacy.aspectRatio,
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
  const [selectedPresetId, setSelectedPresetId] = useState<string>(
    () => savedTask1.selectedPresetId || 'general_indoor',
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
  const [newPresetIcon, setNewPresetIcon] = useState('✨');
  const [promptLibraryModalOpen, setPromptLibraryModalOpen] = useState(false);

  const [model, setModel] = useState(() => savedTask1.model || 'Nano Banana Pro');
  const [task1DelayMs, setTask1DelayMs] = useState(
    () => savedTask1.task1DelayMs ?? 2000,
  );
  const [skipAiAndExisting, setSkipAiAndExisting] = useState(
    () => savedTask1.skipAiAndExisting ?? true,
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
        task1DelayMs,
        skipAiAndExisting,
        task1StartFromFirst,
        task1SmartBoundaryStop,
        minimalistDeclutter,
        selectedPresetId,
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
    task1DelayMs,
    skipAiAndExisting,
    task1StartFromFirst,
    task1SmartBoundaryStop,
    minimalistDeclutter,
    selectedPresetId,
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
          '⚠️ Ảnh Google Flow bị nghẽn 2K',
          `⚠️ Ảnh ${payload.imageName} bị nghẽn ở mức 2K! Hãy chọn xuất 1K hoặc 4K`,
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
  ) => {
    if (tpl.group === 'lighting') return tpl.prompt;
    const withMinimalist = applyMinimalistDeclutterToPrompt(
      tpl.prompt,
      tpl.categoryKey,
      nextMinimalist,
    );
    return syncPromptAspectRatio(
      withMinimalist,
      toStudioAspectRatio(nextRatio || '16:9'),
    );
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
        `Đã lưu cập nhật vào mẫu "${res.template.icon} ${res.template.labelVi}" (đồng bộ toàn Bước 3).`,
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
        icon: newPresetIcon.trim() || '✨',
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
        `Đã thêm loại Prompt mới "${res.template.icon} ${res.template.labelVi}" vào thanh Preset nhanh!`,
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
          model: model || 'Nano Banana Pro',
          aspectRatio: aspectRatio || '16:9',
          delayMs: task1DelayMs,
          skipAiAndExisting,
          startFromFirstInFilmstrip: task1StartFromFirst,
          smartBoundaryStop: task1SmartBoundaryStop,
          enforceAspectRatioPerImage: true,
          safeWaitMode,
          maxWaitTimeoutSec,
          retryOnGenError,
          delayAfterCompleteMs: 800,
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
            ? '⚡ Đã chuyển trực tiếp sang Chế độ 1: Tải nối tiếp nhanh (áp dụng ngay)!'
            : '🛡️ Đã chuyển trực tiếp sang Chế độ 2: Đợi hoàn tất từng hình (áp dụng ngay)!',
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
    <div className="space-y-5">
      <TaskApiToggleBar workflowKey="step3_flow_smart_match" />
      {/* Thanh trạng thái Chrome CDP mỏng 1 hàng ở đầu trang */}
      <section className="rounded-xl border border-slate-200 bg-white px-4 py-3 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2.5 min-w-0">
            {cdp.connected && (cdp.hwnd || cdp.mainWindowHandle) && selectedTabObj ? (
              <span className="inline-flex items-center gap-2 rounded-full border border-emerald-200 bg-emerald-50 px-3 py-1 text-xs font-semibold text-emerald-700">
                <span className="h-2 w-2 rounded-full bg-emerald-500 animate-pulse" />
                Chrome (PID={cdp.pid}, HWND={cdp.hwnd || cdp.mainWindowHandle}) • {selectedTabObj.title}
              </span>
            ) : cdp.connected && (cdp.hwnd || cdp.mainWindowHandle) ? (
              <span className="inline-flex items-center gap-2 rounded-full border border-amber-200 bg-amber-50 px-3 py-1 text-xs font-semibold text-amber-800">
                <span className="h-2 w-2 rounded-full bg-amber-500" />
                Chrome (PID={cdp.pid}, HWND={cdp.hwnd || cdp.mainWindowHandle}) mở nhưng chưa có tab Google Flow
              </span>
            ) : cdp.isGhostProcess || cdp.reason === 'hidden_or_headless_process' ? (
              <span className="inline-flex items-center gap-2 rounded-full border border-rose-200 bg-rose-50 px-3 py-1 text-xs font-semibold text-rose-700">
                <span className="h-2 w-2 rounded-full bg-rose-500" />
                {cdp.message}
              </span>
            ) : (
              <span className="inline-flex items-center gap-2 rounded-full border border-amber-200 bg-amber-50 px-3 py-1 text-xs font-semibold text-amber-800">
                <span className="h-2 w-2 rounded-full bg-amber-500" />
                Chưa kết nối Chrome (9222)
              </span>
            )}

            {selectedTabObj && (
              <span className="hidden max-w-sm truncate rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-[11px] font-medium text-slate-600 lg:inline-block">
                {selectedTabObj.isCollection
                  ? `🔒 Thư mục: ${task1.lockedCollectionName || task2.lockedCollectionName || selectedTabObj.collectionName || selectedTabObj.title}`
                  : '⚠️ Hãy mở vào 1 thư mục hoặc /edit/ trên Chrome'}
              </span>
            )}

            {cdp.flowTabs.length > 1 && (
              <select
                disabled={anyBusy}
                value={selectedTabId}
                onChange={(e) => setSelectedTabId(e.target.value)}
                className="max-w-xs rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs text-slate-900"
              >
                {cdp.flowTabs.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.title}
                  </option>
                ))}
              </select>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setShowCdpAdvanced((p) => !p)}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-600 hover:bg-slate-50"
              title="Cài đặt cổng CDP & Thông báo"
            >
              <Settings2 className="h-3.5 w-3.5" />
            </button>

            <button
              type="button"
              disabled={isCheckingCdp}
              onClick={handleCheckCdp}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${isCheckingCdp ? 'animate-spin' : ''}`}
              />
              Kiểm tra
            </button>

            <button
              type="button"
              disabled={isLaunchingChrome}
              onClick={handleLaunchChrome}
              className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3.5 py-1.5 text-xs font-semibold text-white shadow-sm transition hover:bg-blue-700 disabled:opacity-50"
            >
              {isLaunchingChrome ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Chrome className="h-3.5 w-3.5" />
              )}
              Mở Chrome làm việc
            </button>
          </div>
        </div>

        {showCdpAdvanced && (
          <div className="mt-3 flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-3 text-xs">
            <label className="flex items-center gap-2">
              <span className="text-slate-500">Cổng Chrome CDP:</span>
              <input
                type="text"
                value={cdpUrl}
                disabled={anyBusy}
                onChange={(e) => setCdpUrl(e.target.value)}
                className="w-48 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-slate-900"
              />
            </label>

            {selectedTabObj && (
              <span className="max-w-md truncate font-mono text-[11px] text-slate-500">
                {selectedTabObj.url}
              </span>
            )}

            {notifPerm !== 'granted' && notifPerm !== 'unsupported' && (
              <button
                type="button"
                onClick={handleEnableNotifications}
                className="inline-flex items-center gap-1.5 rounded-lg border border-blue-200 bg-blue-50 px-3 py-1 font-medium text-blue-700 hover:bg-blue-100"
              >
                <Bell className="h-3.5 w-3.5" />
                Bật Desktop Notification
              </button>
            )}
          </div>
        )}
      </section>

      {/* Công tắc gạt tổng (Master Toggle) tách biệt 100% Trạm Đa Thư Mục vs Luồng Đơn Lẻ cũ */}
      <section className="rounded-xl border border-indigo-200/90 bg-gradient-to-r from-indigo-50/70 via-white to-amber-50/60 px-4 py-3 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-start gap-3">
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
              className={`relative mt-0.5 inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors cursor-pointer ${
                multiStationEnabled ? 'bg-indigo-600' : 'bg-slate-300'
              }`}
            >
              <span
                className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform ${
                  multiStationEnabled ? 'translate-x-6' : 'translate-x-1'
                }`}
              />
            </button>
            <div>
              <div className="flex flex-wrap items-center gap-2 text-xs font-bold text-slate-900">
                <span>
                  🚀 Trạm Tự Động Hóa Đa Thư Mục ULTRA (Theo Link &amp; Không gian Phòng)
                </span>
                <span
                  className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                    multiStationEnabled
                      ? 'bg-indigo-600 text-white'
                      : 'bg-slate-200 text-slate-700'
                  }`}
                >
                  {multiStationEnabled ? 'ĐANG BẬT' : 'ĐANG TẮT'}
                </span>
              </div>
              <p className="mt-0.5 text-[11px] text-slate-600">
                {multiStationEnabled
                  ? 'Đang bật chế độ Đa Thư Mục: dán Link Google Flow riêng từng phòng, tự động chọn Nano Banana Pro/2.1, khung 16:9 & tải 2K thẳng về đúng thư mục con.'
                  : 'Đang giữ nguyên 100% giao diện & quy trình chạy 1 thư mục đơn lẻ ổn định ban đầu.'}
              </p>
            </div>
          </div>
        </div>
      </section>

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
          {/* Bộ chuyển đổi giữa Công việc 1 & Công việc 2 */}
      <div className="rounded-xl border border-slate-200 bg-white p-1.5 shadow-sm">
        <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
          <button
            type="button"
            onClick={() => setActiveTaskTab('task1')}
            className={`flex items-center justify-between rounded-lg px-4 py-2.5 text-xs font-semibold transition ${
              activeTaskTab === 'task1'
                ? 'bg-blue-600 text-white shadow-sm'
                : 'bg-slate-50 text-slate-600 hover:bg-slate-100 hover:text-slate-900'
            }`}
          >
            <span className="flex items-center gap-2">
              <Wand2 className="h-4 w-4" />
              Công việc 1: Nhập Prompt chỉnh sửa từng ảnh (/edit/...)
            </span>
            <span
              className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                activeTaskTab === 'task1'
                  ? 'bg-white/20 text-white'
                  : 'bg-white text-slate-600 border border-slate-200'
              }`}
            >
              {task1.status.toUpperCase()}
            </span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTaskTab('task2')}
            className={`flex items-center justify-between rounded-lg px-4 py-2.5 text-xs font-semibold transition ${
              activeTaskTab === 'task2'
                ? 'bg-blue-600 text-white shadow-sm'
                : 'bg-slate-50 text-slate-600 hover:bg-slate-100 hover:text-slate-900'
            }`}
          >
            <span className="flex items-center gap-2">
              <Sparkles className="h-4 w-4" />
              Công việc 2: Nâng phân giải &amp; Tải xuống (2K/4K/1K)
            </span>
            <span
              className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                activeTaskTab === 'task2'
                  ? 'bg-white/20 text-white'
                  : 'bg-white text-slate-600 border border-slate-200'
              }`}
            >
              {task2.status.toUpperCase()}
            </span>
          </button>
        </div>
      </div>

      {/* VIEW CÔNG VIỆC 1: AUTO PROMPT TRONG /edit/ */}
      {activeTaskTab === 'task1' && (
        <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm space-y-4">
          <div>
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <label className="text-xs font-semibold text-slate-800">
                Câu lệnh Prompt chỉnh sửa từng ảnh (Chỉ điền vào ô &quot;Bạn muốn thay đổi điều gì?&quot; bên trong /edit/...)
              </label>
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="rounded-md border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[11px] font-semibold text-emerald-700">
                  {minimalistDeclutter ? '🧹 Tối giản: Bỏ hoa/tranh/decor' : 'Chuẩn giữ nguyên gốc'}
                </span>
                <span
                  className={`rounded-md border px-2 py-0.5 text-[11px] font-semibold ${
                    safeWaitMode
                      ? 'border-emerald-300 bg-emerald-50 text-emerald-800'
                      : 'border-blue-200 bg-blue-50 text-blue-700 font-medium'
                  }`}
                >
                  {safeWaitMode ? '🛡️ An toàn (Đợi xong 100%)' : '⚡ Filmstrip liên hoàn'} •{' '}
                  {model} • {aspectRatio}
                </span>
              </div>
            </div>

            {/* Công tắc Chế độ Tối Giản & Thanh Preset chọn nhanh */}
            <div className="mb-2.5 space-y-2 rounded-xl border border-emerald-200/80 bg-emerald-50/40 p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-semibold text-emerald-950 select-none">
                  <input
                    type="checkbox"
                    disabled={task1.status === 'running' || task1.status === 'paused'}
                    checked={minimalistDeclutter}
                    onChange={(e) => handleToggleMinimalistDeclutter(e.target.checked)}
                    className="h-4 w-4 rounded border-emerald-400 text-emerald-600 focus:ring-emerald-500"
                  />
                  <span>
                    🧹 Chế độ Tối Giản: Tự động xóa hoa, tranh treo tường &amp; đồ trang trí thừa
                  </span>
                </label>
                <span
                  className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                    minimalistDeclutter
                      ? 'bg-emerald-600 text-white'
                      : 'bg-slate-200 text-slate-700'
                  }`}
                >
                  {minimalistDeclutter ? 'ĐANG BẬT' : 'ĐANG TẮT'}
                </span>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-[11px] font-semibold text-slate-600">
                    Preset tối giản nhanh:
                  </span>
                  {quickBarTemplates.map((tpl) => {
                    const active = selectedPresetId === tpl.id;
                    return (
                      <button
                        key={tpl.id}
                        type="button"
                        disabled={task1.status === 'running' || task1.status === 'paused'}
                        onClick={() => handleSelectQuickPreset(tpl)}
                        title={
                          !tpl.isBuiltIn
                            ? 'Mẫu tự tạo'
                            : tpl.isModified
                              ? 'Mẫu đã chỉnh sửa tùy chỉnh'
                              : tpl.labelVi
                        }
                        className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] font-semibold transition cursor-pointer disabled:opacity-50 ${
                          active
                            ? 'border-emerald-600 bg-emerald-600 text-white shadow-xs'
                            : tpl.isModified || !tpl.isBuiltIn
                              ? 'border-blue-300 bg-blue-50/70 text-slate-800 hover:border-blue-400 hover:bg-blue-100/70'
                              : 'border-slate-200 bg-white text-slate-700 hover:border-emerald-300 hover:bg-emerald-50'
                        }`}
                      >
                        <span>
                          {tpl.icon} {tpl.labelVi}
                        </span>
                        {(tpl.isModified || !tpl.isBuiltIn) && (
                          <span
                            className={`inline-block h-1.5 w-1.5 rounded-full ${
                              active ? 'bg-amber-200' : 'bg-blue-500'
                            }`}
                          />
                        )}
                      </button>
                    );
                  })}
                </div>

                <button
                  type="button"
                  disabled={task1.status === 'running' || task1.status === 'paused'}
                  onClick={() => setPromptLibraryModalOpen(true)}
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-indigo-300 bg-white px-2.5 py-1 text-[11px] font-bold text-indigo-700 hover:bg-indigo-50 cursor-pointer disabled:opacity-50"
                >
                  <Settings2 className="h-3.5 w-3.5" />
                  ⚙️ Quản lý &amp; Sửa tất cả các loại Prompt
                </button>
              </div>
            </div>

            <textarea
              rows={5}
              disabled={task1.status === 'running' || task1.status === 'paused'}
              value={prompt}
              onChange={(e) => {
                hasUserEditedDraftRef.current = true;
                setPrompt(e.target.value);
              }}
              placeholder="Nhập câu lệnh Prompt muốn điền cho các ảnh gốc chưa chỉnh sửa trong thư mục Google Flow..."
              className="w-full rounded-xl border border-slate-200 bg-slate-50 p-3.5 text-sm text-slate-900 placeholder-slate-400 focus:border-blue-500 focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-500/20 disabled:opacity-60"
            />

            {/* Thanh Sửa & Lưu Nháp Nhanh Trực Tiếp */}
            {(isPromptDirty ||
              (selectedTemplate?.isBuiltIn && selectedTemplate.isModified)) && (
              <div className="mt-2 rounded-xl border border-blue-200 bg-blue-50/70 px-3 py-2 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-bold text-blue-900">
                      {isPromptDirty
                        ? `✏️ Đã chỉnh sửa khác với mẫu "${selectedTemplate?.icon} ${selectedTemplate?.labelVi}"`
                        : `✨ Đang dùng bản tùy chỉnh của "${selectedTemplate?.icon} ${selectedTemplate?.labelVi}"`}
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    {isPromptDirty && selectedTemplate && (
                      <>
                        <button
                          type="button"
                          disabled={savingInlinePrompt}
                          onClick={() => void handleSaveInlinePromptUpdate()}
                          className="inline-flex items-center gap-1 rounded-lg bg-blue-600 px-2.5 py-1 text-[11px] font-bold text-white hover:bg-blue-700 cursor-pointer disabled:opacity-50"
                        >
                          {savingInlinePrompt ? (
                            <Loader2 className="h-3 w-3 animate-spin" />
                          ) : (
                            <Save className="h-3 w-3" />
                          )}
                          💾 Lưu cập nhật vào mẫu &quot;{selectedTemplate.labelVi}&quot;
                        </button>

                        <button
                          type="button"
                          disabled={savingInlinePrompt}
                          onClick={() => setShowNewPresetForm((p) => !p)}
                          className="inline-flex items-center gap-1 rounded-lg border border-indigo-300 bg-white px-2.5 py-1 text-[11px] font-bold text-indigo-700 hover:bg-indigo-50 cursor-pointer disabled:opacity-50"
                        >
                          <Plus className="h-3 w-3" />
                          ➕ Lưu thành loại Prompt mới...
                        </button>

                        <button
                          type="button"
                          disabled={savingInlinePrompt}
                          onClick={handleRevertDraftToSaved}
                          className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-100 cursor-pointer"
                        >
                          ↩️ Hoàn nguyên
                        </button>
                      </>
                    )}

                    {selectedTemplate?.isBuiltIn && selectedTemplate.isModified && (
                      <button
                        type="button"
                        disabled={savingInlinePrompt}
                        onClick={() => void handleResetSelectedBuiltInDefault()}
                        className="inline-flex items-center gap-1 rounded-lg border border-amber-300 bg-amber-50 px-2.5 py-1 text-[11px] font-semibold text-amber-800 hover:bg-amber-100 cursor-pointer disabled:opacity-50"
                      >
                        <RotateCcw className="h-3 w-3" />
                        ↺ Khôi phục gốc mặc định
                      </button>
                    )}
                  </div>
                </div>

                {showNewPresetForm && (
                  <div className="mt-2 flex flex-wrap items-center gap-2 border-t border-blue-200 pt-2">
                    <input
                      type="text"
                      maxLength={8}
                      value={newPresetIcon}
                      onChange={(e) => setNewPresetIcon(e.target.value)}
                      placeholder="✨"
                      className="w-12 rounded-lg border border-slate-300 bg-white px-2 py-1 text-center text-xs"
                    />
                    <input
                      type="text"
                      maxLength={80}
                      value={newPresetLabel}
                      onChange={(e) => setNewPresetLabel(e.target.value)}
                      placeholder="Tên loại Prompt mới (VD: Phòng ngủ nắng sớm)..."
                      className="min-w-[220px] flex-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs"
                    />
                    <button
                      type="button"
                      disabled={savingInlinePrompt || !newPresetLabel.trim()}
                      onClick={() => void handleCreateNewInlinePreset()}
                      className="rounded-lg bg-indigo-600 px-3 py-1 text-[11px] font-bold text-white hover:bg-indigo-700 cursor-pointer disabled:opacity-50"
                    >
                      Lưu mẫu mới
                    </button>
                    <button
                      type="button"
                      onClick={() => setShowNewPresetForm(false)}
                      className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-[11px] text-slate-600 cursor-pointer"
                    >
                      Hủy
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Tùy chọn nâng cao Task 1 */}
          <div>
            <button
              type="button"
              onClick={() => setShowTask1Advanced((p) => !p)}
              className="inline-flex items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100"
            >
              <Settings2 className="h-3.5 w-3.5 text-slate-500" />
              <span>⚙️ Tùy chọn nâng cao</span>
              <span className="text-slate-400">
                ({model} • {aspectRatio} • Delay {task1DelayMs}ms)
              </span>
              {showTask1Advanced ? (
                <ChevronUp className="h-3.5 w-3.5 text-slate-400" />
              ) : (
                <ChevronDown className="h-3.5 w-3.5 text-slate-400" />
              )}
            </button>

            {showTask1Advanced && (
              <div className="mt-3 space-y-3 rounded-xl border border-slate-200 bg-slate-50 p-4 text-xs">
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                  <label className="space-y-1">
                    <span className="text-slate-500">Model</span>
                    <select
                      disabled={
                        task1.status === 'running' || task1.status === 'paused'
                      }
                      value={model}
                      onChange={(e) => setModel(e.target.value)}
                      className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900"
                    >
                      <option value="Nano Banana Pro">🍌 Nano Banana Pro</option>
                      <option value="Nano Banana 2 Lite">
                        🍌 Nano Banana 2 Lite
                      </option>
                      <option value="Nano Banana 2.1">🍌 Nano Banana 2.1</option>
                      <option value="Imagen 4">Imagen 4</option>
                    </select>
                  </label>

                  <label className="space-y-1">
                    <span className="text-slate-500">Khung hình (Ratio)</span>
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
                      className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900"
                    >
                      <option value="16:9">16:9 Màn hình rộng (Mặc định)</option>
                      <option value="Gốc">Gốc (Original)</option>
                      <option value="3:2">3:2 Ảnh</option>
                      <option value="4:3">4:3 TV</option>
                      <option value="21:9">21:9 Điện ảnh</option>
                      <option value="1:1">1:1 Ảnh đại diện</option>
                      <option value="3:4">3:4 Chân dung</option>
                      <option value="9:16">9:16 Tin bài</option>
                    </select>
                  </label>

                  <label className="space-y-1">
                    <span className="text-slate-500">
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
                      className="mt-2 w-full accent-blue-600"
                    />
                  </label>
                </div>

                <label className="flex cursor-pointer items-center gap-2 text-slate-700 select-none">
                  <input
                    type="checkbox"
                    disabled={
                      task1.status === 'running' || task1.status === 'paused'
                    }
                    checked={skipAiAndExisting}
                    onChange={(e) => setSkipAiAndExisting(e.target.checked)}
                    className="h-4 w-4 rounded border-slate-300 text-blue-600"
                  />
                  Bỏ qua ảnh đã có nút Chia sẻ hoặc đã có lịch sử chỉnh sửa AI
                </label>

                <label className="flex cursor-pointer items-center gap-2 text-slate-700 select-none">
                  <input
                    type="checkbox"
                    disabled={
                      task1.status === 'running' || task1.status === 'paused'
                    }
                    checked={task1StartFromFirst}
                    onChange={(e) => setTask1StartFromFirst(e.target.checked)}
                    className="h-4 w-4 rounded border-slate-300 text-blue-600"
                  />
                  Chạy từ ảnh đầu tiên của dải phim
                </label>

                <label className="flex cursor-pointer items-center gap-2 text-slate-700 select-none">
                  <input
                    type="checkbox"
                    disabled={
                      task1.status === 'running' || task1.status === 'paused'
                    }
                    checked={task1SmartBoundaryStop}
                    onChange={(e) =>
                      setTask1SmartBoundaryStop(e.target.checked)
                    }
                    className="h-4 w-4 rounded border-slate-300 text-blue-600"
                  />
                  Tối ưu ranh giới: Tự động lấy ảnh chưa sửa từ cuối lên &amp; dừng ngay khi chạm vùng ảnh đã xử lý (3 ảnh liên tiếp)
                </label>
              </div>
            )}
          </div>

          {/* Controls + Progress Task 1 */}
          <div className="space-y-3 border-t border-slate-100 pt-4">
            {/* Công tắc Chế độ An Toàn (Safe Sequential Mode) ngay trên nút Bắt đầu */}
            <div
              className={`rounded-xl border px-3.5 py-2.5 transition ${
                safeWaitMode
                  ? 'border-emerald-300 bg-emerald-50/70'
                  : 'border-slate-200 bg-slate-50'
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2.5">
                  <button
                    type="button"
                    role="switch"
                    aria-checked={safeWaitMode}
                    disabled={task1.status === 'running' || task1.status === 'paused'}
                    onClick={() => setSafeWaitMode((p) => !p)}
                    className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors cursor-pointer disabled:opacity-50 ${
                      safeWaitMode ? 'bg-emerald-600' : 'bg-slate-300'
                    }`}
                  >
                    <span
                      className={`inline-block h-4 w-4 transform rounded-full bg-white shadow-xs transition-transform ${
                        safeWaitMode ? 'translate-x-4' : 'translate-x-0.5'
                      }`}
                    />
                  </button>
                  <button
                    type="button"
                    disabled={task1.status === 'running' || task1.status === 'paused'}
                    onClick={() => setSafeWaitMode((p) => !p)}
                    className="text-left text-xs font-bold text-slate-900 cursor-pointer disabled:opacity-60"
                  >
                    🛡️ Chế độ An Toàn: Đợi ảnh hiện tại tạo xong 100% mới chuyển sang hình tiếp theo
                  </button>
                </div>

                <span
                  className={`rounded-full px-2.5 py-0.5 text-[10px] font-bold ${
                    safeWaitMode
                      ? 'bg-emerald-600 text-white'
                      : 'bg-slate-200 text-slate-700'
                  }`}
                >
                  {safeWaitMode ? 'ĐANG BẬT' : 'ĐANG TẮT'}
                </span>
              </div>

              {safeWaitMode ? (
                <div className="mt-2 flex flex-wrap items-center gap-4 border-t border-emerald-200/70 pt-2 text-[11px] text-emerald-950">
                  <label className="inline-flex items-center gap-1.5 font-semibold">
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
                      className="w-16 rounded-lg border border-emerald-300 bg-white px-2 py-0.5 text-center font-mono text-xs font-bold text-slate-900"
                    />
                    <span>giây/ảnh</span>
                  </label>

                  <label className="inline-flex cursor-pointer items-center gap-1.5 font-semibold select-none">
                    <span>Thử lại nếu lỗi:</span>
                    <input
                      type="checkbox"
                      disabled={task1.status === 'running' || task1.status === 'paused'}
                      checked={retryOnGenError}
                      onChange={(e) => setRetryOnGenError(e.target.checked)}
                      className="h-3.5 w-3.5 rounded border-emerald-400 text-emerald-600"
                    />
                    <span>1 lần</span>
                  </label>
                </div>
              ) : (
                <p className="mt-1.5 text-[11px] text-slate-500">
                  ⚡ Chế độ Liên hoàn nhanh: gửi Prompt → nghỉ {task1DelayMs}ms → chuyển ngay sang ảnh kế tiếp.
                </p>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {task1.status !== 'running' && task1.status !== 'paused' && (
                <button
                  type="button"
                  disabled={anyBusy}
                  onClick={() => handleTask1Action('start')}
                  className="inline-flex items-center gap-2 rounded-xl bg-blue-600 px-5 py-2.5 text-sm font-semibold text-white shadow-sm transition hover:bg-blue-700 disabled:opacity-50"
                >
                  <Play className="h-4 w-4 fill-current" />
                  Bắt đầu Công việc 1
                </button>
              )}

              {task1.status === 'running' && (
                <button
                  type="button"
                  onClick={() => handleTask1Action('pause')}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-amber-200 bg-amber-50 px-4 py-2.5 text-sm font-semibold text-amber-800 hover:bg-amber-100"
                >
                  <Pause className="h-4 w-4" />
                  Tạm dừng
                </button>
              )}

              {task1.status === 'paused' && (
                <button
                  type="button"
                  onClick={() => handleTask1Action('resume')}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-blue-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-blue-700"
                >
                  <Play className="h-4 w-4 fill-current" />
                  Tiếp tục
                </button>
              )}

              {(task1.status === 'running' || task1.status === 'paused') && (
                <button
                  type="button"
                  onClick={() => handleTask1Action('stop')}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-rose-200 bg-rose-50 px-4 py-2.5 text-sm font-semibold text-rose-700 hover:bg-rose-100"
                >
                  <Square className="h-4 w-4 fill-current" />
                  Dừng hẳn
                </button>
              )}
            </div>

            <div>
              <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
                <span
                  className={`truncate font-semibold ${
                    task1.step.includes('🛡️')
                      ? 'text-emerald-800'
                      : 'text-slate-700'
                  }`}
                >
                  {task1.step}
                </span>
                <span className="shrink-0 font-semibold text-slate-800">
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
      )}

      {/* VIEW CÔNG VIỆC 2: UPSCALE 2K/4K/1K & DOWNLOAD */}
      {activeTaskTab === 'task2' && (
        <div className="space-y-5">
          <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm space-y-4">
            {/* Bộ chọn 2 Chế Độ Tải Xuống ngay trên thẻ chính */}
            <div className="space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-bold text-slate-800">
                  Chế độ tải xuống
                </span>
                <span
                  className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-medium ${
                    task2.status === 'running' || task2.status === 'paused'
                      ? 'border-blue-200 bg-blue-50 text-blue-700'
                      : 'border-slate-200 bg-slate-50 text-slate-500'
                  }`}
                >
                  Có thể đổi trực tiếp khi đang chạy
                </span>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <button
                  type="button"
                  onClick={() => handleSelectDownloadMode('fast_continue')}
                  aria-pressed={downloadMode === 'fast_continue'}
                  className={`flex items-start gap-3 rounded-xl p-3.5 text-left transition ${
                    downloadMode === 'fast_continue'
                      ? 'border-2 border-blue-600 bg-blue-50/70 shadow-sm'
                      : 'border border-slate-200 bg-slate-50/70 hover:border-slate-300 hover:bg-white'
                  }`}
                >
                  <div
                    className={`mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${
                      downloadMode === 'fast_continue'
                        ? 'bg-blue-600 text-white'
                        : 'bg-white text-slate-600 border border-slate-200'
                    }`}
                  >
                    <Zap className="h-4 w-4" />
                  </div>
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center justify-between gap-1.5">
                      <span className="text-xs font-bold text-slate-900">
                        ⚡ Chế độ 1: Tải nối tiếp nhanh
                      </span>
                      <span className="rounded-md border border-slate-200 bg-white px-1.5 py-0.5 text-[10px] font-semibold text-slate-600">
                        Tối đa {maxConcurrent} luồng ngầm
                      </span>
                    </div>
                    <p className="text-[11px] leading-relaxed text-slate-600">
                      Hiện thông báo đang nâng phân giải là chuyển sang tải hình tiếp theo ngay.
                    </p>
                  </div>
                </button>

                <button
                  type="button"
                  onClick={() => handleSelectDownloadMode('wait_complete')}
                  aria-pressed={downloadMode === 'wait_complete'}
                  className={`flex items-start gap-3 rounded-xl p-3.5 text-left transition ${
                    downloadMode === 'wait_complete'
                      ? 'border-2 border-blue-600 bg-blue-50/70 shadow-sm'
                      : 'border border-slate-200 bg-slate-50/70 hover:border-slate-300 hover:bg-white'
                  }`}
                >
                  <div
                    className={`mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${
                      downloadMode === 'wait_complete'
                        ? 'bg-blue-600 text-white'
                        : 'bg-white text-slate-600 border border-slate-200'
                    }`}
                  >
                    <ShieldCheck className="h-4 w-4" />
                  </div>
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center justify-between gap-1.5">
                      <span className="text-xs font-bold text-slate-900">
                        🛡️ Chế độ 2: Đợi hoàn tất từng hình
                      </span>
                      <span className="rounded-md border border-emerald-200 bg-emerald-50 px-1.5 py-0.5 text-[10px] font-bold text-emerald-700">
                        Khuyên dùng • {waitCompleteTimeoutSec}s
                      </span>
                    </div>
                    <p className="text-[11px] leading-relaxed text-slate-600">
                      Đợi báo hoàn tất và tải file xong hẳn về máy rồi mới chuyển sang hình tiếp theo.
                    </p>
                  </div>
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 sm:items-end">
              <label className="space-y-1.5 text-xs">
                <span className="font-semibold text-slate-800">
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
                  className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-sm font-medium text-slate-900"
                >
                  <option value="2K">
                    2K (Đã tăng độ phân giải) — Mặc định
                  </option>
                  <option value="1K">1K (Kích thước gốc)</option>
                  <option value="4K">4K (Đã tăng độ phân giải)</option>
                </select>
              </label>

              <div className="flex flex-wrap items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() => setShowTask2Advanced((p) => !p)}
                  className="inline-flex items-center gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-xs font-medium text-slate-700 hover:bg-slate-100"
                >
                  <Settings2 className="h-3.5 w-3.5 text-slate-500" />
                  <span>⚙️ Tùy chọn nâng cao</span>
                  <span className="text-slate-400">
                    (Chờ {waitCompleteTimeoutSec}s • {maxConcurrent} luồng • Refresh {refreshOnUpscaleErrorCount}x)
                  </span>
                  {showTask2Advanced ? (
                    <ChevronUp className="h-3.5 w-3.5 text-slate-400" />
                  ) : (
                    <ChevronDown className="h-3.5 w-3.5 text-slate-400" />
                  )}
                </button>
              </div>
            </div>

            {showTask2Advanced && (
              <div className="space-y-3 rounded-xl border border-slate-200 bg-slate-50 p-4 text-xs">
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                  <label className="space-y-1">
                    <span className="text-slate-500">
                      Số luồng nâng 2K ngầm (1–4)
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
                      className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-900"
                    />
                  </label>

                  <label className="space-y-1">
                    <span className="text-slate-500">
                      Refresh khi lỗi tăng phân giải
                    </span>
                    <select
                      disabled={
                        task2.status === 'running' || task2.status === 'paused'
                      }
                      value={refreshOnUpscaleErrorCount}
                      onChange={(e) =>
                        setRefreshOnUpscaleErrorCount(Number(e.target.value))
                      }
                      className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900"
                    >
                      <option value={1}>1 lần</option>
                      <option value={2}>2 lần</option>
                      <option value={3}>3 lần (Mặc định)</option>
                      <option value={4}>4 lần</option>
                      <option value={5}>5 lần</option>
                    </select>
                  </label>

                  <label className="space-y-1">
                    <span className="text-slate-500">
                      Chính sách khi 2K bị nghẽn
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
                      className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900"
                    >
                      <option value="ask">Hỏi tôi chọn 1K hoặc 4K</option>
                      <option value="auto_4k">Tự động chuyển sang 4K</option>
                      <option value="auto_4k_then_1k">
                        Tự thử 4K ➔ nếu lỗi thì xuất 1K
                      </option>
                      <option value="auto_1k">Tự động xuất 1K</option>
                      <option value="skip">Bỏ qua ảnh bị nghẽn</option>
                    </select>
                  </label>
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                  <label className="space-y-1">
                    <span className="text-slate-500">
                      Thư mục lưu riêng trên máy (để trống = Downloads)
                    </span>
                    <input
                      type="text"
                      disabled={
                        task2.status === 'running' || task2.status === 'paused'
                      }
                      value={saveDirectory}
                      onChange={(e) => setSaveDirectory(e.target.value)}
                      placeholder="VD: C:\Users\OS\Downloads\GoogleFlow_2K"
                      className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900"
                    />
                  </label>

                  <label className="space-y-1">
                    <span className="text-slate-500">
                      Thời gian chờ hoàn tất mỗi hình (giây)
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
                      className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-900"
                    />
                  </label>

                  <label className="space-y-1">
                    <span className="text-slate-500">
                      Độ trễ chuyển ảnh ({task2DelayMs}ms)
                    </span>
                    <input
                      type="range"
                      min={300}
                      max={5000}
                      step={100}
                      disabled={
                        task2.status === 'running' || task2.status === 'paused'
                      }
                      value={task2DelayMs}
                      onChange={(e) => setTask2DelayMs(Number(e.target.value))}
                      className="mt-2 w-full accent-blue-600"
                    />
                  </label>
                </div>

                <div className="flex flex-wrap items-center gap-6 pt-1 text-slate-700">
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
                    Chỉ tải ảnh AI tạo (bỏ qua ảnh gốc ban đầu)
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
                    Chạy từ ảnh đầu tiên của dải phim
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
                    Tối ưu ranh giới: Dừng ngay khi đi hết vùng ảnh AI &amp; chạm vùng ảnh gốc chưa sửa (3 ảnh liên tiếp)
                  </label>
                </div>
              </div>
            )}

            {/* Controls + Progress Task 2 */}
            <div className="space-y-3 border-t border-slate-100 pt-4">
              <div className="flex flex-wrap items-center gap-2">
                {task2.status !== 'running' && task2.status !== 'paused' && (
                  <button
                    type="button"
                    disabled={anyBusy}
                    onClick={() => handleTask2Action('start')}
                    className="inline-flex items-center gap-2 rounded-xl bg-blue-600 px-5 py-2.5 text-sm font-semibold text-white shadow-sm transition hover:bg-blue-700 disabled:opacity-50"
                  >
                    <Download className="h-4 w-4" />
                    Bắt đầu Công việc 2
                  </button>
                )}

                {task2.status === 'running' && (
                  <button
                    type="button"
                    onClick={() => handleTask2Action('pause')}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-amber-200 bg-amber-50 px-4 py-2.5 text-sm font-semibold text-amber-800 hover:bg-amber-100"
                  >
                    <Pause className="h-4 w-4" />
                    Tạm dừng
                  </button>
                )}

                {task2.status === 'paused' && (
                  <button
                    type="button"
                    onClick={() => handleTask2Action('resume')}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-blue-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-blue-700"
                  >
                    <Play className="h-4 w-4 fill-current" />
                    Tiếp tục
                  </button>
                )}

                {(task2.status === 'running' || task2.status === 'paused') && (
                  <button
                    type="button"
                    onClick={() => handleTask2Action('stop')}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-rose-200 bg-rose-50 px-4 py-2.5 text-sm font-semibold text-rose-700 hover:bg-rose-100"
                  >
                    <Square className="h-4 w-4 fill-current" />
                    Dừng hẳn
                  </button>
                )}
              </div>

              <div>
                <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
                  <span className="truncate font-medium text-slate-700 pr-2">
                    {task2.step}
                  </span>
                  <div className="flex shrink-0 flex-wrap items-center gap-1.5 font-semibold">
                    <span className="rounded-md border border-blue-200 bg-blue-50 px-2 py-0.5 text-blue-700">
                      {downloadMode === 'fast_continue'
                        ? '⚡ Tải nhanh'
                        : '🛡️ Đợi từng hình'}
                    </span>
                    <span className="rounded-md border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-emerald-700">
                      Đã tải {resolution}: {task2.savedCount ?? task2.processed}
                    </span>
                    <span className="rounded-md border border-purple-200 bg-purple-50 px-2 py-0.5 text-purple-700">
                      4K thay thế: {task2.saved4KCount ?? 0}
                    </span>
                    <span className="rounded-md border border-amber-200 bg-amber-50 px-2 py-0.5 text-amber-800">
                      Chỉ 1K: {task2.saved1KCount ?? 0}
                    </span>
                    <span className="rounded-md border border-slate-200 bg-slate-50 px-2 py-0.5 text-slate-600">
                      Bỏ qua/Lỗi: {task2.skipped + task2.failed}
                      {(task2.inFlightCount ?? 0) > 0
                        ? ` • ngầm ${task2.inFlightCount}`
                        : ''}
                    </span>
                  </div>
                </div>
                <div className="h-2.5 w-full overflow-hidden rounded-full bg-slate-100">
                  <div
                    className="h-full rounded-full bg-blue-600 transition-all duration-300"
                    style={{ width: `${task2Pct}%` }}
                  />
                </div>
              </div>
            </div>
          </section>

          {/* Danh sách file xuất thay thế 1K / 4K */}
          <section className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
            <div className="flex flex-col gap-3 border-b border-slate-200 px-5 py-4">
              <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
                <div>
                  <h3 className="flex items-center gap-2 text-sm font-bold text-slate-900">
                    <AlertTriangle className="h-4 w-4 text-amber-500" />
                    Danh sách file xuất thay thế khi nghẽn 2K ({fallbackRecords.length} file)
                  </h3>
                  <p className="mt-0.5 text-xs text-slate-500">
                    Lưu tại <code className="rounded bg-slate-100 px-1">backend/downloads/flow_fallback_files.json</code> và{' '}
                    <code className="rounded bg-slate-100 px-1">danh_sach_anh_fallback.txt</code>.
                  </p>
                </div>

                <div className="inline-flex rounded-xl border border-slate-200 bg-slate-50 p-0.5 text-xs">
                  <button
                    type="button"
                    onClick={() => setFallbackFilter('all')}
                    className={`rounded-lg px-2.5 py-1 font-medium transition ${
                      fallbackFilter === 'all'
                        ? 'bg-white text-slate-900 shadow-sm'
                        : 'text-slate-500 hover:text-slate-900'
                    }`}
                  >
                    Tất cả ({fallbackRecords.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => setFallbackFilter('1K')}
                    className={`rounded-lg px-2.5 py-1 font-medium transition ${
                      fallbackFilter === '1K'
                        ? 'bg-amber-100 text-amber-800'
                        : 'text-slate-500 hover:text-amber-700'
                    }`}
                  >
                    Chỉ 1K (
                    {
                      fallbackRecords.filter(
                        (r) => r.exportedResolution === '1K',
                      ).length
                    }
                    )
                  </button>
                  <button
                    type="button"
                    onClick={() => setFallbackFilter('4K')}
                    className={`rounded-lg px-2.5 py-1 font-medium transition ${
                      fallbackFilter === '4K'
                        ? 'bg-purple-100 text-purple-800'
                        : 'text-slate-500 hover:text-purple-700'
                    }`}
                  >
                    Chỉ 4K (
                    {
                      fallbackRecords.filter(
                        (r) => r.exportedResolution === '4K',
                      ).length
                    }
                    )
                  </button>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={anyBusy || pending1KCount === 0}
                  onClick={handleRetry1KToHigherRes}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-amber-500 px-3 py-2 text-xs font-semibold text-white shadow-sm transition hover:bg-amber-600 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  Tải lại lên 2K/4K cho các file 1K ({pending1KCount})
                </button>

                <button
                  type="button"
                  disabled={filteredFallbackRecords.length === 0}
                  onClick={() => handleExportFallbackFile('txt')}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                >
                  <FileText className="h-3.5 w-3.5 text-blue-600" />
                  Xuất .TXT
                </button>

                <button
                  type="button"
                  disabled={filteredFallbackRecords.length === 0}
                  onClick={() => handleExportFallbackFile('csv')}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                >
                  <FileSpreadsheet className="h-3.5 w-3.5 text-emerald-600" />
                  Xuất .CSV
                </button>

                <button
                  type="button"
                  disabled={filteredFallbackRecords.length === 0}
                  onClick={handleCopyFallbackNames}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                >
                  <Copy className="h-3.5 w-3.5 text-blue-600" />
                  Copy tên file
                </button>

                <button
                  type="button"
                  disabled={fallbackRecords.length === 0 || anyBusy}
                  onClick={handleClearFallbackRecords}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-medium text-rose-700 hover:bg-rose-100 disabled:opacity-50"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  Xóa lịch sử
                </button>
              </div>
            </div>

            {filteredFallbackRecords.length === 0 ? (
              <div className="px-5 py-6 text-center text-xs text-slate-400">
                Chưa có file nào ở bộ lọc này.
              </div>
            ) : (
              <div className="max-h-72 overflow-x-auto overflow-y-auto">
                <table className="w-full text-left text-xs">
                  <thead className="sticky top-0 border-b border-slate-200 bg-slate-50 text-[11px] uppercase text-slate-500">
                    <tr>
                      <th className="px-4 py-2.5">STT</th>
                      <th className="px-4 py-2.5">Tên ảnh gốc</th>
                      <th className="px-4 py-2.5">Thư mục</th>
                      <th className="px-4 py-2.5">Độ phân giải</th>
                      <th className="px-4 py-2.5">Tên file đã lưu</th>
                      <th className="px-4 py-2.5">Thời gian</th>
                      <th className="px-4 py-2.5 text-right">Thao tác</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 text-slate-700">
                    {filteredFallbackRecords.map((rec, index) => (
                      <tr key={rec.id} className="hover:bg-slate-50">
                        <td className="px-4 py-2.5 text-slate-400">
                          {index + 1}
                        </td>
                        <td className="px-4 py-2.5 font-semibold text-slate-900">
                          {rec.imageName}
                        </td>
                        <td className="px-4 py-2.5 text-slate-600">
                          {rec.collectionName}
                        </td>
                        <td className="px-4 py-2.5">
                          <div className="flex flex-wrap items-center gap-1">
                            {rec.exportedResolution === '4K' ? (
                              <span className="inline-flex items-center rounded-full border border-purple-200 bg-purple-50 px-2.5 py-0.5 text-[11px] font-bold text-purple-700">
                                4K
                              </span>
                            ) : (
                              <span className="inline-flex items-center rounded-full border border-amber-200 bg-amber-50 px-2.5 py-0.5 text-[11px] font-bold text-amber-800">
                                1K
                              </span>
                            )}
                            {rec.resolvedTo2K && (
                              <span className="inline-flex items-center rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[10px] font-semibold text-emerald-700">
                                Đã lên 2K
                              </span>
                            )}
                          </div>
                        </td>
                        <td
                          className="max-w-[220px] truncate px-4 py-2.5 font-mono text-[11px] text-slate-700"
                          title={rec.savedFileName}
                        >
                          {rec.savedFileName}
                        </td>
                        <td className="px-4 py-2.5 whitespace-nowrap text-slate-500">
                          {rec.timestamp}
                        </td>
                        <td className="px-4 py-2.5 text-right">
                          <button
                            type="button"
                            onClick={() =>
                              handleOpenFallbackUrlOnChrome(rec.editUrl)
                            }
                            className="inline-flex items-center gap-1 rounded-lg border border-blue-200 bg-blue-50 px-2.5 py-1 text-[11px] font-medium text-blue-700 hover:bg-blue-100"
                          >
                            <ExternalLink className="h-3 w-3" />
                            Mở ảnh trên Chrome
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>
      )}

      {/* Nhật ký Google Flow nền sáng */}
      <section className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
        <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3">
          <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
            <Terminal className="h-4 w-4 text-blue-600" />
            Nhật ký Google Flow
          </div>
          <div className="flex items-center gap-3">
            <span className="text-xs text-slate-500">{logs.length} dòng</span>
            {logs.length > 0 && (
              <button
                type="button"
                onClick={() => clearGoogleFlowLogs().then(() => setLogs([]))}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs text-slate-600 hover:bg-slate-50"
              >
                <Trash2 className="h-3 w-3" />
                Xóa log
              </button>
            )}
          </div>
        </div>

        <div
          ref={logBoxRef}
          className="h-60 overflow-y-auto bg-slate-50 p-4 font-mono text-xs leading-relaxed text-slate-700"
        >
          {logs.length === 0 ? (
            <div className="text-slate-400">
              Chưa có nhật ký. Hãy gắn vào Chrome làm việc (9222) và nhấn Bắt đầu Công việc 1 hoặc 2...
            </div>
          ) : (
            logs.map((entry, idx) => (
              <div
                key={idx}
                className="mb-1.5 flex items-start gap-2 break-words"
              >
                <span
                  className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${
                    entry.level === 'success'
                      ? 'bg-emerald-500'
                      : entry.level === 'warn'
                        ? 'bg-amber-500'
                        : entry.level === 'error'
                          ? 'bg-rose-500'
                          : 'bg-blue-500'
                  }`}
                />
                <span className="shrink-0 text-slate-400">
                  [{entry.timestamp}]
                </span>
                <span className="shrink-0 rounded border border-slate-200 bg-white px-1.5 py-0.5 text-[10px] uppercase text-slate-600">
                  {entry.task}
                </span>
                <span
                  className={
                    entry.level === 'success'
                      ? 'font-medium text-emerald-700'
                      : entry.level === 'warn'
                        ? 'text-amber-700'
                        : entry.level === 'error'
                          ? 'font-medium text-rose-700'
                          : 'text-slate-700'
                  }
                >
                  {entry.message}
                </span>
              </div>
            ))
          )}
        </div>
      </section>

      {/* Hộp thoại Báo cáo Hoàn thành */}
      {completionModal && (
        <div
          onClick={() => setCompletionModal(null)}
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4 backdrop-blur-sm"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-2xl"
          >
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-3">
                <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-emerald-100 text-emerald-700">
                  <CheckCircle2 className="h-6 w-6" />
                </div>
                <h3 className="text-base font-bold text-slate-900">
                  {completionModal.title}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setCompletionModal(null)}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <p className="mt-4 text-sm text-slate-700">
              {completionModal.message}
            </p>

            <div className="mt-4 grid grid-cols-2 gap-2 rounded-xl border border-slate-200 bg-slate-50 p-3 text-center text-xs sm:grid-cols-4">
              <div>
                <div className="text-slate-500">Đã xử lý</div>
                <div className="mt-0.5 text-base font-bold text-emerald-700">
                  {completionModal.state.savedCount ??
                    completionModal.state.processed}
                </div>
              </div>
              <div>
                <div className="text-slate-500">Tải 4K</div>
                <div className="mt-0.5 text-base font-bold text-purple-700">
                  {completionModal.state.saved4KCount ?? 0}
                </div>
              </div>
              <div>
                <div className="text-slate-500">Chỉ 1K</div>
                <div className="mt-0.5 text-base font-bold text-amber-700">
                  {completionModal.state.saved1KCount ?? 0}
                </div>
              </div>
              <div>
                <div className="text-slate-500">Bỏ qua/Lỗi</div>
                <div className="mt-0.5 text-base font-bold text-blue-700">
                  {completionModal.state.skipped + completionModal.state.failed}
                </div>
              </div>
            </div>

            <button
              type="button"
              onClick={() => setCompletionModal(null)}
              className="mt-5 w-full rounded-xl bg-blue-600 py-2.5 text-sm font-semibold text-white hover:bg-blue-700"
            >
              Đóng báo cáo
            </button>
          </div>
        </div>
      )}

      {/* Hộp thoại Chọn Xuất 1K / 4K Khi 2K Bị Nghẽn */}
      {pendingFallbackPrompt && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4 backdrop-blur-sm">
          <div className="w-full max-w-lg rounded-2xl border-2 border-amber-400 bg-white p-6 shadow-2xl">
            <div className="flex items-start gap-3">
              <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-amber-100 text-amber-700">
                <AlertTriangle className="h-6 w-6" />
              </div>
              <div>
                <h3 className="text-base font-bold text-slate-900">
                  {pendingFallbackPrompt.fourKAlsoFailed
                    ? 'Cả 2K và 4K đều đang bị nghẽn trên Google Flow'
                    : 'Ảnh 2K bị nghẽn — Chọn xuất 1K hoặc 4K thay thế'}
                </h3>
                <p className="mt-1 text-xs text-slate-500">
                  Luồng đang tạm dừng tại tấm ảnh này để chờ quyết định của bạn.
                </p>
              </div>
            </div>

            {pendingFallbackPrompt.fourKAlsoFailed && (
              <div className="mt-3 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs font-medium text-rose-800">
                ⚠️ Cả 2K và 4K đều đang bị nghẽn trên Google Flow. Khuyên dùng xuất bản 1K (tải ngay không nghẽn) hoặc bỏ qua ảnh này.
              </div>
            )}

            <div className="mt-4 space-y-2 rounded-xl border border-slate-200 bg-slate-50 p-3.5 text-xs">
              <div className="flex justify-between gap-2">
                <span className="text-slate-500">Tên ảnh:</span>
                <span className="font-bold text-slate-900">
                  {pendingFallbackPrompt.imageName}
                </span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-slate-500">Thư mục:</span>
                <span className="font-medium text-slate-800">
                  {pendingFallbackPrompt.collectionName}
                </span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-slate-500">Trạng thái lỗi:</span>
                <span className="text-right font-medium text-rose-700">
                  {pendingFallbackPrompt.errorMessage} (sau{' '}
                  {pendingFallbackPrompt.retryRoundsDone} đợt Refresh)
                </span>
              </div>
            </div>

            <div className="mt-4 flex flex-col gap-2.5">
              <button
                type="button"
                onClick={() => handleReplyResolutionFallback('4K')}
                className={`w-full rounded-xl px-4 py-2.5 text-left text-xs font-semibold transition ${
                  pendingFallbackPrompt.fourKAlsoFailed
                    ? 'border border-purple-200 bg-purple-50 text-purple-800 hover:bg-purple-100'
                    : 'bg-purple-600 text-white shadow-sm hover:bg-purple-700'
                }`}
              >
                🟣 Xuất bản 4K (Đã tăng độ phân giải)
              </button>

              <button
                type="button"
                onClick={() => handleReplyResolutionFallback('1K')}
                className={`w-full rounded-xl px-4 py-2.5 text-left text-xs font-semibold transition ${
                  pendingFallbackPrompt.fourKAlsoFailed
                    ? 'bg-amber-500 text-white ring-2 ring-amber-300 shadow-sm hover:bg-amber-600'
                    : 'bg-amber-500 text-white hover:bg-amber-600'
                }`}
              >
                🟡 Xuất bản 1K (Kích thước gốc - Tải ngay không nghẽn)
              </button>

              <button
                type="button"
                onClick={() => handleReplyResolutionFallback('retry_2K')}
                className="w-full rounded-xl border border-blue-200 bg-blue-50 px-4 py-2.5 text-left text-xs font-semibold text-blue-800 transition hover:bg-blue-100"
              >
                🔄 Thử Refresh &amp; tải lại 2K thêm 1 đợt
              </button>

              <button
                type="button"
                onClick={() => handleReplyResolutionFallback('skip')}
                className="w-full rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-left text-xs font-semibold text-slate-700 transition hover:bg-slate-50"
              >
                ⏭️ Bỏ qua ảnh này
              </button>
            </div>

            <label className="mt-4 flex cursor-pointer items-center gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5 text-xs text-slate-700 select-none">
              <input
                type="checkbox"
                checked={applyToAllFallback}
                onChange={(e) => setApplyToAllFallback(e.target.checked)}
                className="h-4 w-4 rounded border-slate-300 text-blue-600"
              />
              Áp dụng lựa chọn này tự động cho tất cả các ảnh bị nghẽn 2K tiếp theo
            </label>
          </div>
        </div>
      )}
        </>
      )}

      <PromptLibraryModal
        open={promptLibraryModalOpen}
        initialTemplateId={selectedPresetId}
        onClose={() => setPromptLibraryModalOpen(false)}
        onNotify={onNotify}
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
