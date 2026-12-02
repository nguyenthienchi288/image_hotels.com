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
  chromium,
  Page,
  Request as PwRequest,
} from 'playwright';
import sharp from 'sharp';
import { ActivityLogService } from '../activity-log/activity-log.service';
import { GeminiClientService } from '../image-tools/gemini-client.service';
import {
  AgodaSorterCacheService,
  CachedAgodaPhotoClassification,
} from './agoda-sorter-cache.service';
import { AgodaSorterGateway } from './agoda-sorter.gateway';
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
  analyzeCapturedReorderRequest,
  auditSectionOrderMatch,
  buildAgodaContactSheetPrompt,
  buildAgodaRoomContactSheetPrompt,
  buildContactSheetJpeg,
  buildSectionId,
  computeDirectionalDropPoint,
  computeRankedOrder,
  computeRoomSectionRankedOrder,
  decodeContactSheetAgodaAiRows,
  decodeContactSheetAgodaRoomAiRows,
  extractAgodaPhotoIdFromUrl,
  extractAgodaPropertyId,
  normalizeAgodaImageKey,
  normalizePhotoKey,
  normalizeRoomTierOrder,
  normalizeTierOrder,
  optimizeAgodaThumbUrlForAi,
  parseSectionHeadingText,
  rebuildReorderPayload,
  verifyStrictTargetMove,
} from './agoda-sorter.utils';

interface RawDomAgodaCard {
  currentIndex: number;
  thumbUrl: string;
  canonicalUrlKey: string;
  photoId: string;
  isMainPhoto: boolean;
  box: {
    left: number;
    top: number;
    width: number;
    height: number;
    centerX: number;
    centerY: number;
  };
  safeDragPoint: {
    absX: number;
    absY: number;
  };
}

interface RawDomAgodaSection {
  sectionId: string;
  sectionTitle: string;
  baseName: string;
  kind: AgodaSectionKind;
  expectedCount: number | null;
  domSectionIndex: number;
  containerTop: number;
  cards: RawDomAgodaCard[];
}

interface CapturedJsonRequest {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: unknown;
  status?: number;
}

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
  applyWarning: undefined,
  logs: [],
  startedAt: 0,
});

interface AgodaSessionHandle {
  browser: Browser | null;
  page: Page;
  cdpSession: CDPSession | null;
  cdpUrl?: string;
  agodaUrl?: string;
  targetTabId?: string;
}

@Injectable()
export class AgodaSorterService {
  private readonly logger = new Logger(AgodaSorterService.name);
  private readonly workingProfileDir = path.resolve(
    process.cwd(),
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
  private activeCdpSession: CDPSession | null = null;

  constructor(
    private readonly gateway: AgodaSorterGateway,
    private readonly geminiClient: GeminiClientService,
    private readonly cacheService: AgodaSorterCacheService,
    @Optional() private readonly activityLog?: ActivityLogService,
  ) {
    this.gateway.registerStateProvider(() => this.getSyncPayload());
  }

  clearHotelCache(propertyId?: string): AgodaCacheClearResponse {
    const cleanProp = (propertyId || '').trim();
    const removedCount = this.cacheService.clearHotelCache(cleanProp || undefined);
    const msg = cleanProp
      ? `Đã xóa cache AI của khách sạn #${cleanProp} (${removedCount} ảnh).`
      : `Đã xóa toàn bộ cache AI Agoda (${removedCount} ảnh).`;
    this.addLog('info', `🗑️ ${msg}`);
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
    const clean = (raw || 'http://127.0.0.1:9222').trim().replace(/\/+$/, '');
    return clean || 'http://127.0.0.1:9222';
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
      this.state.status === 'scanning' ||
      this.state.status === 'ranking' ||
      this.state.status === 'applying'
    ) {
      throw new BadRequestException(
        'Công cụ Sắp xếp ảnh Agoda đang xử lý một tiến trình khác. Vui lòng đợi xong hoặc bấm Dừng an toàn.',
      );
    }
  }

  private async interruptibleSleep(ms: number): Promise<void> {
    const end = Date.now() + Math.max(0, ms);
    while (Date.now() < end) {
      if (this.stopRequested) throw new Error('__STOPPED__');
      const chunk = Math.min(80, Math.max(10, end - Date.now()));
      await new Promise((r) => setTimeout(r, chunk));
    }
    if (this.stopRequested) throw new Error('__STOPPED__');
  }

  private checkStop(): void {
    if (this.stopRequested) throw new Error('__STOPPED__');
  }

  stopCurrentJob(): AgodaSorterState {
    if (
      this.state.status === 'scanning' ||
      this.state.status === 'ranking' ||
      this.state.status === 'applying'
    ) {
      this.stopRequested = true;
      this.activeAbortController?.abort();
      void this.clearVirtualViewportOverride().catch(() => undefined);
      this.state.status = 'stopped';
      this.state.step = 'Đã dừng an toàn theo yêu cầu người dùng.';
      this.state.completedAt = Date.now();
      this.addLog('warn', '⏹ Đã nhận lệnh dừng an toàn từ người dùng.');
      this.emitState();
    }
    return this.getState();
  }

  async checkCdpStatus(
    rawCdpUrl?: string,
    preferredTabId?: string,
  ): Promise<AgodaCdpStatus> {
    const cdpUrl = this.normalizeCdpUrl(rawCdpUrl);
    try {
      const resp = await axios.get<
        Array<{ id: string; title: string; url: string; type: string }>
      >(`${cdpUrl}/json/list`, { timeout: 2500 });

      const pages = Array.isArray(resp.data)
        ? resp.data.filter((t) => t.type === 'page')
        : [];

      const agodaTabs: AgodaTabInfo[] = pages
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

      const res: AgodaCdpStatus = {
        connected: true,
        cdpUrl,
        allTabsCount: pages.length,
        agodaTabs,
        selectedTab,
        message: selectedTab
          ? `Đã kết nối Chrome (${agodaTabs.length} tab Agoda Extranet đang mở)`
          : `Chrome Port 9222 đang mở (${pages.length} tab) — nhập URL Agoda để tự mở tab mới mà không ảnh hưởng Google Flow`,
      };
      this.cdpState = res;
      this.gateway.emitCdp(res);
      return res;
    } catch {
      const res: AgodaCdpStatus = {
        connected: false,
        cdpUrl,
        allTabsCount: 0,
        agodaTabs: [],
        message: 'Chưa phát hiện cổng kết nối Chrome (9222)',
      };
      this.cdpState = res;
      this.gateway.emitCdp(res);
      return res;
    }
  }

