import {
  BadRequestException,
  Injectable,
  Logger,
  Optional,
} from '@nestjs/common';
import axios from 'axios';
import { spawn } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import {
  Browser,
  CDPSession,
  Page,
  Request as PwRequest,
} from 'playwright';
import { ActivityLogService } from '../activity-log/activity-log.service';
import { AiHubService } from '../ai-hub/ai-hub.service';
import { Chrome9222ManagerService } from '../common/chrome-9222-manager.service';
import {
  resolveAppProfileDir,
} from '../common/chrome-profile.util';
import { GeminiClientService } from '../image-tools/gemini-client.service';
import { KeepAwakeJigglerService } from '../overnight-mode/keep-awake-jiggler.service';
import { OvernightModeService } from '../overnight-mode/overnight-mode.service';
import {
  AgodaSorterCacheService,
  CachedAgodaPhotoClassification,
} from './agoda-sorter-cache.service';
import { AsyncJobService } from '../queue/async-job.service';
import { FailureTraceRecorderService } from '../automation-core/failure-trace-recorder.service';
import { AgodaSorterGateway } from './agoda-sorter.gateway';
import { AgodaApiReplaySubservice } from './subservices/agoda-api-replay.subservice';
import { AgodaDomScannerSubservice } from './subservices/agoda-dom-scanner.subservice';
import { AgodaDragExecutorSubservice } from './subservices/agoda-drag-executor.subservice';
import {
  AgodaHostCallbacks,
  AgodaSessionHandle,
  CapturedJsonRequest,
  RawDomAgodaCard,
  RawDomAgodaSection,
} from './subservices/agoda-subservice.types';
import {
  AGODA_ROOM_TIER_META,
  AGODA_TIER_META,
  AgodaCacheClearResponse,
  AgodaCdpStatus,
  AgodaPhotoItem,
  AgodaPhotoSection,
  AgodaPhotoTierKey,
  AgodaRoomTierKey,
  AgodaSectionKind,
  AgodaSorterLogEntry,
  AgodaSorterState,
  AgodaSorterSyncPayload,
  AgodaTabInfo,
  ApplyAgodaOrderDto,
  DEFAULT_AGODA_TIER_ORDER,
  RankAgodaSectionDto,
  ScanAndRankAgodaDto,
} from './agoda-sorter.types';
import {
  AgodaStepTimeoutError,
  analyzeCapturedReorderRequest,
  auditSectionOrderMatch,
  buildAgodaContactSheetPrompt,
  buildAgodaRoomContactSheetPrompt,
  buildContactSheetJpeg,
  buildSectionId,
  computeDirectionalDropPoint,
  computeLisAnchorPlan,
  computeNextLisMoveInstruction,
  computeRankedOrder,
  computeRoomSectionRankedOrder,
  decodeContactSheetAgodaAiRows,
  decodeContactSheetAgodaRoomAiRows,
  extractAgodaPhotoIdFromUrl,
  extractAgodaPropertyId,
  isSafeReorderApiRequest,
  normalizeAgodaImageKey,
  normalizePhotoKey,
  normalizeRoomTierOrder,
  normalizeTierOrder,
  optimizeAgodaThumbUrlForAi,
  parseSectionHeadingText,
  rebuildReorderPayload,
  runWithStepWatchdog,
  verifyLisAnchorMove,
  verifyStrictTargetMove,
} from './agoda-sorter.utils';


const CHROME_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const EMPTY_STATE = (): AgodaSorterState => ({
  jobId: '',
  status: 'idle',
  phase: 'idle',
  phaseProgressPct: 0,
  agodaUrl: '',
  propertyId: '',
  hotelTitle: '',
  step: 'Sẵn sàng kết nối Chrome Port 9222 để quét ảnh Agoda Extranet.',
  totalPhotos: 0,
  rankedPhotos: 0,
  cacheHitsCount: 0,
  cacheMissesCount: 0,
  skippedTailCount: 0,
  elapsedMs: undefined,
  appliedCount: 0,
  totalApplySteps: 0,
  applyMethod: 'none',
  modelsUsed: [],
  tierOrder: [...DEFAULT_AGODA_TIER_ORDER],
  activeSectionId: '',
  sections: [],
  photos: [],
  movedSuccessCount: 0,
  totalMovesNeeded: 0,
  exactMatchesCount: 0,
  auditTotalCount: 0,
  mainPhotoExactMatch: false,
  mainPhotoUpdated: false,
  aiSortLocked: false,
  warningModalDismissed: false,
  dragProtocolUsed: undefined,
  applyWarning: undefined,
  logs: [],
  startedAt: 0,
});


@Injectable()
export class AgodaSorterService {
  private readonly logger = new Logger(AgodaSorterService.name);
  private readonly workingProfileDir = resolveAppProfileDir(
    'google-flow-chrome-profile',
  );

  private state: AgodaSorterState = EMPTY_STATE();
  private cdpState: AgodaCdpStatus = {
    connected: false,
    cdpUrl: 'http://127.0.0.1:9222',
    allTabsCount: 0,
    agodaTabs: [],
    message: 'Chưa kiểm tra cổng kết nối Chrome (9222)',
  };

  private stopRequested = false;
  private activeAbortController: AbortController | null = null;
  private activeCdpBrowser: Browser | null = null;
  private activeCdpSession: CDPSession | null = null;
  private activePage: Page | null = null;
  private activeJobMutex: Promise<void> | null = null;

  constructor(
    private readonly gateway: AgodaSorterGateway,
    private readonly geminiClient: GeminiClientService,
    private readonly cacheService: AgodaSorterCacheService,
    private readonly chrome9222: Chrome9222ManagerService,
    private readonly domScanner: AgodaDomScannerSubservice,
    private readonly dragExecutor: AgodaDragExecutorSubservice,
    private readonly apiReplay: AgodaApiReplaySubservice,
    @Optional() private readonly activityLog?: ActivityLogService,
    @Optional() private readonly aiHub?: AiHubService,
    @Optional() private readonly overnightMode?: OvernightModeService,
    @Optional() private readonly keepAwake?: KeepAwakeJigglerService,
    @Optional() private readonly asyncJob?: AsyncJobService,
    @Optional() private readonly traceRecorder?: FailureTraceRecorderService,
  ) {
    this.gateway.registerStateProvider(() => this.getSyncPayload());
  }

  private createAgodaHost(): AgodaHostCallbacks {
    return {
      addLog: (level, message) => this.addLog(level, message),
      interruptibleSleep: (ms) => this.interruptibleSleep(ms),
      checkStop: () => this.checkStop(),
      isStopRequested: () => this.stopRequested,
      isOvernightEnabled: () => Boolean(this.overnightMode?.isOvernightEnabled()),
      getOvernightDragPauseMs: () =>
        this.overnightMode?.getDeepProfile().agodaDragPauseMs ?? 1200,
      isWarningModalDismissed: () => this.state.warningModalDismissed,
      markWarningModalDismissed: () => {
        this.state.warningModalDismissed = true;
      },
      emitState: () => this.emitState(),
      withSafePage: (session, label, fn) => this.withSafePage(session, label, fn),
      clearAnyDeviceMetricsOverride: (session) => this.clearAnyDeviceMetricsOverride(session),
    };
  }

  clearHotelCache(propertyId?: string): AgodaCacheClearResponse {
    const cleanProp = (propertyId || '').trim();
    const removedCount = this.cacheService.clearHotelCache(cleanProp || undefined);
    const msg = cleanProp
      ? `Đã xóa cache AI của khách sạn #${cleanProp} (${removedCount} ảnh).`
      : `Đã xóa toàn bộ cache AI Agoda (${removedCount} ảnh).`;
    this.addLog('info', msg);
    return {
      cleared: true,
      propertyId: cleanProp || undefined,
      removedCount,
      message: msg,
    };
  }

  getState(): AgodaSorterState {
    return {
      ...this.state,
      modelsUsed: [...this.state.modelsUsed],
      tierOrder: [...this.state.tierOrder],
      sections: this.state.sections.map((sec) => ({
        ...sec,
        photos: sec.photos.map((p) => ({ ...p })),
      })),
      photos: this.state.photos.map((p) => ({ ...p })),
      logs: [...this.state.logs],
    };
  }

  getSyncPayload(): AgodaSorterSyncPayload {
    return {
      state: this.getState(),
      cdp: this.cdpState,
    };
  }

  private emitState(): void {
    this.gateway.emitState(this.getState());
  }

  private addLog(
    level: AgodaSorterLogEntry['level'],
    message: string,
  ): void {
    const entry: AgodaSorterLogEntry = {
      timestamp: new Date().toLocaleTimeString('vi-VN', { hour12: false }),
      level,
      message,
    };
    this.state.logs = [entry, ...this.state.logs].slice(0, 220);
    this.gateway.emitLog(entry);
    this.logger.log(`[${level}] ${message}`);
  }

  private normalizeCdpUrl(raw?: string): string {
    return this.chrome9222.resolveEffectiveCdpUrl(raw);
  }

  private isAgodaExtranetUrl(url: string): boolean {
    const lower = (url || '').toLowerCase();
    return (
      lower.includes('portal.agoda.com') || lower.includes('ycs.agoda.com')
    );
  }

  private isAgodaPhotosUrl(url: string): boolean {
    return (
      this.isAgodaExtranetUrl(url) && /\/setting\/photos|\/photos\//i.test(url)
    );
  }

  private assertNotBusy(): void {
    if (
      this.activeJobMutex ||
      this.state.status === 'scanning' ||
      this.state.status === 'ranking' ||
      this.state.status === 'applying'
    ) {
      throw new BadRequestException(
        'Công cụ Sắp xếp ảnh Agoda đang xử lý hoặc vừa dừng phiên trước. Vui lòng đợi vài giây rồi thử lại.',
      );
    }
  }

  private launchSingleFlightJob(runner: () => Promise<void>): void {
    const runPromise = runner().finally(() => {
      if (this.activeJobMutex === runPromise) {
        this.activeJobMutex = null;
      }
    });
    this.activeJobMutex = runPromise;
    void runPromise;
  }

  private async interruptibleSleep(ms: number): Promise<void> {
    const totalMs = Math.max(0, ms);
    if (this.stopRequested || this.activeAbortController?.signal.aborted) {
      throw new Error('__STOPPED__');
    }
    if (totalMs === 0) return;

    const signal = this.activeAbortController?.signal;
    await new Promise<void>((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | null = null;
      const onAbort = () => {
        if (timer) clearTimeout(timer);
        reject(new Error('__STOPPED__'));
      };
      if (signal) {
        if (signal.aborted) {
          reject(new Error('__STOPPED__'));
          return;
        }
        signal.addEventListener('abort', onAbort, { once: true });
      }
      timer = setTimeout(() => {
        if (signal) signal.removeEventListener('abort', onAbort);
        if (this.stopRequested) reject(new Error('__STOPPED__'));
        else resolve();
      }, totalMs);
    });
  }

  private checkStop(): void {
    if (this.stopRequested || this.activeAbortController?.signal.aborted) {
      throw new Error('__STOPPED__');
    }
  }

  stopCurrentJob(): AgodaSorterState {
    if (
      this.activeJobMutex ||
      this.state.status === 'scanning' ||
      this.state.status === 'ranking' ||
      this.state.status === 'applying'
    ) {
      this.stopRequested = true;
      const abortCtrl = this.activeAbortController;
      const browserToDisconnect = this.activeCdpBrowser;
      const sessionToDetach = this.activeCdpSession;
      const pageToCleanup = this.activePage;

      this.activeCdpBrowser = null;
      this.activeCdpSession = null;
      this.activePage = null;

      abortCtrl?.abort();
      if (sessionToDetach) {
        void sessionToDetach.detach().catch(() => undefined);
      }
      // Ngắt WebSocket CDP ngay lập tức để giải phóng mọi Promise mouse/evaluate đang chờ (không đóng Chrome)
      if (browserToDisconnect) {
        void browserToDisconnect.close().catch(() => undefined);
      }
      if (pageToCleanup && !pageToCleanup.isClosed()) {
        void this.cleanupStaleIsolationDom(pageToCleanup).catch(() => undefined);
      }

      this.state.status = 'stopped';
      this.state.phase = 'idle';
      this.state.step = 'Đã dừng an toàn và ngắt kết nối CDP theo yêu cầu người dùng.';
      this.state.completedAt = Date.now();
      this.addLog('warn', 'Đã nhận lệnh dừng an toàn từ người dùng.');
      this.emitState();
    }
    return this.getState();
  }

  async checkCdpStatus(
    rawCdpUrl?: string,
    preferredTabId?: string,
  ): Promise<AgodaCdpStatus> {
    const cdpUrl = this.normalizeCdpUrl(rawCdpUrl);
    const v = await this.chrome9222.getStatus(cdpUrl);

    if (!v.alive) {
      const res: AgodaCdpStatus = {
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
        port: v.port,
        latencyMs: v.latencyMs,
        cdpUrl: v.cdpUrl,
        allTabsCount: 0,
        agodaTabs: [],
        message: `Chưa phát hiện cửa sổ Chrome làm việc trên cổng ${v.port}.`,
      };
      this.cdpState = res;
      this.gateway.emitCdp(res);
      return res;
    }

    const agodaTabs: AgodaTabInfo[] = v.pages
      .filter((t) => this.isAgodaExtranetUrl(t.url))
      .map((t) => ({
        id: t.id,
        title: t.title || 'Agoda Extranet',
        url: t.url,
        isPhotosPage: this.isAgodaPhotosUrl(t.url),
        propertyId: extractAgodaPropertyId(t.url) || undefined,
      }));

    const selectedTab =
      (preferredTabId && agodaTabs.find((t) => t.id === preferredTabId)) ||
      agodaTabs.find((t) => t.isPhotosPage) ||
      agodaTabs[0];

    if (!v.connected || !v.visible || v.isHeadless || !v.hwnd) {
      const res: AgodaCdpStatus = {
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
        port: v.port,
        latencyMs: v.latencyMs,
        cdpUrl: v.cdpUrl,
        allTabsCount: v.allTabsCount,
        agodaTabs,
        selectedTab,
        message:
          v.errorDetail ||
          v.message ||
          `Cổng Chrome ${v.port} đang bị tiến trình ẩn hoặc không phản hồi CDP. Hệ thống sẽ tự động thu hồi khi chạy hoặc bấm "Khởi động lại Chrome".`,
      };
      this.cdpState = res;
      this.gateway.emitCdp(res);
      return res;
    }

    const res: AgodaCdpStatus = {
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
      port: v.port,
      latencyMs: v.latencyMs,
      cdpUrl: v.cdpUrl,
      allTabsCount: v.allTabsCount,
      agodaTabs,
      selectedTab,
      message: selectedTab
        ? `Đã kết nối Chrome cổng ${v.port} thật (PID=${v.pid}, HWND=${v.hwnd}, ${agodaTabs.length} tab Agoda Extranet)`
        : `Chrome cổng ${v.port} đang mở (PID=${v.pid}, HWND=${v.hwnd}, ${v.allTabsCount} tab) — nhập link Agoda để tự mở tab mới`,
    };
    this.cdpState = res;
    this.gateway.emitCdp(res);
    return res;
  }

