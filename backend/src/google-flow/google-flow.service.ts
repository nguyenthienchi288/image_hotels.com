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
import { Browser, chromium, Locator, Page } from 'playwright';
import { ActivityLogService } from '../activity-log/activity-log.service';
import {
  activateChromeWindow,
  CHROME_CACHE_CAP_ARGS,
  findChromeExecutable,
  launchVisibleChrome9222,
  resolveAppProfileDir,
  verifyRealVisibleChrome9222,
} from '../common/chrome-profile.util';
import { KeepAwakeJigglerService } from '../overnight-mode/keep-awake-jiggler.service';
import { OvernightModeService } from '../overnight-mode/overnight-mode.service';
import { FlowFallbackStoreService } from './flow-fallback-store.service';
import { GoogleFlowGateway } from './google-flow.gateway';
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
  ReplyResolutionFallbackPayload,
  Task2DownloadMode,
} from './google-flow.types';
import {
  formatAspectRatioDisplayLabel,
  isOriginalAspectTarget,
  matchesTargetAspectRatio,
  matchesTargetModel,
  normalizePopoverText,
} from './flow-popover.utils';
import {
  FlowGenerationProbe,
  PreSubmitSnapshot,
  detectGenerationStarted,
  evaluateGenerationComplete,
  formatSafeWaitStepText,
  shouldEmitSafeWaitLog,
} from './safe-wait-evaluator';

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