  async getActiveAgodaTab(
    rawCdpUrl?: string,
  ): Promise<{ found: boolean; tab?: AgodaTabInfo; message: string }> {
    const status = await this.checkCdpStatus(rawCdpUrl);
    if (!status.connected) {
      return {
        found: false,
        message: 'Chưa kết nối được Chrome Port 9222.',
      };
    }
    const chosen = status.selectedTab;
    if (!chosen) {
      return {
        found: false,
        message:
          'Không tìm thấy tab portal.agoda.com nào đang mở trên Chrome Port 9222.',
      };
    }
    return {
      found: true,
      tab: chosen,
      message: `Đã lấy link tab Agoda: ${chosen.url}`,
    };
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
      'Không tìm thấy Google Chrome trên máy. Vui lòng tự mở Chrome với cờ --remote-debugging-port=9222.',
    );
  }

  async launchWorkingChrome(
    rawCdpUrl?: string,
    rawAgodaUrl?: string,
  ): Promise<AgodaCdpStatus> {
    const cdpUrl = this.normalizeCdpUrl(rawCdpUrl);
    const existing = await this.checkCdpStatus(cdpUrl);
    const targetUrl =
      (rawAgodaUrl || '').trim() || 'https://portal.agoda.com/';

    if (existing.connected) {
      // Nếu Chrome đã mở mà chưa có tab Agoda nào & user cung cấp link hợp lệ -> mở thêm tab mới (giữ nguyên các tab Google Flow)
      if (!existing.selectedTab && this.isAgodaExtranetUrl(targetUrl)) {
        try {
          const browser = await chromium.connectOverCDP(cdpUrl, {
            timeout: 5000,
          });
          const ctx = browser.contexts()[0];
          if (ctx) {
            const p = await ctx.newPage();
            await p
              .goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 25000 })
              .catch(() => undefined);
            await p.bringToFront().catch(() => undefined);
          }
          await browser.close().catch(() => undefined);
        } catch {
          // ignore open helper errors
        }
        return this.checkCdpStatus(cdpUrl);
      }
      return existing;
    }

    const parsed = new URL(cdpUrl);
    const port = parsed.port || '9222';
    const chromePath = this.findChromeExecutable();
    fs.mkdirSync(this.workingProfileDir, { recursive: true });

    this.addLog(
      'info',
      `Đang khởi động Chrome làm việc (port ${port}, profile riêng dùng chung)...`,
    );

    const child = spawn(
      chromePath,
      [
        `--remote-debugging-port=${port}`,
        `--user-data-dir=${this.workingProfileDir}`,
        '--start-maximized',
        '--no-first-run',
        '--no-default-browser-check',
        targetUrl,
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
          'success',
          'Đã mở Chrome làm việc (Port 9222). Nếu chưa đăng nhập Agoda Extranet, hãy đăng nhập 1 lần trên tab đó.',
        );
        return check;
      }
    }

    return this.checkCdpStatus(cdpUrl);
  }

  private async applyAgodaCdpPerformanceBoost(
    page: Page,
  ): Promise<CDPSession | null> {
    try {
      // Đảm bảo trang luôn chạy chuẩn tỷ lệ 1:1 (zoom = 100%), tuyệt đối không bị lệch hit-box
      await page
        .evaluate(() => {
          if (document.body) document.body.style.zoom = '';
          if (document.documentElement) {
            document.documentElement.style.zoom = '';
          }
        })
        .catch(() => undefined);

      const cdp = await page.context().newCDPSession(page);
      this.activeCdpSession = cdp;
      await cdp.send('Network.enable').catch(() => undefined);
      await cdp
        .send('Network.setBlockedURLs', {
          urls: [
            '*egglytics-ingest*',
            '*datadoghq*',
            '*sentry.io*',
            '*google-analytics*',
            '*doubleclick*',
            '*googletagmanager*',
            '*hotjar*',
          ],
        })
        .catch(() => undefined);
      await cdp.send('Page.enable').catch(() => undefined);
      await cdp
        .send('Emulation.setFocusEmulationEnabled', { enabled: true })
        .catch(() => undefined);
      this.addLog(
        'info',
        '⚡ Đã kích hoạt CDP Boost: Chặn spam 503 (egglytics/analytics) & bật Focus Emulation chống bóp tab nền.',
      );
      return cdp;
    } catch {
      return null;
    }
  }

  private async applyVirtualViewportOverride(
    session: AgodaSessionHandle,
    desiredHeight = 4200,
  ): Promise<number> {
    const height = Math.min(6000, Math.max(2400, Math.round(desiredHeight)));
    try {
      if (!session.cdpSession && !session.page.isClosed()) {
        session.cdpSession = await session.page.context().newCDPSession(session.page);
      }
      const cdp = session.cdpSession || this.activeCdpSession;
      if (!cdp) return 0;
      this.activeCdpSession = cdp;
      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width: 1920,
        height,
        deviceScaleFactor: 1,
        mobile: false,
      });
      this.addLog(
        'info',
        `🖥️ Đã mở Viewport ảo CDP 1:1 (1920×${height}, zoom=100%) — giữ nguyên tọa độ DnD chính xác tuyệt đối.`,
      );
      return height;
    } catch (err) {
      this.logger.warn(
        `Không đặt được Virtual Viewport CDP: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      return 0;
    }
  }

  private async clearVirtualViewportOverride(
    session?: AgodaSessionHandle | null,
  ): Promise<void> {
    const cdp = session?.cdpSession || this.activeCdpSession;
    if (!cdp) return;
    await cdp.send('Emulation.clearDeviceMetricsOverride').catch(() => undefined);
    if (this.activeCdpSession === cdp) {
      this.activeCdpSession = null;
    }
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
    let browser: Browser;
    try {
      browser = await chromium.connectOverCDP(cleanCdp, { timeout: 6000 });
    } catch (err) {
      throw new BadRequestException(
        `Không kết nối được Chrome Port 9222 (${cleanCdp}). Hãy bấm "Mở Chrome làm việc" trước. (${
          err instanceof Error ? err.message : String(err)
        })`,
      );
    }

    const context = browser.contexts()[0];
    if (!context) {
      await browser.close().catch(() => undefined);
      throw new BadRequestException(
        'Chrome đang chạy không có cửa sổ trình duyệt nào hoạt động.',
      );
    }

    const pages = browser.contexts().flatMap((ctx) => ctx.pages());
    const desiredUrl = (params.agodaUrl || '').trim();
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
          // ignore
        }
      }
    }

    // 3. Reuse tab Agoda sẵn có (TUYỆT ĐỐI không đóng/chiếm tab Google Flow)
    if (!chosenPage) {
      chosenPage =
        pages.find((p) => !p.isClosed() && this.isAgodaPhotosUrl(p.url())) ||
        pages.find((p) => !p.isClosed() && this.isAgodaExtranetUrl(p.url()));
    }

    const waitUntilTargetPropertyRendered = async (
      page: Page,
      targetPropId: string,
    ): Promise<void> => {
      // Tuyệt đối không chờ networkidle (Agoda spam analytics gây treo hàng chục giây)
      const deadline = Date.now() + 6000;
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
                return Boolean(src) || (r.width >= 60 && r.height >= 45);
              },
            );
            if (hasImgs) return true;
            return /\(\s*\d+\s*\)/.test(document.body?.innerText?.slice(0, 1500) || '');
          })
          .catch(() => false);
        if (propMatched && hasRenderedContent) {
          return;
        }
        await this.interruptibleSleep(180);
      }
    };

    let cdpSession: CDPSession | null = null;

    if (!chosenPage) {
      if (!desiredUrl || !this.isAgodaExtranetUrl(desiredUrl)) {
        await browser.close().catch(() => undefined);
        throw new BadRequestException(
          'Chưa thấy tab portal.agoda.com nào trên Chrome Port 9222. Vui lòng nhập link trang ảnh Agoda (VD: https://portal.agoda.com/vi-vn/app/setting/photos/...) để hệ thống tự mở tab mới.',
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
      const currentTabPropId = extractAgodaPropertyId(chosenPage.url());
      const currentCleanUrl = chosenPage.url().replace(/\/+$/, '');
      const desiredCleanUrl = desiredUrl.replace(/\/+$/, '');
      const needForceGoto = Boolean(
        desiredUrl &&
          this.isAgodaExtranetUrl(desiredUrl) &&
          ((desiredPropId && currentTabPropId !== desiredPropId) ||
            (!desiredPropId && currentCleanUrl !== desiredCleanUrl)),
      );

      await chosenPage.bringToFront().catch(() => undefined);
      if (needForceGoto) {
        this.addLog(
          'info',
          `🔄 Đang điều hướng bắt buộc sang Khách sạn #${desiredPropId || 'mới'}: ${desiredUrl}...`,
        );
        await chosenPage.goto(desiredUrl, {
          waitUntil: 'domcontentloaded',
          timeout: 25000,
        });
        await waitUntilTargetPropertyRendered(chosenPage, desiredPropId);
        const confirmedTitle = await chosenPage.title().catch(() => '');
        this.addLog(
          'success',
          `🔗 Đã xác nhận đúng trang Khách sạn #${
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
        `⚠️ Phát hiện mất kết nối CDP trong bước [${label}] — Đang thử tự kết nối lại tab Agoda trên Chrome Port 9222...`,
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
          '🔗 Đã kết nối lại thành công tab Agoda trên Chrome Port 9222! Tiếp tục xử lý...',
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
    const url = page.url().toLowerCase();
    if (/signin|login|auth|sso|account\/login/i.test(url)) {
      return true;
    }
    return page
      .evaluate(() => {
        const pwInput = document.querySelector(
          'input[type="password"]',
        ) as HTMLElement | null;
        if (pwInput) {
          const r = pwInput.getBoundingClientRect();
          if (r.width > 0 && r.height > 0) return true;
        }
        const imgs = Array.from(document.querySelectorAll('img')).filter((im) => {
          const r = im.getBoundingClientRect();
          return r.width >= 90 && r.height >= 70;
        });
        const bodyTxt = (document.body?.innerText || '').trim();
        if (
          imgs.length === 0 &&
          /sign in|log in|đăng nhập|forgot password|quên mật khẩu/i.test(bodyTxt)
        ) {
          return true;
        }
        return false;
      })
      .catch(() => false);
  }

  private async ensureAllPhotosTabActive(page: Page): Promise<string> {
    const title = await page
      .evaluate(() => {
        // Click tab "Mọi ảnh" / "All photos" nếu đang đứng ở tab nhóm khác (TUYỆT ĐỐI không chạm nút xóa)
        const candidates = Array.from(
          document.querySelectorAll(
            '[role="tab"], button, a, div[role="button"]',
          ),
        ) as HTMLElement[];

        for (const el of candidates) {
          const r = el.getBoundingClientRect();
          if (r.width <= 0 || r.height <= 0 || r.top > 460) continue;
          const txt = (el.innerText || el.textContent || '')
            .replace(/\s+/g, ' ')
            .trim();
          if (!txt || txt.length > 45) continue;
          if (/xóa|delete|trash|remove/i.test(txt)) continue;
          if (/^(Mọi ảnh|Tất cả ảnh|All photos?)(\s*\(\d+\))?$/i.test(txt)) {
            const selected =
              el.getAttribute('aria-selected') === 'true' ||
              el.classList.contains('active') ||
              el.getAttribute('data-active') === 'true';
            if (!selected) {
              el.click();
            }
            break;
          }
        }

        const heading = document.querySelector('h1, h2, [role="heading"]');
        const headingTxt = (heading?.textContent || '').trim();
        return (
          headingTxt ||
          document.title.replace(/\s*[-|]\s*Agoda.*$/i, '').trim()
        );
      })
      .catch(() => '');

    await this.interruptibleSleep(700);
    return title || 'Agoda Property';
  }

  /**
   * Priority 1: Directly extracts photo lists & section metadata from React Fiber / Props
   * without waiting for DOM lazy-loading or scrolling through hundreds of photos.
   */
  private async extractAgodaSectionsFromReactFiber(
    page: Page,
  ): Promise<RawDomAgodaSection[] | null> {
    const rawFiberData = await page
      .evaluate(() => {
        const headingMatches: Array<{
          text: string;
          top: number;
          count: number | null;
        }> = [];
        const candidates = Array.from(
          document.querySelectorAll('h1, h2, h3, h4, h5, [role="heading"], div, span, p'),
        );
        const seenHeadTxt = new Set<string>();
        for (const el of candidates) {
          if (el.closest('header, nav, footer, [role="dialog"]')) continue;
          const r = el.getBoundingClientRect();
          if (r.width <= 0 || r.height <= 0 || r.height > 90) continue;
          const txt = (el.textContent || '').replace(/\s+/g, ' ').trim();
          if (!txt || txt.length > 100) continue;
          if (/mọi ảnh|tất cả ảnh|all photos?|tải ảnh lên|upload/i.test(txt)) {
            continue;
          }
          const m = txt.match(/^(.*?)\s*\(\s*(\d+)\s*\)$/);
          if (!m) continue;
          if (seenHeadTxt.has(txt)) continue;
          seenHeadTxt.add(txt);
          headingMatches.push({
            text: txt,
            top: r.top + window.scrollY,
            count: Number(m[2]),
          });
        }
        headingMatches.sort((a, b) => a.top - b.top);

        const propHeading =
          headingMatches.find((h) =>
            /ảnh cơ sở lưu trú|property photos?|hình ảnh chỗ nghỉ|ảnh khách sạn|hotel photos?/i.test(
              h.text,
            ),
          ) || headingMatches[0];
        const expectedPropCount = propHeading?.count ?? null;

        // Duyệt tối đa 800 Fiber nodes quanh grid đầu tiên / #root để đảm bảo < 150ms
        const seeds: Element[] = [];
        const firstImg = document.querySelector('img');
        if (firstImg?.parentElement?.parentElement) {
          seeds.push(firstImg.parentElement.parentElement);
        }
        const rootEl =
          document.getElementById('root') ||
          document.getElementById('app') ||
          document.querySelector('main') ||
          document.body;
        if (rootEl) seeds.push(rootEl);

        const queue: Array<Record<string, unknown>> = [];
        const visitedFibers = new Set<unknown>();

        for (const seed of seeds) {
          let cur: Element | null = seed;
          for (let up = 0; up < 5 && cur; up++) {
            for (const k of Object.keys(cur)) {
              if (
                k.startsWith('__reactFiber$') ||
                k.startsWith('__reactInternalInstance$')
              ) {
                const f = (cur as unknown as Record<string, unknown>)[k];
                if (f && typeof f === 'object') {
                  queue.push(f as Record<string, unknown>);
                }
              }
            }
            cur = cur.parentElement;
          }
        }

        const photoArrays: Array<Array<{
          photoId: string;
          thumbUrl: string;
          isMainPhoto: boolean;
        }>> = [];

        const tryParsePhotoArray = (arr: unknown[]): void => {
          if (arr.length < 3 || arr.length > 500) return;
          const first = arr[0];
          if (!first || typeof first !== 'object' || Array.isArray(first)) return;
          const recFirst = first as Record<string, unknown>;
          const keys = Object.keys(recFirst);
          const urlField = [
            'thumbnailUrl',
            'thumbUrl',
            'url',
            'imageUrl',
            'src',
            'photoUrl',
            'originalUrl',
            'largeUrl',
            'path',
          ].find((k) => typeof recFirst[k] === 'string' && String(recFirst[k]).length > 12);
          const idField = [
            'photoId',
            'hotelPhotoId',
            'imageId',
            'mediaId',
            'id',
          ].find((k) => k in recFirst);

          if (!urlField || !idField || keys.length < 2) return;

          const parsed: Array<{
            photoId: string;
            thumbUrl: string;
            isMainPhoto: boolean;
          }> = [];
          const seenUrl = new Set<string>();
          for (const item of arr) {
            if (!item || typeof item !== 'object') continue;
            const rec = item as Record<string, unknown>;
            let rawUrl = String(rec[urlField] || '').trim();
            if (!rawUrl || rawUrl.startsWith('data:')) continue;
            if (rawUrl.startsWith('//')) rawUrl = `https:${rawUrl}`;
            if (!/^https?:\/\//i.test(rawUrl)) {
              if (/hotelImages\//i.test(rawUrl)) {
                rawUrl = `https://pix6.agoda.net/${rawUrl.replace(/^\/+/, '')}`;
              } else {
                continue;
              }
            }
            if (!/(agoda\.net|bstatic\.com|hotelImages)/i.test(rawUrl)) {
              continue;
            }
            if (seenUrl.has(rawUrl)) continue;
            seenUrl.add(rawUrl);

            const pidRaw = rec[idField];
            const photoId =
              pidRaw !== undefined && pidRaw !== null ? String(pidRaw).trim() : '';
            const isMainPhoto = Boolean(
              rec.isMain ||
                rec.isMainPhoto ||
                rec.isPrimary ||
                rec.isCover ||
                rec.mainPhoto,
            );
            parsed.push({ photoId, thumbUrl: rawUrl, isMainPhoto });
          }

          if (parsed.length >= 3) {
            photoArrays.push(parsed);
          }
        };

        const inspectObjForArrays = (obj: unknown, depth: number) => {
          if (!obj || typeof obj !== 'object' || depth > 3) return;
          if (Array.isArray(obj)) {
            tryParsePhotoArray(obj);
            return;
          }
          const rec = obj as Record<string, unknown>;
          for (const k of Object.keys(rec)) {
            const val = rec[k];
            if (Array.isArray(val)) {
              tryParsePhotoArray(val);
            } else if (
              val &&
              typeof val === 'object' &&
              depth < 2 &&
              /photo|image|media|list|data|gallery|section/i.test(k)
            ) {
              inspectObjForArrays(val, depth + 1);
            }
          }
        };

        let budget = 0;
        while (queue.length > 0 && budget < 800) {
          const node = queue.shift()!;
          if (visitedFibers.has(node)) continue;
          visitedFibers.add(node);
          budget += 1;

          if (node.memoizedProps) {
            inspectObjForArrays(node.memoizedProps, 0);
          }
          if (node.memoizedState) {
            let st = node.memoizedState as Record<string, unknown> | null;
            for (let s = 0; s < 8 && st; s++) {
              inspectObjForArrays(st.memoizedState, 0);
              st = (st.next as Record<string, unknown> | null) || null;
            }
          }
          if (node.child && typeof node.child === 'object') {
            queue.push(node.child as Record<string, unknown>);
          }
          if (node.sibling && typeof node.sibling === 'object') {
            queue.push(node.sibling as Record<string, unknown>);
          }
        }

        if (photoArrays.length === 0) return null;

        // Chọn mảng khớp expectedPropCount nhất (nếu có) hoặc mảng đầy đủ đầu tiên
        photoArrays.sort((a, b) => {
          if (expectedPropCount) {
            const dA = Math.abs(a.length - expectedPropCount);
            const dB = Math.abs(b.length - expectedPropCount);
            if (dA !== dB) return dA - dB;
          }
          return b.length - a.length;
        });

        const bestPropArray = photoArrays[0];
        if (
          expectedPropCount &&
          bestPropArray.length < Math.max(5, Math.floor(expectedPropCount * 0.85))
        ) {
          return null;
        }

        return {
          headingMatches,
          propHeadingText: propHeading?.text || '',
          bestPropArray,
        };
      })
      .catch(() => null);

    if (!rawFiberData || !rawFiberData.bestPropArray?.length) {
      return null;
    }

    const propParsed = parseSectionHeadingText(
      rawFiberData.propHeadingText || '',
      0,
    );
    const propSection: RawDomAgodaSection = {
      sectionId: 'property_main',
      sectionTitle: propParsed.sectionTitle,
      baseName: propParsed.baseName,
      kind: 'property',
      expectedCount:
        propParsed.expectedCount ?? rawFiberData.bestPropArray.length,
      domSectionIndex: 0,
      containerTop: 0,
      cards: rawFiberData.bestPropArray.map((item, idx) => ({
        currentIndex: idx,
        thumbUrl: item.thumbUrl,
        canonicalUrlKey: normalizeAgodaImageKey(item.thumbUrl),
        photoId: item.photoId || extractAgodaPhotoIdFromUrl(item.thumbUrl),
        isMainPhoto: item.isMainPhoto || idx === 0,
        box: {
          left: 0,
          top: idx * 20,
          width: 220,
          height: 160,
          centerX: 110,
          centerY: 80,
        },
        safeDragPoint: { absX: 110, absY: 80 },
      })),
    };

    const sections: RawDomAgodaSection[] = [propSection];
    const otherHeadings = (rawFiberData.headingMatches || []).filter(
      (h) => h.text !== rawFiberData.propHeadingText,
    );
    otherHeadings.forEach((h, i) => {
      const parsed = parseSectionHeadingText(h.text, i + 1);
      if (parsed.kind === 'room') {
        sections.push({
          sectionId: buildSectionId('room', i + 1, parsed.baseName),
          sectionTitle: parsed.sectionTitle,
          baseName: parsed.baseName,
          kind: 'room',
          expectedCount: parsed.expectedCount ?? 0,
          domSectionIndex: i + 1,
          containerTop: h.top,
          cards: [],
        });
      }
    });

    return sections;
  }

  /**
   * O(N) Section-Scoped DOM scanner running strictly at native 1:1 scale (zoom = 100%)
   * and reading lazy URL attributes (`data-src`, `data-original`, `srcset`) immediately.
   */
  private async scanLiveAgodaSections(
    page: Page,
    options?: { includeHeadingStubs?: boolean },
  ): Promise<RawDomAgodaSection[]> {
    const includeHeadingStubs = options?.includeHeadingStubs ?? false;

    const rawEval = await page.evaluate(
      ({ collectHeadings }) => {
        const minW = 95;
        const minH = 70;
        const maxW = 680;
        const maxH = 580;
        const rowBand = 40;

        const readImgUrl = (img: HTMLImageElement): string => {
          const candidates = [
            img.currentSrc,
            img.src,
            img.getAttribute('data-src'),
            img.getAttribute('data-original'),
            img.getAttribute('data-lazy-src'),
          ];
          for (const c of candidates) {
            const clean = (c || '').trim();
            if (clean && !clean.startsWith('data:')) return clean;
          }
          const srcset = (img.getAttribute('srcset') || '').trim();
          if (srcset) {
            const first = srcset.split(',')[0]?.trim().split(/\s+/)[0];
            if (first && !first.startsWith('data:')) return first;
          }
          return '';
        };

        const extractPhotoIdFromFiber = (startEl: Element | null): string => {
          const seenObjs = new Set<unknown>();
          const idKeys = [
            'photoId',
            'hotelPhotoId',
            'imageId',
            'mediaId',
            'pictureId',
            'id',
          ];

          const searchObject = (obj: unknown, depth: number): string => {
            if (!obj || typeof obj !== 'object' || depth > 4) return '';
            if (seenObjs.has(obj)) return '';
            seenObjs.add(obj);

            const rec = obj as Record<string, unknown>;
            for (const key of idKeys) {
              const val = rec[key];
              if (typeof val === 'number' && Number.isFinite(val) && val > 1000) {
                return String(val);
              }
              if (typeof val === 'string' && /^\d{4,}$/.test(val.trim())) {
                return val.trim();
              }
            }

            const nestedKeys = ['photo', 'image', 'item', 'data', 'media', 'card'];
            for (const nk of nestedKeys) {
              if (rec[nk] && typeof rec[nk] === 'object') {
                const found = searchObject(rec[nk], depth + 1);
                if (found) return found;
              }
            }
            return '';
          };

          let el: Element | null = startEl;
          for (let up = 0; up < 6 && el; up++) {
            const ownKeys = Object.keys(el);
            for (const k of ownKeys) {
              if (
                k.startsWith('__reactFiber$') ||
                k.startsWith('__reactProps$') ||
                k.startsWith('__reactInternalInstance$')
              ) {
                const fiberOrProps = (el as unknown as Record<string, unknown>)[
                  k
                ] as Record<string, unknown> | undefined;
                if (!fiberOrProps || typeof fiberOrProps !== 'object') continue;
                if ('memoizedProps' in fiberOrProps) {
                  let f: Record<string, unknown> | null = fiberOrProps;
                  for (let fUp = 0; fUp < 4 && f; fUp++) {
                    const found = searchObject(f.memoizedProps, 0);
                    if (found) return found;
                    f = (f.return as Record<string, unknown> | null) || null;
                  }
                } else {
                  const found = searchObject(fiberOrProps, 0);
                  if (found) return found;
                }
              }
            }
            el = el.parentElement;
          }
          return '';
        };

        const extractPhotoIdFromDomOrUrl = (
          cardEl: Element,
          src: string,
        ): string => {
          let cur: Element | null = cardEl;
          for (let i = 0; i < 6 && cur; i++) {
            const attrs = [
              'data-photo-id',
              'data-image-id',
              'data-rbd-draggable-id',
              'data-dnd-id',
              'data-id',
              'data-testid',
              'id',
            ];
            for (const attr of attrs) {
              const val = (cur.getAttribute(attr) || '').trim();
              if (!val) continue;
              const numMatch = val.match(/(\d{4,})/);
              if (numMatch?.[1]) return numMatch[1];
            }
            cur = cur.parentElement;
          }
          const mUrl =
            src.match(/\/hotelImages\/\d+\/(\d{4,})\//i) ||
            src.match(/[?&](?:photoId|imageId|id)=(\d{3,})/i) ||
            src.match(/\/(\d{5,})(?:_[a-z0-9]+)?\.(?:jpe?g|png|webp|avif)/i);
          return mUrl?.[1] || '';
        };

        const allImgs = Array.from(
          document.querySelectorAll('img'),
        ) as HTMLImageElement[];
        const validImgEntries: Array<{
          img: HTMLImageElement;
          rect: DOMRect;
          src: string;
        }> = [];
        for (const img of allImgs) {
          if (img.closest('header, nav, footer, .navbar, [role="dialog"]')) {
            continue;
          }
          const src = readImgUrl(img);
          if (!src) continue;
          if (/(logo|avatar|icon|sprite|flag|\.svg($|\?))/i.test(src)) continue;
          const ir = img.getBoundingClientRect();
          if (ir.width < minW || ir.height < minH) continue;
          if (ir.width > maxW || ir.height > maxH) continue;
          validImgEntries.push({ img, rect: ir, src });
        }

        // O(N) Pre-index đếm số validImgs trong từng ancestor (tối đa 10 cấp)
        const ancestorCount = new Map<HTMLElement, number>();
        for (const entry of validImgEntries) {
          let p: HTMLElement | null = entry.img.parentElement;
          for (let d = 0; d < 10 && p; d++) {
            if (p === document.body || p === document.documentElement) break;
            ancestorCount.set(p, (ancestorCount.get(p) || 0) + 1);
            p = p.parentElement;
          }
        }

        const findGridAndCard = (
          img: HTMLImageElement,
          ir: DOMRect,
        ): { gridContainer: HTMLElement; cardRoot: HTMLElement } => {
          let singleCard: HTMLElement = img.parentElement || img;
          let cur: HTMLElement | null = img.parentElement;
          for (let step = 0; step < 9 && cur; step++) {
            if (cur === document.body || cur === document.documentElement) break;
            const cnt = ancestorCount.get(cur) || 0;
            const cr = cur.getBoundingClientRect();
            if (cnt === 1 && cr.width <= ir.width * 2.3) {
              singleCard = cur;
              cur = cur.parentElement;
              continue;
            }
            if (cnt >= 2) {
              let directCard = singleCard;
              while (
                directCard.parentElement &&
                directCard.parentElement !== cur
              ) {
                directCard = directCard.parentElement;
              }
              return { gridContainer: cur, cardRoot: directCard };
            }
            cur = cur.parentElement;
          }

          cur = singleCard.parentElement;
          for (let step = 0; step < 6 && cur; step++) {
            if (cur === document.body || cur === document.documentElement) break;
            const style = window.getComputedStyle(cur);
            const cr = cur.getBoundingClientRect();
            const isGridLike =
              style.display.includes('grid') ||
              (style.display.includes('flex') && style.flexWrap === 'wrap') ||
              cr.width >= 480;
            if (isGridLike && (ancestorCount.get(cur) || 0) === 1) {
              let directCard = singleCard;
              while (
                directCard.parentElement &&
                directCard.parentElement !== cur
              ) {
                directCard = directCard.parentElement;
              }
              return { gridContainer: cur, cardRoot: directCard };
            }
            cur = cur.parentElement;
          }

          return {
            gridContainer: singleCard.parentElement || document.body,
            cardRoot: singleCard,
          };
        };

        const findHeadingForGrid = (gridEl: HTMLElement): string => {
          const gridTop = gridEl.getBoundingClientRect().top + window.scrollY;
          const candidates: Array<{
            text: string;
            bottom: number;
            score: number;
          }> = [];

          const evaluateCandidateEl = (node: Element | null) => {
            if (!node) return;
            const inspectTarget = (el: Element) => {
              if (gridEl.contains(el)) return;
              const r = el.getBoundingClientRect();
              if (r.width <= 0 || r.height <= 0) return;
              const absBottom = r.bottom + window.scrollY;
              if (absBottom > gridTop + 14 || gridTop - absBottom > 280) return;
              const raw = (el.textContent || '').replace(/\s+/g, ' ').trim();
              if (!raw || raw.length > 120) return;
              if (/mọi ảnh|tất cả ảnh|all photos?|tải ảnh lên|upload/i.test(raw)) {
                return;
              }
              const hasCount = /\(\s*\d+\s*\)$/.test(raw);
              const hasKeyword =
                /ảnh cơ sở lưu trú|property photos?|hình ảnh chỗ nghỉ|room|suite|deluxe|standard|superior|studio|villa|family|twin|double|king|queen|phòng/i.test(
                  raw,
                );
              const isHeadingTag =
                /^H[1-5]$/.test(el.tagName) ||
                el.getAttribute('role') === 'heading';
              if (!hasCount && !hasKeyword && !isHeadingTag) return;

              let score = 0;
              if (hasCount) score += 100;
              if (hasKeyword) score += 40;
              if (isHeadingTag) score += 25;
              score -= Math.max(0, gridTop - absBottom) * 0.1;
              candidates.push({ text: raw, bottom: absBottom, score });
            };

            inspectTarget(node);
            const innerEls = Array.from(
              node.querySelectorAll(
                'h1, h2, h3, h4, h5, [role="heading"], p, span, div',
              ),
            ).slice(0, 10);
            for (const child of innerEls) {
              inspectTarget(child);
            }
          };

          let cur: Element | null = gridEl;
          for (let up = 0; up < 4 && cur; up++) {
            let sib: Element | null = cur.previousElementSibling;
            for (let s = 0; s < 4 && sib; s++) {
              evaluateCandidateEl(sib);
              sib = sib.previousElementSibling;
            }
            cur = cur.parentElement;
          }

          if (candidates.length === 0) return '';
          candidates.sort((a, b) =>
            b.score !== a.score ? b.score - a.score : b.bottom - a.bottom,
          );
          return candidates[0].text;
        };

        const groupMap = new Map<
          HTMLElement,
          {
            containerTop: number;
            headingText: string;
            cards: Array<{
              thumbUrl: string;
              canonicalUrlKey: string;
              photoId: string;
              isMainPhoto: boolean;
              box: {
                left: number;
                top: number;
                width: number;
                height: number;
                centerX: number;
                centerY: number;
              };
              safeDragPoint: {
                absX: number;
                absY: number;
              };
            }>;
            seenKeys: Set<string>;
          }
        >();

        for (const { img, rect: ir, src } of validImgEntries) {
          const { gridContainer, cardRoot } = findGridAndCard(img, ir);
          const cr = cardRoot.getBoundingClientRect();
          const absTop = cr.top + window.scrollY;
          const absLeft = cr.left + window.scrollX;

          let canonicalUrlKey = src;
          try {
            const u = new URL(src, 'https://portal.agoda.com');
            canonicalUrlKey = `${u.hostname.toLowerCase().replace(/^pix\d+\./, 'pix.').replace(/^q-xx\./, 'pix.')}${u.pathname}`.toLowerCase();
          } catch {
            canonicalUrlKey = src.split(/[?#]/)[0].toLowerCase();
          }

          let group = groupMap.get(gridContainer);
          if (!group) {
            const gr = gridContainer.getBoundingClientRect();
            group = {
              containerTop: gr.top + window.scrollY,
              headingText: findHeadingForGrid(gridContainer),
              cards: [],
              seenKeys: new Set<string>(),
            };
            groupMap.set(gridContainer, group);
          }

          const bucketStep = 25;
          const dedupeKey = `${canonicalUrlKey}_${Math.round(absLeft / bucketStep)}_${Math.round(absTop / bucketStep)}`;
          if (group.seenKeys.has(dedupeKey)) continue;
          group.seenKeys.add(dedupeKey);

          const photoId =
            extractPhotoIdFromFiber(cardRoot) ||
            extractPhotoIdFromDomOrUrl(cardRoot, src);

          const cardText = (cardRoot.innerText || cardRoot.textContent || '')
            .replace(/\s+/g, ' ')
            .trim();
          const isMainPhoto =
            /ảnh chính|ảnh đại diện|main photo|primary photo|cover photo|ảnh bìa/i.test(
              cardText,
            );

          const absX = ir.left + window.scrollX + ir.width * 0.52;
          const absY = ir.top + window.scrollY + ir.height * 0.54;

          group.cards.push({
            thumbUrl: src,
            canonicalUrlKey,
            photoId,
            isMainPhoto,
            box: {
              left: absLeft,
              top: absTop,
              width: cr.width,
              height: cr.height,
              centerX: ir.left + ir.width / 2,
              centerY: ir.top + ir.height / 2,
            },
            safeDragPoint: { absX, absY },
          });
        }

        const sortedGroups = Array.from(groupMap.values())
          .filter((g) => g.cards.length > 0)
          .sort((a, b) => a.containerTop - b.containerTop);

        const sectionsOut = sortedGroups.map((g, gIdx) => {
          g.cards.sort((a, b) =>
            Math.abs(a.box.top - b.box.top) < rowBand
              ? a.box.left - b.box.left
              : a.box.top - b.box.top,
          );
          return {
            domSectionIndex: gIdx,
            containerTop: g.containerTop,
            headingText: g.headingText,
            cards: g.cards.map((c, idx) => ({
              currentIndex: idx,
              thumbUrl: c.thumbUrl,
              canonicalUrlKey: c.canonicalUrlKey,
              photoId: c.photoId,
              isMainPhoto: c.isMainPhoto,
              box: c.box,
              safeDragPoint: c.safeDragPoint,
            })),
          };
        });

        const headingStubs: Array<{ text: string; top: number }> = [];
        if (collectHeadings) {
          const seenH = new Set<string>();
          const hNodes = Array.from(
            document.querySelectorAll('h1, h2, h3, h4, h5, [role="heading"], div, span, p'),
          );
          for (const el of hNodes) {
            if (el.closest('header, nav, footer, [role="dialog"]')) continue;
            const r = el.getBoundingClientRect();
            if (r.width <= 0 || r.height <= 0 || r.height > 90) continue;
            const raw = (el.textContent || '').replace(/\s+/g, ' ').trim();
            if (!raw || raw.length > 100) continue;
            if (/mọi ảnh|tất cả ảnh|all photos?|tải ảnh lên|upload/i.test(raw)) {
              continue;
            }
            if (!/\(\s*\d+\s*\)$/.test(raw)) continue;
            if (seenH.has(raw)) continue;
            seenH.add(raw);
            headingStubs.push({ text: raw, top: r.top + window.scrollY });
          }
          headingStubs.sort((a, b) => a.top - b.top);
        }

        return { sectionsOut, headingStubs };
      },
      { collectHeadings: includeHeadingStubs },
    );

    const parsedSections: RawDomAgodaSection[] = rawEval.sectionsOut.map(
      (raw) => {
        const parsed = parseSectionHeadingText(
          raw.headingText,
          raw.domSectionIndex,
        );
        return {
          sectionId: buildSectionId(
            parsed.kind,
            raw.domSectionIndex,
            parsed.baseName,
          ),
          sectionTitle: parsed.sectionTitle,
          baseName: parsed.baseName,
          kind: parsed.kind,
          expectedCount: parsed.expectedCount,
          domSectionIndex: raw.domSectionIndex,
          containerTop: raw.containerTop,
          cards: raw.cards.map((card, idx) => ({
            ...card,
            currentIndex: idx,
          })),
        };
      },
    );

    if (
      parsedSections.length > 0 &&
      !parsedSections.some((s) => s.kind === 'property')
    ) {
      parsedSections[0].kind = 'property';
      parsedSections[0].sectionId = 'property_main';
    }

    if (includeHeadingStubs && rawEval.headingStubs.length > 0) {
      const existingTitles = new Set(
        parsedSections.map((s) => s.sectionTitle.toLowerCase()),
      );
      let nextIdx = parsedSections.length;
      for (const stub of rawEval.headingStubs) {
        if (existingTitles.has(stub.text.toLowerCase())) continue;
        const pStub = parseSectionHeadingText(stub.text, nextIdx);
        if (pStub.kind === 'room') {
          parsedSections.push({
            sectionId: buildSectionId('room', nextIdx, pStub.baseName),
            sectionTitle: pStub.sectionTitle,
            baseName: pStub.baseName,
            kind: 'room',
            expectedCount: pStub.expectedCount ?? 0,
            domSectionIndex: nextIdx,
            containerTop: stub.top,
            cards: [],
          });
          existingTitles.add(pStub.sectionTitle.toLowerCase());
          nextIdx += 1;
        }
      }
    }

    return parsedSections;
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
    // Priority 1: React Fiber state
    const fiberSections = await this.withSafePage(
      session,
      'Đọc React State',
      (page) => this.extractAgodaSectionsFromReactFiber(page),
    );
    if (fiberSections && fiberSections.length > 0) {
      const propSec =
        fiberSections.find((s) => s.kind === 'property') || fiberSections[0];
      this.addLog(
        'success',
        `⚡ Đọc thẳng React State (< 0.5s): lấy ngay ${propSec.cards.length} ảnh [${propSec.sectionTitle}] không cần cuộn trang!`,
      );
      return fiberSections;
    }

    // Priority 2: Viewport ảo CDP 1:1 (1920x4200) + Scoped Scroll ticks ngắn (tối đa 12s)
    this.addLog(
      'info',
      '⚡ Bật Viewport ảo CDP 1:1 (1920x4200) + cuộn giới hạn đúng khung [Ảnh cơ sở lưu trú] (tối đa 12s)...',
    );

    const collectedPropertyMap = new Map<string, RawDomAgodaCard>();
    let bestPropertyHeader = 'Ảnh cơ sở lưu trú';
    let bestPropertyExpected: number | null = null;
    let latestSections: RawDomAgodaSection[] = [];

    try {
      await this.withSafePage(session, 'Mở Viewport ảo CDP quét khung', async (page) => {
        await this.applyVirtualViewportOverride(session, 4200);
        await page
          .evaluate(() => window.scrollTo(0, 0))
          .catch(() => undefined);
      });
      await this.interruptibleSleep(120);

      const hardDeadline = Date.now() + 12_000;
      let prevCount = 0;
      let unchangedTicks = 0;

      for (let tick = 0; tick < 12; tick++) {
        this.checkStop();
        if (Date.now() > hardDeadline) break;

        const sectionsNow = await this.withSafePage(
          session,
          `Quét khung nhanh #${tick + 1}`,
          (page) =>
            this.scanLiveAgodaSections(page, {
              includeHeadingStubs: true,
            }),
        );
        latestSections = sectionsNow;

        const propSecNow =
          sectionsNow.find((s) => s.kind === 'property') || sectionsNow[0];
        if (propSecNow) {
          if (propSecNow.sectionTitle) {
            bestPropertyHeader = propSecNow.sectionTitle;
          }
          if (propSecNow.expectedCount) {
            bestPropertyExpected = propSecNow.expectedCount;
          }
          for (const card of propSecNow.cards) {
            const key =
              card.photoId || card.canonicalUrlKey || card.thumbUrl;
            if (key && !collectedPropertyMap.has(key)) {
              collectedPropertyMap.set(key, {
                ...card,
                currentIndex: collectedPropertyMap.size,
              });
            }
          }
        }

        const firstRoomWithCardsOrHeading = sectionsNow.find(
          (s) => s.kind === 'room' && s.containerTop > 0,
        );

        const navMetrics = await this.withSafePage(
          session,
          'Cuộn một nhịp ngắn',
          (page) =>
            page.evaluate(
              (roomBoundaryTop) => {
                const docH = Math.max(
                  document.documentElement.scrollHeight,
                  document.body?.scrollHeight || 0,
                );
                const curY = window.scrollY;
                const vh = window.innerHeight || 720;
                const passedRoomBoundary =
                  roomBoundaryTop > 0 && curY + vh >= roomBoundaryTop + 120;
                const atBottom = curY + vh >= docH - 40;

                if (!passedRoomBoundary && !atBottom) {
                  window.scrollBy({
                    top: Math.max(360, Math.round(vh * 0.85)),
                    behavior: 'instant' as ScrollBehavior,
                  });
                }
                return { passedRoomBoundary, atBottom };
              },
              firstRoomWithCardsOrHeading?.containerTop || 0,
            ),
        );

        const gotCount = collectedPropertyMap.size;
        if (bestPropertyExpected && gotCount >= bestPropertyExpected) {
          break;
        }
        if (navMetrics.passedRoomBoundary || navMetrics.atBottom) {
          break;
        }
        if (gotCount === prevCount && tick >= 2) {
          unchangedTicks += 1;
          if (unchangedTicks >= 2) break;
        } else {
          unchangedTicks = 0;
        }
        prevCount = gotCount;
        await this.interruptibleSleep(100);
      }

      await this.withSafePage(session, 'Cuộn về đầu trang', async (page) => {
        await page.evaluate(() => window.scrollTo(0, 0)).catch(() => undefined);
      });
    } finally {
      await this.clearVirtualViewportOverride(session).catch(() => undefined);
      await this.interruptibleSleep(120).catch(() => undefined);
    }

    // Hợp nhất các card đã gom trong suốt các nhịp cuộn vào section 'property'
    if (latestSections.length > 0) {
      const propIdx = Math.max(
        0,
        latestSections.findIndex((s) => s.kind === 'property'),
      );
      if (collectedPropertyMap.size > latestSections[propIdx].cards.length) {
        latestSections[propIdx] = {
          ...latestSections[propIdx],
          sectionTitle: bestPropertyHeader,
          expectedCount: bestPropertyExpected,
          cards: Array.from(collectedPropertyMap.values()).map((c, idx) => ({
            ...c,
            currentIndex: idx,
          })),
        };
      }
      return latestSections;
    }

    return this.scanLiveAgodaSections(session.page, {
      includeHeadingStubs: true,
    });
  }

  private async fetchThumbnailBuffers(
    page: Page | null,
    cards: Array<{ thumbUrl: string }>,
    signal: AbortSignal,
  ): Promise<Array<Buffer | null>> {
    const results: Array<Buffer | null> = new Array(cards.length).fill(null);
    let cursor = 0;
    const concurrency = 10;

    const worker = async () => {
      while (cursor < cards.length) {
        if (this.stopRequested || signal.aborted) return;
        const idx = cursor++;
        const rawUrl = cards[idx].thumbUrl;
        const fastUrl = optimizeAgodaThumbUrlForAi(rawUrl);
        let rawBuf: Buffer | null = null;

        try {
          const resp = await axios.get<ArrayBuffer>(fastUrl, {
            responseType: 'arraybuffer',
            timeout: 6000,
            signal,
            headers: {
              'User-Agent': CHROME_UA,
              Referer: 'https://portal.agoda.com/',
            },
          });
          rawBuf = Buffer.from(resp.data);
        } catch {
          rawBuf = null;
        }

        if (!rawBuf && fastUrl !== rawUrl) {
          try {
            const resp = await axios.get<ArrayBuffer>(rawUrl, {
              responseType: 'arraybuffer',
              timeout: 6000,
              signal,
              headers: {
                'User-Agent': CHROME_UA,
                Referer: 'https://portal.agoda.com/',
              },
            });
            rawBuf = Buffer.from(resp.data);
          } catch {
            rawBuf = null;
          }
        }

        if (!rawBuf && page && !page.isClosed()) {
          try {
            const resp = await page.request.get(rawUrl, { timeout: 6000 });
            if (resp.ok()) {
              rawBuf = Buffer.from(await resp.body());
            }
          } catch {
            rawBuf = null;
          }
        }

        if (rawBuf && rawBuf.length > 0) {
          try {
            results[idx] = await sharp(rawBuf)
              .rotate()
              .resize(320, 240, { fit: 'cover', position: 'centre' })
              .jpeg({ quality: 72, mozjpeg: true })
              .toBuffer();
          } catch {
            results[idx] = null;
          }
        }
      }
    };

    await Promise.all(
      Array.from({ length: Math.min(concurrency, cards.length) }, () =>
        worker(),
      ),
    );
    return results;
  }

  async proxyThumbnail(
    rawUrl: string,
  ): Promise<{ buffer: Buffer; contentType: string }> {
    const clean = (rawUrl || '').trim();
    if (!clean) {
      throw new BadRequestException('Thiếu URL thumbnail.');
    }
    let parsed: URL;
    try {
      parsed = new URL(clean);
    } catch {
      throw new BadRequestException('URL thumbnail không hợp lệ.');
    }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      throw new BadRequestException('Giao thức không được hỗ trợ.');
    }
    const host = parsed.hostname.toLowerCase();
    const allowed =
      host === 'agoda.net' ||
      host.endsWith('.agoda.net') ||
      host === 'agoda.com' ||
      host.endsWith('.agoda.com') ||
      host.endsWith('.bstatic.com');
    if (!allowed) {
      throw new BadRequestException(
        'Chỉ cho phép proxy ảnh từ CDN hợp lệ của Agoda.',
      );
    }

    const resp = await axios.get<ArrayBuffer>(parsed.toString(), {
      responseType: 'arraybuffer',
      timeout: 10000,
      headers: {
        'User-Agent': CHROME_UA,
        Referer: 'https://portal.agoda.com/',
      },
    });
    const contentType =
      String(resp.headers['content-type'] || '').split(';')[0] || 'image/jpeg';
    return { buffer: Buffer.from(resp.data), contentType };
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
        `🗑️ Đã xóa cache khách sạn #${propertyId} (${removed} ảnh) để phân tích AI mới từ đầu.`,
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
      `💾 Đã dùng lại cache ${cacheHits}/${cards.length} ảnh (0ms), cần phân tích mới ${cacheMisses} ảnh.`,
    );

    const modelSet = new Set<string>(this.state.modelsUsed);

    if (cacheMisses > 0) {
      this.state.phase = 'ai_contact_sheet';
      this.state.step = `Đang tải ${cacheMisses} thumbnail nhẹ để ghép Contact Sheet 4x4...`;
      this.emitState();

      const uncachedCards = uncachedIndices.map((i) => cards[i]);
      const resizedBuffers = await this.fetchThumbnailBuffers(
        page,
        uncachedCards,
        this.activeAbortController!.signal,
      );
      this.checkStop();

      const BATCH_SIZE = 16;
      const totalBatches = Math.ceil(uncachedCards.length / BATCH_SIZE);
      let completedBatches = 0;
      let doneUncachedCount = 0;
      let nextBatchCursor = 0;
      const CONCURRENCY = Math.min(2, totalBatches);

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
              cols: 4,
              tileWidth: 320,
              tileHeight: 240,
              quality: 72,
            });
          } catch {
            contactSheetBuf = null;
          }

          const promptText = isRoom
            ? buildAgodaRoomContactSheetPrompt(batchLen, section.sectionTitle)
            : buildAgodaContactSheetPrompt(batchLen);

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
                const resp = await this.geminiClient.generateJsonContent(
                  parts,
                  {
                    apiKey,
                    timeoutMs: 25_000,
                    maxAttempts: 6,
                    temperature: 0,
                    maxOutputTokens: 900,
                    disableThinking: true,
                    signal: this.activeAbortController?.signal,
                    onCongestion: ({ model, status, reason }) => {
                      this.addLog(
                        'warn',
                        `[Batch ${b + 1}/${totalBatches}] Model ${model} (${status ?? reason}) — chuyển nhanh model dự phòng...`,
                      );
                    },
                  },
                );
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
                const resp = await this.geminiClient.generateJsonContent(
                  parts,
                  {
                    apiKey,
                    timeoutMs: 25_000,
                    maxAttempts: 6,
                    temperature: 0,
                    maxOutputTokens: 900,
                    disableThinking: true,
                    signal: this.activeAbortController?.signal,
                    onCongestion: ({ model, status, reason }) => {
                      this.addLog(
                        'warn',
                        `[Batch ${b + 1}/${totalBatches}] Model ${model} (${status ?? reason}) — chuyển nhanh model dự phòng...`,
                      );
                    },
                  },
                );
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
          this.state.step = `🤖 [AI Contact Sheet Batch ${completedBatches}/${totalBatches}] Xong ${doneUncachedCount}/${cacheMisses} ảnh mới (${usedModelLabel || 'Fallback'})...`;
          this.addLog(
            'info',
            `🤖 [AI Contact Sheet Batch ${completedBatches}/${totalBatches}] Hoàn tất 16-lưới ${batchLen} ảnh (${usedModelLabel || 'Fallback'}).`,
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
    const apiKey = this.geminiClient.resolveEffectiveKey(dto?.geminiApiKey);
    if (!apiKey) {
      throw new BadRequestException(
        'Chưa cấu hình GEMINI_API_KEY trong backend/.env và chưa nhập Key tùy chỉnh.',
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

    void this.runScanAndRank(dto, apiKey, tierOrder);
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
        this.state.status = 'login_required';
        this.state.phase = 'idle';
        this.state.step =
          '⚠️ Tab Agoda Extranet chưa đăng nhập! Vui lòng đăng nhập 1 lần ngay trên cửa sổ Chrome Port 9222 rồi bấm Quét lại.';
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
        `📂 Đã tách riêng [${targetDomSec.sectionTitle}: ${targetDomSec.cards.length} ảnh]${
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
      this.state.step = `✅ Hoàn tất trong ${elapsedSec}s! Đã phân tích [${targetDomSec.sectionTitle}] (${rankedPhotos.length} ảnh • Cache: ${this.state.cacheHitsCount} | Mới: ${this.state.cacheMissesCount}).`;
      if (rankedPhotos.length > 0) {
        this.addLog(
          'success',
          `⏱️ Xong Quét & Phân tích trong ${elapsedSec}s [${targetDomSec.sectionTitle}] (${rankedPhotos.length} ảnh, Model: ${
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
      await this.clearVirtualViewportOverride(session).catch(() => undefined);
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

    const apiKey = this.geminiClient.resolveEffectiveKey(dto?.geminiApiKey);
    if (!apiKey) {
      throw new BadRequestException(
        'Chưa cấu hình GEMINI_API_KEY trong backend/.env và chưa nhập Key tùy chỉnh.',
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
    this.state.step = `🤖 Đang phân tích AI cho khu vực "${targetSec.sectionTitle}"...`;
    this.emitState();

    void this.runRankSection(dto, targetSec, apiKey);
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
          await this.applyVirtualViewportOverride(secSession, 4200);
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
          await this.clearVirtualViewportOverride(secSession).catch(
            () => undefined,
          );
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
      this.state.step = `✅ Đã phân tích AI xong [${targetSec.sectionTitle}] trong ${secElapsed}s (${rankedPhotos.length} ảnh)!`;
      if (rankedPhotos.length > 0 && targetSec.kind === 'room') {
        const rt = rankedPhotos[0].roomTier || 'room_1_bedroom_wide';
        this.addLog(
          'success',
          `⏱️ Hoàn tất xếp hạng 4 tầng trong ${secElapsed}s cho "${targetSec.sectionTitle}". Ảnh #1 phòng đề xuất: ảnh gốc #${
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
    if (target.photoId) {
      const byId = liveCards.find((c) => c.photoId === target.photoId);
      if (byId) return byId;
    }
    if (target.canonicalUrlKey) {
      const byKey = liveCards.find(
        (c) => c.canonicalUrlKey === target.canonicalUrlKey,
      );
      if (byKey) return byKey;
    }
    return liveCards.find((c) => c.thumbUrl === target.thumbUrl);
  }

  private resolveMatchingLiveSection(
    liveSections: RawDomAgodaSection[],
    targetSectionId: string,
    targetDomIndex: number,
    expectedCardKeys: Set<string>,
  ): RawDomAgodaSection | undefined {
    const exactId = liveSections.find((s) => s.sectionId === targetSectionId);
    if (exactId) return exactId;

    // Fallback: khớp theo tỷ lệ trùng key trong container
    let bestOverlap: RawDomAgodaSection | undefined;
    let bestHits = 0;
    for (const sec of liveSections) {
      let hits = 0;
      for (const c of sec.cards) {
        if (expectedCardKeys.has(c.canonicalUrlKey)) hits += 1;
      }
      if (hits > bestHits) {
        bestHits = hits;
        bestOverlap = sec;
      }
    }
    if (bestOverlap && bestHits > 0) return bestOverlap;

    return liveSections[targetDomIndex] || liveSections[0];
  }

  private async scrollSectionCardIntoSafeViewport(
    page: Page,
    absTop: number,
  ): Promise<void> {
    await page
      .evaluate((y) => {
        const vh = window.innerHeight || 720;
        const safeTargetTop = Math.max(180, Math.round(vh * 0.2));
        window.scrollTo({
          top: Math.max(0, y - safeTargetTop),
          behavior: 'instant' as ScrollBehavior,
        });
      }, absTop)
      .catch(() => undefined);
    await this.interruptibleSleep(120);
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
    return page
      .evaluate(
        ({ sectionDomIndex, expectedCardKeys, srcKey, srcPhotoId, dstIdx }) => {
          const allImgs = Array.from(
            document.querySelectorAll('img'),
          ) as HTMLImageElement[];
          const validImgs: Array<{
            img: HTMLImageElement;
            rect: DOMRect;
            src: string;
          }> = [];
          for (const img of allImgs) {
            if (img.closest('header, nav, footer, .navbar, [role="dialog"]')) {
              continue;
            }
            const src = (
              img.currentSrc ||
              img.src ||
              img.getAttribute('data-src') ||
              ''
            ).trim();
            if (!src || src.startsWith('data:')) continue;
            if (/(logo|avatar|icon|sprite|flag|\.svg($|\?))/i.test(src)) continue;
            const ir = img.getBoundingClientRect();
            if (ir.width < 95 || ir.height < 70 || ir.width > 680) continue;
            validImgs.push({ img, rect: ir, src });
          }

          const normKey = (src: string): string => {
            try {
              const u = new URL(src, 'https://portal.agoda.com');
              return `${u.hostname.toLowerCase().replace(/^pix\d+\./, 'pix.').replace(/^q-xx\./, 'pix.')}${u.pathname}`.toLowerCase();
            } catch {
              return src.split(/[?#]/)[0].toLowerCase();
            }
          };

          const ancestorCount = new Map<HTMLElement, number>();
          for (const v of validImgs) {
            let p: HTMLElement | null = v.img.parentElement;
            for (let d = 0; d < 10 && p; d++) {
              if (p === document.body || p === document.documentElement) break;
              ancestorCount.set(p, (ancestorCount.get(p) || 0) + 1);
              p = p.parentElement;
            }
          }

          const gridGroups = new Map<
            HTMLElement,
            Array<{
              img: HTMLImageElement;
              cardRoot: HTMLElement;
              key: string;
              absTop: number;
              absLeft: number;
              absBottom: number;
            }>
          >();

          for (const { img, rect: ir, src } of validImgs) {
            let singleCard: HTMLElement = img.parentElement || img;
            let cur: HTMLElement | null = img.parentElement;
            let grid: HTMLElement | null = null;
            let cardRoot: HTMLElement = singleCard;

            for (let step = 0; step < 9 && cur; step++) {
              if (cur === document.body || cur === document.documentElement) break;
              const cnt = ancestorCount.get(cur) || 0;
              const cr = cur.getBoundingClientRect();
              if (cnt === 1 && cr.width <= ir.width * 2.3) {
                singleCard = cur;
                cur = cur.parentElement;
                continue;
              }
              if (cnt >= 2) {
                let dc = singleCard;
                while (dc.parentElement && dc.parentElement !== cur) {
                  dc = dc.parentElement;
                }
                grid = cur;
                cardRoot = dc;
                break;
              }
              cur = cur.parentElement;
            }

            if (!grid) {
              grid = singleCard.parentElement || document.body;
              cardRoot = singleCard;
            }

            const cr = cardRoot.getBoundingClientRect();
            const arr = gridGroups.get(grid) || [];
            arr.push({
              img,
              cardRoot,
              key: normKey(src),
              absTop: cr.top + window.scrollY,
              absLeft: cr.left + window.scrollX,
              absBottom: cr.bottom + window.scrollY,
            });
            gridGroups.set(grid, arr);
          }

          const sections = Array.from(gridGroups.entries())
            .map(([gridEl, cards]) => {
              cards.sort((a, b) =>
                Math.abs(a.absTop - b.absTop) < 40
                  ? a.absLeft - b.absLeft
                  : a.absTop - b.absTop,
              );
              const maxBottom = cards.reduce(
                (m, c) => Math.max(m, c.absBottom),
                0,
              );
              return {
                top: gridEl.getBoundingClientRect().top + window.scrollY,
                maxBottom,
                cards,
              };
            })
            .sort((a, b) => a.top - b.top);

          const keySet = new Set(expectedCardKeys);
          let targetSec = sections[sectionDomIndex];
          let bestHits = 0;
          for (const sec of sections) {
            let hits = 0;
            for (const c of sec.cards) {
              if (keySet.has(c.key)) hits += 1;
            }
            if (hits > bestHits) {
              bestHits = hits;
              targetSec = sec;
            }
          }

          const vh = window.innerHeight || 720;
          if (!targetSec) {
            return {
              foundSrc: false,
              foundDst: false,
              bothInViewport: false,
              vh,
              srcAbsTop: 0,
              dstAbsTop: 0,
              sectionBottomAbs: 0,
              srcRect: null,
              dstRect: null,
            };
          }

          let sCard = targetSec.cards.find((c) => c.key === srcKey);
          if (!sCard && srcPhotoId) {
            sCard = targetSec.cards.find(
              (c) =>
                (c.cardRoot.outerHTML || '')
                  .slice(0, 500)
                  .includes(srcPhotoId) || c.key.includes(srcPhotoId),
            );
          }
          const dCard = targetSec.cards[dstIdx];

          const sRect = sCard
            ? (() => {
                const r = sCard.cardRoot.getBoundingClientRect();
                return {
                  left: r.left,
                  top: r.top,
                  width: r.width,
                  height: r.height,
                  bottom: r.bottom,
                };
              })()
            : null;
          const dRect = dCard
            ? (() => {
                const r = dCard.cardRoot.getBoundingClientRect();
                return {
                  left: r.left,
                  top: r.top,
                  width: r.width,
                  height: r.height,
                  bottom: r.bottom,
                };
              })()
            : null;

          const isVisibleSafe = (
            r: { top: number; bottom: number } | null,
          ): boolean => Boolean(r && r.top >= 130 && r.bottom <= vh - 20);

          return {
            foundSrc: Boolean(sCard),
            foundDst: Boolean(dCard),
            bothInViewport: isVisibleSafe(sRect) && isVisibleSafe(dRect),
            vh,
            srcAbsTop: sCard ? sCard.absTop : 0,
            dstAbsTop: dCard ? dCard.absTop : 0,
            sectionBottomAbs: targetSec.maxBottom,
            srcRect: sRect
              ? {
                  left: sRect.left,
                  top: sRect.top,
                  width: sRect.width,
                  height: sRect.height,
                }
              : null,
            dstRect: dRect
              ? {
                  left: dRect.left,
                  top: dRect.top,
                  width: dRect.width,
                  height: dRect.height,
                }
              : null,
          };
        },
        params,
      )
      .catch(() => ({
        foundSrc: false,
        foundDst: false,
        bothInViewport: false,
        vh: 720,
        srcAbsTop: 0,
        dstAbsTop: 0,
        sectionBottomAbs: 0,
        srcRect: null,
        dstRect: null,
      }));
  }

  private async dispatchHtml5SectionDrag(
    page: Page,
    params: {
      sectionDomIndex: number;
      expectedCardKeys: string[];
      sKey: string;
      dKey: string;
      sPhotoId: string;
      dstIdx: number;
      dropXRatio: number;
    },
  ): Promise<void> {
    await page
      .evaluate(
        ({
          sectionDomIndex,
          expectedCardKeys,
          sKey,
          dKey,
          sPhotoId,
          dstIdx,
          dropXRatio,
        }) => {
          const allImgs = Array.from(
            document.querySelectorAll('img'),
          ) as HTMLImageElement[];
          const validImgs: Array<{
            img: HTMLImageElement;
            rect: DOMRect;
            src: string;
          }> = [];
          for (const img of allImgs) {
            if (img.closest('header, nav, footer, .navbar, [role="dialog"]')) {
              continue;
            }
            const src = (
              img.currentSrc ||
              img.src ||
              img.getAttribute('data-src') ||
              ''
            ).trim();
            if (!src || src.startsWith('data:')) continue;
            const ir = img.getBoundingClientRect();
            if (ir.width < 95 || ir.height < 70 || ir.width > 680) continue;
            validImgs.push({ img, rect: ir, src });
          }

          const normKey = (src: string): string => {
            try {
              const u = new URL(src, 'https://portal.agoda.com');
              return `${u.hostname.toLowerCase().replace(/^pix\d+\./, 'pix.').replace(/^q-xx\./, 'pix.')}${u.pathname}`.toLowerCase();
            } catch {
              return src.split(/[?#]/)[0].toLowerCase();
            }
          };

          const ancestorCount = new Map<HTMLElement, number>();
          for (const v of validImgs) {
            let p: HTMLElement | null = v.img.parentElement;
            for (let d = 0; d < 10 && p; d++) {
              if (p === document.body || p === document.documentElement) break;
              ancestorCount.set(p, (ancestorCount.get(p) || 0) + 1);
              p = p.parentElement;
            }
          }

          const gridGroups = new Map<
            HTMLElement,
            Array<{
              cardRoot: HTMLElement;
              key: string;
              absTop: number;
              absLeft: number;
            }>
          >();

          for (const { img, rect: ir, src } of validImgs) {
            let singleCard: HTMLElement = img.parentElement || img;
            let cur: HTMLElement | null = img.parentElement;
            let grid: HTMLElement | null = null;
            let cardRoot: HTMLElement = singleCard;
            for (let step = 0; step < 9 && cur; step++) {
              if (cur === document.body || cur === document.documentElement) break;
              const cnt = ancestorCount.get(cur) || 0;
              const cr = cur.getBoundingClientRect();
              if (cnt === 1 && cr.width <= ir.width * 2.3) {
                singleCard = cur;
                cur = cur.parentElement;
                continue;
              }
              if (cnt >= 2) {
                let dc = singleCard;
                while (dc.parentElement && dc.parentElement !== cur) {
                  dc = dc.parentElement;
                }
                grid = cur;
                cardRoot = dc;
                break;
              }
              cur = cur.parentElement;
            }
            if (!grid) {
              grid = singleCard.parentElement || document.body;
              cardRoot = singleCard;
            }
            const cr = cardRoot.getBoundingClientRect();
            const arr = gridGroups.get(grid) || [];
            arr.push({
              cardRoot,
              key: normKey(src),
              absTop: cr.top + window.scrollY,
              absLeft: cr.left + window.scrollX,
            });
            gridGroups.set(grid, arr);
          }

          const sections = Array.from(gridGroups.entries())
            .map(([g, cards]) => {
              cards.sort((a, b) =>
                Math.abs(a.absTop - b.absTop) < 40
                  ? a.absLeft - b.absLeft
                  : a.absTop - b.absTop,
              );
              return {
                top: g.getBoundingClientRect().top + window.scrollY,
                cards,
              };
            })
            .sort((a, b) => a.top - b.top);

          const keySet = new Set(expectedCardKeys);
          let targetSec = sections[sectionDomIndex];
          let bestHits = 0;
          for (const sec of sections) {
            let hits = 0;
            for (const c of sec.cards) {
              if (keySet.has(c.key)) hits += 1;
            }
            if (hits > bestHits) {
              bestHits = hits;
              targetSec = sec;
            }
          }
          if (!targetSec) return;

          const sCard = targetSec.cards.find((c) => c.key === sKey);
          const dCard =
            targetSec.cards[dstIdx] ||
            targetSec.cards.find((c) => c.key === dKey);
          if (!sCard || !dCard || sCard.cardRoot === dCard.cardRoot) return;

          const findDraggable = (root: HTMLElement): HTMLElement => {
            if (
              root.matches(
                '[draggable="true"], [data-rbd-draggable-id], [aria-roledescription="sortable"]',
              )
            ) {
              return root;
            }
            const inner = root.querySelector(
              '[draggable="true"], [data-rbd-draggable-id], [aria-roledescription="sortable"]',
            ) as HTMLElement | null;
            return inner || root;
          };

          const sEl = findDraggable(sCard.cardRoot);
          const dEl = findDraggable(dCard.cardRoot);

          const dt = new DataTransfer();
          try {
            dt.effectAllowed = 'move';
            dt.setData('text/plain', sPhotoId || sKey);
          } catch {
            // ignore
          }
          const sr = sEl.getBoundingClientRect();
          const dr = dEl.getBoundingClientRect();

          sEl.dispatchEvent(
            new DragEvent('dragstart', {
              bubbles: true,
              cancelable: true,
              dataTransfer: dt,
              clientX: sr.left + sr.width * 0.55,
              clientY: sr.top + sr.height * 0.6,
            }),
          );
          dEl.dispatchEvent(
            new DragEvent('dragenter', {
              bubbles: true,
              cancelable: true,
              dataTransfer: dt,
              clientX: dr.left + dr.width * dropXRatio,
              clientY: dr.top + dr.height * 0.55,
            }),
          );
          dEl.dispatchEvent(
            new DragEvent('dragover', {
              bubbles: true,
              cancelable: true,
              dataTransfer: dt,
              clientX: dr.left + dr.width * dropXRatio,
              clientY: dr.top + dr.height * 0.55,
            }),
          );
          dEl.dispatchEvent(
            new DragEvent('drop', {
              bubbles: true,
              cancelable: true,
              dataTransfer: dt,
              clientX: dr.left + dr.width * dropXRatio,
              clientY: dr.top + dr.height * 0.55,
            }),
          );
          sEl.dispatchEvent(
            new DragEvent('dragend', {
              bubbles: true,
              cancelable: true,
              dataTransfer: dt,
            }),
          );
        },
        params,
      )
      .catch(() => undefined);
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
    const {
      sectionId,
      sectionDomIndex,
      expectedCardKeys,
      targetPhotoKeys,
      targetIdx,
      desiredKey,
      desiredPhotoId,
    } = params;

    let anyDomChange = false;
    let firstFromIdx = -1;
    let lastMethod: 'pointer' | 'html5' | 'none' = 'none';

    for (let attempt = 0; attempt < 3; attempt++) {
      this.checkStop();

      const liveSections = await this.withSafePage(
        session,
        `Đọc DOM bước #${targetIdx + 1}`,
        (page) => this.scanLiveAgodaSections(page),
      );
      const liveSec = this.resolveMatchingLiveSection(
        liveSections,
        sectionId,
        sectionDomIndex,
        new Set(expectedCardKeys),
      );
      if (!liveSec) {
        return {
          ok: false,
          moved: anyDomChange,
          noMove: !anyDomChange,
          fromIdx: firstFromIdx,
          actualIndex: -1,
          firstBrokenPrefixIdx: -1,
          method: lastMethod,
        };
      }

      const liveKeys = liveSec.cards.map((c) => normalizePhotoKey(c));
      const fromIdx = liveKeys.indexOf(desiredKey);
      if (firstFromIdx === -1) firstFromIdx = fromIdx;

      if (fromIdx === -1) {
        return {
          ok: false,
          moved: anyDomChange,
          noMove: !anyDomChange,
          fromIdx,
          actualIndex: -1,
          firstBrokenPrefixIdx: -1,
          method: lastMethod,
        };
      }

      const preCheck = verifyStrictTargetMove(
        liveKeys,
        targetPhotoKeys,
        targetIdx,
      );
      if (preCheck.exactMatch) {
        return {
          ok: true,
          moved: anyDomChange,
          noMove: false,
          fromIdx,
          actualIndex: targetIdx,
          firstBrokenPrefixIdx: -1,
          method: lastMethod,
        };
      }
      if (fromIdx === targetIdx && preCheck.firstBrokenPrefixIdx !== -1) {
        return {
          ok: false,
          moved: anyDomChange,
          noMove: false,
          fromIdx,
          actualIndex: fromIdx,
          firstBrokenPrefixIdx: preCheck.firstBrokenPrefixIdx,
          method: lastMethod,
        };
      }

      // Đọc tọa độ nguyên bản 1:1 của thẻ nguồn (fromIdx) và thẻ đích (targetIdx)
      let pair = await this.withSafePage(
        session,
        `Lấy tọa độ #${fromIdx + 1} -> #${targetIdx + 1}`,
        (page) =>
          this.locateSectionCardPairRects(page, {
            sectionDomIndex: liveSec.domSectionIndex,
            expectedCardKeys,
            srcKey: desiredKey,
            srcPhotoId: desiredPhotoId,
            dstIdx: targetIdx,
          }),
      );

      if (!pair.foundSrc || !pair.foundDst || !pair.srcRect || !pair.dstRect) {
        return {
          ok: false,
          moved: anyDomChange,
          noMove: !anyDomChange,
          fromIdx,
          actualIndex: fromIdx,
          firstBrokenPrefixIdx: preCheck.firstBrokenPrefixIdx,
          method: lastMethod,
        };
      }

      // Chỉ cuộn TRƯỚC khi bấm chuột nếu một trong hai thẻ vượt ngoài CDP viewport
      if (!pair.bothInViewport) {
        const midY = Math.min(pair.srcAbsTop, pair.dstAbsTop);
        await this.scrollSectionCardIntoSafeViewport(session.page, midY);
        pair = await this.locateSectionCardPairRects(session.page, {
          sectionDomIndex: liveSec.domSectionIndex,
          expectedCardKeys,
          srcKey: desiredKey,
          srcPhotoId: desiredPhotoId,
          dstIdx: targetIdx,
        });
        if (!pair.srcRect || !pair.dstRect) {
          return {
            ok: false,
            moved: anyDomChange,
            noMove: !anyDomChange,
            fromIdx,
            actualIndex: fromIdx,
            firstBrokenPrefixIdx: preCheck.firstBrokenPrefixIdx,
            method: lastMethod,
          };
        }
      }

      const pt = computeDirectionalDropPoint(
        pair.srcRect,
        pair.dstRect,
        fromIdx,
        targetIdx,
        attempt,
      );

      // Thao tác chuột chuẩn xác: tâm dưới/giữa thẻ nguồn -> nhích 10px -> thả nửa trái (0.28) hoặc nửa phải (0.72) -> giữ yên 150ms
      await this.withSafePage(session, `Kéo thả vị trí #${targetIdx + 1}`, async (page) => {
        await page.mouse.move(pt.startX, pt.startY);
        await page.mouse.down();
        await this.interruptibleSleep(60);
        await page.mouse.move(pt.nudgeX, pt.nudgeY, { steps: 3 });
        await this.interruptibleSleep(50);
        await page.mouse.move(pt.dropX, pt.dropY, { steps: 12 });
        await this.interruptibleSleep(150);
        await page.mouse.up().catch(() => undefined);
      });
      await this.interruptibleSleep(220);

      lastMethod = 'pointer';

      let afterSections = await this.withSafePage(
        session,
        `Xác minh sau kéo #${targetIdx + 1}`,
        (page) => this.scanLiveAgodaSections(page),
      );
      let afterSec = this.resolveMatchingLiveSection(
        afterSections,
        sectionId,
        liveSec.domSectionIndex,
        new Set(expectedCardKeys),
      );
      let afterKeys = (afterSec?.cards || []).map((c) => normalizePhotoKey(c));
      let strict = verifyStrictTargetMove(afterKeys, targetPhotoKeys, targetIdx);

      if (strict.exactMatch) {
        this.addLog(
          'success',
          `✅ Vị trí #${targetIdx + 1}/${targetPhotoKeys.length} chuẩn: kéo từ #${
            fromIdx + 1
          } → #${targetIdx + 1}`,
        );
        return {
          ok: true,
          moved: true,
          noMove: false,
          fromIdx,
          actualIndex: targetIdx,
          firstBrokenPrefixIdx: -1,
          method: 'pointer',
        };
      }

      // Nếu không nhúc nhích ở lần 0 -> thử HTML5 DragEvent fallback đúng hướng
      if (strict.actualIndex === fromIdx && attempt === 0) {
        const dropRatio = fromIdx > targetIdx ? 0.28 : 0.72;
        await this.dispatchHtml5SectionDrag(session.page, {
          sectionDomIndex: liveSec.domSectionIndex,
          expectedCardKeys,
          sKey: desiredKey,
          dKey: targetPhotoKeys[targetIdx] || '',
          sPhotoId: desiredPhotoId,
          dstIdx: targetIdx,
          dropXRatio: dropRatio,
        });
        await this.interruptibleSleep(250);

        afterSections = await this.scanLiveAgodaSections(session.page);
        afterSec = this.resolveMatchingLiveSection(
          afterSections,
          sectionId,
          liveSec.domSectionIndex,
          new Set(expectedCardKeys),
        );
        afterKeys = (afterSec?.cards || []).map((c) => normalizePhotoKey(c));
        strict = verifyStrictTargetMove(afterKeys, targetPhotoKeys, targetIdx);

        if (strict.exactMatch) {
          this.addLog(
            'success',
            `✅ Vị trí #${targetIdx + 1}/${targetPhotoKeys.length} chuẩn (HTML5): kéo từ #${
              fromIdx + 1
            } → #${targetIdx + 1}`,
          );
          return {
            ok: true,
            moved: true,
            noMove: false,
            fromIdx,
            actualIndex: targetIdx,
            firstBrokenPrefixIdx: -1,
            method: 'html5',
          };
        }

        if (strict.actualIndex === fromIdx) {
          return {
            ok: false,
            moved: anyDomChange,
            noMove: true,
            fromIdx,
            actualIndex: fromIdx,
            firstBrokenPrefixIdx: strict.firstBrokenPrefixIdx,
            method: 'none',
          };
        }
        lastMethod = 'html5';
      }

      if (strict.actualIndex !== fromIdx) {
        anyDomChange = true;
      }

      if (strict.actualIndex === targetIdx && strict.firstBrokenPrefixIdx !== -1) {
        this.addLog(
          'warn',
          `⚠️ Vị trí trước #${strict.firstBrokenPrefixIdx + 1} bị xô lệch khi xếp #${
            targetIdx + 1
          } — lùi lại sửa ngay...`,
        );
        return {
          ok: false,
          moved: true,
          noMove: false,
          fromIdx,
          actualIndex: strict.actualIndex,
          firstBrokenPrefixIdx: strict.firstBrokenPrefixIdx,
          method: lastMethod,
        };
      }

      this.addLog(
        'warn',
        `⚠️ Lệch ô (#${fromIdx + 1} rơi vào #${
          strict.actualIndex + 1
        }, cần #${targetIdx + 1}) — đang chỉnh bù (lần ${attempt + 1}/3)...`,
      );
    }

    const finalSections = await this.scanLiveAgodaSections(session.page);
    const finalSec = this.resolveMatchingLiveSection(
      finalSections,
      sectionId,
      sectionDomIndex,
      new Set(expectedCardKeys),
    );
    const finalKeys = (finalSec?.cards || []).map((c) => normalizePhotoKey(c));
    const finalStrict = verifyStrictTargetMove(
      finalKeys,
      targetPhotoKeys,
      targetIdx,
    );

    return {
      ok: finalStrict.exactMatch,
      moved: anyDomChange,
      noMove: !anyDomChange,
      fromIdx: firstFromIdx,
      actualIndex: finalStrict.actualIndex,
      firstBrokenPrefixIdx: finalStrict.firstBrokenPrefixIdx,
      method: lastMethod,
    };
  }

  private async clickSaveButtonIfPresent(page: Page): Promise<boolean> {
    const clicked = await page
      .evaluate(() => {
        const candidates = Array.from(
          document.querySelectorAll('button, [role="button"], input[type="submit"]'),
        ) as HTMLElement[];
        for (const el of candidates) {
          const r = el.getBoundingClientRect();
          if (r.width <= 0 || r.height <= 0) continue;
          if ((el as HTMLButtonElement).disabled || el.getAttribute('aria-disabled') === 'true') {
            continue;
          }
          const txt = (
            el.innerText ||
            el.textContent ||
            (el as HTMLInputElement).value ||
            ''
          )
            .replace(/\s+/g, ' ')
            .trim();
          const aria = (el.getAttribute('aria-label') || '').trim();
          const combined = `${txt} ${aria}`;
          if (/xóa|delete|remove|trash|bin|hủy|cancel/i.test(combined)) {
            continue;
          }
          if (/^(lưu|lưu thay đổi|áp dụng|xác nhận|save|save changes|apply)$/i.test(txt)) {
            el.click();
            return txt;
          }
        }
        return '';
      })
      .catch(() => '');

    if (clicked) {
      this.addLog(
        'info',
        `💾 Đã tự động bấm nút "${clicked}" để lưu thay đổi lên Agoda Extranet.`,
      );
      await this.interruptibleSleep(1000);
      return true;
    }
    return false;
  }

  private async detectAgodaAiSortBanner(page: Page): Promise<boolean> {
    return page
      .evaluate(() => {
        const txt = (document.body?.innerText || '')
          .replace(/\s+/g, ' ')
          .slice(0, 6000);
        return /tự động sắp xếp.*AI|sắp xếp bằng AI|AI.*sắp xếp|AI.*sort|smart.*sort|automatically.*ordered|optimized.*by.*AI|ảnh được sắp xếp tự động|trình tự ảnh.*AI/i.test(
          txt,
        );
      })
      .catch(() => false);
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
    const { sectionId, sectionDomIndex, expectedCardKeys, desiredMainItem } =
      params;

    const findTargetCard = (sections: RawDomAgodaSection[]) => {
      const sec = this.resolveMatchingLiveSection(
        sections,
        sectionId,
        sectionDomIndex,
        new Set(expectedCardKeys),
      );
      if (!sec) return { sec: undefined, card: undefined };
      const card = this.findCardInLiveDom(sec.cards, desiredMainItem);
      return { sec, card };
    };

    const firstScan = await this.scanLiveAgodaSections(page);
    const { sec: sec0, card: card0 } = findTargetCard(firstScan);
    if (!sec0 || !card0) {
      return {
        updated: false,
        alreadyMain: false,
        detail: 'Không tìm thấy thẻ ảnh mục tiêu trên DOM.',
      };
    }

    if (card0.isMainPhoto && (sec0.kind === 'room' || card0.currentIndex === 0)) {
      return {
        updated: true,
        alreadyMain: true,
        detail: 'Ảnh mục tiêu đã có huy hiệu Ảnh chính (#1).',
      };
    }

    await this.scrollSectionCardIntoSafeViewport(page, card0.box.top);
    const cardPair = await this.locateSectionCardPairRects(page, {
      sectionDomIndex: sec0.domSectionIndex,
      expectedCardKeys,
      srcKey: card0.canonicalUrlKey,
      srcPhotoId: card0.photoId,
      dstIdx: card0.currentIndex,
    });
    if (!cardPair.foundSrc || !cardPair.srcRect) {
      return {
        updated: false,
        alreadyMain: false,
        detail: 'Thẻ ảnh không nằm trong vùng hiển thị để thao tác.',
      };
    }

    // Hover vào giữa thẻ ảnh để bật thanh công cụ hover của Agoda (tránh góc trên-trái)
    const hoverX = cardPair.srcRect.left + cardPair.srcRect.width * 0.55;
    const hoverY = Math.min(
      cardPair.vh - 40,
      Math.max(150, cardPair.srcRect.top + cardPair.srcRect.height * 0.6),
    );
    await page.mouse.move(hoverX, hoverY, { steps: 6 });
    await this.interruptibleSleep(450);

    const attemptActionInDom = async (
      mode: 'direct_button' | 'open_menu' | 'modal_action',
    ): Promise<string> => {
      return page
        .evaluate(
          ({ sectionDomIdx, keyList, targetKey, opMode }) => {
            const dangerRe = /xóa|delete|remove|trash|bin|hủy|cancel/i;
            const mainRe =
              /đặt làm ảnh chính|chọn làm ảnh chính|làm ảnh chính|ảnh chính|set as main|make main|set as cover|main photo|primary photo/i;
            const menuRe =
              /more|menu|options|edit|chỉnh sửa|tùy chọn|thêm|action|\.\.\.|⋮|⋯/i;

            const isUnsafe = (el: Element): boolean => {
              const txt = `${el.textContent || ''} ${el.getAttribute('aria-label') || ''} ${el.getAttribute('title') || ''} ${el.getAttribute('data-testid') || ''}`;
              return dangerRe.test(txt);
            };

            const isVisible = (el: Element): boolean => {
              const r = el.getBoundingClientRect();
              return r.width > 0 && r.height > 0;
            };

            if (opMode === 'modal_action') {
              const containers = Array.from(
                document.querySelectorAll(
                  '[role="dialog"], [role="menu"], [role="listbox"], .modal, [class*="modal"], [class*="drawer"], [class*="popover"], [class*="dropdown"]',
                ),
              );
              for (const container of containers) {
                if (!isVisible(container)) continue;
                const clickables = Array.from(
                  container.querySelectorAll(
                    'button, [role="button"], [role="menuitem"], label, a, input[type="checkbox"], input[type="radio"]',
                  ),
                ) as HTMLElement[];
                for (const c of clickables) {
                  if (!isVisible(c) || isUnsafe(c)) continue;
                  const txt = `${c.innerText || c.textContent || ''} ${c.getAttribute('aria-label') || ''} ${c.getAttribute('title') || ''}`
                    .replace(/\s+/g, ' ')
                    .trim();
                  if (mainRe.test(txt)) {
                    c.click();
                    return txt || 'main_action_modal';
                  }
                }
              }
              return '';
            }

            // Tìm cardRoot thuộc đúng section
            const allImgs = Array.from(
              document.querySelectorAll('img'),
            ) as HTMLImageElement[];
            const validImgs: Array<{ img: HTMLImageElement; rect: DOMRect }> =
              [];
            for (const img of allImgs) {
              if (img.closest('header, nav, footer, [role="dialog"]')) continue;
              const src = (img.currentSrc || img.src || '').trim();
              if (!src || src.startsWith('data:')) continue;
              const ir = img.getBoundingClientRect();
              if (ir.width < 100 || ir.height < 75 || ir.width > 650) continue;
              validImgs.push({ img, rect: ir });
            }

            const normKey = (src: string): string => {
              try {
                const u = new URL(src, 'https://portal.agoda.com');
                return `${u.hostname.toLowerCase().replace(/^pix\d+\./, 'pix.').replace(/^q-xx\./, 'pix.')}${u.pathname}`.toLowerCase();
              } catch {
                return src.split(/[?#]/)[0].toLowerCase();
              }
            };

            let targetRoot: HTMLElement | null = null;
            for (const { img } of validImgs) {
              const key = normKey((img.currentSrc || img.src || '').trim());
              if (key !== targetKey) continue;
              let cur: HTMLElement | null = img.parentElement;
              let best: HTMLElement = img.parentElement || img;
              for (let s = 0; s < 6 && cur; s++) {
                const cnt = validImgs.filter((v) => cur!.contains(v.img)).length;
                if (cnt >= 2) break;
                best = cur;
                cur = cur.parentElement;
              }
              targetRoot = best;
              break;
            }
            if (!targetRoot) return '';

            if (opMode === 'direct_button') {
              const btns = Array.from(
                targetRoot.querySelectorAll(
                  'button, [role="button"], [role="menuitem"], a, label',
                ),
              ) as HTMLElement[];
              for (const b of btns) {
                if (!isVisible(b) || isUnsafe(b)) continue;
                const txt = `${b.innerText || b.textContent || ''} ${b.getAttribute('aria-label') || ''} ${b.getAttribute('title') || ''}`
                  .replace(/\s+/g, ' ')
                  .trim();
                if (mainRe.test(txt)) {
                  b.click();
                  return txt || 'direct_main_btn';
                }
              }
              return '';
            }

            if (opMode === 'open_menu') {
              const rootRect = targetRoot.getBoundingClientRect();
              const btns = Array.from(
                targetRoot.querySelectorAll('button, [role="button"]'),
              ) as HTMLElement[];
              for (const b of btns) {
                if (!isVisible(b) || isUnsafe(b)) continue;
                if (
                  b.querySelector('input[type="checkbox"]') ||
                  b.getAttribute('role') === 'checkbox'
                ) {
                  continue;
                }
                const br = b.getBoundingClientRect();
                // Bỏ qua checkbox nhỏ góc trên trái
                if (
                  br.left < rootRect.left + 44 &&
                  br.top < rootRect.top + 44 &&
                  br.width <= 38
                ) {
                  continue;
                }
                const txt = `${b.innerText || b.textContent || ''} ${b.getAttribute('aria-label') || ''} ${b.getAttribute('title') || ''}`
                  .replace(/\s+/g, ' ')
                  .trim();
                if (menuRe.test(txt) || (br.width <= 44 && br.height <= 44)) {
                  b.click();
                  return txt || 'card_menu_btn';
                }
              }
            }

            void sectionDomIdx;
            void keyList;
            return '';
          },
          {
            sectionDomIdx: sec0.domSectionIndex,
            keyList: expectedCardKeys,
            targetKey: card0.canonicalUrlKey,
            opMode: mode,
          },
        )
        .catch(() => '');
    };

    // Attempt A: Nút "Đặt làm ảnh chính" trực tiếp trên thẻ khi hover
    let actionHit = await attemptActionInDom('direct_button');
    if (!actionHit) {
      // Attempt B: Mở menu 3 chấm / Edit trên thẻ -> bấm trong menu/modal
      const menuOpened = await attemptActionInDom('open_menu');
      if (menuOpened) {
        await this.interruptibleSleep(500);
        actionHit = await attemptActionInDom('modal_action');
      }
    }

    if (!actionHit) {
      // Attempt C: Click chính giữa ảnh để kiểm tra xem Agoda có mở modal chi tiết ảnh không
      await page.mouse.click(hoverX, hoverY);
      await this.interruptibleSleep(650);
      actionHit = await attemptActionInDom('modal_action');
    }

    if (actionHit) {
      this.addLog(
        'info',
        `⭐ Đã bấm thao tác Ảnh chính trên giao diện Agoda ("${actionHit}"). Đang xác minh...`,
      );
      await this.interruptibleSleep(700);
      await this.clickSaveButtonIfPresent(page);
      // Đóng modal chi tiết nếu vẫn mở (không bấm Hủy nếu đó là modal chưa lưu, dùng Escape sau khi đã Save)
      await page.keyboard.press('Escape').catch(() => undefined);
      await this.interruptibleSleep(700);
    }

    const verifyScan = await this.scanLiveAgodaSections(page);
    const { sec: secAfter, card: cardAfter } = findTargetCard(verifyScan);
    const verified = Boolean(
      secAfter &&
        cardAfter &&
        (cardAfter.isMainPhoto ||
          (secAfter.kind === 'property' && cardAfter.currentIndex === 0)),
    );

    return {
      updated: verified,
      alreadyMain: false,
      detail: verified
        ? 'Đã xác minh huy hiệu Ảnh chính (#1) cập nhật thành công trên DOM.'
        : actionHit
          ? 'Đã bấm nút nhưng huy hiệu Ảnh chính trên DOM chưa đổi.'
          : 'Không tìm thấy nút Đặt làm ảnh chính trên thẻ/menu của Agoda.',
    };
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
    this.state.step = `⚡ Đang nối Chrome Port 9222 để xếp chuẩn ${targetPhotoKeys.length} ảnh trong [${sectionTitle}]...`;
    this.emitState();
    this.addLog(
      'info',
      `🎯 Khóa Nguồn Sự Thật từ bản Xem trước: sắp xếp & đối chiếu chuẩn 100% toàn bộ ${targetPhotoKeys.length} vị trí trong [${sectionTitle}] (zoom=100%, không trộn khung, không xóa ảnh)...`,
    );

    void this.runApplyOrder(
      dto,
      orderedItems,
      targetPhotoKeys,
      sectionId,
      sectionTitle,
      sectionKind,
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

      if (await this.isAgodaLoginRequired(session.page)) {
        this.state.status = 'login_required';
        this.state.phase = 'idle';
        this.state.step =
          '⚠️ Phiên đăng nhập Agoda đã hết hạn. Vui lòng đăng nhập lại trên Chrome Port 9222.';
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

      // Cuộn về đầu khung ở tỷ lệ chuẩn 1:1 và mở Viewport ảo CDP đủ bao phủ toàn khung
      if (sectionKind === 'property') {
        await session.page
          .evaluate(() => window.scrollTo(0, 0))
          .catch(() => undefined);
      }
      await this.interruptibleSleep(120);

      const expectedCardKeySet = new Set(targetPhotoKeys.filter(Boolean));
      const sectionMeta = this.state.sections.find(
        (s) => s.sectionId === sectionId,
      );
      const sectionDomIndex = sectionMeta?.domSectionIndex ?? 0;

      const preScanSections = await this.withSafePage(
        session,
        'Đo chiều cao khung ảnh',
        (page) => this.scanLiveAgodaSections(page),
      );
      const preSec = this.resolveMatchingLiveSection(
        preScanSections,
        sectionId,
        sectionDomIndex,
        expectedCardKeySet,
      );

      // Tự ước lượng chiều cao Viewport ảo CDP (1920 x H) để chứa toàn bộ lưới ở zoom = 1
      const rowsEst = Math.ceil(targetPhotoKeys.length / 6);
      const estHeight =
        preSec && preSec.cards.length > 0
          ? Math.max(
              preSec.containerTop + Math.max(2200, rowsEst * 290 + 600),
              preSec.cards[preSec.cards.length - 1].box.top + 600,
            )
          : Math.max(3600, rowsEst * 300 + 600);

      await this.applyVirtualViewportOverride(session, estHeight);
      if (sectionKind === 'property') {
        await session.page
          .evaluate(() => window.scrollTo(0, 0))
          .catch(() => undefined);
      } else if (preSec && preSec.containerTop > 0) {
        const roomTop = Math.max(0, Math.round(preSec.containerTop - 160));
        await session.page
          .evaluate((y) => window.scrollTo(0, y), roomTop)
          .catch(() => undefined);
      }
      await this.interruptibleSleep(180);

      const initialSections = await this.withSafePage(
        session,
        'Đọc khung mục tiêu trên DOM (Viewport ảo 1:1)',
        (page) => this.scanLiveAgodaSections(page),
      );
      const initialLiveSec = this.resolveMatchingLiveSection(
        initialSections,
        sectionId,
        sectionDomIndex,
        expectedCardKeySet,
      );
      if (!initialLiveSec) {
        throw new Error(
          `Không tìm thấy khu vực ảnh "${sectionTitle}" trên trang Agoda hiện tại.`,
        );
      }

      const initialKeys = initialLiveSec.cards.map((c) => normalizePhotoKey(c));
      const initialAudit = auditSectionOrderMatch(initialKeys, targetPhotoKeys);
      const totalMovesNeeded = initialAudit.mismatchedIndices.length;

      this.state.totalMovesNeeded = totalMovesNeeded;
      this.state.phaseProgressPct = 10;
      this.emitState();

      const hasAiSortBanner = await this.detectAgodaAiSortBanner(session.page);
      if (hasAiSortBanner) {
        this.addLog(
          'warn',
          'ℹ️ Phát hiện thông báo chế độ sắp xếp AI trên trang Agoda — sẽ kiểm tra từng vị trí chặt chẽ trên DOM.',
        );
      }

      // Theo dõi XHR/fetch ngầm để biết chắc Agoda đã lưu thứ tự xong & phát hiện API Replay (Tầng A)
      const capturedRequests: CapturedJsonRequest[] = [];
      let inFlightReorderCount = 0;
      const inFlightSet = new Set<PwRequest>();

      const onRequest = (req: PwRequest) => {
        const method = req.method().toUpperCase();
        if (method !== 'PUT' && method !== 'POST' && method !== 'PATCH') {
          return;
        }
        const reqUrl = req.url();
        if (!this.isAgodaExtranetUrl(reqUrl)) return;
        if (/delete|remove|trash/i.test(reqUrl)) return;
        inFlightSet.add(req);
        inFlightReorderCount = inFlightSet.size;

        const postData = req.postData();
        if (!postData) return;
        try {
          const parsedBody = JSON.parse(postData) as unknown;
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

      session.page.on('request', onRequest);
      session.page.on('requestfinished', onRequestDone);
      session.page.on('requestfailed', onRequestDone);

      try {
        let usedApiReplay = false;
        let movedSuccessCount = 0;
        let consecutiveNoMoveSecondary = 0;
        let aiSortLocked = false;
        let prefixRewindCount = 0;
        const MAX_PREFIX_REWINDS = 25;
        const N = targetPhotoKeys.length;

        const runSequentialPass = async (
          passLabel: string,
          startIndex = 0,
        ): Promise<void> => {
          for (let targetIdx = startIndex; targetIdx < N; targetIdx++) {
            this.checkStop();
            const desiredKey = targetPhotoKeys[targetIdx];
            const desiredItem = orderedItems[targetIdx];
            if (!desiredKey || !desiredItem) continue;

            const liveSections = await this.withSafePage(
              session!,
              `${passLabel} #${targetIdx + 1}`,
              (page) => this.scanLiveAgodaSections(page),
            );
            const liveSec = this.resolveMatchingLiveSection(
              liveSections,
              sectionId,
              initialLiveSec.domSectionIndex,
              expectedCardKeySet,
            );
            const liveKeys = (liveSec?.cards || []).map((c) =>
              normalizePhotoKey(c),
            );

            // Đã nằm đúng vị trí -> Bỏ qua ngay (0ms)
            if (liveKeys[targetIdx] === desiredKey) {
              this.state.appliedCount = targetIdx + 1;
              this.state.phaseProgressPct = Math.min(
                92,
                10 + Math.round(((targetIdx + 1) / Math.max(1, N)) * 82),
              );
              this.state.step = `⚡ [${passLabel}] Vị trí #${targetIdx + 1}/${N} đã khớp sẵn (bỏ qua 0ms)...`;
              this.emitState();
              continue;
            }

            const tierLabel =
              desiredItem.sectionKind === 'room' && desiredItem.roomTier
                ? AGODA_ROOM_TIER_META[desiredItem.roomTier]?.shortLabelVi ||
                  desiredItem.roomTier
                : AGODA_TIER_META[desiredItem.tier]?.shortLabelVi ||
                  desiredItem.tier;

            this.state.step = `🖱️ [${passLabel}] Đang xếp [${sectionTitle}] vị trí #${targetIdx + 1}/${N} (${tierLabel})...`;
            this.emitState();

            const placeRes = await this.placeCardAtTargetIndex(session!, {
              sectionId,
              sectionDomIndex: liveSec?.domSectionIndex ?? sectionDomIndex,
              expectedCardKeys: targetPhotoKeys,
              targetPhotoKeys,
              targetIdx,
              desiredKey,
              desiredPhotoId: desiredItem.photoId,
            });

            if (placeRes.ok) {
              movedSuccessCount += 1;
              consecutiveNoMoveSecondary = 0;
              this.state.movedSuccessCount = movedSuccessCount;
              this.state.applyMethod = 'drag_drop';
            } else if (
              placeRes.firstBrokenPrefixIdx !== -1 &&
              prefixRewindCount < MAX_PREFIX_REWINDS
            ) {
              prefixRewindCount += 1;
              consecutiveNoMoveSecondary = 0;
              this.state.movedSuccessCount = movedSuccessCount;
              targetIdx = Math.max(-1, placeRes.firstBrokenPrefixIdx - 1);
              continue;
            } else if (placeRes.noMove) {
              if (targetIdx === 0) {
                this.state.step =
                  '⭐ Kéo thả vị trí #1 bị chặn — Đang bấm trực tiếp "Đặt làm ảnh chính"...';
                this.emitState();
                const mainRes = await this.withSafePage(
                  session!,
                  'Đặt làm ảnh chính (#1)',
                  (page) =>
                    this.trySetMainPhotoViaUi(page, {
                      sectionId,
                      sectionDomIndex,
                      expectedCardKeys: targetPhotoKeys,
                      desiredMainItem: desiredItem,
                    }),
                );
                if (mainRes.updated) {
                  this.state.mainPhotoUpdated = true;
                  this.addLog('success', `⭐ ${mainRes.detail}`);
                } else {
                  this.addLog('warn', `⚠️ ${mainRes.detail}`);
                }
              } else {
                consecutiveNoMoveSecondary += 1;
                if (
                  consecutiveNoMoveSecondary >= 2 ||
                  (consecutiveNoMoveSecondary >= 1 && hasAiSortBanner)
                ) {
                  aiSortLocked = true;
                  this.state.aiSortLocked = true;
                  this.addLog(
                    'warn',
                    '🔒 Trang Agoda đang bật khóa tự động sắp xếp các ảnh phụ bằng AI (kéo thả từ #2 trở đi không làm đổi DOM). Dừng kéo thả thừa.',
                  );
                  break;
                }
              }
            }

            // Kiểm tra Tầng A chỉ sau khi có ít nhất 1 lượt dịch chuyển thật thành công
            if (
              placeRes.ok &&
              movedSuccessCount === 1 &&
              capturedRequests.length > 0
            ) {
              await this.interruptibleSleep(500);
              const allHavePhotoId = orderedItems.every((p) =>
                Boolean(p.photoId),
              );
              if (allHavePhotoId) {
                const targetIds = orderedItems.map((p) => p.photoId);
                for (const cap of [...capturedRequests].reverse()) {
                  const matchInfo = analyzeCapturedReorderRequest(
                    cap.body,
                    targetIds,
                  );
                  if (!matchInfo) continue;

                  const replayedPayload = rebuildReorderPayload(
                    cap.body,
                    matchInfo,
                    targetIds,
                  );
                  this.addLog(
                    'info',
                    `⚡ [Tầng A] Phát hiện API sắp xếp hàng loạt (${cap.method} ${cap.url.split('?')[0]}) — Đang tái phát ${targetIds.length} ảnh...`,
                  );
                  const replayRes = await session!.page
                    .evaluate(
                      async ({ url, method, headers, body }) => {
                        const resp = await fetch(url, {
                          method,
                          headers,
                          credentials: 'include',
                          body: JSON.stringify(body),
                        });
                        return { ok: resp.ok, status: resp.status };
                      },
                      {
                        url: cap.url,
                        method: cap.method,
                        headers: cap.headers,
                        body: replayedPayload,
                      },
                    )
                    .catch(() => ({ ok: false, status: 0 }));

                  if (replayRes.ok) {
                    usedApiReplay = true;
                    this.state.applyMethod = 'api_replay';
                    this.state.appliedCount = N;
                    this.state.phaseProgressPct = 95;
                    this.state.step = `⚡ [Tầng A] Đã gửi API sắp xếp toàn bộ ${N} ảnh trong [${sectionTitle}] (HTTP ${replayRes.status})!`;
                    this.emitState();
                    await session!.page
                      .reload({ waitUntil: 'domcontentloaded', timeout: 25000 })
                      .catch(() => undefined);
                    await this.interruptibleSleep(1200);
                    await this.applyVirtualViewportOverride(
                      session!,
                      estHeight,
                    );
                    this.addLog(
                      'success',
                      `✅ [Tầng A • API Replay] Đã áp dụng API cho ${N} ảnh trong [${sectionTitle}]!`,
                    );
                    break;
                  }
                }
              }
            }

            if (usedApiReplay) break;

            this.state.appliedCount = targetIdx + 1;
            this.state.phaseProgressPct = Math.min(
              92,
              10 + Math.round(((targetIdx + 1) / Math.max(1, N)) * 82),
            );
            this.emitState();
          }
        };

        await runSequentialPass('Xếp tuần tự');

        // Chờ các XHR/fetch lưu thứ tự ngầm của Agoda hoàn tất (>= 800ms yên tĩnh)
        const waitServerSaveSettled = async () => {
          const deadline = Date.now() + 4000;
          await this.interruptibleSleep(800);
          while (inFlightReorderCount > 0 && Date.now() < deadline) {
            this.checkStop();
            await this.interruptibleSleep(150);
          }
        };

        const readCurrentAudit = async () => {
          const secsNow = await this.withSafePage(
            session!,
            'Đối chiếu thứ tự cuối trên DOM',
            (page) => this.scanLiveAgodaSections(page),
          );
          const secNow = this.resolveMatchingLiveSection(
            secsNow,
            sectionId,
            initialLiveSec.domSectionIndex,
            expectedCardKeySet,
          );
          const domKeysNow = (secNow?.cards || []).map((c) =>
            normalizePhotoKey(c),
          );
          return auditSectionOrderMatch(domKeysNow, targetPhotoKeys);
        };

        await waitServerSaveSettled();
        let audit = await readCurrentAudit();

        // Vòng kiểm tra đối chiếu 100% + tối đa 2 vòng Sửa Bù nếu vẫn còn bất kỳ vị trí nào lệch với bản Xem trước
        let repairPass = 0;
        while (
          audit.exactMatches < audit.total &&
          !aiSortLocked &&
          repairPass < 2
        ) {
          repairPass += 1;
          const firstMismatch = audit.mismatchedIndices[0] ?? 0;
          this.addLog(
            'warn',
            `🔧 [Vòng sửa bù ${repairPass}/2] Đối chiếu còn ${audit.mismatchedIndices.length} vị trí lệch (bắt đầu từ #${
              firstMismatch + 1
            }) — đang chỉnh khớp 100%...`,
          );
          this.state.step = `🔧 [Vòng sửa bù ${repairPass}/2] Đang chỉnh ${audit.mismatchedIndices.length} vị trí còn lệch...`;
          this.emitState();

          await runSequentialPass(`Sửa bù ${repairPass}`, firstMismatch);
          await waitServerSaveSettled();
          audit = await readCurrentAudit();
        }

        // Nếu Ảnh chính (#1) vẫn chưa khớp -> thử thao tác trực tiếp nút Đặt làm ảnh chính
        if (!audit.isMainMatched && orderedItems.length > 0 && !aiSortLocked) {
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
            this.addLog('success', `⭐ ${mainRes.detail}`);
            await waitServerSaveSettled();
            audit = await readCurrentAudit();
          }
        }

        await this.clickSaveButtonIfPresent(session.page);

        this.state.movedSuccessCount = movedSuccessCount;
        this.state.totalMovesNeeded = totalMovesNeeded;
        this.state.exactMatchesCount = audit.exactMatches;
        this.state.auditTotalCount = audit.total;
        this.state.mainPhotoExactMatch = audit.isMainMatched;
        this.state.mainPhotoUpdated = audit.isMainMatched;
        this.state.aiSortLocked = aiSortLocked;
        this.state.completedAt = Date.now();
        this.state.elapsedMs = this.state.completedAt - this.state.startedAt;
        const elapsedSec = (this.state.elapsedMs / 1000).toFixed(1);

        const auditLine = `🎯 Đối chiếu thực tế trên Agoda: Khớp ${audit.exactMatches}/${audit.total} vị trí với bản Xem trước (Ảnh chính #1 khớp: ${
          audit.isMainMatched ? 'CÓ ✅' : 'KHÔNG ❌'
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
            : '⚠️ Trang Agoda đang bật khóa sắp xếp AI hoặc từ chối kéo-thả DOM.';
          this.state.step = `${applyWarning} | ${auditLine}`;
          this.addLog('warn', auditLine);
        } else if (audit.exactMatches < audit.total) {
          applyWarning = `⚠️ Chỉ khớp ${audit.exactMatches}/${audit.total} vị trí với bản Xem trước (còn lệch vị trí #${audit.mismatchedIndices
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
      } finally {
        session.page.off('request', onRequest);
        session.page.off('requestfinished', onRequestDone);
        session.page.off('requestfailed', onRequestDone);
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
      this.state.status = 'error';
      this.state.phase = 'idle';
      this.state.error = msg;
      this.state.step = `Lỗi áp dụng thứ tự: ${msg}`;
      this.state.completedAt = Date.now();
      this.state.elapsedMs = this.state.completedAt - this.state.startedAt;
      this.addLog('error', msg);
      this.emitState();
    } finally {
      await this.clearVirtualViewportOverride(session).catch(() => undefined);
      if (session?.cdpSession) {
        await session.cdpSession.detach().catch(() => undefined);
      }
      if (session?.browser) {
        await session.browser.close().catch(() => undefined);
      }
    }
  }
}