  async getActiveAgodaTab(
    rawCdpUrl?: string,
  ): Promise<{ found: boolean; tab?: AgodaTabInfo; message: string }> {
    const status = await this.checkCdpStatus(rawCdpUrl);
    if (!status.connected) {
      return {
        found: false,
        message: `Chưa kết nối được Chrome cổng ${status.port || this.chrome9222.getActiveDebugPort()}.`,
      };
    }
    const chosen = status.selectedTab;
    if (!chosen) {
      return {
        found: false,
        message:
          'Không tìm thấy tab portal.agoda.com nào đang mở trên cửa sổ Chrome làm việc.',
      };
    }
    return {
      found: true,
      tab: chosen,
      message: `Đã lấy link tab Agoda: ${chosen.url}`,
    };
  }

  async launchWorkingChrome(
    rawCdpUrl?: string,
    rawAgodaUrl?: string,
    forceRestart = false,
  ): Promise<AgodaCdpStatus> {
    const cdpUrl = this.normalizeCdpUrl(rawCdpUrl);
    const targetUrl =
      (rawAgodaUrl || '').trim() || 'https://portal.agoda.com/';

    const launched = await this.chrome9222.openOrFocusChrome9222(targetUrl, {
      cdpUrl,
      forceRestart,
      preferredUrlMatcher: (u) => this.isAgodaExtranetUrl(u),
      onLog: (level, msg) => this.addLog(level, msg),
    });

    return this.checkCdpStatus(launched.cdpUrl || this.chrome9222.getActiveCdpUrl());
  }

  async restartWorkingChrome(
    rawCdpUrl?: string,
    rawAgodaUrl?: string,
  ): Promise<AgodaCdpStatus> {
    return this.launchWorkingChrome(rawCdpUrl, rawAgodaUrl, true);
  }

  private async applyAgodaCdpPerformanceBoost(
    page: Page,
  ): Promise<CDPSession | null> {
    try {
      // Đảm bảo trang luôn chạy tự nhiên 1:1 (zoom = 100%, không override viewport, không chặn network)
      await page
        .evaluate(() => {
          if (document.body) document.body.style.zoom = '';
          if (document.documentElement) {
            document.documentElement.style.zoom = '';
          }
          document.getElementById('__his_fast_dnd')?.remove();
          document
            .querySelectorAll('[data-his-hidden-section]')
            .forEach((el) => el.removeAttribute('data-his-hidden-section'));
        })
        .catch(() => undefined);

      await this.domScanner.installAgodaTelemetryShield(page);
      const cdp = await page.context().newCDPSession(page);
      this.activeCdpSession = cdp;
      // Gỡ mọi rule chặn mạng hoặc viewport ảo cũ nếu còn sót lại
      await cdp
        .send('Network.setBlockedURLs', { urls: [] })
        .catch(() => undefined);
      await cdp
        .send('Emulation.clearDeviceMetricsOverride')
        .catch(() => undefined);
      await cdp.send('Page.enable').catch(() => undefined);
      await cdp
        .send('Emulation.setFocusEmulationEnabled', { enabled: true })
        .catch(() => undefined);
      this.addLog(
        'info',
        'Đã kết nối Chrome thật (Viewport tự nhiên 1:1, kích hoạt lá chắn telemetry 200 OK chống lỗi 413, bật Focus Emulation).',
      );
      return cdp;
    } catch {
      return null;
    }
  }

  private async clearAnyDeviceMetricsOverride(
    session?: AgodaSessionHandle | null,
  ): Promise<void> {
    const cdp = session?.cdpSession || this.activeCdpSession;
    if (!cdp) return;
    await cdp.send('Emulation.clearDeviceMetricsOverride').catch(() => undefined);
    if (this.activeCdpSession === cdp) {
      this.activeCdpSession = null;
    }
  }

  /**
   * Tự động xử lý Modal cảnh báo sắp xếp ảnh của Agoda Extranet:
   * "Việc sắp xếp lại ảnh ở đây có thể không phản ánh trên Agoda.com"
   * Tích chọn "Không xem lại" ("Don't show again") nếu chưa tích và bấm nút xanh "Tiếp tục" ("Continue").
   */
  private async dismissAgodaSortWarningModal(page: Page): Promise<{
    found: boolean;
    dismissed: boolean;
    checkedDontShowAgain: boolean;
  }> {
    return this.domScanner.dismissAgodaSortWarningModal(page, this.createAgodaHost());
  }

  private isClosedTargetError(err: unknown): boolean {
    const msg = err instanceof Error ? err.message : String(err ?? '');
    return /Target page, context or browser has been closed|Session closed|Connection closed|Target closed/i.test(
      msg,
    );
  }

  /**
   * Connects to an existing Agoda tab on CDP 9222, applies CDP telemetry-blocking + focus
   * emulation, and ensures the active page belongs to the requested `propertyId`.
   */
  private async connectOrOpenAgodaPage(params: {
    cdpUrl?: string;
    agodaUrl?: string;
    targetTabId?: string;
  }): Promise<{ browser: Browser; page: Page; cdpSession: CDPSession | null }> {
    const cleanCdp = this.normalizeCdpUrl(params.cdpUrl);
    let desiredUrl = (params.agodaUrl || '').trim();
    if (!desiredUrl && this.state.propertyId) {
      desiredUrl = `https://portal.agoda.com/vi-vn/app/setting/photos/${this.state.propertyId}`;
    }
    const launchTarget = this.isAgodaExtranetUrl(desiredUrl)
      ? desiredUrl
      : 'https://portal.agoda.com/';

    const healthyStatus = await this.chrome9222.ensureHealthyBrowser(
      launchTarget,
      {
        cdpUrl: cleanCdp,
        preferredUrlMatcher: (u) => this.isAgodaExtranetUrl(u),
        onLog: (level, msg) => this.addLog(level, msg),
      },
    );
    void this.checkCdpStatus(healthyStatus.cdpUrl).catch(() => undefined);

    const conn = await this.chrome9222.connectCdpBrowser({
      cdpUrl: healthyStatus.cdpUrl,
      autoHeal: false,
      timeoutMs: 30000,
    });
    const browser = conn.browser;
    this.activeCdpBrowser = browser;
    let cdpSession: CDPSession | null = null;

    try {
      const context = browser.contexts()[0];
      if (!context) {
        throw new BadRequestException(
          'Chrome làm việc đang chạy nhưng không có cửa sổ trình duyệt nào hoạt động.',
        );
      }

      const pages = browser.contexts().flatMap((ctx) => ctx.pages());
      const desiredPropId = extractAgodaPropertyId(desiredUrl);

      let chosenPage: Page | undefined;

      // 1. Khi đã có desiredPropId -> ưu tiên tìm đúng tab đang mở đúng mã khách sạn đó
      if (desiredPropId) {
        chosenPage = pages.find(
          (p) =>
            !p.isClosed() &&
            this.isAgodaExtranetUrl(p.url()) &&
            extractAgodaPropertyId(p.url()) === desiredPropId,
        );
      }

      // 2. Chỉ dùng targetTabId nếu không mâu thuẫn với desiredPropId
      if (!chosenPage && params.targetTabId) {
        for (const p of pages) {
          if (p.isClosed() || !this.isAgodaExtranetUrl(p.url())) continue;
          try {
            const cdp = await p.context().newCDPSession(p);
            const info = (await cdp.send('Target.getTargetInfo')) as {
              targetInfo?: { targetId?: string };
            };
            await cdp.detach().catch(() => undefined);
            if (info?.targetInfo?.targetId === params.targetTabId) {
              const tabPropId = extractAgodaPropertyId(p.url());
              if (!desiredPropId || tabPropId === desiredPropId || !tabPropId) {
                chosenPage = p;
              }
              break;
            }
          } catch {
            // Bỏ qua nếu không lấy được targetId
          }
        }
      }

      // 3. Dùng lại tab Agoda sẵn có hoặc tab trống vừa mở sau Auto-Heal (tuyệt đối không đóng/chiếm tab Google Flow)
      if (!chosenPage) {
        chosenPage =
          pages.find((p) => !p.isClosed() && this.isAgodaPhotosUrl(p.url())) ||
          pages.find((p) => !p.isClosed() && this.isAgodaExtranetUrl(p.url())) ||
          pages.find(
            (p) =>
              !p.isClosed() &&
              (/^(?:about:blank|chrome:\/\/newtab\/?)/i.test(p.url()) ||
                p.url() === ''),
          );
      }

      const waitUntilTargetPropertyRendered = async (
        page: Page,
        targetPropId: string,
      ): Promise<void> => {
        // Tuyệt đối không chờ networkidle (Agoda spam analytics gây treo hàng chục giây)
        const deadline = Date.now() + 12000;
        while (Date.now() < deadline) {
          this.checkStop();
          if (page.isClosed()) return;
          if (await this.isAgodaLoginRequired(page)) return;
          const curPropId = extractAgodaPropertyId(page.url());
          const propMatched = !targetPropId || curPropId === targetPropId;
          const hasRenderedContent = await page
            .evaluate(() => {
              const hasImgs = Array.from(document.querySelectorAll('img')).some(
                (im) => {
                  const src =
                    im.currentSrc ||
                    im.src ||
                    im.getAttribute('data-src') ||
                    '';
                  const r = im.getBoundingClientRect();
                  return Boolean(src) && r.width >= 95 && r.height >= 70;
                },
              );
              if (hasImgs) return true;
              return /\(\s*\d+\s*\)/.test(
                document.body?.innerText?.slice(0, 1500) || '',
              );
            })
            .catch(() => false);
          if (propMatched && hasRenderedContent) {
            return;
          }
          await this.interruptibleSleep(200);
        }
      };

      if (!chosenPage) {
        if (!desiredUrl || !this.isAgodaExtranetUrl(desiredUrl)) {
          throw new BadRequestException(
            'Chưa thấy tab portal.agoda.com nào trên Chrome làm việc. Vui lòng nhập link trang ảnh Agoda (VD: https://portal.agoda.com/vi-vn/app/setting/photos/...) để hệ thống tự mở tab mới.',
          );
        }
        this.addLog(
          'info',
          `Đang mở tab mới tới ${desiredUrl} (giữ nguyên các tab Google Flow hiện có)...`,
        );
        chosenPage = await context.newPage();
        cdpSession = await this.applyAgodaCdpPerformanceBoost(chosenPage);
        await chosenPage.bringToFront().catch(() => undefined);
        await chosenPage.goto(desiredUrl, {
          waitUntil: 'domcontentloaded',
          timeout: 25000,
        });
        await waitUntilTargetPropertyRendered(chosenPage, desiredPropId);
      } else {
        cdpSession = await this.applyAgodaCdpPerformanceBoost(chosenPage);
        const currentUrlNow = chosenPage.url();
        const currentTabPropId = extractAgodaPropertyId(currentUrlNow);
        const currentCleanUrl = currentUrlNow.replace(/\/+$/, '');
        const desiredCleanUrl = desiredUrl.replace(/\/+$/, '');
        const desiredIsPhotos = this.isAgodaPhotosUrl(desiredUrl);
        const currentIsPhotos = this.isAgodaPhotosUrl(currentUrlNow);
        const needForceGoto = Boolean(
          desiredUrl &&
            this.isAgodaExtranetUrl(desiredUrl) &&
            (!this.isAgodaExtranetUrl(currentUrlNow) ||
              (desiredIsPhotos && !currentIsPhotos) ||
              (desiredPropId && currentTabPropId !== desiredPropId) ||
              (!desiredPropId && currentCleanUrl !== desiredCleanUrl)),
        );

        await chosenPage.bringToFront().catch(() => undefined);
        if (needForceGoto) {
          this.addLog(
            'info',
            `Đang điều hướng bắt buộc sang Khách sạn #${desiredPropId || 'mới'}: ${desiredUrl}...`,
          );
          await chosenPage.goto(desiredUrl, {
            waitUntil: 'domcontentloaded',
            timeout: 25000,
          });
          await waitUntilTargetPropertyRendered(chosenPage, desiredPropId);
          const confirmedTitle = await chosenPage.title().catch(() => '');
          this.addLog(
            'success',
            `Đã xác nhận đúng trang Khách sạn #${
              extractAgodaPropertyId(chosenPage.url()) || desiredPropId
            } (${confirmedTitle || 'Agoda Extranet'}).`,
          );
        } else {
          await waitUntilTargetPropertyRendered(chosenPage, desiredPropId);
        }
      }

      await chosenPage.bringToFront().catch(() => undefined);
      await this.interruptibleSleep(200);
      return { browser, page: chosenPage, cdpSession };
    } catch (err) {
      if (this.activeCdpBrowser === browser) {
        this.activeCdpBrowser = null;
      }
      if (cdpSession) {
        await cdpSession.detach().catch(() => undefined);
      }
      await conn.disconnect();
      throw err;
    }
  }

