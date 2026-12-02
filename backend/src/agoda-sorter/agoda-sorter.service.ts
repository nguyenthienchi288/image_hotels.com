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
  AGODA_TIER_META,
  AgodaCdpStatus,
  AgodaPhotoItem,
  AgodaSorterLogEntry,
  AgodaSorterState,
  AgodaSorterSyncPayload,
  AgodaTabInfo,
  ApplyAgodaOrderDto,
  DEFAULT_AGODA_TIER_ORDER,
  ScanAndRankAgodaDto,
} from './agoda-sorter.types';
import {
  analyzeCapturedReorderRequest,
  buildAgodaBatchRankingPrompt,
  computeRankedOrder,
  decodeCompactAgodaAiRows,
  extractAgodaPhotoIdFromUrl,
  extractAgodaPropertyId,
  normalizeAgodaImageKey,
  normalizeTierOrder,
  rebuildReorderPayload,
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
  photos: [],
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

    if (params.targetTabId) {
      for (const p of pages) {
        if (!this.isAgodaExtranetUrl(p.url())) continue;
        try {
          const cdp = await p.context().newCDPSession(p);
          const info = (await cdp.send('Target.getTargetInfo')) as {
            targetInfo?: { targetId?: string };
          };
          await cdp.detach().catch(() => undefined);
          if (info?.targetInfo?.targetId === params.targetTabId) {
            chosenPage = p;
            break;
          }
        } catch {
          // ignore
        }
      }
    }

    if (!chosenPage && desiredPropId) {
      chosenPage = pages.find(
        (p) =>
          this.isAgodaExtranetUrl(p.url()) &&
          extractAgodaPropertyId(p.url()) === desiredPropId,
      );
    }

    if (!chosenPage) {
      chosenPage =
        pages.find((p) => this.isAgodaPhotosUrl(p.url())) ||
        pages.find((p) => this.isAgodaExtranetUrl(p.url()));
    }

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
      await chosenPage.goto(desiredUrl, {
        waitUntil: 'domcontentloaded',
        timeout: 30000,
      });
    } else if (
      desiredUrl &&
      this.isAgodaExtranetUrl(desiredUrl) &&
      desiredPropId &&
      extractAgodaPropertyId(chosenPage.url()) !== desiredPropId
    ) {
      this.addLog('info', `Đang chuyển tab Agoda tới ${desiredUrl}...`);
      await chosenPage.goto(desiredUrl, {
        waitUntil: 'domcontentloaded',
        timeout: 30000,
      });
    }

    await chosenPage.bringToFront().catch(() => undefined);
    await this.interruptibleSleep(800);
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
   * Scans all visible photo cards currently rendered in Agoda Extranet's "Mọi ảnh" grid
   * in exact top-to-bottom, left-to-right visual reading order (`0..N-1`).
   * Extracts `photoId` via React Fiber / Props -> DOM attributes -> image URL fallback.
   */
  private async scanLiveAgodaGridCards(
    page: Page,
  ): Promise<RawDomAgodaCard[]> {
    return page.evaluate(() => {
      const imgs = Array.from(document.querySelectorAll('img')) as HTMLImageElement[];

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
              let fiberOrProps = (el as unknown as Record<string, unknown>)[k] as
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

      const findCardContainer = (img: HTMLImageElement): HTMLElement => {
        const ir = img.getBoundingClientRect();
        let cur: HTMLElement | null = img.parentElement;
        let best: HTMLElement = img;
        for (let step = 0; step < 6 && cur; step++) {
          const cr = cur.getBoundingClientRect();
          if (
            cr.width >= ir.width * 0.9 &&
            cr.width <= ir.width * 1.9 &&
            cr.height >= ir.height * 0.9 &&
            cr.height <= ir.height * 2.2
          ) {
            best = cur;
            if (
              cur.getAttribute('draggable') === 'true' ||
              cur.hasAttribute('data-rbd-draggable-id') ||
              cur.hasAttribute('data-photo-id') ||
              cur.hasAttribute('data-id')
            ) {
              return cur;
            }
          } else if (cr.width > ir.width * 2.2) {
            break;
          }
          cur = cur.parentElement;
        }
        return best;
      };

      const rawItems: Array<{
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
      }> = [];

      const seenCenters = new Set<string>();

      for (const img of imgs) {
        if (img.closest('header, nav, .navbar, [role="dialog"]')) continue;
        const src = (img.currentSrc || img.src || '').trim();
        if (!src || src.startsWith('data:')) continue;
        if (/(logo|avatar|icon|sprite|flag|\.svg($|\?))/i.test(src)) continue;

        const ir = img.getBoundingClientRect();
        // Lưới ảnh Agoda Extranet thường kích thước >= 100x75px
        if (ir.width < 100 || ir.height < 75) continue;
        if (ir.width > 650 || ir.height > 550) continue;

        const container = findCardContainer(img);
        const cr = container.getBoundingClientRect();
        const absTop = cr.top + window.scrollY;
        const absLeft = cr.left + window.scrollX;

        const centerBucket = `${Math.round(absLeft / 25)}_${Math.round(absTop / 25)}`;
        if (seenCenters.has(centerBucket)) continue;
        seenCenters.add(centerBucket);

        let canonicalUrlKey = src;
        try {
          const u = new URL(src, 'https://portal.agoda.com');
          canonicalUrlKey = `${u.hostname.toLowerCase().replace(/^pix\d+\./, 'pix.').replace(/^q-xx\./, 'pix.')}${u.pathname}`.toLowerCase();
        } catch {
          canonicalUrlKey = src.split(/[?#]/)[0].toLowerCase();
        }

        const photoId =
          extractPhotoIdFromFiber(container) ||
          extractPhotoIdFromDomOrUrl(container, src);

        const cardText = (container.innerText || container.textContent || '')
          .replace(/\s+/g, ' ')
          .trim();
        const isMainPhoto = /ảnh chính|main photo|cover photo|ảnh bìa/i.test(
          cardText,
        );

        // Tâm drag đặt chính giữa phần hình ảnh (tránh chạm nút ở góc trên/dưới thẻ)
        const centerX = ir.left + ir.width / 2;
        const centerY = ir.top + ir.height / 2;

        rawItems.push({
          thumbUrl: src,
          canonicalUrlKey,
          photoId,
          isMainPhoto,
          box: {
            left: absLeft,
            top: absTop,
            width: cr.width,
            height: cr.height,
            centerX,
            centerY,
          },
        });
      }

      // Sắp xếp chuẩn theo lưới: từ trên xuống dưới (row band 40px), trái sang phải
      rawItems.sort((a, b) =>
        Math.abs(a.box.top - b.box.top) < 40
          ? a.box.left - b.box.left
          : a.box.top - b.box.top,
      );

      return rawItems.map((item, idx) => ({
        currentIndex: idx,
        thumbUrl: item.thumbUrl,
        canonicalUrlKey: item.canonicalUrlKey,
        photoId: item.photoId,
        isMainPhoto: item.isMainPhoto || idx === 0,
        box: item.box,
      }));
    });
  }

  private async fetchThumbnailBuffers(
    page: Page,
    cards: RawDomAgodaCard[],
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

        try {
          const resp = await page.request.get(url, { timeout: 10000 });
          if (resp.ok()) {
            rawBuf = Buffer.from(await resp.body());
          }
        } catch {
          // fallback to axios below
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
      step: 'Đang kết nối Chrome Port 9222 & quét tab Mọi ảnh Agoda...',
      totalPhotos: 0,
      rankedPhotos: 0,
      appliedCount: 0,
      totalApplySteps: 0,
      applyMethod: 'none',
      modelsUsed: [],
      tierOrder,
      photos: [],
      logs: [],
      startedAt: Date.now(),
    };
    this.emitState();
    this.addLog(
      'info',
      'Bắt đầu kết nối Chrome Port 9222 để quét toàn bộ lưới ảnh Agoda Extranet...',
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
      this.state.step = `Đang cuộn & nạp toàn bộ ảnh trong "Mọi ảnh" (${hotelTitle})...`;
      this.emitState();

      await this.scrollToPreloadAllAgodaCards(page);
      this.checkStop();

      const domCards = await this.scanLiveAgodaGridCards(page);
      if (domCards.length === 0) {
        throw new Error(
          `Không phát hiện ảnh nào trong lưới "Mọi ảnh" tại ${page.url()}. Hãy đảm bảo đang mở đúng trang Quản lý Ảnh (Mọi ảnh) của khách sạn trên Agoda Extranet.`,
        );
      }

      this.state.status = 'ranking';
      this.state.totalPhotos = domCards.length;
      this.state.step = `Đã quét ${domCards.length} ảnh — Đang tải thumbnail về RAM để AI xếp hạng 7 tầng...`;
      this.emitState();
      this.addLog(
        'info',
        `Đã quét được ${domCards.length} ảnh từ tab "Mọi ảnh" (ID nhận diện trực tiếp: ${
          domCards.filter((c) => Boolean(c.photoId)).length
        }/${domCards.length}).`,
      );

      const resizedBuffers = await this.fetchThumbnailBuffers(
        page,
        domCards,
        this.activeAbortController!.signal,
      );
      this.checkStop();

      const BATCH_SIZE = 16;
      const totalBatches = Math.ceil(domCards.length / BATCH_SIZE);
      const modelSet = new Set<string>();
      const items: AgodaPhotoItem[] = [];

      for (let b = 0; b < totalBatches; b++) {
        this.checkStop();
        const startIdx = b * BATCH_SIZE;
        const endIdx = Math.min(domCards.length, startIdx + BATCH_SIZE);
        const batchLen = endIdx - startIdx;

        this.state.step = `🤖 Đang phân tích AI lô ${b + 1}/${totalBatches} (${endIdx}/${domCards.length} ảnh)...`;
        this.emitState();

        const parts: unknown[] = [
          { text: buildAgodaBatchRankingPrompt(batchLen) },
        ];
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

        let decoded = new Map<
          number,
          ReturnType<typeof decodeCompactAgodaAiRows> extends Map<number, infer V>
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
          const card = domCards[startIdx + localIdx];
          const ai = decoded.get(localIdx);
          const resolvedPhotoId =
            card.photoId || extractAgodaPhotoIdFromUrl(card.thumbUrl);
          const uniqueId =
            resolvedPhotoId ||
            card.canonicalUrlKey ||
            `agoda_idx_${card.currentIndex}`;

          items.push({
            id: uniqueId,
            photoId: resolvedPhotoId,
            currentIndex: card.currentIndex,
            targetIndex: card.currentIndex,
            thumbUrl: card.thumbUrl,
            canonicalUrlKey:
              card.canonicalUrlKey || normalizeAgodaImageKey(card.thumbUrl),
            isMainPhoto: card.isMainPhoto,
            tier: ai?.tier || '7_rooms_other',
            subScore: ai?.subScore ?? 75,
            isNightShot: ai?.isNightShot ?? false,
            aiReason: ai?.reason || 'Chưa phân tích được, giữ mặc định',
          });
        }

        this.state.rankedPhotos = endIdx;
        this.state.modelsUsed = Array.from(modelSet);
        this.emitState();
      }

      const ranked = computeRankedOrder(items, tierOrder);
      this.state.status = 'ready';
      this.state.photos = ranked;
      this.state.completedAt = Date.now();
      this.state.step = `✅ Đã phân tích & đề xuất thứ tự mới cho ${ranked.length} ảnh! Hãy kiểm tra trước khi bấm Tự động Sắp xếp.`;
      this.addLog(
        'success',
        `Hoàn tất xếp hạng 7 tầng cho ${ranked.length} ảnh (Model: ${
          Array.from(modelSet).join(', ') || 'Fallback'
        }). Ảnh #1 đề xuất: ảnh gốc #${ranked[0].currentIndex + 1} (${AGODA_TIER_META[ranked[0].tier].shortLabelVi}).`,
      );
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

  private cardsOrderKey(cards: RawDomAgodaCard[]): string {
    return cards
      .map((c) => c.photoId || c.canonicalUrlKey || c.thumbUrl)
      .join('|');
  }

  private async scrollAbsTopIntoViewport(
    page: Page,
    absTop: number,
  ): Promise<void> {
    await page
      .evaluate((y) => {
        const vh = window.innerHeight;
        window.scrollTo({
          top: Math.max(0, y - Math.round(vh * 0.32)),
          behavior: 'instant' as ScrollBehavior,
        });
      }, absTop)
      .catch(() => undefined);
    await this.interruptibleSleep(180);
  }

  /**
   * Moves `srcCard` onto `dstCard` position using smooth React DnD sensor
   * pointer events (down -> 8px wiggle -> smooth scroll if needed -> 20-step move -> hold -> up),
   * and automatically falls back to HTML5 DragEvent if the DOM order did not move.
   */
  private async smoothDragCard(
    page: Page,
    srcUrlKey: string,
    srcPhotoId: string,
    dstUrlKey: string,
    dstPhotoId: string,
  ): Promise<boolean> {
    // 1. Đưa thẻ nguồn vào khung nhìn trước để lấy tọa độ chính xác
    let live = await this.scanLiveAgodaGridCards(page);
    const beforeKey = this.cardsOrderKey(live);
    let src = live.find(
      (c) =>
        (srcPhotoId && c.photoId === srcPhotoId) ||
        c.canonicalUrlKey === srcUrlKey,
    );
    let dst = live.find(
      (c) =>
        (dstPhotoId && c.photoId === dstPhotoId) ||
        c.canonicalUrlKey === dstUrlKey,
    );
    if (!src || !dst) return false;

    await this.scrollAbsTopIntoViewport(page, src.box.top);
    live = await this.scanLiveAgodaGridCards(page);
    src = live.find(
      (c) =>
        (srcPhotoId && c.photoId === srcPhotoId) ||
        c.canonicalUrlKey === srcUrlKey,
    );
    dst = live.find(
      (c) =>
        (dstPhotoId && c.photoId === dstPhotoId) ||
        c.canonicalUrlKey === dstUrlKey,
    );
    if (!src || !dst) return false;

    const startX = src.box.centerX;
    const startY = src.box.centerY;

    // Bắt đầu giữ chuột & nhích nhẹ 8px để đánh thức React DnD Sensor (@dnd-kit / rbd)
    await page.mouse.move(startX, startY);
    await page.mouse.down();
    await this.interruptibleSleep(120);
    await page.mouse.move(startX + 6, startY + 4, { steps: 4 });
    await this.interruptibleSleep(80);

    // Nếu ô đích đang nằm ngoài vùng nhìn thấy -> cuộn mượt từng nấc trong lúc vẫn giữ chuột
    for (let s = 0; s < 18; s++) {
      this.checkStop();
      const info = await page
        .evaluate(
          ({ tPhotoId, tUrlKey }) => {
            const imgs = Array.from(
              document.querySelectorAll('img'),
            ) as HTMLImageElement[];
            for (const img of imgs) {
              const srcVal = img.currentSrc || img.src || '';
              let cKey = srcVal;
              try {
                const u = new URL(srcVal, 'https://portal.agoda.com');
                cKey = `${u.hostname.toLowerCase().replace(/^pix\d+\./, 'pix.').replace(/^q-xx\./, 'pix.')}${u.pathname}`.toLowerCase();
              } catch {
                cKey = srcVal.split(/[?#]/)[0].toLowerCase();
              }
              const cardTextMatch = cKey === tUrlKey;
              let idMatch = false;
              if (tPhotoId) {
                let p: Element | null = img;
                for (let k = 0; k < 5 && p; k++) {
                  if (
                    p.outerHTML?.slice(0, 400).includes(tPhotoId) ||
                    cKey.includes(tPhotoId)
                  ) {
                    idMatch = true;
                    break;
                  }
                  p = p.parentElement;
                }
              }
              if (cardTextMatch || idMatch) {
                const r = img.getBoundingClientRect();
                if (r.width >= 100 && r.height >= 75) {
                  const vh = window.innerHeight;
                  const visible = r.top >= 90 && r.bottom <= vh - 40;
                  return {
                    found: true,
                    visible,
                    rTop: r.top,
                    rBottom: r.bottom,
                    targetX: r.left + Math.max(24, r.width * 0.25),
                    targetY: r.top + r.height / 2,
                    vh,
                  };
                }
              }
            }
            return { found: false, visible: false, rTop: 0, rBottom: 0, targetX: 0, targetY: 0, vh: window.innerHeight };
          },
          { tPhotoId: dstPhotoId, tUrlKey: dstUrlKey },
        )
        .catch(() => ({
          found: false,
          visible: false,
          rTop: 0,
          rBottom: 0,
          targetX: 0,
          targetY: 0,
          vh: 720,
        }));

      if (info.found && info.visible) {
        await page.mouse.move(info.targetX, info.targetY, { steps: 20 });
        await this.interruptibleSleep(180);
        break;
      }

      const deltaY =
        dst.box.top < src.box.top ? -320 : info.found && info.rTop < 90 ? -320 : 320;
      await page
        .evaluate((dy) => window.scrollBy({ top: dy, behavior: 'instant' as ScrollBehavior }), deltaY)
        .catch(() => undefined);
      await page.mouse.move(
        startX + ((s % 2 === 0 ? 1 : -1) * 4),
        Math.min(info.vh - 80, Math.max(120, startY)),
        { steps: 3 },
      );
      await this.interruptibleSleep(110);
    }

    await page.mouse.up().catch(() => undefined);
    await this.interruptibleSleep(450);

    const afterPointer = await this.scanLiveAgodaGridCards(page);
    if (this.cardsOrderKey(afterPointer) !== beforeKey) {
      return true;
    }

    // Fallback: HTML5 DragEvent thuần với DataTransfer nếu trang không nhận pointer drag
    await this.scrollAbsTopIntoViewport(page, src.box.top);
    await page
      .evaluate(
        ({ sKey, dKey }) => {
          const findElByUrl = (key: string): HTMLElement | null => {
            const imgs = Array.from(
              document.querySelectorAll('img'),
            ) as HTMLImageElement[];
            for (const img of imgs) {
              const raw = img.currentSrc || img.src || '';
              let ck = raw;
              try {
                const u = new URL(raw, 'https://portal.agoda.com');
                ck = `${u.hostname.toLowerCase().replace(/^pix\d+\./, 'pix.').replace(/^q-xx\./, 'pix.')}${u.pathname}`.toLowerCase();
              } catch {
                ck = raw.split(/[?#]/)[0].toLowerCase();
              }
              if (ck !== key) continue;
              let cur: HTMLElement | null = img;
              for (let i = 0; i < 6 && cur; i++) {
                if (cur.getAttribute('draggable') === 'true') return cur;
                cur = cur.parentElement;
              }
              return img.parentElement || img;
            }
            return null;
          };

          const sEl = findElByUrl(sKey);
          const dEl = findElByUrl(dKey);
          if (!sEl || !dEl) return;

          const dt = new DataTransfer();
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
              clientX: dr.left + dr.width / 2,
              clientY: dr.top + dr.height / 2,
            }),
          );
          dEl.dispatchEvent(
            new DragEvent('dragover', {
              bubbles: true,
              cancelable: true,
              dataTransfer: dt,
              clientX: dr.left + dr.width / 2,
              clientY: dr.top + dr.height / 2,
            }),
          );
          dEl.dispatchEvent(
            new DragEvent('drop', {
              bubbles: true,
              cancelable: true,
              dataTransfer: dt,
              clientX: dr.left + dr.width / 2,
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
        { sKey: srcUrlKey, dKey: dstUrlKey },
      )
      .catch(() => undefined);

    await this.interruptibleSleep(450);
    const afterHtml5 = await this.scanLiveAgodaGridCards(page);
    return this.cardsOrderKey(afterHtml5) !== beforeKey;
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

    this.stopRequested = false;
    this.state.jobId = `agoda_apply_${Date.now()}`;
    this.state.status = 'applying';
    this.state.appliedCount = 0;
    this.state.totalApplySteps = orderedItems.length;
    this.state.applyMethod = 'none';
    this.state.photos = orderedItems.map((p, idx) => ({
      ...p,
      targetIndex: idx,
    }));
    this.state.startedAt = Date.now();
    this.state.completedAt = undefined;
    this.state.error = undefined;
    this.state.step =
      'Đang gắn lại tab Agoda Extranet trên Chrome Port 9222 để áp dụng thứ tự...';
    this.emitState();
    this.addLog(
      'info',
      `Bắt đầu sắp xếp ${orderedItems.length} ảnh lên Agoda Extranet (TUYỆT ĐỐI không bấm xóa ảnh)...`,
    );

    void this.runApplyOrder(dto, orderedItems);
    return this.getState();
  }

  private async runApplyOrder(
    dto: ApplyAgodaOrderDto,
    orderedItems: AgodaPhotoItem[],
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

      // Gắn Network Interceptor để phát hiện API Sắp xếp toàn trang (Tầng A)
      const capturedRequests: CapturedJsonRequest[] = [];
      const onRequest = (req: PwRequest) => {
        const method = req.method().toUpperCase();
        if (method !== 'PUT' && method !== 'POST' && method !== 'PATCH') {
          return;
        }
        const reqUrl = req.url();
        if (!this.isAgodaExtranetUrl(reqUrl)) return;
        // Bảo toàn an toàn: bỏ qua mọi endpoint có dấu hiệu xóa/remove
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
        let liveCards = await this.scanLiveAgodaGridCards(page);
        let usedApiReplay = false;
        let movedCount = 0;

        for (let targetIdx = 0; targetIdx < orderedItems.length; targetIdx++) {
          this.checkStop();
          const desired = orderedItems[targetIdx];
          liveCards = await this.scanLiveAgodaGridCards(page);

          const srcCard = this.findCardInLiveDom(liveCards, desired);
          const dstSlotCard = liveCards[targetIdx];

          if (!srcCard || !dstSlotCard) {
            this.state.appliedCount = targetIdx + 1;
            this.emitState();
            continue;
          }

          if (srcCard.currentIndex === targetIdx) {
            this.state.appliedCount = targetIdx + 1;
            this.state.step = `Đang kiểm tra vị trí ${targetIdx + 1}/${orderedItems.length} (đã đúng vị trí)...`;
            this.emitState();
            continue;
          }

          const tierLabel = AGODA_TIER_META[desired.tier]?.shortLabelVi || desired.tier;
          this.state.step = `🖱️ Đang xếp vị trí ${targetIdx + 1}/${orderedItems.length}: Đưa ảnh [${tierLabel}] về vị trí #${targetIdx + 1}...`;
          this.emitState();

          const moved = await this.smoothDragCard(
            page,
            srcCard.canonicalUrlKey,
            srcCard.photoId,
            dstSlotCard.canonicalUrlKey,
            dstSlotCard.photoId,
          );
          if (moved) movedCount += 1;

          // Kiểm tra Tầng A ngay sau bước kéo thả đầu tiên bắt được request
          if (movedCount === 1 && capturedRequests.length > 0) {
            await this.interruptibleSleep(1100);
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
                  `⚡ [Tầng A] Phát hiện API sắp xếp hàng loạt của Agoda (${cap.method} ${cap.url.split('?')[0]}) — Đang tái phát thứ tự toàn bộ ${targetIds.length} ảnh...`,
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
                  this.state.applyMethod = 'api_replay';
                  this.state.appliedCount = orderedItems.length;
                  this.state.step = `⚡ [Tầng A] Đã gửi API sắp xếp toàn bộ ${orderedItems.length} ảnh (HTTP ${replayRes.status})! Đang tải lại nhẹ để xác minh...`;
                  this.emitState();
                  await page
                    .reload({ waitUntil: 'domcontentloaded', timeout: 25000 })
                    .catch(() => undefined);
                  await this.interruptibleSleep(1500);
                  this.addLog(
                    'success',
                    `✅ [Tầng A • API Replay] Đã áp dụng toàn bộ thứ tự ${orderedItems.length} ảnh lên Agoda Extranet thành công!`,
                  );
                  break;
                }
              }
            }
          }

          if (usedApiReplay) break;

          this.state.applyMethod = 'drag_drop';
          this.state.appliedCount = targetIdx + 1;
          this.emitState();
          await this.interruptibleSleep(450);
        }

        page.off('request', onRequest);

        if (!usedApiReplay) {
          this.addLog(
            'success',
            `✅ [Tầng B • Smooth Pointer DnD] Hoàn tất sắp xếp tuần tự ${orderedItems.length} vị trí lên Agoda Extranet (${movedCount} thao tác dịch chuyển).`,
          );
        }

        this.state.status = 'completed';
        this.state.completedAt = Date.now();
        this.state.step = `✅ Đã hoàn tất sắp xếp ${orderedItems.length} ảnh lên Agoda Extranet!`;
        this.emitState();

        this.activityLog?.record({
          step: 'agoda-sorter',
          toolName: 'Sắp xếp ảnh Agoda',
          targetName:
            this.state.hotelTitle ||
            `Agoda #${this.state.propertyId || 'Extranet'}`,
          inputSummary: this.state.agodaUrl,
          statsText: `${orderedItems.length} ảnh (${
            usedApiReplay ? 'Tầng A: API Replay' : `Tầng B: Kéo thả (${movedCount} bước)`
          })`,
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
