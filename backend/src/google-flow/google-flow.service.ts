import {
  BadRequestException,
  Injectable,
  Logger,
  Optional,
} from '@nestjs/common';
import axios from 'axios';
import { spawn } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { Browser, Locator, Page } from 'playwright-core';
import { ActivityLogService } from '../activity-log/activity-log.service';
import { Chrome9222ManagerService } from '../common/chrome-9222-manager.service';
import {
  resolveAppProfileDir,
} from '../common/chrome-profile.util';
import { KeepAwakeJigglerService } from '../overnight-mode/keep-awake-jiggler.service';
import { OvernightModeService } from '../overnight-mode/overnight-mode.service';
import { AsyncJobService } from '../queue/async-job.service';
import { FailureTraceRecorderService } from '../automation-core/failure-trace-recorder.service';
import { FlowFallbackStoreService } from './flow-fallback-store.service';
import { FlowNavigationSubservice } from './subservices/flow-navigation.subservice';
import { FlowPromptRunnerSubservice } from './subservices/flow-prompt-runner.subservice';
import { EditorImageInfo, FlowHostCallbacks } from './subservices/flow-subservice.types';
import {
  BrowserDownloadSessionController,
  FlowUpscaleDownloaderSubservice,
  normalizeFlowDownloadedFilename,
  resolveChromeDownloadDirs,
} from './subservices/flow-upscale-downloader.subservice';
import { detectFolderCodeFromPath } from './nano-banana-prompts';
import { GoogleFlowGateway } from './google-flow.gateway';
import { PromptLibraryService } from './prompt-library.service';
import {
  AskResolutionFallbackPayload,
  CdpStatusResponse,
  FallbackResolutionChoice,
  FallbackResolutionPolicy,
  FlowFallbackRecord,
  FlowGlobalState,
  FlowLogEntry,
  FlowTabInfo,
  FlowTask1Config,
  FlowTask2Config,
  FlowTaskState,
  HarvestChromeDownloadsRequest,
  HarvestChromeDownloadsResponse,
  HarvestedFileRecord,
  PendingChromeDownloadItem,
  PendingChromeDownloadsResponse,
  ReplyResolutionFallbackPayload,
  Task2DownloadMode,
} from './google-flow.types';
import {
  FlowGenerationProbe,
  PreSubmitSnapshot,
  isAspectRatioPortraitDrift,
} from './safe-wait-evaluator';
import {
  Banana3SessionCache,
  FLOW_DEFAULT_MODEL,
  FlowNativeResolution,
  FlowThinkingLevel,
} from './flow-popover.utils';

interface TaskController {
  paused: boolean;
  stopped: boolean;
  resumeResolver: (() => void) | null;
}

interface GridMediaCandidate {
  x: number;
  y: number;
  clickX: number;
  clickY: number;
  width: number;
  height: number;
  label: string;
}

interface FilmstripThumb {
  src: string;
  label?: string;
  isBusy?: boolean;
  hasLoadedImg?: boolean;
  inViewport?: boolean;
  domIndex?: number;
  centerX: number;
  centerY: number;
  left: number;
  area: number;
  hasActiveAttr: boolean;
}

interface FilmstripScanResult {
  thumbs: FilmstripThumb[];
  container: {
    centerX: number;
    centerY: number;
    left?: number;
    right?: number;
    width?: number;
    scrollLeft: number;
    scrollWidth: number;
    clientWidth: number;
  } | null;
}

const DEFAULT_TASK_STATE = (): FlowTaskState => ({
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
});

@Injectable()
export class GoogleFlowService {
  private readonly logger = new Logger(GoogleFlowService.name);
  private readonly workingProfileDir = resolveAppProfileDir(
    'google-flow-chrome-profile',
  );

  private cdpState: CdpStatusResponse = {
    connected: false,
    cdpUrl: 'http://127.0.0.1:9222',
    flowTabs: [],
    allTabsCount: 0,
    message: 'Chưa kiểm tra kết nối Chrome (9222)',
  };

  private activeTask2DownloadMode: Task2DownloadMode = 'wait_complete';
  private lastTask2OutputDir = '';
  private lastHarvestOutputDir = '';
  private task1State: FlowTaskState = DEFAULT_TASK_STATE();
  private task2State: FlowTaskState = {
    ...DEFAULT_TASK_STATE(),
    downloadMode: 'wait_complete',
  };
  private logs: FlowLogEntry[] = [];

  private task1Ctrl: TaskController = {
    paused: false,
    stopped: false,
    resumeResolver: null,
  };
  private task2Ctrl: TaskController = {
    paused: false,
    stopped: false,
    resumeResolver: null,
  };

  private pendingFallbackPrompt: AskResolutionFallbackPayload | null = null;
  private pendingFallbackResolver:
    | ((
        reply:
          | { choice: FallbackResolutionChoice; applyToAll?: boolean }
          | '__STOPPED__',
      ) => void)
    | null = null;

  constructor(
    private readonly gateway: GoogleFlowGateway,
    private readonly flowFallbackStore: FlowFallbackStoreService,
    private readonly chrome9222: Chrome9222ManagerService,
    private readonly flowNav: FlowNavigationSubservice,
    private readonly flowPrompt: FlowPromptRunnerSubservice,
    private readonly flowUpscale: FlowUpscaleDownloaderSubservice,
    @Optional() private readonly activityLog?: ActivityLogService,
    @Optional() private readonly overnightMode?: OvernightModeService,
    @Optional() private readonly keepAwake?: KeepAwakeJigglerService,
    @Optional() private readonly asyncJob?: AsyncJobService,
    @Optional() private readonly traceRecorder?: FailureTraceRecorderService,
    @Optional() private readonly promptLibrary?: PromptLibraryService,
  ) {
    fs.mkdirSync(this.workingProfileDir, { recursive: true });
    this.gateway.registerStateProvider(() => this.getState());
    this.gateway.registerFallbackReplyHandler((payload) =>
      this.replyResolutionFallback(payload),
    );
    this.gateway.registerSetModeHandler((mode) =>
      this.setTask2DownloadMode(mode),
    );
  }

  private createFlowHostCallbacks(): FlowHostCallbacks {
    return {
      addLog: (task, level, message) => this.addLog(task, level, message),
      checkPauseOrStop: (ctrl) => this.checkPauseOrStop(ctrl),
      interruptibleSleep: (ctrl, ms) => this.interruptibleSleep(ctrl, ms),
      setTask1Step: (stepText) => {
        this.task1State.step = stepText;
        this.gateway.emitTask1({ ...this.task1State });
      },
      setTask2Step: (stepText) => {
        this.task2State.step = stepText;
        this.gateway.emitTask2({ ...this.task2State });
      },
      getTask2Ctrl: () => this.task2Ctrl,
      checkInEditor: (page) => this.isInEditorView(page),
    };
  }

  private getLiveTask2DownloadMode(): Task2DownloadMode {
    return this.activeTask2DownloadMode;
  }

  setTask2DownloadMode(mode: Task2DownloadMode): {
    downloadMode: Task2DownloadMode;
    state: FlowTaskState;
  } {
    if (mode !== 'fast_continue' && mode !== 'wait_complete') {
      throw new BadRequestException(
        'Chế độ tải xuống không hợp lệ (chỉ hỗ trợ fast_continue hoặc wait_complete).',
      );
    }
    this.activeTask2DownloadMode = mode;
    this.task2State.downloadMode = mode;
    this.gateway.emitTask2({ ...this.task2State });
    this.addLog(
      'task2',
      'info',
      mode === 'fast_continue'
        ? 'Đã chuyển trực tiếp sang Chế độ 1: Tải nối tiếp nhanh (áp dụng ngay lập tức!)'
        : 'Đã chuyển trực tiếp sang Chế độ 2: Đợi hoàn tất từng hình (áp dụng ngay lập tức!)',
    );
    return {
      downloadMode: this.activeTask2DownloadMode,
      state: this.task2State,
    };
  }

  getLatestFlowOutputDir(): string {
    for (const dir of [this.lastHarvestOutputDir, this.lastTask2OutputDir]) {
      if (dir && fs.existsSync(dir)) return dir;
    }
    return '';
  }

  getState(): FlowGlobalState {
    return {
      cdp: this.cdpState,
      task1: this.task1State,
      task2: this.task2State,
      logs: this.logs,
      pendingFallbackPrompt: this.pendingFallbackPrompt,
      fallbackRecords: this.flowFallbackStore.getAll(),
    };
  }

  getFallbackRecords(): FlowFallbackRecord[] {
    return this.flowFallbackStore.getAll();
  }

  clearFallbackRecords(): FlowFallbackRecord[] {
    const cleared = this.flowFallbackStore.clearAll();
    this.gateway.emitFallbackRecords(cleared);
    return cleared;
  }

  replyResolutionFallback(
    payload: ReplyResolutionFallbackPayload,
  ): { accepted: boolean } {
    if (!this.pendingFallbackResolver) {
      return { accepted: false };
    }
    if (
      payload?.requestId &&
      this.pendingFallbackPrompt &&
      payload.requestId !== this.pendingFallbackPrompt.requestId
    ) {
      return { accepted: false };
    }
    const resolver = this.pendingFallbackResolver;
    this.pendingFallbackResolver = null;
    this.pendingFallbackPrompt = null;
    this.gateway.emitAskResolutionFallback(null);
    resolver({
      choice: payload.choice,
      applyToAll: Boolean(payload.applyToAll),
    });
    return { accepted: true };
  }