  private async withSafePage<T>(
    session: AgodaSessionHandle,
    label: string,
    fn: (page: Page) => Promise<T>,
  ): Promise<T> {
    this.checkStop();
    try {
      if (session.page.isClosed()) {
        throw new Error('Target page, context or browser has been closed');
      }
      return await fn(session.page);
    } catch (err) {
      this.checkStop();
      if (!this.isClosedTargetError(err)) {
        throw err;
      }

      this.addLog(
        'warn',
        `Phát hiện mất kết nối CDP trong bước [${label}] — Đang thử tự kết nối lại tab Agoda trên Chrome làm việc...`,
      );
      if (session.cdpSession) {
        await session.cdpSession.detach().catch(() => undefined);
        session.cdpSession = null;
      }
      if (session.browser) {
        await session.browser.close().catch(() => undefined);
        session.browser = null;
      }

      try {
        const reconnected = await this.connectOrOpenAgodaPage({
          cdpUrl: session.cdpUrl,
          agodaUrl: session.agodaUrl,
          targetTabId: session.targetTabId,
        });
        session.browser = reconnected.browser;
        session.page = reconnected.page;
        session.cdpSession = reconnected.cdpSession;
        this.addLog(
          'success',
          'Đã kết nối lại thành công tab Agoda trên Chrome làm việc! Tiếp tục xử lý...',
        );
        return await fn(session.page);
      } catch (reconnErr) {
        const reason =
          reconnErr instanceof Error ? reconnErr.message : String(reconnErr);
        throw new Error(
          `Tab Agoda trên Chrome Port 9222 đã bị đóng hoặc mất kết nối CDP (${reason}). Tiến trình đã dừng an toàn — vui lòng mở lại tab Agoda rồi chạy lại.`,
        );
      }
    }
  }

  private async isAgodaLoginRequired(page: Page): Promise<boolean> {
    return this.domScanner.isAgodaLoginRequired(page);
  }

  private async ensureAllPhotosTabActive(page: Page): Promise<string> {
    return this.domScanner.ensureAllPhotosTabActive(page, this.createAgodaHost());
  }

  /**
   * Priority 1: Directly extracts photo lists & section metadata from React Fiber / Props
   * without waiting for DOM lazy-loading or scrolling through hundreds of photos.
   */
  private async extractAgodaSectionsFromReactFiber(
    page: Page,
  ): Promise<RawDomAgodaSection[] | null> {
    return this.domScanner.extractAgodaSectionsFromReactFiber(page);
  }

  /**
   * O(N) Section-Scoped DOM scanner running strictly at native 1:1 scale (zoom = 100%)
   * and reading lazy URL attributes (`data-src`, `data-original`, `srcset`) immediately.
   */
  private async scanLiveAgodaSections(
    page: Page,
    options?: { includeHeadingStubs?: boolean },
  ): Promise<RawDomAgodaSection[]> {
    return this.domScanner.scanLiveAgodaSections(page, options);
  }

  /**
   * Ultra-fast scoped scanner (< 3s typical, 12s hard cap):
   * - Priority 1: Direct React Fiber / Props extraction (0 scroll)
   * - Priority 2: Temporary `zoom = 0.35` + short Node-controlled scroll ticks
   *   scoped strictly to the bottom boundary of `[Ảnh cơ sở lưu trú]` (NEVER scrolls
   *   through hundreds of room-type photos below).
   */
  private async preloadPropertySectionFast(
    session: AgodaSessionHandle,
  ): Promise<RawDomAgodaSection[]> {
    return this.domScanner.preloadPropertySectionFast(session, this.createAgodaHost(), (p) => this.cleanupStaleIsolationDom(p));
  }

  private async fetchThumbnailBuffers(
    page: Page | null,
    cards: Array<{ thumbUrl: string }>,
    signal: AbortSignal,
  ): Promise<Array<Buffer | null>> {
    return this.domScanner.fetchThumbnailBuffers(page, cards, signal, this.createAgodaHost());
  }

  async proxyThumbnail(
    rawUrl: string,
  ): Promise<{ buffer: Buffer; contentType: string }> {
    return this.domScanner.proxyThumbnail(rawUrl);
  }

  private async rankSectionPhotosWithGemini(params: {
    page: Page | null;
    propertyId: string;
    section: RawDomAgodaSection | AgodaPhotoSection;
    cards: Array<{
      currentIndex: number;
      thumbUrl: string;
      canonicalUrlKey: string;
      photoId: string;
      isMainPhoto: boolean;
    }>;
    apiKey: string;
    tierOrder: AgodaPhotoTierKey[];
    roomTierOrder: AgodaRoomTierKey[];
    forceReanalyze?: boolean;
  }): Promise<{ rankedPhotos: AgodaPhotoItem[]; modelsUsed: string[] }> {
    const {
      page,
      propertyId,
      section,
      cards,
      apiKey,
      tierOrder,
      roomTierOrder,
      forceReanalyze,
    } = params;

    const isRoom = section.kind === 'room';
    if (forceReanalyze && propertyId) {
      const removed = this.cacheService.clearHotelCache(propertyId);
      this.addLog(
        'info',
        `Đã xóa cache khách sạn #${propertyId} (${removed} ảnh) để phân tích AI mới từ đầu.`,
      );
    }

    // Bước 1: Kiểm tra Cache bền vững theo hotelId + photoId/canonicalUrlKey (0ms)
    this.state.phase = 'scanning_cache';
    const resultItems: Array<AgodaPhotoItem | null> = new Array(cards.length).fill(
      null,
    );
    const uncachedIndices: number[] = [];

    for (let idx = 0; idx < cards.length; idx++) {
      const card = cards[idx];
      const resolvedPhotoId =
        card.photoId || extractAgodaPhotoIdFromUrl(card.thumbUrl);
      const canonicalUrlKey =
        card.canonicalUrlKey || normalizeAgodaImageKey(card.thumbUrl);
      const uniqueId =
        resolvedPhotoId ||
        `${section.sectionId}_${canonicalUrlKey}` ||
        `${section.sectionId}_idx_${card.currentIndex}`;

      const cached =
        !forceReanalyze && propertyId
          ? this.cacheService.getCachedEntry(
              propertyId,
              resolvedPhotoId,
              canonicalUrlKey,
              section.kind,
            )
          : null;

      if (cached) {
        resultItems[idx] = {
          id: uniqueId,
          photoId: resolvedPhotoId,
          sectionId: section.sectionId,
          sectionTitle: section.sectionTitle,
          sectionKind: section.kind,
          currentIndex: card.currentIndex,
          targetIndex: card.currentIndex,
          thumbUrl: card.thumbUrl,
          canonicalUrlKey,
          isMainPhoto: card.isMainPhoto,
          tier: cached.tier,
          roomTier: isRoom
            ? cached.roomTier || 'room_4_bathroom_other'
            : undefined,
          subScore: cached.subScore,
          isNightShot: cached.isNightShot,
          aiReason: `${cached.aiReason} (Cache)`,
        };
      } else {
        uncachedIndices.push(idx);
      }
    }

    const cacheHits = cards.length - uncachedIndices.length;
    const cacheMisses = uncachedIndices.length;
    this.state.cacheHitsCount = cacheHits;
    this.state.cacheMissesCount = cacheMisses;
    this.state.rankedPhotos = cacheHits;
    this.state.phaseProgressPct = cacheMisses === 0 ? 100 : 15;
    this.emitState();

    this.addLog(
      cacheHits > 0 ? 'success' : 'info',
      `Đã dùng lại cache ${cacheHits}/${cards.length} ảnh (0ms), cần phân tích mới ${cacheMisses} ảnh.`,
    );

    const modelSet = new Set<string>(this.state.modelsUsed);

    const apiAllowed = this.aiHub
      ? this.aiHub.isWorkflowEnabled('tool_agoda_sorter_audit', apiKey)
      : this.geminiClient.hasAnyActiveKey(apiKey);

    if (cacheMisses > 0 && !apiAllowed) {
      this.addLog(
        'warn',
        `Công tắc API Agoda đang TẮT — dùng ${cacheHits} ảnh Cache và giữ thứ tự mặc định cho ${cacheMisses} ảnh chưa phân tích (0 Token).`,
      );
      for (const origIdx of uncachedIndices) {
        const card = cards[origIdx];
        const resolvedPhotoId =
          card.photoId || extractAgodaPhotoIdFromUrl(card.thumbUrl);
        const canonicalUrlKey =
          card.canonicalUrlKey || normalizeAgodaImageKey(card.thumbUrl);
        const uniqueId =
          resolvedPhotoId ||
          `${section.sectionId}_${canonicalUrlKey}` ||
          `${section.sectionId}_idx_${card.currentIndex}`;
        resultItems[origIdx] = {
          id: uniqueId,
          photoId: resolvedPhotoId,
          sectionId: section.sectionId,
          sectionTitle: section.sectionTitle,
          sectionKind: section.kind,
          currentIndex: card.currentIndex,
          targetIndex: card.currentIndex,
          thumbUrl: card.thumbUrl,
          canonicalUrlKey,
          isMainPhoto: card.isMainPhoto,
          tier: '7_rooms_other',
          roomTier: isRoom ? 'room_4_bathroom_other' : undefined,
          subScore: 50 + card.currentIndex,
          isNightShot: false,
          aiReason: 'API TẮT — Giữ mặc định Offline',
        };
      }
      this.state.rankedPhotos = cards.length;
      this.state.phaseProgressPct = 100;
      this.emitState();
    } else if (cacheMisses > 0) {
      this.state.phase = 'ai_contact_sheet';
      this.state.step = `Đang tải ${cacheMisses} thumbnail nhẹ để ghép Contact Sheet 5x4 (20 ảnh/tấm)...`;
      this.emitState();

      const uncachedCards = uncachedIndices.map((i) => cards[i]);
      const resizedBuffers = await this.fetchThumbnailBuffers(
        page,
        uncachedCards,
        this.activeAbortController!.signal,
      );
      this.checkStop();

      const BATCH_SIZE = 20;
      const totalBatches = Math.ceil(uncachedCards.length / BATCH_SIZE);
      let completedBatches = 0;
      let doneUncachedCount = 0;
      let nextBatchCursor = 0;
      const CONCURRENCY = Math.min(4, totalBatches);

      const batchWorker = async () => {
        while (true) {
          if (this.stopRequested) return;
          const b = nextBatchCursor++;
          if (b >= totalBatches) return;

          const startIdx = b * BATCH_SIZE;
          const endIdx = Math.min(uncachedCards.length, startIdx + BATCH_SIZE);
          const batchLen = endIdx - startIdx;
          const batchTiles = resizedBuffers.slice(startIdx, endIdx);

          let contactSheetBuf: Buffer | null = null;
          try {
            contactSheetBuf = await buildContactSheetJpeg(batchTiles, {
              cols: 5,
              tileWidth: 300,
              tileHeight: 225,
              quality: 70,
            });
          } catch {
            contactSheetBuf = null;
          }

          const promptText = isRoom
            ? buildAgodaRoomContactSheetPrompt(
                batchLen,
                section.sectionTitle,
                5,
              )
            : buildAgodaContactSheetPrompt(batchLen, 5);

          const parts: unknown[] = [{ text: promptText }];
          if (contactSheetBuf) {
            parts.push({
              inlineData: {
                mimeType: 'image/jpeg',
                data: contactSheetBuf.toString('base64'),
              },
            });
          }

          let usedModelLabel = '';
          const cacheUpserts: CachedAgodaPhotoClassification[] = [];

          if (isRoom) {
            let decoded = new Map<
              number,
              ReturnType<typeof decodeContactSheetAgodaRoomAiRows> extends Map<
                number,
                infer V
              >
                ? V
                : never
            >();
            if (contactSheetBuf) {
              try {
                const resp = this.aiHub
                  ? await this.aiHub.generateJsonForWorkflow(
                      'tool_agoda_sorter_audit',
                      parts,
                      {
                        profile: 'vision_bulk',
                        apiKey: apiKey || undefined,
                        timeoutMs: 8_000,
                        maxAttempts: 12,
                        temperature: 0,
                        maxOutputTokens: 1200,
                        disableThinking: true,
                        signal: this.activeAbortController?.signal,
                        onCongestion: ({ model, status, reason }) => {
                          this.addLog(
                            'warn',
                            `[Ma trận Batch ${b + 1}/${totalBatches}] Slot ${model} (${status ?? reason}) — khóa tạm slot đó, chuyển ngay sang Key/Model khỏe...`,
                          );
                        },
                      },
                    )
                  : await this.geminiClient.generateJsonContent(parts, {
                      apiKey: apiKey || undefined,
                      timeoutMs: 8_000,
                      maxAttempts: 12,
                      temperature: 0,
                      maxOutputTokens: 1200,
                      disableThinking: true,
                      signal: this.activeAbortController?.signal,
                      onCongestion: ({ model, status, reason }) => {
                        this.addLog(
                          'warn',
                          `[Ma trận Batch ${b + 1}/${totalBatches}] Slot ${model} (${status ?? reason}) — khóa tạm slot đó, chuyển ngay sang Key/Model khỏe...`,
                        );
                      },
                    });
                usedModelLabel = resp.shortLabel || resp.model;
                modelSet.add(usedModelLabel);
                decoded = decodeContactSheetAgodaRoomAiRows(
                  resp.json,
                  batchLen,
                );
              } catch (err) {
                if (this.stopRequested) throw new Error('__STOPPED__');
                this.addLog(
                  'warn',
                  `[Contact Sheet Room Batch ${b + 1}/${totalBatches}] lỗi (${
                    err instanceof Error ? err.message : String(err)
                  }) — giữ mặc định để chỉnh tay.`,
                );
              }
            }

            for (let localIdx = 0; localIdx < batchLen; localIdx++) {
              const origIdx = uncachedIndices[startIdx + localIdx];
              const card = cards[origIdx];
              const ai = decoded.get(localIdx);
              const resolvedPhotoId =
                card.photoId || extractAgodaPhotoIdFromUrl(card.thumbUrl);
              const canonicalUrlKey =
                card.canonicalUrlKey || normalizeAgodaImageKey(card.thumbUrl);
              const uniqueId =
                resolvedPhotoId ||
                `${section.sectionId}_${canonicalUrlKey}` ||
                `${section.sectionId}_idx_${card.currentIndex}`;

              const built: AgodaPhotoItem = {
                id: uniqueId,
                photoId: resolvedPhotoId,
                sectionId: section.sectionId,
                sectionTitle: section.sectionTitle,
                sectionKind: section.kind,
                currentIndex: card.currentIndex,
                targetIndex: card.currentIndex,
                thumbUrl: card.thumbUrl,
                canonicalUrlKey,
                isMainPhoto: card.isMainPhoto,
                tier: '7_rooms_other',
                roomTier: ai?.roomTier || 'room_4_bathroom_other',
                subScore: ai?.subScore ?? 75,
                isNightShot: ai?.isNightShot ?? false,
                aiReason: ai?.reason || 'Chưa phân tích được, giữ mặc định',
              };
              resultItems[origIdx] = built;

              if (ai && propertyId) {
                cacheUpserts.push({
                  photoKey: this.cacheService.buildStablePhotoKey(
                    resolvedPhotoId,
                    canonicalUrlKey,
                  ),
                  photoId: resolvedPhotoId || undefined,
                  canonicalUrlKey,
                  sectionKind: section.kind,
                  tier: built.tier,
                  roomTier: built.roomTier,
                  subScore: built.subScore,
                  isNightShot: built.isNightShot,
                  aiReason: built.aiReason,
                  modelUsed: usedModelLabel,
                  cachedAt: Date.now(),
                });
              }
            }
          } else {
            let decoded = new Map<
              number,
              ReturnType<typeof decodeContactSheetAgodaAiRows> extends Map<
                number,
                infer V
              >
                ? V
                : never
            >();
            if (contactSheetBuf) {
              try {
                const resp = this.aiHub
                  ? await this.aiHub.generateJsonForWorkflow(
                      'tool_agoda_sorter_audit',
                      parts,
                      {
                        profile: 'vision_bulk',
                        apiKey: apiKey || undefined,
                        timeoutMs: 8_000,
                        maxAttempts: 12,
                        temperature: 0,
                        maxOutputTokens: 1200,
                        disableThinking: true,
                        signal: this.activeAbortController?.signal,
                        onCongestion: ({ model, status, reason }) => {
                          this.addLog(
                            'warn',
                            `[Ma trận Batch ${b + 1}/${totalBatches}] Slot ${model} (${status ?? reason}) — khóa tạm slot đó, chuyển ngay sang Key/Model khỏe...`,
                          );
                        },
                      },
                    )
                  : await this.geminiClient.generateJsonContent(parts, {
                      apiKey: apiKey || undefined,
                      timeoutMs: 8_000,
                      maxAttempts: 12,
                      temperature: 0,
                      maxOutputTokens: 1200,
                      disableThinking: true,
                      signal: this.activeAbortController?.signal,
                      onCongestion: ({ model, status, reason }) => {
                        this.addLog(
                          'warn',
                          `[Ma trận Batch ${b + 1}/${totalBatches}] Slot ${model} (${status ?? reason}) — khóa tạm slot đó, chuyển ngay sang Key/Model khỏe...`,
                        );
                      },
                    });
                usedModelLabel = resp.shortLabel || resp.model;
                modelSet.add(usedModelLabel);
                decoded = decodeContactSheetAgodaAiRows(resp.json, batchLen);
              } catch (err) {
                if (this.stopRequested) throw new Error('__STOPPED__');
                this.addLog(
                  'warn',
                  `[Contact Sheet Batch ${b + 1}/${totalBatches}] lỗi (${
                    err instanceof Error ? err.message : String(err)
                  }) — gán tạm nhóm 7.`,
                );
              }
            }

            for (let localIdx = 0; localIdx < batchLen; localIdx++) {
              const origIdx = uncachedIndices[startIdx + localIdx];
              const card = cards[origIdx];
              const ai = decoded.get(localIdx);
              const resolvedPhotoId =
                card.photoId || extractAgodaPhotoIdFromUrl(card.thumbUrl);
              const canonicalUrlKey =
                card.canonicalUrlKey || normalizeAgodaImageKey(card.thumbUrl);
              const uniqueId =
                resolvedPhotoId ||
                `${section.sectionId}_${canonicalUrlKey}` ||
                `${section.sectionId}_idx_${card.currentIndex}`;

              const built: AgodaPhotoItem = {
                id: uniqueId,
                photoId: resolvedPhotoId,
                sectionId: section.sectionId,
                sectionTitle: section.sectionTitle,
                sectionKind: section.kind,
                currentIndex: card.currentIndex,
                targetIndex: card.currentIndex,
                thumbUrl: card.thumbUrl,
                canonicalUrlKey,
                isMainPhoto: card.isMainPhoto,
                tier: ai?.tier || '7_rooms_other',
                subScore: ai?.subScore ?? 75,
                isNightShot: ai?.isNightShot ?? false,
                aiReason: ai?.reason || 'Chưa phân tích được, giữ mặc định',
              };
              resultItems[origIdx] = built;

              if (ai && propertyId) {
                cacheUpserts.push({
                  photoKey: this.cacheService.buildStablePhotoKey(
                    resolvedPhotoId,
                    canonicalUrlKey,
                  ),
                  photoId: resolvedPhotoId || undefined,
                  canonicalUrlKey,
                  sectionKind: section.kind,
                  tier: built.tier,
                  subScore: built.subScore,
                  isNightShot: built.isNightShot,
                  aiReason: built.aiReason,
                  modelUsed: usedModelLabel,
                  cachedAt: Date.now(),
                });
              }
            }
          }

          if (cacheUpserts.length > 0 && propertyId) {
            this.cacheService.upsertEntries(propertyId, cacheUpserts);
          }

          completedBatches += 1;
          doneUncachedCount += batchLen;
          const pct = Math.min(
            98,
            18 + Math.round((doneUncachedCount / cacheMisses) * 80),
          );
          this.state.rankedPhotos = cacheHits + doneUncachedCount;
          this.state.phaseProgressPct = pct;
          this.state.modelsUsed = Array.from(modelSet);
          this.state.step = `[AI Contact Sheet 5x4 Batch ${completedBatches}/${totalBatches}] Xong ${doneUncachedCount}/${cacheMisses} ảnh mới (${usedModelLabel || 'Fallback'})...`;
          this.addLog(
            'info',
            `[AI Contact Sheet Batch ${completedBatches}/${totalBatches}] Hoàn tất 5x4 (${batchLen} ảnh • ${usedModelLabel || 'Fallback'}).`,
          );
          this.emitState();
        }
      };

      await Promise.all(
        Array.from({ length: CONCURRENCY }, () => batchWorker()),
      );
      this.checkStop();
    }

    const finalItems = resultItems.filter((x): x is AgodaPhotoItem =>
      Boolean(x),
    );
    const rankedPhotos = isRoom
      ? computeRoomSectionRankedOrder(finalItems, roomTierOrder)
      : computeRankedOrder(finalItems, tierOrder);

    return {
      rankedPhotos,
      modelsUsed: Array.from(modelSet),
    };
  }

