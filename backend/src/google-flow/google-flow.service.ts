import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import axios from 'axios';
import { spawn } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { Browser, chromium, Locator, Page } from 'playwright';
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
} from './google-flow.types';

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
  private readonly workingProfileDir = path.resolve(
    process.cwd(),
    'google-flow-chrome-profile',
  );

  private cdpState: CdpStatusResponse = {
    connected: false,
    cdpUrl: 'http://127.0.0.1:9222',
    flowTabs: [],
    allTabsCount: 0,
    message: 'Chưa kiểm tra kết nối Chrome (9222)',
  };

  private task1State: FlowTaskState = DEFAULT_TASK_STATE();
  private task2State: FlowTaskState = DEFAULT_TASK_STATE();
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
  ) {
    fs.mkdirSync(this.workingProfileDir, { recursive: true });
    this.gateway.registerStateProvider(() => this.getState());
    this.gateway.registerFallbackReplyHandler((payload) =>
      this.replyResolutionFallback(payload),
    );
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
    try {
      const resp = await axios.get<
        Array<{ id: string; title: string; url: string; type: string }>
      >(`${cdpUrl}/json/list`, { timeout: 2000 });

      const pages = Array.isArray(resp.data)
        ? resp.data.filter((t) => t.type === 'page')
        : [];

      const flowTabs: FlowTabInfo[] = pages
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

      const res: CdpStatusResponse = {
        connected: true,
        cdpUrl,
        flowTabs,
        allTabsCount: pages.length,
        selectedTab,
        message: selectedTab
          ? `Đã gắn vào Chrome (${flowTabs.length} tab Google Flow)`
          : `Chrome đang mở (${pages.length} tab) nhưng chưa thấy tab flow.google.com`,
      };
      this.cdpState = res;
      this.gateway.emitCdp(res);
      return res;
    } catch {
      const res: CdpStatusResponse = {
        connected: false,
        cdpUrl,
        flowTabs: [],
        allTabsCount: 0,
        message: 'Chưa phát hiện cổng kết nối Chrome (9222)',
      };
      this.cdpState = res;
      this.gateway.emitCdp(res);
      return res;
    }
  }

  private findChromeExecutable(): string {
    const candidates = [
      'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
      'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
      process.env.LOCALAPPDATA
        ? path.join(
            process.env.LOCALAPPDATA,
            'Google\\Chrome\\Application\\chrome.exe',
          )
        : '',
    ].filter(Boolean);

    for (const exe of candidates) {
      if (fs.existsSync(exe)) return exe;
    }
    throw new BadRequestException(
      'Không tìm thấy Google Chrome trên máy. Vui lòng cài đặt Google Chrome hoặc tự mở Chrome với cờ --remote-debugging-port=9222.',
    );
  }

  async launchWorkingChrome(rawCdpUrl?: string): Promise<CdpStatusResponse> {
    const cdpUrl = this.normalizeCdpUrl(rawCdpUrl);
    const existing = await this.checkCdpStatus(cdpUrl);
    if (existing.connected) {
      this.addLog(
        'system',
        'info',
        `Cổng CDP ${cdpUrl} đã sẵn sàng (${existing.allTabsCount} tab đang mở).`,
      );
      return existing;
    }

    const parsed = new URL(cdpUrl);
    const port = parsed.port || '9222';
    const chromePath = this.findChromeExecutable();
    fs.mkdirSync(this.workingProfileDir, { recursive: true });

    this.addLog(
      'system',
      'info',
      `Đang mở Cửa Sổ Chrome Làm Việc (port ${port}, profile riêng lưu sẵn Google Account)...`,
    );

    const child = spawn(
      chromePath,
      [
        `--remote-debugging-port=${port}`,
        `--user-data-dir=${this.workingProfileDir}`,
        '--start-maximized',
        '--no-first-run',
        '--no-default-browser-check',
        'https://flow.google.com',
      ],
      {
        detached: true,
        stdio: 'ignore',
      },
    );
    child.unref();

    for (let i = 0; i < 15; i++) {
      await new Promise((r) => setTimeout(r, 700));
      const check = await this.checkCdpStatus(cdpUrl);
      if (check.connected) {
        this.addLog(
          'system',
          'success',
          'Đã mở Chrome làm việc thành công! Hãy đăng nhập Google Flow và mở sẵn thư mục dự án trên tab đó.',
        );
        return check;
      }
    }

    return this.checkCdpStatus(cdpUrl);
  }

  private async connectToFlowPage(
    cdpUrl: string,
    targetTabId?: string,
  ): Promise<{ browser: Browser; page: Page }> {
    const cleanUrl = this.normalizeCdpUrl(cdpUrl);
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
    this.addLog(
      'task1',
      'info',
      `Bắt đầu Công việc 1 (Model: ${config.model}, Khung: ${config.aspectRatio}, Delay: ${config.delayMs}ms)`,
    );

    void this.runTask1AutoPrompt(config);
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
      currentItemName: '',
      startedAt: Date.now(),
    };
    this.gateway.emitTask2({ ...this.task2State });
    this.addLog(
      'task2',
      'info',
      `Bắt đầu Công việc 2 (Độ phân giải: ${config.resolution}, Luồng ngầm: ${config.maxConcurrent ?? 3}, Chính sách nghẽn 2K: ${config.fallbackPolicy ?? 'ask'}, Delay: ${config.delayMs}ms)`,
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
    const openCount = await page
      .locator(
        '.cdk-overlay-container .flow-menu-panel, .cdk-overlay-container .mat-mdc-menu-panel, .cdk-overlay-container [role="menu"], .cdk-overlay-container .flow-model-picker-panel, .cdk-overlay-container .flow-select-panel',
      )
      .count()
      .catch(() => 0);

    if (openCount > 0) {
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

  private async scrollGridWithWheel(page: Page): Promise<{
    canScrollMore: boolean;
    scrollHeight: number;
    scrollTop: number;
  }> {
    const pos = await page.evaluate(() => ({
      x: Math.round(window.innerWidth * 0.55),
      y: Math.round(window.innerHeight * 0.45),
    }));
    await page.mouse.move(pos.x, pos.y).catch(() => undefined);
    await page.mouse.wheel(0, 700).catch(() => undefined);

    return page.evaluate(() => {
      const candidates = [
        document.scrollingElement,
        ...Array.from(document.querySelectorAll('main, [role="main"], div')).filter(
          (el) => {
            const st = getComputedStyle(el);
            return (
              (st.overflowY === 'auto' || st.overflowY === 'scroll') &&
              el.scrollHeight > el.clientHeight + 40
            );
          },
        ),
      ].filter(Boolean) as Element[];

      candidates.sort((a, b) => b.scrollHeight - a.scrollHeight);
      const target = candidates[0] || document.documentElement;
      const before = target.scrollTop;
      target.scrollBy({ top: 550, behavior: 'instant' as ScrollBehavior });
      return {
        canScrollMore: before + target.clientHeight < target.scrollHeight - 10,
        scrollHeight: target.scrollHeight,
        scrollTop: target.scrollTop,
      };
    });
  }

  private async scrollGridBackToTop(page: Page): Promise<void> {
    const pos = await page.evaluate(() => ({
      x: Math.round(window.innerWidth * 0.55),
      y: Math.round(window.innerHeight * 0.45),
    }));
    await page.mouse.move(pos.x, pos.y).catch(() => undefined);
    await page.mouse.wheel(0, -15000).catch(() => undefined);

    await page.evaluate(() => {
      window.scrollTo(0, 0);
      const all = Array.from(document.querySelectorAll('main, [role="main"], div'));
      for (const el of all) {
        if (el.scrollTop > 0) el.scrollTop = 0;
      }
    });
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

      // Đo động mép phải của .sidenav và mép dưới của header (thích ứng Windows DPI 125%/150%)
      let minLeft = 8;
      for (const node of allNodes) {
        if (node.matches('.sidenav, mat-sidenav')) {
          const sr = node.getBoundingClientRect();
          if (sr.width > 20 && sr.height > 100 && sr.left < 100) {
            minLeft = Math.max(minLeft, sr.right - 10);
          }
        }
      }

      let minTop = 55;
      for (const node of allNodes) {
        if (node.matches('flow-app-header, flow-tile-view-header, header')) {
          const hr = node.getBoundingClientRect();
          if (hr.height > 20 && hr.top >= 0 && hr.top < 150) {
            minTop = Math.max(minTop, hr.bottom - 5);
          }
        }
      }

      const excludedSelector =
        '.sidenav, mat-sidenav, nav, flow-app-header, flow-tile-view-header, header, .cdk-overlay-container, #gb, [class*="prompt" i], a[href*="/collection/"]';
      const vh = window.innerHeight;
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
      const scrollRes = await this.scrollGridWithWheel(page);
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
      this.addLog(
        task,
        'info',
        `Đang đứng sẵn ở giao diện chi tiết ảnh (${page.url()}), bắt đầu xử lý...`,
      );
      return;
    }

    await this.preloadCollectionGrid(page, task, ctrl);

    let candidates = await this.scanGridMediaCandidates(page);
    if (candidates.length === 0) {
      await this.scrollGridWithWheel(page);
      await this.interruptibleSleep(ctrl, 800);
      candidates = await this.scanGridMediaCandidates(page);
    }

    if (candidates.length === 0) {
      throw new Error(
        `Không tìm thấy ô hình ảnh nào trong vùng lưới (URL: ${page.url()}). Hãy đảm bảo bạn đang mở bên trong một thư mục có ảnh.`,
      );
    }

    const first = candidates[0];
    const detectMsg = `🔍 Phát hiện ${candidates.length} ô ảnh trên màn hình hiện tại, đang mở ảnh đầu tiên (${first.label})...`;
    updateStep(detectMsg);
    this.addLog(task, 'info', detectMsg);

    await page.mouse.click(first.clickX, first.clickY);
    let entered = await page
      .waitForURL(/\/edit\//i, { timeout: 10000 })
      .then(() => true)
      .catch(() => false);

    if (!entered) {
      await page.mouse.dblclick(first.clickX, first.clickY);
      entered = await page
        .waitForURL(/\/edit\//i, { timeout: 8000 })
        .then(() => true)
        .catch(() => false);
    }

    if (!entered && !/\/edit\//i.test(page.url())) {
      throw new Error(
        `Đã click vào ảnh đầu tiên tại (${Math.round(first.clickX)}, ${Math.round(first.clickY)}) nhưng trang không chuyển sang /edit/... (URL hiện tại: ${page.url()}).`,
      );
    }

    await this.interruptibleSleep(ctrl, 1200);
  }

  // ==================== HELPERS TRONG MÀN HÌNH CHI TIẾT (/edit/...) ====================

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

      // 1. Đọc tên ảnh hiển thị ở góc trên bên trái (ưu tiên thẻ lá để tránh lặp đôi text)
      let imageName = '';
      const headerEls = Array.from(
        document.querySelectorAll('h1, h2, span, p, a, div'),
      );
      for (const el of headerEls) {
        if (el.closest('button, [role="button"], .cdk-overlay-container')) {
          continue;
        }
        if (el.childElementCount > 0) continue;
        const r = el.getBoundingClientRect();
        if (r.top < 0 || r.bottom > 90 || r.left < 35 || r.left > 450) continue;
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

      // 3. Kiểm tra cột lịch sử dọc bên phải
      let rightSidebarThumbs = 0;
      const rightMedia = Array.from(
        document.querySelectorAll('img, canvas, [role="img"], div'),
      );
      const seenRightY: number[] = [];
      for (const el of rightMedia) {
        if (el.closest('.cdk-overlay-container')) continue;
        const r = el.getBoundingClientRect();
        if (r.left < vw - 380 || r.top < 85 || r.bottom > vh - 40) continue;
        if (r.width < 36 || r.height < 36 || r.width > 240 || r.height > 240) {
          continue;
        }
        const tag = el.tagName.toLowerCase();
        const isImg =
          tag === 'img' ||
          tag === 'canvas' ||
          (getComputedStyle(el).backgroundImage || '').includes('url(');
        if (!isImg) continue;
        const cy = r.top + r.height / 2;
        if (seenRightY.some((y) => Math.abs(y - cy) < 25)) continue;
        seenRightY.push(cy);
        rightSidebarThumbs += 1;
      }

      // 4. Kiểm tra đang loading / đang tạo dở
      const bodyIndicators = Array.from(
        document.querySelectorAll(
          '[role="progressbar"], mat-spinner, mat-progress-bar',
        ),
      ).some((el) => {
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0 && r.top >= 80;
      });
      const centerText = Array.from(document.querySelectorAll('span, div, p'))
        .filter((el) => {
          const r = el.getBoundingClientRect();
          return r.top >= 85 && r.left >= 200 && r.width > 0 && r.height > 0;
        })
        .slice(0, 60)
        .map((el) => el.textContent || '')
        .join(' ');
      const isLoading =
        bodyIndicators ||
        /đang tạo|generating|đang xử lý|processing/i.test(centerText);

      const isAiGenerated = hasShareButton || rightSidebarThumbs >= 2;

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
      const excluded =
        '#gb, .boqOnegoogleliteOgbOneGoogleBar, .cdk-overlay-container';

      const thumbs: FilmstripThumb[] = [];
      let sampleThumbEl: Element | null = null;

      for (const el of allNodes) {
        if (closestDeep(el, excluded)) continue;
        const r = el.getBoundingClientRect();
        if (r.top < 0 || r.bottom > 105) continue;
        if (r.width < 12 || r.width > 95 || r.height < 12 || r.height > 95) {
          continue;
        }

        const tag = el.tagName.toLowerCase();
        let src = '';
        if (tag === 'img') {
          const img = el as HTMLImageElement;
          src = img.currentSrc || img.src || '';
        } else {
          const bg = getComputedStyle(el).backgroundImage || '';
          const match = bg.match(/url\(["']?([^"')]+)["']?\)/i);
          if (match) src = match[1];
        }
        if (!src) continue;

        const cx = r.left + r.width / 2;
        const cy = r.top + r.height / 2;
        if (thumbs.some((t) => Math.hypot(t.centerX - cx, t.centerY - cy) < 10)) {
          continue;
        }

        if (!sampleThumbEl) sampleThumbEl = el;

        let hasActiveAttr = false;
        let curr: Element | null = el;
        for (let d = 0; d < 4 && curr; d++) {
          const cls = (curr.className || '').toString().toLowerCase();
          const ariaSel = curr.getAttribute('aria-selected');
          const ariaCur = curr.getAttribute('aria-current');
          if (
            ariaSel === 'true' ||
            (ariaCur && ariaCur !== 'false') ||
            /\b(selected|active|current)\b/.test(cls)
          ) {
            hasActiveAttr = true;
            break;
          }
          curr = curr.parentElement;
        }

        thumbs.push({
          src,
          centerX: cx,
          centerY: cy,
          left: r.left,
          area: r.width * r.height,
          hasActiveAttr,
        });
      }

      thumbs.sort((a, b) => a.left - b.left);

      // Tìm stripContainer bằng cách đi ngược lên từ 1 thumbnail tối đa 7 cấp
      let container: FilmstripScanResult['container'] = null;
      let curr: Element | null = sampleThumbEl?.parentElement || null;
      for (let d = 0; d < 7 && curr; d++) {
        const st = getComputedStyle(curr);
        const isScrollable =
          curr.scrollWidth > curr.clientWidth + 2 ||
          st.overflowX === 'auto' ||
          st.overflowX === 'scroll' ||
          curr.tagName.toLowerCase() === 'cdk-virtual-scroll-viewport';

        if (isScrollable && curr.clientWidth > 60) {
          const cr = curr.getBoundingClientRect();
          container = {
            centerX: cr.left + cr.width / 2,
            centerY: cr.top + cr.height / 2,
            scrollLeft: curr.scrollLeft,
            scrollWidth: curr.scrollWidth,
            clientWidth: curr.clientWidth,
          };
          break;
        }
        curr = curr.parentElement;
      }

      if (!container && thumbs.length > 0) {
        const mid = thumbs[Math.floor(thumbs.length / 2)];
        container = {
          centerX: mid.centerX,
          centerY: mid.centerY,
          scrollLeft: 0,
          scrollWidth: 0,
          clientWidth: 0,
        };
      }

      return { thumbs, container };
    });
  }

  private resolveActiveThumbIndex(
    thumbs: FilmstripThumb[],
    lastClickedThumbSrc: string,
  ): number {
    if (thumbs.length === 0) return -1;

    // Tầng 1: thuộc tính aria-selected / aria-current / class active|selected|current
    const byAttr = thumbs.findIndex((t) => t.hasActiveAttr);
    if (byAttr >= 0) return byAttr;

    // Tầng 2: Đặc điểm thực tế của Google Flow — thumbnail đang active phóng to rõ rệt (>= 12% so với trung vị)
    const areas = thumbs.map((t) => t.area).sort((a, b) => a - b);
    const medianArea = areas[Math.floor(areas.length / 2)] || 0;
    let maxIdx = 0;
    for (let i = 1; i < thumbs.length; i++) {
      if (thumbs[i].area > thumbs[maxIdx].area) maxIdx = i;
    }
    if (medianArea > 0 && thumbs[maxIdx].area >= medianArea * 1.12) {
      return maxIdx;
    }

    // Tầng 3: đối chiếu lastClickedThumbSrc
    if (lastClickedThumbSrc) {
      const bySrc = thumbs.findIndex((t) => t.src === lastClickedThumbSrc);
      if (bySrc >= 0) return bySrc;
    }

    return -1;
  }

  private async scrollFilmstripContainer(
    page: Page,
    deltaX: number,
    containerCenter?: { centerX: number; centerY: number } | null,
  ): Promise<{ before: number; after: number; atRightEnd: boolean }> {
    if (containerCenter) {
      await page.mouse
        .move(containerCenter.centerX, containerCenter.centerY)
        .catch(() => undefined);
      await page.mouse.wheel(deltaX, 0).catch(() => undefined);
    }

    const res = await page.evaluate((dx) => {
      const findStrip = (): Element | null => {
        const imgs = Array.from(document.querySelectorAll('img')).filter((el) => {
          if (
            el.closest('#gb, .boqOnegoogleliteOgbOneGoogleBar, .cdk-overlay-container')
          ) {
            return false;
          }
          const r = el.getBoundingClientRect();
          return (
            r.top >= 0 &&
            r.bottom <= 105 &&
            r.width >= 12 &&
            r.width <= 95 &&
            r.height >= 12 &&
            r.height <= 95
          );
        });
        let curr: Element | null = imgs[0]?.parentElement || null;
        for (let d = 0; d < 7 && curr; d++) {
          const st = getComputedStyle(curr);
          if (
            curr.scrollWidth > curr.clientWidth + 2 ||
            st.overflowX === 'auto' ||
            st.overflowX === 'scroll' ||
            curr.tagName.toLowerCase() === 'cdk-virtual-scroll-viewport'
          ) {
            return curr;
          }
          curr = curr.parentElement;
        }
        return null;
      };

      const el = findStrip();
      if (!el) return { before: 0, after: 0, atRightEnd: true };
      const before = el.scrollLeft;
      if (dx <= -2000) {
        el.scrollLeft = 0;
      } else {
        el.scrollBy({ left: dx, behavior: 'instant' as ScrollBehavior });
      }
      const after = el.scrollLeft;
      const atRightEnd = after + el.clientWidth >= el.scrollWidth - 2;
      return { before, after, atRightEnd };
    }, deltaX);

    return res;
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
      `🎞️ Đang thấy ${initial.thumbs.length} thumbnails trên dải Filmstrip`,
    );

    if (!startFromFirst || initial.thumbs.length === 0) {
      const activeIdx = this.resolveActiveThumbIndex(initial.thumbs, '');
      return activeIdx >= 0 ? initial.thumbs[activeIdx].src : '';
    }

    await this.scrollFilmstripContainer(page, -3000, initial.container);
    await this.interruptibleSleep(ctrl, 500);

    const atStart = await this.scanFilmstrip(page);
    if (atStart.thumbs.length === 0) return '';

    const activeIdx = this.resolveActiveThumbIndex(atStart.thumbs, '');
    if (activeIdx === 0) {
      return atStart.thumbs[0].src;
    }

    const first = atStart.thumbs[0];
    const currentId = this.extractEditId(page.url());
    await page.mouse.click(first.centerX, first.centerY);

    const deadline = Date.now() + 4000;
    while (Date.now() < deadline) {
      await this.checkPauseOrStop(ctrl);
      if (this.extractEditId(page.url()) !== currentId) {
        await this.interruptibleSleep(ctrl, 500);
        break;
      }
      await this.interruptibleSleep(ctrl, 200);
    }
    return first.src;
  }

  private async advanceToNextFilmstripImage(
    page: Page,
    visitedEditIds: Set<string>,
    visitedThumbSrcs: Set<string>,
    lastClickedThumbSrc: string,
    ctrl: TaskController,
  ): Promise<{ moved: boolean; clickedSrc: string }> {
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
          return true;
        }
        await this.interruptibleSleep(ctrl, 200);
      }
      return false;
    };

    let scan = await this.scanFilmstrip(page);
    if (scan.thumbs.length > 0) {
      let activeIdx = this.resolveActiveThumbIndex(
        scan.thumbs,
        lastClickedThumbSrc,
      );

      // Quy tắc cuộn ngang Filmstrip TRƯỚC khi click khi activeIndex tiến gần mép phải (vượt mốc 10 -> 97 ảnh)
      if (activeIdx >= scan.thumbs.length - 4) {
        await this.scrollFilmstripContainer(page, 160, scan.container);
        await this.interruptibleSleep(ctrl, 600);
        scan = await this.scanFilmstrip(page);
        activeIdx = this.resolveActiveThumbIndex(
          scan.thumbs,
          lastClickedThumbSrc,
        );
      }

      const pickNextCandidate = (
        thumbs: FilmstripThumb[],
        actIdx: number,
      ): FilmstripThumb | null => {
        if (actIdx >= 0 && actIdx + 1 < thumbs.length) {
          return thumbs[actIdx + 1];
        }
        const unvisitedRight = thumbs.find(
          (t, i) => i > actIdx && t.src && !visitedThumbSrcs.has(t.src),
        );
        return unvisitedRight || null;
      };

      let candidate = pickNextCandidate(scan.thumbs, activeIdx);
      if (candidate) {
        await page.mouse.click(candidate.centerX, candidate.centerY);
        if (await waitForNewEditId(6000)) {
          return { moved: true, clickedSrc: candidate.src };
        }
      }

      // Cơ chế chống kẹt: tối đa 4 lần thử cuộn ngang 140px & tìm lại trước khi kết luận hết ảnh
      for (let retry = 0; retry < 4; retry++) {
        await this.checkPauseOrStop(ctrl);
        const scrollState = await this.scrollFilmstripContainer(
          page,
          140,
          scan.container,
        );
        await this.interruptibleSleep(ctrl, 600);

        scan = await this.scanFilmstrip(page);
        activeIdx = this.resolveActiveThumbIndex(
          scan.thumbs,
          lastClickedThumbSrc,
        );
        candidate = pickNextCandidate(scan.thumbs, activeIdx);

        if (candidate) {
          await page.mouse.click(candidate.centerX, candidate.centerY);
          if (await waitForNewEditId(4500)) {
            return { moved: true, clickedSrc: candidate.src };
          }
        }

        if (
          scrollState.after === scrollState.before &&
          scrollState.atRightEnd &&
          !candidate
        ) {
          break;
        }
      }
    }

    // Fallback dự phòng: Blur input rồi nhấn ArrowRight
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
  ): Promise<{ text: string; hasErrorIcon: boolean }> {
    return page
      .evaluate(() => {
        const nodes = Array.from(
          document.querySelectorAll(
            '.flow-snackbar-panel, mat-snack-bar-container, [role="status"], [role="alert"]',
          ),
        );
        const parts: string[] = [];
        let hasErrorIcon = false;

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

        return { text: parts.join(' | '), hasErrorIcon };
      })
      .catch(() => ({ text: '', hasErrorIcon: false }));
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

  // ==================== CÔNG VIỆC 1: AUTO PROMPT (EDITOR + FILMSTRIP) ====================

  private async findVisiblePromptInput(page: Page): Promise<Locator | null> {
    const byPlaceholder = page.getByPlaceholder(
      /Bạn muốn thay đổi điều gì|Mô tả mục tiêu|What/i,
    );
    const phCount = await byPlaceholder.count().catch(() => 0);
    for (let i = 0; i < phCount; i++) {
      const candidate = byPlaceholder.nth(i);
      if (await candidate.isVisible().catch(() => false)) {
        return candidate;
      }
    }

    const fallback = page.locator('textarea, [contenteditable="true"]');
    const count = await fallback.count().catch(() => 0);
    for (let i = 0; i < count; i++) {
      const candidate = fallback.nth(i);
      if (await candidate.isVisible().catch(() => false)) {
        return candidate;
      }
    }
    return null;
  }

  private async configureModelAndRatioInEditor(
    page: Page,
    model: string,
    aspectRatio: string,
    ctrl: TaskController,
  ) {
    const pillBtn = page
      .locator('button, [role="button"]')
      .filter({ hasText: /Nano Banana/i })
      .first();

    if (!(await pillBtn.isVisible().catch(() => false))) {
      return;
    }

    const pillText = (await pillBtn.innerText().catch(() => '')).trim();
    const needsRatio =
      aspectRatio !== 'Gốc' && !pillText.includes(aspectRatio);
    const needsModel = !pillText.toLowerCase().includes(model.toLowerCase());

    if (!needsRatio && !needsModel) {
      return;
    }

    await pillBtn.click({ timeout: 4000 }).catch(() => undefined);
    await this.interruptibleSleep(ctrl, 450);

    const panel = page
      .locator(
        '.flow-model-picker-panel, .cdk-overlay-container .cdk-overlay-pane',
      )
      .last();

    if (needsRatio) {
      const ratioBtn = panel
        .locator('button, [role="radio"], [role="button"]')
        .filter({ hasText: new RegExp(`\\b${aspectRatio}\\b`, 'i') })
        .first();
      if (await ratioBtn.isVisible().catch(() => false)) {
        await ratioBtn.click({ timeout: 3000 }).catch(() => undefined);
        await this.interruptibleSleep(ctrl, 250);
      }
    }

    if (needsModel) {
      const modelDropdown = panel
        .locator('mat-select, [role="combobox"], button')
        .filter({ hasText: /Nano|Imagen/i })
        .first();
      if (await modelDropdown.isVisible().catch(() => false)) {
        await modelDropdown.click({ timeout: 3000 }).catch(() => undefined);
        await this.interruptibleSleep(ctrl, 350);

        const option = page
          .locator(
            '.flow-select-panel [role="option"], .cdk-overlay-container mat-option, .cdk-overlay-container [role="option"], .cdk-overlay-container [role="menuitem"]',
          )
          .filter({ hasText: new RegExp(model, 'i') })
          .first();
        if (await option.isVisible().catch(() => false)) {
          await option.click({ timeout: 3000 }).catch(() => undefined);
          await this.interruptibleSleep(ctrl, 250);
        }
      }
    }

    await this.closeFloatingMenusIfOpen(page);
    await this.interruptibleSleep(ctrl, 250);
  }

  private async submitPromptForOpenEditor(
    page: Page,
    config: FlowTask1Config,
    ctrl: TaskController,
    imageName: string,
  ): Promise<boolean> {
    let promptInput: Locator | null = null;
    for (let i = 0; i < 16; i++) {
      promptInput = await this.findVisiblePromptInput(page);
      if (promptInput) break;
      await this.interruptibleSleep(ctrl, 400);
    }

    if (!promptInput) {
      throw new Error('Không tìm thấy ô nhập câu lệnh Prompt trong màn hình /edit/');
    }

    await this.configureModelAndRatioInEditor(
      page,
      config.model || 'Nano Banana Pro',
      config.aspectRatio || '16:9',
      ctrl,
    );

    const maxAttempts = 4;
    const backoffMs = [12000, 15000, 20000, 20000];

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      await this.checkPauseOrStop(ctrl);

      await promptInput.click({ timeout: 4000 });
      const tagName = await promptInput
        .evaluate((el) => el.tagName.toLowerCase())
        .catch(() => 'textarea');
      if (tagName === 'textarea' || tagName === 'input') {
        await promptInput.fill(config.prompt);
      } else {
        await page.keyboard.press('Control+A').catch(() => undefined);
        await page.keyboard.type(config.prompt, { delay: 10 });
      }
      await this.interruptibleSleep(ctrl, 400);

      const arrowSendBtn = page
        .locator('button:not([disabled])')
        .filter({
          has: page.locator('mat-icon', { hasText: /arrow_forward|send/i }),
        })
        .last();

      const ariaSendBtn = page
        .locator(
          'button[aria-label*="Gửi" i]:not([disabled]), button[aria-label*="Send" i]:not([disabled]), button[aria-label*="Tạo" i]:not([disabled]), button[aria-label*="Generate" i]:not([disabled]), button[type="submit"]:not([disabled])',
        )
        .last();

      if (await arrowSendBtn.isVisible().catch(() => false)) {
        await arrowSendBtn.click({ timeout: 4000 });
      } else if (await ariaSendBtn.isVisible().catch(() => false)) {
        await ariaSendBtn.click({ timeout: 4000 });
      } else {
        await page.keyboard.press('Enter').catch(() => undefined);
      }

      // Chờ 2.5s xác nhận nhận lệnh & không báo quá tải
      await this.interruptibleSleep(ctrl, 2500);

      const errText = await this.hasFlowErrorSnackbar(page);
      if (!errText) {
        return true;
      }

      const waitSec = Math.round(backoffMs[attempt] / 1000);
      this.task1State.step = `⚠️ Quá tải khi gửi "${imageName}", chờ ${waitSec}s thử lại (${attempt + 1}/${maxAttempts})...`;
      this.gateway.emitTask1({ ...this.task1State });
      this.addLog(
        'task1',
        'warn',
        `Phát hiện cảnh báo (${errText}) trên "${imageName}". Tạm chờ ${waitSec}s rồi gửi lại...`,
      );

      await this.interruptibleSleep(ctrl, backoffMs[attempt]);
      const retryBtn = page
        .locator('button, [role="button"]')
        .filter({ hasText: /Thử lại|Tải lại|Retry/i })
        .first();
      if (await retryBtn.isVisible().catch(() => false)) {
        await retryBtn.click().catch(() => undefined);
        await this.interruptibleSleep(ctrl, 2500);
        if (!(await this.hasFlowErrorSnackbar(page))) {
          return true;
        }
      }
    }

    return false;
  }

  private async runTask1AutoPrompt(config: FlowTask1Config) {
    let browser: Browser | null = null;
    const visitedEditIds = new Set<string>();
    const visitedThumbSrcs = new Set<string>();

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

      let lastClickedThumbSrc = await this.rewindFilmstripToStart(
        page,
        config.startFromFirstInFilmstrip ?? true,
        'task1',
        this.task1Ctrl,
      );
      if (lastClickedThumbSrc) visitedThumbSrcs.add(lastClickedThumbSrc);

      let configuredOnce = false;

      while (true) {
        await this.checkPauseOrStop(this.task1Ctrl);
        await this.ensureInsideLockedCollection(
          page,
          lockedCollectionUrl,
          'task1',
          this.task1Ctrl,
        );

        const editId = this.extractEditId(page.url());
        visitedEditIds.add(editId);
        this.task1State.total = Math.max(
          this.task1State.total,
          visitedEditIds.size,
        );

        await this.interruptibleSleep(this.task1Ctrl, 1000);
        const info = await this.readEditorImageInfo(page);
        this.task1State.currentItemName = info.imageName;

        if (
          info.isLoading ||
          (config.skipAiAndExisting && info.isAiGenerated)
        ) {
          this.task1State.skipped += 1;
          this.task1State.step = `⏭️ Bỏ qua "${info.imageName}" (${info.isLoading ? 'đang tạo' : 'đã tạo AI'}).`;
          this.gateway.emitTask1({ ...this.task1State });
          this.addLog('task1', 'info', this.task1State.step);
        } else {
          this.task1State.step = `Đang nhập Prompt cho "${info.imageName}"...`;
          this.gateway.emitTask1({ ...this.task1State });

          const ok = await this.submitPromptForOpenEditor(
            page,
            configuredOnce
              ? config
              : {
                  ...config,
                  model: config.model || 'Nano Banana Pro',
                  aspectRatio: config.aspectRatio || '16:9',
                },
            this.task1Ctrl,
            info.imageName,
          );
          configuredOnce = true;

          if (ok) {
            this.task1State.processed += 1;
            this.addLog(
              'task1',
              'success',
              `Đã gửi Prompt cho "${info.imageName}" (${this.task1State.processed} ảnh).`,
            );
          } else {
            this.task1State.failed += 1;
            this.addLog(
              'task1',
              'error',
              `Không gửi được Prompt cho "${info.imageName}" sau 4 lần thử lại.`,
            );
          }

          this.gateway.emitTask1({ ...this.task1State });
          await this.interruptibleSleep(
            this.task1Ctrl,
            config.delayMs ?? 3000,
          );
        }

        const nextStep = await this.advanceToNextFilmstripImage(
          page,
          visitedEditIds,
          visitedThumbSrcs,
          lastClickedThumbSrc,
          this.task1Ctrl,
        );
        if (!nextStep.moved) {
          break;
        }
        if (nextStep.clickedSrc) {
          lastClickedThumbSrc = nextStep.clickedSrc;
          visitedThumbSrcs.add(nextStep.clickedSrc);
        }
      }

      await this.clickDoneToExitEditor(page);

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
    } finally {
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
    let browser: Browser | null = null;
    try {
      const conn = await this.connectToFlowPage(
        params.cdpUrl || 'http://127.0.0.1:9222',
        params.targetTabId,
      );
      browser = conn.browser;
      await conn.page.goto(url, {
        waitUntil: 'domcontentloaded',
        timeout: 30000,
      });
      await conn.page.bringToFront().catch(() => undefined);
      return { opened: true };
    } finally {
      if (browser) {
        await browser.close().catch(() => undefined);
      }
    }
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
    let fallbackPolicy: FallbackResolutionPolicy =
      config.fallbackPolicy || 'ask';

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

    const emitCounters = () => {
      this.task2State.triggeredCount = triggeredEditIds.size;
      this.task2State.savedCount = saved2KIds.size;
      this.task2State.saved4KCount = saved4KIds.size;
      this.task2State.processed = saved2KIds.size;
      this.task2State.inFlightCount = inFlightMap.size;
      this.task2State.saved1KCount = saved1KIds.size;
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
        await this.ensureInsideLockedCollection(
          page,
          lockedCollectionUrl,
          'task2',
          this.task2Ctrl,
        );
        syncInFlightWithDisk();

        const editUrl = page.url();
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

        if (preExistingFile) {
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
          this.task2State.step = `⏭️ Bỏ qua "${info.imageName}" (ảnh gốc chưa tạo AI)`;
          this.addLog(
            'task2',
            'info',
            `⏭️ Bỏ qua "${info.imageName}" (ảnh gốc chưa tạo AI)`,
          );
          emitCounters();
        } else {
          await waitForConcurrencySlot(page);

          this.task2State.step = `⚡ Đang nâng ${resolution} cho "${info.imageName}" (${inFlightMap.size}/${maxConcurrent} đang chạy)...`;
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
          );

          if (outcome.reloaded) {
            lastClickedThumbSrc = '';
          }

          if (outcome.status === 'skipped_no_2k') {
            this.task2State.skipped += 1;
            this.task2State.step = `⏭️ Bỏ qua "${info.imageName}" (ảnh chưa có bản AI hỗ trợ ${resolution})`;
            this.addLog(
              'task2',
              'info',
              `⏭️ Bỏ qua (ảnh chưa có bản AI hỗ trợ ${resolution}): ${info.imageName}`,
            );
            emitCounters();
          } else if (outcome.status === 'triggered') {
            attemptedMap.set(editId, {
              editId,
              imageName: info.imageName,
              editUrl: page.url(),
              targetRes: resolution,
            });
            triggeredEditIds.add(editId);

            const savedNowFile = findSavedFileForRes(info.imageName, resolution);
            if (outcome.alreadySaved || savedNowFile) {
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
              this.task2State.step = `✅ Đã tải xong ngay ${resolution}: ${info.imageName}`;
              this.addLog(
                'task2',
                'success',
                `✅ Đã lưu xong file ${resolution} về máy: ${info.imageName}`,
              );
            } else {
              inFlightMap.set(editId, {
                editId,
                imageName: info.imageName,
                editUrl: page.url(),
                targetRes: resolution,
                startedAt: Date.now(),
              });
              this.task2State.step = `⚡ Đã vào hàng đợi nâng ${resolution} (${inFlightMap.size}/${maxConcurrent}): ${info.imageName}`;
              this.addLog(
                'task2',
                'success',
                `⚡ Đã vào hàng đợi nâng ${resolution} (${inFlightMap.size}/${maxConcurrent}): ${info.imageName} ➔ Chuyển sang hình tiếp theo!`,
              );
            }

            syncInFlightWithDisk();
            emitCounters();
            await this.interruptibleSleep(this.task2Ctrl, delayMs);
          } else {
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
    } finally {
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
  ): Promise<
    | { status: 'triggered'; reloaded: boolean; alreadySaved: boolean }
    | { status: 'skipped_no_2k'; reloaded: boolean }
    | { status: 'failed'; reloaded: boolean; reason: string }
  > {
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
              await this.dismissFlowSnackbarViaJs(page, this.task2Ctrl);
              return {
                status: 'triggered',
                reloaded,
                alreadySaved: this.hasDownloaded2KFile(
                  watchDir,
                  imageName,
                  resolution,
                ),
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

          // Pha 2 (cửa sổ 3000ms): GIỮ snackbar để bắt dính lỗi "Không tăng được độ phân giải!"
          if (sawUpscaleStart && !sawError) {
            const phase2Deadline = Date.now() + 3000;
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
                  alreadySaved: this.hasDownloaded2KFile(
                    watchDir,
                    imageName,
                    resolution,
                  ),
                };
              }

              await this.interruptibleSleep(this.task2Ctrl, 250);
            }

            if (!sawError) {
              await this.dismissFlowSnackbarViaJs(page, this.task2Ctrl);
              return {
                status: 'triggered',
                reloaded,
                alreadySaved: this.hasDownloaded2KFile(
                  watchDir,
                  imageName,
                  resolution,
                ),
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