  private async askUserForResolutionFallback(input: {
    imageName: string;
    editUrl: string;
    collectionName: string;
    errorMessage: string;
    retryRoundsDone: number;
    fourKAlsoFailed?: boolean;
  }): Promise<{ choice: FallbackResolutionChoice; applyToAll?: boolean }> {
    await this.checkPauseOrStop(this.task2Ctrl);

    const promptPayload: AskResolutionFallbackPayload = {
      requestId: `askres_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      imageName: input.imageName,
      editUrl: input.editUrl,
      collectionName: input.collectionName,
      errorMessage: input.errorMessage,
      retryRoundsDone: input.retryRoundsDone,
      fourKAlsoFailed: Boolean(input.fourKAlsoFailed),
    };

    this.pendingFallbackPrompt = promptPayload;
    this.task2State.step = input.fourKAlsoFailed
      ? `Cả 2K & 4K đều nghẽn tại "${input.imageName}" — Đang chờ bạn chọn xuất 1K hoặc bỏ qua...`
      : `Ảnh "${input.imageName}" bị nghẽn 2K — Đang chờ bạn chọn xuất 1K hoặc 4K...`;
    this.gateway.emitTask2({ ...this.task2State });
    this.gateway.emitAskResolutionFallback(promptPayload);

    const decision = await new Promise<
      { choice: FallbackResolutionChoice; applyToAll?: boolean } | '__STOPPED__'
    >((resolve) => {
      this.pendingFallbackResolver = resolve;
    });

    this.pendingFallbackPrompt = null;
    this.pendingFallbackResolver = null;
    this.gateway.emitAskResolutionFallback(null);

    if (decision === '__STOPPED__' || this.task2Ctrl.stopped) {
      throw new Error('__STOPPED__');
    }
    return decision;
  }

  clearLogs(): { cleared: boolean } {
    this.logs = [];
    this.gateway.emitCdp(this.cdpState);
    return { cleared: true };
  }

  private normalizeCdpUrl(raw?: string): string {
    return this.chrome9222.resolveEffectiveCdpUrl(raw);
  }

  private isFlowUrl(url: string): boolean {
    const lower = (url || '').toLowerCase();
    return (
      lower.includes('flow.google.com') ||
      lower.includes('labs.google/fx/tools/flow')
    );
  }

  private sessionConfigCache: Banana3SessionCache = {
    configured: false,
    model: FLOW_DEFAULT_MODEL,
    aspectRatio: '16:9',
    resolution: '2K',
    thinkingLevel: 'medium',
  };

  private isWorkingCollectionOrEditUrl(url: string): boolean {
    return /\/(project|collection|edit)\//i.test(url || '');
  }

  private formatTime(): string {
    return new Date().toLocaleTimeString('vi-VN', { hour12: false });
  }

  private addLog(
    task: FlowLogEntry['task'],
    level: FlowLogEntry['level'],
    message: string,
  ) {
    const entry: FlowLogEntry = {
      timestamp: this.formatTime(),
      task,
      level,
      message,
    };
    this.logs.push(entry);
    if (this.logs.length > 600) {
      this.logs.shift();
    }
    this.gateway.emitLog(entry);
    this.logger.log(`[${task}/${level}] ${message}`);
  }

  async checkCdpStatus(
    rawCdpUrl?: string,
    preferredTabId?: string,
  ): Promise<CdpStatusResponse> {
    const cdpUrl = this.normalizeCdpUrl(rawCdpUrl);
    const v = await this.chrome9222.getStatus(cdpUrl);

    if (!v.alive) {
      const res: CdpStatusResponse = {
        ok: false,
        connected: false,
        reason: 'not_running',
        detailReason: v.detailReason,
        isGhostProcess: false,
        ghostPid: null,
        hwnd: null,
        mainWindowHandle: null,
        pid: null,
        isHeadless: false,
        bounds: null,
        tabsCount: 0,
        cdpUrl: v.cdpUrl,
        flowTabs: [],
        allTabsCount: 0,
        message: `Chưa phát hiện cửa sổ Chrome làm việc trên cổng ${v.port}.`,
      };
      this.cdpState = res;
      this.gateway.emitCdp(res);
      return res;
    }

    const flowTabs: FlowTabInfo[] = v.pages
      .filter((t) => this.isFlowUrl(t.url))
      .map((t) => {
        const isCollection = this.isWorkingCollectionOrEditUrl(t.url);
        const cleanTitle = (t.title || 'Google Flow')
          .replace(/\s*[-|]\s*(Google\s*)?Flow.*$/i, '')
          .trim();
        return {
          id: t.id,
          title: t.title || 'Google Flow',
          url: t.url,
          isFlow: true,
          isCollection,
          collectionName: isCollection ? cleanTitle || undefined : undefined,
        };
      });

    const selectedTab =
      (preferredTabId && flowTabs.find((t) => t.id === preferredTabId)) ||
      flowTabs[0];

    if (!v.connected || !v.visible || v.isHeadless || !v.hwnd) {
      const res: CdpStatusResponse = {
        ok: false,
        connected: false,
        reason: 'hidden_or_headless_process',
        detailReason: v.detailReason,
        isGhostProcess: v.isGhostProcess,
        ghostPid: v.ghostPid,
        hwnd: v.hwnd,
        mainWindowHandle: v.mainWindowHandle,
        pid: v.pid,
        isHeadless: v.isHeadless,
        bounds: v.bounds,
        activeUrl: v.activeUrl,
        tabsCount: v.tabsCount,
        cdpUrl: v.cdpUrl,
        flowTabs,
        allTabsCount: v.allTabsCount,
        selectedTab,
        message:
          v.errorDetail ||
          v.message ||
          `Cổng Chrome ${v.port} đang bị tiến trình ẩn hoặc không phản hồi CDP. Hệ thống sẽ tự động thu hồi khi chạy hoặc bấm "Mở Chrome".`,
      };
      this.cdpState = res;
      this.gateway.emitCdp(res);
      return res;
    }

    const res: CdpStatusResponse = {
      ok: true,
      connected: true,
      reason: 'ready',
      detailReason: v.detailReason,
      isGhostProcess: false,
      ghostPid: null,
      hwnd: v.hwnd,
      mainWindowHandle: v.hwnd,
      pid: v.pid,
      isHeadless: false,
      bounds: v.bounds,
      activeUrl: v.activeUrl,
      tabsCount: v.allTabsCount,
      cdpUrl: v.cdpUrl,
      flowTabs,
      allTabsCount: v.allTabsCount,
      selectedTab,
      message: selectedTab
        ? `Đã gắn vào Chrome cổng ${v.port} thật (PID=${v.pid}, HWND=${v.hwnd}, ${flowTabs.length} tab Google Flow)`
        : `Chrome cổng ${v.port} đang mở (PID=${v.pid}, HWND=${v.hwnd}, ${v.allTabsCount} tab) nhưng chưa thấy tab flow.google.com`,
    };
    this.cdpState = res;
    this.gateway.emitCdp(res);
    return res;
  }

  async launchWorkingChrome(
    rawCdpUrl?: string,
    customTargetUrl?: string,
    forceRestart = false,
  ): Promise<CdpStatusResponse> {
    const cdpUrl = this.normalizeCdpUrl(rawCdpUrl);
    const startUrl = (customTargetUrl || '').trim() || 'https://flow.google.com';
    const launched = await this.chrome9222.openOrFocusChrome9222(startUrl, {
      cdpUrl,
      forceRestart,
      preferredUrlMatcher: (u) => this.isFlowUrl(u),
      onLog: (level, msg) => this.addLog('system', level, msg),
    });

    return this.checkCdpStatus(
      launched.cdpUrl || this.chrome9222.getActiveCdpUrl(),
    );
  }

  private async connectToFlowPage(
    cdpUrl: string,
    targetTabId?: string,
  ): Promise<{ browser: Browser; page: Page }> {
    const cleanUrl = this.normalizeCdpUrl(cdpUrl);
    const healthyStatus = await this.chrome9222.ensureHealthyBrowser(
      'https://flow.google.com',
      {
        cdpUrl: cleanUrl,
        preferredUrlMatcher: (u) => this.isFlowUrl(u),
        onLog: (level, msg) => this.addLog('system', level, msg),
      },
    );

    const conn = await this.chrome9222.connectCdpBrowser({
      cdpUrl: healthyStatus.cdpUrl,
      autoHeal: false,
      timeoutMs: 30000,
    });
    const browser = conn.browser;

    try {
      const pages = browser.contexts().flatMap((ctx) => ctx.pages());
      if (pages.length === 0) {
        throw new BadRequestException(
          'Không tìm thấy tab nào trong Chrome đang mở.',
        );
      }

      let chosenPage: Page | undefined;

      if (targetTabId) {
        for (const p of pages) {
          if (!this.isFlowUrl(p.url())) continue;
          try {
            const cdp = await p.context().newCDPSession(p);
            const info = (await (cdp as any).send('Target.getTargetInfo')) as {
              targetInfo?: { targetId?: string };
            };
            await cdp.detach().catch(() => undefined);
            if (info?.targetInfo?.targetId === targetTabId) {
              chosenPage = p;
              break;
            }
          } catch {
            // Bỏ qua nếu không đọc được targetInfo
          }
        }
      }

      if (!chosenPage) {
        chosenPage = pages.find((p) => this.isFlowUrl(p.url()));
      }

      if (!chosenPage) {
        throw new BadRequestException(
          'Không tìm thấy tab nào đang mở flow.google.com trong cửa sổ Chrome làm việc. Vui lòng mở sẵn thư mục dự án Google Flow trên Chrome.',
        );
      }

      await chosenPage.bringToFront();
      return { browser, page: chosenPage };
    } catch (err) {
      await conn.disconnect();
      throw err;
    }
  }

  // ==================== ĐIỀU KHIỂN TASK 1 & TASK 2 ====================

  private assertIdleBeforeStart() {
    if (
      this.task1State.status === 'running' ||
      this.task1State.status === 'paused' ||
      this.task2State.status === 'running' ||
      this.task2State.status === 'paused'
    ) {
      throw new BadRequestException(
        'Đang có một công việc tự động khác chạy hoặc tạm dừng trên Chrome. Vui lòng Dừng hẳn trước khi bắt đầu công việc mới.',
      );
    }
  }

  async startTask1(config: FlowTask1Config): Promise<FlowTaskState> {
    this.assertIdleBeforeStart();
    if (!config.prompt || !config.prompt.trim()) {
      throw new BadRequestException(
        'Vui lòng nhập câu lệnh Prompt trước khi chạy.',
      );
    }

    this.task1Ctrl = { paused: false, stopped: false, resumeResolver: null };
    this.task1State = {
      status: 'running',
      step: 'Đang gắn vào tab Google Flow trên Chrome...',
      processed: 0,
      total: 0,
      failed: 0,
      skipped: 0,
      currentItemName: '',
      startedAt: Date.now(),
    };
    this.gateway.emitTask1({ ...this.task1State });
    const isOvernight = Boolean(this.overnightMode?.isOvernightEnabled());
    const deepProfile = this.overnightMode?.getDeepProfile();
    const isSafeMode = isOvernight ? true : (config.safeWaitMode ?? true);
    const maxTimeoutSec = Math.min(
      600,
      Math.max(
        isOvernight ? deepProfile?.flowMaxWaitSec || 420 : 30,
        Math.round(config.maxWaitTimeoutSec ?? (isOvernight ? 420 : 180)),
      ),
    );
    const effectiveConfig: FlowTask1Config = isOvernight
      ? {
          ...config,
          safeWaitMode: true,
          maxWaitTimeoutSec: maxTimeoutSec,
          retryOnGenError: true,
        }
      : config;
    this.addLog(
      'task1',
      'info',
      `Bắt đầu Công việc 1 (${
        isSafeMode
          ? `Chế độ An Toàn - Đợi tạo xong 100%, chờ tối đa ${maxTimeoutSec}s/ảnh${
              isOvernight ? ' (Xuyên Đêm)' : ''
            }`
          : `Chế độ Liên hoàn nhanh, Delay: ${config.delayMs}ms`
      } • Model: ${config.model}, Khung: ${config.aspectRatio})`,
    );

    this.asyncJob?.startJob('google_flow_task1', 0, {
      model: config.model,
      aspectRatio: config.aspectRatio,
    });
    void this.runTask1AutoPrompt(effectiveConfig);
    return this.task1State;
  }

  pauseTask1(): FlowTaskState {
    if (this.task1State.status === 'running') {
      this.task1Ctrl.paused = true;
      this.task1State.status = 'paused';
      this.task1State.step = 'Đã tạm dừng (giữ nguyên vị trí & ảnh đã xử lý)';
      this.gateway.emitTask1({ ...this.task1State });
      this.addLog('task1', 'warn', 'Đã tạm dừng Công việc 1.');
    }
    return this.task1State;
  }

  resumeTask1(): FlowTaskState {
    if (this.task1State.status === 'paused') {
      this.task1Ctrl.paused = false;
      this.task1State.status = 'running';
      this.task1State.step = 'Đang tiếp tục Công việc 1...';
      if (this.task1Ctrl.resumeResolver) {
        const res = this.task1Ctrl.resumeResolver;
        this.task1Ctrl.resumeResolver = null;
        res();
      }
      this.gateway.emitTask1({ ...this.task1State });
      this.addLog('task1', 'info', 'Tiếp tục Công việc 1 từ tấm ảnh tiếp theo.');
    }
    return this.task1State;
  }

  stopTask1(): FlowTaskState {
    if (
      this.task1State.status === 'running' ||
      this.task1State.status === 'paused'
    ) {
      this.task1Ctrl.stopped = true;
      this.task1Ctrl.paused = false;
      if (this.task1Ctrl.resumeResolver) {
        const res = this.task1Ctrl.resumeResolver;
        this.task1Ctrl.resumeResolver = null;
        res();
      }
      this.task1State.status = 'stopped';
      this.task1State.step = 'Đã dừng hẳn theo yêu cầu';
      this.task1State.completedAt = Date.now();
      this.gateway.emitTask1({ ...this.task1State });
      this.addLog('task1', 'warn', 'Đã dừng hẳn Công việc 1.');
    }
    return this.task1State;
  }

  async startTask2(config: FlowTask2Config): Promise<FlowTaskState> {
    this.assertIdleBeforeStart();

    this.task2Ctrl = { paused: false, stopped: false, resumeResolver: null };
    this.pendingFallbackPrompt = null;
    this.pendingFallbackResolver = null;
    this.gateway.emitAskResolutionFallback(null);

    const initialMode: Task2DownloadMode =
      config.downloadMode === 'fast_continue'
        ? 'fast_continue'
        : 'wait_complete';
    const waitTimeoutSec = Math.min(
      300,
      Math.max(20, Math.round(config.waitCompleteTimeoutSec ?? 90)),
    );
    this.activeTask2DownloadMode = initialMode;
    this.asyncJob?.startJob('google_flow_task2', 0, {
      resolution: config.resolution,
      downloadMode: initialMode,
    });

    this.task2State = {
      status: 'running',
      step: 'Đang gắn vào tab Google Flow trên Chrome...',
      processed: 0,
      total: 0,
      failed: 0,
      skipped: 0,
      triggeredCount: 0,
      savedCount: 0,
      saved4KCount: 0,
      inFlightCount: 0,
      saved1KCount: 0,
      downloadMode: initialMode,
      currentItemName: '',
      startedAt: Date.now(),
    };
    this.gateway.emitTask2({ ...this.task2State });
    this.addLog(
      'task2',
      'info',
      `Bắt đầu Công việc 2 (Chế độ: ${initialMode === 'fast_continue' ? 'Tải nối tiếp nhanh' : `Đợi hoàn tất từng hình, chờ tối đa ${waitTimeoutSec}s`}, Độ phân giải: ${config.resolution}, Luồng ngầm: ${config.maxConcurrent ?? 3}, Chính sách nghẽn 2K: ${config.fallbackPolicy ?? 'ask'}, Delay: ${config.delayMs}ms)`,
    );

    void this.runTask2AutoDownload2K(config);
    return this.task2State;
  }

  pauseTask2(): FlowTaskState {
    if (this.task2State.status === 'running') {
      this.task2Ctrl.paused = true;
      this.task2State.status = 'paused';
      this.task2State.step = 'Đã tạm dừng (giữ nguyên danh sách đã tải)';
      this.gateway.emitTask2({ ...this.task2State });
      this.addLog('task2', 'warn', 'Đã tạm dừng Công việc 2.');
    }
    return this.task2State;
  }

  resumeTask2(): FlowTaskState {
    if (this.task2State.status === 'paused') {
      this.task2Ctrl.paused = false;
      this.task2State.status = 'running';
      this.task2State.step = 'Đang tiếp tục Công việc 2...';
      if (this.task2Ctrl.resumeResolver) {
        const res = this.task2Ctrl.resumeResolver;
        this.task2Ctrl.resumeResolver = null;
        res();
      }
      this.gateway.emitTask2({ ...this.task2State });
      this.addLog('task2', 'info', 'Tiếp tục Công việc 2 từ hình tiếp theo.');
    }
    return this.task2State;
  }

  stopTask2(): FlowTaskState {
    if (
      this.task2State.status === 'running' ||
      this.task2State.status === 'paused'
    ) {
      this.task2Ctrl.stopped = true;
      this.task2Ctrl.paused = false;
      if (this.pendingFallbackResolver) {
        const resolverFb = this.pendingFallbackResolver;
        this.pendingFallbackResolver = null;
        this.pendingFallbackPrompt = null;
        this.gateway.emitAskResolutionFallback(null);
        resolverFb('__STOPPED__');
      }
      if (this.task2Ctrl.resumeResolver) {
        const res = this.task2Ctrl.resumeResolver;
        this.task2Ctrl.resumeResolver = null;
        res();
      }
      this.task2State.status = 'stopped';
      this.task2State.step = 'Đã dừng hẳn theo yêu cầu';
      this.task2State.completedAt = Date.now();
      this.gateway.emitTask2({ ...this.task2State });
      this.addLog('task2', 'warn', 'Đã dừng hẳn Công việc 2.');
    }
    return this.task2State;
  }

  private async checkPauseOrStop(ctrl: TaskController) {
    if (ctrl.stopped) throw new Error('__STOPPED__');
    while (ctrl.paused) {
      await new Promise<void>((resolve) => {
        ctrl.resumeResolver = resolve;
      });
      if (ctrl.stopped) throw new Error('__STOPPED__');
    }
  }

  private async interruptibleSleep(ctrl: TaskController, ms: number) {
    const end = Date.now() + Math.max(0, ms);
    while (Date.now() < end) {
      await this.checkPauseOrStop(ctrl);
      const chunk = Math.min(250, Math.max(10, end - Date.now()));
      await new Promise((r) => setTimeout(r, chunk));
    }
    await this.checkPauseOrStop(ctrl);
  }

  // ==================== COLLECTION LOCK GUARD & GRID/EDITOR HELPERS ====================

  private async extractCollectionName(page: Page): Promise<string> {
    return this.flowNav.extractCollectionName(page);
  }

  /**
   * Cả URL chứa `/collection/` VÀ `/edit/` đều là URL hợp lệ đang làm việc.
   * Chỉ khi bị lùi hẳn về trang gốc `/project/<pid>` (không có `/collection/` và không có `/edit/`)
   * mới điều hướng quay lại `lockedCollectionUrl`.
   */
  private async ensureInsideLockedCollection(
    page: Page,
    lockedCollectionUrl: string | null,
    task: 'task1' | 'task2',
    ctrl: TaskController,
  ): Promise<void> {
    if (
      !lockedCollectionUrl ||
      !/\/(project|collection)\//i.test(lockedCollectionUrl)
    ) {
      return;
    }

    const currentUrl = page.url();
    if (/\/(project|collection|edit)\//i.test(currentUrl)) {
      return;
    }

    const msg =
      'Phát hiện trang bị thoát khỏi dự án/thư mục, đang quay lại đúng phạm vi đã khóa...';
    if (task === 'task1') {
      this.task1State.step = msg;
      this.gateway.emitTask1({ ...this.task1State });
    } else {
      this.task2State.step = msg;
      this.gateway.emitTask2({ ...this.task2State });
    }
    this.addLog(task, 'warn', msg);

    await page
      .goto(lockedCollectionUrl, {
        waitUntil: 'domcontentloaded',
        timeout: 30000,
      })
      .catch(() => undefined);
    await page.bringToFront().catch(() => undefined);
    await this.interruptibleSleep(ctrl, 2500);
  }

  private async closeFloatingMenusIfOpen(page: Page): Promise<void> {
    return this.flowNav.closeFloatingMenusIfOpen(page);
  }

  private async clickDoneToExitEditor(page: Page): Promise<void> {
    return this.flowNav.clickDoneToExitEditor(page);
  }

  private extractEditId(url: string): string {
    return this.flowNav.extractEditId(url);
  }

  private async scrollGridWithWheel(
    page: Page,
    stepY = 650,
  ): Promise<{
    canScrollMore: boolean;
    scrollHeight: number;
    scrollTop: number;
  }> {
    return this.flowNav.scrollGridWithWheel(page, stepY);
  }

  private async scrollGridBackToTop(page: Page): Promise<void> {
    return this.flowNav.scrollGridBackToTop(page);
  }

  private async getFloatingPromptBoxTop(page: Page): Promise<number> {
    return this.flowNav.getFloatingPromptBoxTop(page);
  }

  private async scanGridMediaCandidates(
    page: Page,
  ): Promise<GridMediaCandidate[]> {
    return this.flowNav.scanGridMediaCandidates(page);
  }

  private async preloadCollectionGrid(
    page: Page,
    task: 'task1' | 'task2',
    ctrl: TaskController,
  ): Promise<void> {
    this.addLog(
      task,
      'info',
      'Đang cuộn nạp trước toàn bộ danh sách ảnh trong thư mục...',
    );

    let unchangedRounds = 0;
    let prevHeight = -1;
    let prevCount = -1;

    for (let i = 0; i < 40; i++) {
      await this.checkPauseOrStop(ctrl);
      const currentVisible = await this.scanGridMediaCandidates(page);
      const scrollRes = await this.scrollGridWithWheel(page, 650);
      await this.interruptibleSleep(ctrl, 500);

      if (
        scrollRes.scrollHeight === prevHeight &&
        currentVisible.length === prevCount &&
        !scrollRes.canScrollMore
      ) {
        unchangedRounds += 1;
        if (unchangedRounds >= 3) break;
      } else {
        unchangedRounds = 0;
      }
      prevHeight = scrollRes.scrollHeight;
      prevCount = currentVisible.length;
    }

    await this.scrollGridBackToTop(page);
    await this.interruptibleSleep(ctrl, 600);
  }

  private async enterEditorFromGridOrCurrent(
    page: Page,
    task: 'task1' | 'task2',
    ctrl: TaskController,
  ): Promise<void> {
    const updateStep = (msg: string) => {
      if (task === 'task1') {
        this.task1State.step = msg;
        this.gateway.emitTask1({ ...this.task1State });
      } else {
        this.task2State.step = msg;
        this.gateway.emitTask2({ ...this.task2State });
      }
    };

    if (/\/edit\//i.test(page.url())) {
      const headerOk = await this.waitForEditorHeaderReady(page, ctrl, 3000);
      if (headerOk) {
        this.addLog(
          task,
          'info',
          `Đang đứng sẵn ở giao diện chi tiết ảnh (${page.url()}), giữ nguyên trong /edit/...`,
        );
        return;
      }
    }

    await this.preloadCollectionGrid(page, task, ctrl);

    const vh = page.viewportSize()?.height || 720;
    let floatingTop = await this.getFloatingPromptBoxTop(page);
    let safeMaxY = Math.min(vh * 0.55, floatingTop - 20);

    const pickSafeCandidate = (
      list: GridMediaCandidate[],
      limitY: number,
    ): GridMediaCandidate | undefined =>
      list.find((c) => c.clickY < limitY) || list[0];

    let candidates = await this.scanGridMediaCandidates(page);
    if (candidates.length === 0) {
      await this.scrollGridWithWheel(page, 650);
      await this.interruptibleSleep(ctrl, 800);
      candidates = await this.scanGridMediaCandidates(page);
    }

    if (
      candidates.length > 0 &&
      !candidates.some((c) => c.clickY < safeMaxY)
    ) {
      await this.scrollGridBackToTop(page);
      await this.interruptibleSleep(ctrl, 600);
      candidates = await this.scanGridMediaCandidates(page);
      floatingTop = await this.getFloatingPromptBoxTop(page);
      safeMaxY = Math.min(vh * 0.55, floatingTop - 20);
      if (
        candidates.length > 0 &&
        !candidates.some((c) => c.clickY < safeMaxY)
      ) {
        await this.scrollGridWithWheel(page, 220);
        await this.interruptibleSleep(ctrl, 500);
        candidates = await this.scanGridMediaCandidates(page);
        floatingTop = await this.getFloatingPromptBoxTop(page);
        safeMaxY = Math.min(vh * 0.55, floatingTop - 20);
      }
    }

    if (candidates.length === 0) {
      throw new Error(
        `Không tìm thấy ô hình ảnh nào trong vùng lưới (URL: ${page.url()}). Hãy đảm bảo bạn đang mở bên trong một thư mục có ảnh.`,
      );
    }

    const first = pickSafeCandidate(candidates, safeMaxY)!;
    const safeClickY = Math.min(first.clickY, Math.max(85, safeMaxY));
    const detectMsg = `Phát hiện ${candidates.length} ô ảnh trên lưới, đang mở ảnh đầu tiên (${first.label}) tại y=${Math.round(safeClickY)}...`;
    updateStep(detectMsg);
    this.addLog(task, 'info', detectMsg);

    await this.keepAwake?.pauseJiggleFor(3500);
    await page.mouse.click(first.clickX, safeClickY);
    let entered = await page
      .waitForURL(/\/edit\//i, { timeout: 10000 })
      .then(() => true)
      .catch(() => false);

    if (!entered) {
      await this.keepAwake?.pauseJiggleFor(3500);
      await page.mouse.dblclick(first.clickX, safeClickY);
      entered = await page
        .waitForURL(/\/edit\//i, { timeout: 8000 })
        .then(() => true)
        .catch(() => false);
    }

    if (!entered && !/\/edit\//i.test(page.url())) {
      throw new Error(
        `Đã click vào ảnh đầu tiên tại (${Math.round(first.clickX)}, ${Math.round(safeClickY)}) nhưng trang không chuyển sang /edit/... (URL hiện tại: ${page.url()}).`,
      );
    }

    await this.waitForEditorHeaderReady(page, ctrl, 8000);
    await this.interruptibleSleep(ctrl, 800);
  }

  // ==================== HELPERS TRONG MÀN HÌNH CHI TIẾT (/edit/...) ====================

  private async exitCropModeIfActive(
    page: Page,
    ctrl: TaskController,
  ): Promise<boolean> {
    return this.flowNav.exitCropModeIfActive(page, ctrl, this.createFlowHostCallbacks());
  }

  private async ensureHistoryPanelOpen(
    page: Page,
    ctrl: TaskController,
  ): Promise<void> {
    return this.flowNav.ensureHistoryPanelOpen(page, ctrl, this.createFlowHostCallbacks());
  }

  private async readEditorImageInfo(page: Page): Promise<EditorImageInfo> {
    return this.flowNav.readEditorImageInfo(page);
  }

  private async findEditorDownloadButton(page: Page): Promise<Locator | null> {
    return this.flowNav.findEditorDownloadButton(page);
  }

  private async scanFilmstrip(page: Page): Promise<FilmstripScanResult> {
    return this.flowNav.scanFilmstrip(page);
  }

  private resolveActiveThumbIndex(
    thumbs: FilmstripThumb[],
    lastClickedThumbSrc: string,
  ): number {
    return this.flowNav.resolveActiveThumbIndex(thumbs, lastClickedThumbSrc);
  }

  private async scrollFilmstripContainer(
    page: Page,
    deltaX: number,
  ): Promise<{ before: number; after: number; atRightEnd: boolean }> {
    return this.flowNav.scrollFilmstripContainer(page, deltaX);
  }

  private async setFilmstripScrollLeft(
    page: Page,
    targetLeft: number,
  ): Promise<{
    before: number;
    after: number;
    atLeftStart: boolean;
    atRightEnd: boolean;
  }> {
    return this.flowNav.setFilmstripScrollLeft(page, targetLeft);
  }

  private async scrollFilmstripToRightEnd(
    page: Page,
    ctrl: TaskController,
  ): Promise<{ scrollLeft: number; scrollWidth: number; clientWidth: number }> {
    return this.flowNav.scrollFilmstripToRightEnd(page, ctrl, this.createFlowHostCallbacks());
  }

  private async openFilmstripSlotAndWait(
    page: Page,
    slot: FilmstripThumb,
    ctrl: TaskController,
  ): Promise<boolean> {
    return this.flowNav.openFilmstripSlotAndWait(page, slot, ctrl, this.createFlowHostCallbacks());
  }

  private async clickFilmstripSlot(
    page: Page,
    slot: FilmstripThumb,
  ): Promise<boolean> {
    return this.flowNav.clickFilmstripSlot(page, slot);
  }

  private async rewindFilmstripToStart(
    page: Page,
    startFromFirst: boolean,
    task: 'task1' | 'task2',
    ctrl: TaskController,
  ): Promise<string> {
    return this.flowNav.rewindFilmstripToStart(page, startFromFirst, task, ctrl, this.createFlowHostCallbacks());
  }

  private async advanceToNextFilmstripImage(
    page: Page,
    visitedEditIds: Set<string>,
    visitedThumbSrcs: Set<string>,
    lastClickedThumbSrc: string,
    ctrl: TaskController,
  ): Promise<{ moved: boolean; clickedSrc: string }> {
    return this.flowNav.advanceToNextFilmstripImage(page, visitedEditIds, visitedThumbSrcs, lastClickedThumbSrc, ctrl, this.createFlowHostCallbacks());
  }

  private async hasFlowErrorSnackbar(page: Page): Promise<string | null> {
    return this.flowNav.hasFlowErrorSnackbar(page);
  }

  private async dismissFlowSnackbarViaJs(
    page: Page,
    ctrl: TaskController,
  ): Promise<boolean> {
    return this.flowNav.dismissFlowSnackbarViaJs(page, ctrl, this.createFlowHostCallbacks());
  }

  private async readFlowSnackbarState(
    page: Page,
  ): Promise<{ text: string; hasErrorIcon: boolean; hasSpinner: boolean }> {
    return this.flowNav.readFlowSnackbarState(page);
  }

  private async waitForEditorHeaderReady(
    page: Page,
    ctrl: TaskController,
    timeoutMs = 10000,
  ): Promise<boolean> {
    return this.flowNav.waitForEditorHeaderReady(page, ctrl, timeoutMs, this.createFlowHostCallbacks());
  }

  private async waitForEditorImageReady(
    page: Page,
    prevImageName: string,
    ctrl: TaskController,
    timeoutMs = 3000,
  ): Promise<EditorImageInfo> {
    return this.flowNav.waitForEditorImageReady(page, prevImageName, ctrl, timeoutMs, this.createFlowHostCallbacks());
  }

  // ==================== CÔNG VIỆC 1: AUTO PROMPT (STRICT /edit/ + FILMSTRIP) ====================

  private async isInEditorView(page: Page): Promise<boolean> {
    return this.flowNav.isInEditorView(page);
  }

  private async ensureInEditPageOrRecover(
    page: Page,
    lockedCollectionUrl: string | null,
    lastValidEditUrl: string,
    task: 'task1' | 'task2',
    ctrl: TaskController,
  ): Promise<{ inEditor: boolean; restoredLastEdit: boolean }> {
    if (await this.isInEditorView(page)) {
      return { inEditor: true, restoredLastEdit: false };
    }

    const currentUrl = page.url();
    const warnMsg = `Phát hiện trang thoát khỏi /edit/... (${currentUrl}), đang tự động quay lại trình chỉnh sửa...`;
    if (task === 'task1') {
      this.task1State.step = warnMsg;
      this.gateway.emitTask1({ ...this.task1State });
    } else {
      this.task2State.step = warnMsg;
      this.gateway.emitTask2({ ...this.task2State });
    }
    this.addLog(task, 'warn', warnMsg);

    await this.ensureInsideLockedCollection(page, lockedCollectionUrl, task, ctrl);

    if (lastValidEditUrl && /\/edit\//i.test(lastValidEditUrl)) {
      await page
        .goto(lastValidEditUrl, {
          waitUntil: 'domcontentloaded',
          timeout: 30000,
        })
        .catch(() => undefined);
      await this.interruptibleSleep(ctrl, 1500);
      await this.waitForEditorHeaderReady(page, ctrl, 8000);
      if (await this.isInEditorView(page)) {
        return { inEditor: true, restoredLastEdit: true };
      }
    }

    await this.enterEditorFromGridOrCurrent(page, task, ctrl);
    await this.waitForEditorHeaderReady(page, ctrl, 8000);
    return {
      inEditor: await this.isInEditorView(page),
      restoredLastEdit: false,
    };
  }

  private async findVisiblePromptInput(page: Page): Promise<Locator | null> {
    return this.flowPrompt.findVisiblePromptInput(page);
  }

  private async findEditorSendButton(page: Page): Promise<Locator | null> {
    return this.flowPrompt.findEditorSendButton(page);
  }

  private async findComposerModelPill(
    page: Page,
  ): Promise<{ idx: number; text: string }> {
    return this.flowPrompt.findComposerModelPill(page);
  }

  private async safeSleep(
    ctrl: TaskController | undefined,
    ms: number,
  ): Promise<void> {
    return this.flowPrompt.safeSleep(ctrl, ms, this.createFlowHostCallbacks());
  }

  private async physicalClickAt(
    page: Page,
    x: number,
    y: number,
  ): Promise<void> {
    return this.flowPrompt.physicalClickAt(page, x, y);
  }

  /**
   * Geometrically inspects the 3 nested layers of Google Flow `/edit/...` settings UI:
   * - Layer 0: `mainPill` at the bottom composer bar (next to prompt input & send button `->`)
   * - Layer 1: Settings Popover above `mainPill`, with stacked `ratioTrigger` (top) & `modelTrigger` (bottom)
   * - Layer 2: Floating listbox / 2-column grid menu opened upward above the clicked trigger
   */
  private async inspectFlowPopoverState(page: Page): Promise<{
    promptBox: { left: number; top: number; width: number; height: number } | null;
    sendBox: { left: number; top: number; width: number; height: number } | null;
    mainPill: {
      cx: number;
      cy: number;
      left: number;
      top: number;
      right: number;
      bottom: number;
      text: string;
    } | null;
    level1Open: boolean;
    level1Box: { left: number; top: number; right: number; bottom: number } | null;
    ratioTrigger: {
      cx: number;
      cy: number;
      left: number;
      top: number;
      right: number;
      bottom: number;
      text: string;
    } | null;
    modelTrigger: {
      cx: number;
      cy: number;
      left: number;
      top: number;
      right: number;
      bottom: number;
      text: string;
    } | null;
    level2Open: boolean;
  }> {
    return this.flowPrompt.inspectFlowPopoverState(page);
  }

  /**
   * Finds the exact Layer-2 floating menu item ABOVE the clicked Layer-1 trigger,
   * guaranteed never to collide with `mainPill` or the Layer-1 trigger itself.
   */
  private async findLevel2OptionPoint(
    page: Page,
    params: {
      kind: 'model' | 'ratio';
      targetValue: string;
      triggerTop: number;
      triggerBottom: number;
      mainPillTop: number;
      level1Box?: { left: number; top: number; right: number; bottom: number } | null;
    },
  ): Promise<{ cx: number; cy: number; text: string } | null> {
    return this.flowPrompt.findLevel2OptionPoint(page, params);
  }

  private async closePickerPopoverCleanly(
    page: Page,
    ctrl?: TaskController,
  ): Promise<void> {
    return this.flowPrompt.closePickerPopoverCleanly(page, ctrl, this.createFlowHostCallbacks());
  }

  /**
   * 4-Step Nested Popover Automation on `/edit/...`:
   * 1) Open Level-1 Settings Popover via bottom `mainPill` (physical mouse click).
   * 2) Inspect `modelTrigger` (bottom row in Level-1); skip if already matched, else open Level-2 Model list & select cleanly.
   * 3) Inspect `ratioTrigger` (top row in Level-1, usually reset to "Gốc"); open Level-2 Ratio grid & select exact `16:9` (or target) + verify DOM state.
   * 4) Cleanly close Popover by clicking prompt area / Escape before typing Prompt & clicking Send (`->`).
   */
  async configureEditorModelAndAspectRatio(
    page: Page,
    params: {
      targetModel: string;
      targetAspectRatio: string;
      targetResolution?: FlowNativeResolution;
      thinkingLevel?: FlowThinkingLevel;
      isFirstImage?: boolean;
      enforceAspectRatio?: boolean;
      sessionConfiguredCache?: Banana3SessionCache;
      ctrl?: TaskController;
    },
  ): Promise<{
    ok: boolean;
    popoverOpened: boolean;
    modelChanged: boolean;
    modelConfirmed: boolean;
    modelLabel: string;
    ratioConfirmed: boolean;
    ratioSkippedOriginal: boolean;
    ratioPrevLabel: string;
    ratioDisplayLabel: string;
    resolutionConfirmed?: boolean;
    thinkingConfirmed?: boolean;
    summaryStepLog: string;
    warning?: string;
  }> {
    return this.flowPrompt.configureEditorModelAndAspectRatio(
      page,
      params,
      this.createFlowHostCallbacks(),
    );
  }

  private async probeCurrentGenerationState(
    page: Page,
  ): Promise<FlowGenerationProbe> {
    return this.flowPrompt.probeCurrentGenerationState(page);
  }

  private async capturePreSubmitSnapshot(
    page: Page,
  ): Promise<PreSubmitSnapshot> {
    return this.flowPrompt.capturePreSubmitSnapshot(page);
  }

  async waitForCurrentImageGenerationComplete(
    page: Page,
    preSubmitSnapshot: PreSubmitSnapshot,
    options: {
      ctrl: TaskController;
      imageName: string;
      currentIndex: number;
      totalLabel: string;
      maxWaitTimeoutSec: number;
      delayAfterCompleteMs: number;
    },
  ): Promise<{
    status: 'completed' | 'timeout' | 'error';
    elapsedSec: number;
    reason?: string;
    actualWidth?: number;
    actualHeight?: number;
    latestAspectRatio?: number | null;
    readOnlyImgSrc?: string;
  }> {
    return this.flowPrompt.waitForCurrentImageGenerationComplete(page, preSubmitSnapshot, options, this.createFlowHostCallbacks());
  }

  private async submitPromptForOpenEditor(
    page: Page,
    config: FlowTask1Config,
    ctrl: TaskController,
    imageName: string,
    imageOrderIndex: number,
  ): Promise<{
    ok: boolean;
    driftedOut?: boolean;
    modelChanged?: boolean;
    ratioConfirmed?: boolean;
    ratioSkippedOriginal?: boolean;
    configSummaryLog?: string;
    preSubmitSnapshot?: PreSubmitSnapshot;
  }> {
    if (!(await this.isInEditorView(page))) {
      return { ok: false, driftedOut: true };
    }

    const host = this.createFlowHostCallbacks();
    const mountRes = await this.flowPrompt.openEditPromptBox(
      page,
      ctrl,
      host,
    );

    let promptInput: Locator | null = null;
    for (let i = 0; i < 8; i++) {
      if (!(await this.isInEditorView(page))) {
        return { ok: false, driftedOut: true };
      }
      promptInput = await this.findVisiblePromptInput(page);
      if (promptInput) break;
      await this.interruptibleSleep(ctrl, 350);
    }

    if (!promptInput) {
      const diagSuffix = mountRes.diagnostics
        ? ` ${mountRes.diagnostics}`
        : '';
      throw new Error(
        `Không tìm thấy ô "Bạn muốn thay đổi điều gì?" trong màn hình /edit/ (${page.url()}).${diagSuffix}`,
      );
    }

    await this.interruptibleSleep(ctrl, 250);

    const targetModel = config.model || FLOW_DEFAULT_MODEL;
    const targetRatio = config.aspectRatio || '16:9';
    const targetRes: FlowNativeResolution = config.nativeResolution || '2K';
    const thinkingLevel: FlowThinkingLevel = config.thinkingLevel || 'medium';

    let modelChanged = false;
    let ratioConfirmed = false;
    let ratioSkippedOriginal = false;
    let configSummaryLog = '';
    try {
      const cfgRes = await this.configureEditorModelAndAspectRatio(page, {
        targetModel,
        targetAspectRatio: targetRatio,
        targetResolution: targetRes,
        thinkingLevel,
        isFirstImage: imageOrderIndex === 1,
        enforceAspectRatio: config.enforceAspectRatioPerImage !== false,
        sessionConfiguredCache: this.sessionConfigCache,
        ctrl,
      });
      modelChanged = cfgRes.modelChanged;
      ratioConfirmed = cfgRes.ratioConfirmed;
      ratioSkippedOriginal = cfgRes.ratioSkippedOriginal;
      configSummaryLog = cfgRes.summaryStepLog;

      if (cfgRes.warning) {
        this.addLog(
          'task1',
          'warn',
          `[Ảnh #${imageOrderIndex}] ${cfgRes.warning} ("${imageName}")`,
        );
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.addLog(
        'task1',
        'warn',
        `[Ảnh #${imageOrderIndex}] Lỗi khi cấu hình (${targetModel} / ${targetRatio} / ${targetRes}) trên "${imageName}": ${msg}`,
      );
      await this.closePickerPopoverCleanly(page, ctrl).catch(() => undefined);
    }

    if (!(await this.isInEditorView(page))) {
      return { ok: false, driftedOut: true };
    }

    const maxAttempts = 4;
    const backoffMs = [12000, 15000, 15000, 15000];

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      await this.checkPauseOrStop(ctrl);
      if (!(await this.isInEditorView(page))) {
        return { ok: false, driftedOut: true };
      }
      await this.dismissFlowSnackbarViaJs(page, ctrl);
      await this.closeFloatingMenusIfOpen(page);

      const injected = await this.flowPrompt.injectPromptIntoProseMirror(
        page,
        config.prompt,
        ctrl,
        host,
      );
      if (!injected.ok) {
        this.addLog(
          'task1',
          'warn',
          `Đang thử điền lại Prompt vào ProseMirror cho "${imageName}" (lần ${attempt + 1})...`,
        );
      }
      await this.interruptibleSleep(ctrl, 220);

      let sendBtn: Locator | null = null;
      for (let w = 0; w < 10; w++) {
        sendBtn = await this.findEditorSendButton(page);
        if (sendBtn) break;
        await this.interruptibleSleep(ctrl, 250);
      }

      const preSubmitSnapshot = await this.capturePreSubmitSnapshot(page);

      const clickedSend = await this.flowPrompt.clickEditorSendButtonRealMouse(
        page,
        ctrl,
        host,
      );
      if (!clickedSend) {
        if (sendBtn && (await sendBtn.isVisible().catch(() => false))) {
          await sendBtn.click({ timeout: 4000 });
        } else {
          await page.keyboard.press('Enter').catch(() => undefined);
        }
      }

      await this.interruptibleSleep(
        ctrl,
        config.safeWaitMode === false ? 2000 : 1200,
      );

      const errText = await this.hasFlowErrorSnackbar(page);
      const sbState = await this.readFlowSnackbarState(page);
      if (!errText && !sbState.hasErrorIcon) {
        return {
          ok: true,
          modelChanged,
          ratioConfirmed,
          ratioSkippedOriginal,
          configSummaryLog,
          preSubmitSnapshot,
        };
      }

      const reason = errText || sbState.text || 'Google Flow báo lỗi / quá tải';
      const waitSec = Math.round(backoffMs[attempt] / 1000);
      this.task1State.step = `Quá tải khi gửi "${imageName}", chờ ${waitSec}s thử lại (${attempt + 1}/${maxAttempts})...`;
      this.gateway.emitTask1({ ...this.task1State });
      this.addLog(
        'task1',
        'warn',
        `Phát hiện cảnh báo (${reason}) trên "${imageName}". Tạm chờ ${waitSec}s rồi gửi lại trên trang /edit/...`,
      );

      await this.dismissFlowSnackbarViaJs(page, ctrl);
      await this.interruptibleSleep(ctrl, backoffMs[attempt]);
      const retryBtn = page
        .locator('button, [role="button"]')
        .filter({ hasText: /Thử lại|Tải lại|Retry/i })
        .first();
      if (await retryBtn.isVisible().catch(() => false)) {
        await retryBtn.click().catch(() => undefined);
        await this.interruptibleSleep(
          ctrl,
          config.safeWaitMode === false ? 2000 : 1200,
        );
        const afterErr = await this.hasFlowErrorSnackbar(page);
        const afterSb = await this.readFlowSnackbarState(page);
        if (!afterErr && !afterSb.hasErrorIcon) {
          return {
            ok: true,
            modelChanged,
            ratioConfirmed,
            ratioSkippedOriginal,
            configSummaryLog,
            preSubmitSnapshot,
          };
        }
      }
    }