interface EditorImageInfo {
  imageName: string;
  isAiGenerated: boolean;
  isLoading: boolean;
  hasShareButton: boolean;
  rightSidebarThumbs: number;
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
    @Optional() private readonly activityLog?: ActivityLogService,
    @Optional() private readonly overnightMode?: OvernightModeService,
    @Optional() private readonly keepAwake?: KeepAwakeJigglerService,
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
        ? '⚡ Đã chuyển trực tiếp sang Chế độ 1: Tải nối tiếp nhanh (áp dụng ngay lập tức!)'
        : '🛡️ Đã chuyển trực tiếp sang Chế độ 2: Đợi hoàn tất từng hình (áp dụng ngay lập tức!)',
    );
    return {
      downloadMode: this.activeTask2DownloadMode,
      state: this.task2State,
    };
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
      ? `⏸️ Cả 2K & 4K đều nghẽn tại "${input.imageName}" — Đang chờ bạn chọn xuất 1K hoặc bỏ qua...`
      : `⏸️ Ảnh "${input.imageName}" bị nghẽn 2K — Đang chờ bạn chọn xuất 1K hoặc 4K...`;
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
    const clean = (raw || 'http://127.0.0.1:9222').trim().replace(/\/+$/, '');
    return clean || 'http://127.0.0.1:9222';
  }

  private isFlowUrl(url: string): boolean {
    const lower = (url || '').toLowerCase();
    return (
      lower.includes('flow.google.com') ||
      lower.includes('labs.google/fx/tools/flow')
    );
  }

  private isWorkingCollectionOrEditUrl(url: string): boolean {
    return /\/(collection|edit)\//i.test(url || '');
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
    const v = await verifyRealVisibleChrome9222(cdpUrl, this.workingProfileDir);

    if (!v.alive) {
      const res: CdpStatusResponse = {
        ok: false,
        connected: false,
        reason: 'not_running',
        mainWindowHandle: null,
        pid: null,
        isHeadless: false,
        cdpUrl,
        flowTabs: [],
        allTabsCount: 0,
        message: 'Chưa phát hiện cổng kết nối Chrome (9222)',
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

    if (!v.visible || v.isHeadless) {
      const res: CdpStatusResponse = {
        ok: false,
        connected: false,
        reason: 'hidden_or_headless_process',
        mainWindowHandle: v.mainWindowHandle,
        pid: v.listeningPid,
        isHeadless: v.isHeadless,
        cdpUrl,
        flowTabs,
        allTabsCount: v.allTabsCount,
        selectedTab,
        message:
          v.errorDetail ||
          'Cổng Chrome 9222 đang bị tiến trình ẩn hoặc HeadlessChrome chiếm dụng (không có cửa sổ hiển thị). Hãy bấm "Mở Chrome làm việc" để dọn và mở lại cửa sổ thật.',
      };
      this.cdpState = res;
      this.gateway.emitCdp(res);
      return res;
    }

    const res: CdpStatusResponse = {
      ok: true,
      connected: true,
      reason: 'ready',
      mainWindowHandle: v.mainWindowHandle || v.visibleHwnd,
      pid: v.listeningPid,
      isHeadless: false,
      cdpUrl,
      flowTabs,
      allTabsCount: v.allTabsCount,
      selectedTab,
      message: selectedTab
        ? `Đã gắn vào Chrome thật (${flowTabs.length} tab Google Flow)`
        : `Chrome đang mở (${v.allTabsCount} tab) nhưng chưa thấy tab flow.google.com`,
    };
    this.cdpState = res;
    this.gateway.emitCdp(res);
    return res;
  }

  private findChromeExecutable(): string {
    return findChromeExecutable();
  }

  async launchWorkingChrome(rawCdpUrl?: string): Promise<CdpStatusResponse> {
    const cdpUrl = this.normalizeCdpUrl(rawCdpUrl);
    const launchRes = await launchVisibleChrome9222({
      cdpUrl,
      profileDir: this.workingProfileDir,
      startUrl: 'https://flow.google.com',
      preferredUrlMatcher: (u) => this.isFlowUrl(u),
      onLog: (level, msg) => this.addLog('system', level, msg),
    });

    const status = await this.checkCdpStatus(cdpUrl);
    if (!launchRes.ok || !status.connected) {
      return {
        ...status,
        ok: false,
        connected: false,
        reason: launchRes.verification.reason || 'hidden_or_headless_process',
        message: launchRes.message || status.message,
      };
    }
    return status;
  }

  private async connectToFlowPage(
    cdpUrl: string,
    targetTabId?: string,
  ): Promise<{ browser: Browser; page: Page }> {
    const cleanUrl = this.normalizeCdpUrl(cdpUrl);
    const v = await verifyRealVisibleChrome9222(cleanUrl, this.workingProfileDir);
    if (!v.alive) {
      throw new BadRequestException(
        `Không kết nối được Chrome qua CDP (${cleanUrl}). Hãy bấm "Mở Cửa Sổ Chrome Làm Việc" hoặc mở Chrome với --remote-debugging-port=9222.`,
      );
    }
    if (!v.visible || v.isHeadless) {
      throw new BadRequestException(
        `${v.errorDetail || 'Chrome 9222 đang chạy ngầm/HeadlessChrome (HWND=0)'}. Hãy bấm "Mở Cửa Sổ Chrome Làm Việc" để khởi chạy lại cửa sổ thật.`,
      );
    }
    let browser: Browser;
    try {
      browser = await chromium.connectOverCDP(cleanUrl, { timeout: 6000 });
    } catch (err) {
      throw new BadRequestException(
        `Không kết nối được Chrome qua CDP (${cleanUrl}). Hãy bấm "Mở Cửa Sổ Chrome Làm Việc" hoặc mở Chrome với --remote-debugging-port=9222. (${
          err instanceof Error ? err.message : String(err)
        })`,
      );
    }

    const pages = browser.contexts().flatMap((ctx) => ctx.pages());
    if (pages.length === 0) {
      await browser.close().catch(() => undefined);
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
      await browser.close().catch(() => undefined);
      throw new BadRequestException(
        'Không tìm thấy tab nào đang mở flow.google.com trong cửa sổ Chrome hiện tại. Vui lòng mở sẵn thư mục dự án Google Flow trên Chrome.',
      );
    }

    await chosenPage.bringToFront();
    return { browser, page: chosenPage };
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
          ? `🛡️ Chế độ An Toàn - Đợi tạo xong 100%, chờ tối đa ${maxTimeoutSec}s/ảnh${
              isOvernight ? ' (Xuyên Đêm)' : ''
            }`
          : `⚡ Chế độ Liên hoàn nhanh, Delay: ${config.delayMs}ms`
      } • Model: ${config.model}, Khung: ${config.aspectRatio})`,
    );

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
    const titleFromDom = await page
      .evaluate(() => {
        const candidates = Array.from(
          document.querySelectorAll(
            'h1, h2, [role="heading"], header span, header div',
          ),
        );
        for (const el of candidates) {
          const r = el.getBoundingClientRect();
          if (r.top < 10 || r.top > 110 || r.left < 200 || r.left > 700) {
            continue;
          }
          const txt = (el.textContent || '').trim();
          if (
            txt &&
            txt.length <= 60 &&
            !/flow|ultra|search|tìm kiếm|google/i.test(txt)
          ) {
            return txt;
          }
        }
        return document.title
          .replace(/\s*[-|]\s*(Google\s*)?Flow.*$/i, '')
          .trim();
      })
      .catch(() => 'Collection');
    return titleFromDom || 'Collection';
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
    if (!lockedCollectionUrl || !/\/collection\//i.test(lockedCollectionUrl)) {
      return;
    }

    const currentUrl = page.url();
    if (/\/(collection|edit)\//i.test(currentUrl)) {
      return;
    }

    const msg =
      '⚠️ Phát hiện trang bị thoát khỏi thư mục về trang dự án, đang quay lại đúng thư mục đã khóa...';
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
    const panelSelector =
      '.cdk-overlay-container .flow-menu-panel, .cdk-overlay-container .mat-mdc-menu-panel, .cdk-overlay-container [role="menu"], .cdk-overlay-container .flow-model-picker-panel, .cdk-overlay-container .flow-select-panel';
    const openCount = await page
      .locator(panelSelector)
      .count()
      .catch(() => 0);

    if (openCount === 0) return;

    // Cách 1 (An toàn 100%): Gọi JS click trực tiếp lên lớp nền mờ của Angular Material (.cdk-overlay-backdrop)
    // TUYỆT ĐỐI KHÔNG click tọa độ mép trái (dễ bấm trúng nút Crop x=20..60) và KHÔNG nhấn Escape trong /edit/
    await page
      .evaluate(() => {
        const bd = document.querySelector(
          '.cdk-overlay-backdrop-showing, .cdk-overlay-backdrop',
        ) as HTMLElement | null;
        if (bd) bd.click();
      })
      .catch(() => undefined);
    await page.waitForTimeout(350);

    let remaining = await page
      .locator(panelSelector)
      .count()
      .catch(() => 0);
    if (remaining === 0) return;

    // Cách 2 (Dự phòng): Click lại vào nút pill Nano Banana đang mở (aria-expanded="true") bằng JS
    if (/\/edit\//i.test(page.url())) {
      await page
        .evaluate(() => {
          const expandedBtn = document.querySelector(
            'flow-edit-image-prompt-box button[aria-expanded="true"]',
          ) as HTMLElement | null;
          if (expandedBtn) {
            expandedBtn.click();
            return;
          }
          const picker = document.querySelector(
            '.cdk-overlay-container .flow-model-picker-panel',
          );
          if (picker) {
            const boxBtns = Array.from(
              document.querySelectorAll(
                'flow-edit-image-prompt-box button, flow-edit-image-prompt-box [role="button"]',
              ),
            ) as HTMLElement[];
            const pill = boxBtns.find((b) =>
              /Nano Banana|Imagen/i.test((b.innerText || b.textContent || '').trim()),
            );
            if (pill) pill.click();
          }
        })
        .catch(() => undefined);
      await page.waitForTimeout(300);

      await page
        .locator(
          '.cdk-overlay-container .flow-model-picker-panel, .cdk-overlay-container .flow-select-panel',
        )
        .first()
        .waitFor({ state: 'hidden', timeout: 2500 })
        .catch(() => undefined);
      return;
    }

    // Chỉ fallback Escape khi KHÔNG ở trong /edit/
    remaining = await page
      .locator(panelSelector)
      .count()
      .catch(() => 0);
    if (remaining > 0) {
      await page.keyboard.press('Escape').catch(() => undefined);
      await page.waitForTimeout(200);
    }
  }

  private async clickDoneToExitEditor(page: Page): Promise<void> {
    // CHỈ thoát Editor View bằng nút trắng "Xong" / "Done" góc trên bên phải.
    // TUYỆT ĐỐI KHÔNG bấm nút mũi tên quay lại (arrow_back).
    const viewportWidth = page.viewportSize()?.width || 1280;
    const doneCandidates = page
      .locator('button, [role="button"]')
      .filter({ hasText: /^\s*(Xong|Done)\s*$/i });

    const count = await doneCandidates.count().catch(() => 0);
    for (let i = 0; i < count; i++) {
      const btn = doneCandidates.nth(i);
      if (!(await btn.isVisible().catch(() => false))) continue;
      const box = await btn.boundingBox().catch(() => null);
      if (box && box.y < 140 && box.x > viewportWidth * 0.5) {
        await btn.click({ timeout: 4000 }).catch(() => undefined);
        await page.waitForTimeout(700);
        break;
      }
    }
  }

  private extractEditId(url: string): string {
    const m = (url || '').match(/\/edit\/([^/?#]+)/i);
    return m ? m[1] : url;
  }

  private async scrollGridWithWheel(
    page: Page,
    stepY = 650,
  ): Promise<{
    canScrollMore: boolean;
    scrollHeight: number;
    scrollTop: number;
  }> {
    return page.evaluate((dy) => {
      const candidates: Element[] = [];
      // Ưu tiên thẻ cuộn thực tế đo được trên /collection/: div.cdk-virtual-scrollable.page-container
      const pageContainers = Array.from(
        document.querySelectorAll(
          'div.cdk-virtual-scrollable.page-container, .cdk-virtual-scrollable, mat-sidenav-content, .mat-drawer-content',
        ),
      );
      for (const sc of pageContainers) {
        if (sc.scrollHeight > sc.clientHeight + 20) {
          candidates.push(sc);
        }
        const inner = Array.from(sc.querySelectorAll('*')).filter((el) => {
          const st = getComputedStyle(el);
          return (
            (st.overflowY === 'auto' || st.overflowY === 'scroll') &&
            el.scrollHeight > el.clientHeight + 20
          );
        });
        candidates.push(...inner);
      }

      if (candidates.length === 0) {
        const generic = Array.from(
          document.querySelectorAll('main, [role="main"], div'),
        ).filter((el) => {
          const st = getComputedStyle(el);
          return (
            (st.overflowY === 'auto' || st.overflowY === 'scroll') &&
            el.scrollHeight > el.clientHeight + 20
          );
        });
        candidates.push(...generic);
      }
      if (document.scrollingElement) {
        candidates.push(document.scrollingElement);
      }

      candidates.sort((a, b) => b.scrollHeight - a.scrollHeight);
      const target = candidates[0] || document.documentElement;
      const before = target.scrollTop;
      target.scrollBy({ top: dy, behavior: 'instant' as ScrollBehavior });
      return {
        canScrollMore: before + target.clientHeight < target.scrollHeight - 10,
        scrollHeight: target.scrollHeight,
        scrollTop: target.scrollTop,
      };
    }, stepY);
  }

  private async scrollGridBackToTop(page: Page): Promise<void> {
    await page.evaluate(() => {
      window.scrollTo(0, 0);
      const containers = Array.from(
        document.querySelectorAll(
          'div.cdk-virtual-scrollable.page-container, .cdk-virtual-scrollable, mat-sidenav-content, .mat-drawer-content, main, [role="main"], div',
        ),
      );
      for (const el of containers) {
        if (el.scrollTop > 0) el.scrollTop = 0;
      }
    });
  }

  private async getFloatingPromptBoxTop(page: Page): Promise<number> {
    return page
      .evaluate(() => {
        const vh = window.innerHeight;
        const floatingHintRe =
          /Chào\s+|Mô tả mục tiêu|What are we making/i;
        let minTop = vh;
        const all = Array.from(document.querySelectorAll('div, form, section'));
        for (const el of all) {
          const r = el.getBoundingClientRect();
          if (r.height <= 30 || r.height >= 300 || r.bottom < vh - 120) {
            continue;
          }
          if (!el.querySelector('textarea, [contenteditable="true"]')) continue;
          const txt = (el.textContent || '').trim();
          if (floatingHintRe.test(txt)) {
            minTop = Math.min(minTop, r.top);
          }
        }
        return minTop;
      })
      .catch(() => 720);
  }

  private async scanGridMediaCandidates(
    page: Page,
  ): Promise<GridMediaCandidate[]> {
    // Bên trong evaluate() CHỈ dùng CSS Selector chuẩn + JS thuần (xuyên cả shadowRoot)
    return page.evaluate(() => {
      const queryAllDeep = (root: ParentNode): Element[] => {
        const out: Element[] = [];
        const walk = (node: ParentNode) => {
          const children = node.children;
          for (let i = 0; i < children.length; i++) {
            const el = children[i];
            out.push(el);
            if ((el as HTMLElement).shadowRoot) {
              walk((el as HTMLElement).shadowRoot!);
            }
            walk(el);
          }
        };
        walk(root);
        return out;
      };

      const closestDeep = (el: Element | null, selector: string): boolean => {
        let curr: Element | null = el;
        while (curr) {
          if (curr.matches && curr.matches(selector)) return true;
          if (curr.parentElement) {
            curr = curr.parentElement;
          } else {
            const rootNode = curr.getRootNode();
            curr =
              rootNode && (rootNode as ShadowRoot).host
                ? (rootNode as ShadowRoot).host
                : null;
          }
        }
        return false;
      };

      const allNodes = queryAllDeep(document);
      const vw = window.innerWidth;
      const vh = window.innerHeight;

      // KHÔNG BAO GIỜ loại trừ `.sidenav` (thẻ mat-sidenav-container.sidenav bọc 100% trang web)
      let minLeft = 0;
      for (const node of allNodes) {
        if (node.matches('mat-sidenav, .mat-drawer, mat-nav-list')) {
          const sr = node.getBoundingClientRect();
          if (
            sr.width > 20 &&
            sr.height > 100 &&
            sr.left < 100 &&
            sr.right <= vw * 0.45
          ) {
            minLeft = Math.max(minLeft, sr.right - 8);
          }
        }
      }

      let minTop = 55;
      for (const node of allNodes) {
        if (node.matches('flow-app-header, flow-tile-view-header')) {
          const hr = node.getBoundingClientRect();
          if (hr.height > 20 && hr.top >= 0 && hr.top < 150) {
            minTop = Math.max(minTop, hr.bottom - 5);
          }
        }
      }

      // Xác định chính xác hộp chat nổi dưới đáy để bỏ qua phần tử bên trong nó
      const floatingHintRe = /Chào\s+|Mô tả mục tiêu|What are we making/i;
      const floatingPromptBoxes: Element[] = [];
      for (const node of allNodes) {
        if (!node.matches('div, form, section')) continue;
        const r = node.getBoundingClientRect();
        if (r.height <= 30 || r.height >= 300 || r.bottom < vh - 120) {
          continue;
        }
        if (!node.querySelector('textarea, [contenteditable="true"]')) continue;
        const txt = (node.textContent || '').trim();
        if (floatingHintRe.test(txt)) {
          floatingPromptBoxes.push(node);
        }
      }

      const isInsideFloatingBox = (el: Element): boolean => {
        for (const box of floatingPromptBoxes) {
          if (el === box || box.contains(el)) return true;
        }
        return false;
      };

      const excludedSelector =
        'mat-sidenav, .mat-drawer, mat-nav-list, [flow-sidenav-top], [flow-sidenav-bottom], flow-app-header, flow-tile-view-header, .cdk-overlay-container, #gb, a[href*="/collection/"]';
      const raw: GridMediaCandidate[] = [];

      for (const el of allNodes) {
        if (
          !el.matches(
            'img, video, canvas, a[href*="/edit/"], div, figure, [role="img"]',
          )
        ) {
          continue;
        }
        if (closestDeep(el, excludedSelector)) continue;
        if (isInsideFloatingBox(el)) continue;
        if (el.querySelector('textarea, [contenteditable="true"]')) continue;

        const r = el.getBoundingClientRect();
        if (r.width < 90 || r.height < 70) continue;
        if (r.left < minLeft || r.bottom <= minTop + 20 || r.top >= vh - 20) {
          continue;
        }

        const tag = el.tagName.toLowerCase();
        let isMedia = false;
        if (tag === 'img') {
          const img = el as HTMLImageElement;
          isMedia = Boolean(img.currentSrc || img.src || img.naturalWidth > 0);
        } else if (tag === 'video' || tag === 'canvas' || tag === 'a') {
          isMedia = true;
        } else {
          const bg = getComputedStyle(el).backgroundImage || '';
          if (bg.includes('url(')) {
            isMedia = true;
          }
        }

        if (!isMedia) continue;

        const cx = r.left + r.width / 2;
        const cy = r.top + r.height / 2;

        if (raw.some((item) => Math.hypot(item.x - cx, item.y - cy) < 45)) {
          continue;
        }

        const text = (el.parentElement?.textContent || el.textContent || '').trim();
        const lines = text
          .split('\n')
          .map((s) => s.trim())
          .filter(Boolean);
        const label =
          lines.find((l) => /\.(jpe?g|png|webp|avif)$/i.test(l)) ||
          lines[0] ||
          `Image #${raw.length + 1}`;

        // Click vào 1/3 phía trên của ô ảnh để không chạm khung prompt nổi dưới đáy & nút góc phải trên
        const clickX = r.left + r.width / 2;
        const clickY = Math.max(
          minTop + 25,
          r.top + Math.min(70, r.height * 0.3),
        );

        raw.push({
          x: cx,
          y: cy,
          clickX,
          clickY,
          width: r.width,
          height: r.height,
          label,
        });
      }

      raw.sort((a, b) =>
        Math.abs(a.y - b.y) < 30 ? a.x - b.x : a.y - b.y,
      );
      return raw;
    });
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
    const detectMsg = `🔍 Phát hiện ${candidates.length} ô ảnh trên lưới, đang mở ảnh đầu tiên (${first.label}) tại y=${Math.round(safeClickY)}...`;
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
    const isCropActive = await page
      .evaluate(() => {
        const vh = window.innerHeight;
        const btns = Array.from(
          document.querySelectorAll('button, [role="button"]'),
        ) as HTMLElement[];
        let hasCancel = false;
        let hasCropAction = false;
        for (const b of btns) {
          const r = b.getBoundingClientRect();
          if (r.width <= 0 || r.height <= 0 || r.top < vh * 0.45) continue;
          if (b.closest('.cdk-overlay-container, flow-editor-header')) continue;
          const txt = (b.innerText || b.textContent || '').trim();
          const aria = (b.getAttribute('aria-label') || '').trim();
          if (/^(Huỷ|Hủy|Cancel)$/i.test(txt) || /^(Huỷ|Hủy|Cancel)$/i.test(aria)) {
            hasCancel = true;
          }
          if (/^(Cắt|Crop)$/i.test(txt) || /^(Cắt|Crop)$/i.test(aria)) {
            hasCropAction = true;
          }
        }
        const promptVisible = Array.from(
          document.querySelectorAll(
            'flow-edit-image-prompt-box div.ProseMirror[contenteditable="true"]',
          ),
        ).some((el) => {
          const r = el.getBoundingClientRect();
          return r.width > 40 && r.height > 10;
        });
        return hasCancel && (hasCropAction || !promptVisible);
      })
      .catch(() => false);

    if (!isCropActive) return false;

    this.addLog(
      'system',
      'warn',
      '⚠️ Phát hiện đang ở chế độ Cắt ảnh (Huỷ / Cắt), đang tự động bấm Huỷ để trở lại khung nhập lệnh...',
    );

    await page
      .evaluate(() => {
        const vh = window.innerHeight;
        const btns = Array.from(
          document.querySelectorAll('button, [role="button"]'),
        ) as HTMLElement[];
        const cancelBtn = btns.find((b) => {
          const r = b.getBoundingClientRect();
          if (r.width <= 0 || r.height <= 0 || r.top < vh * 0.45) return false;
          if (b.closest('.cdk-overlay-container, flow-editor-header')) return false;
          const txt = (b.innerText || b.textContent || '').trim();
          const aria = (b.getAttribute('aria-label') || '').trim();
          return /^(Huỷ|Hủy|Cancel)$/i.test(txt) || /^(Huỷ|Hủy|Cancel)$/i.test(aria);
        });
        if (cancelBtn) cancelBtn.click();
      })
      .catch(() => undefined);

    await page
      .locator(
        'flow-edit-image-prompt-box div.ProseMirror[contenteditable="true"]',
      )
      .first()
      .waitFor({ state: 'visible', timeout: 3000 })
      .catch(() => undefined);
    await this.interruptibleSleep(ctrl, 350);
    return true;
  }

  private async ensureHistoryPanelOpen(
    page: Page,
    ctrl: TaskController,
  ): Promise<void> {
    const clickedOpen = await page
      .evaluate(() => {
        const buttons = Array.from(
          document.querySelectorAll('flow-editor-header button, header button'),
        ) as HTMLElement[];
        for (const btn of buttons) {
          const r = btn.getBoundingClientRect();
          if (r.width <= 0 || r.height <= 0) continue;
          const txt = (btn.innerText || btn.textContent || '').trim();
          const aria = (btn.getAttribute('aria-label') || '').trim();
          if (/Hiện nhật ký|Show history|Show log/i.test(`${txt} ${aria}`)) {
            btn.click();
            return true;
          }
        }
        return false;
      })
      .catch(() => false);

    if (clickedOpen) {
      await this.interruptibleSleep(ctrl, 600);
    }
  }

  private async readEditorImageInfo(page: Page): Promise<EditorImageInfo> {
    return page.evaluate(() => {
      const vw = window.innerWidth;
      const vh = window.innerHeight;

      const deduplicateName = (raw: string): string => {
        const line = (raw || '').split('\n')[0].trim();
        if (line.length >= 4 && line.length % 2 === 0) {
          const half = line.length / 2;
          if (line.slice(0, half) === line.slice(half)) {
            return line.slice(0, half);
          }
        }
        return line;
      };

      // 1. Đọc tên ảnh hiển thị ở flow-navigation-header hoặc góc trên trái
      let imageName = '';
      const titleHeading = document.querySelector(
        'flow-navigation-header .header-title-heading',
      );
      if (titleHeading) {
        imageName = deduplicateName((titleHeading.textContent || '').trim());
      }

      if (!imageName) {
        const activeRailBtn = document.querySelector(
          'flow-navigation-rail button.thumbnail-button.active, flow-navigation-rail button[aria-current="true"]',
        );
        const railLabel = (activeRailBtn?.getAttribute('aria-label') || '').trim();
        if (railLabel) imageName = railLabel;
      }

      if (!imageName) {
        const headerEls = Array.from(
          document.querySelectorAll('h1, h2, span, p, a, div'),
        );
        for (const el of headerEls) {
          if (el.closest('button, [role="button"], .cdk-overlay-container')) {
            continue;
          }
          if (el.childElementCount > 0) continue;
          const r = el.getBoundingClientRect();
          if (r.top < 0 || r.bottom > 90 || r.left < 35 || r.left > 450) {
            continue;
          }
          if (r.width === 0 || r.height === 0) continue;

          const txt = deduplicateName((el.textContent || '').trim());
          if (!txt || txt.length > 90) continue;
          if (/^(flow|google flow|ultra|search)$/i.test(txt)) continue;
          if (/\.(jpe?g|png|webp|avif)$/i.test(txt) || /_ai/i.test(txt)) {
            imageName = txt;
            break;
          }
          if (!imageName && txt.length >= 2) {
            imageName = txt;
          }
        }
      }

      if (!imageName) {
        const parts = window.location.pathname.split('/').filter(Boolean);
        imageName = parts[parts.length - 1] || 'flow_image';
      }

      // 2. Kiểm tra icon Chia sẻ (share) trên thanh công cụ góc trên bên phải
      const headerButtons = Array.from(
        document.querySelectorAll('button, [role="button"]'),
      );
      let hasShareButton = false;
      for (const btn of headerButtons) {
        const r = btn.getBoundingClientRect();
        if (r.width === 0 || r.height === 0) continue;
        if (r.top < 0 || r.bottom > 90 || r.left < vw * 0.45) continue;

        const iconTxt = Array.from(btn.querySelectorAll('mat-icon'))
          .map((m) => (m.textContent || '').trim().toLowerCase())
          .join(' ');
        const aria = (btn.getAttribute('aria-label') || '').toLowerCase();
        const tooltip = (btn.getAttribute('mattooltip') || '').toLowerCase();

        if (
          iconTxt === 'share' ||
          iconTxt === 'ios_share' ||
          /chia sẻ|share/i.test(aria) ||
          /chia sẻ|share/i.test(tooltip)
        ) {
          hasShareButton = true;
          break;
        }
      }

      // 3. Kiểm tra cột lịch sử Nhật ký bên phải (flow-editor-history-panel)
      const histPanel = document.querySelector('flow-editor-history-panel');
      let rightSidebarThumbs = 0;
      let hasRightHistoryPromptText = false;
      let hasHistoryLoading = false;

      if (histPanel) {
        const steps = Array.from(
          histPanel.querySelectorAll('flow-editor-history-step-image'),
        ).filter((el) => {
          const r = el.getBoundingClientRect();
          return r.width >= 90 && r.height >= 55;
        });
        if (steps.length > 0) {
          rightSidebarThumbs = steps.length;
        } else {
          const tiles = Array.from(
            histPanel.querySelectorAll('flow-tile-container, flow-image-tile'),
          ).filter((el) => {
            const r = el.getBoundingClientRect();
            return r.width >= 90 && r.height >= 55;
          });
          rightSidebarThumbs = tiles.length;
        }

        const histBusy = Array.from(
          histPanel.querySelectorAll(
            '[role="progressbar"], mat-spinner, mat-progress-bar, [class*="shimmer" i], [class*="loading" i]',
          ),
        ).some((el) => {
          const r = el.getBoundingClientRect();
          return r.width > 0 && r.height > 0;
        });
        const histRawTxt = ((histPanel as HTMLElement).innerText || '')
          .replace(/\s+/g, ' ')
          .trim();
        if (
          histBusy ||
          /\b\d{1,3}%\b|đang tạo|generating|đang xử lý|processing/i.test(
            histRawTxt,
          )
        ) {
          hasHistoryLoading = true;
        }

        const textNodes = Array.from(histPanel.querySelectorAll('p, span, div'));
        for (const el of textNodes) {
          if (
            el.closest(
              'button, [role="button"], mat-icon, flow-image-edit-history-hotbar, flow-hotbar-container, flow-footer-disclaimer',
            )
          ) {
            continue;
          }
          if (el.childElementCount > 0) continue;
          const r = el.getBoundingClientRect();
          if (r.width <= 0 || r.height <= 0) continue;
          const txt = (el.textContent || '').replace(/\s+/g, ' ').trim();
          if (txt.length < 6) continue;
          if (
            /\.(jpe?g|png|webp|avif)$/i.test(txt) ||
            /^(library_add|download|lịch sử|history|nhật ký|bản gốc|original|\d{1,2}:\d{2}|\d{1,3}%)$/i.test(
              txt,
            ) ||
            /Google Flow có thể mắc sai sót|chưa có|no history|hãy nhập|tạo bản chỉnh sửa/i.test(
              txt,
            )
          ) {
            continue;
          }
          hasRightHistoryPromptText = true;
          break;
        }
      } else {
        // Fallback nếu không thấy tag flow-editor-history-panel: quét vùng cột phải (left > 68% vw)
        const rightMedia = Array.from(
          document.querySelectorAll('flow-tile-container, img, canvas'),
        );
        const seenRightY: number[] = [];
        for (const el of rightMedia) {
          if (el.closest('.cdk-overlay-container, flow-footer-disclaimer')) {
            continue;
          }
          const r = el.getBoundingClientRect();
          if (r.left < vw * 0.68 || r.top < 75 || r.bottom > vh - 30) continue;
          if (r.width < 90 || r.height < 55) continue;
          const cy = r.top + r.height / 2;
          if (seenRightY.some((y) => Math.abs(y - cy) < 25)) continue;
          seenRightY.push(cy);
          rightSidebarThumbs += 1;
        }
      }

      // 4. Kiểm tra trạng thái đang tạo dở (aria-busy trên thumbnail active, spinner, 0%..99%)
      const activeRailBtn = document.querySelector(
        'flow-navigation-rail button.thumbnail-button.active, flow-navigation-rail button[aria-current="true"]',
      );
      const isBusyThumb = activeRailBtn?.getAttribute('aria-busy') === 'true';

      const bodyIndicators = Array.from(
        document.querySelectorAll(
          '[role="progressbar"], mat-spinner, mat-progress-bar',
        ),
      ).some((el) => {
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0 && r.top >= 75;
      });
      const centerText = Array.from(document.querySelectorAll('span, div, p'))
        .filter((el) => {
          if (el.closest('flow-footer-disclaimer, flow-editor-header')) {
            return false;
          }
          const r = el.getBoundingClientRect();
          return r.top >= 85 && r.left >= 180 && r.width > 0 && r.height > 0;
        })
        .slice(0, 60)
        .map((el) => el.textContent || '')
        .join(' ');
      const isLoading =
        isBusyThumb ||
        hasHistoryLoading ||
        bodyIndicators ||
        /\b\d{1,3}%\b|đang tạo|generating|đang xử lý|processing/i.test(
          centerText,
        );

      const isAiGenerated =
        hasShareButton || rightSidebarThumbs >= 2 || hasRightHistoryPromptText;

      return {
        imageName,
        isAiGenerated,
        isLoading,
        hasShareButton,
        rightSidebarThumbs,
      };
    });
  }

  private async findEditorDownloadButton(page: Page): Promise<Locator | null> {
    const btnIndex = await page.evaluate(() => {
      const vw = window.innerWidth;
      const allBtns = Array.from(
        document.querySelectorAll('button, [role="button"]'),
      );

      const headerRightBtns: Array<{
        globalIdx: number;
        left: number;
        iconText: string;
        aria: string;
        tooltip: string;
        text: string;
      }> = [];

      allBtns.forEach((btn, idx) => {
        const r = btn.getBoundingClientRect();
        if (r.width === 0 || r.height === 0) return;
        if (r.top < 0 || r.bottom > 95 || r.left < vw * 0.4) return;

        const iconText = Array.from(btn.querySelectorAll('mat-icon'))
          .map((m) => (m.textContent || '').trim().toLowerCase())
          .join(' ');
        const aria = (btn.getAttribute('aria-label') || '').trim();
        const tooltip = (btn.getAttribute('mattooltip') || '').trim();
        const text = (btn.textContent || '').trim();

        headerRightBtns.push({
          globalIdx: idx,
          left: r.left,
          iconText,
          aria,
          tooltip,
          text,
        });
      });

      headerRightBtns.sort((a, b) => a.left - b.left);

      for (const b of headerRightBtns) {
        if (
          /\b(download|file_download|download_2|save_alt|arrow_downward)\b/.test(
            b.iconText,
          )
        ) {
          return b.globalIdx;
        }
      }

      for (const b of headerRightBtns) {
        if (/tải xuống|download/i.test(`${b.aria} ${b.tooltip}`)) {
          return b.globalIdx;
        }
      }

      const trashPos = headerRightBtns.findIndex(
        (b) =>
          b.iconText.includes('delete') ||
          /xóa|delete|thùng rác/i.test(`${b.aria} ${b.tooltip}`),
      );
      if (trashPos >= 0 && trashPos + 1 < headerRightBtns.length) {
        return headerRightBtns[trashPos + 1].globalIdx;
      }

      const historyPos = headerRightBtns.findIndex((b) =>
        /ẩn nhật ký|hiện nhật ký|hide history|show history/i.test(
          `${b.text} ${b.aria}`,
        ),
      );
      if (historyPos > 0) {
        return headerRightBtns[historyPos - 1].globalIdx;
      }

      return -1;
    });

    if (btnIndex < 0) return null;
    return page.locator('button, [role="button"]').nth(btnIndex);
  }

  private async scanFilmstrip(page: Page): Promise<FilmstripScanResult> {
    return page.evaluate(() => {
      const vw = window.innerWidth;
      const rail = document.querySelector('flow-navigation-rail');
      const vp =
        rail?.querySelector('cdk-virtual-scroll-viewport') ||
        document.querySelector(
          'flow-editor-header cdk-virtual-scroll-viewport',
        );

      if (rail) {
        const vpRect = vp ? vp.getBoundingClientRect() : null;
        const buttons = Array.from(
          rail.querySelectorAll(
            'flow-navigation-rail-thumbnail button.thumbnail-button',
          ),
        ) as HTMLElement[];

        const slotThumbs: FilmstripThumb[] = [];
        for (let i = 0; i < buttons.length; i++) {
          const b = buttons[i];
          const r = b.getBoundingClientRect();
          if (r.width <= 0 || r.height <= 0) continue;

          const label = (b.getAttribute('aria-label') || '').trim();
          const img = b.querySelector('img') as HTMLImageElement | null;
          const imgSrc = img ? img.currentSrc || img.src || '' : '';
          const hasLoadedImg = Boolean(img && img.naturalWidth > 0 && imgSrc);
          const src = imgSrc || label || `slot_${i}`;
          const isBusy = b.getAttribute('aria-busy') === 'true';
          const inViewport = vpRect
            ? r.left >= vpRect.left - 2 && r.right <= vpRect.right + 2
            : true;
          const hasActiveAttr =
            b.classList.contains('active') ||
            b.getAttribute('aria-current') === 'true' ||
            b.getAttribute('aria-selected') === 'true';

          slotThumbs.push({
            src,
            label,
            isBusy,
            hasLoadedImg,
            inViewport,
            domIndex: i,
            centerX: r.left + r.width / 2,
            centerY: r.top + r.height / 2,
            left: r.left,
            area: r.width * r.height,
            hasActiveAttr,
          });
        }

        slotThumbs.sort((a, b) => a.left - b.left);

        const container: FilmstripScanResult['container'] = vp
          ? (() => {
              const cr = vp.getBoundingClientRect();
              return {
                centerX: cr.left + cr.width / 2,
                centerY: cr.top + cr.height / 2,
                left: cr.left,
                right: cr.right,
                width: cr.width,
                scrollLeft: vp.scrollLeft,
                scrollWidth: vp.scrollWidth,
                clientWidth: vp.clientWidth,
              };
            })()
          : null;

        return { thumbs: slotThumbs, container };
      }

      // Fallback nếu không tìm thấy flow-navigation-rail
      const closestDeep = (el: Element | null, selector: string): boolean => {
        let curr: Element | null = el;
        while (curr) {
          if (curr.matches && curr.matches(selector)) return true;
          if (curr.parentElement) {
            curr = curr.parentElement;
          } else {
            const rootNode = curr.getRootNode();
            curr =
              rootNode && (rootNode as ShadowRoot).host
                ? (rootNode as ShadowRoot).host
                : null;
          }
        }
        return false;
      };

      const filmstripMinX = 180;
      const filmstripMaxX = Math.max(260, vw - 180);
      const excluded =
        '#gb, .boqOnegoogleliteOgbOneGoogleBar, flow-header-user-icon, .cdk-overlay-container';
      const thumbs: FilmstripThumb[] = [];
      let sampleThumbEl: Element | null = null;

      const imgs = Array.from(document.querySelectorAll('img'));
      for (const el of imgs) {
        if (closestDeep(el, excluded)) continue;
        const img = el as HTMLImageElement;
        const src = img.currentSrc || img.src || '';
        if (!/^(https?:|blob:|data:image\/)/i.test(src)) continue;
        const r = img.getBoundingClientRect();
        if (r.top < 0 || r.bottom > 100) continue;
        if (r.width < 12 || r.width > 90 || r.height < 12 || r.height > 90) {
          continue;
        }
        const cx = r.left + r.width / 2;
        const cy = r.top + r.height / 2;
        if (cx < filmstripMinX || cx > filmstripMaxX) continue;
        if (thumbs.some((t) => Math.hypot(t.centerX - cx, t.centerY - cy) < 14)) {
          continue;
        }
        if (!sampleThumbEl) sampleThumbEl = el;
        thumbs.push({
          src,
          hasLoadedImg: true,
          centerX: cx,
          centerY: cy,
          left: r.left,
          area: r.width * r.height,
          hasActiveAttr: false,
        });
      }
      thumbs.sort((a, b) => a.left - b.left);
      return { thumbs, container: null };
    });
  }

  private resolveActiveThumbIndex(
    thumbs: FilmstripThumb[],
    lastClickedThumbSrc: string,
  ): number {
    if (thumbs.length === 0) return -1;

    // Tầng 1: thuộc tính aria-current="true" / class="active" / aria-selected="true"
    const byAttr = thumbs.findIndex((t) => t.hasActiveAttr);
    if (byAttr >= 0) return byAttr;

    // Tầng 2: thumbnail đang active phóng to rõ rệt (30x30 vs 25x25)
    const areas = thumbs.map((t) => t.area).sort((a, b) => a - b);
    const medianArea = areas[Math.floor(areas.length / 2)] || 0;
    let maxIdx = 0;
    for (let i = 1; i < thumbs.length; i++) {
      if (thumbs[i].area > thumbs[maxIdx].area) maxIdx = i;
    }
    if (medianArea > 0 && thumbs[maxIdx].area >= medianArea * 1.12) {
      return maxIdx;
    }

    // Tầng 3: đối chiếu label hoặc src
    if (lastClickedThumbSrc) {
      const bySrc = thumbs.findIndex(
        (t) => t.label === lastClickedThumbSrc || t.src === lastClickedThumbSrc,
      );
      if (bySrc >= 0) return bySrc;
    }

    return -1;
  }

  private async scrollFilmstripContainer(
    page: Page,
    deltaX: number,
  ): Promise<{ before: number; after: number; atRightEnd: boolean }> {
    // TUYỆT ĐỐI KHÔNG dùng page.mouse.wheel với giá trị âm
    return page.evaluate((dx) => {
      const vp =
        document.querySelector(
          'flow-navigation-rail cdk-virtual-scroll-viewport',
        ) ||
        document.querySelector(
          'flow-editor-header cdk-virtual-scroll-viewport',
        );
      if (!vp) return { before: 0, after: 0, atRightEnd: true };

      const before = vp.scrollLeft;
      if (dx < 0) {
        vp.scrollLeft = 0;
      } else {
        const maxLeft = Math.max(0, vp.scrollWidth - vp.clientWidth);
        vp.scrollLeft = Math.min(maxLeft, vp.scrollLeft + dx);
      }
      vp.dispatchEvent(new Event('scroll', { bubbles: true }));
      const after = vp.scrollLeft;
      const atRightEnd = after + vp.clientWidth >= vp.scrollWidth - 4;
      return { before, after, atRightEnd };
    }, deltaX);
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
    return page.evaluate((leftVal) => {
      const vp =
        document.querySelector(
          'flow-navigation-rail cdk-virtual-scroll-viewport',
        ) ||
        document.querySelector(
          'flow-editor-header cdk-virtual-scroll-viewport',
        );
      if (!vp) {
        return { before: 0, after: 0, atLeftStart: true, atRightEnd: true };
      }
      const before = vp.scrollLeft;
      const maxLeft = Math.max(0, vp.scrollWidth - vp.clientWidth);
      vp.scrollLeft = Math.max(0, Math.min(maxLeft, leftVal));
      vp.dispatchEvent(new Event('scroll', { bubbles: true }));
      const after = vp.scrollLeft;
      return {
        before,
        after,
        atLeftStart: after <= 1,
        atRightEnd: after + vp.clientWidth >= vp.scrollWidth - 4,
      };
    }, targetLeft);
  }

  private async scrollFilmstripToRightEnd(
    page: Page,
    ctrl: TaskController,
  ): Promise<{ scrollLeft: number; scrollWidth: number; clientWidth: number }> {
    let lastRes = { scrollLeft: 0, scrollWidth: 0, clientWidth: 0 };
    let unchangedTicks = 0;

    for (let tick = 0; tick < 8; tick++) {
      await this.checkPauseOrStop(ctrl);
      const step = await page.evaluate(() => {
        const vp =
          document.querySelector(
            'flow-navigation-rail cdk-virtual-scroll-viewport',
          ) ||
          document.querySelector(
            'flow-editor-header cdk-virtual-scroll-viewport',
          );
        if (!vp) {
          return { before: 0, after: 0, scrollWidth: 0, clientWidth: 0 };
        }
        const before = vp.scrollLeft;
        vp.scrollLeft = vp.scrollWidth;
        vp.scrollBy({ left: 2000, behavior: 'instant' as ScrollBehavior });
        vp.dispatchEvent(new Event('scroll', { bubbles: true }));
        return {
          before,
          after: vp.scrollLeft,
          scrollWidth: vp.scrollWidth,
          clientWidth: vp.clientWidth,
        };
      });

      lastRes = {
        scrollLeft: step.after,
        scrollWidth: step.scrollWidth,
        clientWidth: step.clientWidth,
      };

      if (step.after <= step.before + 1) {
        unchangedTicks += 1;
        if (unchangedTicks >= 2) break;
      } else {
        unchangedTicks = 0;
      }

      await this.interruptibleSleep(ctrl, 150);
    }

    return lastRes;
  }

  private async openFilmstripSlotAndWait(
    page: Page,
    slot: FilmstripThumb,
    ctrl: TaskController,
  ): Promise<boolean> {
    if (slot.hasActiveAttr) {
      return true;
    }

    const prevId = this.extractEditId(page.url());
    const prevName = await page
      .evaluate(() => {
        const el = document.querySelector(
          'flow-navigation-header .header-title-heading',
        );
        return (el?.textContent || '').trim();
      })
      .catch(() => '');

    const clicked = await this.clickFilmstripSlot(page, slot);
    if (!clicked) return false;

    const deadline = Date.now() + 6000;
    while (Date.now() < deadline) {
      await this.checkPauseOrStop(ctrl);
      const nowUrl = page.url();
      const nowId = this.extractEditId(nowUrl);
      if (/\/edit\//i.test(nowUrl) && nowId !== prevId) {
        const nameDeadline = Date.now() + 1500;
        while (prevName && Date.now() < nameDeadline) {
          const curName = await page
            .evaluate(() => {
              const el = document.querySelector(
                'flow-navigation-header .header-title-heading',
              );
              return (el?.textContent || '').trim();
            })
            .catch(() => '');
          if (curName && curName !== prevName) break;
          await this.interruptibleSleep(ctrl, 150);
        }
        return true;
      }
      await this.interruptibleSleep(ctrl, 200);
    }

    return false;
  }

  private async clickFilmstripSlot(
    page: Page,
    slot: FilmstripThumb,
  ): Promise<boolean> {
    const clickedViaDom = await page
      .evaluate(
        (target: { label: string; left: number; domIndex: number }) => {
          const buttons = Array.from(
            document.querySelectorAll(
              'flow-navigation-rail flow-navigation-rail-thumbnail button.thumbnail-button',
            ),
          ) as HTMLElement[];
          if (buttons.length === 0) return false;

          let best: HTMLElement | null = null;
          if (target.label) {
            const byLabel = buttons.filter(
              (b) => (b.getAttribute('aria-label') || '').trim() === target.label,
            );
            if (byLabel.length === 1) {
              best = byLabel[0];
            } else if (byLabel.length > 1) {
              byLabel.sort(
                (a, b) =>
                  Math.abs(a.getBoundingClientRect().left - target.left) -
                  Math.abs(b.getBoundingClientRect().left - target.left),
              );
              best = byLabel[0];
            }
          }

          if (!best) {
            let minDist = Infinity;
            for (const b of buttons) {
              const d = Math.abs(b.getBoundingClientRect().left - target.left);
              if (d < minDist) {
                minDist = d;
                best = b;
              }
            }
            if (minDist > 16 && target.domIndex >= 0 && buttons[target.domIndex]) {
              best = buttons[target.domIndex];
            }
          }

          if (!best) return false;
          best.click();
          return true;
        },
        {
          label: slot.label || '',
          left: slot.left,
          domIndex: slot.domIndex ?? -1,
        },
      )
      .catch(() => false);

    if (clickedViaDom) return true;
    if (slot.inViewport !== false) {
      await page.mouse
        .click(slot.centerX, slot.centerY)
        .catch(() => undefined);
      return true;
    }
    return false;
  }

  private async rewindFilmstripToStart(
    page: Page,
    startFromFirst: boolean,
    task: 'task1' | 'task2',
    ctrl: TaskController,
  ): Promise<string> {
    const initial = await this.scanFilmstrip(page);
    this.addLog(
      task,
      'info',
      `🎞️ Đang thấy ${initial.thumbs.length} ô slots trên dải Filmstrip (tổng chiều rộng cuộn: ${initial.container?.scrollWidth ?? 0}px)`,
    );

    if (!startFromFirst || initial.thumbs.length === 0) {
      const activeIdx = this.resolveActiveThumbIndex(initial.thumbs, '');
      const act = activeIdx >= 0 ? initial.thumbs[activeIdx] : undefined;
      return act ? act.label || act.src : '';
    }

    for (let s = 0; s < 4; s++) {
      await this.checkPauseOrStop(ctrl);
      const res = await this.scrollFilmstripContainer(page, -3000);
      await this.interruptibleSleep(ctrl, 300);
      if (res.after <= 1) break;
    }
    await this.interruptibleSleep(ctrl, 400);

    const atStart = await this.scanFilmstrip(page);
    if (atStart.thumbs.length === 0) return '';

    const activeIdx = this.resolveActiveThumbIndex(atStart.thumbs, '');
    if (activeIdx === 0) {
      return atStart.thumbs[0].label || atStart.thumbs[0].src;
    }

    const first = atStart.thumbs[0];
    const currentId = this.extractEditId(page.url());
    await this.clickFilmstripSlot(page, first);

    const deadline = Date.now() + 4000;
    while (Date.now() < deadline) {
      await this.checkPauseOrStop(ctrl);
      if (!/\/edit\//i.test(page.url())) {
        break;
      }
      if (this.extractEditId(page.url()) !== currentId) {
        await this.interruptibleSleep(ctrl, 500);
        break;
      }
      await this.interruptibleSleep(ctrl, 200);
    }
    return first.label || first.src;
  }

  private async advanceToNextFilmstripImage(
    page: Page,
    visitedEditIds: Set<string>,
    visitedThumbSrcs: Set<string>,
    lastClickedThumbSrc: string,
    ctrl: TaskController,
  ): Promise<{ moved: boolean; clickedSrc: string }> {
    const prevName = await page
      .evaluate(() => {
        const el = document.querySelector(
          'flow-navigation-header .header-title-heading',
        );
        return (el?.textContent || '').trim();
      })
      .catch(() => '');
    const currentId = this.extractEditId(page.url());

    const waitForNewEditId = async (timeoutMs: number): Promise<boolean> => {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        await this.checkPauseOrStop(ctrl);
        const nowUrl = page.url();
        const nowId = this.extractEditId(nowUrl);
        if (
          /\/edit\//i.test(nowUrl) &&
          nowId !== currentId &&
          !visitedEditIds.has(nowId)
        ) {
          // Chờ tên file góc trên trái cập nhật (tối đa 1500ms)
          const nameDeadline = Date.now() + 1500;
          while (prevName && Date.now() < nameDeadline) {
            const curName = await page
              .evaluate(() => {
                const el = document.querySelector(
                  'flow-navigation-header .header-title-heading',
                );
                return (el?.textContent || '').trim();
              })
              .catch(() => '');
            if (curName && curName !== prevName) break;
            await this.interruptibleSleep(ctrl, 150);
          }
          return true;
        }
        await this.interruptibleSleep(ctrl, 200);
      }
      return false;
    };

    const pickNextCandidate = (
      thumbs: FilmstripThumb[],
      actIdx: number,
    ): FilmstripThumb | null => {
      if (actIdx >= 0 && actIdx + 1 < thumbs.length) {
        return thumbs[actIdx + 1];
      }
      const unvisitedRight = thumbs.find(
        (t, i) =>
          i > actIdx &&
          (t.label || t.src) &&
          !visitedThumbSrcs.has(t.label || t.src),
      );
      return unvisitedRight || null;
    };

    let scan = await this.scanFilmstrip(page);
    if (scan.thumbs.length > 0) {
      let activeIdx = this.resolveActiveThumbIndex(
        scan.thumbs,
        lastClickedThumbSrc,
      );

      // Cuộn cuốn chiếu giữ ô active ở vùng giữa dải Filmstrip để vượt mượt Virtual Scroll 119+ ảnh
      const vp = scan.container;
      const pastCenterByIndex =
        activeIdx >= 0 && activeIdx >= Math.floor(scan.thumbs.length * 0.55);
      const pastCenterByCoord =
        activeIdx >= 0 &&
        vp &&
        vp.left !== undefined &&
        vp.width !== undefined &&
        vp.width > 0 &&
        scan.thumbs[activeIdx].centerX > vp.left + vp.width * 0.55;
      const atRightEnd =
        !!vp &&
        vp.scrollWidth > 0 &&
        vp.scrollLeft + vp.clientWidth >= vp.scrollWidth - 4;

      if ((pastCenterByIndex || pastCenterByCoord) && !atRightEnd) {
        await this.scrollFilmstripContainer(page, 120);
        await this.interruptibleSleep(ctrl, 400);
        scan = await this.scanFilmstrip(page);
        activeIdx = this.resolveActiveThumbIndex(
          scan.thumbs,
          lastClickedThumbSrc,
        );
      }

      let candidate = pickNextCandidate(scan.thumbs, activeIdx);
      if (candidate) {
        if (
          scan.container?.right !== undefined &&
          candidate.left + 25 > scan.container.right
        ) {
          await this.scrollFilmstripContainer(page, 120);
          await this.interruptibleSleep(ctrl, 350);
          scan = await this.scanFilmstrip(page);
          activeIdx = this.resolveActiveThumbIndex(
            scan.thumbs,
            lastClickedThumbSrc,
          );
          candidate = pickNextCandidate(scan.thumbs, activeIdx) || candidate;
        }

        await this.clickFilmstripSlot(page, candidate);
        if (await waitForNewEditId(6000)) {
          return {
            moved: true,
            clickedSrc: candidate.label || candidate.src,
          };
        }
      }

      // Chỉ kết thúc khi ĐỒNG THỜI activeIndex ở cuối mảng VÀ scrollLeft kịch phải 2 lần liên tiếp
      let consecutiveStuckAtEnd = 0;
      for (let retry = 0; retry < 4; retry++) {
        await this.checkPauseOrStop(ctrl);
        const scrollState = await this.scrollFilmstripContainer(page, 150);
        await this.interruptibleSleep(ctrl, 400);

        scan = await this.scanFilmstrip(page);
        activeIdx = this.resolveActiveThumbIndex(
          scan.thumbs,
          lastClickedThumbSrc,
        );
        candidate = pickNextCandidate(scan.thumbs, activeIdx);

        if (candidate) {
          await this.clickFilmstripSlot(page, candidate);
          if (await waitForNewEditId(4500)) {
            return {
              moved: true,
              clickedSrc: candidate.label || candidate.src,
            };
          }
        }

        if (
          activeIdx >= 0 &&
          activeIdx === scan.thumbs.length - 1 &&
          scrollState.after === scrollState.before &&
          scrollState.atRightEnd &&
          !candidate
        ) {
          consecutiveStuckAtEnd += 1;
          if (consecutiveStuckAtEnd >= 2) {
            break;
          }
        } else {
          consecutiveStuckAtEnd = 0;
        }
      }
    }

    // Fallback 1: Click JS trực tiếp nút arrow_right trên flow-navigation-rail (vì rail-container chặn pointer Playwright)
    const clickedNextRailBtn = await page
      .evaluate(() => {
        const rail = document.querySelector('flow-navigation-rail');
        if (!rail) return false;
        const btns = Array.from(
          rail.querySelectorAll('button, [role="button"]'),
        ) as HTMLElement[];
        const nextBtn = btns.find((b) => {
          const icons = Array.from(b.querySelectorAll('mat-icon'))
            .map((m) => (m.textContent || '').trim().toLowerCase())
            .join(' ');
          const aria = (b.getAttribute('aria-label') || '').toLowerCase();
          return (
            icons.includes('arrow_right') || /tiếp theo|next/i.test(aria)
          );
        });
        if (
          nextBtn &&
          !(nextBtn as HTMLButtonElement).disabled &&
          nextBtn.getAttribute('aria-disabled') !== 'true'
        ) {
          nextBtn.click();
          return true;
        }
        return false;
      })
      .catch(() => false);

    if (clickedNextRailBtn && (await waitForNewEditId(3500))) {
      return { moved: true, clickedSrc: '' };
    }

    // Fallback 2: Blur input rồi nhấn ArrowRight
    await page
      .evaluate(() => {
        (document.activeElement as HTMLElement | null)?.blur?.();
      })
      .catch(() => undefined);
    await page.keyboard.press('ArrowRight').catch(() => undefined);

    if (await waitForNewEditId(1800)) {
      return { moved: true, clickedSrc: '' };
    }

    return { moved: false, clickedSrc: '' };
  }

  private async hasFlowErrorSnackbar(page: Page): Promise<string | null> {
    const snackbar = page
      .locator('.flow-snackbar-panel, mat-snack-bar-container, [role="alert"]')
      .first();
    if (await snackbar.isVisible().catch(() => false)) {
      const txt = (await snackbar.innerText().catch(() => '')).trim();
      if (
        /lỗi|quá tải|thử lại|tải lại|không thể|error|failed|too many|busy|retry|overload|limit|rate/i.test(
          txt,
        )
      ) {
        return txt || 'Google Flow báo quá tải/lỗi';
      }
    }
    return null;
  }

  private async dismissFlowSnackbarViaJs(
    page: Page,
    ctrl: TaskController,
  ): Promise<boolean> {
    const dismissed = await page
      .evaluate(() => {
        const snackbars = Array.from(
          document.querySelectorAll(
            '.flow-snackbar-panel, mat-snack-bar-container',
          ),
        );
        let didClick = false;
        for (const sb of snackbars) {
          const el = sb as HTMLElement;
          const st = window.getComputedStyle(el);
          const rect = el.getBoundingClientRect();
          if (
            st.display === 'none' ||
            st.visibility === 'hidden' ||
            rect.width <= 0 ||
            rect.height <= 0
          ) {
            continue;
          }
          const buttons = Array.from(
            el.querySelectorAll('button, [role="button"]'),
          ) as HTMLElement[];
          if (buttons.length === 0) continue;

          const byTextOrAria = buttons.find((b) => {
            const txt = (b.innerText || b.textContent || '').trim();
            const aria = (b.getAttribute('aria-label') || '').trim();
            return /Đóng|Close|Dismiss/i.test(`${txt} ${aria}`);
          });
          const byCloseIcon = buttons.find((b) => {
            const icons = Array.from(b.querySelectorAll('mat-icon'))
              .map((m) => (m.textContent || '').trim().toLowerCase())
              .join(' ');
            return /\bclose\b/i.test(icons);
          });
          const targetBtn =
            byTextOrAria || byCloseIcon || buttons[buttons.length - 1];
          if (targetBtn) {
            targetBtn.click();
            didClick = true;
          }
        }
        return didClick;
      })
      .catch(() => false);

    if (dismissed) {
      await this.interruptibleSleep(ctrl, 250);
    }
    return dismissed;
  }

  private async readFlowSnackbarState(
    page: Page,
  ): Promise<{ text: string; hasErrorIcon: boolean; hasSpinner: boolean }> {
    return page
      .evaluate(() => {
        const nodes = Array.from(
          document.querySelectorAll(
            '.flow-snackbar-panel, mat-snack-bar-container, [role="status"], [role="alert"]',
          ),
        );
        const parts: string[] = [];
        let hasErrorIcon = false;
        let hasSpinner = false;

        for (const node of nodes) {
          const el = node as HTMLElement;
          const style = window.getComputedStyle(el);
          const rect = el.getBoundingClientRect();
          if (
            style.display === 'none' ||
            style.visibility === 'hidden' ||
            parseFloat(style.opacity || '1') === 0 ||
            rect.width <= 0 ||
            rect.height <= 0
          ) {
            continue;
          }

          const txt = (el.innerText || el.textContent || '')
            .replace(/\s+/g, ' ')
            .trim();
          if (txt && !parts.includes(txt)) {
            parts.push(txt);
          }

          if (
            el.matches(
              '.flow-snackbar-panel, mat-snack-bar-container, [role="alert"]',
            )
          ) {
            const cls = (el.className || '').toString().toLowerCase();
            if (cls.includes('error')) {
              hasErrorIcon = true;
            }
            const spinners = Array.from(
              el.querySelectorAll(
                'mat-spinner, mat-progress-spinner, [role="progressbar"], .mdc-circular-progress, .mat-mdc-progress-spinner',
              ),
            );
            for (const sp of spinners) {
              const spSt = window.getComputedStyle(sp);
              const spRect = sp.getBoundingClientRect();
              if (
                spSt.display !== 'none' &&
                spSt.visibility !== 'hidden' &&
                spRect.width > 0 &&
                spRect.height > 0
              ) {
                hasSpinner = true;
              }
            }
            const icons = Array.from(el.querySelectorAll('mat-icon, svg'));
            for (const ic of icons) {
              const icTxt = (ic.textContent || '').trim().toLowerCase();
              const icCls = (ic.getAttribute('class') || '').toLowerCase();
              const icColor = window.getComputedStyle(ic).color || '';
              const rgb = icColor.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/i);
              const isRed =
                !!rgb &&
                Number(rgb[1]) > 180 &&
                Number(rgb[2]) < 110 &&
                Number(rgb[3]) < 110;
              if (
                /^(error|error_outline|report|warning)$/i.test(icTxt) ||
                icCls.includes('error') ||
                isRed
              ) {
                hasErrorIcon = true;
              }
            }
          }
        }

        return { text: parts.join(' | '), hasErrorIcon, hasSpinner };
      })
      .catch(() => ({ text: '', hasErrorIcon: false, hasSpinner: false }));
  }

  private async waitForEditorHeaderReady(
    page: Page,
    ctrl: TaskController,
    timeoutMs = 10000,
  ): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      await this.checkPauseOrStop(ctrl);
      const headerVisible = await page
        .locator('flow-editor-header')
        .first()
        .isVisible()
        .catch(() => false);
      const btn = await this.findEditorDownloadButton(page);
      if (btn && (headerVisible || (await btn.isVisible().catch(() => false)))) {
        return true;
      }
      await this.interruptibleSleep(ctrl, 300);
    }
    return false;
  }

  private async waitForEditorImageReady(
    page: Page,
    prevImageName: string,
    ctrl: TaskController,
    timeoutMs = 3000,
  ): Promise<EditorImageInfo> {
    const deadline = Date.now() + timeoutMs;
    let info = await this.readEditorImageInfo(page);

    while (Date.now() < deadline) {
      await this.checkPauseOrStop(ctrl);
      info = await this.readEditorImageInfo(page);
      const downloadBtn = await this.findEditorDownloadButton(page);
      const cleanName = (info.imageName || '').trim();
      const hasRealName =
        !!cleanName &&
        cleanName !== 'Ảnh hiện tại' &&
        cleanName !== 'flow_image';
      const nameChanged = !prevImageName || cleanName !== prevImageName;

      if (hasRealName && nameChanged && downloadBtn) {
        break;
      }
      await this.interruptibleSleep(ctrl, 250);
    }

    return info;
  }

  // ==================== CÔNG VIỆC 1: AUTO PROMPT (STRICT /edit/ + FILMSTRIP) ====================

  private async isInEditorView(page: Page): Promise<boolean> {
    if (!/\/edit\//i.test(page.url())) return false;
    return page
      .locator('flow-editor-header')
      .first()
      .isVisible()
      .catch(() => false);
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
    const warnMsg = `⚠️ Phát hiện trang thoát khỏi /edit/... (${currentUrl}), đang tự động quay lại trình chỉnh sửa...`;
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
    if (!(await this.isInEditorView(page))) {
      return null;
    }

    const inputSelector =
      'div.ProseMirror[contenteditable="true"], [role="textbox"][contenteditable="true"], textarea';

    // CHỈ dùng CSS selector chuẩn + lọc JS thuần bên trong evaluate (tránh tuyệt đối khung "Chào..." / "Mô tả mục tiêu")
    const targetIdx = await page
      .evaluate((sel) => {
        const inputs = Array.from(document.querySelectorAll(sel));
        const excludedRe = /Chào\s+|Mô tả mục tiêu|What are we making/i;
        const editorRe =
          /Bạn muốn thay đổi điều gì|What would you like to change|Describe changes|Describe/i;

        let fallbackIdx = -1;

        for (let i = 0; i < inputs.length; i++) {
          const el = inputs[i] as HTMLElement;
          if (el.closest('.cdk-overlay-container')) continue;
          const st = window.getComputedStyle(el);
          const r = el.getBoundingClientRect();
          if (
            st.display === 'none' ||
            st.visibility === 'hidden' ||
            r.width < 60 ||
            r.height < 16
          ) {
            continue;
          }

          const placeholder = (
            el.getAttribute('placeholder') ||
            el.getAttribute('aria-label') ||
            el.getAttribute('data-placeholder') ||
            ''
          ).trim();

          let hasExcludedAncestor = excludedRe.test(placeholder);
          let hasEditorHint =
            editorRe.test(placeholder) || el.classList.contains('ProseMirror');
          let parent: HTMLElement | null = el.parentElement;
          for (let d = 0; d < 6 && parent; d++) {
            const pTxt = (parent.innerText || parent.textContent || '').trim();
            if (excludedRe.test(pTxt)) {
              hasExcludedAncestor = true;
              break;
            }
            if (!hasEditorHint && editorRe.test(pTxt)) {
              hasEditorHint = true;
            }
            parent = parent.parentElement;
          }

          if (hasExcludedAncestor) continue;
          if (hasEditorHint) return i;
          if (fallbackIdx < 0) fallbackIdx = i;
        }

        return fallbackIdx;
      }, inputSelector)
      .catch(() => -1);

    if (targetIdx < 0) {
      return null;
    }
    return page.locator(inputSelector).nth(targetIdx);
  }

  private async findEditorSendButton(page: Page): Promise<Locator | null> {
    const btnIdx = await page
      .evaluate(() => {
        const excludedRe = /Chào\s+|Mô tả mục tiêu|What are we making/i;
        const forbiddenCropRe = /\b(cắt|crop|huỷ|hủy|cancel)\b/i;
        const vh = window.innerHeight;
        const btns = Array.from(
          document.querySelectorAll('button, [role="button"]'),
        );

        let pillRight = 0;
        let pillCy = 0;
        for (const el of btns) {
          const b = el as HTMLElement;
          if (b.closest('.cdk-overlay-container, flow-editor-header')) continue;
          const r = b.getBoundingClientRect();
          if (r.width <= 0 || r.height <= 0) continue;
          const txt = (b.innerText || b.textContent || '').trim();
          if (/Nano Banana|Imagen/i.test(txt)) {
            pillRight = Math.max(pillRight, r.right);
            pillCy = r.top + r.height / 2;
          }
        }

        let arrowFallback = -1;
        let rightOfPillFallback = -1;
        let maxRightX = 0;

        for (let i = 0; i < btns.length; i++) {
          const b = btns[i] as HTMLElement;
          if (b.closest('.cdk-overlay-container, flow-editor-header')) continue;
          const st = window.getComputedStyle(b);
          const r = b.getBoundingClientRect();
          if (
            st.display === 'none' ||
            st.visibility === 'hidden' ||
            r.width <= 0 ||
            r.height <= 0 ||
            r.top < vh * 0.4
          ) {
            continue;
          }
          if (
            (b as HTMLButtonElement).disabled ||
            b.getAttribute('aria-disabled') === 'true'
          ) {
            continue;
          }

          const btnTxt = (b.innerText || b.textContent || '').trim();
          const aria = (b.getAttribute('aria-label') || '').toLowerCase();
          const tooltip = (b.getAttribute('mattooltip') || '').toLowerCase();
          const iconTxt = Array.from(b.querySelectorAll('mat-icon'))
            .map((m) => (m.textContent || '').trim().toLowerCase())
            .join(' ');

          // CẤM TUYỆT ĐỐI click nhầm nút Cắt / Crop / Huỷ / Close
          if (
            forbiddenCropRe.test(`${btnTxt} ${aria} ${tooltip}`) ||
            /\b(crop|close)\b/.test(iconTxt)
          ) {
            continue;
          }

          let excluded = false;
          let parent: HTMLElement | null = b.parentElement;
          for (let d = 0; d < 6 && parent; d++) {
            const pTxt = (parent.innerText || parent.textContent || '').trim();
            if (excludedRe.test(pTxt)) {
              excluded = true;
              break;
            }
            parent = parent.parentElement;
          }
          if (excluded) continue;

          if (
            b.closest('flow-generate-icon-button') ||
            (b.closest('flow-edit-image-prompt-box') &&
              /\b(arrow_forward|arrow_upward|send)\b/.test(iconTxt))
          ) {
            return i;
          }

          if (/\b(arrow_forward|arrow_upward|send)\b/.test(iconTxt)) {
            arrowFallback = i;
          }
          if (
            b.closest('flow-edit-image-prompt-box') &&
            /gửi|send|tạo|generate/i.test(`${aria} ${tooltip}`)
          ) {
            return i;
          }

          const cy = r.top + r.height / 2;
          if (
            pillRight > 0 &&
            r.left >= pillRight - 5 &&
            Math.abs(cy - pillCy) < 42 &&
            r.right > maxRightX
          ) {
            maxRightX = r.right;
            rightOfPillFallback = i;
          }
        }

        return arrowFallback >= 0 ? arrowFallback : rightOfPillFallback;
      })
      .catch(() => -1);

    if (btnIdx < 0) return null;
    return page.locator('button, [role="button"]').nth(btnIdx);
  }

  private async findComposerModelPill(
    page: Page,
  ): Promise<{ idx: number; text: string }> {
    return page
      .evaluate(() => {
        const excludedRe = /Chào\s+|Mô tả mục tiêu|What are we making/i;
        const btns = Array.from(
          document.querySelectorAll('button, [role="button"]'),
        );
        for (let i = 0; i < btns.length; i++) {
          const b = btns[i] as HTMLElement;
          if (b.closest('.cdk-overlay-container, flow-editor-header')) {
            continue;
          }
          const r = b.getBoundingClientRect();
          if (r.width <= 0 || r.height <= 0) continue;
          const txt = (b.innerText || b.textContent || '').trim();
          if (!/Nano Banana|Imagen/i.test(txt)) continue;

          let excluded = false;
          let parent: HTMLElement | null = b.parentElement;
          for (let d = 0; d < 6 && parent; d++) {
            const pTxt = (parent.innerText || parent.textContent || '').trim();
            if (excludedRe.test(pTxt)) {
              excluded = true;
              break;
            }
            parent = parent.parentElement;
          }
          if (!excluded) return { idx: i, text: txt };
        }
        return { idx: -1, text: '' };
      })
      .catch(() => ({ idx: -1, text: '' }));
  }

  private async safeSleep(
    ctrl: TaskController | undefined,
    ms: number,
  ): Promise<void> {
    if (ctrl) {
      await this.interruptibleSleep(ctrl, ms);
    } else {
      await new Promise((r) => setTimeout(r, ms));
    }
  }

  private async physicalClickAt(
    page: Page,
    x: number,
    y: number,
  ): Promise<void> {
    await this.keepAwake?.pauseJiggleFor(3500);
    await page.mouse.click(Math.round(x), Math.round(y), {
      button: 'left',
      delay: 45,
    });
  }

  /**
   * Geometrically inspects the 3 nested layers of Google Flow `/edit/...` settings UI:
   * - Layer 0: `mainPill` at the bottom composer bar (next to prompt input & send button `→`)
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
    return page
      .evaluate(() => {
        const vw = window.innerWidth || 1280;
        const vh = window.innerHeight || 720;
        const excludedHeaderRe = /Chào\s+|Mô tả mục tiêu|What are we making/i;
        const modelNameRe = /Nano\s*Banana|Imagen/i;
        const creditRe = /tín dụng|credits?/i;
        const ratioHintRe =
          /gốc|original|\d{1,2}:\d{1,2}|màn hình rộng|widescreen|toàn cảnh|điện ảnh|chân dung|vuông|biểu ngữ|tin bài|áp phích/i;

        const norm = (s: string) =>
          String(s || '')
            .replace(/[\u{1F300}-\u{1FAFF}\u2600-\u27BF]/gu, ' ')
            .replace(
              /\b(keyboard_arrow_down|arrow_drop_down|arrow_drop_up|expand_more|expand_less|check|crop|aspect_ratio|photo_size_select_large|crop_landscape|crop_portrait|crop_square)\b/gi,
              ' ',
            )
            .replace(/[▼▾▲▴✓✔]/g, ' ')
            .replace(/\s+/g, ' ')
            .trim();

        const isVisible = (el: Element): boolean => {
          const st = window.getComputedStyle(el);
          if (
            st.display === 'none' ||
            st.visibility === 'hidden' ||
            parseFloat(st.opacity || '1') === 0
          ) {
            return false;
          }
          const r = el.getBoundingClientRect();
          return (
            r.width > 0 &&
            r.height > 0 &&
            r.bottom > 0 &&
            r.right > 0 &&
            r.left < vw &&
            r.top < vh
          );
        };

        const toRectObj = (r: DOMRect, el: HTMLElement) => ({
          cx: r.left + r.width / 2,
          cy: r.top + r.height / 2,
          left: r.left,
          top: r.top,
          right: r.right,
          bottom: r.bottom,
          text: norm(el.innerText || el.textContent || ''),
        });

        // 1. Locate bottom prompt textarea/contenteditable
        let promptBox: {
          left: number;
          top: number;
          width: number;
          height: number;
        } | null = null;
        const inputEls = Array.from(
          document.querySelectorAll(
            'flow-edit-image-prompt-box textarea, flow-edit-image-prompt-box [contenteditable="true"], textarea, [contenteditable="true"], input[type="text"], input:not([type])',
          ),
        ) as HTMLElement[];
        let bestInputScore = -Infinity;
        for (const el of inputEls) {
          if (!isVisible(el)) continue;
          if (el.closest('flow-editor-header, flow-navigation-rail')) continue;
          const r = el.getBoundingClientRect();
          if (r.top < vh * 0.4 || r.width < 120) continue;
          const hint = `${el.getAttribute('placeholder') || ''} ${el.getAttribute('aria-label') || ''} ${el.innerText || ''}`;
          let score = r.top + Math.min(r.width, 600) * 0.1;
          if (/thay đổi điều gì|what would you like/i.test(hint)) score += 500;
          if (el.closest('flow-edit-image-prompt-box')) score += 300;
          if (score > bestInputScore) {
            bestInputScore = score;
            promptBox = {
              left: r.left,
              top: r.top,
              width: r.width,
              height: r.height,
            };
          }
        }

        // 2. Locate send arrow button near bottom composer
        let sendBox: {
          left: number;
          top: number;
          width: number;
          height: number;
        } | null = null;
        const allBtns = Array.from(
          document.querySelectorAll('button, [role="button"]'),
        ) as HTMLElement[];
        for (const b of allBtns) {
          if (!isVisible(b)) continue;
          if (b.closest('.cdk-overlay-container, flow-editor-header')) continue;
          const r = b.getBoundingClientRect();
          if (r.top < vh * 0.45) continue;
          const iconTxt = Array.from(b.querySelectorAll('mat-icon'))
            .map((m) => (m.textContent || '').trim().toLowerCase())
            .join(' ');
          if (
            b.closest('flow-generate-icon-button') ||
            (b.closest('flow-edit-image-prompt-box') &&
              /\b(arrow_forward|arrow_upward|send)\b/.test(iconTxt))
          ) {
            sendBox = {
              left: r.left,
              top: r.top,
              width: r.width,
              height: r.height,
            };
            break;
          }
        }

        // 3. Locate Layer 0: Bottom composer Model Pill (`mainPill`)
        let mainPill: ReturnType<typeof toRectObj> | null = null;
        let bestPillScore = -Infinity;
        for (const el of allBtns) {
          if (!isVisible(el)) continue;
          if (el.closest('flow-editor-header, flow-navigation-rail')) continue;
          if (
            el.closest(
              '[role="listbox"], [role="menu"], [role="option"], [role="menuitem"], mat-option',
            )
          ) {
            continue;
          }
          const r = el.getBoundingClientRect();
          if (r.width < 70 || r.width > 380 || r.height < 24 || r.height > 74) {
            continue;
          }
          if (r.top < vh * 0.35) continue;
          const txt = norm(el.innerText || el.textContent || '');
          if (!modelNameRe.test(txt) || creditRe.test(txt)) continue;

          let excluded = false;
          let p: HTMLElement | null = el.parentElement;
          for (let d = 0; d < 6 && p; d++) {
            if (excludedHeaderRe.test(p.innerText || p.textContent || '')) {
              excluded = true;
              break;
            }
            p = p.parentElement;
          }
          if (excluded) continue;

          let score = r.top * 2;
          if (el.closest('flow-edit-image-prompt-box')) score += 400;
          if (
            el.closest(
              '[role="dialog"], .flow-model-picker-panel, [data-radix-popper-content-wrapper]',
            )
          ) {
            score -= 600;
          }
          const refTop = sendBox?.top ?? promptBox?.top;
          if (refTop !== undefined && Math.abs(r.top - refTop) < 90) {
            score += 350;
          }
          if (sendBox && r.right <= sendBox.left + 20) {
            score += 100;
          }
          if (score > bestPillScore) {
            bestPillScore = score;
            mainPill = toRectObj(r, el);
          }
        }

        if (!mainPill) {
          return {
            promptBox,
            sendBox,
            mainPill: null,
            level1Open: false,
            level1Box: null,
            ratioTrigger: null,
            modelTrigger: null,
            level2Open: false,
          };
        }

        // 4. Collect trigger candidates sitting strictly ABOVE mainPill (potential Level 1 triggers)
        const triggerNodes = Array.from(
          document.querySelectorAll(
            'button, [role="button"], [role="combobox"], mat-select, [aria-haspopup]',
          ),
        ) as HTMLElement[];
        const candidatesAbove: Array<{
          el: HTMLElement;
          rect: DOMRect;
          info: ReturnType<typeof toRectObj>;
        }> = [];
        const seenTrigger = new Set<HTMLElement>();

        for (const el of triggerNodes) {
          if (seenTrigger.has(el)) continue;
          seenTrigger.add(el);
          if (!isVisible(el)) continue;
          if (el.closest('flow-editor-header, flow-navigation-rail')) continue;
          if (
            el.matches(
              '[role="option"], [role="menuitem"], [role="menuitemradio"], [role="radio"], mat-option',
            ) ||
            el.closest('[role="listbox"], [role="menu"]')
          ) {
            continue;
          }
          const r = el.getBoundingClientRect();
          if (r.top < 75) continue;
          if (r.bottom > mainPill.top + 18 || r.top >= mainPill.top - 22) {
            continue;
          }
          if (r.width < 95 || r.width > 480 || r.height < 24 || r.height > 76) {
            continue;
          }
          const cx = r.left + r.width / 2;
          if (Math.abs(cx - mainPill.cx) > 540) continue;
          const info = toRectObj(r, el);
          if (!info.text || creditRe.test(info.text)) continue;
          candidatesAbove.push({ el, rect: r, info });
        }

        // 5. Identify Layer 1 Settings Popover above `mainPill`
        let level1ContainerEl: HTMLElement | null = null;
        let level1Box: {
          left: number;
          top: number;
          right: number;
          bottom: number;
        } | null = null;
        let bestContainerScore = -Infinity;

        const panelEls = Array.from(
          document.querySelectorAll(
            '.cdk-overlay-container .flow-model-picker-panel, .cdk-overlay-container .cdk-overlay-pane, [data-radix-popper-content-wrapper], [role="dialog"], div, section',
          ),
        ) as HTMLElement[];

        for (const el of panelEls) {
          if (!isVisible(el)) continue;
          if (el.closest('flow-editor-header, flow-navigation-rail')) continue;
          const r = el.getBoundingClientRect();
          if (r.width < 150 || r.width > 560 || r.height < 85 || r.height > 460) {
            continue;
          }
          if (r.bottom > mainPill.top + 40 || r.top >= mainPill.top - 60) {
            continue;
          }
          if (r.bottom < mainPill.top - 160) continue;

          const txt = norm(el.innerText || el.textContent || '');
          const hasCredit = creditRe.test(txt);
          const insideTriggers = candidatesAbove.filter((c) => el.contains(c.el));
          const hasModelTrig = insideTriggers.some((c) =>
            modelNameRe.test(c.info.text),
          );
          const hasUpperNonModelTrig = insideTriggers.some(
            (c) => !modelNameRe.test(c.info.text),
          );

          if (
            (!hasCredit && !(hasModelTrig && hasUpperNonModelTrig)) ||
            (!hasModelTrig && !hasCredit)
          ) {
            continue;
          }

          const area = r.width * r.height;
          let score = 10_000_000 - area;
          if (hasCredit) score += 2_000_000;
          if (hasModelTrig && hasUpperNonModelTrig) score += 2_000_000;
          if (score > bestContainerScore) {
            bestContainerScore = score;
            level1ContainerEl = el;
            level1Box = {
              left: r.left,
              top: r.top,
              right: r.right,
              bottom: r.bottom,
            };
          }
        }

        // Fallback container detection: vertically stacked pair of dropdown triggers above mainPill
        let stackedPair: {
          upper: (typeof candidatesAbove)[number];
          lower: (typeof candidatesAbove)[number];
        } | null = null;
        const modelCands = candidatesAbove
          .filter((c) => modelNameRe.test(c.info.text))
          .sort((a, b) => b.rect.top - a.rect.top);

        for (const mCand of modelCands) {
          const upperCands = candidatesAbove
            .filter(
              (c) =>
                !modelNameRe.test(c.info.text) &&
                c.rect.top < mCand.rect.top - 4 &&
                mCand.rect.top - c.rect.bottom <= 52 &&
                Math.min(c.rect.right, mCand.rect.right) -
                  Math.max(c.rect.left, mCand.rect.left) >=
                  60,
            )
            .sort((a, b) => b.rect.top - a.rect.top);
          if (upperCands.length > 0) {
            stackedPair = { upper: upperCands[0], lower: mCand };
            break;
          }
        }

        let modelTrigger: ReturnType<typeof toRectObj> | null = null;
        let ratioTrigger: ReturnType<typeof toRectObj> | null = null;

        if (level1ContainerEl) {
          const inner = candidatesAbove.filter((c) =>
            level1ContainerEl!.contains(c.el),
          );
          const mInside = inner
            .filter((c) => modelNameRe.test(c.info.text))
            .sort((a, b) => b.rect.top - a.rect.top)[0];
          if (mInside) {
            modelTrigger = mInside.info;
            const rInside = inner
              .filter(
                (c) =>
                  !modelNameRe.test(c.info.text) &&
                  c.rect.top < mInside.rect.top - 4 &&
                  c.rect.bottom <= mInside.rect.top + 18,
              )
              .sort((a, b) => b.rect.top - a.rect.top)[0];
            if (rInside) {
              ratioTrigger = rInside.info;
            }
          } else {
            const rOnly = inner
              .filter((c) => ratioHintRe.test(c.info.text))
              .sort((a, b) => a.rect.top - b.rect.top)[0];
            if (rOnly) ratioTrigger = rOnly.info;
          }
        }

        if ((!modelTrigger || !ratioTrigger) && stackedPair) {
          modelTrigger = stackedPair.lower.info;
          ratioTrigger = stackedPair.upper.info;
          if (!level1Box) {
            level1Box = {
              left: Math.min(ratioTrigger.left, modelTrigger.left) - 12,
              top: ratioTrigger.top - 12,
              right: Math.max(ratioTrigger.right, modelTrigger.right) + 12,
              bottom: modelTrigger.bottom + 42,
            };
          }
        }

        const level1Open = Boolean(level1Box && (modelTrigger || ratioTrigger));

        // 6. Detect whether any Layer 2 floating menu/listbox is currently open above triggers
        let level2Open = false;
        const refTriggerTop = Math.max(
          ratioTrigger?.top ?? 0,
          modelTrigger?.top ?? 0,
          mainPill.top - 80,
        );
        const level2Containers = Array.from(
          document.querySelectorAll(
            '[role="listbox"], [role="menu"], .flow-select-panel, [data-radix-popper-content-wrapper]',
          ),
        ) as HTMLElement[];
        for (const el of level2Containers) {
          if (!isVisible(el)) continue;
          if (level1ContainerEl && el === level1ContainerEl) continue;
          const r = el.getBoundingClientRect();
          if (r.top < refTriggerTop && r.bottom <= mainPill.top + 20) {
            const optCount = el.querySelectorAll(
              '[role="option"], [role="menuitem"], [role="menuitemradio"], [role="radio"], mat-option, button, li',
            ).length;
            if (optCount >= 2) {
              level2Open = true;
              break;
            }
          }
        }

        return {
          promptBox,
          sendBox,
          mainPill,
          level1Open,
          level1Box,
          ratioTrigger,
          modelTrigger,
          level2Open,
        };
      })
      .catch(() => ({
        promptBox: null,
        sendBox: null,
        mainPill: null,
        level1Open: false,
        level1Box: null,
        ratioTrigger: null,
        modelTrigger: null,
        level2Open: false,
      }));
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
    return page
      .evaluate(
        ({ kind, targetValue, triggerTop, triggerBottom, mainPillTop, level1Box }) => {
          const vw = window.innerWidth || 1280;
          const vh = window.innerHeight || 720;
          const creditRe = /tín dụng|credits?/i;
          const modelNameRe = /Nano\s*Banana|Imagen/i;

          const norm = (s: string) =>
            String(s || '')
              .replace(/[\u{1F300}-\u{1FAFF}\u2600-\u27BF]/gu, ' ')
              .replace(
                /\b(keyboard_arrow_down|arrow_drop_down|arrow_drop_up|expand_more|expand_less|check|crop|aspect_ratio|photo_size_select_large|crop_landscape|crop_portrait|crop_square)\b/gi,
                ' ',
              )
              .replace(/[▼▾▲▴✓✔]/g, ' ')
              .replace(/\s+/g, ' ')
              .trim();

          const isVisible = (el: Element): boolean => {
            const st = window.getComputedStyle(el);
            if (
              st.display === 'none' ||
              st.visibility === 'hidden' ||
              parseFloat(st.opacity || '1') === 0
            ) {
              return false;
            }
            const r = el.getBoundingClientRect();
            return (
              r.width > 0 &&
              r.height > 0 &&
              r.bottom > 0 &&
              r.right > 0 &&
              r.left < vw &&
              r.top < vh
            );
          };

          const detectModelId = (raw: string): string => {
            const clean = norm(raw).toLowerCase();
            if (!clean) return 'unknown';
            if (/\bnano\s*banana\s*2\s*lite\b/i.test(clean)) {
              return 'nano_banana_2_lite';
            }
            if (/\bnano\s*banana\s*2\.1\b/i.test(clean)) {
              return 'nano_banana_2_1';
            }
            if (/\bnano\s*banana\s*pro\b/i.test(clean)) {
              return 'nano_banana_pro';
            }
            if (/\bimagen\s*4\b/i.test(clean)) {
              return 'imagen_4';
            }
            return 'unknown';
          };

          const extractRatioToks = (raw: string): string[] => {
            const n = norm(raw);
            const res: string[] = [];
            const re = /(?:^|[^\d:])(\d{1,2}:\d{1,2})(?=[^\d:]|$)/g;
            let m: RegExpExecArray | null;
            while ((m = re.exec(n)) !== null) {
              res.push(m[1]);
            }
            return res;
          };

          const secondaryMap: Record<string, string[]> = {
            '8:1': ['biểu ngữ rộng', 'wide banner'],
            '4:1': ['toàn cảnh', 'panorama'],
            '21:9': ['điện ảnh', 'cinematic'],
            '16:9': ['màn hình rộng', 'widescreen', 'khung ngang', 'landscape'],
            '1:8': ['hình chữ nhật đứng'],
            '1:4': ['biểu ngữ dọc', 'tall banner'],
            '9:16': ['tin bài', 'stories'],
            '2:3': ['áp phích', 'poster'],
            '3:4': ['chân dung', 'portrait'],
            '4:5': ['bài đăng mạng xã hội'],
            '1:1': ['ảnh đại diện', 'vuông', 'square'],
          };

          const cleanTarget = norm(targetValue);
          const expectedModelId =
            kind === 'model' ? detectModelId(cleanTarget) : 'unknown';
          const wantOriginal =
            kind === 'ratio' &&
            (!cleanTarget ||
              cleanTarget.toLowerCase() === 'gốc' ||
              cleanTarget.toLowerCase() === 'original');

          const candidates = Array.from(
            document.querySelectorAll(
              '[role="option"], [role="menuitem"], [role="menuitemradio"], [role="radio"], [data-radix-collection-item], mat-option, li, button, [role="button"], div',
            ),
          ) as HTMLElement[];

          let best: { cx: number; cy: number; text: string; score: number } | null =
            null;

          for (const el of candidates) {
            if (!isVisible(el)) continue;
            if (el.closest('flow-editor-header, flow-navigation-rail')) continue;

            const r = el.getBoundingClientRect();
            // Atomic option box bounds (reject outer grids & full-screen overlays)
            if (r.width < 38 || r.width > 390 || r.height < 22 || r.height > 96) {
              continue;
            }
            // Must NOT touch mainPill at bottom
            if (r.top >= mainPillTop - 16) continue;
            // Must NOT click the Level-1 trigger row itself
            if (
              Math.abs(r.top - triggerTop) < 10 &&
              Math.abs(r.bottom - triggerBottom) < 10
            ) {
              continue;
            }
            // Level 2 opens upward above the clicked trigger
            if (r.bottom > triggerTop + 20) continue;

            const isSemantic = el.matches(
              '[role="option"], [role="menuitem"], [role="menuitemradio"], [role="radio"], [data-radix-collection-item], mat-option, button, [role="button"], li',
            );
            const inFloatingPortal = Boolean(
              el.closest(
                '[role="listbox"], [role="menu"], .flow-select-panel, [data-radix-popper-content-wrapper], .cdk-overlay-pane',
              ),
            );
            if (!isSemantic) {
              const cursor = window.getComputedStyle(el).cursor;
              if (!inFloatingPortal && cursor !== 'pointer') continue;
            }

            const txt = norm(el.innerText || el.textContent || '');
            if (!txt || txt.length > 75 || creditRe.test(txt)) continue;

            if (kind === 'model') {
              if (!modelNameRe.test(txt)) continue;
              const actualId = detectModelId(txt);
              if (expectedModelId !== 'unknown') {
                if (actualId !== expectedModelId) continue;
              } else if (!txt.toLowerCase().includes(cleanTarget.toLowerCase())) {
                continue;
              }
            } else {
              if (modelNameRe.test(txt)) continue;
              const toks = extractRatioToks(txt);
              if (toks.length > 1) continue;
              if (wantOriginal) {
                if (
                  toks.length > 0 ||
                  !/(?:^|[\s(])(gốc|original)(?:[\s)]|$)/i.test(txt)
                ) {
                  continue;
                }
              } else if (toks.length === 1) {
                if (toks[0] !== cleanTarget) continue;
              } else {
                const kws = secondaryMap[cleanTarget] || [];
                const low = txt.toLowerCase();
                if (!kws.some((kw) => low.includes(kw))) continue;
              }
            }

            let score = 0;
            if (r.top < triggerTop - 4) score += 500;
            if (inFloatingPortal) score += 300;
            if (isSemantic) score += 200;
            if (
              level1Box &&
              (r.bottom <= level1Box.top + 8 ||
                r.right <= level1Box.left + 8 ||
                r.left >= level1Box.right - 8)
            ) {
              score += 180;
            }
            // Smaller atomic item beats outer row wrapper of same semantic rank
            score -= (r.width * r.height) / 1000;

            if (!best || score > best.score) {
              best = {
                cx: r.left + r.width / 2,
                cy: r.top + r.height / 2,
                text: txt,
                score,
              };
            }
          }

          return best ? { cx: best.cx, cy: best.cy, text: best.text } : null;
        },
        params,
      )
      .catch(() => null);
  }

  private async closePickerPopoverCleanly(
    page: Page,
    ctrl?: TaskController,
  ): Promise<void> {
    const pre = await this.inspectFlowPopoverState(page);
    if (pre.level1Open || pre.level2Open) {
      if (pre.promptBox) {
        await this.physicalClickAt(
          page,
          pre.promptBox.left + Math.min(36, pre.promptBox.width * 0.25),
          pre.promptBox.top + Math.min(18, pre.promptBox.height / 2),
        ).catch(() => undefined);
        await this.safeSleep(ctrl, 200);
      }

      let after = await this.inspectFlowPopoverState(page);
      if (after.level1Open || after.level2Open) {
        await page.keyboard.press('Escape').catch(() => undefined);
        await this.safeSleep(ctrl, 200);
      }

      after = await this.inspectFlowPopoverState(page);
      if (after.level1Open || after.level2Open) {
        await page.keyboard.press('Escape').catch(() => undefined);
        await this.safeSleep(ctrl, 180);
      }

      after = await this.inspectFlowPopoverState(page);
      if (after.level1Open || after.level2Open) {
        await page
          .evaluate(() => {
            const bd = document.querySelector(
              '.cdk-overlay-backdrop-showing, .cdk-overlay-backdrop',
            ) as HTMLElement | null;
            if (bd) bd.click();
          })
          .catch(() => undefined);
        await this.safeSleep(ctrl, 180);
      }
    }
    await this.closeFloatingMenusIfOpen(page);
  }

  /**
   * 4-Step Nested Popover Automation on `/edit/...`:
   * 1) Open Level-1 Settings Popover via bottom `mainPill` (physical mouse click).
   * 2) Inspect `modelTrigger` (bottom row in Level-1); skip if already matched, else open Level-2 Model list & select cleanly.
   * 3) Inspect `ratioTrigger` (top row in Level-1, usually reset to "Gốc"); open Level-2 Ratio grid & select exact `16:9` (or target) + verify DOM state.
   * 4) Cleanly close Popover by clicking prompt area / Escape before typing Prompt & clicking Send (`→`).
   */
  async configureEditorModelAndAspectRatio(
    page: Page,
    params: {
      targetModel: string;
      targetAspectRatio: string;
      isFirstImage?: boolean;
      enforceAspectRatio?: boolean;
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
    summaryStepLog: string;
    warning?: string;
  }> {
    const cleanModel = normalizePopoverText(params.targetModel || 'Nano Banana Pro') || 'Nano Banana Pro';
    const cleanRatio = normalizePopoverText(params.targetAspectRatio || '16:9') || '16:9';
    const ratioDisplayLabel = formatAspectRatioDisplayLabel(cleanRatio);
    const enforceRatio = params.enforceAspectRatio !== false;
    const wantOriginal = isOriginalAspectTarget(cleanRatio);
    const ctrl = params.ctrl;

    // Bước 1: Mở Khung Cài Đặt Tầng 1 bằng chuột vật lý vào mainPill
    const deepProfile = this.overnightMode?.getDeepProfile();
    const level1WaitTries = deepProfile?.enabled ? 4 : 2;
    const level1SettleMs = deepProfile?.enabled ? deepProfile.flowPopoverSettleMs : 320;
    const ensureLevel1Open = async () => {
      let state = await this.inspectFlowPopoverState(page);
      if (state.level1Open && (state.ratioTrigger || state.modelTrigger)) {
        return state;
      }
      if (!state.mainPill) return state;

      for (let openTry = 0; openTry < level1WaitTries; openTry++) {
        if (ctrl) await this.checkPauseOrStop(ctrl);
        const cur = await this.inspectFlowPopoverState(page);
        if (cur.level1Open && (cur.ratioTrigger || cur.modelTrigger)) {
          return cur;
        }
        if (!cur.mainPill) return cur;

        await this.physicalClickAt(page, cur.mainPill.cx, cur.mainPill.cy).catch(
          () => undefined,
        );
        await this.safeSleep(ctrl, level1SettleMs);

        for (let w = 0; w < 6; w++) {
          state = await this.inspectFlowPopoverState(page);
          if (state.level1Open && (state.ratioTrigger || state.modelTrigger)) {
            return state;
          }
          await this.safeSleep(ctrl, 120);
        }
      }
      return state;
    };

    let state = await ensureLevel1Open();
    if (!state.level1Open) {
      return {
        ok: false,
        popoverOpened: false,
        modelChanged: false,
        modelConfirmed: false,
        modelLabel: cleanModel,
        ratioConfirmed: false,
        ratioSkippedOriginal: wantOriginal,
        ratioPrevLabel: '',
        ratioDisplayLabel,
        summaryStepLog: 'Không mở được Popover cài đặt tầng 1',
        warning: `Không mở được bảng cài đặt Google Flow để thiết lập ${cleanModel} / ${cleanRatio}.`,
      };
    }

    // Bước 2: Kiểm tra & Chọn Model qua Dropdown Tầng 2 (CHỈ thao tác khi lệch Model)
    let modelChanged = false;
    let modelConfirmed = false;
    const modelTrigText = state.modelTrigger?.text || '';
    if (modelTrigText && matchesTargetModel(modelTrigText, cleanModel)) {
      modelConfirmed = true;
    } else if (state.modelTrigger && state.mainPill) {
      for (let mTry = 0; mTry < 2; mTry++) {
        if (ctrl) await this.checkPauseOrStop(ctrl);
        state = await ensureLevel1Open();
        if (!state.modelTrigger || !state.mainPill) break;

        if (matchesTargetModel(state.modelTrigger.text, cleanModel)) {
          modelConfirmed = true;
          break;
        }

        await this.physicalClickAt(
          page,
          state.modelTrigger.cx,
          state.modelTrigger.cy,
        ).catch(() => undefined);
        await this.safeSleep(ctrl, 320);

        let modelOpt: { cx: number; cy: number; text: string } | null = null;
        for (let w = 0; w < 4; w++) {
          modelOpt = await this.findLevel2OptionPoint(page, {
            kind: 'model',
            targetValue: cleanModel,
            triggerTop: state.modelTrigger.top,
            triggerBottom: state.modelTrigger.bottom,
            mainPillTop: state.mainPill.top,
            level1Box: state.level1Box,
          });
          if (modelOpt) break;
          await this.safeSleep(ctrl, 90);
        }

        if (modelOpt) {
          await this.physicalClickAt(page, modelOpt.cx, modelOpt.cy).catch(
            () => undefined,
          );
          await this.safeSleep(ctrl, 360);
          modelChanged = true;
          state = await ensureLevel1Open();
          if (
            state.modelTrigger &&
            matchesTargetModel(state.modelTrigger.text, cleanModel)
          ) {
            modelConfirmed = true;
            break;
          }
        }
      }
    }

    // Bước 3: Mở Ô Khung Ảnh (Ô trên trong Tầng 1) & Chọn `16:9` (hoặc tỷ lệ mục tiêu)
    let ratioConfirmed = false;
    let ratioSkippedOriginal = false;
    let ratioPrevLabel = state.ratioTrigger?.text || 'Gốc';
    let lastRatioReason = '';

    const maxRatioTries = this.overnightMode?.isOvernightEnabled()
      ? this.overnightMode.getDeepProfile().flowPopoverVerifyTries
      : 3;
    const ratioSettleMs = this.overnightMode?.isOvernightEnabled() ? 550 : 320;
    if (enforceRatio) {
      for (let rTry = 0; rTry < maxRatioTries; rTry++) {
        if (ctrl) await this.checkPauseOrStop(ctrl);
        state = await ensureLevel1Open();
        if (!state.ratioTrigger || !state.mainPill) {
          lastRatioReason =
            'Không tìm thấy ô chọn Khung ảnh (Ô trên) trong bảng cài đặt Tầng 1.';
          await this.safeSleep(ctrl, 250);
          continue;
        }

        if (rTry === 0) {
          ratioPrevLabel = state.ratioTrigger.text || 'Gốc';
        }

        if (matchesTargetAspectRatio(state.ratioTrigger.text, cleanRatio)) {
          ratioConfirmed = true;
          ratioSkippedOriginal = wantOriginal;
          break;
        }

        await this.physicalClickAt(
          page,
          state.ratioTrigger.cx,
          state.ratioTrigger.cy,
        ).catch(() => undefined);
        await this.safeSleep(ctrl, ratioSettleMs);

        let ratioOpt: { cx: number; cy: number; text: string } | null = null;
        for (let w = 0; w < 5; w++) {
          ratioOpt = await this.findLevel2OptionPoint(page, {
            kind: 'ratio',
            targetValue: cleanRatio,
            triggerTop: state.ratioTrigger.top,
            triggerBottom: state.ratioTrigger.bottom,
            mainPillTop: state.mainPill.top,
            level1Box: state.level1Box,
          });
          if (ratioOpt) break;
          await this.safeSleep(ctrl, 85);
        }

        if (!ratioOpt) {
          lastRatioReason = `Không tìm thấy tùy chọn "${ratioDisplayLabel}" trong lưới Khung ảnh Tầng 2.`;
          await this.safeSleep(ctrl, 220);
          continue;
        }

        await this.physicalClickAt(page, ratioOpt.cx, ratioOpt.cy).catch(
          () => undefined,
        );
        await this.safeSleep(ctrl, 360);

        // Kiểm chứng bắt buộc trạng thái ô Khung ảnh trên Tầng 1 (nếu Tầng 1 tự đóng thì mở lại kiểm tra)
        let after = await this.inspectFlowPopoverState(page);
        if (!after.level1Open || !after.ratioTrigger) {
          after = await ensureLevel1Open();
        }
        if (
          after.ratioTrigger &&
          matchesTargetAspectRatio(after.ratioTrigger.text, cleanRatio)
        ) {
          ratioConfirmed = true;
          ratioSkippedOriginal = wantOriginal;
          break;
        }
        lastRatioReason = `Đã bấm "${ratioOpt.text}" nhưng ô Tầng 1 vẫn hiển thị "${
          after.ratioTrigger?.text || 'không rõ'
        }".`;
      }
    } else {
      ratioConfirmed = true;
      ratioSkippedOriginal = wantOriginal;
    }

    // Bước 4: Đóng gọn Popover để lộ vùng nhập Prompt & nút Gửi (→)
    await this.closePickerPopoverCleanly(page, ctrl);

    const modelSummary = modelChanged
      ? modelConfirmed
        ? `Chọn Model (${cleanModel})`
        : `Chưa xác nhận Model (${cleanModel})`
      : modelConfirmed
        ? `Model giữ nguyên (${cleanModel})`
        : `Model (${cleanModel})`;

    const ratioSummary = !enforceRatio
      ? 'Giữ khung hiện tại'
      : wantOriginal
        ? ratioConfirmed
          ? `Giữ khung "${ratioPrevLabel || 'Gốc'}"`
          : `Chưa xác nhận khung "Gốc"`
        : ratioConfirmed
          ? matchesTargetAspectRatio(ratioPrevLabel, cleanRatio)
            ? `Khung giữ sẵn "${ratioDisplayLabel}"`
            : `Mở ô "${ratioPrevLabel || 'Gốc'}" chọn khung "${ratioDisplayLabel}" thành công`
          : `Chưa xác nhận chọn khung "${ratioDisplayLabel}"`;

    const summaryStepLog = `Đã mở bảng cài đặt → ${modelSummary} → ${ratioSummary}`;

    return {
      ok: (modelConfirmed || !state.modelTrigger) && ratioConfirmed,
      popoverOpened: true,
      modelChanged,
      modelConfirmed,
      modelLabel: cleanModel,
      ratioConfirmed,
      ratioSkippedOriginal,
      ratioPrevLabel,
      ratioDisplayLabel,
      summaryStepLog,
      warning: !ratioConfirmed && lastRatioReason ? lastRatioReason : undefined,
    };
  }

  private async probeCurrentGenerationState(
    page: Page,
  ): Promise<FlowGenerationProbe> {
    return page
      .evaluate(() => {
        const vw = window.innerWidth;
        const vh = window.innerHeight;
        const url = window.location.href;
        const inEditor = /\/edit\//i.test(url);

        const isVisible = (el: Element): boolean => {
          const st = window.getComputedStyle(el);
          if (
            st.display === 'none' ||
            st.visibility === 'hidden' ||
            parseFloat(st.opacity || '1') === 0
          ) {
            return false;
          }
          const r = el.getBoundingClientRect();
          return r.width > 0 && r.height > 0;
        };

        // 1. Scan percent text nodes (/^\s*\d{1,3}%\s*$/) in history panel and center stage
        let percentValue: number | null = null;
        let percentText: string | null = null;
        const percentRe = /^\s*(\d{1,3})%\s*$/;
        const textCandidates = Array.from(
          document.querySelectorAll(
            'flow-editor-history-panel span, flow-editor-history-panel div, flow-editor-history-panel p, span, div, p',
          ),
        );
        for (let i = 0; i < textCandidates.length; i++) {
          const el = textCandidates[i];
          if (el.childElementCount > 0) continue;
          if (
            el.closest(
              'flow-editor-header, flow-footer-disclaimer, flow-edit-image-prompt-box, .cdk-overlay-container',
            )
          ) {
            continue;
          }
          if (!isVisible(el)) continue;
          const r = el.getBoundingClientRect();
          if (r.top < 75) continue;
          const txt = (el.textContent || '').trim();
          const m = txt.match(percentRe);
          if (m) {
            const pct = Number(m[1]);
            if (Number.isFinite(pct) && pct >= 0 && pct <= 100) {
              percentValue = pct;
              percentText = txt;
              break;
            }
          }
        }

        // 2. Check active Filmstrip thumb + history/center aria-busy, progressbar, shimmer/loading
        const activeRailBtn = document.querySelector(
          'flow-navigation-rail button.thumbnail-button.active, flow-navigation-rail button[aria-current="true"]',
        );
        const activeThumbBusy =
          activeRailBtn?.getAttribute('aria-busy') === 'true';

        const stageBusyNodes = Array.from(
          document.querySelectorAll('[aria-busy="true"]'),
        ).filter((el) => {
          if (
            el.closest(
              'flow-navigation-rail, flow-editor-header, flow-footer-disclaimer, .cdk-overlay-container',
            )
          ) {
            return false;
          }
          return isVisible(el);
        });
        const hasAriaBusy = activeThumbBusy || stageBusyNodes.length > 0;

        const hasProgressbar = Array.from(
          document.querySelectorAll(
            '[role="progressbar"], mat-spinner, mat-progress-bar',
          ),
        ).some((el) => {
          if (
            el.closest(
              'flow-editor-header, flow-footer-disclaimer, .cdk-overlay-container, .flow-snackbar-panel, mat-snack-bar-container',
            )
          ) {
            return false;
          }
          if (!isVisible(el)) return false;
          return el.getBoundingClientRect().top >= 75;
        });

        const hasShimmerOrLoadingClass = Array.from(
          document.querySelectorAll(
            'flow-editor-history-panel [class*="shimmer" i], flow-editor-history-panel [class*="skeleton" i], flow-editor-history-panel [class*="loading" i], main [class*="shimmer" i], main [class*="skeleton" i]',
          ),
        ).some((el) => {
          if (
            el.closest(
              'flow-editor-header, flow-footer-disclaimer, flow-edit-image-prompt-box, .cdk-overlay-container, flow-navigation-rail',
            )
          ) {
            return false;
          }
          if (!isVisible(el)) return false;
          const r = el.getBoundingClientRect();
          return r.width >= 40 && r.height >= 40 && r.top >= 75;
        });

        // 3. Center main canvas <img>
        let mainImgPresent = false;
        let mainImgComplete = false;
        let mainImgWidth = 0;
        let mainImgHeight = 0;
        let mainImgSrc = '';
        let bestMainArea = 0;

        const imgs = Array.from(document.querySelectorAll('img'));
        for (const el of imgs) {
          if (
            el.closest(
              'flow-navigation-rail, flow-editor-history-panel, flow-editor-header, flow-edit-image-prompt-box, .cdk-overlay-container, mat-sidenav',
            )
          ) {
            continue;
          }
          if (!isVisible(el)) continue;
          const r = el.getBoundingClientRect();
          if (r.top < 70 || r.width < 120 || r.height < 80) continue;
          const img = el as HTMLImageElement;
          const area = r.width * r.height;
          if (area > bestMainArea) {
            bestMainArea = area;
            mainImgPresent = true;
            mainImgComplete = Boolean(img.complete);
            mainImgWidth = img.naturalWidth || 0;
            mainImgHeight = img.naturalHeight || 0;
            mainImgSrc = img.currentSrc || img.src || '';
          }
        }

        // 4. Right history panel state (flow-editor-history-panel)
        const histPanel = document.querySelector('flow-editor-history-panel');
        const histRect = histPanel?.getBoundingClientRect();
        const historyPanelOpen = Boolean(
          histPanel && histRect && histRect.width > 80 && histRect.height > 80,
        );
        let historyCardCount = 0;
        let historyLoadedImgCount = 0;
        let historyPlaceholderCardCount = 0;
        const historyImgSrcs: string[] = [];

        if (histPanel && historyPanelOpen) {
          let cards = Array.from(
            histPanel.querySelectorAll('flow-editor-history-step-image'),
          ).filter((el) => {
            const r = el.getBoundingClientRect();
            return r.width >= 60 && r.height >= 40;
          });
          if (cards.length === 0) {
            cards = Array.from(
              histPanel.querySelectorAll('flow-tile-container, flow-image-tile'),
            ).filter((el) => {
              const r = el.getBoundingClientRect();
              return r.width >= 60 && r.height >= 40;
            });
          }
          historyCardCount = cards.length;
          for (const card of cards) {
            const cardImgs = Array.from(
              card.querySelectorAll('img'),
            ) as HTMLImageElement[];
            const loaded = cardImgs.find(
              (im) =>
                im.complete &&
                im.naturalWidth > 150 &&
                Boolean(im.currentSrc || im.src),
            );
            if (loaded) {
              historyLoadedImgCount += 1;
              historyImgSrcs.push(loaded.currentSrc || loaded.src || '');
            } else {
              historyPlaceholderCardCount += 1;
            }
          }
        }

        // 5. Header top-right Download button state (↓)
        let downloadBtnFound = false;
        let downloadBtnDisabled = false;
        const allBtns = Array.from(
          document.querySelectorAll('button, [role="button"]'),
        ) as HTMLElement[];
        const headerBtns = allBtns
          .map((btn) => {
            const r = btn.getBoundingClientRect();
            if (r.width === 0 || r.height === 0 || r.top < 0 || r.bottom > 95 || r.left < vw * 0.4) {
              return null;
            }
            const iconText = Array.from(btn.querySelectorAll('mat-icon'))
              .map((m) => (m.textContent || '').trim().toLowerCase())
              .join(' ');
            const aria = (btn.getAttribute('aria-label') || '').trim();
            const tooltip = (btn.getAttribute('mattooltip') || '').trim();
            return { btn, left: r.left, iconText, aria, tooltip };
          })
          .filter((x): x is NonNullable<typeof x> => Boolean(x))
          .sort((a, b) => a.left - b.left);

        const dlEntry =
          headerBtns.find((b) =>
            /\b(download|file_download|download_2|save_alt|arrow_downward)\b/.test(
              b.iconText,
            ),
          ) ||
          headerBtns.find((b) =>
            /tải xuống|download/i.test(`${b.aria} ${b.tooltip}`),
          );
        if (dlEntry) {
          downloadBtnFound = true;
          const st = window.getComputedStyle(dlEntry.btn);
          downloadBtnDisabled =
            Boolean((dlEntry.btn as HTMLButtonElement).disabled) ||
            dlEntry.btn.getAttribute('aria-disabled') === 'true' ||
            dlEntry.btn.classList.contains('mat-mdc-button-disabled') ||
            parseFloat(st.opacity || '1') < 0.5 ||
            st.pointerEvents === 'none';
        }

        // 6. Inline card/toast error text inside history panel / stage
        let inlineErrorText: string | null = null;
        const inlineErrorRe =
          /không thể tạo|đã xảy ra lỗi|something went wrong|couldn['’]?t generate|could not generate|unable to generate|generation failed|failed to generate|vi phạm chính sách|violates .* policy/i;
        const errorNodes = Array.from(
          document.querySelectorAll(
            'flow-editor-history-panel p, flow-editor-history-panel span, flow-editor-history-panel div, [role="alert"], [role="status"]',
          ),
        );
        for (const node of errorNodes) {
          if (node.childElementCount > 0) continue;
          if (
            node.closest(
              'flow-footer-disclaimer, flow-edit-image-prompt-box, flow-editor-header, flow-navigation-rail',
            )
          ) {
            continue;
          }
          if (!isVisible(node)) continue;
          const txt = (node.textContent || '').replace(/\s+/g, ' ').trim();
          if (txt && txt.length <= 240 && inlineErrorRe.test(txt)) {
            inlineErrorText = txt;
            break;
          }
        }

        // 7. Prompt input empty check
        const inputEl = document.querySelector(
          'flow-edit-image-prompt-box div.ProseMirror[contenteditable="true"], flow-edit-image-prompt-box textarea',
        ) as HTMLElement | null;
        const promptInputEmpty = inputEl
          ? ((inputEl as HTMLTextAreaElement).value ??
              inputEl.innerText ??
              inputEl.textContent ??
              '')
              .trim().length === 0
          : true;

        void vh;
        return {
          url,
          inEditor,
          percentValue,
          percentText,
          hasAriaBusy,
          hasProgressbar,
          hasShimmerOrLoadingClass,
          mainImgPresent,
          mainImgComplete,
          mainImgWidth,
          mainImgHeight,
          mainImgSrc,
          historyPanelOpen,
          historyCardCount,
          historyLoadedImgCount,
          historyPlaceholderCardCount,
          historyImgSrcs,
          downloadBtnFound,
          downloadBtnDisabled,
          inlineErrorText,
          promptInputEmpty,
        };
      })
      .catch(() => ({
        url: page.url(),
        inEditor: /\/edit\//i.test(page.url()),
        percentValue: null,
        percentText: null,
        hasAriaBusy: false,
        hasProgressbar: false,
        hasShimmerOrLoadingClass: false,
        mainImgPresent: false,
        mainImgComplete: false,
        mainImgWidth: 0,
        mainImgHeight: 0,
        mainImgSrc: '',
        historyPanelOpen: false,
        historyCardCount: 0,
        historyLoadedImgCount: 0,
        historyPlaceholderCardCount: 0,
        historyImgSrcs: [],
        downloadBtnFound: false,
        downloadBtnDisabled: false,
        inlineErrorText: null,
        promptInputEmpty: true,
      }));
  }

  private async capturePreSubmitSnapshot(
    page: Page,
  ): Promise<PreSubmitSnapshot> {
    const probe = await this.probeCurrentGenerationState(page);
    return {
      url: probe.url,
      mainImgSrc: probe.mainImgSrc,
      historyPanelOpen: probe.historyPanelOpen,
      historyCardCount: probe.historyCardCount,
      historyLoadedImgCount: probe.historyLoadedImgCount,
      historyImgSrcs: probe.historyImgSrcs,
      downloadBtnFound: probe.downloadBtnFound,
      downloadBtnDisabled: probe.downloadBtnDisabled,
      capturedAt: Date.now(),
    };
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
  }> {
    const {
      ctrl,
      imageName,
      currentIndex,
      totalLabel,
      maxWaitTimeoutSec,
      delayAfterCompleteMs,
    } = options;
    const waitStartMs = Date.now();
    const maxWaitMs =
      Math.min(600, Math.max(30, Math.round(maxWaitTimeoutSec || 180))) * 1000;
    const settleDelayMs = Math.max(200, Math.round(delayAfterCompleteMs ?? 800));

    let sawLoadingSignal = false;
    let alreadyRenderedNew = false;

    // ==================== PHA 1 (0s - 10s): XÁC NHẬN GOOGLE FLOW ĐÃ BẮT ĐẦU TẠO ẢNH ====================
    const phase1EndMs = waitStartMs + 10000;
    while (Date.now() < phase1EndMs) {
      await this.checkPauseOrStop(ctrl);

      const probe = await this.probeCurrentGenerationState(page);
      const errSnack = await this.hasFlowErrorSnackbar(page);
      const sbState = await this.readFlowSnackbarState(page);
      const fatalErr =
        probe.inlineErrorText ||
        errSnack ||
        (sbState.hasErrorIcon ? sbState.text : '');
      if (fatalErr) {
        return {
          status: 'error',
          elapsedSec: Math.round((Date.now() - waitStartMs) / 1000),
          reason: fatalErr,
        };
      }

      const startCheck = detectGenerationStarted(preSubmitSnapshot, probe);
      if (startCheck.started) {
        sawLoadingSignal = !startCheck.alreadyRenderedNew;
        alreadyRenderedNew = startCheck.alreadyRenderedNew;
        this.addLog(
          'task1',
          'info',
          `🛡️ [Pha 1] Google Flow đã nhận lệnh tạo "${imageName}" (${startCheck.signal})...`,
        );
        break;
      }

      await this.interruptibleSleep(ctrl, 500);
    }

    // Nếu hết 10s không thấy bất kỳ dấu hiệu tạo ảnh nào & Prompt vẫn kẹt trong ô nhập
    if (!sawLoadingSignal && !alreadyRenderedNew) {
      const checkAfterP1 = await this.probeCurrentGenerationState(page);
      if (!checkAfterP1.promptInputEmpty) {
        return {
          status: 'error',
          elapsedSec: Math.round((Date.now() - waitStartMs) / 1000),
          reason:
            'Sau 10s lệnh Prompt vẫn nằm trong ô nhập liệu (Google Flow chưa bắt đầu tạo ảnh).',
        };
      }
      this.addLog(
        'task1',
        'warn',
        `⏳ [Pha 1] Đã qua 10s cho "${imageName}", tiếp tục theo dõi tới khi xuất hiện ảnh mới...`,
      );
    }

    // ==================== PHA 2 (POLLING 1000ms): ĐỢI TẠO XONG 100% + KIỂM TRA ỔN ĐỊNH KÉP ====================
    let lastLoggedPercent: number | null = null;
    let lastLogTimeMs = 0;

    while (Date.now() - waitStartMs < maxWaitMs) {
      await this.checkPauseOrStop(ctrl);
      const nowMs = Date.now();
      const elapsedSec = Math.max(1, Math.round((nowMs - waitStartMs) / 1000));

      const probe = await this.probeCurrentGenerationState(page);
      const errSnack = await this.hasFlowErrorSnackbar(page);
      const sbState = await this.readFlowSnackbarState(page);
      const fatalErr =
        probe.inlineErrorText ||
        errSnack ||
        (sbState.hasErrorIcon ? sbState.text : '');
      if (fatalErr) {
        return {
          status: 'error',
          elapsedSec,
          reason: fatalErr,
        };
      }

      if (
        probe.percentValue !== null ||
        probe.hasAriaBusy ||
        probe.hasProgressbar ||
        probe.hasShimmerOrLoadingClass
      ) {
        sawLoadingSignal = true;
      }

      const stepText = formatSafeWaitStepText({
        currentIndex,
        totalLabel,
        percentValue: probe.percentValue,
        elapsedSec,
      });
      this.task1State.step = stepText;
      this.gateway.emitTask1({ ...this.task1State });

      if (
        shouldEmitSafeWaitLog({
          percentValue: probe.percentValue,
          lastLoggedPercent,
          nowMs,
          lastLogTimeMs,
        })
      ) {
        if (probe.percentValue !== null) {
          lastLoggedPercent = probe.percentValue;
        }
        lastLogTimeMs = nowMs;
        this.addLog('task1', 'info', stepText);
      }

      const doneCheck = evaluateGenerationComplete(
        preSubmitSnapshot,
        probe,
        sawLoadingSignal,
      );
      if (doneCheck.complete) {
        // Kiểm tra ổn định kép (Double-Check 600ms)
        await this.interruptibleSleep(ctrl, 600);
        const verifyProbe = await this.probeCurrentGenerationState(page);
        const verifySb = await this.readFlowSnackbarState(page);
        const verifyErr =
          verifyProbe.inlineErrorText ||
          (await this.hasFlowErrorSnackbar(page)) ||
          (verifySb.hasErrorIcon ? verifySb.text || 'Google Flow báo lỗi tạo ảnh' : null);
        if (verifyErr) {
          return {
            status: 'error',
            elapsedSec: Math.round((Date.now() - waitStartMs) / 1000),
            reason: verifyErr,
          };
        }
        const verifyDone = evaluateGenerationComplete(
          preSubmitSnapshot,
          verifyProbe,
          sawLoadingSignal,
        );
        if (verifyDone.complete) {
          await this.interruptibleSleep(ctrl, settleDelayMs);
          return {
            status: 'completed',
            elapsedSec: Math.round((Date.now() - waitStartMs) / 1000),
          };
        }
      }

      // Nghỉ 1000ms chia thành 2 nhịp 500ms để thoát ngay tức thì khi bấm Dừng
      await this.interruptibleSleep(ctrl, 500);
      await this.interruptibleSleep(ctrl, 500);
    }

    return {
      status: 'timeout',
      elapsedSec: Math.round((Date.now() - waitStartMs) / 1000),
      reason: `Quá giới hạn chờ ${Math.round(maxWaitMs / 1000)}s`,
    };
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

    let promptInput: Locator | null = null;
    for (let i = 0; i < 16; i++) {
      if (!(await this.isInEditorView(page))) {
        return { ok: false, driftedOut: true };
      }
      promptInput = await this.findVisiblePromptInput(page);
      if (promptInput) break;
      await this.interruptibleSleep(ctrl, 400);
    }

    if (!promptInput) {
      throw new Error(
        `Không tìm thấy ô "Bạn muốn thay đổi điều gì?" trong màn hình /edit/ (${page.url()}).`,
      );
    }

    // Nghỉ đệm 500ms để Google Flow hoàn tất hydrate & reset khung hình nội bộ của ảnh mới
    await this.interruptibleSleep(ctrl, 500);

    const targetModel = config.model || 'Nano Banana Pro';
    const targetRatio = config.aspectRatio || '16:9';

    // Bước A+B+C: Quy trình 4 bước Popover lồng 2 tầng -> mở Tầng 1 -> kiểm/chọn Model Tầng 2 -> bắt buộc chọn Khung ảnh Tầng 2 -> đóng gọn
    let modelChanged = false;
    let ratioConfirmed = false;
    let ratioSkippedOriginal = false;
    let configSummaryLog = '';
    try {
      const cfgRes = await this.configureEditorModelAndAspectRatio(page, {
        targetModel,
        targetAspectRatio: targetRatio,
        isFirstImage: imageOrderIndex === 1,
        enforceAspectRatio: config.enforceAspectRatioPerImage !== false,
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
          `⚠️ [Ảnh #${imageOrderIndex}] ${cfgRes.warning} ("${imageName}")`,
        );
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.addLog(
        'task1',
        'warn',
        `⚠️ [Ảnh #${imageOrderIndex}] Lỗi khi cấu hình (${targetModel} • ${targetRatio}) trên "${imageName}": ${msg}`,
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

    try {
        await promptInput.click({
          position: { x: 30, y: 16 },
          force: true,
          timeout: 4000,
        });
      } catch {
        await promptInput
          .evaluate((el) => (el as HTMLElement).focus())
          .catch(() => undefined);
      }

      await page.keyboard.press('Control+A').catch(() => undefined);
      await page.keyboard.press('Backspace').catch(() => undefined);
      await page.keyboard.insertText(config.prompt);
      await this.interruptibleSleep(ctrl, 300);

      // Chờ nút mũi tên gửi (-> / ↑ / send) hết disabled rồi mới click
      let sendBtn: Locator | null = null;
      for (let w = 0; w < 10; w++) {
        sendBtn = await this.findEditorSendButton(page);
        if (sendBtn) break;
        await this.interruptibleSleep(ctrl, 300);
      }

      // Chụp snapshot gốc NGAY TRƯỚC khi bấm Gửi để chống báo xong giả ở giây thứ 0
      const preSubmitSnapshot = await this.capturePreSubmitSnapshot(page);

      if (sendBtn && (await sendBtn.isVisible().catch(() => false))) {
        await sendBtn.click({ timeout: 4000 });
      } else {
        await page.keyboard.press('Enter').catch(() => undefined);
      }

      // Chờ kiểm tra nhanh lỗi quá tải ban đầu (1200ms ở Chế độ An Toàn, 2000ms ở Liên hoàn nhanh)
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
      this.task1State.step = `⚠️ Quá tải khi gửi "${imageName}", chờ ${waitSec}s thử lại (${attempt + 1}/${maxAttempts})...`;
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
    phaseLabel: 'Pha A' | 'Pha B';
  }): Promise<{
    outcome: 'done' | 'timeout' | 'gen_error' | 'submit_failed' | 'drifted';
  }> {
    const { page, config, ctrl, imageName, imgNum, totalLabel, phaseLabel } =
      params;
    const usedModel = config.model || 'Nano Banana Pro';
    const usedRatio = config.aspectRatio || '16:9';
    const isOvernight = Boolean(this.overnightMode?.isOvernightEnabled());
    const deepProfile = this.overnightMode?.getDeepProfile();
    const safeWaitMode = isOvernight ? true : (config.safeWaitMode ?? true);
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
        `❌ [${phaseLabel}] Không gửi được Prompt cho "${imageName}" sau 4 lần thử lại.`,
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
      submitRes.configSummaryLog || `${usedModel} • ${ratioStatus}`;

    // Nếu tắt Chế độ An Toàn -> giữ nguyên 100% hành vi liên hoàn nhanh cũ
    if (!safeWaitMode || !submitRes.preSubmitSnapshot) {
      this.task1State.processed += 1;
      this.addLog(
        'task1',
        'success',
        `✅ [${phaseLabel}] [Ảnh ${this.task1State.processed}/${totalLabel}] ${stepSummary} → Đã gửi Prompt ("${imageName}")`,
      );
      this.gateway.emitTask1({ ...this.task1State });
      await this.interruptibleSleep(
        ctrl,
        Math.max(1500, config.delayMs ?? 1500),
      );
      return { outcome: 'done' };
    }

    // Chế độ An Toàn (BẬT): Đợi Google Flow tạo xong 100% ảnh hiện tại rồi mới qua ảnh kế tiếp
    this.addLog(
      'task1',
      'info',
      `🛡️ [${phaseLabel}] [Ảnh ${imgNum}/${totalLabel}] ${stepSummary} → Đã gửi Prompt ("${imageName}"), bắt đầu đợi tạo xong 100%...`,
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
        `🔄 [${phaseLabel}] Ảnh #${imgNum} "${imageName}" (${waitRes.status === 'timeout' ? `quá ${maxWaitTimeoutSec}s` : waitRes.reason || 'Lỗi Google Flow'}) — Thử tự tạo lại lần ${genRetryIdx + 1}/${maxGenRetries}${isOvernight ? ` (nghỉ ${Math.round(retryWaitMs / 1000)}s + reload trang /edit/...)` : ''}...`,
      );
      this.task1State.step = `🔄 Thử lại lần ${genRetryIdx + 1}/${maxGenRetries} cho ảnh #${imgNum} "${imageName}"...`;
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
        `✅ [${phaseLabel} • An toàn 100%] Đã tạo xong ảnh ${this.task1State.processed}/${totalLabel} "${imageName}" trong ${waitRes.elapsedSec}s → chuyển sang ảnh tiếp theo!`,
      );
      this.gateway.emitTask1({ ...this.task1State });
      return { outcome: 'done' };
    }

    if (waitRes.status === 'timeout') {
      this.task1State.processed += 1;
      this.addLog(
        'task1',
        'warn',
        `⚠️ [${phaseLabel}] Ảnh #${imgNum} "${imageName}" chờ quá ${maxWaitTimeoutSec}s (${waitRes.elapsedSec}s) chưa xong — bỏ qua chờ để chuyển an toàn sang ảnh tiếp theo.`,
      );
      this.gateway.emitTask1({ ...this.task1State });
      return { outcome: 'timeout' };
    }

    this.task1State.failed += 1;
    this.addLog(
      'task1',
      'warn',
      `⚠️ Ảnh #${imgNum} "${imageName}" gặp lỗi tạo ảnh trên Google Flow (${waitRes.reason || 'Unknown'}) — bỏ qua an toàn để chuyển sang ảnh tiếp theo.`,
    );
    this.gateway.emitTask1({ ...this.task1State });
    return { outcome: 'gen_error' };
  }

  private async runTask1AutoPrompt(config: FlowTask1Config) {
    let browser: Browser | null = null;
    const visitedEditIds = new Set<string>();
    const submittedIds = new Set<string>();
    const checkedEditedIds = new Set<string>();
    const checkedTailKeys = new Set<string>();
    const justSubmittedSeenCount = new Map<string, number>();
    let lastValidEditUrl = '';
    const smartBoundaryStop = config.smartBoundaryStop ?? true;
    const EARLY_STOP_THRESHOLD = 3;

    const isGreyGeneratingSlot = (slot: FilmstripThumb): boolean =>
      Boolean(slot.isBusy || !slot.hasLoadedImg);

    const overnightKey = `flow_task1_${Date.now()}`;
    this.overnightMode?.registerActiveJob(overnightKey, 'Google Flow • Task 1');
    try {
      const conn = await this.connectToFlowPage(
        config.cdpUrl,
        config.targetTabId,
      );
      browser = conn.browser;
      const page = conn.page;

      const startUrl = page.url();
      const lockedCollectionUrl = /\/collection\//i.test(startUrl)
        ? startUrl
        : null;
      if (lockedCollectionUrl) {
        const colName = await this.extractCollectionName(page);
        this.task1State.lockedCollectionUrl = lockedCollectionUrl;
        this.task1State.lockedCollectionName = colName;
        this.gateway.emitTask1({ ...this.task1State });
        this.addLog(
          'task1',
          'info',
          `🔒 Đã khóa phạm vi thao tác tại thư mục: ${colName}`,
        );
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
          `🎞️ [Pha A] Kiểm tra nhanh đầu dải Filmstrip (${initialScan.thumbs.length} ô hiển thị, dừng ngay khi gặp 2 ô đã sửa/đang tạo liên tiếp)...`,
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
              `⚡ [Pha A] Bỏ qua ô xám đang tạo ở đầu dải (${headConsecutiveDone}/2): "${nextHeadSlot.label || 'slot'}"`,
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
            this.task1State.step = `⏭️ [Pha A] Đã có bản AI / đang tạo (${headConsecutiveDone}/2): "${info.imageName}"`;
            this.gateway.emitTask1({ ...this.task1State });
            this.addLog('task1', 'info', this.task1State.step);
            if (headConsecutiveDone >= 2) break;
          } else {
            headConsecutiveDone = 0;
            const imgNum = this.task1State.processed + 1;
            const totalLabel =
              this.task1State.total > 0 ? String(this.task1State.total) : '?';
            const usedModel = config.model || 'Nano Banana Pro';
            const usedRatio = config.aspectRatio || '16:9';

            this.task1State.step = `⚡ [Pha A] Đang cấu hình & nhập Prompt cho ảnh #${imgNum} "${info.imageName}"...`;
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
        `🚀 [Pha B] Nhảy xuống đuôi phải Filmstrip để rút ngược từng ảnh chưa sửa (${smartBoundaryStop ? 'Dừng sớm khi chạm 3 ảnh đã sửa' : 'Quét toàn bộ từ cuối về đầu'})...`,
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
            '🏁 Đã duyệt hết các ô hợp lệ trên dải Filmstrip từ cuối về đầu.',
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
          this.task1State.step = `⏭️ Đã có bản AI (${consecutiveEditedCount}/${EARLY_STOP_THRESHOLD} chạm ranh giới): "${info.imageName}"`;
          this.gateway.emitTask1({ ...this.task1State });
          this.addLog('task1', 'info', this.task1State.step);

          if (
            smartBoundaryStop &&
            consecutiveEditedCount >= EARLY_STOP_THRESHOLD
          ) {
            this.addLog(
              'task1',
              'success',
              `🎯 Đã chạm ranh giới khối ảnh đã chỉnh sửa ở phía trên (${EARLY_STOP_THRESHOLD} ảnh liên tiếp đã có AI) ➔ Dừng sớm tối ưu, không cần duyệt lại phần đầu!`,
            );
            break;
          }
        } else {
          consecutiveEditedCount = 0;
          const imgNum = this.task1State.processed + 1;
          const totalLabel =
            this.task1State.total > 0 ? String(this.task1State.total) : '?';
          const usedModel = config.model || 'Nano Banana Pro';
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
    } catch (err) {
      if (
        this.task1Ctrl.stopped ||
        (err instanceof Error && err.message === '__STOPPED__')
      ) {
        return;
      }
      const msg = err instanceof Error ? err.message : String(err);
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
    const cleanName = suggestedName.replace(/[<>:"/\\|?*]+/g, '_');
    let candidate = path.join(dir, cleanName);
    if (!fs.existsSync(candidate)) return candidate;

    const ext = path.extname(cleanName);
    const base = path.basename(cleanName, ext);
    let idx = 2;
    while (fs.existsSync(candidate)) {
      candidate = path.join(dir, `${base}_(${idx++})${ext}`);
    }
    return candidate;
  }

  private snapshotDirectory(
    dir: string,
  ): Map<string, { size: number; mtimeMs: number }> {
    const map = new Map<string, { size: number; mtimeMs: number }>();
    try {
      if (!fs.existsSync(dir)) return map;
      const entries = fs.readdirSync(dir, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isFile()) continue;
        const full = path.join(dir, entry.name);
        const st = fs.statSync(full);
        map.set(entry.name, { size: st.size, mtimeMs: st.mtimeMs });
      }
    } catch {
      // Bỏ qua lỗi đọc thư mục tạm thời
    }
    return map;
  }

  private hasActiveTempDownloads(dir: string): boolean {
    try {
      if (!dir || !fs.existsSync(dir)) return false;
      const entries = fs.readdirSync(dir, { withFileTypes: true });
      return entries.some(
        (e) => e.isFile() && /\.(crdownload|part|tmp)$/i.test(e.name),
      );
    } catch {
      return false;
    }
  }

  private detectNewCompletedImageInDir(
    dir: string,
    before: Map<string, { size: number; mtimeMs: number }>,
  ): string | null {
    try {
      if (!fs.existsSync(dir)) return null;
      const entries = fs.readdirSync(dir, { withFileTypes: true });
      const hasInProgress = entries.some(
        (e) => e.isFile() && /\.(crdownload|part|tmp)$/i.test(e.name),
      );
      if (hasInProgress) return null;

      for (const entry of entries) {
        if (!entry.isFile()) continue;
        if (!/\.(jpe?g|png|webp|avif)$/i.test(entry.name)) continue;
        const full = path.join(dir, entry.name);
        const st = fs.statSync(full);
        if (st.size <= 0) continue;
        const prev = before.get(entry.name);
        if (!prev || st.mtimeMs > prev.mtimeMs + 100 || st.size !== prev.size) {
          return entry.name;
        }
      }
    } catch {
      // Bỏ qua lỗi stat tạm thời
    }
    return null;
  }

  private doesFilenameMatchImage(
    fileName: string,
    imageName: string,
    targetRes: '1K' | '2K' | '4K' = '2K',
  ): boolean {
    const clean = (imageName || '').trim().toLowerCase();
    if (!clean || clean === 'ảnh hiện tại' || clean === 'flow_image') {
      return false;
    }
    const noExt = clean.replace(/\.(jpe?g|png|webp|avif)$/i, '');
    const f = (fileName || '').trim().toLowerCase();
    if (!f || /\.(crdownload|part|tmp)$/i.test(f)) return false;
    if (!/\.(jpe?g|png|webp|avif)$/i.test(f)) return false;

    const matchesPrefix =
      f.startsWith(`${clean}_`) ||
      f.startsWith(`${noExt}_`) ||
      f.startsWith(`${noExt}.`);
    if (!matchesPrefix) return false;

    if (targetRes === '2K' || targetRes === '4K') {
      const resRe = new RegExp(`_${targetRes}(?:\\s*\\(\\d+\\))?\\.`, 'i');
      return resRe.test(f);
    }
    return (
      /_1k(?:\s*\(\d+\))?\./i.test(f) ||
      (!/_2k(?:\s*\(\d+\))?\./i.test(f) && !/_4k(?:\s*\(\d+\))?\./i.test(f))
    );
  }

  private findDownloadedFileName(
    downloadsDir: string,
    imageName: string,
    targetRes: '1K' | '2K' | '4K' = '2K',
  ): string | null {
    try {
      if (!downloadsDir || !fs.existsSync(downloadsDir)) return null;
      const entries = fs.readdirSync(downloadsDir, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isFile()) continue;
        if (!this.doesFilenameMatchImage(entry.name, imageName, targetRes)) {
          continue;
        }
        const full = path.join(downloadsDir, entry.name);
        const st = fs.statSync(full);
        if (st.size > 10 * 1024) {
          return entry.name;
        }
      }
    } catch {
      // Bỏ qua lỗi đọc thư mục tạm thời
    }
    return null;
  }

  private hasDownloaded2KFile(
    downloadsDir: string,
    imageName: string,
    targetRes: '1K' | '2K' | '4K' = '2K',
  ): boolean {
    return !!this.findDownloadedFileName(downloadsDir, imageName, targetRes);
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
    await activateChromeWindow({
      cdpUrl,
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
      `🔁 Bắt đầu tải lại lên 2K/4K cho ${pending.length} ảnh mới xuất 1K...`,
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
        this.task2State.step = `🔁 (${i + 1}/${pending.length}) Đang thử nâng lại 2K/4K cho "${rec.imageName}"...`;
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
            `✅ Đã thấy sẵn file 2K cho "${rec.imageName}" (${existing2K}) ➔ Đánh dấu đã lên 2K.`,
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
              `🎉 Đã tải bù thành công bản 2K cho "${rec.imageName}" (${savedFile})!`,
            );
          }
        }

        // Nếu 2K vẫn nghẽn -> tự động thử tiếp bản 4K thay thế
        if (!upgraded) {
          this.addLog(
            'task2',
            'info',
            `🟣 "${rec.imageName}" vẫn nghẽn ở 2K — thử nâng sang 4K thay thế...`,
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
                `🟣 Đã nâng cấp từ 1K lên bản 4K thành công cho "${rec.imageName}" (${saved4KFile})!`,
              );
            }
          }
        }

        if (!upgraded) {
          this.task2State.failed += 1;
          this.addLog(
            'task2',
            'warn',
            `⚠️ Cả 2K và 4K đều chưa về file cho "${rec.imageName}" — giữ nguyên trạng thái 1K.`,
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
      this.task2State.step = `🎉 Hoàn tất tải lại 2K/4K! Lên 2K: ${this.task2State.savedCount ?? 0} | Lên 4K: ${this.task2State.saved4KCount ?? 0} | Còn lại 1K: ${this.task2State.saved1KCount}.`;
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
    const UPSCALE_START_RE =
      /Đang tăng độ phân giải|tải xuống sẽ tự động bắt đầu|tự động bắt đầu|Upscaling your image|download will start automatically|starting download/i;
    const UPSCALE_ERROR_RE =
      /Không tăng được độ phân giải|không thể tăng độ phân giải|không thể tải|đã xảy ra lỗi|sự cố|quá tải|unable to upscale|couldn't upscale|failed to upscale|cannot upscale|failed to download|too many/i;

    const clickSafely = async (locator: Locator) => {
    try {
        await locator.click({ timeout: 2500 });
      } catch {
        await this.dismissFlowSnackbarViaJs(page, this.task2Ctrl);
    try {
          await locator.click({ force: true, timeout: 2500 });
        } catch {
          await locator.evaluate((el: HTMLElement) => el.click());
        }
      }
    };

    let reason = 'Google Flow không phản hồi khi nâng 4K';

    try {
      await this.closeFloatingMenusIfOpen(page);
      await this.dismissFlowSnackbarViaJs(page, this.task2Ctrl);

      let downloadBtn = await this.findEditorDownloadButton(page);
      if (!downloadBtn) {
        await this.waitForEditorHeaderReady(page, this.task2Ctrl, 5000);
        downloadBtn = await this.findEditorDownloadButton(page);
      }
      if (!downloadBtn) {
        return {
          ok: false,
          alreadySaved: false,
          savedFileName: '',
          reason: 'Không tìm thấy nút Tải xuống (↓) khi xuất 4K',
        };
      }

      await clickSafely(downloadBtn);
      await this.interruptibleSleep(this.task2Ctrl, 350);

      const menuPanel = page
        .locator(
          '.cdk-overlay-container .flow-menu-panel, .cdk-overlay-container .mat-mdc-menu-panel, .cdk-overlay-container [role="menu"]',
        )
        .first();
      await menuPanel.waitFor({ state: 'visible', timeout: 4000 });

      const option4K = page
        .locator(
          '.cdk-overlay-container flow-menu-item, .cdk-overlay-container [role="menuitem"], .cdk-overlay-container .mat-mdc-menu-item, .cdk-overlay-container button',
        )
        .filter({ hasText: /\b4K\b/i })
        .first();

      if (!(await option4K.isVisible().catch(() => false))) {
        const parentItem = page
          .locator(
            '.cdk-overlay-container flow-menu-item, .cdk-overlay-container [role="menuitem"], .cdk-overlay-container .mat-mdc-menu-item',
          )
          .filter({ hasText: /Tải xuống|Download/i })
          .first();
        if (await parentItem.isVisible().catch(() => false)) {
          await parentItem.hover().catch(() => undefined);
          await this.interruptibleSleep(this.task2Ctrl, 400);
          if (!(await option4K.isVisible().catch(() => false))) {
            await clickSafely(parentItem);
            await this.interruptibleSleep(this.task2Ctrl, 400);
          }
        }
      }

      const isVisible4K = await option4K.isVisible().catch(() => false);
      const isDisabled4K = isVisible4K
        ? await option4K
            .evaluate((el) => {
              const ariaDis = el.getAttribute('aria-disabled');
              const cls = (el.className || '').toString().toLowerCase();
              return (
                el.hasAttribute('disabled') ||
                ariaDis === 'true' ||
                cls.includes('disabled')
              );
            })
            .catch(() => false)
        : false;

      if (!isVisible4K || isDisabled4K) {
        await this.closeFloatingMenusIfOpen(page);
        return {
          ok: false,
          alreadySaved: false,
          savedFileName: '',
          reason: 'Tùy chọn 4K không khả dụng hoặc đang bị khóa trên menu',
        };
      }

      let downloadStarted4K = false;
      let startedFile4K = '';

      const onPwDownload = (dl: any) => {
        const fname =
          typeof dl.suggestedFilename === 'function'
            ? dl.suggestedFilename()
            : '';
        if (this.doesFilenameMatchImage(fname, imageName, '4K')) {
          downloadStarted4K = true;
          startedFile4K = fname;
        }
      };
      const onCdpWillBegin = (params: { suggestedFilename?: string }) => {
        if (
          params?.suggestedFilename &&
          this.doesFilenameMatchImage(params.suggestedFilename, imageName, '4K')
        ) {
          downloadStarted4K = true;
          startedFile4K = params.suggestedFilename;
        }
      };

      page.on('download', onPwDownload);
      cdp.on('Browser.downloadWillBegin', onCdpWillBegin);

      let sawStart = false;
      let sawErr = false;

    try {
        await clickSafely(option4K);

        // Pha 1 (tối đa 5s)
        const p1Deadline = Date.now() + 5000;
        while (Date.now() < p1Deadline) {
          await this.checkPauseOrStop(this.task2Ctrl);
          const diskFile = this.findDownloadedFileName(
            watchDir,
            imageName,
            '4K',
          );
          if (downloadStarted4K || diskFile) {
            await this.dismissFlowSnackbarViaJs(page, this.task2Ctrl);
            return {
              ok: true,
              alreadySaved: !!diskFile,
              savedFileName: diskFile || startedFile4K,
              reason: '',
            };
          }

          const snack = await this.readFlowSnackbarState(page);
          if (
            (snack.text && UPSCALE_ERROR_RE.test(snack.text)) ||
            (snack.hasErrorIcon && !UPSCALE_START_RE.test(snack.text))
          ) {
            reason = snack.text || 'Không tăng được độ phân giải 4K!';
            sawErr = true;
            break;
          }
          if (snack.text && UPSCALE_START_RE.test(snack.text)) {
            sawStart = true;
            break;
          }
          await this.interruptibleSleep(this.task2Ctrl, 200);
        }

        // Pha 2 (3500ms xác nhận 4K không bị báo lỗi đỏ)
        if (sawStart && !sawErr) {
          const p2Deadline = Date.now() + 3500;
          while (Date.now() < p2Deadline) {
            await this.checkPauseOrStop(this.task2Ctrl);

            const snack = await this.readFlowSnackbarState(page);
            if (
              (snack.text && UPSCALE_ERROR_RE.test(snack.text)) ||
              (snack.hasErrorIcon && !UPSCALE_START_RE.test(snack.text))
            ) {
              reason = snack.text || 'Không tăng được độ phân giải 4K!';
              sawErr = true;
              break;
            }

            const diskFile = this.findDownloadedFileName(
              watchDir,
              imageName,
              '4K',
            );
            if (downloadStarted4K || diskFile) {
              await this.dismissFlowSnackbarViaJs(page, this.task2Ctrl);
              return {
                ok: true,
                alreadySaved: !!diskFile,
                savedFileName: diskFile || startedFile4K,
                reason: '',
              };
            }

            await this.interruptibleSleep(this.task2Ctrl, 250);
          }

          if (!sawErr) {
            await this.dismissFlowSnackbarViaJs(page, this.task2Ctrl);
            const diskFile = this.findDownloadedFileName(
              watchDir,
              imageName,
              '4K',
            );
            return {
              ok: true,
              alreadySaved: !!diskFile,
              savedFileName: diskFile || startedFile4K,
              reason: '',
            };
          }
        }
      } finally {
        page.off('download', onPwDownload);
        cdp.off('Browser.downloadWillBegin', onCdpWillBegin);
      }
    } catch (err) {
      if (
        this.task2Ctrl.stopped ||
        (err instanceof Error && err.message === '__STOPPED__')
      ) {
        throw err;
      }
      reason = err instanceof Error ? err.message : String(err);
    }

    await this.closeFloatingMenusIfOpen(page);
    return { ok: false, alreadySaved: false, savedFileName: '', reason };
  }

  private async download1KFallbackOnCurrentEditor(
    page: Page,
    cdp: any,
    imageName: string,
    customSaveDir: string,
    watchDir: string,
  ): Promise<{ ok: boolean; savedFileName: string }> {
    const clean = (imageName || '').trim().toLowerCase();
    const noExt = clean.replace(/\.(jpe?g|png|webp|avif)$/i, '');

    const is1KFileMatch = (fname: string): boolean => {
      const f = (fname || '').trim().toLowerCase();
      if (!f || /\.(crdownload|part|tmp)$/i.test(f)) return false;
      if (!/\.(jpe?g|png|webp|avif)$/i.test(f)) return false;
      if (/(_2k|_4k)(?:\s*\(\d+\))?\./i.test(f)) return false;
      if (!noExt) return true;
      return (
        f.startsWith(`${clean}_`) ||
        f.startsWith(`${noExt}_`) ||
        f.startsWith(`${noExt}.`) ||
        f.includes(noExt)
      );
    };

    const clickSafely = async (locator: Locator) => {
    try {
        await locator.click({ timeout: 2500 });
      } catch {
        await this.dismissFlowSnackbarViaJs(page, this.task2Ctrl);
    try {
          await locator.click({ force: true, timeout: 2500 });
        } catch {
          await locator.evaluate((el: HTMLElement) => el.click());
        }
      }
    };

    try {
      await this.closeFloatingMenusIfOpen(page);
      await this.dismissFlowSnackbarViaJs(page, this.task2Ctrl);

      let downloadBtn = await this.findEditorDownloadButton(page);
      if (!downloadBtn) {
        await this.waitForEditorHeaderReady(page, this.task2Ctrl, 5000);
        downloadBtn = await this.findEditorDownloadButton(page);
      }
      if (!downloadBtn) {
        return { ok: false, savedFileName: '' };
      }

      const beforeSnapshot = this.snapshotDirectory(watchDir);

      let pwSavedFile = '';
      let suggestedName = '';

      const onPwDownload = (dl: any) => {
        const sug =
          typeof dl.suggestedFilename === 'function'
            ? dl.suggestedFilename()
            : '';
        if (!sug || /(_2k|_4k)(?:\s*\(\d+\))?\./i.test(sug)) return;
        suggestedName = sug;
        if (customSaveDir) {
          const targetPath = this.resolveSafeDownloadPath(customSaveDir, sug);
          Promise.resolve(dl.saveAs(targetPath))
            .then(() => {
              pwSavedFile = path.basename(targetPath);
            })
            .catch(() => undefined);
        } else {
          Promise.resolve(typeof dl.path === 'function' ? dl.path() : null)
            .then((savedPath) => {
              if (savedPath) {
                pwSavedFile = path.basename(savedPath) || sug;
              }
            })
            .catch(() => undefined);
        }
      };

      const onCdpWillBegin = (params: { suggestedFilename?: string }) => {
        const sug = params?.suggestedFilename || '';
        if (sug && !/(_2k|_4k)(?:\s*\(\d+\))?\./i.test(sug)) {
          suggestedName = sug;
        }
      };

      page.on('download', onPwDownload);
      cdp.on('Browser.downloadWillBegin', onCdpWillBegin);

    try {
        await clickSafely(downloadBtn);
        await this.interruptibleSleep(this.task2Ctrl, 350);

        const menuPanel = page
          .locator(
            '.cdk-overlay-container .flow-menu-panel, .cdk-overlay-container .mat-mdc-menu-panel, .cdk-overlay-container [role="menu"]',
          )
          .first();
        await menuPanel.waitFor({ state: 'visible', timeout: 4000 });

        const option1K = page
          .locator(
            '.cdk-overlay-container flow-menu-item, .cdk-overlay-container [role="menuitem"], .cdk-overlay-container .mat-mdc-menu-item, .cdk-overlay-container button',
          )
          .filter({ hasText: /\b1K\b|Kích thước gốc|Original/i })
          .first();

        if (!(await option1K.isVisible().catch(() => false))) {
          const parentItem = page
            .locator(
              '.cdk-overlay-container flow-menu-item, .cdk-overlay-container [role="menuitem"], .cdk-overlay-container .mat-mdc-menu-item',
            )
            .filter({ hasText: /Tải xuống|Download/i })
            .first();
          if (await parentItem.isVisible().catch(() => false)) {
            await parentItem.hover().catch(() => undefined);
            await this.interruptibleSleep(this.task2Ctrl, 400);
            if (!(await option1K.isVisible().catch(() => false))) {
              await clickSafely(parentItem);
              await this.interruptibleSleep(this.task2Ctrl, 400);
            }
          }
        }

        if (!(await option1K.isVisible().catch(() => false))) {
          await this.closeFloatingMenusIfOpen(page);
          return { ok: false, savedFileName: '' };
        }

        await clickSafely(option1K);

        const deadline = Date.now() + 25000;
        while (Date.now() < deadline) {
          await this.checkPauseOrStop(this.task2Ctrl);

          if (pwSavedFile) {
            return { ok: true, savedFileName: pwSavedFile };
          }

          if (fs.existsSync(watchDir)) {
            const entries = fs.readdirSync(watchDir, { withFileTypes: true });
            for (const entry of entries) {
              if (!entry.isFile()) continue;
              if (!is1KFileMatch(entry.name)) continue;

              const full = path.join(watchDir, entry.name);
              const st = fs.statSync(full);
              if (st.size <= 5 * 1024) continue;

              const prev = beforeSnapshot.get(entry.name);
              if (
                !prev ||
                st.mtimeMs > prev.mtimeMs + 100 ||
                st.size !== prev.size
              ) {
                return { ok: true, savedFileName: entry.name };
              }
            }
          }

          await this.interruptibleSleep(this.task2Ctrl, 400);
        }

        if (suggestedName && !pwSavedFile) {
          const fallbackPath = path.join(watchDir, suggestedName);
          if (
            fs.existsSync(fallbackPath) &&
            fs.statSync(fallbackPath).size > 5 * 1024
          ) {
            return { ok: true, savedFileName: suggestedName };
          }
        }
      } finally {
        page.off('download', onPwDownload);
        cdp.off('Browser.downloadWillBegin', onCdpWillBegin);
      }
    } catch (err) {
      if (
        this.task2Ctrl.stopped ||
        (err instanceof Error && err.message === '__STOPPED__')
      ) {
        throw err;
      }
    }

    return { ok: false, savedFileName: '' };
  }

  private async runTask2AutoDownload2K(config: FlowTask2Config) {
    let browser: Browser | null = null;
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
            `✅ Đã lưu xong file 4K thay thế về máy: ${item.imageName} (${savedFile})${wasInFlight ? ` (Đang chạy ngầm: ${inFlightMap.size})` : ''}`,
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
            `✅ Đã lưu xong file ${item.targetRes} về máy: ${item.imageName} (${savedFile})${wasInFlight ? ` (Đang chạy ngầm: ${inFlightMap.size})` : ''}`,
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
        `⏳ Đang giữ phiên ${Math.round(maxWaitMs / 1000)}s để chờ ${inFlightMap.size} ảnh trước đó lưu nốt về ổ cứng trước khi Refresh...`,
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

      this.task2State.step = `⏳ Đang có ${inFlightMap.size}/${maxConcurrent} ảnh nâng ngầm, chờ 1 ảnh lưu xong...`;
      this.addLog(
        'task2',
        'info',
        `⏳ Đang có ${inFlightMap.size} ảnh nâng ngầm, chờ 1 ảnh lưu xong để giữ tốc độ tối đa không lỗi...`,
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
              `⚠️ Phát hiện lỗi "${snack.text || 'Không tăng được độ phân giải!'}" khi chờ luồng trống — xử lý "${oldest.imageName}".`,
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
            `⏳ Ảnh ngầm "${oldest.imageName}" quá 35s chưa thấy file về — chuyển sang hàng đợi tải bù.`,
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
              '⚡ Đã ghi nhớ chế độ: Tự động xuất 4K cho mọi ảnh bị nghẽn 2K tiếp theo.',
            );
          } else if (decision.choice === '1K') {
            fallbackPolicy = 'auto_1k';
            this.addLog(
              'task2',
              'warn',
              '⚡ Đã ghi nhớ chế độ: Tự động xuất 1K cho mọi ảnh bị nghẽn 2K tiếp theo.',
            );
          } else if (decision.choice === 'skip') {
            fallbackPolicy = 'skip';
            this.addLog(
              'task2',
              'info',
              '⏭️ Đã ghi nhớ chế độ: Bỏ qua mọi ảnh bị nghẽn 2K tiếp theo.',
            );
          }
        }

        if (decision.choice === 'retry_2K') {
          rounds += 1;
          fourKAlsoFailed = false;
          this.task2State.step = `🔄 Đang thử Refresh & tải lại ${resolution} thêm 1 đợt cho "${imageName}"...`;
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
          this.task2State.step = `🟣 Đang thử xuất bản 4K thay thế cho "${imageName}"...`;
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
              this.task2State.step = `🟣 [4K FALLBACK] Đã lưu xong 4K cho "${imageName}" (${existing4K})`;
              this.addLog(
                'task2',
                'success',
                `🟣 [4K FALLBACK] Đã kích hoạt và lưu tải 4K thành công cho "${imageName}" (${existing4K})`,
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
              this.task2State.step = `🟣 [4K FALLBACK] Đã kích hoạt tải 4K cho "${imageName}"`;
              this.addLog(
                'task2',
                'success',
                `🟣 [4K FALLBACK] Đã kích hoạt tải 4K thành công cho "${imageName}"`,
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
                `🟣 [4K FALLBACK] Đã kích hoạt và lưu tải 4K thành công cho "${imageName}" (${waited4KFile})`,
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
            `⚠️ Thử 4K tại "${imageName}" cũng báo nghẽn: ${res4K.reason}`,
          );
          if (fallbackPolicy === 'auto_4k_then_1k') {
            forceImmediate1K = true;
          }
          continue;
        }

        if (decision.choice === '1K') {
          this.task2State.step = `🟡 Đang xuất bản 1K thay thế cho "${imageName}"...`;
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
            this.task2State.step = `🟡 [1K FALLBACK] Đã tải bản 1K cho "${imageName}" (${dl1k.savedFileName})`;
            this.addLog(
              'task2',
              'warn',
              `🟡 [1K FALLBACK] Đã tải bản 1K cho "${imageName}" (${dl1k.savedFileName})`,
            );
            emitCounters();
            return 'saved_1k';
          }

          this.task2State.failed += 1;
          retryQueue.delete(editId);
          this.addLog(
            'task2',
            'error',
            `❌ Xuất bản 1K cũng thất bại cho "${imageName}".`,
          );
          emitCounters();
          return 'skipped';
        }

        // skip
        this.task2State.skipped += 1;
        retryQueue.delete(editId);
        this.task2State.step = `⏭️ Bỏ qua "${imageName}" theo lựa chọn bỏ qua ảnh nghẽn`;
        this.addLog('task2', 'info', `⏭️ Bỏ qua "${imageName}" (nghẽn 2K).`);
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
      activePage = page;

      page.on('download', bgDownloadHandler);

      const startUrl = page.url();
      const lockedCollectionUrl = /\/collection\//i.test(startUrl)
        ? startUrl
        : null;
      if (lockedCollectionUrl) {
        const colName = await this.extractCollectionName(page);
        this.task2State.lockedCollectionUrl = lockedCollectionUrl;
        this.task2State.lockedCollectionName = colName;
        emitCounters();
        this.addLog(
          'task2',
          'info',
          `🔒 Đã khóa phạm vi thao tác tại thư mục: ${colName}`,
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
          this.task2State.step = `⏭️ Đã có sẵn file trên máy: ${preExistingFile}`;
          this.addLog(
            'task2',
            'info',
            `⏭️ Đã có sẵn file hoàn chỉnh trên máy (${preExistingFile}) cho ${info.imageName} ➔ Bỏ qua nhanh`,
          );
          emitCounters();
        } else if (
          resolution === '1K' &&
          config.onlyAiGenerated &&
          !info.isAiGenerated
        ) {
          this.task2State.skipped += 1;
          consecutiveUnedited += 1;
          this.task2State.step = `⏭️ Bỏ qua "${info.imageName}" (ảnh gốc chưa tạo AI — ${consecutiveUnedited}/${TASK2_EARLY_STOP_THRESHOLD} chạm ranh giới đuôi)`;
          this.addLog('task2', 'info', this.task2State.step);
          emitCounters();
          if (
            smartBoundaryStop &&
            consecutiveUnedited >= TASK2_EARLY_STOP_THRESHOLD
          ) {
            this.addLog(
              'task2',
              'success',
              `🎯 Đã đi hết vùng ảnh AI và chạm vùng ảnh gốc chưa sửa (${TASK2_EARLY_STOP_THRESHOLD} ảnh gốc liên tiếp) ➔ Dừng sớm tối ưu Công việc 2!`,
            );
            hitBoundaryStop = true;
          }
        } else if (this.activeTask2DownloadMode === 'fast_continue') {
          // CHẾ ĐỘ 1: Tải nối tiếp nhanh (vào hàng đợi ngầm -> chuyển ảnh ngay)
          await waitForConcurrencySlot(page);

          this.task2State.step = `⚡ [Chế độ nhanh] Đang kích hoạt nâng ${resolution} cho "${info.imageName}" (${inFlightMap.size}/${maxConcurrent} đang chạy)...`;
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
              this.task2State.step = `⏭️ Bỏ qua "${info.imageName}" (ảnh gốc chưa có bản AI ${resolution} — ${consecutiveUnedited}/${TASK2_EARLY_STOP_THRESHOLD} chạm ranh giới đuôi)`;
              this.addLog('task2', 'info', this.task2State.step);
              if (
                smartBoundaryStop &&
                consecutiveUnedited >= TASK2_EARLY_STOP_THRESHOLD
              ) {
                this.addLog(
                  'task2',
                  'success',
                  `🎯 Đã đi hết vùng ảnh AI và chạm vùng ảnh gốc chưa sửa (${TASK2_EARLY_STOP_THRESHOLD} ảnh gốc liên tiếp) ➔ Dừng sớm tối ưu Công việc 2!`,
                );
                hitBoundaryStop = true;
              }
            } else {
              this.task2State.step = `⏭️ Bỏ qua "${info.imageName}" (ảnh chưa có bản AI hỗ trợ ${resolution})`;
              this.addLog(
                'task2',
                'info',
                `⏭️ Bỏ qua (ảnh chưa có bản AI hỗ trợ ${resolution}): ${info.imageName}`,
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
              this.task2State.step = `✅ [Chế độ nhanh] Đã tải xong ngay ${resolution}: ${info.imageName}`;
              this.addLog(
                'task2',
                'success',
                `✅ [Chế độ nhanh] Đã lưu xong file ${resolution} về máy: ${info.imageName}`,
              );
            } else {
              inFlightMap.set(editId, {
                editId,
                imageName: info.imageName,
                editUrl: page.url(),
                targetRes: resolution,
                startedAt: Date.now(),
              });
              this.task2State.step = `⚡ [Chế độ nhanh] Đã kích hoạt nâng ${resolution} (${inFlightMap.size}/${maxConcurrent}): ${info.imageName}`;
              this.addLog(
                'task2',
                'success',
                `⚡ [Chế độ nhanh] Đã kích hoạt nâng ${resolution} cho "${info.imageName}" (${inFlightMap.size}/${maxConcurrent}) ➔ Chuyển hình tiếp theo!`,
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

            this.task2State.step = `⏳ [Chờ hoàn tất] Đang bấm nâng ${resolution} cho "${info.imageName}"...`;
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
                this.task2State.step = `⏭️ Bỏ qua "${info.imageName}" (ảnh gốc chưa có bản AI ${resolution} — ${consecutiveUnedited}/${TASK2_EARLY_STOP_THRESHOLD} chạm ranh giới đuôi)`;
                this.addLog('task2', 'info', this.task2State.step);
                if (
                  smartBoundaryStop &&
                  consecutiveUnedited >= TASK2_EARLY_STOP_THRESHOLD
                ) {
                  this.addLog(
                    'task2',
                    'success',
                    `🎯 Đã đi hết vùng ảnh AI và chạm vùng ảnh gốc chưa sửa (${TASK2_EARLY_STOP_THRESHOLD} ảnh gốc liên tiếp) ➔ Dừng sớm tối ưu Công việc 2!`,
                  );
                  hitBoundaryStop = true;
                }
              } else {
                this.task2State.step = `⏭️ Bỏ qua "${info.imageName}" (ảnh chưa có bản AI hỗ trợ ${resolution})`;
                this.addLog(
                  'task2',
                  'info',
                  `⏭️ Bỏ qua (ảnh chưa có bản AI hỗ trợ ${resolution}): ${info.imageName}`,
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

            this.task2State.step = `⏳ [Chờ hoàn tất] Đang đợi nâng phân giải & tải xong "${info.imageName}"...`;
            this.addLog(
              'task2',
              'info',
              `⏳ [Chờ hoàn tất] Đang đợi nâng phân giải & tải xong "${info.imageName}"...`,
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
                  this.task2State.step = `⚡ [Chế độ nhanh] Đưa "${info.imageName}" sang hàng đợi ngầm (${inFlightMap.size}/${maxConcurrent}) ➔ Chuyển hình tiếp theo!`;
                  this.addLog(
                    'task2',
                    'success',
                    `⚡ [Chuyển nóng -> Chế độ nhanh] Đưa "${info.imageName}" sang hàng đợi ngầm (${inFlightMap.size}/${maxConcurrent}) ➔ Chuyển hình tiếp theo!`,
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
              this.task2State.step = `✅ [Hoàn tất 100%] Đã nâng ${resolution} & tải xong về máy: "${info.imageName}"`;
              this.addLog(
                'task2',
                'success',
                `✅ [Hoàn tất 100%] Đã nâng ${resolution} & tải xong về máy: "${info.imageName}" (${completedFile})`,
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
                `⚠️ Google Flow báo "${lateError}" khi đợi "${info.imageName}" — Đang Refresh ${refreshCount} lần (đợt ${retryIdx}/${maxWaitRetries})...`,
              );
              this.task2State.step = `🔄 Lỗi "${lateError}" tại "${info.imageName}" — Đang Refresh ${refreshCount} lần...`;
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
        this.task2State.step = `⏳ Đang chờ tối đa 30s cho ${inFlightMap.size} ảnh cuối cùng lưu xong xuống máy...`;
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
          `🔁 Phát hiện ${missedItems.length} ảnh chưa về file ${resolution}, đang tự động quay lại tải bù từng ảnh...`,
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
          this.task2State.step = `🔁 Vòng vét (${idx + 1}/${missedItems.length}): Đang tải bù "${missed.imageName}"...`;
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
                `✅ Đã tải bù thành công ${resolution} về máy: ${targetName} (${savedFile})`,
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
      this.task2State.step = `🎉 Hoàn thành Công việc 2! Đã tải ${resolution}: ${saved2KIds.size} | Tải 4K thay thế: ${saved4KIds.size} | Chỉ xuất 1K: ${saved1KIds.size} | Bỏ qua/Lỗi: ${this.task2State.skipped + this.task2State.failed}.`;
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
    const keepSnackbarOpen = Boolean(options?.keepSnackbarOpen);
    const phase2WindowMs = options?.phase2WindowMs ?? 1800;
    const UPSCALE_START_RE =
      /Đang tăng độ phân giải|tải xuống sẽ tự động bắt đầu|tự động bắt đầu|Upscaling your image|download will start automatically|starting download/i;
    const UPSCALE_ERROR_RE =
      /Không tăng được độ phân giải|không thể tăng độ phân giải|không thể tải|đã xảy ra lỗi|sự cố|quá tải|unable to upscale|couldn't upscale|failed to upscale|cannot upscale|failed to download|too many/i;

    let reloaded = false;

    const clickSafely = async (locator: Locator) => {
    try {
        await locator.click({ timeout: 2500 });
      } catch {
        await this.dismissFlowSnackbarViaJs(page, this.task2Ctrl);
    try {
          await locator.click({ force: true, timeout: 2500 });
        } catch {
          await locator.evaluate((el: HTMLElement) => el.click());
        }
      }
    };

    for (let round = 0; round <= maxRefreshRounds; round++) {
      await this.checkPauseOrStop(this.task2Ctrl);
      let errorMsg = `Hết thời gian chờ phản hồi tải ${resolution} từ Google Flow`;

    try {
        await this.closeFloatingMenusIfOpen(page);
        await this.dismissFlowSnackbarViaJs(page, this.task2Ctrl);

        let downloadBtn = await this.findEditorDownloadButton(page);
        if (!downloadBtn) {
          await this.waitForEditorHeaderReady(page, this.task2Ctrl, 5000);
          downloadBtn = await this.findEditorDownloadButton(page);
        }
        if (!downloadBtn) {
          throw new Error(
            'Không tìm thấy nút Tải xuống (↓) trên thanh công cụ header /edit/',
          );
        }

        await clickSafely(downloadBtn);
        await this.interruptibleSleep(this.task2Ctrl, 350);

        const menuPanel = page
          .locator(
            '.cdk-overlay-container .flow-menu-panel, .cdk-overlay-container .mat-mdc-menu-panel, .cdk-overlay-container [role="menu"]',
          )
          .first();
        await menuPanel.waitFor({ state: 'visible', timeout: 4000 });

        const resRegex = new RegExp(`\\b${resolution}\\b`, 'i');
        const resOption = page
          .locator(
            '.cdk-overlay-container flow-menu-item, .cdk-overlay-container [role="menuitem"], .cdk-overlay-container .mat-mdc-menu-item, .cdk-overlay-container button',
          )
          .filter({ hasText: resRegex })
          .first();

        if (!(await resOption.isVisible().catch(() => false))) {
          const parentItem = page
            .locator(
              '.cdk-overlay-container flow-menu-item, .cdk-overlay-container [role="menuitem"], .cdk-overlay-container .mat-mdc-menu-item',
            )
            .filter({ hasText: /Tải xuống|Download/i })
            .first();
          if (await parentItem.isVisible().catch(() => false)) {
            await parentItem.hover().catch(() => undefined);
            await this.interruptibleSleep(this.task2Ctrl, 400);
            if (!(await resOption.isVisible().catch(() => false))) {
              await clickSafely(parentItem);
              await this.interruptibleSleep(this.task2Ctrl, 400);
            }
          }
        }

        const isOptionVisible = await resOption.isVisible().catch(() => false);
        const isOptionDisabled = isOptionVisible
          ? await resOption
              .evaluate((el) => {
                const ariaDis = el.getAttribute('aria-disabled');
                const cls = (el.className || '').toString().toLowerCase();
                return (
                  el.hasAttribute('disabled') ||
                  ariaDis === 'true' ||
                  cls.includes('disabled')
                );
              })
              .catch(() => false)
          : false;

        if (!isOptionVisible || isOptionDisabled) {
          await this.closeFloatingMenusIfOpen(page);
          if (onlyAiGenerated || resolution !== '1K') {
            return { status: 'skipped_no_2k', reloaded };
          }
          throw new Error(`Không thấy tùy chọn ${resolution} khả dụng trong menu`);
        }

        let thisImageDownloadStarted = false;
        const pwDownloadHandler = (dl: any) => {
          const fname =
            typeof dl.suggestedFilename === 'function'
              ? dl.suggestedFilename()
              : '';
          if (this.doesFilenameMatchImage(fname, imageName, resolution)) {
            thisImageDownloadStarted = true;
          }
        };
        const cdpWillBeginHandler = (params: { suggestedFilename?: string }) => {
          if (
            params?.suggestedFilename &&
            this.doesFilenameMatchImage(
              params.suggestedFilename,
              imageName,
              resolution,
            )
          ) {
            thisImageDownloadStarted = true;
          }
        };

        page.on('download', pwDownloadHandler);
        cdp.on('Browser.downloadWillBegin', cdpWillBeginHandler);

        let sawUpscaleStart = false;
        let sawError = false;

    try {
          await clickSafely(resOption);

          // Pha 1 (tối đa 5s): Chờ download nổ ngay hoặc snackbar hiện thông báo bắt đầu / lỗi
          const phase1Deadline = Date.now() + 5000;
          while (Date.now() < phase1Deadline) {
            await this.checkPauseOrStop(this.task2Ctrl);

            if (
              thisImageDownloadStarted ||
              this.hasDownloaded2KFile(watchDir, imageName, resolution)
            ) {
              const alreadySaved =
                this.hasDownloaded2KFile(watchDir, imageName, resolution) &&
                !this.hasActiveTempDownloads(watchDir);
              if (!keepSnackbarOpen || alreadySaved) {
                await this.dismissFlowSnackbarViaJs(page, this.task2Ctrl);
              }
              return {
                status: 'triggered',
                reloaded,
                alreadySaved,
              };
            }

            const snack = await this.readFlowSnackbarState(page);
            if (
              (snack.text && UPSCALE_ERROR_RE.test(snack.text)) ||
              (snack.hasErrorIcon && !UPSCALE_START_RE.test(snack.text))
            ) {
              errorMsg = snack.text || 'Không tăng được độ phân giải!';
              sawError = true;
              break;
            }

            if (snack.text && UPSCALE_START_RE.test(snack.text)) {
              sawUpscaleStart = true;
              break;
            }

            await this.interruptibleSleep(this.task2Ctrl, 200);
          }

          // Nếu Chế độ 2 giữ snackbar: trả về ngay khi thấy "Đang tăng độ phân giải..." để vòng chờ bên ngoài tự theo dõi 100%
          if (sawUpscaleStart && !sawError && keepSnackbarOpen) {
            return {
              status: 'triggered',
              reloaded,
              alreadySaved: false,
            };
          }

          // Pha 2 (Chế độ 1): GIỮ snackbar thêm phase2WindowMs (1500-2000ms) để bắt dính lỗi nhanh rồi mới đóng
          if (sawUpscaleStart && !sawError) {
            const phase2Deadline = Date.now() + phase2WindowMs;
            while (Date.now() < phase2Deadline) {
              await this.checkPauseOrStop(this.task2Ctrl);

              const snack = await this.readFlowSnackbarState(page);
              if (
                (snack.text && UPSCALE_ERROR_RE.test(snack.text)) ||
                (snack.hasErrorIcon && !UPSCALE_START_RE.test(snack.text))
              ) {
                errorMsg = snack.text || 'Không tăng được độ phân giải!';
                sawError = true;
                break;
              }

              if (
                thisImageDownloadStarted ||
                this.hasDownloaded2KFile(watchDir, imageName, resolution)
              ) {
                await this.dismissFlowSnackbarViaJs(page, this.task2Ctrl);
                return {
                  status: 'triggered',
                  reloaded,
                  alreadySaved:
                    this.hasDownloaded2KFile(watchDir, imageName, resolution) &&
                    !this.hasActiveTempDownloads(watchDir),
                };
              }

              await this.interruptibleSleep(this.task2Ctrl, 250);
            }

            if (!sawError) {
              await this.dismissFlowSnackbarViaJs(page, this.task2Ctrl);
              return {
                status: 'triggered',
                reloaded,
                alreadySaved:
                  this.hasDownloaded2KFile(watchDir, imageName, resolution) &&
                  !this.hasActiveTempDownloads(watchDir),
              };
            }
          }
        } finally {
          page.off('download', pwDownloadHandler);
          cdp.off('Browser.downloadWillBegin', cdpWillBeginHandler);
        }
      } catch (err) {
        if (
          this.task2Ctrl.stopped ||
          (err instanceof Error && err.message === '__STOPPED__')
        ) {
          throw err;
        }
        errorMsg = err instanceof Error ? err.message : String(err);
      }

      await this.closeFloatingMenusIfOpen(page);
      this.addLog(
        'task2',
        'warn',
        `⚠️ Google Flow báo "${errorMsg}" tại ${imageName}.`,
      );

      if (round >= maxRefreshRounds) {
        return { status: 'failed', reloaded, reason: errorMsg };
      }

      await onBeforeReload();

      const retryRound = round + 1;
      this.task2State.step = `🔄 Lỗi "${errorMsg}" tại "${imageName}" — Đang Refresh ${refreshCount} lần (đợt ${retryRound}/${maxRefreshRounds})...`;
      this.gateway.emitTask2({ ...this.task2State });
      this.addLog(
        'task2',
        'warn',
        `🔄 Đang tự động Refresh trang ${refreshCount} lần tại "${imageName}" để tải lại (đợt ${retryRound}/${maxRefreshRounds})...`,
      );

      for (let r = 1; r <= refreshCount; r++) {
        await this.checkPauseOrStop(this.task2Ctrl);
        await page
          .reload({ waitUntil: 'domcontentloaded', timeout: 30000 })
          .catch(() => undefined);
        reloaded = true;
        await this.interruptibleSleep(this.task2Ctrl, 2000);
      }

      await this.waitForEditorHeaderReady(page, this.task2Ctrl, 10000);
      await this.interruptibleSleep(this.task2Ctrl, 2500);
    }

    return {
      status: 'failed',
      reloaded,
      reason: `Thất bại sau ${maxRefreshRounds} đợt Refresh`,
    };
  }
}