  async startScanAndRank(
    dto: ScanAndRankAgodaDto,
  ): Promise<AgodaSorterState> {
    this.assertNotBusy();
    const explicitKey = (dto?.geminiApiKey || '').trim();
    const apiKey = this.geminiClient.resolveEffectiveKey(explicitKey);
    if (!this.aiHub && !this.geminiClient.hasAnyActiveKey(explicitKey)) {
      throw new BadRequestException(
        'Chưa có API Key Gemini nào được kích hoạt. Vui lòng bật hoặc thêm Key trong Quản lý 6 API Keys.',
      );
    }

    this.stopRequested = false;
    this.activeAbortController = new AbortController();

    const tierOrder = normalizeTierOrder(dto?.tierOrder);
    const initialPropId = extractAgodaPropertyId(dto?.agodaUrl || '');

    this.state = {
      jobId: `agoda_scan_${Date.now()}`,
      status: 'scanning',
      phase: 'scanning_cache',
      phaseProgressPct: 5,
      agodaUrl: (dto?.agodaUrl || '').trim(),
      propertyId: initialPropId,
      hotelTitle: '',
      step: 'Đang kết nối Chrome Port 9222 & bật CDP Performance Boost...',
      totalPhotos: 0,
      rankedPhotos: 0,
      cacheHitsCount: 0,
      cacheMissesCount: 0,
      skippedTailCount: 0,
      elapsedMs: undefined,
      appliedCount: 0,
      totalApplySteps: 0,
      applyMethod: 'none',
      modelsUsed: [],
      tierOrder,
      activeSectionId: '',
      sections: [],
      photos: [],
      movedSuccessCount: 0,
      totalMovesNeeded: 0,
      exactMatchesCount: 0,
      auditTotalCount: 0,
      mainPhotoExactMatch: false,
      mainPhotoUpdated: false,
      aiSortLocked: false,
      warningModalDismissed: false,
      dragProtocolUsed: undefined,
      applyWarning: undefined,
      logs: [],
      startedAt: Date.now(),
    };
    this.emitState();
    this.addLog(
      'info',
      `[Quét danh sách & kiểm tra Cache] Kết nối Khách sạn ${
        initialPropId ? `#${initialPropId}` : 'Agoda'
      }${
        dto?.forceReanalyze
          ? ' (Chế độ Xóa cache & phân tích lại từ đầu)'
          : ' (Giữ nguyên cache đĩa để dùng lại ảnh cũ)'
      }...`,
    );

    this.launchSingleFlightJob(() =>
      this.runScanAndRank(dto, apiKey, tierOrder),
    );
    return this.getState();
  }

  private async runScanAndRank(
    dto: ScanAndRankAgodaDto,
    apiKey: string,
    tierOrder: AgodaSorterState['tierOrder'],
  ): Promise<void> {
    let session: AgodaSessionHandle | null = null;
    try {
      const conn = await this.connectOrOpenAgodaPage({
        cdpUrl: dto?.cdpUrl,
        agodaUrl: dto?.agodaUrl,
        targetTabId: dto?.targetTabId,
      });
      session = {
        browser: conn.browser,
        page: conn.page,
        cdpSession: conn.cdpSession,
        cdpUrl: dto?.cdpUrl,
        agodaUrl: dto?.agodaUrl,
        targetTabId: dto?.targetTabId,
      };

      const currentUrl = session.page.url();
      this.state.agodaUrl = currentUrl;
      this.state.propertyId =
        extractAgodaPropertyId(currentUrl) || this.state.propertyId;
      session.agodaUrl = currentUrl;
      this.emitState();

      if (await this.isAgodaLoginRequired(session.page)) {
        await session.page.bringToFront().catch(() => undefined);
        this.chrome9222.focusWindowByPort(this.chrome9222.getActiveDebugPort());
        this.state.status = 'login_required';
        this.state.phase = 'idle';
        this.state.step =
          'Đã mở cửa sổ Chrome làm việc. Vui lòng đăng nhập tài khoản Agoda Extranet trên cửa sổ vừa hiện ra rồi bấm Quét lại.';
        this.state.completedAt = Date.now();
        this.state.elapsedMs = this.state.completedAt - this.state.startedAt;
        this.addLog('warn', this.state.step);
        this.emitState();
        return;
      }

      const hotelTitle = await this.withSafePage(
        session,
        'Kích hoạt tab Mọi ảnh',
        (page) => this.ensureAllPhotosTabActive(page),
      );
      this.state.hotelTitle = hotelTitle;
      this.state.phaseProgressPct = 10;
      this.state.step = `Đang đọc nhanh danh sách ảnh trong [Ảnh cơ sở lưu trú] (${hotelTitle})...`;
      this.emitState();

      const domSections = await this.preloadPropertySectionFast(session);
      this.checkStop();

      const totalAllRaw = domSections.reduce(
        (acc, sec) => acc + sec.cards.length,
        0,
      );
      if (domSections.length === 0 || totalAllRaw === 0) {
        throw new Error(
          `Không phát hiện ảnh nào trong lưới "Mọi ảnh" tại ${session.page.url()}. Hãy đảm bảo đang mở đúng trang Quản lý Ảnh (Mọi ảnh) của khách sạn trên Agoda Extranet.`,
        );
      }

      const builtSections: AgodaPhotoSection[] = domSections.map((sec) => ({
        sectionId: sec.sectionId,
        sectionTitle: sec.sectionTitle,
        kind: sec.kind,
        expectedCount: sec.expectedCount ?? sec.cards.length,
        domSectionIndex: sec.domSectionIndex,
        aiRanked: false,
        photos: sec.cards.map((card) => {
          const resolvedPhotoId =
            card.photoId || extractAgodaPhotoIdFromUrl(card.thumbUrl);
          const canonicalUrlKey =
            card.canonicalUrlKey || normalizeAgodaImageKey(card.thumbUrl);
          return {
            id:
              resolvedPhotoId ||
              `${sec.sectionId}_${canonicalUrlKey}` ||
              `${sec.sectionId}_idx_${card.currentIndex}`,
            photoId: resolvedPhotoId,
            sectionId: sec.sectionId,
            sectionTitle: sec.sectionTitle,
            sectionKind: sec.kind,
            currentIndex: card.currentIndex,
            targetIndex: card.currentIndex,
            thumbUrl: card.thumbUrl,
            canonicalUrlKey,
            isMainPhoto: card.isMainPhoto,
            tier: '7_rooms_other',
            roomTier:
              sec.kind === 'room' ? 'room_4_bathroom_other' : undefined,
            subScore: 50 + card.currentIndex,
            isNightShot: false,
            aiReason: 'Chưa phân tích AI cho khu vực này',
          };
        }),
      }));

      const defaultSecIdx = Math.max(
        0,
        domSections.findIndex((s) => s.kind === 'property'),
      );
      const targetDomSec = domSections[defaultSecIdx];
      const roomSecs = domSections.filter((s) => s.kind === 'room');
      const roomStubTotal = roomSecs.reduce(
        (a, s) => a + Math.max(s.expectedCount ?? 0, s.cards.length),
        0,
      );

      this.state.sections = builtSections;
      this.state.activeSectionId = targetDomSec.sectionId;
      this.state.status = 'ranking';
      this.state.totalPhotos = targetDomSec.cards.length;
      this.state.rankedPhotos = 0;
      this.state.phaseProgressPct = 14;
      this.state.step = `Tách xong ${domSections.length} khu vực — Đang kiểm tra Cache & chạy AI Contact Sheet [${targetDomSec.sectionTitle}] (${targetDomSec.cards.length} ảnh)...`;
      this.emitState();

      this.addLog(
        'info',
        `Đã tách riêng [${targetDomSec.sectionTitle}: ${targetDomSec.cards.length} ảnh]${
          roomSecs.length > 0
            ? ` (bên dưới có ${roomSecs.length} hạng phòng ~${roomStubTotal} ảnh — bỏ qua cuộn hạng phòng để tối đa tốc độ).`
            : '.'
        }`,
      );

      const { rankedPhotos } = await this.rankSectionPhotosWithGemini({
        page: session.page,
        propertyId: this.state.propertyId,
        section: targetDomSec,
        cards: targetDomSec.cards,
        apiKey,
        tierOrder,
        roomTierOrder: normalizeRoomTierOrder(),
        forceReanalyze: dto?.forceReanalyze,
      });

      builtSections[defaultSecIdx] = {
        ...builtSections[defaultSecIdx],
        aiRanked: true,
        photos: rankedPhotos,
      };

      this.state.sections = builtSections;
      this.state.status = 'ready';
      this.state.phase = 'done';
      this.state.phaseProgressPct = 100;
      this.state.photos = rankedPhotos;
      this.state.completedAt = Date.now();
      this.state.elapsedMs = this.state.completedAt - this.state.startedAt;
      const elapsedSec = (this.state.elapsedMs / 1000).toFixed(1);
      this.state.step = `Hoàn tất trong ${elapsedSec}s! Đã phân tích [${targetDomSec.sectionTitle}] (${rankedPhotos.length} ảnh • Cache: ${this.state.cacheHitsCount} | Mới: ${this.state.cacheMissesCount}).`;
      if (rankedPhotos.length > 0) {
        this.addLog(
          'success',
          `Xong Quét & Phân tích trong ${elapsedSec}s [${targetDomSec.sectionTitle}] (${rankedPhotos.length} ảnh, Model: ${
            this.state.modelsUsed.join(', ') || 'Cache'
          }). Ảnh #1 đề xuất: ảnh gốc #${rankedPhotos[0].currentIndex + 1} (${
            AGODA_TIER_META[rankedPhotos[0].tier].shortLabelVi
          }).`,
        );
      }
      this.emitState();
    } catch (err) {
      if (
        this.stopRequested ||
        (err instanceof Error && err.message === '__STOPPED__')
      ) {
        return;
      }
      const msg = err instanceof Error ? err.message : String(err);
      this.state.status = 'error';
      this.state.phase = 'idle';
      this.state.error = msg;
      this.state.step = `Lỗi quét/phân tích: ${msg}`;
      this.state.completedAt = Date.now();
      this.state.elapsedMs = this.state.completedAt - this.state.startedAt;
      this.addLog('error', msg);
      this.emitState();
    } finally {
      await this.clearAnyDeviceMetricsOverride(session).catch(() => undefined);
      if (this.activeCdpBrowser === session?.browser) {
        this.activeCdpBrowser = null;
      }
      if (session?.cdpSession) {
        await session.cdpSession.detach().catch(() => undefined);
      }
      if (session?.browser) {
        await session.browser.close().catch(() => undefined);
      }
    }
  }

  async startRankSection(
    dto: RankAgodaSectionDto,
  ): Promise<AgodaSorterState> {
    this.assertNotBusy();
    const sectionId = (dto?.sectionId || '').trim();
    const targetSec = this.state.sections.find(
      (s) => s.sectionId === sectionId,
    );
    if (!targetSec) {
      throw new BadRequestException(
        `Không tìm thấy khu vực ảnh "${sectionId}". Vui lòng quét lại trang Agoda.`,
      );
    }

    const explicitKey = (dto?.geminiApiKey || '').trim();
    const apiKey = this.geminiClient.resolveEffectiveKey(explicitKey);
    if (!this.aiHub && !this.geminiClient.hasAnyActiveKey(explicitKey)) {
      throw new BadRequestException(
        'Chưa có API Key Gemini nào được kích hoạt. Vui lòng bật hoặc thêm Key trong Quản lý 6 API Keys.',
      );
    }

    this.stopRequested = false;
    this.activeAbortController = new AbortController();
    this.state.jobId = `agoda_rank_sec_${Date.now()}`;
    this.state.status = 'ranking';
    this.state.phase = 'scanning_cache';
    this.state.phaseProgressPct = 10;
    this.state.activeSectionId = targetSec.sectionId;
    this.state.totalPhotos = targetSec.photos.length;
    this.state.rankedPhotos = 0;
    this.state.cacheHitsCount = 0;
    this.state.cacheMissesCount = 0;
    this.state.error = undefined;
    this.state.startedAt = Date.now();
    this.state.completedAt = undefined;
    this.state.elapsedMs = undefined;
    this.state.step = `Đang phân tích AI cho khu vực "${targetSec.sectionTitle}"...`;
    this.emitState();

    this.launchSingleFlightJob(() =>
      this.runRankSection(dto, targetSec, apiKey),
    );
    return this.getState();
  }

  private async runRankSection(
    dto: RankAgodaSectionDto,
    targetSec: AgodaPhotoSection,
    apiKey: string,
  ): Promise<void> {
    try {
      const tierOrder = normalizeTierOrder(dto?.tierOrder || this.state.tierOrder);
      const roomTierOrder = normalizeRoomTierOrder(dto?.roomTierOrder);

      let cardsToRank = targetSec.photos;
      // Nếu khu vực hạng phòng trước đó chỉ mới đọc tiêu đề stub (chưa cuộn xuống), mở Viewport ảo CDP 1:1 và cuộn ngắn để nạp riêng khu vực đó
      if (cardsToRank.length === 0 && this.state.agodaUrl) {
        const conn = await this.connectOrOpenAgodaPage({
          agodaUrl: this.state.agodaUrl,
        });
        const secSession: AgodaSessionHandle = {
          browser: conn.browser,
          page: conn.page,
          cdpSession: conn.cdpSession,
          agodaUrl: this.state.agodaUrl,
        };
        try {
          await this.cleanupStaleIsolationDom(conn.page).catch(() => undefined);
          await this.clearAnyDeviceMetricsOverride(secSession).catch(
            () => undefined,
          );
          await this.interruptibleSleep(120);
          let hit: RawDomAgodaSection | undefined;

          for (let step = 0; step < 8; step++) {
            this.checkStop();
            const liveSecs = await this.scanLiveAgodaSections(conn.page);
            hit =
              liveSecs.find((s) => s.sectionId === targetSec.sectionId) ||
              liveSecs.find(
                (s) =>
                  s.sectionTitle.toLowerCase() ===
                  targetSec.sectionTitle.toLowerCase(),
              );
            if (hit && hit.cards.length > 0) break;

            const atEnd = await conn.page
              .evaluate(() => {
                const docH = Math.max(
                  document.documentElement.scrollHeight,
                  document.body?.scrollHeight || 0,
                );
                const vh = window.innerHeight || 720;
                const finished = window.scrollY + vh >= docH - 40;
                if (!finished) {
                  window.scrollBy({
                    top: Math.max(360, Math.round(vh * 0.85)),
                    behavior: 'instant' as ScrollBehavior,
                  });
                }
                return finished;
              })
              .catch(() => true);
            if (atEnd) break;
            await this.interruptibleSleep(110);
          }

          if (hit && hit.cards.length > 0) {
            cardsToRank = hit.cards.map((c) => {
              const pid = c.photoId || extractAgodaPhotoIdFromUrl(c.thumbUrl);
              const cKey =
                c.canonicalUrlKey || normalizeAgodaImageKey(c.thumbUrl);
              return {
                id: pid || `${hit!.sectionId}_${cKey}`,
                photoId: pid,
                sectionId: hit!.sectionId,
                sectionTitle: hit!.sectionTitle,
                sectionKind: hit!.kind,
                currentIndex: c.currentIndex,
                targetIndex: c.currentIndex,
                thumbUrl: c.thumbUrl,
                canonicalUrlKey: cKey,
                isMainPhoto: c.isMainPhoto,
                tier: '7_rooms_other',
                roomTier: 'room_4_bathroom_other',
                subScore: 50 + c.currentIndex,
                isNightShot: false,
                aiReason: '',
              };
            });
          }
        } finally {
          await this.clearAnyDeviceMetricsOverride(secSession).catch(
            () => undefined,
          );
          if (this.activeCdpBrowser === conn.browser) {
            this.activeCdpBrowser = null;
          }
          if (conn.cdpSession) await conn.cdpSession.detach().catch(() => undefined);
          await conn.browser.close().catch(() => undefined);
        }
      }

      this.state.totalPhotos = cardsToRank.length;

      const { rankedPhotos } = await this.rankSectionPhotosWithGemini({
        page: null,
        propertyId: this.state.propertyId,
        section: targetSec,
        cards: cardsToRank.map((p) => ({
          currentIndex: p.currentIndex,
          thumbUrl: p.thumbUrl,
          canonicalUrlKey: p.canonicalUrlKey,
          photoId: p.photoId,
          isMainPhoto: p.isMainPhoto,
        })),
        apiKey,
        tierOrder,
        roomTierOrder,
        forceReanalyze: dto?.forceReanalyze,
      });

      this.state.sections = this.state.sections.map((sec) =>
        sec.sectionId === targetSec.sectionId
          ? { ...sec, aiRanked: true, photos: rankedPhotos }
          : sec,
      );
      this.state.activeSectionId = targetSec.sectionId;
      this.state.photos = rankedPhotos;
      this.state.status = 'ready';
      this.state.phase = 'done';
      this.state.phaseProgressPct = 100;
      this.state.completedAt = Date.now();
      this.state.elapsedMs = this.state.completedAt - this.state.startedAt;
      const secElapsed = ((this.state.elapsedMs || 0) / 1000).toFixed(1);
      this.state.step = `Đã phân tích AI xong [${targetSec.sectionTitle}] trong ${secElapsed}s (${rankedPhotos.length} ảnh)!`;
      if (rankedPhotos.length > 0 && targetSec.kind === 'room') {
        const rt = rankedPhotos[0].roomTier || 'room_1_bedroom_wide';
        this.addLog(
          'success',
          `Hoàn tất xếp hạng 4 tầng trong ${secElapsed}s cho "${targetSec.sectionTitle}". Ảnh #1 phòng đề xuất: ảnh gốc #${
            rankedPhotos[0].currentIndex + 1
          } (${AGODA_ROOM_TIER_META[rt].shortLabelVi}).`,
        );
      }
      this.emitState();
    } catch (err) {
      if (
        this.stopRequested ||
        (err instanceof Error && err.message === '__STOPPED__')
      ) {
        return;
      }
      const msg = err instanceof Error ? err.message : String(err);
      this.state.status = 'error';
      this.state.phase = 'idle';
      this.state.error = msg;
      this.state.step = `Lỗi phân tích khu vực: ${msg}`;
      this.state.completedAt = Date.now();
      this.state.elapsedMs = this.state.completedAt - this.state.startedAt;
      this.addLog('error', msg);
      this.emitState();
    }
  }

  private findCardInLiveDom(
    liveCards: RawDomAgodaCard[],
    target: AgodaPhotoItem,
  ): RawDomAgodaCard | undefined {
    return this.dragExecutor.findCardInLiveDom(liveCards, target);
  }

  private resolveMatchingLiveSection(
    liveSections: RawDomAgodaSection[],
    targetSectionId: string,
    targetDomIndex: number,
    expectedCardKeys: Set<string>,
  ): RawDomAgodaSection | undefined {
    return this.dragExecutor.resolveMatchingLiveSection(liveSections, targetSectionId, targetDomIndex, expectedCardKeys);
  }

  private async scrollSectionCardIntoSafeViewport(
    page: Page,
    absTop: number,
  ): Promise<void> {
    return this.dragExecutor.scrollSectionCardIntoSafeViewport(page, absTop, this.createAgodaHost());
  }

  private async locateSectionCardPairRects(
    page: Page,
    params: {
      sectionDomIndex: number;
      expectedCardKeys: string[];
      srcKey: string;
      srcPhotoId: string;
      dstIdx: number;
    },
  ): Promise<{
    foundSrc: boolean;
    foundDst: boolean;
    bothInViewport: boolean;
    vh: number;
    srcAbsTop: number;
    dstAbsTop: number;
    sectionBottomAbs: number;
    srcRect: { left: number; top: number; width: number; height: number } | null;
    dstRect: { left: number; top: number; width: number; height: number } | null;
  }> {
    return this.dragExecutor.locateSectionCardPairRects(page, params);
  }

  /**
   * Thăm dò thuộc tính kéo-thả thực tế trên thẻ ảnh Agoda (draggable, React handlers, pointer sensors)
   * để chọn giao thức ưu tiên ('html5' hoặc 'pointer') nhưng vẫn giữ fallback sang giao thức còn lại.
   */
  private async inspectCardDragType(
    page: Page,
    params: { sectionDomIndex: number; expectedCardKeys: string[] },
  ): Promise<{
    preferredProtocol: 'html5' | 'pointer';
    hasDraggableAttr: boolean;
    hasReactDragHandlers: boolean;
    hasPointerHandlers: boolean;
    summary: string;
  }> {
    return this.dragExecutor.inspectCardDragType(page, params);
  }

  private async dispatchHtml5SectionDrag(
    page: Page,
    params: {
      sectionDomIndex: number;
      expectedCardKeys: string[];
      sKey: string;
      dKey: string;
      sPhotoId: string;
      fromIdx?: number;
      dstIdx: number;
      dropXRatio?: number;
    },
  ): Promise<void> {
    return this.dragExecutor.dispatchHtml5SectionDrag(page, params);
  }

  /**
   * Moves `desiredKey` strictly to `targetIdx` inside the active section container at
   * native 1:1 scale (using CDP Virtual Viewport — zero CSS zoom), verifies
   * `afterKeys[targetIdx] === desiredKey` AND intact prefix `0 .. targetIdx - 1`,
   * and performs up to 3 directional corrective attempts on off-by-1 drops.
   */
  private async placeCardAtTargetIndex(
    session: AgodaSessionHandle,
    params: {
      sectionId: string;
      sectionDomIndex: number;
      expectedCardKeys: string[];
      targetPhotoKeys: string[];
      targetIdx: number;
      desiredKey: string;
      desiredPhotoId: string;
    },
  ): Promise<{
    ok: boolean;
    moved: boolean;
    noMove: boolean;
    fromIdx: number;
    actualIndex: number;
    firstBrokenPrefixIdx: number;
    method: 'pointer' | 'html5' | 'none';
  }> {
    return this.dragExecutor.placeCardAtTargetIndex(session, params, this.createAgodaHost());
  }

  /**
   * Đánh dấu khung lưới mục tiêu bằng thuộc tính `data-his-active-grid="1"` trên DOM thật
   * mà KHÔNG ẩn các khu vực khác (`display: none`) và KHÔNG tắt CSS transition/viewport.
   */
  private async markActiveSectionGrid(
    page: Page,
    params: { sectionDomIndex: number; expectedCardKeys: string[] },
  ): Promise<{
    activeCardCount: number;
    sectionTopAbs: number;
    sectionBottomAbs: number;
  }> {
    return this.dragExecutor.markActiveSectionGrid(page, params);
  }

  private async cleanupStaleIsolationDom(page?: Page | null): Promise<void> {
    return this.dragExecutor.cleanupStaleIsolationDom(page);
  }

  /**
   * Single `page.evaluate()` snapshot (< 5ms) returning ordered keys and 1:1 bounding boxes
   * for ONLY the isolated active section. Zero Playwright `locator` loops or React Fiber scans.
   */
  private async readActiveSectionSnapshot(
    page: Page,
    params: { sectionDomIndex: number; expectedCardKeys: string[] },
  ): Promise<{
    keys: string[];
    rects: Array<{
      left: number;
      top: number;
      width: number;
      height: number;
      bottom: number;
      absTop: number;
    }>;
    vh: number;
    scrollY: number;
    sectionBottomAbs: number;
  }> {
    return this.dragExecutor.readActiveSectionSnapshot(page, params);
  }

  /**
   * Kéo thả vật lý theo tọa độ chuột thật trên Chrome 1:1:
   * - Né checkbox góc trên-trái 60x60px trên thẻ ảnh
   * - Giữ chuột 150ms -> nhích 10px kích hoạt sensor -> tự cuộn mượt khi đang giữ nếu đích ngoài màn hình -> giữ 250ms tại đích -> thả chuột
   */
  private async dispatchCdpTeleportDrag(
    session: AgodaSessionHandle,
    pt: { startX: number; startY: number; nudgeX: number; nudgeY: number; dropX: number; dropY: number },
    retryAttempt: number,
    cardMeta?: {
      srcRect?: { left: number; top: number; width: number; height: number; bottom: number; absTop: number };
      dstRect?: { left: number; top: number; width: number; height: number; bottom: number; absTop: number };
      vh?: number;
      scrollY?: number;
    },
  ): Promise<void> {
    return this.dragExecutor.dispatchCdpTeleportDrag(session, pt, retryAttempt, cardMeta, this.createAgodaHost());
  }

  /**
   * Đợi response lưu thứ tự hoặc toast "Đã lưu thứ tự." / "Order saved." từ Agoda Extranet.
   */
  private async waitForOrderSavedOrSettled(
    page: Page,
    getInFlightCount: () => number,
    maxWaitMs = 2600,
  ): Promise<{ sawSavedToast: boolean }> {
    return this.dragExecutor.waitForOrderSavedOrSettled(page, getInFlightCount, maxWaitMs, this.createAgodaHost());
  }

  /**
   * Thực thi di chuyển 1 thẻ ảnh bằng Dual-Protocol (ưu tiên HTML5 hoặc Pointer theo cấu trúc DOM
   * nhưng luôn thử giao thức còn lại nếu chưa đổi vị trí, kèm tự động xử lý Modal cảnh báo Agoda).
   */
  private async executeFastCardMove(
    session: AgodaSessionHandle,
    params: {
      mode: 'lis' | 'strict';
      sectionDomIndex: number;
      targetPhotoKeys: string[];
      moveKey: string;
      targetIdx?: number;
      anchorSet?: Set<string>;
      preferredProtocol?: 'html5' | 'pointer';
      lockedProtocol?: 'html5' | 'pointer';
      skipProtocolFallback?: boolean;
      initialSnapshot?: Awaited<ReturnType<AgodaSorterService['readActiveSectionSnapshot']>>;
    },
  ): Promise<{
    ok: boolean;
    alreadyOrdered?: boolean;
    moved: boolean;
    noMove: boolean;
    triedBothProtocols: boolean;
    modalIntercepted: boolean;
    fromIdx: number;
    actualIndex: number;
    anchorsIntact: boolean;
    firstBrokenPrefixIdx: number;
    method: 'pointer' | 'html5' | 'none';
    afterSnapshot: Awaited<ReturnType<AgodaSorterService['readActiveSectionSnapshot']>>;
  }> {
    return this.dragExecutor.executeFastCardMove(session, params, this.createAgodaHost());
  }

  private async clickSaveButtonIfPresent(
    page: Page,
    getInFlightCount?: () => number,
  ): Promise<boolean> {
    return this.dragExecutor.clickSaveButtonIfPresent(
      page,
      this.createAgodaHost(),
      getInFlightCount,
    );
  }

  private async detectAgodaAiSortBanner(page: Page): Promise<boolean> {
    return this.dragExecutor.detectAgodaAiSortBanner(page);
  }

  /**
   * Attempts to click Agoda Extranet's "Đặt làm ảnh chính" / "Set as main photo"
   * action directly on the target card (hover bar, 3-dot/edit menu, or detail modal)
   * strictly excluding all delete/trash buttons. Verifies real DOM badge afterwards.
   */
  private async trySetMainPhotoViaUi(
    page: Page,
    params: {
      sectionId: string;
      sectionDomIndex: number;
      expectedCardKeys: string[];
      desiredMainItem: AgodaPhotoItem;
    },
  ): Promise<{ updated: boolean; alreadyMain: boolean; detail: string }> {
    return this.dragExecutor.trySetMainPhotoViaUi(page, params, this.createAgodaHost());
  }

  async startApplyOrder(
    dto: ApplyAgodaOrderDto,
  ): Promise<AgodaSorterState> {
    this.assertNotBusy();
    const orderedItems = Array.isArray(dto?.orderedItems)
      ? dto.orderedItems
      : [];
    if (orderedItems.length === 0) {
      throw new BadRequestException(
        'Danh sách thứ tự ảnh cần áp dụng đang trống.',
      );
    }

    const sectionId =
      (dto?.sectionId || '').trim() ||
      this.state.activeSectionId ||
      'property_main';
    const sectionTitle = (dto?.sectionTitle || '').trim() || sectionId;
    const sectionKind: AgodaSectionKind =
      dto?.sectionKind ||
      orderedItems[0]?.sectionKind ||
      (sectionId === 'property_main' ? 'property' : 'room');

    // Nguồn Sự Thật Duy Nhất (Single Source of Truth) từ khung Xem trước trên Frontend
    const rawKeys =
      Array.isArray(dto?.targetPhotoKeys) &&
      dto.targetPhotoKeys.length === orderedItems.length
        ? dto.targetPhotoKeys
        : orderedItems.map((p) => normalizePhotoKey(p));
    const targetPhotoKeys = rawKeys.map((k, idx) =>
      normalizePhotoKey(k) || normalizePhotoKey(orderedItems[idx]),
    );

    this.stopRequested = false;
    this.activeAbortController = new AbortController();
    this.state.jobId = `agoda_apply_${Date.now()}`;
    this.state.status = 'applying';
    this.state.phase = 'applying_sort';
    this.state.phaseProgressPct = 5;
    this.state.activeSectionId = sectionId;
    this.state.appliedCount = 0;
    this.state.totalApplySteps = targetPhotoKeys.length;
    this.state.skippedTailCount = 0;
    this.state.applyMethod = 'none';
    this.state.movedSuccessCount = 0;
    this.state.totalMovesNeeded = 0;
    this.state.exactMatchesCount = 0;
    this.state.auditTotalCount = targetPhotoKeys.length;
    this.state.mainPhotoExactMatch = false;
    this.state.mainPhotoUpdated = false;
    this.state.aiSortLocked = false;
    this.state.warningModalDismissed = false;
    this.state.dragProtocolUsed = undefined;
    this.state.applyWarning = undefined;
    this.state.elapsedMs = undefined;
    this.state.photos = orderedItems.map((p, idx) => ({
      ...p,
      canonicalUrlKey: targetPhotoKeys[idx] || p.canonicalUrlKey,
      targetIndex: idx,
    }));
    this.state.startedAt = Date.now();
    this.state.completedAt = undefined;
    this.state.error = undefined;
    this.state.step = `Đang nối Chrome làm việc để xếp chuẩn ${targetPhotoKeys.length} ảnh trong [${sectionTitle}]...`;
    this.emitState();
    this.addLog(
      'info',
      `Khóa Nguồn Sự Thật từ bản Xem trước: sắp xếp và đối chiếu chuẩn 100% toàn bộ ${targetPhotoKeys.length} vị trí trong [${sectionTitle}] (zoom=100%, không trộn khung, không xóa ảnh)...`,
    );

    this.launchSingleFlightJob(() =>
      this.runApplyOrder(
        dto,
        orderedItems,
        targetPhotoKeys,
        sectionId,
        sectionTitle,
        sectionKind,
      ),
    );
    return this.getState();
  }

  private async runApplyOrder(
    dto: ApplyAgodaOrderDto,
    orderedItems: AgodaPhotoItem[],
    targetPhotoKeys: string[],
    sectionId: string,
    sectionTitle: string,
    sectionKind: AgodaSectionKind,
  ): Promise<void> {
    let session: AgodaSessionHandle | null = null;
    const overnightKey = `agoda_apply_${Date.now()}`;
    this.overnightMode?.registerActiveJob(
      overnightKey,
      `Sắp xếp ảnh Agoda [${sectionTitle}]`,
    );
    try {
      const conn = await this.connectOrOpenAgodaPage({
        cdpUrl: dto?.cdpUrl,
        agodaUrl: dto?.agodaUrl || this.state.agodaUrl,
        targetTabId: dto?.targetTabId,
      });
      session = {
        browser: conn.browser,
        page: conn.page,
        cdpSession: conn.cdpSession,
        cdpUrl: dto?.cdpUrl,
        agodaUrl: dto?.agodaUrl || this.state.agodaUrl,
        targetTabId: dto?.targetTabId,
      };
      this.activePage = session.page;
      await this.domScanner.installAgodaTelemetryShield(session.page);
      void this.keepAwake?.pauseJiggleFor(15000).catch(() => undefined);

      if (await this.isAgodaLoginRequired(session.page)) {
        await session.page.bringToFront().catch(() => undefined);
        this.chrome9222.focusWindowByPort(this.chrome9222.getActiveDebugPort());
        this.state.status = 'login_required';
        this.state.phase = 'idle';
        this.state.step =
          'Đã mở cửa sổ Chrome làm việc. Vui lòng đăng nhập tài khoản Agoda Extranet trên cửa sổ vừa hiện ra rồi bấm Quét lại.';
        this.state.completedAt = Date.now();
        this.state.elapsedMs = this.state.completedAt - this.state.startedAt;
        this.addLog('warn', this.state.step);
        this.emitState();
        return;
      }

      await this.withSafePage(session, 'Chọn tab Mọi ảnh', (page) =>
        this.ensureAllPhotosTabActive(page),
      );
      this.checkStop();

      if (sectionKind === 'property') {
        await session.page
          .evaluate(() => window.scrollTo(0, 0))
          .catch(() => undefined);
      }
      await this.interruptibleSleep(60);

      const sectionMeta = this.state.sections.find(
        (s) => s.sectionId === sectionId,
      );
      const sectionDomIndex = sectionMeta?.domSectionIndex ?? 0;

      // Đánh dấu khung lưới mục tiêu trên DOM thật (không ẩn section, không override viewport)
      const activeSectionBounds = await this.markActiveSectionGrid(session.page, {
        sectionDomIndex,
        expectedCardKeys: targetPhotoKeys,
      });
      if (sectionKind !== 'property' && activeSectionBounds.sectionTopAbs > 0) {
        await session.page
          .evaluate(
            (y) => window.scrollTo({ top: Math.max(0, y - 140), behavior: 'instant' as ScrollBehavior }),
            activeSectionBounds.sectionTopAbs,
          )
          .catch(() => undefined);
      }
      await this.dismissAgodaSortWarningModal(session.page).catch(() => undefined);
      this.checkStop();

      let currentSnap = await this.readActiveSectionSnapshot(session.page, {
        sectionDomIndex,
        expectedCardKeys: targetPhotoKeys,
      });
      if (currentSnap.keys.length === 0) {
        throw new Error(
          `Không tìm thấy khu vực ảnh "${sectionTitle}" trên trang Agoda hiện tại.`,
        );
      }

      const N = targetPhotoKeys.length;
      const orderedByKey = new Map<string, AgodaPhotoItem>();
      for (let i = 0; i < N; i++) {
        const k = targetPhotoKeys[i];
        if (k && orderedItems[i] && !orderedByKey.has(k)) {
          orderedByKey.set(k, orderedItems[i]);
        }
      }

      // TẦNG 3: Lập kế hoạch LIS O(N log N) để chỉ kéo số lượng ảnh tối thiểu
      let lisPlan = computeLisAnchorPlan(currentSnap.keys, targetPhotoKeys);
      const anchorSet = new Set<string>(lisPlan.lisKeys);
      const initialMinMoves = lisPlan.keysToMove.length;

      this.state.totalMovesNeeded = initialMinMoves;
      this.state.totalApplySteps = initialMinMoves > 0 ? initialMinMoves : N;
      this.state.phaseProgressPct = 10;
      this.emitState();

      this.addLog(
        'info',
        `Tối ưu thuật toán LIS: Chỉ cần di chuyển tối thiểu ${initialMinMoves}/${N} ảnh (giữ nguyên ${lisPlan.lisKeys.length} ảnh đã đúng trật tự tương đối).`,
      );

      const dragProbe = await this.inspectCardDragType(session.page, {
        sectionDomIndex,
        expectedCardKeys: targetPhotoKeys,
      });
      let preferredDragProtocol: 'html5' | 'pointer' =
        dragProbe.preferredProtocol;
      this.addLog(
        'info',
        `Kiểu kéo-thả DOM phát hiện: ${dragProbe.summary} (sẽ tự dự phòng chuyển đổi giữa HTML5 & Pointer).`,
      );

      const hasAiSortBanner = await this.detectAgodaAiSortBanner(session.page);
      if (hasAiSortBanner) {
        this.addLog(
          'info',
          'Phát hiện ghi chú/thông báo AI trên trang Agoda — vẫn thử kéo-thả song phương thức và chỉ khóa nếu cả 2 phương thức đều bị từ chối.',
        );
      }

      // TẦNG 2: Theo dõi thụ động XHR/fetch POST|PUT|PATCH tới agoda.com (tuyệt đối KHÔNG chặn/sửa request)
      const capturedRequests: CapturedJsonRequest[] = [];
      let inFlightReorderCount = 0;
      const inFlightSet = new Set<PwRequest>();
      let sawApiSaveOk = false;

      const onRequest = (req: PwRequest) => {
        const method = req.method().toUpperCase();
        if (method !== 'PUT' && method !== 'POST' && method !== 'PATCH') {
          return;
        }
        const reqUrl = req.url();
        if (/egglytics-ingest|webanalytics|appInsights|applicationinsights/i.test(reqUrl)) {
          return;
        }
        if (!this.isAgodaExtranetUrl(reqUrl)) return;
        if (/delete|remove|trash|unassign|unlink|detach/i.test(reqUrl)) return;
        inFlightSet.add(req);
        inFlightReorderCount = inFlightSet.size;

        const postData = req.postData();
        if (!postData) return;
        try {
          const parsedBody = JSON.parse(postData) as unknown;
          if (!isSafeReorderApiRequest(reqUrl, parsedBody)) return;

          const allHeaders = req.headers();
          const safeHeaders: Record<string, string> = {};
          for (const [hk, hv] of Object.entries(allHeaders)) {
            const low = hk.toLowerCase();
            if (
              low === 'content-type' ||
              low === 'accept' ||
              low.startsWith('x-') ||
              low === 'authorization'
            ) {
              safeHeaders[hk] = hv;
            }
          }
          if (!safeHeaders['content-type']) {
            safeHeaders['content-type'] = 'application/json';
          }
          capturedRequests.push({
            url: reqUrl,
            method,
            headers: safeHeaders,
            body: parsedBody,
          });
        } catch {
          // ignore non-JSON payloads
        }
      };

      const onRequestDone = (req: PwRequest) => {
        if (inFlightSet.has(req)) {
          inFlightSet.delete(req);
          inFlightReorderCount = inFlightSet.size;
        }
      };

      const onResponse = (resp: {
        url: () => string;
        status: () => number;
        request: () => PwRequest;
      }) => {
        const m = resp.request().method().toUpperCase();
        if (m !== 'PUT' && m !== 'POST' && m !== 'PATCH') return;
        const u = resp.url();
        if (/egglytics-ingest|webanalytics|appInsights|applicationinsights/i.test(u)) {
          return;
        }
        if (!this.isAgodaExtranetUrl(u)) return;
        if (/delete|remove|trash|unassign|unlink|detach/i.test(u)) return;
        if (resp.status() >= 200 && resp.status() < 300) {
          sawApiSaveOk = true;
        }
      };

      session.page.on('request', onRequest);
      session.page.on('requestfinished', onRequestDone);
      session.page.on('requestfailed', onRequestDone);
      session.page.on('response', onResponse);

      try {
        let usedApiReplay = false;
        let apiReplayAttempted = false;
        let movedSuccessCount = 0;
        let aiSortLocked = false;
        let lisRecomputeCount = 0;
        const noMovePairsTested = new Set<string>();

        const waitServerSaveSettled = async () => {
          const res = await this.waitForOrderSavedOrSettled(
            session!.page,
            () => inFlightReorderCount,
            2600,
          );
          if (res.sawSavedToast || sawApiSaveOk) {
            sawApiSaveOk = false;
          }
        };

        const tryTier2ApiReplay = async (): Promise<boolean> => {
          const targetIds = orderedItems
            .map((p) => String(p.photoId || '').trim())
            .filter(Boolean);
          this.state.step = `Đang phát lại API sắp xếp ${N} ảnh...`;
          this.emitState();

          const replayRes = await this.apiReplay.matchAndReplayReorder({
            page: session!.page,
            capturedRequests,
            targetIds,
            targetPhotoKeys,
            host: this.createAgodaHost(),
            waitMs: 1200,
          });

          if (!replayRes.ok) {
            return false;
          }

          await this.interruptibleSleep(250);
          await session!.page
            .reload({ waitUntil: 'domcontentloaded', timeout: 25000 })
            .catch(() => undefined);
          await this.domScanner.installAgodaTelemetryShield(session!.page);

          const reloadDeadline = Date.now() + 5000;
          while (Date.now() < reloadDeadline) {
            this.checkStop();
            const probe = await this.readActiveSectionSnapshot(session!.page, {
              sectionDomIndex,
              expectedCardKeys: targetPhotoKeys,
            });
            if (probe.keys.length >= Math.min(N, 3)) break;
            await this.interruptibleSleep(180);
          }

          await this.markActiveSectionGrid(session!.page, {
            sectionDomIndex,
            expectedCardKeys: targetPhotoKeys,
          });
          await this.dismissAgodaSortWarningModal(session!.page).catch(() => undefined);

          currentSnap = await this.readActiveSectionSnapshot(session!.page, {
            sectionDomIndex,
            expectedCardKeys: targetPhotoKeys,
          });
          const postReplayAudit = auditSectionOrderMatch(
            currentSnap.keys,
            targetPhotoKeys,
          );

          if (postReplayAudit.exactMatches === postReplayAudit.total) {
            usedApiReplay = true;
            this.state.applyMethod = 'api_replay';
            this.state.appliedCount = this.state.totalApplySteps;
            this.state.phaseProgressPct = 95;
            this.addLog(
              'success',
              `[Tầng 2 • O(1) API Replay] Thành công (HTTP ${replayRes.status}) — Khớp ${postReplayAudit.exactMatches}/${postReplayAudit.total} ảnh trong [${sectionTitle}]!`,
            );
            return true;
          }

          // Nếu API Replay chưa áp dụng toàn phần -> làm mới tập neo LIS và tiếp tục mượt mà bằng Tầng 3 + 4
          this.addLog(
            'info',
            `API Replay trả HTTP ${replayRes.status} (khớp ${postReplayAudit.exactMatches}/${postReplayAudit.total}) — tự động chuyển tiếp Tầng 3 + Tầng 4 để đạt 100%.`,
          );
          lisPlan = computeLisAnchorPlan(currentSnap.keys, targetPhotoKeys);
          anchorSet.clear();
          for (const k of lisPlan.lisKeys) anchorSet.add(k);
          return false;
        };

        // VÒNG CHÍNH TẦNG 3 + TẦNG 4: Turbo DOM Drag kèm Sticky Protocol + 1-Shot API Replay + nút Lưu thứ tự (ngưỡng bảo vệ đứt CDP 45s)
        const STEP_CDP_GUARD_MS = 45000;
        const totalQueue = lisPlan.keysToMove.length;
        let lockedDragProtocol: 'html5' | 'pointer' | undefined = undefined;
        let usesDeferredSaveBar = false;

        for (let moveIdx = 0; moveIdx < totalQueue; moveIdx++) {
          this.checkStop();
          if (moveIdx > 0 && moveIdx % 20 === 0) {
            void this.keepAwake?.pauseJiggleFor(15000).catch(() => undefined);
          }
          if (usedApiReplay || aiSortLocked) break;

          const moveKey = lisPlan.keysToMove[moveIdx];
          if (!moveKey) continue;
          if (anchorSet.has(moveKey)) {
            this.state.appliedCount = moveIdx + 1;
            continue;
          }

          const desiredItem =
            orderedByKey.get(moveKey) ||
            orderedItems[targetPhotoKeys.indexOf(moveKey)] ||
            orderedItems[0];
          const tierLabel =
            desiredItem?.sectionKind === 'room' && desiredItem.roomTier
              ? AGODA_ROOM_TIER_META[desiredItem.roomTier]?.shortLabelVi ||
                desiredItem.roomTier
              : desiredItem
                ? AGODA_TIER_META[desiredItem.tier]?.shortLabelVi ||
                  desiredItem.tier
                : '';

          this.state.step = `[LIS ${moveIdx + 1}/${totalQueue}] Đang xếp [${sectionTitle}]${tierLabel ? ` (${tierLabel})` : ''}...`;
          this.emitState();

          let moveRes: Awaited<ReturnType<AgodaSorterService['executeFastCardMove']>>;
          try {
            moveRes = await runWithStepWatchdog(
              `Bước ${moveIdx + 1}/${totalQueue}`,
              STEP_CDP_GUARD_MS,
              () =>
                this.executeFastCardMove(session!, {
                  mode: 'lis',
                  sectionDomIndex,
                  targetPhotoKeys,
                  moveKey,
                  anchorSet,
                  preferredProtocol: preferredDragProtocol,
                  lockedProtocol: lockedDragProtocol,
                  initialSnapshot: currentSnap,
                }),
              this.activeAbortController?.signal,
            );
          } catch (stepErr) {
            this.checkStop();
            if (!(stepErr instanceof AgodaStepTimeoutError)) {
              throw stepErr;
            }
            this.addLog('warn', stepErr.message);
            await session!.page.mouse.up({ button: 'left' }).catch(() => undefined);

            const probeAfterTimeout = await this.chrome9222.probeCdpEndpoint(
              this.chrome9222.getActiveDebugPort(),
              3000,
            );
            if (!probeAfterTimeout.ok) {
              throw new Error(
                `Cổng CDP ${probeAfterTimeout.port} bị mất kết nối tại bước ${moveIdx + 1}/${totalQueue}. Tiến trình đã dừng an toàn.`,
              );
            }
            currentSnap = await this.readActiveSectionSnapshot(session!.page, {
              sectionDomIndex,
              expectedCardKeys: targetPhotoKeys,
            });
            continue;
          }
          currentSnap = moveRes.afterSnapshot;

          if (moveRes.alreadyOrdered) {
            anchorSet.add(moveKey);
          } else if (moveRes.ok) {
            anchorSet.add(moveKey);
            movedSuccessCount += 1;
            noMovePairsTested.clear();
            if (moveRes.method === 'html5' || moveRes.method === 'pointer') {
              preferredDragProtocol = moveRes.method;
              this.state.dragProtocolUsed = moveRes.method;
              if (!lockedDragProtocol) {
                lockedDragProtocol = moveRes.method;
                this.addLog(
                  'info',
                  `Đã khóa chiến lược kéo-thả chiến thắng: ${moveRes.method === 'html5' ? 'HTML5 Drag' : 'Pointer Teleport'} cho các bước tiếp theo.`,
                );
              }
            }
            this.state.movedSuccessCount = movedSuccessCount;
            this.state.applyMethod = 'drag_drop';

            this.addLog(
              'success',
              `[LIS ${moveIdx + 1}/${totalQueue}] #${moveRes.fromIdx + 1} -> #${moveRes.actualIndex + 1} (${moveRes.method === 'html5' ? 'HTML5 Drag' : 'Pointer Drag'})`,
            );

            if (!apiReplayAttempted && movedSuccessCount === 1) {
              apiReplayAttempted = true;
              const saveBarCheck =
                await this.dragExecutor.hasVisibleAgodaSaveOrderButton(session!.page);
              if (saveBarCheck.found) {
                usesDeferredSaveBar = true;
                await this.dragExecutor.clickAgodaSaveOrderButton(
                  session!.page,
                  this.createAgodaHost(),
                  () => inFlightReorderCount,
                  5000,
                );
              } else if (inFlightReorderCount > 0) {
                await this.interruptibleSleep(120);
              }

              this.state.dragProtocolUsed = moveRes.method === 'html5' ? 'html5' : 'pointer';
              const replayed = await tryTier2ApiReplay();
              if (replayed) {
                this.state.dragProtocolUsed = 'api';
                break;
              }
            } else if (!usesDeferredSaveBar && inFlightReorderCount > 0) {
              await this.interruptibleSleep(60);
            }
          } else if (!moveRes.anchorsIntact && lisRecomputeCount < 10) {
            lisRecomputeCount += 1;
            const refreshed = computeLisAnchorPlan(
              currentSnap.keys,
              targetPhotoKeys,
            );
            anchorSet.clear();
            for (const k of refreshed.lisKeys) anchorSet.add(k);
          } else if (moveRes.noMove) {
            if (moveKey === targetPhotoKeys[0]) {
              this.state.step =
                'Kéo thả vị trí #1 bị chặn — Đang bấm trực tiếp "Đặt làm ảnh chính"...';
              this.emitState();
              const mainRes = await this.withSafePage(
                session!,
                'Đặt làm ảnh chính (#1)',
                (page) =>
                  this.trySetMainPhotoViaUi(page, {
                    sectionId,
                    sectionDomIndex,
                    expectedCardKeys: targetPhotoKeys,
                    desiredMainItem: orderedItems[0],
                  }),
              );
              if (mainRes.updated) {
                this.state.mainPhotoUpdated = true;
                this.addLog('success', mainRes.detail);
              } else {
                this.addLog('warn', mainRes.detail);
              }
            } else {
              noMovePairsTested.add(`${moveRes.fromIdx}->${moveIdx}`);
              // Trước khi kết luận khóa AI, đảm bảo đã thử thêm 1 cặp liền kề cùng hàng bằng cả 2 giao thức sau khi xử lý Modal
              if (noMovePairsTested.size < 2 && currentSnap.keys.length >= 4) {
                const probeIdxA = Math.min(currentSnap.keys.length - 2, 1);
                const probeIdxB = probeIdxA + 1;
                const probeKey = currentSnap.keys[probeIdxA];
                const pairTag = `${probeIdxA}<->${probeIdxB}`;
                if (probeKey && !noMovePairsTested.has(pairTag)) {
                  const probeRes = await this.executeFastCardMove(session!, {
                    mode: 'strict',
                    sectionDomIndex,
                    targetPhotoKeys,
                    moveKey: probeKey,
                    targetIdx: probeIdxB,
                    preferredProtocol:
                      preferredDragProtocol === 'html5' ? 'pointer' : 'html5',
                    initialSnapshot: currentSnap,
                  });
                  currentSnap = probeRes.afterSnapshot;
                  if (probeRes.ok || probeRes.moved) {
                    movedSuccessCount += 1;
                    noMovePairsTested.clear();
                    this.state.movedSuccessCount = movedSuccessCount;
                    if (probeRes.method === 'html5' || probeRes.method === 'pointer') {
                      preferredDragProtocol = probeRes.method;
                      this.state.dragProtocolUsed = probeRes.method;
                    }
                  } else if (probeRes.noMove) {
                    noMovePairsTested.add(pairTag);
                  }
                }
              }

              if (noMovePairsTested.size >= 2 && moveRes.triedBothProtocols) {
                aiSortLocked = true;
                this.state.aiSortLocked = true;
                this.addLog(
                  'warn',
                  'Đã thử cả HTML5 & Pointer trên >= 2 cặp ảnh (sau khi đóng Modal) nhưng DOM giữ nguyên — Trang Agoda đang khóa sắp xếp bằng AI.',
                );
                break;
              }
            }
          }

          this.state.appliedCount = moveIdx + 1;
          this.state.phaseProgressPct = Math.min(
            92,
            10 + Math.round(((moveIdx + 1) / Math.max(1, totalQueue)) * 82),
          );
          this.emitState();
        }

        const readCurrentAudit = async () => {
          currentSnap = await this.readActiveSectionSnapshot(session!.page, {
            sectionDomIndex,
            expectedCardKeys: targetPhotoKeys,
          });
          return auditSectionOrderMatch(currentSnap.keys, targetPhotoKeys);
        };

        if (!usedApiReplay && !aiSortLocked) {
          const finalLisSave = await this.dragExecutor.clickAgodaSaveOrderButton(
            session.page,
            this.createAgodaHost(),
            () => inFlightReorderCount,
            5000,
          );
          if (finalLisSave.clicked) {
            await this.interruptibleSleep(500);
          } else if (!usesDeferredSaveBar && inFlightReorderCount > 0) {
            await waitServerSaveSettled();
          }
        }
        let audit = await readCurrentAudit();

        // TẦNG 4 FINAL AUDIT & REPAIR: Sửa nốt bất kỳ vị trí lệch nào (nếu có)
        let repairPass = 0;
        const maxRepairPasses = this.overnightMode?.isOvernightEnabled()
          ? this.overnightMode.getDeepProfile().agodaMaxRepairPasses
          : 2;
        const MAX_REPAIR_PREF_REWINDS = 15;
        while (
          audit.exactMatches < audit.total &&
          !aiSortLocked &&
          repairPass < maxRepairPasses
        ) {
          repairPass += 1;
          const firstMismatch = audit.mismatchedIndices[0] ?? 0;
          this.addLog(
            'warn',
            `[Vòng sửa bù ${repairPass}/${maxRepairPasses}] Đối chiếu còn ${audit.mismatchedIndices.length} vị trí lệch (bắt đầu từ #${
              firstMismatch + 1
            }) — đang chỉnh khớp 100%...`,
          );
          this.state.step = `[Vòng sửa bù ${repairPass}/${maxRepairPasses}] Đang chỉnh ${audit.mismatchedIndices.length} vị trí còn lệch...`;
          this.emitState();

          let prefixRewindCount = 0;
          for (let targetIdx = firstMismatch; targetIdx < N; targetIdx++) {
            this.checkStop();
            const desiredKey = targetPhotoKeys[targetIdx];
            if (!desiredKey) continue;
            if (currentSnap.keys[targetIdx] === desiredKey) continue;

            let repRes: Awaited<ReturnType<AgodaSorterService['executeFastCardMove']>>;
            try {
              repRes = await runWithStepWatchdog(
                `Sửa bù vị trí #${targetIdx + 1}`,
                STEP_CDP_GUARD_MS,
                () =>
                  this.executeFastCardMove(session!, {
                    mode: 'strict',
                    sectionDomIndex,
                    targetPhotoKeys,
                    moveKey: desiredKey,
                    targetIdx,
                    preferredProtocol: preferredDragProtocol,
                    lockedProtocol: lockedDragProtocol,
                    initialSnapshot: currentSnap,
                  }),
                this.activeAbortController?.signal,
              );
            } catch (repErr) {
              this.checkStop();
              if (!(repErr instanceof AgodaStepTimeoutError)) {
                throw repErr;
              }
              this.addLog('warn', repErr.message);
              await session!.page.mouse.up({ button: 'left' }).catch(() => undefined);

              const probeAfterTimeout = await this.chrome9222.probeCdpEndpoint(
                this.chrome9222.getActiveDebugPort(),
                3000,
              );
              if (!probeAfterTimeout.ok) {
                throw new Error(
                  `Cổng CDP ${probeAfterTimeout.port} bị mất kết nối khi sửa bù vị trí #${targetIdx + 1}. Tiến trình đã dừng an toàn.`,
                );
              }
              currentSnap = await this.readActiveSectionSnapshot(session!.page, {
                sectionDomIndex,
                expectedCardKeys: targetPhotoKeys,
              });
              continue;
            }
            currentSnap = repRes.afterSnapshot;

            if (repRes.ok && !repRes.alreadyOrdered) {
              movedSuccessCount += 1;
              noMovePairsTested.clear();
              if (repRes.method === 'html5' || repRes.method === 'pointer') {
                preferredDragProtocol = repRes.method;
                this.state.dragProtocolUsed = repRes.method;
              }
              this.state.movedSuccessCount = movedSuccessCount;
              this.state.applyMethod = 'drag_drop';
            } else if (
              repRes.firstBrokenPrefixIdx !== -1 &&
              prefixRewindCount < MAX_REPAIR_PREF_REWINDS
            ) {
              prefixRewindCount += 1;
              targetIdx = Math.max(-1, repRes.firstBrokenPrefixIdx - 1);
              continue;
            } else if (repRes.noMove && targetIdx > 0) {
              noMovePairsTested.add(`repair_${repRes.fromIdx}->${targetIdx}`);
              if (noMovePairsTested.size >= 2 && repRes.triedBothProtocols) {
                aiSortLocked = true;
                this.state.aiSortLocked = true;
                break;
              }
            }
          }

          const repairSave = await this.dragExecutor.clickAgodaSaveOrderButton(
            session.page,
            this.createAgodaHost(),
            () => inFlightReorderCount,
            5000,
          );
          if (repairSave.clicked) {
            await this.interruptibleSleep(500);
          } else if (!usesDeferredSaveBar && inFlightReorderCount > 0) {
            await waitServerSaveSettled();
          }
          audit = await readCurrentAudit();
        }

        // Xác minh thẻ #1 đã có huy hiệu Ảnh chính / Main photo hay chưa trước khi rơi vào fallback nút "Đặt làm ảnh chính"
        let firstCardHasMainBadge = true;
        try {
          const badgeScan = await this.scanLiveAgodaSections(session.page);
          const matchedLiveSec = this.resolveMatchingLiveSection(
            badgeScan,
            sectionId,
            sectionDomIndex,
            new Set(targetPhotoKeys),
          );
          if (matchedLiveSec && matchedLiveSec.cards[0]) {
            firstCardHasMainBadge = matchedLiveSec.cards[0].isMainPhoto;
          }
        } catch {
          // ignore
        }

        // Đảm bảo Ảnh chính (#1) khớp tuyệt đối và có huy hiệu Ảnh chính
        if (
          (!audit.isMainMatched || !firstCardHasMainBadge) &&
          orderedItems.length > 0 &&
          !aiSortLocked
        ) {
          const mainRes = await this.withSafePage(
            session,
            'Đảm bảo Ảnh chính (#1)',
            (page) =>
              this.trySetMainPhotoViaUi(page, {
                sectionId,
                sectionDomIndex,
                expectedCardKeys: targetPhotoKeys,
                desiredMainItem: orderedItems[0],
              }),
          );
          if (mainRes.updated) {
            this.addLog('success', mainRes.detail);
            const mainSave = await this.dragExecutor.clickAgodaSaveOrderButton(
              session.page,
              this.createAgodaHost(),
              () => inFlightReorderCount,
              5000,
            );
            if (mainSave.clicked) {
              await this.interruptibleSleep(500);
            } else {
              await waitServerSaveSettled();
            }
            audit = await readCurrentAudit();
          }
        }

        await this.clickSaveButtonIfPresent(session.page, () => inFlightReorderCount);

        this.state.movedSuccessCount = movedSuccessCount;
        this.state.totalMovesNeeded = initialMinMoves;
        this.state.exactMatchesCount = audit.exactMatches;
        this.state.auditTotalCount = audit.total;
        this.state.mainPhotoExactMatch = audit.isMainMatched;
        this.state.mainPhotoUpdated = audit.isMainMatched;
        this.state.aiSortLocked = aiSortLocked;
        this.state.completedAt = Date.now();
        this.state.elapsedMs = this.state.completedAt - this.state.startedAt;
        const elapsedSec = (this.state.elapsedMs / 1000).toFixed(1);

        const auditLine = `Đối chiếu thực tế trên Agoda: Khớp ${audit.exactMatches}/${audit.total} vị trí với bản Xem trước (Ảnh chính #1 khớp: ${
          audit.isMainMatched ? 'CÓ' : 'KHÔNG'
        }) — Tổng thời gian: ${elapsedSec}s.`;

        let applyWarning: string | undefined;
        if (aiSortLocked) {
          this.state.applyMethod = audit.isMainMatched
            ? movedSuccessCount > 0
              ? 'drag_drop'
              : 'main_photo_only'
            : 'none';
          applyWarning = audit.isMainMatched
            ? 'Đã cập nhật Ảnh chính (#1) — Trang Agoda này đang bật chế độ khóa sắp xếp các ảnh phụ bằng AI.'
            : 'Trang Agoda đang bật khóa sắp xếp AI hoặc từ chối kéo-thả DOM.';
          this.state.step = `${applyWarning} | ${auditLine}`;
          this.addLog('warn', auditLine);
        } else if (audit.exactMatches < audit.total) {
          applyWarning = `Chỉ khớp ${audit.exactMatches}/${audit.total} vị trí với bản Xem trước (còn lệch vị trí #${audit.mismatchedIndices
            .slice(0, 6)
            .map((i) => i + 1)
            .join(', #')}).`;
          this.state.step = auditLine;
          this.addLog('warn', auditLine);
        } else {
          this.state.step = auditLine;
          this.addLog('success', auditLine);
        }

        this.state.applyWarning = applyWarning;
        this.state.phase = 'done';
        this.state.phaseProgressPct = 100;
        this.state.status = 'completed';
        this.emitState();

        this.activityLog?.record({
          step: 'agoda-sorter',
          toolName: 'Sắp xếp ảnh Agoda',
          targetName:
            this.state.hotelTitle ||
            `Agoda #${this.state.propertyId || 'Extranet'}`,
          inputSummary: `${this.state.agodaUrl} [${sectionTitle}]`,
          statsText: `${sectionTitle}: Khớp ${audit.exactMatches}/${audit.total} (Chính #1=${
            audit.isMainMatched ? 'OK' : 'Không'
          })`,
          durationSec: (this.state.elapsedMs || 0) / 1000,
          status: 'success',
        });
        this.asyncJob?.completeJob(
          'agoda_sorter',
          {
            sectionTitle,
            exactMatches: audit.exactMatches,
            total: audit.total,
          },
          audit.exactMatches,
        );
      } finally {
        session.page.off('request', onRequest);
        session.page.off('requestfinished', onRequestDone);
        session.page.off('requestfailed', onRequestDone);
        session.page.off('response', onResponse);
      }
    } catch (err) {
      if (
        this.stopRequested ||
        (err instanceof Error && err.message === '__STOPPED__')
      ) {
        this.activityLog?.record({
          step: 'agoda-sorter',
          toolName: 'Sắp xếp ảnh Agoda',
          targetName:
            this.state.hotelTitle ||
            `Agoda #${this.state.propertyId || 'Extranet'}`,
          statsText: `Đã dừng ở ${this.state.appliedCount}/${this.state.totalApplySteps} ảnh`,
          durationSec:
            (Date.now() - (this.state.startedAt || Date.now())) / 1000,
          status: 'stopped',
        });
        return;
      }
      const msg = err instanceof Error ? err.message : String(err);
      this.asyncJob?.failJob('agoda_sorter', msg);
      void this.traceRecorder?.capturePageFailure(
        'agoda_sorter',
        session?.page,
        err,
        this.state.logs.slice(-15).map((l) => l.message),
      );
      this.state.status = 'error';
      this.state.phase = 'idle';
      this.state.error = msg;
      this.state.step = `Lỗi áp dụng thứ tự: ${msg}`;
      this.state.completedAt = Date.now();
      this.state.elapsedMs = this.state.completedAt - this.state.startedAt;
      this.addLog('error', msg);
      this.emitState();
    } finally {
      this.overnightMode?.unregisterActiveJob(overnightKey);
      await this.cleanupStaleIsolationDom(session?.page).catch(() => undefined);
      await this.clearAnyDeviceMetricsOverride(session).catch(() => undefined);
      if (this.activeCdpBrowser === session?.browser) {
        this.activeCdpBrowser = null;
      }
      this.activePage = null;
      if (session?.cdpSession) {
        await session.cdpSession.detach().catch(() => undefined);
      }
      if (session?.browser) {
        await session.browser.close().catch(() => undefined);
      }
    }
  }
}
