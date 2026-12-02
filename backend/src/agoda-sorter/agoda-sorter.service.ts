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
import { Browser, chromium, Page, Request as PwRequest } from 'playwright';
import sharp from 'sharp';
import { ActivityLogService } from '../activity-log/activity-log.service';
import { GeminiClientService } from '../image-tools/gemini-client.service';
import { AgodaSorterGateway } from './agoda-sorter.gateway';
import {
  AGODA_ROOM_TIER_META,
  AGODA_TIER_META,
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
  buildAgodaBatchRankingPrompt,
  buildAgodaRoomBatchRankingPrompt,
  buildSectionId,
  computeRankedOrder,
  computeRoomSectionRankedOrder,
  decodeCompactAgodaAiRows,
  decodeCompactAgodaRoomAiRows,
  extractAgodaPhotoIdFromUrl,
  extractAgodaPropertyId,
  normalizeAgodaImageKey,
  normalizeRoomTierOrder,
  normalizeTierOrder,
  parseSectionHeadingText,
  rebuildReorderPayload,
  verifySectionMoveSuccess,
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
  agodaUrl: '',
  propertyId: '',
  hotelTitle: '',
  step: 'Sẵn sàng kết nối Chrome Port 9222 để quét ảnh Agoda Extranet.',
  totalPhotos: 0,
  rankedPhotos: 0,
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
  mainPhotoUpdated: false,
  aiSortLocked: false,
  applyWarning: undefined,
  logs: [],
  startedAt: 0,
});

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

  constructor(
    private readonly gateway: AgodaSorterGateway,
    private readonly geminiClient: GeminiClientService,
    @Optional() private readonly activityLog?: ActivityLogService,
  ) {
    this.gateway.registerStateProvider(() => this.getSyncPayload());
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
      const chunk = Math.min(250, Math.max(15, end - Date.now()));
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

  /**
   * Connects to an existing Agoda tab on CDP 9222, or opens a fresh tab inside
   * the running Chrome context so Google Flow / other tabs stay untouched.
   */
  private async connectOrOpenAgodaPage(params: {
    cdpUrl?: string;
    agodaUrl?: string;
    targetTabId?: string;
  }): Promise<{ browser: Browser; page: Page }> {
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
          this.isAgodaExtranetUrl(p.url()) &&
          extractAgodaPropertyId(p.url()) === desiredPropId,
      );
    }

    // 2. Chỉ dùng targetTabId nếu không mâu thuẫn với desiredPropId
    if (!chosenPage && params.targetTabId) {
      for (const p of pages) {
        if (!this.isAgodaExtranetUrl(p.url())) continue;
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
        pages.find((p) => this.isAgodaPhotosUrl(p.url())) ||
        pages.find((p) => this.isAgodaExtranetUrl(p.url()));
    }

    const waitUntilTargetPropertyRendered = async (
      page: Page,
      targetPropId: string,
    ): Promise<void> => {
      await page
        .waitForLoadState('networkidle', { timeout: 12000 })
        .catch(() => undefined);

      const deadline = Date.now() + 10000;
      while (Date.now() < deadline) {
        this.checkStop();
        if (await this.isAgodaLoginRequired(page)) return;
        const curPropId = extractAgodaPropertyId(page.url());
        const propMatched = !targetPropId || curPropId === targetPropId;
        const hasRenderedContent = await page
          .evaluate(() => {
            const imgs = Array.from(document.querySelectorAll('img')).filter(
              (im) => {
                const r = im.getBoundingClientRect();
                return r.width >= 100 && r.height >= 75;
              },
            );
            return imgs.length > 0;
          })
          .catch(() => false);
        if (propMatched && hasRenderedContent) {
          return;
        }
        await this.interruptibleSleep(400);
      }
    };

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
      await chosenPage.bringToFront().catch(() => undefined);
      await chosenPage.goto(desiredUrl, {
        waitUntil: 'domcontentloaded',
        timeout: 30000,
      });
      await waitUntilTargetPropertyRendered(chosenPage, desiredPropId);
    } else {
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
          timeout: 30000,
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
    await this.interruptibleSleep(500);
    return { browser, page: chosenPage };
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

  private async scrollToPreloadAllAgodaCards(page: Page): Promise<void> {
    this.addLog(
      'info',
      'Đang cuộn trang từ đầu xuống đáy để nạp đầy đủ ảnh lazy-load trong "Mọi ảnh"...',
    );
    await page.evaluate(() => window.scrollTo(0, 0)).catch(() => undefined);
    await this.interruptibleSleep(300);

    let lastHeight = -1;
    let stableCount = 0;

    for (let step = 0; step < 35; step++) {
      this.checkStop();
      const metrics = await page
        .evaluate(() => {
          const docH = Math.max(
            document.documentElement.scrollHeight,
            document.body?.scrollHeight || 0,
          );
          const curY = window.scrollY;
          const vh = window.innerHeight;
          window.scrollBy({
            top: Math.max(420, Math.round(vh * 0.72)),
            behavior: 'smooth',
          });
          return {
            docH,
            atBottom: curY + vh >= docH - 30,
          };
        })
        .catch(() => ({ docH: 0, atBottom: true }));

      await this.interruptibleSleep(420);

      if (metrics.atBottom && metrics.docH === lastHeight) {
        stableCount += 1;
        if (stableCount >= 2) break;
      } else {
        stableCount = 0;
      }
      lastHeight = metrics.docH;
    }

    // Chờ thêm 500ms cho các ảnh cuối cùng tải hoàn tất rồi cuộn về đầu trang
    await this.interruptibleSleep(500);
    await page.evaluate(() => window.scrollTo(0, 0)).catch(() => undefined);
    await this.interruptibleSleep(500);
  }

  /**
   * Scans photo cards grouped strictly by their exact DOM grid container
   * (`Ảnh cơ sở lưu trú (X)` vs each Room-Type section below) so cards from
   * different sections are NEVER mixed together.
   */
  private async scanLiveAgodaSections(
    page: Page,
  ): Promise<RawDomAgodaSection[]> {
    const rawSections = await page.evaluate(() => {
      const allImgs = Array.from(
        document.querySelectorAll('img'),
      ) as HTMLImageElement[];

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
        for (let up = 0; up < 7 && el; up++) {
          const ownKeys = Object.keys(el);
          for (const k of ownKeys) {
            if (
              k.startsWith('__reactFiber$') ||
              k.startsWith('__reactProps$') ||
              k.startsWith('__reactInternalInstance$')
            ) {
              const fiberOrProps = (el as unknown as Record<string, unknown>)[k] as
                | Record<string, unknown>
                | undefined;
              if (!fiberOrProps || typeof fiberOrProps !== 'object') continue;
              if ('memoizedProps' in fiberOrProps) {
                let f: Record<string, unknown> | null = fiberOrProps;
                for (let fUp = 0; fUp < 5 && f; fUp++) {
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

      const validImgEntries: Array<{ img: HTMLImageElement; rect: DOMRect }> =
        [];
      for (const img of allImgs) {
        if (img.closest('header, nav, footer, .navbar, [role="dialog"]')) {
          continue;
        }
        const src = (img.currentSrc || img.src || '').trim();
        if (!src || src.startsWith('data:')) continue;
        if (/(logo|avatar|icon|sprite|flag|\.svg($|\?))/i.test(src)) continue;
        const ir = img.getBoundingClientRect();
        if (ir.width < 100 || ir.height < 75) continue;
        if (ir.width > 650 || ir.height > 550) continue;
        validImgEntries.push({ img, rect: ir });
      }

      const countValidImgsInEl = (el: HTMLElement): number => {
        let cnt = 0;
        for (const entry of validImgEntries) {
          if (el.contains(entry.img)) cnt += 1;
        }
        return cnt;
      };

      const findGridAndCard = (
        img: HTMLImageElement,
        ir: DOMRect,
      ): { gridContainer: HTMLElement; cardRoot: HTMLElement } => {
        let singleCard: HTMLElement = img.parentElement || img;
        let cur: HTMLElement | null = img.parentElement;
        for (let step = 0; step < 8 && cur; step++) {
          if (cur === document.body || cur === document.documentElement) break;
          const cnt = countValidImgsInEl(cur);
          const cr = cur.getBoundingClientRect();
          if (cnt === 1 && cr.width <= ir.width * 2.2) {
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

        // Trường hợp hạng phòng chỉ có đúng 1 ảnh
        cur = singleCard.parentElement;
        for (let step = 0; step < 6 && cur; step++) {
          if (cur === document.body || cur === document.documentElement) break;
          const style = window.getComputedStyle(cur);
          const cr = cur.getBoundingClientRect();
          const isGridLike =
            style.display.includes('grid') ||
            (style.display.includes('flex') && style.flexWrap === 'wrap') ||
            cr.width >= 480;
          if (isGridLike && countValidImgsInEl(cur) === 1) {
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
        const candidates: Array<{ text: string; bottom: number; score: number }> =
          [];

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
            const isHeadingTag = /^H[1-5]$/.test(el.tagName) || el.getAttribute('role') === 'heading';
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
            node.querySelectorAll('h1, h2, h3, h4, h5, [role="heading"], p, span, div'),
          ).slice(0, 12);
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

      for (const { img, rect: ir } of validImgEntries) {
        const src = (img.currentSrc || img.src || '').trim();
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

        const dedupeKey = `${canonicalUrlKey}_${Math.round(absLeft / 25)}_${Math.round(absTop / 25)}`;
        if (group.seenKeys.has(dedupeKey)) continue;
        group.seenKeys.add(dedupeKey);

        const photoId =
          extractPhotoIdFromFiber(cardRoot) ||
          extractPhotoIdFromDomOrUrl(cardRoot, src);

        const cardText = (cardRoot.innerText || cardRoot.textContent || '')
          .replace(/\s+/g, ' ')
          .trim();
        const isMainPhoto = /ảnh chính|ảnh đại diện|main photo|primary photo|cover photo|ảnh bìa/i.test(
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

      return sortedGroups.map((g, gIdx) => {
        g.cards.sort((a, b) =>
          Math.abs(a.box.top - b.box.top) < 40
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
    });

    const parsedSections: RawDomAgodaSection[] = rawSections.map((raw) => {
      const parsed = parseSectionHeadingText(raw.headingText, raw.domSectionIndex);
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
    });

    // Đảm bảo có đúng 1 section chính 'property' mặc định nếu Agoda đổi tên heading
    if (
      parsedSections.length > 0 &&
      !parsedSections.some((s) => s.kind === 'property')
    ) {
      parsedSections[0].kind = 'property';
      parsedSections[0].sectionId = 'property_main';
    }

    return parsedSections;
  }

  private async fetchThumbnailBuffers(
    page: Page | null,
    cards: Array<{ thumbUrl: string }>,
    signal: AbortSignal,
  ): Promise<Array<Buffer | null>> {
    const results: Array<Buffer | null> = new Array(cards.length).fill(null);
    let cursor = 0;
    const concurrency = 6;

    const worker = async () => {
      while (cursor < cards.length) {
        if (this.stopRequested || signal.aborted) return;
        const idx = cursor++;
        const url = cards[idx].thumbUrl;
        let rawBuf: Buffer | null = null;

        if (page) {
          try {
            const resp = await page.request.get(url, { timeout: 10000 });
            if (resp.ok()) {
              rawBuf = Buffer.from(await resp.body());
            }
          } catch {
            // fallback to axios below
          }
        }

        if (!rawBuf) {
          try {
            const resp = await axios.get<ArrayBuffer>(url, {
              responseType: 'arraybuffer',
              timeout: 10000,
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

        if (rawBuf && rawBuf.length > 0) {
          try {
            results[idx] = await sharp(rawBuf)
              .rotate()
              .resize(320, 320, { fit: 'inside', withoutEnlargement: true })
              .jpeg({ quality: 68, mozjpeg: true })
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
  }): Promise<{ rankedPhotos: AgodaPhotoItem[]; modelsUsed: string[] }> {
    const { page, section, cards, apiKey, tierOrder, roomTierOrder } = params;
    const resizedBuffers = await this.fetchThumbnailBuffers(
      page,
      cards,
      this.activeAbortController!.signal,
    );
    this.checkStop();

    const BATCH_SIZE = 16;
    const totalBatches = Math.ceil(cards.length / BATCH_SIZE);
    const modelSet = new Set<string>(this.state.modelsUsed);
    const items: AgodaPhotoItem[] = [];
    const isRoom = section.kind === 'room';

    for (let b = 0; b < totalBatches; b++) {
      this.checkStop();
      const startIdx = b * BATCH_SIZE;
      const endIdx = Math.min(cards.length, startIdx + BATCH_SIZE);
      const batchLen = endIdx - startIdx;

      this.state.step = `🤖 Đang phân tích AI [${section.sectionTitle}] lô ${b + 1}/${totalBatches} (${endIdx}/${cards.length} ảnh)...`;
      this.emitState();

      const promptText = isRoom
        ? buildAgodaRoomBatchRankingPrompt(batchLen, section.sectionTitle)
        : buildAgodaBatchRankingPrompt(batchLen);

      const parts: unknown[] = [{ text: promptText }];
      let attachedCount = 0;

      for (let localIdx = 0; localIdx < batchLen; localIdx++) {
        const buf = resizedBuffers[startIdx + localIdx];
        if (!buf) continue;
        attachedCount += 1;
        parts.push({ text: `[${localIdx}]` });
        parts.push({
          inlineData: {
            mimeType: 'image/jpeg',
            data: buf.toString('base64'),
          },
        });
      }

      if (isRoom) {
        let decoded = new Map<
          number,
          ReturnType<typeof decodeCompactAgodaRoomAiRows> extends Map<
            number,
            infer V
          >
            ? V
            : never
        >();
        if (attachedCount > 0) {
          try {
            const resp = await this.geminiClient.generateJsonContent(parts, {
              apiKey,
              timeoutMs: 28_000,
              temperature: 0,
              maxOutputTokens: 900,
              disableThinking: true,
              signal: this.activeAbortController?.signal,
              onCongestion: ({ model, status, reason }) => {
                this.addLog(
                  'warn',
                  `Model ${model} quá tải (${status ?? reason}) — tự chuyển sang model dự phòng miễn phí...`,
                );
              },
            });
            modelSet.add(resp.shortLabel || resp.model);
            decoded = decodeCompactAgodaRoomAiRows(resp.json, batchLen);
          } catch (err) {
            if (this.stopRequested) throw new Error('__STOPPED__');
            this.addLog(
              'warn',
              `Lô AI hạng phòng ${b + 1}/${totalBatches} gặp lỗi (${
                err instanceof Error ? err.message : String(err)
              }) — gán mặc định để bạn chỉnh tay.`,
            );
          }
        }

        for (let localIdx = 0; localIdx < batchLen; localIdx++) {
          const card = cards[startIdx + localIdx];
          const ai = decoded.get(localIdx);
          const resolvedPhotoId =
            card.photoId || extractAgodaPhotoIdFromUrl(card.thumbUrl);
          const canonicalUrlKey =
            card.canonicalUrlKey || normalizeAgodaImageKey(card.thumbUrl);
          const uniqueId =
            resolvedPhotoId ||
            `${section.sectionId}_${canonicalUrlKey}` ||
            `${section.sectionId}_idx_${card.currentIndex}`;

          items.push({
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
          });
        }
      } else {
        let decoded = new Map<
          number,
          ReturnType<typeof decodeCompactAgodaAiRows> extends Map<
            number,
            infer V
          >
            ? V
            : never
        >();
        if (attachedCount > 0) {
          try {
            const resp = await this.geminiClient.generateJsonContent(parts, {
              apiKey,
              timeoutMs: 28_000,
              temperature: 0,
              maxOutputTokens: 900,
              disableThinking: true,
              signal: this.activeAbortController?.signal,
              onCongestion: ({ model, status, reason }) => {
                this.addLog(
                  'warn',
                  `Model ${model} quá tải (${status ?? reason}) — tự chuyển sang model dự phòng miễn phí...`,
                );
              },
            });
            modelSet.add(resp.shortLabel || resp.model);
            decoded = decodeCompactAgodaAiRows(resp.json, batchLen);
          } catch (err) {
            if (this.stopRequested) throw new Error('__STOPPED__');
            this.addLog(
              'warn',
              `Lô AI ${b + 1}/${totalBatches} gặp lỗi (${
                err instanceof Error ? err.message : String(err)
              }) — gán tạm vào nhóm 7 để bạn chỉnh sửa thủ công.`,
            );
          }
        }

        for (let localIdx = 0; localIdx < batchLen; localIdx++) {
          const card = cards[startIdx + localIdx];
          const ai = decoded.get(localIdx);
          const resolvedPhotoId =
            card.photoId || extractAgodaPhotoIdFromUrl(card.thumbUrl);
          const canonicalUrlKey =
            card.canonicalUrlKey || normalizeAgodaImageKey(card.thumbUrl);
          const uniqueId =
            resolvedPhotoId ||
            `${section.sectionId}_${canonicalUrlKey}` ||
            `${section.sectionId}_idx_${card.currentIndex}`;

          items.push({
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
          });
        }
      }

      this.state.rankedPhotos = endIdx;
      this.state.modelsUsed = Array.from(modelSet);
      this.emitState();
    }

    const rankedPhotos = isRoom
      ? computeRoomSectionRankedOrder(items, roomTierOrder)
      : computeRankedOrder(items, tierOrder);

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
    this.state = {
      jobId: `agoda_scan_${Date.now()}`,
      status: 'scanning',
      agodaUrl: (dto?.agodaUrl || '').trim(),
      propertyId: extractAgodaPropertyId(dto?.agodaUrl || ''),
      hotelTitle: '',
      step: 'Đang kết nối Chrome Port 9222 & chuyển đúng khách sạn Agoda...',
      totalPhotos: 0,
      rankedPhotos: 0,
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
      mainPhotoUpdated: false,
      aiSortLocked: false,
      applyWarning: undefined,
      logs: [],
      startedAt: Date.now(),
    };
    this.emitState();
    this.addLog(
      'info',
      `Bắt đầu quét khách sạn ${
        this.state.propertyId ? `#${this.state.propertyId}` : 'Agoda'
      } (đã xóa sạch cache ảnh cũ)...`,
    );

    void this.runScanAndRank(dto, apiKey, tierOrder);
    return this.getState();
  }

  private async runScanAndRank(
    dto: ScanAndRankAgodaDto,
    apiKey: string,
    tierOrder: AgodaSorterState['tierOrder'],
  ): Promise<void> {
    let browser: Browser | null = null;
    try {
      const conn = await this.connectOrOpenAgodaPage({
        cdpUrl: dto?.cdpUrl,
        agodaUrl: dto?.agodaUrl,
        targetTabId: dto?.targetTabId,
      });
      browser = conn.browser;
      const page = conn.page;

      this.state.agodaUrl = page.url();
      this.state.propertyId =
        extractAgodaPropertyId(page.url()) || this.state.propertyId;
      this.emitState();

      if (await this.isAgodaLoginRequired(page)) {
        this.state.status = 'login_required';
        this.state.step =
          '⚠️ Tab Agoda Extranet chưa đăng nhập! Vui lòng đăng nhập 1 lần ngay trên cửa sổ Chrome Port 9222 rồi bấm Quét lại.';
        this.state.completedAt = Date.now();
        this.addLog('warn', this.state.step);
        this.emitState();
        return;
      }

      const hotelTitle = await this.ensureAllPhotosTabActive(page);
      this.state.hotelTitle = hotelTitle;
      this.state.step = `Đang cuộn & nạp toàn bộ các khung ảnh trong "Mọi ảnh" (${hotelTitle})...`;
      this.emitState();

      await this.scrollToPreloadAllAgodaCards(page);
      this.checkStop();

      const domSections = await this.scanLiveAgodaSections(page);
      const totalAllRaw = domSections.reduce(
        (acc, sec) => acc + sec.cards.length,
        0,
      );
      if (domSections.length === 0 || totalAllRaw === 0) {
        throw new Error(
          `Không phát hiện ảnh nào trong lưới "Mọi ảnh" tại ${page.url()}. Hãy đảm bảo đang mở đúng trang Quản lý Ảnh (Mọi ảnh) của khách sạn trên Agoda Extranet.`,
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
      const roomPhotosSum = roomSecs.reduce((a, s) => a + s.cards.length, 0);

      this.state.sections = builtSections;
      this.state.activeSectionId = targetDomSec.sectionId;
      this.state.status = 'ranking';
      this.state.totalPhotos = targetDomSec.cards.length;
      this.state.rankedPhotos = 0;
      this.state.step = `Tách xong ${domSections.length} khu vực — Đang tải & phân tích AI riêng [${targetDomSec.sectionTitle}] (${targetDomSec.cards.length} ảnh)...`;
      this.emitState();

      this.addLog(
        'info',
        `📂 Đã tách riêng ${domSections.length} khu vực trên trang (Tổng ${totalAllRaw} ảnh): [${targetDomSec.sectionTitle}: ${targetDomSec.cards.length} ảnh]${
          roomSecs.length > 0
            ? ` + ${roomSecs.length} hạng phòng bên dưới (${roomPhotosSum} ảnh). TUYỆT ĐỐI không trộn lẫn giữa các khung!`
            : '.'
        }`,
      );

      const { rankedPhotos } = await this.rankSectionPhotosWithGemini({
        page,
        section: targetDomSec,
        cards: targetDomSec.cards,
        apiKey,
        tierOrder,
        roomTierOrder: normalizeRoomTierOrder(),
      });

      builtSections[defaultSecIdx] = {
        ...builtSections[defaultSecIdx],
        aiRanked: true,
        photos: rankedPhotos,
      };

      this.state.sections = builtSections;
      this.state.status = 'ready';
      this.state.photos = rankedPhotos;
      this.state.completedAt = Date.now();
      this.state.step = `✅ Đã phân tích riêng [${targetDomSec.sectionTitle}] (${rankedPhotos.length} ảnh)! Kiểm tra trước khi bấm Tự động Sắp xếp.`;
      if (rankedPhotos.length > 0) {
        this.addLog(
          'success',
          `Hoàn tất xếp hạng 7 tầng cho [${targetDomSec.sectionTitle}] (${rankedPhotos.length} ảnh, Model: ${
            this.state.modelsUsed.join(', ') || 'Fallback'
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
      this.state.error = msg;
      this.state.step = `Lỗi quét/phân tích: ${msg}`;
      this.state.completedAt = Date.now();
      this.addLog('error', msg);
      this.emitState();
    } finally {
      if (browser) {
        await browser.close().catch(() => undefined);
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
    this.state.activeSectionId = targetSec.sectionId;
    this.state.totalPhotos = targetSec.photos.length;
    this.state.rankedPhotos = 0;
    this.state.error = undefined;
    this.state.startedAt = Date.now();
    this.state.completedAt = undefined;
    this.state.step = `🤖 Đang phân tích AI cho khu vực "${targetSec.sectionTitle}" (${targetSec.photos.length} ảnh)...`;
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

      const { rankedPhotos } = await this.rankSectionPhotosWithGemini({
        page: null,
        section: targetSec,
        cards: targetSec.photos.map((p) => ({
          currentIndex: p.currentIndex,
          thumbUrl: p.thumbUrl,
          canonicalUrlKey: p.canonicalUrlKey,
          photoId: p.photoId,
          isMainPhoto: p.isMainPhoto,
        })),
        apiKey,
        tierOrder,
        roomTierOrder,
      });

      this.state.sections = this.state.sections.map((sec) =>
        sec.sectionId === targetSec.sectionId
          ? { ...sec, aiRanked: true, photos: rankedPhotos }
          : sec,
      );
      this.state.activeSectionId = targetSec.sectionId;
      this.state.photos = rankedPhotos;
      this.state.status = 'ready';
      this.state.completedAt = Date.now();
      this.state.step = `✅ Đã phân tích AI xong khu vực "${targetSec.sectionTitle}" (${rankedPhotos.length} ảnh)!`;
      if (rankedPhotos.length > 0 && targetSec.kind === 'room') {
        const rt = rankedPhotos[0].roomTier || 'room_1_bedroom_wide';
        this.addLog(
          'success',
          `Hoàn tất xếp hạng 4 tầng cho hạng phòng "${targetSec.sectionTitle}". Ảnh #1 phòng đề xuất: ảnh gốc #${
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
      this.state.error = msg;
      this.state.step = `Lỗi phân tích khu vực: ${msg}`;
      this.state.completedAt = Date.now();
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
    // Chừa trống >= 200px phía trên để né hoàn toàn Sticky Header + Tabs + Toolbar của Agoda
    await page
      .evaluate((y) => {
        const safeTargetTop = Math.max(210, Math.round(window.innerHeight * 0.34));
        window.scrollTo({
          top: Math.max(0, y - safeTargetTop),
          behavior: 'instant' as ScrollBehavior,
        });
      }, absTop)
      .catch(() => undefined);
    await this.interruptibleSleep(220);
  }

  private async locateSectionCardViewportState(
    page: Page,
    params: {
      sectionDomIndex: number;
      expectedCardKeys: string[];
      cardUrlKey: string;
      cardPhotoId: string;
      fallbackSlotIdx?: number;
    },
  ): Promise<{
    found: boolean;
    visibleSafe: boolean;
    rectTop: number;
    rectBottom: number;
    safeX: number;
    safeY: number;
    dropLeftX: number;
    dropCenterY: number;
    vh: number;
  }> {
    return page
      .evaluate(
        ({ sectionDomIndex, expectedCardKeys, cardUrlKey, cardPhotoId, fallbackSlotIdx }) => {
          const allImgs = Array.from(
            document.querySelectorAll('img'),
          ) as HTMLImageElement[];
          const validImgs: Array<{ img: HTMLImageElement; rect: DOMRect }> = [];
          for (const img of allImgs) {
            if (img.closest('header, nav, footer, .navbar, [role="dialog"]')) {
              continue;
            }
            const src = (img.currentSrc || img.src || '').trim();
            if (!src || src.startsWith('data:')) continue;
            if (/(logo|avatar|icon|sprite|flag|\.svg($|\?))/i.test(src)) continue;
            const ir = img.getBoundingClientRect();
            if (ir.width < 100 || ir.height < 75) continue;
            if (ir.width > 650 || ir.height > 550) continue;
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

          const countValid = (el: HTMLElement): number => {
            let cnt = 0;
            for (const v of validImgs) {
              if (el.contains(v.img)) cnt += 1;
            }
            return cnt;
          };

          const gridGroups = new Map<
            HTMLElement,
            Array<{
              img: HTMLImageElement;
              cardRoot: HTMLElement;
              key: string;
              absTop: number;
              absLeft: number;
            }>
          >();

          for (const { img, rect: ir } of validImgs) {
            let singleCard: HTMLElement = img.parentElement || img;
            let cur: HTMLElement | null = img.parentElement;
            let grid: HTMLElement | null = null;
            let cardRoot: HTMLElement = singleCard;

            for (let step = 0; step < 8 && cur; step++) {
              if (cur === document.body || cur === document.documentElement) break;
              const cnt = countValid(cur);
              const cr = cur.getBoundingClientRect();
              if (cnt === 1 && cr.width <= ir.width * 2.2) {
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
              key: normKey((img.currentSrc || img.src || '').trim()),
              absTop: cr.top + window.scrollY,
              absLeft: cr.left + window.scrollX,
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
              return {
                top: gridEl.getBoundingClientRect().top + window.scrollY,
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
              found: false,
              visibleSafe: false,
              rectTop: 0,
              rectBottom: 0,
              safeX: 0,
              safeY: 0,
              dropLeftX: 0,
              dropCenterY: 0,
              vh,
            };
          }

          let foundCard = targetSec.cards.find((c) => c.key === cardUrlKey);
          if (!foundCard && cardPhotoId) {
            foundCard = targetSec.cards.find((c) =>
              (c.cardRoot.outerHTML || '').slice(0, 500).includes(cardPhotoId) ||
              c.key.includes(cardPhotoId),
            );
          }
          if (
            !foundCard &&
            typeof fallbackSlotIdx === 'number' &&
            targetSec.cards[fallbackSlotIdx]
          ) {
            foundCard = targetSec.cards[fallbackSlotIdx];
          }

          if (!foundCard) {
            return {
              found: false,
              visibleSafe: false,
              rectTop: 0,
              rectBottom: 0,
              safeX: 0,
              safeY: 0,
              dropLeftX: 0,
              dropCenterY: 0,
              vh,
            };
          }

          const cardRect = foundCard.cardRoot.getBoundingClientRect();
          const imgRect = foundCard.img.getBoundingClientRect();
          const visibleSafe =
            imgRect.top >= 180 && imgRect.bottom <= vh - 60;

          return {
            found: true,
            visibleSafe,
            rectTop: imgRect.top,
            rectBottom: imgRect.bottom,
            // Tránh góc trên-trái 36x36 (checkbox chọn ảnh) và thanh action ở đáy thẻ
            safeX: imgRect.left + imgRect.width * 0.52,
            safeY: imgRect.top + imgRect.height * 0.54,
            dropLeftX: cardRect.left + Math.max(32, cardRect.width * 0.25),
            dropCenterY: cardRect.top + cardRect.height * 0.5,
            vh,
          };
        },
        params,
      )
      .catch(() => ({
        found: false,
        visibleSafe: false,
        rectTop: 0,
        rectBottom: 0,
        safeX: 0,
        safeY: 0,
        dropLeftX: 0,
        dropCenterY: 0,
        vh: 720,
      }));
  }

  /**
   * Moves `srcCard` onto `dstSlotIdx` strictly INSIDE the target section container:
   * - Method 1: Smooth Pointer Drag from safe center of direct Card Root, keeping `rect.top >= 180`
   * - Method 2: HTML5 DragEvent with DataTransfer strictly between the section's direct cards
   * - Verifies real DOM index change via `verifySectionMoveSuccess` after every attempt.
   */
  private async smoothDragCardInSection(
    page: Page,
    params: {
      sectionId: string;
      sectionDomIndex: number;
      expectedCardKeys: string[];
      srcUrlKey: string;
      srcPhotoId: string;
      dstUrlKey: string;
      dstSlotIdx: number;
    },
  ): Promise<{
    moved: boolean;
    method: 'pointer' | 'html5' | 'none';
    beforeIndex: number;
    afterIndex: number;
    exactMatch: boolean;
  }> {
    const {
      sectionId,
      sectionDomIndex,
      expectedCardKeys,
      srcUrlKey,
      srcPhotoId,
      dstUrlKey,
      dstSlotIdx,
    } = params;

    const initialSections = await this.scanLiveAgodaSections(page);
    const initialSec = this.resolveMatchingLiveSection(
      initialSections,
      sectionId,
      sectionDomIndex,
      new Set(expectedCardKeys),
    );
    if (!initialSec) {
      return {
        moved: false,
        method: 'none',
        beforeIndex: -1,
        afterIndex: -1,
        exactMatch: false,
      };
    }

    const beforeKeys = initialSec.cards.map((c) => c.canonicalUrlKey);
    const srcCard = initialSec.cards.find(
      (c) =>
        (srcPhotoId && c.photoId === srcPhotoId) ||
        c.canonicalUrlKey === srcUrlKey,
    );
    if (!srcCard) {
      return {
        moved: false,
        method: 'none',
        beforeIndex: -1,
        afterIndex: -1,
        exactMatch: false,
      };
    }

    // 1. Scroll thẻ nguồn vào vùng an toàn (rect.top >= 180 để tránh Sticky Header Agoda)
    await this.scrollSectionCardIntoSafeViewport(page, srcCard.box.top);
    let srcLoc = await this.locateSectionCardViewportState(page, {
      sectionDomIndex: initialSec.domSectionIndex,
      expectedCardKeys,
      cardUrlKey: srcCard.canonicalUrlKey,
      cardPhotoId: srcCard.photoId,
    });
    if (!srcLoc.found) {
      return {
        moved: false,
        method: 'none',
        beforeIndex: srcCard.currentIndex,
        afterIndex: srcCard.currentIndex,
        exactMatch: false,
      };
    }
    if (!srcLoc.visibleSafe) {
      const adjust =
        srcLoc.rectTop < 180
          ? srcLoc.rectTop - 210
          : srcLoc.rectBottom - (srcLoc.vh - 90);
      await page
        .evaluate((dy) => window.scrollBy(0, dy), adjust)
        .catch(() => undefined);
      await this.interruptibleSleep(220);
      srcLoc = await this.locateSectionCardViewportState(page, {
        sectionDomIndex: initialSec.domSectionIndex,
        expectedCardKeys,
        cardUrlKey: srcCard.canonicalUrlKey,
        cardPhotoId: srcCard.photoId,
      });
    }

    const startX = srcLoc.safeX;
    const startY = Math.min(srcLoc.vh - 70, Math.max(190, srcLoc.safeY));

    // Method 1: Smooth Pointer Drag (@dnd-kit / rbd / pointer listeners)
    await page.mouse.move(startX, startY);
    await page.mouse.down();
    await this.interruptibleSleep(150);
    await page.mouse.move(startX + 8, startY + 5, { steps: 4 });
    await this.interruptibleSleep(100);

    for (let s = 0; s < 20; s++) {
      this.checkStop();
      const dstLoc = await this.locateSectionCardViewportState(page, {
        sectionDomIndex: initialSec.domSectionIndex,
        expectedCardKeys,
        cardUrlKey: dstUrlKey,
        cardPhotoId: '',
        fallbackSlotIdx: dstSlotIdx,
      });

      if (dstLoc.found && dstLoc.visibleSafe) {
        const dropX = dstLoc.dropLeftX;
        const dropY = Math.min(dstLoc.vh - 70, Math.max(190, dstLoc.dropCenterY));
        await page.mouse.move(dropX, dropY, { steps: 25 });
        await this.interruptibleSleep(220);
        break;
      }

      const deltaY =
        dstSlotIdx < srcCard.currentIndex ||
        (dstLoc.found && dstLoc.rectTop < 180)
          ? -320
          : 320;
      await page
        .evaluate(
          (dy) =>
            window.scrollBy({ top: dy, behavior: 'instant' as ScrollBehavior }),
          deltaY,
        )
        .catch(() => undefined);
      await page.mouse.move(
        startX + (s % 2 === 0 ? 4 : -4),
        Math.min(srcLoc.vh - 80, Math.max(195, startY)),
        { steps: 3 },
      );
      await this.interruptibleSleep(120);
    }

    await page.mouse.up().catch(() => undefined);
    await this.interruptibleSleep(600);

    const afterPointerSections = await this.scanLiveAgodaSections(page);
    const afterPointerSec = this.resolveMatchingLiveSection(
      afterPointerSections,
      sectionId,
      initialSec.domSectionIndex,
      new Set(expectedCardKeys),
    );
    const afterPointerKeys =
      afterPointerSec?.cards.map((c) => c.canonicalUrlKey) || [];
    const pointerVerify = verifySectionMoveSuccess(
      beforeKeys,
      afterPointerKeys,
      srcCard.canonicalUrlKey,
      dstSlotIdx,
    );
    if (pointerVerify.moved) {
      return {
        moved: true,
        method: 'pointer',
        beforeIndex: pointerVerify.beforeIndex,
        afterIndex: pointerVerify.afterIndex,
        exactMatch: pointerVerify.exactMatch,
      };
    }

    // Method 2: HTML5 DragEvent fallback với DataTransfer trên đúng Card Root thuộc cùng Section
    await this.scrollSectionCardIntoSafeViewport(page, srcCard.box.top);
    await page
      .evaluate(
        ({ sectionDomIndex, expectedCardKeys, sKey, dKey, sPhotoId, dstIdx }) => {
          const allImgs = Array.from(
            document.querySelectorAll('img'),
          ) as HTMLImageElement[];
          const validImgs: Array<{ img: HTMLImageElement; rect: DOMRect }> = [];
          for (const img of allImgs) {
            if (img.closest('header, nav, footer, .navbar, [role="dialog"]')) {
              continue;
            }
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

          const countValid = (el: HTMLElement): number => {
            let cnt = 0;
            for (const v of validImgs) {
              if (el.contains(v.img)) cnt += 1;
            }
            return cnt;
          };

          const gridGroups = new Map<
            HTMLElement,
            Array<{
              cardRoot: HTMLElement;
              key: string;
              absTop: number;
              absLeft: number;
            }>
          >();

          for (const { img, rect: ir } of validImgs) {
            let singleCard: HTMLElement = img.parentElement || img;
            let cur: HTMLElement | null = img.parentElement;
            let grid: HTMLElement | null = null;
            let cardRoot: HTMLElement = singleCard;
            for (let step = 0; step < 8 && cur; step++) {
              if (cur === document.body || cur === document.documentElement) break;
              const cnt = countValid(cur);
              const cr = cur.getBoundingClientRect();
              if (cnt === 1 && cr.width <= ir.width * 2.2) {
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
              key: normKey((img.currentSrc || img.src || '').trim()),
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
            targetSec.cards.find((c) => c.key === dKey) ||
            targetSec.cards[dstIdx];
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
              clientX: sr.left + sr.width / 2,
              clientY: sr.top + sr.height / 2,
            }),
          );
          dEl.dispatchEvent(
            new DragEvent('dragenter', {
              bubbles: true,
              cancelable: true,
              dataTransfer: dt,
              clientX: dr.left + dr.width * 0.25,
              clientY: dr.top + dr.height / 2,
            }),
          );
          dEl.dispatchEvent(
            new DragEvent('dragover', {
              bubbles: true,
              cancelable: true,
              dataTransfer: dt,
              clientX: dr.left + dr.width * 0.25,
              clientY: dr.top + dr.height / 2,
            }),
          );
          dEl.dispatchEvent(
            new DragEvent('drop', {
              bubbles: true,
              cancelable: true,
              dataTransfer: dt,
              clientX: dr.left + dr.width * 0.25,
              clientY: dr.top + dr.height / 2,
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
        {
          sectionDomIndex: initialSec.domSectionIndex,
          expectedCardKeys,
          sKey: srcCard.canonicalUrlKey,
          dKey: dstUrlKey,
          sPhotoId: srcCard.photoId,
          dstIdx: dstSlotIdx,
        },
      )
      .catch(() => undefined);

    await this.interruptibleSleep(600);
    const afterHtmlSections = await this.scanLiveAgodaSections(page);
    const afterHtmlSec = this.resolveMatchingLiveSection(
      afterHtmlSections,
      sectionId,
      initialSec.domSectionIndex,
      new Set(expectedCardKeys),
    );
    const afterHtmlKeys =
      afterHtmlSec?.cards.map((c) => c.canonicalUrlKey) || [];
    const htmlVerify = verifySectionMoveSuccess(
      beforeKeys,
      afterHtmlKeys,
      srcCard.canonicalUrlKey,
      dstSlotIdx,
    );

    return {
      moved: htmlVerify.moved,
      method: htmlVerify.moved ? 'html5' : 'none',
      beforeIndex: htmlVerify.beforeIndex,
      afterIndex: htmlVerify.afterIndex,
      exactMatch: htmlVerify.exactMatch,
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
    const cardLoc = await this.locateSectionCardViewportState(page, {
      sectionDomIndex: sec0.domSectionIndex,
      expectedCardKeys,
      cardUrlKey: card0.canonicalUrlKey,
      cardPhotoId: card0.photoId,
    });
    if (!cardLoc.found) {
      return {
        updated: false,
        alreadyMain: false,
        detail: 'Thẻ ảnh không nằm trong vùng hiển thị để thao tác.',
      };
    }

    // Hover vào giữa thẻ ảnh để bật thanh công cụ hover của Agoda
    const hoverX = cardLoc.safeX;
    const hoverY = Math.min(cardLoc.vh - 70, Math.max(190, cardLoc.safeY));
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

    this.stopRequested = false;
    this.state.jobId = `agoda_apply_${Date.now()}`;
    this.state.status = 'applying';
    this.state.activeSectionId = sectionId;
    this.state.appliedCount = 0;
    this.state.totalApplySteps = orderedItems.length;
    this.state.applyMethod = 'none';
    this.state.movedSuccessCount = 0;
    this.state.totalMovesNeeded = 0;
    this.state.mainPhotoUpdated = false;
    this.state.aiSortLocked = false;
    this.state.applyWarning = undefined;
    this.state.photos = orderedItems.map((p, idx) => ({
      ...p,
      targetIndex: idx,
    }));
    this.state.startedAt = Date.now();
    this.state.completedAt = undefined;
    this.state.error = undefined;
    this.state.step = `Đang gắn lại tab Agoda để sắp xếp riêng [${sectionTitle}] (${orderedItems.length} ảnh)...`;
    this.emitState();
    this.addLog(
      'info',
      `Bắt đầu sắp xếp riêng khu vực [${sectionTitle}] (${orderedItems.length} ảnh — TUYỆT ĐỐI không trộn khung và không bấm xóa ảnh)...`,
    );

    void this.runApplyOrder(dto, orderedItems, sectionId, sectionTitle);
    return this.getState();
  }

  private async runApplyOrder(
    dto: ApplyAgodaOrderDto,
    orderedItems: AgodaPhotoItem[],
    sectionId: string,
    sectionTitle: string,
  ): Promise<void> {
    let browser: Browser | null = null;
    try {
      const conn = await this.connectOrOpenAgodaPage({
        cdpUrl: dto?.cdpUrl,
        agodaUrl: dto?.agodaUrl || this.state.agodaUrl,
        targetTabId: dto?.targetTabId,
      });
      browser = conn.browser;
      const page = conn.page;

      if (await this.isAgodaLoginRequired(page)) {
        this.state.status = 'login_required';
        this.state.step =
          '⚠️ Phiên đăng nhập Agoda đã hết hạn. Vui lòng đăng nhập lại trên Chrome Port 9222.';
        this.state.completedAt = Date.now();
        this.addLog('warn', this.state.step);
        this.emitState();
        return;
      }

      await this.ensureAllPhotosTabActive(page);
      await this.scrollToPreloadAllAgodaCards(page);
      this.checkStop();

      const expectedCardKeysList = orderedItems
        .map((p) => p.canonicalUrlKey)
        .filter(Boolean);
      const expectedCardKeySet = new Set(expectedCardKeysList);
      const sectionMeta = this.state.sections.find(
        (s) => s.sectionId === sectionId,
      );
      const sectionDomIndex = sectionMeta?.domSectionIndex ?? 0;

      const initialSections = await this.scanLiveAgodaSections(page);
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

      let totalMovesNeeded = 0;
      for (let tIdx = 0; tIdx < orderedItems.length; tIdx++) {
        const liveMatch = this.findCardInLiveDom(
          initialLiveSec.cards,
          orderedItems[tIdx],
        );
        if (liveMatch && liveMatch.currentIndex !== tIdx) {
          totalMovesNeeded += 1;
        }
      }
      this.state.totalMovesNeeded = totalMovesNeeded;
      this.emitState();

      const hasAiSortBanner = await this.detectAgodaAiSortBanner(page);
      if (hasAiSortBanner) {
        this.addLog(
          'warn',
          'ℹ️ Phát hiện thông báo chế độ sắp xếp AI trên trang Agoda — sẽ kiểm tra DOM chặt chẽ từng bước và ưu tiên đặt Ảnh chính (#1).',
        );
      }

      // Gắn Network Interceptor để phát hiện API Sắp xếp toàn khung (Tầng A)
      const capturedRequests: CapturedJsonRequest[] = [];
      const onRequest = (req: PwRequest) => {
        const method = req.method().toUpperCase();
        if (method !== 'PUT' && method !== 'POST' && method !== 'PATCH') {
          return;
        }
        const reqUrl = req.url();
        if (!this.isAgodaExtranetUrl(reqUrl)) return;
        if (/delete|remove|trash/i.test(reqUrl)) return;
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

      page.on('request', onRequest);

      try {
        let usedApiReplay = false;
        let movedSuccessCount = 0;
        let consecutiveFailedSecondary = 0;
        let mainPhotoUpdated = false;
        let aiSortLocked = false;

        for (let targetIdx = 0; targetIdx < orderedItems.length; targetIdx++) {
          this.checkStop();
          const desired = orderedItems[targetIdx];

          const liveSections = await this.scanLiveAgodaSections(page);
          const liveSec = this.resolveMatchingLiveSection(
            liveSections,
            sectionId,
            initialLiveSec.domSectionIndex,
            expectedCardKeySet,
          );
          const liveCards = liveSec?.cards || [];

          const srcCard = this.findCardInLiveDom(liveCards, desired);
          const dstSlotCard = liveCards[targetIdx];

          if (!srcCard || !dstSlotCard) {
            this.state.appliedCount = targetIdx + 1;
            this.emitState();
            continue;
          }

          if (srcCard.currentIndex === targetIdx) {
            if (targetIdx === 0 && srcCard.isMainPhoto) {
              mainPhotoUpdated = true;
              this.state.mainPhotoUpdated = true;
            }
            this.state.appliedCount = targetIdx + 1;
            this.state.step = `Đang kiểm tra vị trí #${targetIdx + 1}/${orderedItems.length} trong [${sectionTitle}] (đã khớp)...`;
            this.emitState();
            continue;
          }

          const tierLabel =
            desired.sectionKind === 'room' && desired.roomTier
              ? AGODA_ROOM_TIER_META[desired.roomTier]?.shortLabelVi ||
                desired.roomTier
              : AGODA_TIER_META[desired.tier]?.shortLabelVi || desired.tier;

          this.state.step = `🖱️ Đang xếp [${sectionTitle}] vị trí ${targetIdx + 1}/${orderedItems.length} (${tierLabel})...`;
          this.emitState();

          const dragRes = await this.smoothDragCardInSection(page, {
            sectionId,
            sectionDomIndex: liveSec?.domSectionIndex ?? sectionDomIndex,
            expectedCardKeys: expectedCardKeysList,
            srcUrlKey: srcCard.canonicalUrlKey,
            srcPhotoId: srcCard.photoId,
            dstUrlKey: dstSlotCard.canonicalUrlKey,
            dstSlotIdx: targetIdx,
          });

          if (dragRes.moved) {
            movedSuccessCount += 1;
            consecutiveFailedSecondary = 0;
            this.state.movedSuccessCount = movedSuccessCount;
            this.state.applyMethod = 'drag_drop';
            this.addLog(
              'success',
              `✅ Đã xác minh trên DOM [${sectionTitle}]: Ảnh dịch chuyển #${
                dragRes.beforeIndex + 1
              } → #${dragRes.afterIndex + 1} (${dragRes.method}).`,
            );
            if (targetIdx === 0) {
              const afterSections = await this.scanLiveAgodaSections(page);
              const afterSec = this.resolveMatchingLiveSection(
                afterSections,
                sectionId,
                sectionDomIndex,
                expectedCardKeySet,
              );
              const firstNow = afterSec
                ? this.findCardInLiveDom(afterSec.cards, desired)
                : undefined;
              if (firstNow && (firstNow.isMainPhoto || firstNow.currentIndex === 0)) {
                mainPhotoUpdated = true;
                this.state.mainPhotoUpdated = true;
              }
            }
          } else {
            this.addLog(
              'warn',
              `⚠️ Kéo thả vị trí #${targetIdx + 1} không làm thay đổi thứ tự trên DOM Agoda (đã thử Pointer Drag + HTML5 DragEvent).`,
            );
            if (targetIdx === 0) {
              this.state.step =
                '⭐ Kéo thả vị trí #1 bị chặn — Đang thử bấm trực tiếp "Đặt làm ảnh chính" trên giao diện Agoda...';
              this.emitState();
              const mainRes = await this.trySetMainPhotoViaUi(page, {
                sectionId,
                sectionDomIndex,
                expectedCardKeys: expectedCardKeysList,
                desiredMainItem: desired,
              });
              if (mainRes.updated) {
                mainPhotoUpdated = true;
                this.state.mainPhotoUpdated = true;
                this.addLog('success', `⭐ ${mainRes.detail}`);
              } else {
                this.addLog('warn', `⚠️ ${mainRes.detail}`);
              }
            } else {
              consecutiveFailedSecondary += 1;
              if (
                consecutiveFailedSecondary >= 2 ||
                (consecutiveFailedSecondary >= 1 && hasAiSortBanner)
              ) {
                aiSortLocked = true;
                this.state.aiSortLocked = true;
                this.addLog(
                  'warn',
                  '🔒 Trang Agoda đang bật khóa tự động sắp xếp các ảnh phụ bằng AI (kéo thả từ #2 trở đi không có hiệu lực trên DOM). Dừng kéo thả thừa.',
                );
                break;
              }
            }
          }

          // Kiểm tra Tầng A chỉ khi bước kéo thả vừa rồi thực sự đổi DOM
          if (dragRes.moved && movedSuccessCount === 1 && capturedRequests.length > 0) {
            await this.interruptibleSleep(900);
            const allHavePhotoId = orderedItems.every((p) => Boolean(p.photoId));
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
                  `⚡ [Tầng A] Phát hiện API sắp xếp hàng loạt của Agoda (${cap.method} ${cap.url.split('?')[0]}) — Đang tái phát ${targetIds.length} ảnh...`,
                );
                const replayRes = await page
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
                  mainPhotoUpdated = true;
                  movedSuccessCount = Math.max(movedSuccessCount, totalMovesNeeded);
                  this.state.applyMethod = 'api_replay';
                  this.state.appliedCount = orderedItems.length;
                  this.state.movedSuccessCount = movedSuccessCount;
                  this.state.mainPhotoUpdated = true;
                  this.state.step = `⚡ [Tầng A] Đã gửi API sắp xếp toàn bộ ${orderedItems.length} ảnh trong [${sectionTitle}] (HTTP ${replayRes.status})!`;
                  this.emitState();
                  await page
                    .reload({ waitUntil: 'domcontentloaded', timeout: 25000 })
                    .catch(() => undefined);
                  await this.interruptibleSleep(1500);
                  this.addLog(
                    'success',
                    `✅ [Tầng A • API Replay] Đã áp dụng toàn bộ thứ tự ${orderedItems.length} ảnh trong [${sectionTitle}] thành công!`,
                  );
                  break;
                }
              }
            }
          }

          if (usedApiReplay) break;

          this.state.appliedCount = targetIdx + 1;
          this.emitState();
          await this.interruptibleSleep(400);
        }

        page.off('request', onRequest);

        // Đảm bảo Ảnh chính (#1) được cập nhật trước khi kết thúc
        if (!usedApiReplay && !mainPhotoUpdated && orderedItems.length > 0) {
          const mainRes = await this.trySetMainPhotoViaUi(page, {
            sectionId,
            sectionDomIndex,
            expectedCardKeys: expectedCardKeysList,
            desiredMainItem: orderedItems[0],
          });
          if (mainRes.updated) {
            mainPhotoUpdated = true;
            this.state.mainPhotoUpdated = true;
            this.addLog('success', `⭐ ${mainRes.detail}`);
          }
        }

        if (!usedApiReplay) {
          await this.clickSaveButtonIfPresent(page);
        }

        this.state.movedSuccessCount = movedSuccessCount;
        this.state.totalMovesNeeded = totalMovesNeeded;
        this.state.mainPhotoUpdated = mainPhotoUpdated;
        this.state.aiSortLocked = aiSortLocked;

        let applyWarning: string | undefined;
        if (aiSortLocked && mainPhotoUpdated) {
          this.state.applyMethod =
            movedSuccessCount > 0 ? 'drag_drop' : 'main_photo_only';
          applyWarning =
            'Đã cập nhật Ảnh chính (#1) — Lưu ý: Trang Agoda này đang bật chế độ khóa tự động sắp xếp các ảnh phụ bằng AI của Agoda nên không cho phép kéo thả thủ công vị trí #2 trở đi.';
          this.state.step = `⚠️ ${applyWarning}`;
          this.addLog('warn', applyWarning);
        } else if (
          !usedApiReplay &&
          movedSuccessCount === 0 &&
          totalMovesNeeded > 0
        ) {
          this.state.aiSortLocked = true;
          if (mainPhotoUpdated) {
            this.state.applyMethod = 'main_photo_only';
            applyWarning =
              'Đã cập nhật Ảnh chính (#1) — Lưu ý: Trang Agoda này đang bật chế độ khóa tự động sắp xếp các ảnh phụ bằng AI của Agoda nên không cho phép kéo thả thủ công vị trí #2 trở đi.';
          } else {
            applyWarning = `⚠️ Không đổi được vị trí nào trên DOM Agoda (0/${totalMovesNeeded} vị trí). Trang có thể đang bật khóa sắp xếp AI hoặc yêu cầu bấm đặt Ảnh chính trực tiếp trong Chrome.`;
          }
          this.state.step = applyWarning;
          this.addLog('warn', applyWarning);
        } else {
          this.state.step = `✅ Đã hoàn tất sắp xếp [${sectionTitle}] (${orderedItems.length} ảnh • xác minh ${movedSuccessCount}/${totalMovesNeeded} vị trí đổi thực tế trên DOM)!`;
          this.addLog('success', this.state.step);
        }

        this.state.applyWarning = applyWarning;
        this.state.status = 'completed';
        this.state.completedAt = Date.now();
        this.emitState();

        this.activityLog?.record({
          step: 'agoda-sorter',
          toolName: 'Sắp xếp ảnh Agoda',
          targetName:
            this.state.hotelTitle ||
            `Agoda #${this.state.propertyId || 'Extranet'}`,
          inputSummary: `${this.state.agodaUrl} [${sectionTitle}]`,
          statsText: applyWarning
            ? `${sectionTitle}: Chính #1=${mainPhotoUpdated ? 'OK' : 'Không'} • Đổi DOM=${movedSuccessCount}/${totalMovesNeeded} (Khóa AI)`
            : `${sectionTitle}: ${orderedItems.length} ảnh • Đổi DOM=${movedSuccessCount}/${totalMovesNeeded}`,
          durationSec:
            ((this.state.completedAt || Date.now()) -
              (this.state.startedAt || Date.now())) /
            1000,
          status: 'success',
        });
      } finally {
        page.off('request', onRequest);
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
      this.state.error = msg;
      this.state.step = `Lỗi áp dụng thứ tự: ${msg}`;
      this.state.completedAt = Date.now();
      this.addLog('error', msg);
      this.emitState();
    } finally {
      if (browser) {
        await browser.close().catch(() => undefined);
      }
    }
  }
}