    return {
      ok: false,
      modelChanged,
      ratioConfirmed,
      ratioSkippedOriginal,
      configSummaryLog,
    };
  }

  private async executeTask1SubmitAndMaybeWait(params: {
    page: Page;
    config: FlowTask1Config;
    ctrl: TaskController;
    imageName: string;
    imgNum: number;
    totalLabel: string;
    phaseLabel: 'Pha A' | 'Pha B' | 'Dự án';
  }): Promise<{
    outcome: 'done' | 'timeout' | 'gen_error' | 'submit_failed' | 'drifted';
  }> {
    const { page, config, ctrl, imageName, imgNum, totalLabel, phaseLabel } =
      params;
    const usedModel = config.model || FLOW_DEFAULT_MODEL;
    const usedRatio = config.aspectRatio || '16:9';
    const isOvernight = Boolean(this.overnightMode?.isOvernightEnabled());
    const deepProfile = this.overnightMode?.getDeepProfile();
    const safeWaitMode =
      config.mergedOneStepDownload || isOvernight
        ? true
        : (config.safeWaitMode ?? true);
    const maxWaitTimeoutSec = Math.min(
      600,
      Math.max(
        isOvernight ? deepProfile?.flowMaxWaitSec || 420 : 30,
        Math.round(config.maxWaitTimeoutSec ?? (isOvernight ? 420 : 180)),
      ),
    );
    const retryOnGenError = isOvernight ? true : (config.retryOnGenError ?? true);
    const delayAfterCompleteMs = Math.max(
      200,
      Math.round(config.delayAfterCompleteMs ?? 800),
    );

    const submitOnce = () =>
      this.submitPromptForOpenEditor(
        page,
        {
          ...config,
          model: usedModel,
          aspectRatio: usedRatio,
        },
        ctrl,
        imageName,
        imgNum,
      );

    let submitRes = await submitOnce();
    if (submitRes.driftedOut) return { outcome: 'drifted' };

    if (!submitRes.ok) {
      this.task1State.failed += 1;
      this.addLog(
        'task1',
        'error',
        `[${phaseLabel}] Không gửi được Prompt cho "${imageName}" sau 4 lần thử lại.`,
      );
      this.gateway.emitTask1({ ...this.task1State });
      return { outcome: 'submit_failed' };
    }

    const ratioStatus = submitRes.ratioSkippedOriginal
      ? 'Khung gốc'
      : submitRes.ratioConfirmed
        ? `Chọn khung ${usedRatio} (Đã xác nhận)`
        : `Khung ${usedRatio} (Chưa xác nhận DOM)`;
    const stepSummary =
      submitRes.configSummaryLog || `${usedModel} / ${ratioStatus}`;

    if (!safeWaitMode || !submitRes.preSubmitSnapshot) {
      if (submitRes.preSubmitSnapshot) {
        await this.flowPrompt.waitForGenerationStartOnly(
          page,
          submitRes.preSubmitSnapshot,
          { ctrl, imageName, maxWaitMs: 6000 },
          this.createFlowHostCallbacks(),
        );
      }
      this.task1State.processed += 1;
      this.addLog(
        'task1',
        'success',
        `[${phaseLabel}] [Ảnh ${this.task1State.processed}/${totalLabel}] [Liên hoàn nhanh] ${stepSummary} - Đã gửi Prompt ("${imageName}")`,
      );
      this.gateway.emitTask1({ ...this.task1State });
      await this.interruptibleSleep(
        ctrl,
        Math.max(500, config.delayMs ?? 2000),
      );
      return { outcome: 'done' };
    }

    this.addLog(
      'task1',
      'info',
      `[${phaseLabel}] [Ảnh ${imgNum}/${totalLabel}] ${stepSummary} - Đã gửi Prompt ("${imageName}"), đang đợi tạo xong 100%...`,
    );

    let waitRes = await this.waitForCurrentImageGenerationComplete(
      page,
      submitRes.preSubmitSnapshot,
      {
        ctrl,
        imageName,
        currentIndex: imgNum,
        totalLabel,
        maxWaitTimeoutSec,
        delayAfterCompleteMs,
      },
    );

    // Kiểm tra lệch tỷ lệ dọc khi yêu cầu 16:9: nếu bị dọc (< 1.2), ép chọn lại 16:9 và tạo lại đúng 1 lần
    if (
      waitRes.status === 'completed' &&
      isAspectRatioPortraitDrift(
        usedRatio,
        waitRes.actualWidth,
        waitRes.actualHeight,
        waitRes.latestAspectRatio,
      )
    ) {
      this.addLog(
        'task1',
        'warn',
        `[${phaseLabel}] Kết quả "${imageName}" bị khung dọc (${waitRes.actualWidth || '?'}x${waitRes.actualHeight || '?'}) dù yêu cầu 16:9. Đang mở lại cài đặt ép chọn 16:9 Màn hình rộng và tạo lại 1 lần...`,
      );
      this.sessionConfigCache.configured = false;
      submitRes = await submitOnce();
      if (submitRes.driftedOut) return { outcome: 'drifted' };
      if (submitRes.ok && submitRes.preSubmitSnapshot) {
        waitRes = await this.waitForCurrentImageGenerationComplete(
          page,
          submitRes.preSubmitSnapshot,
          {
            ctrl,
            imageName,
            currentIndex: imgNum,
            totalLabel,
            maxWaitTimeoutSec,
            delayAfterCompleteMs,
          },
        );
      }
    }

    const maxGenRetries = isOvernight ? (deepProfile?.flowGenRetries || 3) : 1;
    const retryWaitMs = isOvernight
      ? (deepProfile?.flowRetryWaitSec || 25) * 1000
      : 2000;

    for (
      let genRetryIdx = 0;
      genRetryIdx < maxGenRetries &&
      (waitRes.status === 'error' || (isOvernight && waitRes.status === 'timeout')) &&
      retryOnGenError;
      genRetryIdx++
    ) {
      this.overnightMode?.recordFlowAutoRetry();
      this.addLog(
        'task1',
        'warn',
        `[${phaseLabel}] Ảnh #${imgNum} "${imageName}" (${waitRes.status === 'timeout' ? `quá ${maxWaitTimeoutSec}s` : waitRes.reason || 'Lỗi Google Flow'}) - Thử tạo lại lần ${genRetryIdx + 1}/${maxGenRetries}...`,
      );
      this.task1State.step = `Thử lại lần ${genRetryIdx + 1}/${maxGenRetries} cho ảnh #${imgNum} "${imageName}"...`;
      this.gateway.emitTask1({ ...this.task1State });
      await this.dismissFlowSnackbarViaJs(page, ctrl);
      await this.interruptibleSleep(ctrl, retryWaitMs);

      if (isOvernight) {
        await page
          .reload({ waitUntil: 'domcontentloaded', timeout: 30000 })
          .catch(() => undefined);
        await this.waitForEditorHeaderReady(page, ctrl, 8000);
        await this.interruptibleSleep(ctrl, 1200);
      }

      submitRes = await submitOnce();
      if (submitRes.driftedOut) return { outcome: 'drifted' };
      if (submitRes.ok && submitRes.preSubmitSnapshot) {
        waitRes = await this.waitForCurrentImageGenerationComplete(
          page,
          submitRes.preSubmitSnapshot,
          {
            ctrl,
            imageName,
            currentIndex: imgNum,
            totalLabel,
            maxWaitTimeoutSec,
            delayAfterCompleteMs,
          },
        );
      } else {
        waitRes = {
          status: 'error',
          elapsedSec: waitRes.elapsedSec,
          reason: `Không gửi lại được Prompt (lần thử ${genRetryIdx + 1})`,
        };
      }
    }

    if (waitRes.status === 'completed') {
      this.task1State.processed += 1;
      this.addLog(
        'task1',
        'success',
        `[${phaseLabel} / An toàn 100%] Đã tạo xong ảnh ${this.task1State.processed}/${totalLabel} "${imageName}" trong ${waitRes.elapsedSec}s.`,
      );

      // Chế độ Gộp 1 Bước: Tạo 2K bằng Nano Banana 3 và tải thẳng về ổ cứng theo tên file gốc
      if (config.mergedOneStepDownload) {
        const dlRes = await this.flowUpscale.downloadCurrentEditorImageMultiLayer(
          page,
          {
            originalFileName: imageName,
            saveDirectory: config.saveDirectory,
            targetResolution: config.nativeResolution || '2K',
            require16x9: usedRatio === '16:9',
            prevStepCount: submitRes.preSubmitSnapshot?.historyStepCount,
          },
          ctrl,
          this.createFlowHostCallbacks(),
        );
        if (dlRes.ok) {
          this.task1State.savedCount = (this.task1State.savedCount ?? 0) + 1;
          this.addLog(
            'task1',
            'success',
            `[Gộp 1 Bước] Đã tải thẳng ${dlRes.width}x${dlRes.height} -> "${dlRes.savedFileName}" (${dlRes.layerUsed}).`,
          );
        } else {
          this.addLog(
            'task1',
            'warn',
            `[Gộp 1 Bước] Tạo xong "${imageName}" nhưng tải thẳng chưa thành công: ${dlRes.reason || 'Không rõ'}`,
          );
        }
      }

      this.gateway.emitTask1({ ...this.task1State });
      return { outcome: 'done' };
    }

    if (waitRes.status === 'timeout') {
      this.task1State.processed += 1;
      this.addLog(
        'task1',
        'warn',
        `[${phaseLabel}] Ảnh #${imgNum} "${imageName}" chờ quá ${maxWaitTimeoutSec}s (${waitRes.elapsedSec}s) chưa xong - chuyển tiếp an toàn.`,
      );
      this.gateway.emitTask1({ ...this.task1State });
      return { outcome: 'timeout' };
    }

    this.task1State.failed += 1;
    this.addLog(
      'task1',
      'warn',
      `Ảnh #${imgNum} "${imageName}" gặp lỗi tạo ảnh trên Google Flow (${waitRes.reason || 'Unknown'}) - chuyển sang ảnh tiếp theo.`,
    );
    this.gateway.emitTask1({ ...this.task1State });
    return { outcome: 'gen_error' };
  }

  private async runTask1AutoPrompt(config: FlowTask1Config) {
    let browser: Browser | null = null;
    let activePage1: Page | null = null;
    const visitedEditIds = new Set<string>();
    const submittedIds = new Set<string>();
    const checkedEditedIds = new Set<string>();
    const checkedTailKeys = new Set<string>();
    const justSubmittedSeenCount = new Map<string, number>();
    let lastValidEditUrl = '';
    const smartBoundaryStop = config.smartBoundaryStop ?? false;
    const shouldSkipAlreadyEdited =
      config.skipAlreadyEdited ?? config.skipAiAndExisting ?? true;
    const EARLY_STOP_THRESHOLD = 3;

    const evaluateSkipDecision = (
      info: EditorImageInfo,
      targetRatio: string,
    ): { skip: boolean; skipReason: string; reprocessReason: string } => {
      if (info.isLoading) {
        return {
          skip: true,
          skipReason: 'đang tạo trên Google Flow',
          reprocessReason: '',
        };
      }
      if (!shouldSkipAlreadyEdited) {
        return { skip: false, skipReason: '', reprocessReason: '' };
      }
      const hasAi =
        typeof info.hasAiExpandablePrompt === 'boolean'
          ? info.hasAiExpandablePrompt
          : info.isAiGenerated;
      if (!hasAi) {
        return { skip: false, skipReason: '', reprocessReason: '' };
      }
      if (
        (targetRatio || '16:9').trim() === '16:9' &&
        typeof info.latestAiAspectRatio === 'number' &&
        info.latestAiAspectRatio > 0 &&
        info.latestAiAspectRatio < 1.25
      ) {
        return {
          skip: false,
          skipReason: '',
          reprocessReason: `bản AI trước bị khung dọc (tỷ lệ ${info.latestAiAspectRatio.toFixed(2)} < 1.25), tự động tạo lại 16:9`,
        };
      }
      return {
        skip: true,
        skipReason: 'đã có bản AI 16:9 đạt chuẩn',
        reprocessReason: '',
      };
    };

    const isGreyGeneratingSlot = (slot: FilmstripThumb): boolean =>
      Boolean(slot.isBusy || !slot.hasLoadedImg);

    const overnightKey = `flow_task1_${Date.now()}`;
    this.overnightMode?.registerActiveJob(overnightKey, 'Google Flow • Task 1');
    try {
      this.sessionConfigCache = {
        configured: false,
        model: config.model || FLOW_DEFAULT_MODEL,
        aspectRatio: config.aspectRatio || '16:9',
        resolution: config.nativeResolution || '2K',
        thinkingLevel: config.thinkingLevel || 'medium',
      };
      const conn = await this.connectToFlowPage(
        config.cdpUrl,
        config.targetTabId,
      );
      browser = conn.browser;
      const page = conn.page;
      activePage1 = page;

      const startUrl = page.url();
      const lockedCollectionUrl = /\/(project|collection)\//i.test(startUrl)
        ? this.flowNav.extractProjectGridUrl(startUrl) || startUrl
        : null;
      if (lockedCollectionUrl) {
        const colName = await this.extractCollectionName(page);
        this.task1State.lockedCollectionUrl = lockedCollectionUrl;
        this.task1State.lockedCollectionName = colName;
        this.gateway.emitTask1({ ...this.task1State });
        this.addLog(
          'task1',
          'info',
          `Đã khóa phạm vi thao tác tại dự án: ${colName}`,
        );
      }

      // Phát hiện giao diện Angular mới (flow.google.com/project/... không còn Filmstrip)
      const isCurrentlyEdit = /\/edit\//i.test(page.url());
      const hasFilmstrip = isCurrentlyEdit
        ? await this.flowNav.hasLegacyFilmstrip(page)
        : false;

      if (!hasFilmstrip && this.flowNav.isFlowProjectUrl(page.url())) {
        const projectGridUrl =
          this.flowNav.extractProjectGridUrl(page.url()) || lockedCollectionUrl || '';
        const host = this.createFlowHostCallbacks();
        const processedKeys = new Set<string>();
        const genericNames = new Set(['', 'flow_image', 'ảnh hiện tại']);
        const markProcessedKeys = (
          wfId?: string,
          mediaIds?: string[],
          fileName?: string,
        ) => {
          if (wfId && wfId.trim()) {
            const cleanWf = wfId.trim();
            processedKeys.add(`wf:${cleanWf}`);
            processedKeys.add(cleanWf);
            submittedIds.add(cleanWf);
          }
          if (Array.isArray(mediaIds)) {
            for (const mid of mediaIds) {
              const cleanMid = (mid || '').trim();
              if (cleanMid) {
                processedKeys.add(`mid:${cleanMid}`);
                processedKeys.add(cleanMid);
                submittedIds.add(cleanMid);
              }
            }
          }
          const normName = (fileName || '').trim().toLowerCase();
          if (normName && !genericNames.has(normName)) {
            processedKeys.add(`name:${normName}`);
          }
        };
        let handledCurrentEdit = false;

        // Trường hợp A: Tab Chrome 9222 đang mở sẵn bên trong /project/<projectId>/edit/<workflowId>
        if (isCurrentlyEdit) {
          handledCurrentEdit = true;
          await this.waitForEditorHeaderReady(page, this.task1Ctrl, 8000);
          await this.ensureHistoryPanelOpen(page, this.task1Ctrl);
          const curInfo = await this.readEditorImageInfo(page);
          const curWfId = this.flowNav.extractMediaId(page.url());
          const preHistoryIds = await this.flowNav.readEditorHistoryMediaIds(page);
          markProcessedKeys(curWfId, preHistoryIds, curInfo.imageName);

          this.task1State.currentItemName = curInfo.imageName;
          this.task1State.total = Math.max(this.task1State.total, 1);
          this.addLog(
            'task1',
            'info',
            `[Ảnh đang mở] Phát hiện màn hình chỉnh sửa trực tiếp ("${curInfo.imageName}") - bắt đầu xử lý ngay...`,
          );
          this.gateway.emitTask1({ ...this.task1State });

          const curDecision = evaluateSkipDecision(
            curInfo,
            config.aspectRatio || '16:9',
          );
          if (curDecision.skip) {
            this.task1State.skipped += 1;
            this.addLog(
              'task1',
              'info',
              `Bỏ qua "${curInfo.imageName}" (${curDecision.skipReason}).`,
            );
          } else {
            if (curDecision.reprocessReason) {
              this.sessionConfigCache.configured = false;
              this.addLog(
                'task1',
                'warn',
                `Tạo lại "${curInfo.imageName}": ${curDecision.reprocessReason}.`,
              );
            }
            const resolvedCurPrompt =
              config.autoMatchPromptByFileName && this.promptLibrary
                ? this.promptLibrary.resolveEffectivePromptForPath(
                    curInfo.imageName,
                    config.timeOfDayMode || 'morning_sun',
                    config.aspectRatio || '16:9',
                  )
                : null;
            const perImageCurPrompt = resolvedCurPrompt
              ? resolvedCurPrompt.prompt
              : config.prompt;
            const promptCategoryLabel = resolvedCurPrompt
              ? resolvedCurPrompt.folderCode
              : 'Thủ công';

            try {
              const execCur = await this.executeTask1SubmitAndMaybeWait({
                page,
                config: {
                  ...config,
                  prompt: perImageCurPrompt,
                  model: config.model || FLOW_DEFAULT_MODEL,
                  aspectRatio: config.aspectRatio || '16:9',
                },
                ctrl: this.task1Ctrl,
                imageName: curInfo.imageName,
                imgNum: 1,
                totalLabel: '?',
                phaseLabel: 'Dự án',
              });
              const postHistoryIds = await this.flowNav.readEditorHistoryMediaIds(page);
              markProcessedKeys(curWfId, postHistoryIds, curInfo.imageName);
              if (execCur.outcome === 'done') {
                this.addLog(
                  'task1',
                  'success',
                  `[Đã gửi lệnh tạo] Đã nhập Prompt (${promptCategoryLabel}) và bấm tạo cho "${curInfo.imageName}"`,
                );
              } else if (execCur.outcome === 'timeout' || execCur.outcome === 'gen_error') {
                this.task1State.failed += 1;
                this.addLog(
                  'task1',
                  'error',
                  `Lỗi khi tạo "${curInfo.imageName}" (${execCur.outcome}).`,
                );
              }
            } catch (err) {
              this.task1State.failed += 1;
              const errMsg = err instanceof Error ? err.message : String(err);
              this.addLog(
                'task1',
                'error',
                `Lỗi thao tác trực tiếp "${curInfo.imageName}" tại ${page.url()}: ${errMsg}`,
              );
              this.gateway.emitTask1({ ...this.task1State });
            }
          }

          const exitedToGrid = await this.flowNav.exitEditToProjectGridSpa(
            page,
            projectGridUrl,
          );
          if (!exitedToGrid) {
            this.addLog(
              'task1',
              'warn',
              `Không tự quay lại được lưới dự án sau khi xong "${curInfo.imageName}" (URL hiện tại: ${page.url()}).`,
            );
          }
          await this.interruptibleSleep(this.task1Ctrl, 450);
        }

        // Trường hợp B: Duyệt toàn bộ các ảnh còn lại trên lưới /project/<projectId> bằng khóa 3 lớp (không so url.includes(mediaId))
        if (this.flowNav.isFlowProjectUrl(page.url()) && !/\/edit\//i.test(page.url())) {
          this.addLog(
            'task1',
            'info',
            'Đang duyệt lưới dự án Google Flow mới qua SPA Router (chống trùng workflowId / data-media-id / tên file)...',
          );

          for (let iter = 0; iter < 1000; iter++) {
            await this.checkPauseOrStop(this.task1Ctrl);
            const openRes = await this.flowNav.findAndOpenNextUnprocessedGridTile(
              page,
              processedKeys,
              this.task1Ctrl,
              host,
            );

            if (openRes.status === 'exhausted') {
              if (iter === 0 && !handledCurrentEdit && openRes.visibleTileCount === 0) {
                this.task1State.failed += 1;
                this.addLog(
                  'task1',
                  'error',
                  `Không tìm thấy thẻ ảnh nào trên lưới dự án (${page.url()}).`,
                );
              }
              break;
            }

            if (openRes.status === 'failed') {
              markProcessedKeys(undefined, [openRes.clickedMediaId], openRes.tileFileName);
              this.task1State.failed += 1;
              this.task1State.total = Math.max(
                this.task1State.total,
                openRes.visibleTileCount + (handledCurrentEdit ? 1 : 0),
              );
              this.task1State.step = `Lỗi mở ảnh "${openRes.tileFileName}": ${openRes.reason}`;
              this.addLog('task1', 'error', this.task1State.step);
              this.gateway.emitTask1({ ...this.task1State });
              continue;
            }

            markProcessedKeys(
              openRes.workflowId,
              [openRes.clickedMediaId],
              openRes.tileFileName,
            );

            await this.exitCropModeIfActive(page, this.task1Ctrl);
            await this.ensureHistoryPanelOpen(page, this.task1Ctrl);
            await this.interruptibleSleep(this.task1Ctrl, 300);

            const info = await this.readEditorImageInfo(page);
            const preIds = await this.flowNav.readEditorHistoryMediaIds(page);
            const resolvedName =
              info.imageName && info.imageName !== 'flow_image'
                ? info.imageName
                : openRes.tileFileName;
            markProcessedKeys(
              openRes.workflowId,
              [openRes.clickedMediaId, ...preIds],
              resolvedName,
            );

            this.task1State.currentItemName = resolvedName;
            const estimatedTotal = Math.max(
              this.task1State.total,
              openRes.visibleTileCount,
              this.task1State.processed +
                this.task1State.skipped +
                this.task1State.failed +
                1,
            );
            this.task1State.total = estimatedTotal;

            const skipDecision = evaluateSkipDecision(
              info,
              config.aspectRatio || '16:9',
            );
            if (skipDecision.skip) {
              this.task1State.skipped += 1;
              this.task1State.step = `Bỏ qua "${resolvedName}" (${skipDecision.skipReason})`;
              this.gateway.emitTask1({ ...this.task1State });
              this.addLog('task1', 'info', this.task1State.step);
              await this.flowNav.exitEditToProjectGridSpa(page, projectGridUrl);
              continue;
            }

            if (skipDecision.reprocessReason) {
              this.sessionConfigCache.configured = false;
              this.addLog(
                'task1',
                'warn',
                `Tạo lại "${resolvedName}": ${skipDecision.reprocessReason}.`,
              );
            }

            const imgNum = this.task1State.processed + 1;
            const totalLabel = String(this.task1State.total);
            this.task1State.step = `Đang xử lý ảnh #${imgNum}/${totalLabel} "${resolvedName}"...`;
            this.gateway.emitTask1({ ...this.task1State });

            const resolvedPromptInfo =
              config.autoMatchPromptByFileName && this.promptLibrary
                ? this.promptLibrary.resolveEffectivePromptForPath(
                    resolvedName,
                    config.timeOfDayMode || 'morning_sun',
                    config.aspectRatio || '16:9',
                  )
                : null;
            const perImagePrompt = resolvedPromptInfo
              ? resolvedPromptInfo.prompt
              : config.prompt;
            const promptCategoryLabel = resolvedPromptInfo
              ? resolvedPromptInfo.folderCode
              : 'Thủ công';

            try {
              const execRes = await this.executeTask1SubmitAndMaybeWait({
                page,
                config: {
                  ...config,
                  prompt: perImagePrompt,
                  model: config.model || FLOW_DEFAULT_MODEL,
                  aspectRatio: config.aspectRatio || '16:9',
                },
                ctrl: this.task1Ctrl,
                imageName: resolvedName,
                imgNum,
                totalLabel,
                phaseLabel: 'Dự án',
              });
              const postIds = await this.flowNav.readEditorHistoryMediaIds(page);
              markProcessedKeys(
                openRes.workflowId,
                [openRes.clickedMediaId, ...preIds, ...postIds],
                resolvedName,
              );
              if (execRes.outcome === 'done') {
                this.addLog(
                  'task1',
                  'success',
                  `[Đã gửi lệnh tạo] Đã nhập Prompt (${promptCategoryLabel}) và bấm tạo cho "${resolvedName}"`,
                );
              } else if (execRes.outcome === 'timeout' || execRes.outcome === 'gen_error') {
                this.task1State.failed += 1;
                this.addLog(
                  'task1',
                  'error',
                  `Lỗi tạo ảnh "${resolvedName}" (${execRes.outcome}).`,
                );
              }
            } catch (err) {
              this.task1State.failed += 1;
              const errMsg = err instanceof Error ? err.message : String(err);
              this.addLog(
                'task1',
                'error',
                `Lỗi xử lý ảnh "${resolvedName}" tại ${page.url()}: ${errMsg}`,
              );
              this.gateway.emitTask1({ ...this.task1State });
            }

            await this.flowNav.exitEditToProjectGridSpa(page, projectGridUrl);
            await this.interruptibleSleep(this.task1Ctrl, 350);
          }
        }

        this.task1State.status = 'completed';
        this.task1State.completedAt = Date.now();
        this.task1State.step = `Hoàn thành Công việc 1! Đã xử lý ${this.task1State.processed} ảnh (tải thẳng: ${this.task1State.savedCount ?? 0}, bỏ qua: ${this.task1State.skipped}, lỗi: ${this.task1State.failed}).`;
        this.addLog('task1', 'success', this.task1State.step);
        this.gateway.emitTask1({ ...this.task1State });
        this.gateway.emitComplete({
          task: 'task1',
          title: 'Hoàn thành Công việc 1 — Google Flow',
          message: this.task1State.step,
          state: { ...this.task1State },
        });
        this.asyncJob?.completeJob(
          'google_flow_task1',
          { ...this.task1State },
          this.task1State.processed,
        );
        return;
      }

      await this.enterEditorFromGridOrCurrent(page, 'task1', this.task1Ctrl);
      const initialCheck = await this.ensureInEditPageOrRecover(
        page,
        lockedCollectionUrl,
        lastValidEditUrl,
        'task1',
        this.task1Ctrl,
      );
      if (!initialCheck.inEditor) {
        throw new Error(
          `Không thể mở vào màn hình chỉnh sửa /edit/... (URL hiện tại: ${page.url()}).`,
        );
      }
      lastValidEditUrl = page.url();

      // ==================== PHA A: KIỂM TRA CHỚP NHOÁNG ĐẦU DANH SÁCH (CHÈN MỚI TINH) ====================
      if (config.startFromFirstInFilmstrip ?? true) {
        for (let r = 0; r < 4; r++) {
          await this.checkPauseOrStop(this.task1Ctrl);
          const rew = await this.scrollFilmstripContainer(page, -3000);
          await this.interruptibleSleep(this.task1Ctrl, 200);
          if (rew.after <= 1) break;
        }

        const initialScan = await this.scanFilmstrip(page);
        this.addLog(
          'task1',
          'info',
          `[Pha A] Kiểm tra nhanh đầu dải Filmstrip (${initialScan.thumbs.length} ô hiển thị, dừng ngay khi gặp 2 ô đã sửa/đang tạo liên tiếp)...`,
        );

        let headConsecutiveDone = 0;
        const checkedHeadKeys = new Set<string>();

        for (let step = 0; step < 25; step++) {
          await this.checkPauseOrStop(this.task1Ctrl);
          const recA = await this.ensureInEditPageOrRecover(
            page,
            lockedCollectionUrl,
            lastValidEditUrl,
            'task1',
            this.task1Ctrl,
          );
          if (!recA.inEditor) break;

          await this.setFilmstripScrollLeft(page, 0);
          await this.interruptibleSleep(this.task1Ctrl, 200);
          const headScan = await this.scanFilmstrip(page);
          if (headScan.thumbs.length === 0) break;

          const headLimit = Math.min(headScan.thumbs.length, 10);
          let nextHeadSlot: FilmstripThumb | null = null;
          for (let i = 0; i < headLimit; i++) {
            const s = headScan.thumbs[i];
            const k = s.label || s.src;
            if (!checkedHeadKeys.has(k)) {
              nextHeadSlot = s;
              checkedHeadKeys.add(k);
              break;
            }
          }
          if (!nextHeadSlot) break;

          if (isGreyGeneratingSlot(nextHeadSlot)) {
            headConsecutiveDone += 1;
            this.task1State.skipped += 1;
            this.addLog(
              'task1',
              'info',
              `[Pha A] Bỏ qua ô xám đang tạo ở đầu dải (${headConsecutiveDone}/2): "${nextHeadSlot.label || 'slot'}"`,
            );
            this.gateway.emitTask1({ ...this.task1State });
            if (headConsecutiveDone >= 2) break;
            continue;
          }

          const openedHead = await this.openFilmstripSlotAndWait(
            page,
            nextHeadSlot,
            this.task1Ctrl,
          );
          if (!openedHead) continue;

          lastValidEditUrl = page.url();
          const editId = this.extractEditId(lastValidEditUrl);
          visitedEditIds.add(editId);
          this.task1State.total = Math.max(
            this.task1State.total,
            visitedEditIds.size,
          );

          await this.exitCropModeIfActive(page, this.task1Ctrl);
          await this.ensureHistoryPanelOpen(page, this.task1Ctrl);
          await this.interruptibleSleep(this.task1Ctrl, 500);
          const info = await this.readEditorImageInfo(page);
          this.task1State.currentItemName = info.imageName;

          if (
            submittedIds.has(editId) ||
            checkedEditedIds.has(editId) ||
            info.isLoading ||
            (config.skipAiAndExisting && info.isAiGenerated)
          ) {
            checkedEditedIds.add(editId);
            this.task1State.skipped += 1;
            headConsecutiveDone += 1;
            this.task1State.step = `[Pha A] Đã có bản AI / đang tạo (${headConsecutiveDone}/2): "${info.imageName}"`;
            this.gateway.emitTask1({ ...this.task1State });
            this.addLog('task1', 'info', this.task1State.step);
            if (headConsecutiveDone >= 2) break;
          } else {
            headConsecutiveDone = 0;
            const imgNum = this.task1State.processed + 1;
            const totalLabel =
              this.task1State.total > 0 ? String(this.task1State.total) : '?';
            const usedModel = config.model || FLOW_DEFAULT_MODEL;
            const usedRatio = config.aspectRatio || '16:9';

            this.task1State.step = `[Pha A] Đang cấu hình & nhập Prompt cho ảnh #${imgNum} "${info.imageName}"...`;
            this.gateway.emitTask1({ ...this.task1State });

            const execRes = await this.executeTask1SubmitAndMaybeWait({
              page,
              config: {
                ...config,
                model: usedModel,
                aspectRatio: usedRatio,
              },
              ctrl: this.task1Ctrl,
              imageName: info.imageName,
              imgNum,
              totalLabel,
              phaseLabel: 'Pha A',
            });

            if (execRes.outcome === 'drifted') continue;
            if (
              execRes.outcome === 'done' ||
              execRes.outcome === 'timeout' ||
              execRes.outcome === 'gen_error'
            ) {
              submittedIds.add(editId);
            }
          }
        }
      }

      // ==================== PHA B: NHẢY THẲNG ĐUÔI PHẢI & RÚT NGƯỢC LÊN (TAIL-POP + EARLY-STOP) ====================
      this.addLog(
        'task1',
        'info',
        `[Pha B] Nhảy xuống đuôi phải Filmstrip để rút ngược từng ảnh chưa sửa (${smartBoundaryStop ? 'Dừng sớm khi chạm 3 ảnh đã sửa' : 'Quét toàn bộ từ cuối về đầu'})...`,
      );

      let skippedAtTailCount = 0;
      let consecutiveEditedCount = 0;

      let phaseBTicks = 0;
      while (true) {
        await this.checkPauseOrStop(this.task1Ctrl);
        phaseBTicks += 1;
        if (phaseBTicks % 15 === 0) {
          await this.interruptibleSleep(this.task1Ctrl, 120);
        }

        const recB = await this.ensureInEditPageOrRecover(
          page,
          lockedCollectionUrl,
          lastValidEditUrl,
          'task1',
          this.task1Ctrl,
        );
        if (!recB.inEditor) {
          throw new Error(
            `Không thể tự hồi phục vào màn hình /edit/... (URL hiện tại: ${page.url()}).`,
          );
        }
        await this.exitCropModeIfActive(page, this.task1Ctrl);

        // 1. Nhảy nhanh kịch về đuôi phải Filmstrip
        const rightEnd = await this.scrollFilmstripToRightEnd(
          page,
          this.task1Ctrl,
        );
        if (skippedAtTailCount > 0 && rightEnd.scrollLeft > 0) {
          const estBackPx = Math.max(0, (skippedAtTailCount - 3) * 30);
          if (estBackPx > 0) {
            await this.setFilmstripScrollLeft(
              page,
              Math.max(0, rightEnd.scrollLeft - estBackPx),
            );
            await this.interruptibleSleep(this.task1Ctrl, 250);
          }
        }

        // 2. Chọn ô mục tiêu từ phải sang trái (bỏ qua ô xám & ô vừa gửi chưa kịp nhảy lên đầu)
        let targetSlot: FilmstripThumb | null = null;
        for (let backStep = 0; backStep < 30; backStep++) {
          await this.checkPauseOrStop(this.task1Ctrl);
          const scan = await this.scanFilmstrip(page);
          const currentEditId = this.extractEditId(page.url());

          for (let i = scan.thumbs.length - 1; i >= 0; i--) {
            const s = scan.thumbs[i];
            const key = s.label || s.src;
            if (isGreyGeneratingSlot(s)) {
              continue;
            }
            if (checkedTailKeys.has(key)) {
              continue;
            }
            if (
              s.hasActiveAttr &&
              (submittedIds.has(currentEditId) ||
                checkedEditedIds.has(currentEditId))
            ) {
              continue;
            }
            targetSlot = s;
            break;
          }

          if (targetSlot) break;
          if (!scan.container || scan.container.scrollLeft <= 1) {
            break;
          }
          await this.setFilmstripScrollLeft(
            page,
            Math.max(0, scan.container.scrollLeft - 180),
          );
          await this.interruptibleSleep(this.task1Ctrl, 250);
        }

        if (!targetSlot) {
          this.addLog(
            'task1',
            'info',
            'Đã duyệt hết các ô hợp lệ trên dải Filmstrip từ cuối về đầu.',
          );
          break;
        }

        // 3. Mở ô mục tiêu và chờ URL/tên file cập nhật ổn định
        const openedTail = await this.openFilmstripSlotAndWait(
          page,
          targetSlot,
          this.task1Ctrl,
        );
        const slotKey = targetSlot.label || targetSlot.src;
        if (!openedTail) {
          checkedTailKeys.add(slotKey);
          skippedAtTailCount += 1;
          continue;
        }

        const recAfterClick = await this.ensureInEditPageOrRecover(
          page,
          lockedCollectionUrl,
          lastValidEditUrl,
          'task1',
          this.task1Ctrl,
        );
        if (!recAfterClick.inEditor) break;

        lastValidEditUrl = page.url();
        const editId = this.extractEditId(lastValidEditUrl);
        visitedEditIds.add(editId);
        this.task1State.total = Math.max(
          this.task1State.total,
          visitedEditIds.size,
        );

        // Nếu mở trúng ảnh vừa gửi prompt (Flow mất 1s chưa kịp đẩy lên đầu): chờ ngắn hoặc đánh dấu bỏ qua
        if (submittedIds.has(editId)) {
          const seen = (justSubmittedSeenCount.get(editId) ?? 0) + 1;
          justSubmittedSeenCount.set(editId, seen);
          if (seen <= 1) {
            await this.interruptibleSleep(this.task1Ctrl, 1000);
          } else {
            checkedTailKeys.add(slotKey);
            skippedAtTailCount += 1;
          }
          continue;
        }

        await this.exitCropModeIfActive(page, this.task1Ctrl);
        await this.ensureHistoryPanelOpen(page, this.task1Ctrl);
        await this.interruptibleSleep(this.task1Ctrl, 500);
        const info = await this.readEditorImageInfo(page);
        this.task1State.currentItemName = info.imageName;

        // 4. Kiểm tra trạng thái chỉnh sửa qua cột Nhật ký bên phải
        if (
          checkedEditedIds.has(editId) ||
          info.isLoading ||
          (config.skipAiAndExisting && info.isAiGenerated)
        ) {
          checkedEditedIds.add(editId);
          checkedTailKeys.add(slotKey);
          skippedAtTailCount += 1;
          consecutiveEditedCount += 1;
          this.task1State.skipped += 1;
          this.task1State.step = `Đã có bản AI (${consecutiveEditedCount}/${EARLY_STOP_THRESHOLD} chạm ranh giới): "${info.imageName}"`;
          this.gateway.emitTask1({ ...this.task1State });
          this.addLog('task1', 'info', this.task1State.step);

          if (
            smartBoundaryStop &&
            consecutiveEditedCount >= EARLY_STOP_THRESHOLD
          ) {
            this.addLog(
              'task1',
              'success',
              `Đã chạm ranh giới khối ảnh đã chỉnh sửa ở phía trên (${EARLY_STOP_THRESHOLD} ảnh liên tiếp đã có AI) -> Dừng sớm tối ưu, không cần duyệt lại phần đầu!`,
            );
            break;
          }
        } else {
          consecutiveEditedCount = 0;
          const imgNum = this.task1State.processed + 1;
          const totalLabel =
            this.task1State.total > 0 ? String(this.task1State.total) : '?';
          const usedModel = config.model || FLOW_DEFAULT_MODEL;
          const usedRatio = config.aspectRatio || '16:9';

          this.task1State.step = `Đang cấu hình & nhập Prompt cho ảnh #${imgNum} "${info.imageName}"...`;
          this.gateway.emitTask1({ ...this.task1State });

          const execRes = await this.executeTask1SubmitAndMaybeWait({
            page,
            config: {
              ...config,
              model: usedModel,
              aspectRatio: usedRatio,
            },
            ctrl: this.task1Ctrl,
            imageName: info.imageName,
            imgNum,
            totalLabel,
            phaseLabel: 'Pha B',
          });

          if (execRes.outcome === 'drifted') {
            continue;
          }

          if (execRes.outcome === 'done' || execRes.outcome === 'timeout') {
            submittedIds.add(editId);
          } else {
            // Lỗi tạo ảnh / gửi lỗi -> đánh dấu bỏ qua trên Filmstrip để chuyển tiếp an toàn, không kẹt vòng lặp
            checkedTailKeys.add(slotKey);
            skippedAtTailCount += 1;
            submittedIds.add(editId);
          }
        }
      }

      // Giữ nguyên màn hình /edit/... hiện tại sau khi đi hết dải Filmstrip (KHÔNG bấm Xong)
      this.task1State.status = 'completed';
      this.task1State.completedAt = Date.now();
      this.task1State.step = `Hoàn thành Công việc 1! Đã gửi Prompt cho ${this.task1State.processed} ảnh (bỏ qua ${this.task1State.skipped}, lỗi ${this.task1State.failed}).`;
      this.addLog('task1', 'success', this.task1State.step);
      this.gateway.emitTask1({ ...this.task1State });
      this.gateway.emitComplete({
        task: 'task1',
        title: 'Hoàn thành Công việc 1 — Google Flow',
        message: this.task1State.step,
        state: { ...this.task1State },
      });
      this.activityLog?.record({
        step: 'step3',
        toolName: 'Google Flow • Gửi Prompt',
        targetName: this.task1State.lockedCollectionName || 'Google Flow',
        statsText: `${this.task1State.processed} ảnh (bỏ qua ${this.task1State.skipped}, lỗi ${this.task1State.failed})`,
        durationSec:
          ((this.task1State.completedAt || Date.now()) -
            (this.task1State.startedAt || Date.now())) /
          1000,
        status: 'success',
      });
      this.asyncJob?.completeJob(
        'google_flow_task1',
        { ...this.task1State },
        this.task1State.processed,
      );
    } catch (err) {
      if (
        this.task1Ctrl.stopped ||
        (err instanceof Error && err.message === '__STOPPED__')
      ) {
        return;
      }
      const msg = err instanceof Error ? err.message : String(err);
      this.asyncJob?.failJob('google_flow_task1', msg);
      void this.traceRecorder?.capturePageFailure(
        'google_flow_task1',
        activePage1,
        err,
        this.logs.slice(-15).map((l) => l.message),
      );
      this.task1State.status = 'error';
      this.task1State.error = msg;
      this.task1State.step = `Lỗi: ${msg}`;
      this.task1State.completedAt = Date.now();
      this.addLog('task1', 'error', msg);
      this.gateway.emitTask1({ ...this.task1State });
      this.activityLog?.record({
        step: 'step3',
        toolName: 'Google Flow • Gửi Prompt',
        targetName: this.task1State.lockedCollectionName || 'Google Flow',
        statsText: `Lỗi: ${msg}`,
        durationSec:
          ((this.task1State.completedAt || Date.now()) -
            (this.task1State.startedAt || Date.now())) /
          1000,
        status: 'error',
      });
    } finally {
      this.overnightMode?.unregisterActiveJob(overnightKey);
      if (browser) {
        await browser.close().catch(() => undefined);
      }
    }
  }

  // ==================== CÔNG VIỆC 2: VÀO /edit/... -> DOWNLOAD 2K -> FILMSTRIP ====================

  private resolveSafeDownloadPath(dir: string, suggestedName: string): string {
    return this.flowUpscale.resolveSafeDownloadPath(dir, suggestedName);
  }

  private snapshotDirectory(
    dir: string,
  ): Map<string, { size: number; mtimeMs: number }> {
    return this.flowUpscale.snapshotDirectory(dir);
  }

  private hasActiveTempDownloads(dir: string): boolean {
    return this.flowUpscale.hasActiveTempDownloads(dir);
  }

  private detectNewCompletedImageInDir(
    dir: string,
    before: Map<string, { size: number; mtimeMs: number }>,
  ): string | null {
    return this.flowUpscale.detectNewCompletedImageInDir(dir, before);
  }

  private doesFilenameMatchImage(
    fileName: string,
    imageName: string,
    targetRes: '1K' | '2K' | '4K' = '2K',
  ): boolean {
    return this.flowUpscale.doesFilenameMatchImage(fileName, imageName, targetRes);
  }

  private findDownloadedFileName(
    downloadsDir: string,
    imageName: string,
    targetRes: '1K' | '2K' | '4K' = '2K',
  ): string | null {
    return this.flowUpscale.findDownloadedFileName(downloadsDir, imageName, targetRes);
  }

  private hasDownloaded2KFile(
    downloadsDir: string,
    imageName: string,
    targetRes: '1K' | '2K' | '4K' = '2K',
  ): boolean {
    return this.flowUpscale.hasDownloaded2KFile(downloadsDir, imageName, targetRes);
  }

  async openEditUrlInWorkingChrome(params: {
    cdpUrl?: string;
    targetTabId?: string;
    editUrl: string;
  }): Promise<{ opened: boolean }> {
    const url = (params?.editUrl || '').trim();
    if (!url) {
      throw new BadRequestException('Thiếu editUrl để mở trên Chrome.');
    }
    const cdpUrl = this.normalizeCdpUrl(params.cdpUrl);
    let browser: Browser | null = null;
    let activePage1: Page | null = null;
    try {
      const conn = await this.connectToFlowPage(cdpUrl, params.targetTabId);
      browser = conn.browser;
      await conn.page.goto(url, {
        waitUntil: 'domcontentloaded',
        timeout: 30000,
      });
      await conn.page.bringToFront().catch(() => undefined);
    } finally {
      if (browser) {
        await browser.close().catch(() => undefined);
      }
    }
    await this.chrome9222.bringChrome9222ToFront({
      cdpUrl: this.chrome9222.getActiveCdpUrl(),
      port: this.chrome9222.getActiveDebugPort(),
      targetUrl: url,
      profileDir: this.workingProfileDir,
      preferredUrlMatcher: (u) => u.includes(url) || this.isFlowUrl(u),
    });
    return { opened: true };
  }

  async startRetry1KUpgrade(params: {
    cdpUrl: string;
    targetTabId?: string;
    saveDirectory?: string;
    delayMs?: number;
    refreshOnUpscaleErrorCount?: number;
  }): Promise<FlowTaskState> {
    this.assertIdleBeforeStart();
    const pending = this.flowFallbackStore.getPending1KForUpgrade();
    if (pending.length === 0) {
      throw new BadRequestException(
        'Danh sách không có file 1K nào đang chờ tải lại lên 2K/4K.',
      );
    }

    this.task2Ctrl = { paused: false, stopped: false, resumeResolver: null };
    this.pendingFallbackPrompt = null;
    this.pendingFallbackResolver = null;
    this.gateway.emitAskResolutionFallback(null);

    this.task2State = {
      status: 'running',
      step: `Đang thử tải lại lên 2K/4K cho ${pending.length} file chỉ có 1K...`,
      processed: 0,
      total: pending.length,
      failed: 0,
      skipped: 0,
      triggeredCount: 0,
      savedCount: 0,
      saved4KCount: 0,
      inFlightCount: 0,
      saved1KCount: pending.length,
      currentItemName: '',
      startedAt: Date.now(),
    };
    this.gateway.emitTask2({ ...this.task2State });
    this.addLog(
      'task2',
      'info',
      `Bắt đầu tải lại lên 2K/4K cho ${pending.length} ảnh mới xuất 1K...`,
    );

    void this.runRetry1KUpgrade(params, pending);
    return this.task2State;
  }

  private async runRetry1KUpgrade(
    params: {
      cdpUrl: string;
      targetTabId?: string;
      saveDirectory?: string;
      delayMs?: number;
      refreshOnUpscaleErrorCount?: number;
    },
    pending: FlowFallbackRecord[],
  ) {
    let browser: Browser | null = null;
    let activePage1: Page | null = null;
    let activePage: Page | null = null;
    const customSaveDir = (params.saveDirectory || '').trim();
    const watchDir = customSaveDir
      ? path.resolve(customSaveDir)
      : path.join(os.homedir(), 'Downloads');
    const refreshCount = Math.min(
      5,
      Math.max(1, Math.round(params.refreshOnUpscaleErrorCount ?? 2)),
    );
    const delayMs = Math.min(
      10000,
      Math.max(300, Math.round(params.delayMs ?? 800)),
    );
    const pwCompletedFiles = new Set<string>();
    const UPSCALE_ERR_TEXT_RE =
      /Không tăng được độ phân giải|không thể tăng độ phân giải|không thể tải|đã xảy ra lỗi|sự cố|quá tải|unable to upscale|couldn't upscale|failed to upscale|cannot upscale|failed to download|too many/i;

    const bgDownloadHandler = (dl: any) => {
      const suggested =
        typeof dl.suggestedFilename === 'function'
          ? dl.suggestedFilename()
          : '';
      if (customSaveDir) {
        const targetPath = this.resolveSafeDownloadPath(
          customSaveDir,
          suggested || `flow_${Date.now()}.jpg`,
        );
        Promise.resolve(dl.saveAs(targetPath))
          .then(() => {
            if (suggested) pwCompletedFiles.add(suggested);
            pwCompletedFiles.add(path.basename(targetPath));
          })
          .catch(() => undefined);
      } else {
        Promise.resolve(typeof dl.path === 'function' ? dl.path() : null)
          .then((savedPath) => {
            if (savedPath && suggested) {
              pwCompletedFiles.add(suggested);
            }
          })
          .catch(() => undefined);
      }
    };

    const findSavedOnDisk = (
      imageName: string,
      targetRes: '2K' | '4K',
    ): string | null => {
      const onDisk = this.findDownloadedFileName(watchDir, imageName, targetRes);
      if (onDisk) return onDisk;
      for (const fname of pwCompletedFiles) {
        if (this.doesFilenameMatchImage(fname, imageName, targetRes)) {
          return fname;
        }
      }
      return null;
    };

    try {
      if (customSaveDir) {
        fs.mkdirSync(customSaveDir, { recursive: true });
      }

      const conn = await this.connectToFlowPage(
        params.cdpUrl,
        params.targetTabId,
      );
      browser = conn.browser;
      const page = conn.page;
      activePage1 = page;
      activePage = page;
      page.on('download', bgDownloadHandler);

      const cdp = await page.context().newCDPSession(page);
      await (cdp as any)
        .send('Browser.setDownloadBehavior', {
          behavior: customSaveDir ? 'allow' : 'default',
          ...(customSaveDir ? { downloadPath: watchDir } : {}),
          eventsEnabled: true,
        })
        .catch(() => undefined);

      for (let i = 0; i < pending.length; i++) {
        const rec = pending[i];
        await this.checkPauseOrStop(this.task2Ctrl);

        this.task2State.currentItemName = rec.imageName;
        this.task2State.step = ` (${i + 1}/${pending.length}) Đang thử nâng lại 2K/4K cho "${rec.imageName}"...`;
        this.gateway.emitTask2({ ...this.task2State });

        const existing2K = findSavedOnDisk(rec.imageName, '2K');
        if (existing2K) {
          this.flowFallbackStore.markResolvedToHigherRes(
            rec.editUrl,
            rec.imageName,
            '2K',
            existing2K,
          );
          this.gateway.emitFallbackRecords(this.flowFallbackStore.getAll());
          this.task2State.processed += 1;
          this.task2State.savedCount = (this.task2State.savedCount ?? 0) + 1;
          this.addLog(
            'task2',
            'success',
            `Đã thấy sẵn file 2K cho "${rec.imageName}" (${existing2K}) -> Đánh dấu đã lên 2K.`,
          );
          this.task2State.saved1KCount =
            this.flowFallbackStore.getPending1KForUpgrade().length;
          this.gateway.emitTask2({ ...this.task2State });
          continue;
        }

        await page
          .goto(rec.editUrl, { waitUntil: 'domcontentloaded', timeout: 30000 })
          .catch(() => undefined);
        for (let r = 1; r <= 2; r++) {
          await this.checkPauseOrStop(this.task2Ctrl);
          await page
            .reload({ waitUntil: 'domcontentloaded', timeout: 30000 })
            .catch(() => undefined);
          await this.interruptibleSleep(this.task2Ctrl, 2000);
        }

        await this.waitForEditorHeaderReady(page, this.task2Ctrl, 10000);
        await this.interruptibleSleep(this.task2Ctrl, 2000);

        let upgraded = false;
        const outcome2K = await this.triggerEditorDownloadWithRetry(
          page,
          cdp,
          rec.imageName,
          '2K',
          watchDir,
          refreshCount,
          false,
          async () => undefined,
          1,
        );

        if (outcome2K.status === 'triggered') {
          this.task2State.triggeredCount =
            (this.task2State.triggeredCount ?? 0) + 1;
          let savedFile = findSavedOnDisk(rec.imageName, '2K');
          const deadline = Date.now() + 45000;
          while (!savedFile && Date.now() < deadline) {
            await this.checkPauseOrStop(this.task2Ctrl);
            savedFile = findSavedOnDisk(rec.imageName, '2K');
            if (savedFile) break;
            const snack = await this.readFlowSnackbarState(page);
            if (
              (snack.text && UPSCALE_ERR_TEXT_RE.test(snack.text)) ||
              snack.hasErrorIcon
            ) {
              break;
            }
            await this.interruptibleSleep(this.task2Ctrl, 500);
          }

          if (savedFile) {
            this.flowFallbackStore.markResolvedToHigherRes(
              rec.editUrl,
              rec.imageName,
              '2K',
              savedFile,
            );
            this.gateway.emitFallbackRecords(this.flowFallbackStore.getAll());
            this.task2State.processed += 1;
            this.task2State.savedCount = (this.task2State.savedCount ?? 0) + 1;
            upgraded = true;
            this.addLog(
              'task2',
              'success',
              `Đã tải bù thành công bản 2K cho "${rec.imageName}" (${savedFile})!`,
            );
          }
        }

        // Nếu 2K vẫn nghẽn -> tự động thử tiếp bản 4K thay thế
        if (!upgraded) {
          this.addLog(
            'task2',
            'info',
            ` "${rec.imageName}" vẫn nghẽn ở 2K — thử nâng sang 4K thay thế...`,
          );
          const try4K = await this.trigger4KFallbackOnCurrentEditor(
            page,
            cdp,
            rec.imageName,
            watchDir,
          );
          if (try4K.ok) {
            this.task2State.triggeredCount =
              (this.task2State.triggeredCount ?? 0) + 1;
            let saved4KFile =
              findSavedOnDisk(rec.imageName, '4K') ||
              (try4K.alreadySaved ? try4K.savedFileName : null);
            const deadline4K = Date.now() + 45000;
            while (!saved4KFile && Date.now() < deadline4K) {
              await this.checkPauseOrStop(this.task2Ctrl);
              saved4KFile = findSavedOnDisk(rec.imageName, '4K');
              if (saved4KFile) break;
              const snack = await this.readFlowSnackbarState(page);
              if (
                (snack.text && UPSCALE_ERR_TEXT_RE.test(snack.text)) ||
                snack.hasErrorIcon
              ) {
                break;
              }
              await this.interruptibleSleep(this.task2Ctrl, 500);
            }

            if (saved4KFile) {
              this.flowFallbackStore.markResolvedToHigherRes(
                rec.editUrl,
                rec.imageName,
                '4K',
                saved4KFile,
              );
              this.gateway.emitFallbackRecords(this.flowFallbackStore.getAll());
              this.task2State.saved4KCount =
                (this.task2State.saved4KCount ?? 0) + 1;
              upgraded = true;
              this.addLog(
                'task2',
                'success',
                `Đã nâng cấp từ 1K lên bản 4K thành công cho "${rec.imageName}" (${saved4KFile})!`,
              );
            }
          }
        }

        if (!upgraded) {
          this.task2State.failed += 1;
          this.addLog(
            'task2',
            'warn',
            `Cả 2K và 4K đều chưa về file cho "${rec.imageName}" — giữ nguyên trạng thái 1K.`,
          );
        }

        this.task2State.saved1KCount =
          this.flowFallbackStore.getPending1KForUpgrade().length;
        this.gateway.emitTask2({ ...this.task2State });
        await this.interruptibleSleep(this.task2Ctrl, delayMs);
      }

      this.task2State.status = 'completed';
      this.task2State.completedAt = Date.now();
      this.task2State.saved1KCount =
        this.flowFallbackStore.getPending1KForUpgrade().length;
      this.task2State.step = `Hoàn tất tải lại 2K/4K! Lên 2K: ${this.task2State.savedCount ?? 0} | Lên 4K: ${this.task2State.saved4KCount ?? 0} | Còn lại 1K: ${this.task2State.saved1KCount}.`;
      this.addLog('task2', 'success', this.task2State.step);
      this.gateway.emitTask2({ ...this.task2State });
      this.gateway.emitComplete({
        task: 'task2',
        title: 'Hoàn tất nâng cấp danh sách 1K lên 2K/4K — Google Flow',
        message: this.task2State.step,
        state: { ...this.task2State },
      });
      this.activityLog?.record({
        step: 'step3',
        toolName: 'Google Flow — Tải lại 1K lên 2K/4K',
        targetName:
          this.task2State.lockedCollectionName ||
          path.basename(watchDir || 'Google Flow'),
        inputSummary: `${pending.length} ảnh 1K`,
        outputDir: watchDir || '',
        statsText: `Lên 2K: ${this.task2State.savedCount ?? 0}, Lên 4K: ${this.task2State.saved4KCount ?? 0}, Còn 1K: ${this.task2State.saved1KCount ?? 0}`,
        durationSec: Math.round(
          ((this.task2State.completedAt ?? Date.now()) -
            (this.task2State.startedAt ?? Date.now())) /
            1000,
        ),
        status: 'success',
      });
    } catch (err) {
      if (
        this.task2Ctrl.stopped ||
        (err instanceof Error && err.message === '__STOPPED__')
      ) {
        return;
      }
      const msg = err instanceof Error ? err.message : String(err);
      this.task2State.status = 'error';
      this.task2State.error = msg;
      this.task2State.step = `Lỗi: ${msg}`;
      this.task2State.completedAt = Date.now();
      this.addLog('task2', 'error', msg);
      this.gateway.emitTask2({ ...this.task2State });
      this.activityLog?.record({
        step: 'step3',
        toolName: 'Google Flow — Tải lại 1K lên 2K/4K',
        targetName:
          this.task2State.lockedCollectionName ||
          path.basename(watchDir || 'Google Flow'),
        outputDir: watchDir || '',
        statsText: `Lỗi: ${msg.slice(0, 120)}`,
        durationSec: Math.round(
          ((this.task2State.completedAt ?? Date.now()) -
            (this.task2State.startedAt ?? Date.now())) /
            1000,
        ),
        status: 'error',
      });
    } finally {
      if (activePage) {
        activePage.off('download', bgDownloadHandler);
      }
      if (browser) {
        await browser.close().catch(() => undefined);
      }
    }
  }

  private async trigger4KFallbackOnCurrentEditor(
    page: Page,
    cdp: any,
    imageName: string,
    watchDir: string,
  ): Promise<{ ok: boolean; alreadySaved: boolean; savedFileName: string; reason: string }> {
    return this.flowUpscale.trigger4KFallbackOnCurrentEditor(page, cdp, imageName, watchDir, this.createFlowHostCallbacks());
  }

  private async download1KFallbackOnCurrentEditor(
    page: Page,
    cdp: any,
    imageName: string,
    customSaveDir: string,
    watchDir: string,
  ): Promise<{ ok: boolean; savedFileName: string }> {
    return this.flowUpscale.download1KFallbackOnCurrentEditor(page, cdp, imageName, customSaveDir, watchDir, this.createFlowHostCallbacks());
  }

  private async runTask2AutoDownload2K(config: FlowTask2Config) {
    let browser: Browser | null = null;
    let activePage1: Page | null = null;
    let activePage: Page | null = null;
    const visitedEditIds = new Set<string>();
    const visitedThumbSrcs = new Set<string>();
    const customSaveDir = (config.saveDirectory || '').trim();
    const watchDir = customSaveDir
      ? path.resolve(customSaveDir)
      : path.join(os.homedir(), 'Downloads');
    const resolution = config.resolution || '2K';
    const maxConcurrent = Math.min(
      4,
      Math.max(1, Math.round(config.maxConcurrent ?? 3)),
    );
    const delayMs = Math.min(
      10000,
      Math.max(200, Math.round(config.delayMs ?? 800)),
    );
    const refreshCount = Math.min(
      5,
      Math.max(1, Math.round(config.refreshOnUpscaleErrorCount ?? 2)),
    );
    const waitCompleteTimeoutSec = Math.min(
      300,
      Math.max(20, Math.round(config.waitCompleteTimeoutSec ?? 90)),
    );
    const waitCompleteTimeoutMs = waitCompleteTimeoutSec * 1000;
    this.activeTask2DownloadMode =
      config.downloadMode === 'fast_continue'
        ? 'fast_continue'
        : 'wait_complete';
    this.task2State.downloadMode = this.activeTask2DownloadMode;
    const smartBoundaryStop = config.smartBoundaryStop ?? true;
    const TASK2_EARLY_STOP_THRESHOLD = 3;
    let consecutiveUnedited = 0;
    let fallbackPolicy: FallbackResolutionPolicy =
      config.fallbackPolicy || 'ask';

    const overnightKey = `flow_task2_${Date.now()}`;
    this.overnightMode?.registerActiveJob(overnightKey, `Google Flow • Tải ${resolution}`);
    const inFlightMap = new Map<
      string,
      {
        editId: string;
        imageName: string;
        editUrl: string;
        targetRes: '1K' | '2K' | '4K';
        isFallback4K?: boolean;
        startedAt: number;
      }
    >();
    const attemptedMap = new Map<
      string,
      {
        editId: string;
        imageName: string;
        editUrl: string;
        targetRes: '1K' | '2K' | '4K';
        isFallback4K?: boolean;
      }
    >();
    const retryQueue = new Map<
      string,
      { editId: string; imageName: string; editUrl: string }
    >();
    const triggeredEditIds = new Set<string>();
    const saved2KIds = new Set<string>();
    const saved4KIds = new Set<string>();
    const saved1KIds = new Set<string>();
    const pwCompletedFiles = new Set<string>();

    const UPSCALE_ERR_TEXT_RE =
      /Không tăng được độ phân giải|không thể tăng độ phân giải|không thể tải|đã xảy ra lỗi|sự cố|quá tải|unable to upscale|couldn't upscale|failed to upscale|cannot upscale|failed to download|too many/i;
    const UPSCALE_IN_PROGRESS_RE =
      /Đang tăng độ phân giải|tải xuống sẽ tự động bắt đầu|tự động bắt đầu|Upscaling your image|download will start automatically|starting download/i;
    const UPSCALE_DONE_RE =
      /hoàn tất|đã tải|bắt đầu tải|complete|completed|downloaded|saved/i;

    const emitCounters = () => {
      this.task2State.triggeredCount = triggeredEditIds.size;
      this.task2State.savedCount = saved2KIds.size;
      this.task2State.saved4KCount = saved4KIds.size;
      this.task2State.processed = saved2KIds.size;
      this.task2State.inFlightCount = inFlightMap.size;
      this.task2State.saved1KCount = saved1KIds.size;
      this.task2State.downloadMode = this.activeTask2DownloadMode;
      this.gateway.emitTask2({ ...this.task2State });
    };

    const findSavedFileForRes = (
      imageName: string,
      targetRes: '1K' | '2K' | '4K',
    ): string | null => {
      const diskFile = this.findDownloadedFileName(
        watchDir,
        imageName,
        targetRes,
      );
      if (diskFile) return diskFile;
      for (const fname of pwCompletedFiles) {
        if (this.doesFilenameMatchImage(fname, imageName, targetRes)) {
          return fname;
        }
      }
      return null;
    };

    const isItemSavedOnDisk = (
      imageName: string,
      targetRes: '1K' | '2K' | '4K' = resolution,
    ): boolean => {
      return !!findSavedFileForRes(imageName, targetRes);
    };

    const syncInFlightWithDisk = () => {
      let changed = false;
      for (const [editId, item] of attemptedMap.entries()) {
        if (saved2KIds.has(editId) || saved4KIds.has(editId)) continue;
        const savedFile = findSavedFileForRes(item.imageName, item.targetRes);
        if (!savedFile) continue;

        const wasInFlight = inFlightMap.has(editId);
        inFlightMap.delete(editId);
        retryQueue.delete(editId);
        changed = true;

        if (item.targetRes === '4K' && item.isFallback4K) {
          saved4KIds.add(editId);
          if (
            this.flowFallbackStore.updateSavedFileName(
              item.editUrl,
              item.imageName,
              savedFile,
            )
          ) {
            this.gateway.emitFallbackRecords(this.flowFallbackStore.getAll());
          }
          this.addLog(
            'task2',
            'success',
            `Đã lưu xong file 4K thay thế về máy: ${item.imageName} (${savedFile})${wasInFlight ? ` (Đang chạy ngầm: ${inFlightMap.size})` : ''}`,
          );
        } else {
          saved2KIds.add(editId);
          if (
            item.targetRes === '2K' &&
            this.flowFallbackStore.markResolvedToHigherRes(
              item.editUrl,
              item.imageName,
              '2K',
              savedFile,
            )
          ) {
            this.gateway.emitFallbackRecords(this.flowFallbackStore.getAll());
          }
          this.addLog(
            'task2',
            'success',
            `Đã lưu xong file ${item.targetRes} về máy: ${item.imageName} (${savedFile})${wasInFlight ? ` (Đang chạy ngầm: ${inFlightMap.size})` : ''}`,
          );
        }
      }

      for (const [editId, item] of Array.from(inFlightMap.entries())) {
        const savedFile = findSavedFileForRes(item.imageName, item.targetRes);
        if (saved2KIds.has(editId) || saved4KIds.has(editId) || savedFile) {
          inFlightMap.delete(editId);
          retryQueue.delete(editId);
          if (item.targetRes === '4K' && item.isFallback4K) {
            saved4KIds.add(editId);
            if (
              savedFile &&
              this.flowFallbackStore.updateSavedFileName(
                item.editUrl,
                item.imageName,
                savedFile,
              )
            ) {
              this.gateway.emitFallbackRecords(this.flowFallbackStore.getAll());
            }
          } else {
            saved2KIds.add(editId);
            if (
              savedFile &&
              item.targetRes === '2K' &&
              this.flowFallbackStore.markResolvedToHigherRes(
                item.editUrl,
                item.imageName,
                '2K',
                savedFile,
              )
            ) {
              this.gateway.emitFallbackRecords(this.flowFallbackStore.getAll());
            }
          }
          changed = true;
        }
      }

      if (changed) {
        emitCounters();
      }
    };

    const drainInFlightBeforeReload = async (maxWaitMs = 20000) => {
      syncInFlightWithDisk();
      if (inFlightMap.size === 0) return;

      this.addLog(
        'task2',
        'info',
        `Đang giữ phiên ${Math.round(maxWaitMs / 1000)}s để chờ ${inFlightMap.size} ảnh trước đó lưu nốt về ổ cứng trước khi Refresh...`,
      );
      const deadline = Date.now() + maxWaitMs;
      while (Date.now() < deadline && inFlightMap.size > 0) {
        await this.checkPauseOrStop(this.task2Ctrl);
        syncInFlightWithDisk();
        if (inFlightMap.size === 0) break;
        await this.interruptibleSleep(this.task2Ctrl, 500);
      }

      syncInFlightWithDisk();
      if (inFlightMap.size > 0) {
        for (const [editId, item] of inFlightMap.entries()) {
          if (
            !saved2KIds.has(editId) &&
            !saved4KIds.has(editId) &&
            !item.isFallback4K
          ) {
            retryQueue.set(editId, {
              editId: item.editId,
              imageName: item.imageName,
              editUrl: item.editUrl,
            });
          }
        }
        inFlightMap.clear();
        emitCounters();
      }
    };

    const waitForConcurrencySlot = async (page: Page) => {
      syncInFlightWithDisk();
      if (inFlightMap.size < maxConcurrent) return;

      this.task2State.step = `Đang có ${inFlightMap.size}/${maxConcurrent} ảnh nâng ngầm, chờ 1 ảnh lưu xong...`;
      this.addLog(
        'task2',
        'info',
        `Đang có ${inFlightMap.size} ảnh nâng ngầm, chờ 1 ảnh lưu xong để giữ tốc độ tối đa không lỗi...`,
      );
      emitCounters();

      const deadline = Date.now() + 35000;
      while (Date.now() < deadline) {
        await this.checkPauseOrStop(this.task2Ctrl);
        syncInFlightWithDisk();
        if (inFlightMap.size < maxConcurrent) {
          return;
        }

        const snack = await this.readFlowSnackbarState(page);
        if (
          (snack.text && UPSCALE_ERR_TEXT_RE.test(snack.text)) ||
          snack.hasErrorIcon
        ) {
          const oldest = inFlightMap.values().next().value as
            | {
                editId: string;
                imageName: string;
                editUrl: string;
                isFallback4K?: boolean;
              }
            | undefined;
          if (oldest) {
            inFlightMap.delete(oldest.editId);
            if (
              !saved2KIds.has(oldest.editId) &&
              !saved4KIds.has(oldest.editId) &&
              !oldest.isFallback4K
            ) {
              retryQueue.set(oldest.editId, {
                editId: oldest.editId,
                imageName: oldest.imageName,
                editUrl: oldest.editUrl,
              });
            }
            this.addLog(
              'task2',
              'warn',
              `Phát hiện lỗi "${snack.text || 'Không tăng được độ phân giải!'}" khi chờ luồng trống — xử lý "${oldest.imageName}".`,
            );
          }
          await this.dismissFlowSnackbarViaJs(page, this.task2Ctrl);
          emitCounters();
          return;
        }

        await this.interruptibleSleep(this.task2Ctrl, 500);
      }

      syncInFlightWithDisk();
      if (inFlightMap.size >= maxConcurrent) {
        const oldest = inFlightMap.values().next().value as
          | {
              editId: string;
              imageName: string;
              editUrl: string;
              isFallback4K?: boolean;
            }
          | undefined;
        if (oldest) {
          inFlightMap.delete(oldest.editId);
          if (
            !saved2KIds.has(oldest.editId) &&
            !saved4KIds.has(oldest.editId) &&
            !oldest.isFallback4K
          ) {
            retryQueue.set(oldest.editId, {
              editId: oldest.editId,
              imageName: oldest.imageName,
              editUrl: oldest.editUrl,
            });
          }
          this.addLog(
            'task2',
            'warn',
            `Ảnh ngầm "${oldest.imageName}" quá 35s chưa thấy file về — chuyển sang hàng đợi tải bù.`,
          );
          emitCounters();
        }
      }
    };

    const handleHard2KFailure = async (
      page: Page,
      cdp: any,
      editId: string,
      imageName: string,
      errorReason: string,
      retryRoundsDone: number,
      allowInFlightPool: boolean,
    ): Promise<'upgraded_2k' | 'fallback_4k' | 'saved_1k' | 'skipped'> => {
      const colName =
        this.task2State.lockedCollectionName || 'Google Flow';
      let currentReason = errorReason;
      let rounds = retryRoundsDone;
      let fourKAlsoFailed = false;
      let forceImmediate1K = false;

      while (true) {
        await this.checkPauseOrStop(this.task2Ctrl);

        if (resolution === '1K') {
          this.task2State.failed += 1;
          emitCounters();
          return 'skipped';
        }

        let decision: {
          choice: FallbackResolutionChoice;
          applyToAll?: boolean;
        };

        if (forceImmediate1K) {
          forceImmediate1K = false;
          decision = { choice: '1K', applyToAll: false };
        } else if (fourKAlsoFailed) {
          // Cả 2K và 4K đều nghẽn ở ask / auto_4k -> hỏi trực tiếp để người dùng chọn 1K hoặc skip
          decision = await this.askUserForResolutionFallback({
            imageName,
            editUrl: page.url(),
            collectionName: colName,
            errorMessage: currentReason,
            retryRoundsDone: rounds,
            fourKAlsoFailed: true,
          });
        } else if (
          fallbackPolicy === 'auto_4k' ||
          fallbackPolicy === 'auto_4k_then_1k'
        ) {
          decision = { choice: '4K', applyToAll: false };
        } else if (fallbackPolicy === 'auto_1k') {
          decision = { choice: '1K', applyToAll: false };
        } else if (fallbackPolicy === 'skip') {
          decision = { choice: 'skip', applyToAll: false };
        } else {
          decision = await this.askUserForResolutionFallback({
            imageName,
            editUrl: page.url(),
            collectionName: colName,
            errorMessage: currentReason,
            retryRoundsDone: rounds,
            fourKAlsoFailed: false,
          });
        }

        if (decision.applyToAll) {
          if (decision.choice === '4K') {
            fallbackPolicy = 'auto_4k';
            this.addLog(
              'task2',
              'warn',
              'Đã ghi nhớ chế độ: Tự động xuất 4K cho mọi ảnh bị nghẽn 2K tiếp theo.',
            );
          } else if (decision.choice === '1K') {
            fallbackPolicy = 'auto_1k';
            this.addLog(
              'task2',
              'warn',
              'Đã ghi nhớ chế độ: Tự động xuất 1K cho mọi ảnh bị nghẽn 2K tiếp theo.',
            );
          } else if (decision.choice === 'skip') {
            fallbackPolicy = 'skip';
            this.addLog(
              'task2',
              'info',
              'Đã ghi nhớ chế độ: Bỏ qua mọi ảnh bị nghẽn 2K tiếp theo.',
            );
          }
        }

        if (decision.choice === 'retry_2K') {
          rounds += 1;
          fourKAlsoFailed = false;
          this.task2State.step = `Đang thử Refresh & tải lại ${resolution} thêm 1 đợt cho "${imageName}"...`;
          emitCounters();

          if (allowInFlightPool) {
            await drainInFlightBeforeReload(20000);
          }

          await page
            .reload({ waitUntil: 'domcontentloaded', timeout: 30000 })
            .catch(() => undefined);
          await this.interruptibleSleep(this.task2Ctrl, 2000);
          await this.waitForEditorHeaderReady(page, this.task2Ctrl, 10000);
          await this.interruptibleSleep(this.task2Ctrl, 2000);

          const retryRes = await this.triggerEditorDownloadWithRetry(
            page,
            cdp,
            imageName,
            resolution,
            watchDir,
            refreshCount,
            config.onlyAiGenerated,
            allowInFlightPool
              ? () => drainInFlightBeforeReload(20000)
              : async () => undefined,
            1,
          );

          if (retryRes.status === 'skipped_no_2k') {
            this.task2State.skipped += 1;
            emitCounters();
            return 'skipped';
          }

          if (retryRes.status === 'triggered') {
            if (allowInFlightPool) {
              attemptedMap.set(editId, {
                editId,
                imageName,
                editUrl: page.url(),
                targetRes: resolution,
              });
              triggeredEditIds.add(editId);
              const existing = findSavedFileForRes(imageName, resolution);
              if (retryRes.alreadySaved || existing) {
                saved2KIds.add(editId);
                retryQueue.delete(editId);
                if (
                  this.flowFallbackStore.markResolvedToHigherRes(
                    page.url(),
                    imageName,
                    '2K',
                    existing || undefined,
                  )
                ) {
                  this.gateway.emitFallbackRecords(
                    this.flowFallbackStore.getAll(),
                  );
                }
                emitCounters();
                return 'upgraded_2k';
              } else {
                inFlightMap.set(editId, {
                  editId,
                  imageName,
                  editUrl: page.url(),
                  targetRes: resolution,
                  startedAt: Date.now(),
                });
                emitCounters();
                return 'upgraded_2k';
              }
            } else {
              let savedFile = findSavedFileForRes(imageName, resolution);
              const waitDeadline = Date.now() + 45000;
              while (!savedFile && Date.now() < waitDeadline) {
                await this.checkPauseOrStop(this.task2Ctrl);
                savedFile = findSavedFileForRes(imageName, resolution);
                if (savedFile) break;
                const snack = await this.readFlowSnackbarState(page);
                if (
                  (snack.text && UPSCALE_ERR_TEXT_RE.test(snack.text)) ||
                  snack.hasErrorIcon
                ) {
                  currentReason = snack.text || 'Không tăng được độ phân giải!';
                  break;
                }
                await this.interruptibleSleep(this.task2Ctrl, 500);
              }
              if (savedFile) {
                saved2KIds.add(editId);
                retryQueue.delete(editId);
                if (
                  this.flowFallbackStore.markResolvedToHigherRes(
                    page.url(),
                    imageName,
                    '2K',
                    savedFile,
                  )
                ) {
                  this.gateway.emitFallbackRecords(
                    this.flowFallbackStore.getAll(),
                  );
                }
                emitCounters();
                return 'upgraded_2k';
              }
              currentReason = `Treo quá 45s không thấy file ${resolution} tải về`;
              continue;
            }
          } else {
            currentReason = retryRes.reason;
            continue;
          }
        }

        if (decision.choice === '4K') {
          this.task2State.step = `Đang thử xuất bản 4K thay thế cho "${imageName}"...`;
          emitCounters();

          const res4K = await this.trigger4KFallbackOnCurrentEditor(
            page,
            cdp,
            imageName,
            watchDir,
          );

          if (res4K.ok) {
            const editUrlNow = page.url();
            const existing4K =
              findSavedFileForRes(imageName, '4K') ||
              (res4K.alreadySaved ? res4K.savedFileName : '');

            this.flowFallbackStore.upsertFallbackRecord({
              imageName,
              collectionName: colName,
              editUrl: editUrlNow,
              exportedResolution: '4K',
              savedFileName:
                existing4K || res4K.savedFileName || `${imageName}_4K.jpg`,
              reason: `${currentReason} (sau ${rounds} đợt Refresh)`,
            });
            this.gateway.emitFallbackRecords(this.flowFallbackStore.getAll());

            triggeredEditIds.add(editId);
            retryQueue.delete(editId);

            if (existing4K) {
              saved4KIds.add(editId);
              this.task2State.step = `[4K FALLBACK] Đã lưu xong 4K cho "${imageName}" (${existing4K})`;
              this.addLog(
                'task2',
                'success',
                `[4K FALLBACK] Đã kích hoạt và lưu tải 4K thành công cho "${imageName}" (${existing4K})`,
              );
              emitCounters();
              return 'fallback_4k';
            }

            if (allowInFlightPool) {
              attemptedMap.set(editId, {
                editId,
                imageName,
                editUrl: editUrlNow,
                targetRes: '4K',
                isFallback4K: true,
              });
              inFlightMap.set(editId, {
                editId,
                imageName,
                editUrl: editUrlNow,
                targetRes: '4K',
                isFallback4K: true,
                startedAt: Date.now(),
              });
              this.task2State.step = `[4K FALLBACK] Đã kích hoạt tải 4K cho "${imageName}"`;
              this.addLog(
                'task2',
                'success',
                `[4K FALLBACK] Đã kích hoạt tải 4K thành công cho "${imageName}"`,
              );
              emitCounters();
              return 'fallback_4k';
            }

            // Vòng vét cuối: chờ file 4K về đĩa tối đa 45s
            let waited4KFile = findSavedFileForRes(imageName, '4K');
            const wait4KDeadline = Date.now() + 45000;
            while (!waited4KFile && Date.now() < wait4KDeadline) {
              await this.checkPauseOrStop(this.task2Ctrl);
              waited4KFile = findSavedFileForRes(imageName, '4K');
              if (waited4KFile) break;
              const snack = await this.readFlowSnackbarState(page);
              if (
                (snack.text && UPSCALE_ERR_TEXT_RE.test(snack.text)) ||
                snack.hasErrorIcon
              ) {
                break;
              }
              await this.interruptibleSleep(this.task2Ctrl, 500);
            }

            if (waited4KFile) {
              saved4KIds.add(editId);
              this.flowFallbackStore.updateSavedFileName(
                editUrlNow,
                imageName,
                waited4KFile,
              );
              this.gateway.emitFallbackRecords(this.flowFallbackStore.getAll());
              this.addLog(
                'task2',
                'success',
                `[4K FALLBACK] Đã kích hoạt và lưu tải 4K thành công cho "${imageName}" (${waited4KFile})`,
              );
              emitCounters();
              return 'fallback_4k';
            }

            fourKAlsoFailed = true;
            currentReason = `Cả 2K và 4K đều đang bị nghẽn (4K quá 45s chưa về file)`;
            if (fallbackPolicy === 'auto_4k_then_1k') {
              forceImmediate1K = true;
            }
            continue;
          }

          // 4K cũng báo lỗi Không tăng được độ phân giải!
          fourKAlsoFailed = true;
          currentReason = `Cả 2K và 4K đều đang bị nghẽn (${res4K.reason})`;
          this.addLog(
            'task2',
            'warn',
            ` Thử 4K tại "${imageName}" cũng báo nghẽn: ${res4K.reason}`,
          );
          if (fallbackPolicy === 'auto_4k_then_1k') {
            forceImmediate1K = true;
          }
          continue;
        }

        if (decision.choice === '1K') {
          this.task2State.step = `Đang xuất bản 1K thay thế cho "${imageName}"...`;
          emitCounters();

          const dl1k = await this.download1KFallbackOnCurrentEditor(
            page,
            cdp,
            imageName,
            customSaveDir,
            watchDir,
          );

          if (dl1k.ok) {
            this.flowFallbackStore.upsertFallbackRecord({
              imageName,
              collectionName: colName,
              editUrl: page.url(),
              exportedResolution: '1K',
              savedFileName: dl1k.savedFileName,
              reason: `${currentReason} (sau ${rounds} đợt Refresh)`,
            });
            this.gateway.emitFallbackRecords(this.flowFallbackStore.getAll());
            saved1KIds.add(editId);
            retryQueue.delete(editId);
            this.task2State.step = `[1K FALLBACK] Đã tải bản 1K cho "${imageName}" (${dl1k.savedFileName})`;
            this.addLog(
              'task2',
              'warn',
              `[1K FALLBACK] Đã tải bản 1K cho "${imageName}" (${dl1k.savedFileName})`,
            );
            emitCounters();
            return 'saved_1k';
          }

          this.task2State.failed += 1;
          retryQueue.delete(editId);
          this.addLog(
            'task2',
            'error',
            `Xuất bản 1K cũng thất bại cho "${imageName}".`,
          );
          emitCounters();
          return 'skipped';
        }

        // skip
        this.task2State.skipped += 1;
        retryQueue.delete(editId);
        this.task2State.step = `Bỏ qua "${imageName}" theo lựa chọn bỏ qua ảnh nghẽn`;
        this.addLog('task2', 'info', `Bỏ qua "${imageName}" (nghẽn 2K).`);
        emitCounters();
        return 'skipped';
      }
    };

    const bgDownloadHandler = (dl: any) => {
      const suggested =
        typeof dl.suggestedFilename === 'function'
          ? dl.suggestedFilename()
          : '';
      if (customSaveDir) {
        const targetPath = this.resolveSafeDownloadPath(
          customSaveDir,
          suggested || `flow_${Date.now()}.jpg`,
        );
        Promise.resolve(dl.saveAs(targetPath))
          .then(() => {
            if (suggested) pwCompletedFiles.add(suggested);
            pwCompletedFiles.add(path.basename(targetPath));
          })
          .catch(() => undefined);
      } else {
        Promise.resolve(typeof dl.path === 'function' ? dl.path() : null)
          .then((savedPath) => {
            if (savedPath && suggested) {
              pwCompletedFiles.add(suggested);
            }
          })
          .catch(() => undefined);
      }
    };

    try {
      if (customSaveDir) {
        fs.mkdirSync(customSaveDir, { recursive: true });
      }

      const conn = await this.connectToFlowPage(
        config.cdpUrl,
        config.targetTabId,
      );
      browser = conn.browser;
      const page = conn.page;
      activePage1 = page;
      activePage = page;

      page.on('download', bgDownloadHandler);

      const startUrl = page.url();
      const lockedCollectionUrl = /\/(project|collection)\//i.test(startUrl)
        ? this.flowNav.extractProjectGridUrl(startUrl) || startUrl
        : null;
      if (lockedCollectionUrl) {
        const colName = await this.extractCollectionName(page);
        this.task2State.lockedCollectionUrl = lockedCollectionUrl;
        this.task2State.lockedCollectionName = colName;
        emitCounters();
        this.addLog(
          'task2',
          'info',
          `Đã khóa phạm vi thao tác tại dự án/thư mục: ${colName}`,
        );
      }

      const cdp = await page.context().newCDPSession(page);
      if (customSaveDir) {
        await (cdp as any)
          .send('Browser.setDownloadBehavior', {
            behavior: 'allow',
            downloadPath: watchDir,
            eventsEnabled: true,
          })
          .catch(() => undefined);
      } else {
        await (cdp as any)
          .send('Browser.setDownloadBehavior', {
            behavior: 'default',
            eventsEnabled: true,
          })
          .catch(() => undefined);
      }

      const isCurrentlyEdit2 = /\/edit\//i.test(page.url());
      const hasFilmstrip2 = isCurrentlyEdit2
        ? await this.flowNav.hasLegacyFilmstrip(page)
        : false;

      if (!hasFilmstrip2 && this.flowNav.isFlowProjectUrl(page.url())) {
        // Go listener bgDownloadHandler va thay bang attachBrowserDownloadSession (Browser CDP + Playwright + Dual-Directory Watcher)
        page.off('download', bgDownloadHandler);
        const stagingDir = path.join(
          watchDir,
          `.flow_stage_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        );
        await fs.promises.mkdir(stagingDir, { recursive: true });
        await fs.promises.mkdir(watchDir, { recursive: true });
        this.lastTask2OutputDir = watchDir;

        const browserDlSession: BrowserDownloadSessionController =
          await this.flowUpscale.attachBrowserDownloadSession(
            browser,
            page,
            stagingDir,
          );
        const dualWatchDirs = Array.from(
          new Set([
            stagingDir,
            ...resolveChromeDownloadDirs(this.workingProfileDir, []),
          ]),
        );

        const projectGridUrl =
          this.flowNav.extractProjectGridUrl(page.url()) || lockedCollectionUrl || '';
        const host = this.createFlowHostCallbacks();
        const processedKeys2 = new Set<string>();
        const genericNames2 = new Set(['', 'flow_image', 'ảnh hiện tại']);
        const markKeys2 = (
          wfId?: string,
          mediaIds?: string[],
          fileName?: string,
        ) => {
          if (wfId && wfId.trim()) {
            const cleanWf = wfId.trim();
            processedKeys2.add(`wf:${cleanWf}`);
            processedKeys2.add(cleanWf);
          }
          if (Array.isArray(mediaIds)) {
            for (const mid of mediaIds) {
              const cleanMid = (mid || '').trim();
              if (cleanMid) {
                processedKeys2.add(`mid:${cleanMid}`);
                processedKeys2.add(cleanMid);
              }
            }
          }
          const normName = (fileName || '').trim().toLowerCase();
          if (normName && !genericNames2.has(normName)) {
            processedKeys2.add(`name:${normName}`);
          }
        };

        interface PendingQueueItem {
          id: string;
          expectedTitle: string;
          cleanFileName: string;
          workflowId: string;
          workflowPrefix8: string;
          fallbackAsbS0Url: string;
          canvasDataUrl?: string;
          targetOutPath: string;
          triggeredAt: number;
          startedAt: number;
        }
        const pendingQueue = new Map<string, PendingQueueItem>();
        const consumedCdpGuids = new Set<string>();
        const consumedDiskPaths = new Set<string>();
        let isHarvesting = false;

        const syncQueuesAndEmit = () => {
          inFlightMap.clear();
          for (const [k, q] of pendingQueue.entries()) {
            inFlightMap.set(k, {
              editId: q.id,
              imageName: q.cleanFileName,
              editUrl: page.url(),
              targetRes: resolution,
              startedAt: q.startedAt,
            });
          }
          emitCounters();
        };

        const rescuePendingItemViaFallback = async (
          item: PendingQueueItem,
        ): Promise<boolean> => {
          let rawBuf: Buffer | null = null;
          let usedLabel = 'direct_s0_fetch';

          if (item.fallbackAsbS0Url) {
            const fetched = await page
              .evaluate(async (targetUrl: string) => {
                try {
                  const resp = await fetch(targetUrl, { credentials: 'include' });
                  if (!resp.ok) return { ok: false, b64: '' };
                  const buf = await resp.arrayBuffer();
                  const bytes = new Uint8Array(buf);
                  let binary = '';
                  const chunkSize = 0x8000;
                  for (let i = 0; i < bytes.length; i += chunkSize) {
                    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
                  }
                  return { ok: true, b64: btoa(binary) };
                } catch {
                  return { ok: false, b64: '' };
                }
              }, item.fallbackAsbS0Url)
              .catch(() => ({ ok: false, b64: '' }));
            if (fetched.ok && fetched.b64) {
              rawBuf = Buffer.from(fetched.b64, 'base64');
            }
          }

          if (!rawBuf && item.canvasDataUrl) {
            const b64Part = item.canvasDataUrl.replace(/^data:image\/\w+;base64,/i, '');
            if (b64Part) {
              rawBuf = Buffer.from(b64Part, 'base64');
              usedLabel = 'canvas_data_url';
            }
          }

          if (!rawBuf) return false;
          const fin = await this.flowUpscale.finalizeImageBufferToCleanJpg(
            rawBuf,
            item.targetOutPath,
            { targetResolution: resolution },
          );
          if (!fin.ok) return false;

          pendingQueue.delete(item.id);
          saved2KIds.add(item.id);
          this.task2State.step = `Đã thu hồi ${resolution} (${fin.width}x${fin.height}): ${item.cleanFileName}`;
          this.addLog(
            'task2',
            'success',
            `Đã lưu ${resolution} về máy: ${item.cleanFileName} (${fin.width}x${fin.height}, ${usedLabel})`,
          );
          syncQueuesAndEmit();
          return true;
        };

        const harvestPendingDownloads = async () => {
          if (isHarvesting || pendingQueue.size === 0) return;
          isHarvesting = true;
          try {
            // 1. Check CDP Browser.downloadProgress & Playwright completed downloads first
            for (const tracked of browserDlSession.tracked.values()) {
              if (tracked.state !== 'completed' || consumedCdpGuids.has(tracked.guid)) {
                continue;
              }
              if (!tracked.filePath || !fs.existsSync(tracked.filePath)) continue;

              let matched: PendingQueueItem | undefined;
              for (const candidate of pendingQueue.values()) {
                if (
                  tracked.normalized.workflowPrefix8 &&
                  candidate.workflowPrefix8 &&
                  tracked.normalized.workflowPrefix8 === candidate.workflowPrefix8
                ) {
                  matched = candidate;
                  break;
                }
                if (
                  tracked.normalized.cleanName.toLowerCase() ===
                  candidate.cleanFileName.toLowerCase()
                ) {
                  matched = candidate;
                  break;
                }
              }
              if (!matched) continue;

              const rawBuf = await fs.promises.readFile(tracked.filePath).catch(() => null);
              if (!rawBuf || rawBuf.length < 15000) continue;

              const fin = await this.flowUpscale.finalizeImageBufferToCleanJpg(
                rawBuf,
                matched.targetOutPath,
                { targetResolution: resolution },
              );
              if (!fin.ok) continue;

              consumedCdpGuids.add(tracked.guid);
              consumedDiskPaths.add(path.resolve(tracked.filePath).toLowerCase());
              await fs.promises.unlink(tracked.filePath).catch(() => undefined);
              pendingQueue.delete(matched.id);
              saved2KIds.add(matched.id);
              this.task2State.step = `Đã thu hoạch ${resolution} (${fin.width}x${fin.height}): ${matched.cleanFileName}`;
              this.addLog(
                'task2',
                'success',
                `Đã lưu ${resolution} về máy: ${matched.cleanFileName} (${fin.width}x${fin.height}, cdp_download)`,
              );
              syncQueuesAndEmit();
            }

            if (pendingQueue.size === 0) return;

            // 2. Dual-Directory Watcher: scan both stagingDir and Chrome Downloads for `<Orig>_<8Hex>.jpg`
            let earliestTrigger = Date.now();
            for (const q of pendingQueue.values()) {
              if (q.triggeredAt < earliestTrigger) earliestTrigger = q.triggeredAt;
            }

            for (const dirPath of dualWatchDirs) {
              if (!fs.existsSync(dirPath)) continue;
              const dirEntries = await fs.promises
                .readdir(dirPath, { withFileTypes: true })
                .catch(() => []);
              for (const ent of dirEntries) {
                if (!ent.isFile()) continue;
                if (/\.(crdownload|part|tmp)$/i.test(ent.name)) continue;
                const fullPath = path.join(dirPath, ent.name);
                const lowerAbs = path.resolve(fullPath).toLowerCase();
                if (consumedDiskPaths.has(lowerAbs)) continue;

                const st = await fs.promises.stat(fullPath).catch(() => null);
                if (!st || st.size < 15000 || st.mtimeMs < earliestTrigger - 5000) {
                  continue;
                }

                const norm = normalizeFlowDownloadedFilename(ent.name);
                let matched: PendingQueueItem | undefined;
                for (const candidate of pendingQueue.values()) {
                  if (st.mtimeMs < candidate.triggeredAt - 5000) continue;
                  if (lowerAbs === path.resolve(candidate.targetOutPath).toLowerCase()) {
                    continue;
                  }
                  const wfMatch =
                    Boolean(norm.workflowPrefix8) &&
                    Boolean(candidate.workflowPrefix8) &&
                    norm.workflowPrefix8 === candidate.workflowPrefix8;
                  const nameMatch =
                    norm.cleanName.toLowerCase() === candidate.cleanFileName.toLowerCase();
                  if (wfMatch || nameMatch) {
                    matched = candidate;
                    break;
                  }
                }
                if (!matched) continue;

                const rawBuf = await fs.promises.readFile(fullPath).catch(() => null);
                if (!rawBuf || rawBuf.length < 15000) continue;

                const fin = await this.flowUpscale.finalizeImageBufferToCleanJpg(
                  rawBuf,
                  matched.targetOutPath,
                  { targetResolution: resolution },
                );
                if (!fin.ok) continue;

                consumedDiskPaths.add(lowerAbs);
                await fs.promises.unlink(fullPath).catch(() => undefined);
                pendingQueue.delete(matched.id);
                saved2KIds.add(matched.id);
                this.task2State.step = `Đã thu hoạch ${resolution} (${fin.width}x${fin.height}): ${matched.cleanFileName}`;
                this.addLog(
                  'task2',
                  'success',
                  `Đã lưu ${resolution} về máy: ${matched.cleanFileName} (${fin.width}x${fin.height}, chrome_watcher)`,
                );
                syncQueuesAndEmit();
              }
            }
          } finally {
            isHarvesting = false;
          }
        };

        const hasActiveBrowserDownloadOrTemp = async (): Promise<boolean> => {
          if (browserDlSession.getActiveCount() > 0) return true;
          for (const dirPath of dualWatchDirs) {
            if (!fs.existsSync(dirPath)) continue;
            const dirEntries = await fs.promises
              .readdir(dirPath, { withFileTypes: true })
              .catch(() => []);
            if (dirEntries.some((e) => e.isFile() && /\.(crdownload|part|tmp)$/i.test(e.name))) {
              return true;
            }
          }
          return false;
        };

        const harvestTicker = setInterval(() => {
          void harvestPendingDownloads();
        }, 400);

        let handledCurrentEdit2 = false;

        try {
          const runOneNewEditorDownload = async (
            fallbackFileName: string,
            currentWfId?: string,
            clickedMediaId?: string,
          ) => {
            await this.waitForEditorHeaderReady(page, this.task2Ctrl, 8000);
            await this.ensureHistoryPanelOpen(page, this.task2Ctrl);
            let info = await this.readEditorImageInfo(page);
            while (info.isLoading) {
              await this.checkPauseOrStop(this.task2Ctrl);
              this.task2State.step = `Đang chờ ảnh "${info.imageName}" ổn định trước khi tải ${resolution}...`;
              syncQueuesAndEmit();
              await this.interruptibleSleep(this.task2Ctrl, 2000);
              info = await this.readEditorImageInfo(page);
            }

            const historyIds = await this.flowNav.readEditorHistoryMediaIds(page);
            const finalName =
              info.imageName && info.imageName !== 'flow_image'
                ? info.imageName
                : fallbackFileName;
            const rawWfId =
              currentWfId || this.flowNav.extractMediaId(page.url()) || finalName;
            const wfPrefix8 = rawWfId.toLowerCase().slice(0, 8);
            const cleanStem =
              finalName
                .replace(/[<>:"/\\|?*]+/g, '_')
                .trim()
                .replace(/\.(jpe?g|png|webp|avif)$/i, '') || 'flow_image';
            const cleanFileName = `${cleanStem}.jpg`;
            const targetOutPath = path.join(watchDir, cleanFileName);
            const fileNameKey = finalName.trim().toLowerCase();
            this.task2State.currentItemName = finalName;

            if (
              saved2KIds.has(rawWfId) ||
              pendingQueue.has(rawWfId) ||
              processedKeys2.has(`wf:${rawWfId}`) ||
              processedKeys2.has(`name:${fileNameKey}`)
            ) {
              markKeys2(
                rawWfId,
                [...(clickedMediaId ? [clickedMediaId] : []), ...historyIds],
                finalName,
              );
              this.task2State.skipped += 1;
              this.task2State.step = `Bỏ qua "${finalName}" (đã xử lý trong phiên)`;
              syncQueuesAndEmit();
              return 'already_handled';
            }

            markKeys2(
              rawWfId,
              [...(clickedMediaId ? [clickedMediaId] : []), ...historyIds],
              finalName,
            );

            if (config.onlyAiGenerated && !info.isAiGenerated) {
              this.task2State.skipped += 1;
              consecutiveUnedited += 1;
              this.task2State.step = `Bỏ qua "${finalName}" (ảnh gốc chưa tạo AI)`;
              this.addLog('task2', 'info', this.task2State.step);
              syncQueuesAndEmit();
              return 'un_edited';
            }

            consecutiveUnedited = 0;
            this.task2State.step = `Đang kích hoạt & thu hoạch ảnh ${resolution}: "${finalName}" (Đang tải ngầm: ${pendingQueue.size})...`;
            syncQueuesAndEmit();

            // Pre-extract master `=s0` / `<canvas>` URL before clicking UI Download
            const masterBeforeDl = await this.flowUpscale.extractMasterImageAsbUrl(page);
            const trigRes = await this.flowUpscale.triggerUiDownloadButton(
              page,
              resolution,
              this.task2Ctrl,
              host,
            );

            const qItem: PendingQueueItem = {
              id: rawWfId,
              expectedTitle: finalName,
              cleanFileName,
              workflowId: rawWfId,
              workflowPrefix8: wfPrefix8,
              fallbackAsbS0Url: masterBeforeDl.url,
              canvasDataUrl: masterBeforeDl.canvasDataUrl,
              targetOutPath,
              triggeredAt: Date.now(),
              startedAt: Date.now(),
            };

            if (!trigRes.triggered) {
              // No UI Download button clicked: run immediate fallback rescue
              const rescued = await rescuePendingItemViaFallback(qItem);
              if (!rescued) {
                this.task2State.failed += 1;
                this.addLog(
                  'task2',
                  'error',
                  `Không kích hoạt được nút Tải xuống và không trích xuất được "${finalName}" (fallback=${masterBeforeDl.source}).`,
                );
                syncQueuesAndEmit();
              }
              return 'processed';
            }

            triggeredEditIds.add(rawWfId);
            pendingQueue.set(rawWfId, qItem);
            syncQueuesAndEmit();

            if (this.activeTask2DownloadMode === 'fast_continue') {
              // Async pipeline up to maxConcurrent (default 3)
              const slotDeadline = Date.now() + 45000;
              while (pendingQueue.size >= maxConcurrent && Date.now() < slotDeadline) {
                await this.checkPauseOrStop(this.task2Ctrl);
                await harvestPendingDownloads();
                if (pendingQueue.size < maxConcurrent) break;

                // Rescue oldest timed-out item if > 40s without Chrome arrival
                const oldest = Array.from(pendingQueue.values()).sort(
                  (a, b) => a.startedAt - b.startedAt,
                )[0];
                if (oldest && Date.now() - oldest.startedAt >= 40000) {
                  const okOld = await rescuePendingItemViaFallback(oldest);
                  if (!okOld) {
                    pendingQueue.delete(oldest.id);
                    this.task2State.failed += 1;
                    this.addLog(
                      'task2',
                      'error',
                      `Quá thời gian thu hoạch "${oldest.cleanFileName}" và fallback không thành công.`,
                    );
                    syncQueuesAndEmit();
                  }
                  break;
                }
                await this.interruptibleSleep(this.task2Ctrl, 400);
              }
              await this.interruptibleSleep(
                this.task2Ctrl,
                Math.min(delayMs, 1200),
              );
              return 'processed';
            }

            // wait_complete mode: wait up to max(60s, waitCompleteTimeoutMs) for this exact file
            const itemWaitMs = Math.max(60000, waitCompleteTimeoutMs);
            const itemDeadline = Date.now() + itemWaitMs;
            while (pendingQueue.has(rawWfId) && Date.now() < itemDeadline) {
              await this.checkPauseOrStop(this.task2Ctrl);
              await harvestPendingDownloads();
              if (!pendingQueue.has(rawWfId)) break;
              await this.interruptibleSleep(this.task2Ctrl, 300);
            }
            if (pendingQueue.has(rawWfId)) {
              const rescued = await rescuePendingItemViaFallback(qItem);
              if (!rescued) {
                pendingQueue.delete(rawWfId);
                this.task2State.failed += 1;
                this.addLog(
                  'task2',
                  'error',
                  `Không tải được "${finalName}" sau ${Math.round(itemWaitMs / 1000)}s.`,
                );
                syncQueuesAndEmit();
              }
            }
            return 'processed';
          };

          if (isCurrentlyEdit2) {
            handledCurrentEdit2 = true;
            const curWfId = this.flowNav.extractMediaId(page.url());
            this.task2State.total = Math.max(this.task2State.total, 1);
            await runOneNewEditorDownload('flow_image.jpg', curWfId);

            // In fast_continue, try switching directly via Header Center Filmstrip if present
            let movedViaHeader = false;
            if (this.activeTask2DownloadMode === 'fast_continue') {
              const hdrNext = await this.flowNav.tryAdvanceViaHeaderCenterFilmstrip(
                page,
                processedKeys2,
              );
              if (hdrNext.advanced) {
                movedViaHeader = true;
                this.task2State.total = Math.max(this.task2State.total, 2);
                const rNext = await runOneNewEditorDownload(
                  'flow_image.jpg',
                  hdrNext.workflowId,
                  hdrNext.clickedMediaId,
                );
                if (
                  rNext === 'un_edited' &&
                  smartBoundaryStop &&
                  consecutiveUnedited >= TASK2_EARLY_STOP_THRESHOLD
                ) {
                  movedViaHeader = false;
                }
              }
            }
            if (!movedViaHeader || /\/edit\//i.test(page.url())) {
              await this.flowNav.exitEditToProjectGridSpa(page, projectGridUrl);
              await this.interruptibleSleep(this.task2Ctrl, 350);
            }
          }

          if (this.flowNav.isFlowProjectUrl(page.url()) && !/\/edit\//i.test(page.url())) {
            for (let iter = 0; iter < 1000; iter++) {
              await this.checkPauseOrStop(this.task2Ctrl);
              await harvestPendingDownloads();
              const openRes = await this.flowNav.findAndOpenNextUnprocessedGridTile(
                page,
                processedKeys2,
                this.task2Ctrl,
                host,
              );
              if (openRes.status === 'exhausted') break;
              if (openRes.status === 'failed') {
                markKeys2(undefined, [openRes.clickedMediaId], openRes.tileFileName);
                this.task2State.failed += 1;
                this.addLog('task2', 'error', openRes.reason);
                syncQueuesAndEmit();
                continue;
              }
              this.task2State.total = Math.max(
                this.task2State.total,
                openRes.visibleTileCount + (handledCurrentEdit2 ? 1 : 0),
              );
              const resKind = await runOneNewEditorDownload(
                openRes.tileFileName,
                openRes.workflowId,
                openRes.clickedMediaId,
              );
              await this.flowNav.exitEditToProjectGridSpa(page, projectGridUrl);
              if (
                resKind === 'un_edited' &&
                smartBoundaryStop &&
                consecutiveUnedited >= TASK2_EARLY_STOP_THRESHOLD
              ) {
                this.addLog(
                  'task2',
                  'success',
                  `Đã chạm ${TASK2_EARLY_STOP_THRESHOLD} ảnh gốc liên tiếp - dừng sớm tối ưu Công việc 2.`,
                );
                break;
              }
            }
          }

          // Final Drain: wait up to 75s for remaining background downloads, then rescue any un-arrived item via `=s0` / `<canvas>`
          const drainDeadline = Date.now() + 75000;
          while (pendingQueue.size > 0 && Date.now() < drainDeadline) {
            await this.checkPauseOrStop(this.task2Ctrl);
            await harvestPendingDownloads();
            if (pendingQueue.size === 0) break;
            const stillActive = await hasActiveBrowserDownloadOrTemp();
            this.task2State.step = `Đang thu hoạch nốt ${pendingQueue.size} ảnh 2K đang tải ngầm${stillActive ? ' (đang nhận dữ liệu)' : ''}...`;
            syncQueuesAndEmit();
            await this.interruptibleSleep(this.task2Ctrl, 450);
          }

          for (const remaining of Array.from(pendingQueue.values())) {
            const rescued = await rescuePendingItemViaFallback(remaining);
            if (!rescued) {
              pendingQueue.delete(remaining.id);
              this.task2State.failed += 1;
              this.addLog(
                'task2',
                'error',
                `Không thu hoạch được "${remaining.cleanFileName}" sau khi chờ 75s và thử fallback =s0.`,
              );
              syncQueuesAndEmit();
            }
          }

          this.task2State.status = 'completed';
          this.task2State.completedAt = Date.now();
          this.task2State.inFlightCount = 0;
          this.task2State.savedCount = saved2KIds.size;
          this.task2State.processed = saved2KIds.size;
          this.task2State.step = `Hoàn thành Công việc 2! Đã tải ${resolution}: ${saved2KIds.size} | Bỏ qua/Lỗi: ${this.task2State.skipped + this.task2State.failed}.`;
          this.addLog('task2', 'success', this.task2State.step);
          this.gateway.emitTask2({ ...this.task2State });
          this.gateway.emitComplete({
            task: 'task2',
            title: `Hoàn thành Công việc 2 (${resolution}) — Google Flow`,
            message: this.task2State.step,
            state: { ...this.task2State },
          });
          this.asyncJob?.completeJob(
            'google_flow_task2',
            { ...this.task2State },
            saved2KIds.size,
          );
          return;
        } finally {
          clearInterval(harvestTicker);
          await browserDlSession.detach().catch(() => undefined);
          await fs.promises
            .rm(stagingDir, { recursive: true, force: true })
            .catch(() => undefined);
        }
      }

      await this.enterEditorFromGridOrCurrent(page, 'task2', this.task2Ctrl);
      let lastValidEditUrl = /\/edit\//i.test(page.url()) ? page.url() : '';

      let lastClickedThumbSrc = await this.rewindFilmstripToStart(
        page,
        config.startFromFirstInFilmstrip ?? true,
        'task2',
        this.task2Ctrl,
      );
      if (lastClickedThumbSrc) visitedThumbSrcs.add(lastClickedThumbSrc);

      let prevImageName = '';

      while (true) {
        await this.checkPauseOrStop(this.task2Ctrl);
        const rec2 = await this.ensureInEditPageOrRecover(
          page,
          lockedCollectionUrl,
          lastValidEditUrl,
          'task2',
          this.task2Ctrl,
        );
        if (!rec2.inEditor) {
          throw new Error(
            `Không thể tự hồi phục vào màn hình /edit/... cho Công việc 2 (URL: ${page.url()}).`,
          );
        }
        if (
          rec2.restoredLastEdit &&
          visitedEditIds.has(this.extractEditId(page.url()))
        ) {
          const skipBack2 = await this.advanceToNextFilmstripImage(
            page,
            visitedEditIds,
            visitedThumbSrcs,
            lastClickedThumbSrc,
            this.task2Ctrl,
          );
          if (!skipBack2.moved) break;
          if (skipBack2.clickedSrc) {
            lastClickedThumbSrc = skipBack2.clickedSrc;
            visitedThumbSrcs.add(skipBack2.clickedSrc);
          }
          continue;
        }
        syncInFlightWithDisk();
        await this.exitCropModeIfActive(page, this.task2Ctrl);

        const editUrl = page.url();
        lastValidEditUrl = editUrl;
        const editId = this.extractEditId(editUrl);
        visitedEditIds.add(editId);
        this.task2State.total = Math.max(
          this.task2State.total,
          visitedEditIds.size,
        );

        let info = await this.waitForEditorImageReady(
          page,
          prevImageName,
          this.task2Ctrl,
          3000,
        );
        this.task2State.currentItemName = info.imageName;
        prevImageName = info.imageName;

        while (info.isLoading) {
          await this.checkPauseOrStop(this.task2Ctrl);
          syncInFlightWithDisk();
          this.task2State.step = `Đang chờ ảnh "${info.imageName}" tạo hoàn tất 100%...`;
          emitCounters();
          await this.interruptibleSleep(this.task2Ctrl, 4000);
          info = await this.readEditorImageInfo(page);
        }

        // Bước A: Kiểm tra file _2K hoặc _4K đã có sẵn trên ổ cứng Downloads (Chống tải trùng)
        const preExistingFile =
          resolution === '1K'
            ? findSavedFileForRes(info.imageName, '1K')
            : findSavedFileForRes(info.imageName, '2K') ||
              findSavedFileForRes(info.imageName, '4K');

        let hitBoundaryStop = false;

        if (preExistingFile) {
          consecutiveUnedited = 0;
          this.task2State.skipped += 1;
          if (
            resolution !== '1K' &&
            /_2k(?:\s*\(\d+\))?\./i.test(preExistingFile) &&
            this.flowFallbackStore.markResolvedToHigherRes(
              editUrl,
              info.imageName,
              '2K',
              preExistingFile,
            )
          ) {
            this.gateway.emitFallbackRecords(this.flowFallbackStore.getAll());
          }
          this.task2State.step = `Đã có sẵn file trên máy: ${preExistingFile}`;
          this.addLog(
            'task2',
            'info',
            `Đã có sẵn file hoàn chỉnh trên máy (${preExistingFile}) cho ${info.imageName} -> Bỏ qua nhanh`,
          );
          emitCounters();
        } else if (
          resolution === '1K' &&
          config.onlyAiGenerated &&
          !info.isAiGenerated
        ) {
          this.task2State.skipped += 1;
          consecutiveUnedited += 1;
          this.task2State.step = `Bỏ qua "${info.imageName}" (ảnh gốc chưa tạo AI — ${consecutiveUnedited}/${TASK2_EARLY_STOP_THRESHOLD} chạm ranh giới đuôi)`;
          this.addLog('task2', 'info', this.task2State.step);
          emitCounters();
          if (
            smartBoundaryStop &&
            consecutiveUnedited >= TASK2_EARLY_STOP_THRESHOLD
          ) {
            this.addLog(
              'task2',
              'success',
              `Đã đi hết vùng ảnh AI và chạm vùng ảnh gốc chưa sửa (${TASK2_EARLY_STOP_THRESHOLD} ảnh gốc liên tiếp) -> Dừng sớm tối ưu Công việc 2!`,
            );
            hitBoundaryStop = true;
          }
        } else if (this.activeTask2DownloadMode === 'fast_continue') {
          // CHẾ ĐỘ 1: Tải nối tiếp nhanh (vào hàng đợi ngầm -> chuyển ảnh ngay)
          await waitForConcurrencySlot(page);

          this.task2State.step = `[Chế độ nhanh] Đang kích hoạt nâng ${resolution} cho "${info.imageName}" (${inFlightMap.size}/${maxConcurrent} đang chạy)...`;
          emitCounters();

          const outcome = await this.triggerEditorDownloadWithRetry(
            page,
            cdp,
            info.imageName,
            resolution,
            watchDir,
            refreshCount,
            config.onlyAiGenerated,
            () => drainInFlightBeforeReload(20000),
            2,
            { keepSnackbarOpen: false, phase2WindowMs: 1800 },
          );

          if (outcome.reloaded) {
            lastClickedThumbSrc = '';
          }

          if (outcome.status === 'skipped_no_2k') {
            this.task2State.skipped += 1;
            if (config.onlyAiGenerated) {
              consecutiveUnedited += 1;
              this.task2State.step = `Bỏ qua "${info.imageName}" (ảnh gốc chưa có bản AI ${resolution} — ${consecutiveUnedited}/${TASK2_EARLY_STOP_THRESHOLD} chạm ranh giới đuôi)`;
              this.addLog('task2', 'info', this.task2State.step);
              if (
                smartBoundaryStop &&
                consecutiveUnedited >= TASK2_EARLY_STOP_THRESHOLD
              ) {
                this.addLog(
                  'task2',
                  'success',
                  `Đã đi hết vùng ảnh AI và chạm vùng ảnh gốc chưa sửa (${TASK2_EARLY_STOP_THRESHOLD} ảnh gốc liên tiếp) -> Dừng sớm tối ưu Công việc 2!`,
                );
                hitBoundaryStop = true;
              }
            } else {
              this.task2State.step = `Bỏ qua "${info.imageName}" (ảnh chưa có bản AI hỗ trợ ${resolution})`;
              this.addLog(
                'task2',
                'info',
                `Bỏ qua (ảnh chưa có bản AI hỗ trợ ${resolution}): ${info.imageName}`,
              );
            }
            emitCounters();
          } else if (outcome.status === 'triggered') {
            consecutiveUnedited = 0;
            attemptedMap.set(editId, {
              editId,
              imageName: info.imageName,
              editUrl: page.url(),
              targetRes: resolution,
            });
            triggeredEditIds.add(editId);

            const hasTemp = this.hasActiveTempDownloads(watchDir);
            const savedNowFile = !hasTemp
              ? findSavedFileForRes(info.imageName, resolution)
              : null;
            if ((outcome.alreadySaved && !hasTemp) || savedNowFile) {
              saved2KIds.add(editId);
              inFlightMap.delete(editId);
              retryQueue.delete(editId);
              if (
                resolution !== '1K' &&
                this.flowFallbackStore.markResolvedToHigherRes(
                  page.url(),
                  info.imageName,
                  '2K',
                  savedNowFile || undefined,
                )
              ) {
                this.gateway.emitFallbackRecords(
                  this.flowFallbackStore.getAll(),
                );
              }
              this.task2State.step = `[Chế độ nhanh] Đã tải xong ngay ${resolution}: ${info.imageName}`;
              this.addLog(
                'task2',
                'success',
                `[Chế độ nhanh] Đã lưu xong file ${resolution} về máy: ${info.imageName}`,
              );
            } else {
              inFlightMap.set(editId, {
                editId,
                imageName: info.imageName,
                editUrl: page.url(),
                targetRes: resolution,
                startedAt: Date.now(),
              });
              this.task2State.step = `[Chế độ nhanh] Đã kích hoạt nâng ${resolution} (${inFlightMap.size}/${maxConcurrent}): ${info.imageName}`;
              this.addLog(
                'task2',
                'success',
                `[Chế độ nhanh] Đã kích hoạt nâng ${resolution} cho "${info.imageName}" (${inFlightMap.size}/${maxConcurrent}) -> Chuyển hình tiếp theo!`,
              );
            }

            syncInFlightWithDisk();
            emitCounters();
            await this.interruptibleSleep(this.task2Ctrl, delayMs);
          } else {
            consecutiveUnedited = 0;
            const fbRes = await handleHard2KFailure(
              page,
              cdp,
              editId,
              info.imageName,
              outcome.reason,
              2,
              true,
            );
            lastClickedThumbSrc = '';
            if (
              fbRes === 'upgraded_2k' ||
              fbRes === 'fallback_4k' ||
              fbRes === 'saved_1k'
            ) {
              await this.interruptibleSleep(this.task2Ctrl, delayMs);
            }
          }
        } else {
          // CHẾ ĐỘ 2 (MẶC ĐỊNH): Đợi hoàn tất từng hình (UI + File trên đĩa 100%) rồi mới qua hình tiếp theo
          if (inFlightMap.size >= maxConcurrent) {
            await waitForConcurrencySlot(page);
          }

          const maxWaitRetries = 2;
          for (
            let waitAttempt = 0;
            waitAttempt <= maxWaitRetries;
            waitAttempt++
          ) {
            await this.checkPauseOrStop(this.task2Ctrl);

            const beforeSnap = this.snapshotDirectory(watchDir);
            const pwCountBefore = pwCompletedFiles.size;

            this.task2State.step = `[Chờ hoàn tất] Đang bấm nâng ${resolution} cho "${info.imageName}"...`;
            emitCounters();

            const outcome = await this.triggerEditorDownloadWithRetry(
              page,
              cdp,
              info.imageName,
              resolution,
              watchDir,
              refreshCount,
              config.onlyAiGenerated,
              () => drainInFlightBeforeReload(20000),
              2,
              { keepSnackbarOpen: true, phase2WindowMs: 0 },
            );

            if (outcome.reloaded) {
              lastClickedThumbSrc = '';
            }

            if (outcome.status === 'skipped_no_2k') {
              this.task2State.skipped += 1;
              if (config.onlyAiGenerated) {
                consecutiveUnedited += 1;
                this.task2State.step = `Bỏ qua "${info.imageName}" (ảnh gốc chưa có bản AI ${resolution} — ${consecutiveUnedited}/${TASK2_EARLY_STOP_THRESHOLD} chạm ranh giới đuôi)`;
                this.addLog('task2', 'info', this.task2State.step);
                if (
                  smartBoundaryStop &&
                  consecutiveUnedited >= TASK2_EARLY_STOP_THRESHOLD
                ) {
                  this.addLog(
                    'task2',
                    'success',
                    `Đã đi hết vùng ảnh AI và chạm vùng ảnh gốc chưa sửa (${TASK2_EARLY_STOP_THRESHOLD} ảnh gốc liên tiếp) -> Dừng sớm tối ưu Công việc 2!`,
                  );
                  hitBoundaryStop = true;
                }
              } else {
                this.task2State.step = `Bỏ qua "${info.imageName}" (ảnh chưa có bản AI hỗ trợ ${resolution})`;
                this.addLog(
                  'task2',
                  'info',
                  `Bỏ qua (ảnh chưa có bản AI hỗ trợ ${resolution}): ${info.imageName}`,
                );
              }
              emitCounters();
              break;
            }

            consecutiveUnedited = 0;
            if (outcome.status === 'failed') {
              const fbRes = await handleHard2KFailure(
                page,
                cdp,
                editId,
                info.imageName,
                outcome.reason,
                2,
                false,
              );
              lastClickedThumbSrc = '';
              if (
                fbRes === 'upgraded_2k' ||
                fbRes === 'fallback_4k' ||
                fbRes === 'saved_1k'
              ) {
                await this.interruptibleSleep(
                  this.task2Ctrl,
                  Math.max(1000, delayMs),
                );
              }
              break;
            }

            attemptedMap.set(editId, {
              editId,
              imageName: info.imageName,
              editUrl: page.url(),
              targetRes: resolution,
            });
            triggeredEditIds.add(editId);

            this.task2State.step = `[Chờ hoàn tất] Đang đợi nâng phân giải & tải xong "${info.imageName}"...`;
            this.addLog(
              'task2',
              'info',
              `[Chờ hoàn tất] Đang đợi nâng phân giải & tải xong "${info.imageName}"...`,
            );
            emitCounters();

            let completedFile: string | null = null;
            let lateError = '';
            let switchedToFast = false;
            let diskStableSince = 0;

            const waitDeadline = Date.now() + waitCompleteTimeoutMs;
            while (Date.now() < waitDeadline) {
              await this.checkPauseOrStop(this.task2Ctrl);
              syncInFlightWithDisk();

              // Hỗ trợ chuyển nóng ngay lập tức sang Chế độ 1 trong lúc đang đợi
              if (this.getLiveTask2DownloadMode() === 'fast_continue') {
                const alreadyDone = !this.hasActiveTempDownloads(watchDir)
                  ? findSavedFileForRes(info.imageName, resolution)
                  : null;
                if (alreadyDone) {
                  completedFile = alreadyDone;
                } else {
                  await this.dismissFlowSnackbarViaJs(page, this.task2Ctrl);
                  inFlightMap.set(editId, {
                    editId,
                    imageName: info.imageName,
                    editUrl: page.url(),
                    targetRes: resolution,
                    startedAt: Date.now(),
                  });
                  this.task2State.step = `[Chế độ nhanh] Đưa "${info.imageName}" sang hàng đợi ngầm (${inFlightMap.size}/${maxConcurrent}) -> Chuyển hình tiếp theo!`;
                  this.addLog(
                    'task2',
                    'success',
                    `[Chuyển nóng -> Chế độ nhanh] Đưa "${info.imageName}" sang hàng đợi ngầm (${inFlightMap.size}/${maxConcurrent}) -> Chuyển hình tiếp theo!`,
                  );
                  emitCounters();
                  switchedToFast = true;
                }
                break;
              }

              const snack = await this.readFlowSnackbarState(page);
              if (
                (snack.text && UPSCALE_ERR_TEXT_RE.test(snack.text)) ||
                (snack.hasErrorIcon &&
                  !UPSCALE_IN_PROGRESS_RE.test(snack.text))
              ) {
                lateError = snack.text || 'Không tăng được độ phân giải!';
                break;
              }

              const hasTemp = this.hasActiveTempDownloads(watchDir);
              let diskFile = !hasTemp
                ? findSavedFileForRes(info.imageName, resolution)
                : null;
              if (!diskFile && !hasTemp) {
                const newDirFile = this.detectNewCompletedImageInDir(
                  watchDir,
                  beforeSnap,
                );
                if (newDirFile) {
                  const belongsToInFlight = Array.from(
                    inFlightMap.values(),
                  ).some((x) =>
                    this.doesFilenameMatchImage(
                      newDirFile,
                      x.imageName,
                      x.targetRes,
                    ),
                  );
                  if (!belongsToInFlight) {
                    diskFile = newDirFile;
                  }
                }
              }

              if (diskFile && !hasTemp) {
                if (!diskStableSince) diskStableSince = Date.now();
              } else {
                diskStableSince = 0;
              }

              const uiFinished =
                UPSCALE_DONE_RE.test(snack.text) ||
                pwCompletedFiles.size > pwCountBefore ||
                (!snack.hasSpinner &&
                  !UPSCALE_IN_PROGRESS_RE.test(snack.text));

              if (
                diskFile &&
                !hasTemp &&
                (uiFinished || Date.now() - diskStableSince >= 2000)
              ) {
                completedFile = diskFile;
                break;
              }

              await this.interruptibleSleep(this.task2Ctrl, 500);
            }

            if (switchedToFast) {
              await this.interruptibleSleep(this.task2Ctrl, delayMs);
              break;
            }

            if (completedFile) {
              await this.dismissFlowSnackbarViaJs(page, this.task2Ctrl);
              saved2KIds.add(editId);
              inFlightMap.delete(editId);
              retryQueue.delete(editId);
              if (
                resolution !== '1K' &&
                this.flowFallbackStore.markResolvedToHigherRes(
                  page.url(),
                  info.imageName,
                  '2K',
                  completedFile,
                )
              ) {
                this.gateway.emitFallbackRecords(
                  this.flowFallbackStore.getAll(),
                );
              }
              this.task2State.step = `[Hoàn tất 100%] Đã nâng ${resolution} & tải xong về máy: "${info.imageName}"`;
              this.addLog(
                'task2',
                'success',
                `[Hoàn tất 100%] Đã nâng ${resolution} & tải xong về máy: "${info.imageName}" (${completedFile})`,
              );
              syncInFlightWithDisk();
              emitCounters();
              await this.interruptibleSleep(
                this.task2Ctrl,
                Math.max(1000, delayMs),
              );
              break;
            }

            if (lateError && waitAttempt < maxWaitRetries) {
              const retryIdx = waitAttempt + 1;
              this.addLog(
                'task2',
                'warn',
                `Google Flow báo "${lateError}" khi đợi "${info.imageName}" — Đang Refresh ${refreshCount} lần (đợt ${retryIdx}/${maxWaitRetries})...`,
              );
              this.task2State.step = ` Lỗi "${lateError}" tại "${info.imageName}" — Đang Refresh ${refreshCount} lần...`;
              emitCounters();
              await drainInFlightBeforeReload(15000);
              for (let r = 1; r <= refreshCount; r++) {
                await this.checkPauseOrStop(this.task2Ctrl);
                await page
                  .reload({ waitUntil: 'domcontentloaded', timeout: 30000 })
                  .catch(() => undefined);
                lastClickedThumbSrc = '';
                await this.interruptibleSleep(this.task2Ctrl, 2000);
              }
              await this.waitForEditorHeaderReady(page, this.task2Ctrl, 10000);
              await this.interruptibleSleep(this.task2Ctrl, 2000);
              continue;
            }

            const fbRes = await handleHard2KFailure(
              page,
              cdp,
              editId,
              info.imageName,
              lateError ||
                `Quá ${waitCompleteTimeoutSec}s chưa thấy tải xong file ${resolution} về máy`,
              2,
              false,
            );
            lastClickedThumbSrc = '';
            if (
              fbRes === 'upgraded_2k' ||
              fbRes === 'fallback_4k' ||
              fbRes === 'saved_1k'
            ) {
              await this.interruptibleSleep(
                this.task2Ctrl,
                Math.max(1000, delayMs),
              );
            }
            break;
          }
        }

        if (hitBoundaryStop) {
          break;
        }

        const nextStep = await this.advanceToNextFilmstripImage(
          page,
          visitedEditIds,
          visitedThumbSrcs,
          lastClickedThumbSrc,
          this.task2Ctrl,
        );
        if (!nextStep.moved) {
          break;
        }
        if (nextStep.clickedSrc) {
          lastClickedThumbSrc = nextStep.clickedSrc;
          visitedThumbSrcs.add(nextStep.clickedSrc);
        }
      }

      // Chờ tối đa 30s cho ảnh cuối trong inFlightMap lưu xong xuống máy
      if (inFlightMap.size > 0) {
        this.task2State.step = `Đang chờ tối đa 30s cho ${inFlightMap.size} ảnh cuối cùng lưu xong xuống máy...`;
        emitCounters();
        const drainDeadline = Date.now() + 30000;
        while (Date.now() < drainDeadline && inFlightMap.size > 0) {
          await this.checkPauseOrStop(this.task2Ctrl);
          syncInFlightWithDisk();
          if (inFlightMap.size === 0) break;
          await this.interruptibleSleep(this.task2Ctrl, 500);
        }
      }

      syncInFlightWithDisk();
      inFlightMap.clear();
      emitCounters();

      // Vòng Vét Đảm Bảo 100% + Fallback 1K / 4K nếu treo quá 45s hoặc lỗi cứng 2K
      const missedMap = new Map<
        string,
        { editId: string; imageName: string; editUrl: string }
      >();
      for (const [editId, item] of attemptedMap.entries()) {
        if (
          !saved2KIds.has(editId) &&
          !saved4KIds.has(editId) &&
          !saved1KIds.has(editId) &&
          !isItemSavedOnDisk(item.imageName, item.targetRes)
        ) {
          missedMap.set(editId, item);
        }
      }
      for (const [editId, item] of retryQueue.entries()) {
        if (
          !saved2KIds.has(editId) &&
          !saved4KIds.has(editId) &&
          !saved1KIds.has(editId) &&
          !isItemSavedOnDisk(item.imageName, resolution)
        ) {
          missedMap.set(editId, item);
        }
      }

      const missedItems = Array.from(missedMap.values());
      if (missedItems.length > 0) {
        this.addLog(
          'task2',
          'warn',
          `Phát hiện ${missedItems.length} ảnh chưa về file ${resolution}, đang tự động quay lại tải bù từng ảnh...`,
        );

        for (let idx = 0; idx < missedItems.length; idx++) {
          const missed = missedItems[idx];
          await this.checkPauseOrStop(this.task2Ctrl);

          const already2K = findSavedFileForRes(missed.imageName, resolution);
          if (already2K) {
            saved2KIds.add(missed.editId);
            if (
              resolution !== '1K' &&
              this.flowFallbackStore.markResolvedToHigherRes(
                missed.editUrl,
                missed.imageName,
                '2K',
                already2K,
              )
            ) {
              this.gateway.emitFallbackRecords(this.flowFallbackStore.getAll());
            }
            emitCounters();
            continue;
          }

          this.task2State.currentItemName = missed.imageName;
          this.task2State.step = ` Vòng vét (${idx + 1}/${missedItems.length}): Đang tải bù "${missed.imageName}"...`;
          emitCounters();

          await page
            .goto(missed.editUrl, { waitUntil: 'domcontentloaded', timeout: 30000 })
            .catch(() => undefined);
          for (let r = 1; r <= 2; r++) {
            await this.checkPauseOrStop(this.task2Ctrl);
            await page
              .reload({ waitUntil: 'domcontentloaded', timeout: 30000 })
              .catch(() => undefined);
            await this.interruptibleSleep(this.task2Ctrl, 2000);
          }

          await this.waitForEditorHeaderReady(page, this.task2Ctrl, 10000);
          await this.interruptibleSleep(this.task2Ctrl, 2500);

          const latestInfo = await this.readEditorImageInfo(page);
          const targetName =
            latestInfo.imageName && latestInfo.imageName !== 'flow_image'
              ? latestInfo.imageName
              : missed.imageName;

          const catchUp = await this.triggerEditorDownloadWithRetry(
            page,
            cdp,
            targetName,
            resolution,
            watchDir,
            Math.min(refreshCount, 2),
            config.onlyAiGenerated,
            async () => undefined,
            2,
          );

          if (catchUp.status === 'skipped_no_2k') {
            this.task2State.skipped += 1;
            emitCounters();
            continue;
          }

          if (catchUp.status === 'triggered') {
            triggeredEditIds.add(missed.editId);
            let savedFile =
              findSavedFileForRes(targetName, resolution) ||
              findSavedFileForRes(missed.imageName, resolution);
            let errDuringWait = '';

            const saveDeadline = Date.now() + 45000;
            while (!savedFile && Date.now() < saveDeadline) {
              await this.checkPauseOrStop(this.task2Ctrl);
              savedFile =
                findSavedFileForRes(targetName, resolution) ||
                findSavedFileForRes(missed.imageName, resolution);
              if (savedFile) break;
              const snack = await this.readFlowSnackbarState(page);
              if (
                (snack.text && UPSCALE_ERR_TEXT_RE.test(snack.text)) ||
                snack.hasErrorIcon
              ) {
                errDuringWait = snack.text || 'Không tăng được độ phân giải!';
                break;
              }
              await this.interruptibleSleep(this.task2Ctrl, 500);
            }

            if (savedFile) {
              saved2KIds.add(missed.editId);
              if (
                resolution !== '1K' &&
                this.flowFallbackStore.markResolvedToHigherRes(
                  missed.editUrl,
                  targetName,
                  '2K',
                  savedFile,
                )
              ) {
                this.gateway.emitFallbackRecords(
                  this.flowFallbackStore.getAll(),
                );
              }
              this.addLog(
                'task2',
                'success',
                `Đã tải bù thành công ${resolution} về máy: ${targetName} (${savedFile})`,
              );
              emitCounters();
            } else {
              await handleHard2KFailure(
                page,
                cdp,
                missed.editId,
                targetName,
                errDuringWait ||
                  `Treo quá 45 giây không thấy file ${resolution} tải về`,
                2,
                false,
              );
            }
          } else {
            await handleHard2KFailure(
              page,
              cdp,
              missed.editId,
              targetName,
              catchUp.reason,
              2,
              false,
            );
          }
        }
      }

      // KHÔNG bấm Xong/thoát trang ở cuối Công việc 2
      this.task2State.status = 'completed';
      this.task2State.completedAt = Date.now();
      this.task2State.inFlightCount = 0;
      this.task2State.triggeredCount = triggeredEditIds.size;
      this.task2State.savedCount = saved2KIds.size;
      this.task2State.saved4KCount = saved4KIds.size;
      this.task2State.processed = saved2KIds.size;
      this.task2State.saved1KCount = saved1KIds.size;
      this.task2State.step = `Hoàn thành Công việc 2! Đã tải ${resolution}: ${saved2KIds.size} | Tải 4K thay thế: ${saved4KIds.size} | Chỉ xuất 1K: ${saved1KIds.size} | Bỏ qua/Lỗi: ${this.task2State.skipped + this.task2State.failed}.`;
      this.addLog('task2', 'success', this.task2State.step);
      this.gateway.emitTask2({ ...this.task2State });
      this.gateway.emitComplete({
        task: 'task2',
        title: `Hoàn thành Công việc 2 (${resolution}) — Google Flow`,
        message: this.task2State.step,
        state: { ...this.task2State },
      });
      this.activityLog?.record({
        step: 'step3',
        toolName: `Google Flow • Tải ${resolution}`,
        targetName: this.task2State.lockedCollectionName || 'Google Flow',
        outputDir: config.saveDirectory || '',
        statsText: `${resolution}: ${saved2KIds.size} | 4K: ${saved4KIds.size} | 1K: ${saved1KIds.size}`,
        durationSec:
          ((this.task2State.completedAt || Date.now()) -
            (this.task2State.startedAt || Date.now())) /
          1000,
        status: 'success',
      });
      this.asyncJob?.completeJob(
        'google_flow_task2',
        { ...this.task2State },
        saved2KIds.size,
      );
    } catch (err) {
      if (
        this.task2Ctrl.stopped ||
        (err instanceof Error && err.message === '__STOPPED__')
      ) {
        return;
      }
      const msg = err instanceof Error ? err.message : String(err);
      this.asyncJob?.failJob('google_flow_task2', msg);
      void this.traceRecorder?.capturePageFailure(
        'google_flow_task2',
        activePage,
        err,
        this.logs.slice(-15).map((l) => l.message),
      );
      this.task2State.status = 'error';
      this.task2State.error = msg;
      this.task2State.step = `Lỗi: ${msg}`;
      this.task2State.completedAt = Date.now();
      this.addLog('task2', 'error', msg);
      this.gateway.emitTask2({ ...this.task2State });
      this.activityLog?.record({
        step: 'step3',
        toolName: `Google Flow • Tải ${resolution}`,
        targetName: this.task2State.lockedCollectionName || 'Google Flow',
        outputDir: config.saveDirectory || '',
        statsText: `Lỗi: ${msg}`,
        durationSec:
          ((this.task2State.completedAt || Date.now()) -
            (this.task2State.startedAt || Date.now())) /
          1000,
        status: 'error',
      });
    } finally {
      this.overnightMode?.unregisterActiveJob(overnightKey);
      if (this.pendingFallbackResolver) {
        const resFb = this.pendingFallbackResolver;
        this.pendingFallbackResolver = null;
        this.pendingFallbackPrompt = null;
        this.gateway.emitAskResolutionFallback(null);
        resFb('__STOPPED__');
      }
      if (activePage) {
        activePage.off('download', bgDownloadHandler);
      }
      if (browser) {
        await browser.close().catch(() => undefined);
      }
    }
  }

  async getPendingChromeDownloadsCount(
    extraScanDirs?: string[],
  ): Promise<PendingChromeDownloadsResponse> {
    const scannedDirs = resolveChromeDownloadDirs(
      this.workingProfileDir,
      extraScanDirs || [],
    );
    const files: PendingChromeDownloadItem[] = [];
    const seenPaths = new Set<string>();

    for (const dirPath of scannedDirs) {
      if (!fs.existsSync(dirPath)) continue;
      const entries = await fs.promises
        .readdir(dirPath, { withFileTypes: true })
        .catch(() => []);
      for (const ent of entries) {
        if (!ent.isFile()) continue;
        if (/\.(crdownload|part|tmp)$/i.test(ent.name)) continue;
        const norm = normalizeFlowDownloadedFilename(ent.name);
        if (!norm.hadWorkflowSuffix) continue;

        const fullPath = path.join(dirPath, ent.name);
        const absLower = path.resolve(fullPath).toLowerCase();
        if (seenPaths.has(absLower)) continue;
        seenPaths.add(absLower);

        const st = await fs.promises.stat(fullPath).catch(() => null);
        if (!st || st.size < 10000) continue;

        files.push({
          rawName: ent.name,
          normalizedName: norm.cleanName,
          workflowPrefix8: norm.workflowPrefix8,
          sizeBytes: st.size,
          mtimeMs: st.mtimeMs,
          sourceDir: dirPath,
          fullPath,
        });
      }
    }

    return {
      count: files.length,
      files,
      scannedDirs,
    };
  }

  async harvestChromeDownloads(
    req: HarvestChromeDownloadsRequest = {},
  ): Promise<HarvestChromeDownloadsResponse> {
    const targetRoot = (req.targetRootFolderPath || '').trim()
      ? path.resolve(req.targetRootFolderPath!.trim())
      : '';
    const moveFiles = req.moveFiles !== false;

    const sourceDirs =
      req.sourceDirs && req.sourceDirs.length > 0
        ? req.sourceDirs.map((d) => path.resolve(d))
        : resolveChromeDownloadDirs(this.workingProfileDir, []);

    const foundItems: PendingChromeDownloadItem[] = [];
    const seenAbs = new Set<string>();
    for (const dirPath of sourceDirs) {
      if (!fs.existsSync(dirPath)) continue;
      const entries = await fs.promises
        .readdir(dirPath, { withFileTypes: true })
        .catch(() => []);
      for (const ent of entries) {
        if (!ent.isFile()) continue;
        if (/\.(crdownload|part|tmp)$/i.test(ent.name)) continue;
        const norm = normalizeFlowDownloadedFilename(ent.name);
        if (!norm.hadWorkflowSuffix) continue;
        const fullPath = path.join(dirPath, ent.name);
        const absLower = path.resolve(fullPath).toLowerCase();
        if (seenAbs.has(absLower)) continue;
        seenAbs.add(absLower);
        const st = await fs.promises.stat(fullPath).catch(() => null);
        if (!st || st.size < 10000) continue;
        foundItems.push({
          rawName: ent.name,
          normalizedName: norm.cleanName,
          workflowPrefix8: norm.workflowPrefix8,
          sizeBytes: st.size,
          mtimeMs: st.mtimeMs,
          sourceDir: dirPath,
          fullPath,
        });
      }
    }

    // Group by clean normalized filename, picking newest & largest copy
    const grouped = new Map<string, PendingChromeDownloadItem[]>();
    for (const item of foundItems) {
      const k = item.normalizedName.toLowerCase();
      const arr = grouped.get(k) || [];
      arr.push(item);
      grouped.set(k, arr);
    }

    // Index targetRootFolderPath filenames & subfolders recursively
    const filenameToRelSubdir = new Map<string, string>();
    const existingSubdirs: string[] = [];
    if (targetRoot && fs.existsSync(targetRoot)) {
      const ignored = new Set([
        '.git',
        'node_modules',
        '.snapshots',
        'backup_before_banana3_upgrade',
      ]);
      const walkTarget = (dir: string, relDir: string) => {
        if (relDir) existingSubdirs.push(relDir);
        let ents: fs.Dirent[] = [];
        try {
          ents = fs.readdirSync(dir, { withFileTypes: true });
        } catch {
          return;
        }
        for (const e of ents) {
          if (e.name.startsWith('.') || ignored.has(e.name)) continue;
          const abs = path.join(dir, e.name);
          const nextRel = relDir ? path.posix.join(relDir, e.name) : e.name;
          if (e.isDirectory()) {
            walkTarget(abs, nextRel);
          } else if (e.isFile() && /\.(jpe?g|png|webp|avif)$/i.test(e.name)) {
            const key = e.name.toLowerCase();
            if (!filenameToRelSubdir.has(key)) {
              filenameToRelSubdir.set(key, relDir);
            }
          }
        }
      };
      walkTarget(targetRoot, '');
    }

    const rootSlug = targetRoot
      ? path.basename(targetRoot).replace(/[<>:"/\\|?*]+/g, '_')
      : 'GoogleFlow';
    const outputDir = req.outputDir?.trim()
      ? path.resolve(req.outputDir.trim())
      : path.join(
          path.resolve(__dirname, '..', '..', 'data'),
          'flow-harvested',
          `${rootSlug}_2K`,
        );
    await fs.promises.mkdir(outputDir, { recursive: true });

    let deduplicatedRemovedCount = 0;
    let matchedByExactName = 0;
    let matchedByCategoryPrefix = 0;
    const harvestedItems: HarvestedFileRecord[] = [];

    for (const group of grouped.values()) {
      group.sort((a, b) => {
        if (b.mtimeMs !== a.mtimeMs) return b.mtimeMs - a.mtimeMs;
        return b.sizeBytes - a.sizeBytes;
      });
      const winner = group[0];
      const losers = group.slice(1);

      let relSubdir = '';
      let matchMethod: HarvestedFileRecord['matchMethod'] = 'root_fallback';

      const exactSubdir = filenameToRelSubdir.get(winner.normalizedName.toLowerCase());
      if (exactSubdir !== undefined) {
        relSubdir = exactSubdir;
        matchMethod = 'exact_filename';
        matchedByExactName += 1;
      } else {
        const inferredCode = detectFolderCodeFromPath(winner.normalizedName);
        const normInferred = inferredCode.toLowerCase();
        const existingMatch = existingSubdirs.find((s) => {
          const sl = s.replace(/\\/g, '/').toLowerCase();
          return sl === normInferred || sl.endsWith(`/${normInferred}`);
        });
        relSubdir = existingMatch || inferredCode;
        matchMethod = 'category_prefix';
        matchedByCategoryPrefix += 1;
      }

      const relDestPath = relSubdir
        ? path.posix.join(relSubdir.replace(/\\/g, '/'), winner.normalizedName)
        : winner.normalizedName;
      const absDestPath = path.join(outputDir, ...relDestPath.split('/'));

      const rawBuf = await fs.promises.readFile(winner.fullPath).catch(() => null);
      if (!rawBuf || rawBuf.length === 0) continue;

      const fin = await this.flowUpscale.finalizeImageBufferToCleanJpg(
        rawBuf,
        absDestPath,
        { targetResolution: '1K' },
      );
      if (!fin.ok) continue;

      harvestedItems.push({
        rawName: winner.rawName,
        cleanName: winner.normalizedName,
        relativeDestPath: relDestPath,
        matchMethod,
        width: fin.width,
        height: fin.height,
      });

      if (moveFiles) {
        await fs.promises.unlink(winner.fullPath).catch(() => undefined);
        for (const dup of losers) {
          await fs.promises
            .unlink(dup.fullPath)
            .then(() => {
              deduplicatedRemovedCount += 1;
            })
            .catch(() => undefined);
        }
      }
    }

    this.lastHarvestOutputDir = outputDir;
    const message = `Đã thu hồi & khôi phục tên sạch ${harvestedItems.length} ảnh 2K (${matchedByExactName} khớp tên gốc, ${matchedByCategoryPrefix} theo tiền tố, dọn ${deduplicatedRemovedCount} bản trùng).`;
    this.addLog('task2', 'success', message);

    return {
      ok: true,
      harvestedCount: harvestedItems.length,
      deduplicatedRemovedCount,
      matchedByExactName,
      matchedByCategoryPrefix,
      outputDir,
      items: harvestedItems,
      message,
    };
  }

  private async triggerEditorDownloadWithRetry(
    page: Page,
    cdp: any,
    imageName: string,
    resolution: '1K' | '2K' | '4K',
    watchDir: string,
    refreshCount: number,
    onlyAiGenerated: boolean,
    onBeforeReload: () => Promise<void>,
    maxRefreshRounds = 2,
    options?: { keepSnackbarOpen?: boolean; phase2WindowMs?: number },
  ): Promise<
    | { status: 'triggered'; reloaded: boolean; alreadySaved: boolean }
    | { status: 'skipped_no_2k'; reloaded: boolean }
    | { status: 'failed'; reloaded: boolean; reason: string }
  > {
    return this.flowUpscale.triggerEditorDownloadWithRetry(page, cdp, imageName, resolution, watchDir, refreshCount, onlyAiGenerated, onBeforeReload, maxRefreshRounds, options, this.createFlowHostCallbacks());
  }
}
