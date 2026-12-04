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
import { Browser, CDPSession, chromium, Page } from 'playwright';
import sharp from 'sharp';
import { ActivityLogService } from '../activity-log/activity-log.service';
import { pLimit, runWithConcurrencyPool } from '../common/concurrency.util';
import { GeminiClientService } from '../image-tools/gemini-client.service';
import { AgodaSorterGateway } from './agoda-sorter.gateway';
import { AgodaSectionKind, AgodaSorterLogEntry } from './agoda-sorter.types';
import {
  buildSectionId,
  extractAgodaPhotoIdFromUrl,
  extractAgodaPropertyId,
  normalizeAgodaImageKey,
  parseSectionHeadingText,
} from './agoda-sorter.utils';
import {
  BeddingAuditPhotoItem,
  BeddingAuditState,
  ExportWrinkledDto,
  ExportWrinkledResponse,
  SelectWrinkledOnAgodaDto,
  SelectWrinkledOnAgodaResponse,
  StartBeddingAuditDto,
} from './bedding-auditor.types';
import {
  buildBeddingAuditPrompt,
  buildSecondPassVerificationPrompt,
  computeRoomSectionSummaries,
  decodeBeddingAuditBatchResponse,
  extractUniquePhotoKey,
  filterRoomSectionsOnly,
  pickBestUrlFromSrcset,
  sanitizeRoomFolderName,
  toAgodaLightThumbUrl,
  upgradeAgodaUrlToHighRes,
  upgradeAgodaUrlToMaxExportRes,
} from './bedding-auditor.utils';

const CHROME_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

interface ScannedDomCard {
  rawUrl: string;
  bestSrcsetUrl: string;
  canonicalUrlKey: string;
  photoId: string;
  boxTop: number;
  boxLeft: number;
}

interface ScannedDomSection {
  sectionId: string;
  sectionTitle: string;
  baseName: string;
  kind: AgodaSectionKind;
  domSectionIndex: number;
  containerTop: number;
  cards: ScannedDomCard[];
}

const EMPTY_BEDDING_STATE = (): BeddingAuditState => ({
  jobId: '',
  status: 'idle',
  agodaUrl: '',
  propertyId: '',
  hotelTitle: '',
  step: 'Sẵn sàng quét các Hạng phòng trên Agoda để kiểm tra độ phẳng ga giường.',
  totalRoomSections: 0,
  totalPhotos: 0,
  auditedPhotos: 0,
  progressPct: 0,
  failCount: 0,
  warnCount: 0,
  passCount: 0,
  notBedroomCount: 0,
  errorCount: 0,
  modelsUsed: [],
  roomSections: [],
  items: [],
  logs: [],
  startedAt: 0,
});

@Injectable()
export class BeddingAuditorService {
  private readonly logger = new Logger(BeddingAuditorService.name);

  private state: BeddingAuditState = EMPTY_BEDDING_STATE();
  private stopRequested = false;
  private activeAbortController: AbortController | null = null;

  constructor(
    private readonly gateway: AgodaSorterGateway,
    private readonly geminiClient: GeminiClientService,
    @Optional() private readonly activityLog?: ActivityLogService,
  ) {
    this.gateway.registerBeddingAuditProvider(() => this.getState());
  }

  getState(): BeddingAuditState {
    return {
      ...this.state,
      modelsUsed: [...this.state.modelsUsed],
      roomSections: this.state.roomSections.map((s) => ({ ...s })),
      items: this.state.items.map((it) => ({
        ...it,
        zones: [...it.zones],
      })),
      logs: [...this.state.logs],
    };
  }

  private emitState(): void {
    this.gateway.emitBeddingState(this.getState());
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
    this.state.logs = [...this.state.logs.slice(-249), entry];
    this.gateway.emitBeddingLog(entry);
  }

  private assertNotBusy(): void {
    if (
      this.state.status === 'scanning' ||
      this.state.status === 'auditing' ||
      this.state.status === 'selecting' ||
      this.state.status === 'exporting'
    ) {
      throw new BadRequestException(
        'Đang có tiến trình Kiểm tra Ga Giường chạy. Vui lòng đợi hoặc bấm Dừng.',
      );
    }
  }

  private checkStop(): void {
    if (this.stopRequested) {
      throw new Error('__STOPPED__');
    }
  }

  private async interruptibleSleep(ms: number): Promise<void> {
    if (ms <= 0) return;
    const step = 100;
    let waited = 0;
    while (waited < ms) {
      this.checkStop();
      await new Promise((r) => setTimeout(r, Math.min(step, ms - waited)));
      waited += step;
    }
  }

  stopCurrentJob(): BeddingAuditState {
    this.stopRequested = true;
    this.activeAbortController?.abort();
    if (
      this.state.status === 'scanning' ||
      this.state.status === 'auditing' ||
      this.state.status === 'selecting' ||
      this.state.status === 'exporting'
    ) {
      this.state.status = 'stopped';
      this.state.completedAt = Date.now();
      this.state.elapsedMs =
        this.state.startedAt > 0
          ? this.state.completedAt - this.state.startedAt
          : undefined;
      this.state.step = 'Đã dừng tiến trình Kiểm tra Ga Giường theo yêu cầu.';
      this.addLog('warn', '⏹️ Người dùng đã yêu cầu dừng Kiểm tra Ga Giường.');
      this.emitState();
    }
    return this.getState();
  }

  private normalizeCdpUrl(raw?: string): string {
    const clean = (raw || '').trim();
    return clean || 'http://127.0.0.1:9222';
  }

  private isAgodaExtranetUrl(url: string): boolean {
    const low = (url || '').toLowerCase();
    return low.includes('portal.agoda.com') || low.includes('ycs.agoda.com');
  }

  private isAgodaPhotosUrl(url: string): boolean {
    const low = (url || '').toLowerCase();
    return this.isAgodaExtranetUrl(low) && low.includes('/setting/photos');
  }

  private async applyAgodaCdpBoost(page: Page): Promise<CDPSession | null> {
    try {
      await page
        .evaluate(() => {
          if (document.body) document.body.style.zoom = '';
          if (document.documentElement) {
            document.documentElement.style.zoom = '';
          }
        })
        .catch(() => undefined);

      const cdp = await page.context().newCDPSession(page);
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
      return cdp;
    } catch {
      return null;
    }
  }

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

    if (desiredPropId) {
      chosenPage = pages.find(
        (p) =>
          !p.isClosed() &&
          this.isAgodaExtranetUrl(p.url()) &&
          extractAgodaPropertyId(p.url()) === desiredPropId,
      );
    }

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

    if (!chosenPage) {
      chosenPage =
        pages.find((p) => !p.isClosed() && this.isAgodaPhotosUrl(p.url())) ||
        pages.find((p) => !p.isClosed() && this.isAgodaExtranetUrl(p.url()));
    }

    const waitRendered = async (page: Page, targetPropId: string) => {
      const deadline = Date.now() + 7000;
      while (Date.now() < deadline) {
        this.checkStop();
        if (page.isClosed()) return;
        if (await this.isAgodaLoginRequired(page)) return;
        const curPropId = extractAgodaPropertyId(page.url());
        const propOk = !targetPropId || curPropId === targetPropId;
        const hasImgs = await page
          .evaluate(() =>
            Array.from(document.querySelectorAll('img')).some((im) => {
              const r = im.getBoundingClientRect();
              return r.width >= 70 && r.height >= 50;
            }),
          )
          .catch(() => false);
        if (propOk && hasImgs) return;
        await this.interruptibleSleep(180);
      }
    };

    let cdpSession: CDPSession | null = null;
    if (!chosenPage) {
      if (!desiredUrl || !this.isAgodaExtranetUrl(desiredUrl)) {
        await browser.close().catch(() => undefined);
        throw new BadRequestException(
          'Chưa thấy tab portal.agoda.com nào trên Chrome Port 9222. Vui lòng nhập link trang ảnh Agoda để tự mở tab mới.',
        );
      }
      chosenPage = await context.newPage();
      cdpSession = await this.applyAgodaCdpBoost(chosenPage);
      await chosenPage.bringToFront().catch(() => undefined);
      await chosenPage.goto(desiredUrl, {
        waitUntil: 'domcontentloaded',
        timeout: 25000,
      });
      await waitRendered(chosenPage, desiredPropId);
    } else {
      cdpSession = await this.applyAgodaCdpBoost(chosenPage);
      const curProp = extractAgodaPropertyId(chosenPage.url());
      const curClean = chosenPage.url().replace(/\/+$/, '');
      const desClean = desiredUrl.replace(/\/+$/, '');
      const needGoto = Boolean(
        desiredUrl &&
          this.isAgodaExtranetUrl(desiredUrl) &&
          ((desiredPropId && curProp !== desiredPropId) ||
            (!desiredPropId && curClean !== desClean)),
      );
      await chosenPage.bringToFront().catch(() => undefined);
      if (needGoto) {
        this.addLog(
          'info',
          `🔄 Điều hướng sang Khách sạn #${desiredPropId || 'mới'}: ${desiredUrl}...`,
        );
        await chosenPage.goto(desiredUrl, {
          waitUntil: 'domcontentloaded',
          timeout: 25000,
        });
        await waitRendered(chosenPage, desiredPropId);
      } else {
        await waitRendered(chosenPage, desiredPropId);
      }
    }

    await chosenPage.bringToFront().catch(() => undefined);
    await this.interruptibleSleep(180);
    return { browser, page: chosenPage, cdpSession };
  }

  private async isAgodaLoginRequired(page: Page): Promise<boolean> {
    const url = page.url().toLowerCase();
    if (/signin|login|auth|sso|account\/login/i.test(url)) return true;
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
        const txt = (document.body?.innerText || '').trim();
        return (
          imgs.length === 0 &&
          /sign in|log in|đăng nhập|forgot password|quên mật khẩu/i.test(txt)
        );
      })
      .catch(() => false);
  }

  private async ensureAllPhotosTabActive(page: Page): Promise<string> {
    const title = await page
      .evaluate(() => {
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
            if (!selected) el.click();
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

    await this.interruptibleSleep(600);
    return title || 'Agoda Property';
  }

  /**
   * Captures the current live DOM photo grids across the Agoda Extranet page,
   * preserving `srcset` so we can upgrade URLs to `1024x768`.
   */
  private async snapshotDomSectionsForAudit(
    page: Page,
  ): Promise<ScannedDomSection[]> {
    const rawSections = await page.evaluate(() => {
      const minW = 90;
      const minH = 65;
      const maxW = 700;
      const maxH = 600;
      const rowBand = 40;

      const readImgUrls = (
        img: HTMLImageElement,
      ): { primary: string; srcset: string } => {
        const srcset = (
          img.getAttribute('srcset') ||
          img.getAttribute('data-srcset') ||
          ''
        ).trim();
        const candidates = [
          img.currentSrc,
          img.src,
          img.getAttribute('data-src'),
          img.getAttribute('data-original'),
          img.getAttribute('data-lazy-src'),
        ];
        for (const c of candidates) {
          const clean = (c || '').trim();
          if (clean && !clean.startsWith('data:')) {
            return { primary: clean, srcset };
          }
        }
        return { primary: '', srcset };
      };

      const extractPhotoIdFromFiber = (startEl: Element | null): string => {
        const seen = new Set<unknown>();
        const idKeys = [
          'photoId',
          'hotelPhotoId',
          'imageId',
          'mediaId',
          'pictureId',
          'id',
        ];
        const searchObj = (obj: unknown, depth: number): string => {
          if (!obj || typeof obj !== 'object' || depth > 4) return '';
          if (seen.has(obj)) return '';
          seen.add(obj);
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
          for (const nk of ['photo', 'image', 'item', 'data', 'media', 'card']) {
            if (rec[nk] && typeof rec[nk] === 'object') {
              const found = searchObj(rec[nk], depth + 1);
              if (found) return found;
            }
          }
          return '';
        };
        let el: Element | null = startEl;
        for (let up = 0; up < 6 && el; up++) {
          for (const k of Object.keys(el)) {
            if (
              k.startsWith('__reactFiber$') ||
              k.startsWith('__reactProps$') ||
              k.startsWith('__reactInternalInstance$')
            ) {
              const fp = (el as unknown as Record<string, unknown>)[k] as
                | Record<string, unknown>
                | undefined;
              if (!fp || typeof fp !== 'object') continue;
              if ('memoizedProps' in fp) {
                let f: Record<string, unknown> | null = fp;
                for (let u = 0; u < 4 && f; u++) {
                  const found = searchObj(f.memoizedProps, 0);
                  if (found) return found;
                  f = (f.return as Record<string, unknown> | null) || null;
                }
              } else {
                const found = searchObj(fp, 0);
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
          for (const attr of [
            'data-photo-id',
            'data-image-id',
            'data-rbd-draggable-id',
            'data-dnd-id',
            'data-id',
            'data-testid',
            'id',
          ]) {
            const val = (cur.getAttribute(attr) || '').trim();
            if (!val) continue;
            const m = val.match(/(\d{4,})/);
            if (m?.[1]) return m[1];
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
      const validImgs: Array<{
        img: HTMLImageElement;
        rect: DOMRect;
        primary: string;
        srcset: string;
      }> = [];

      for (const img of allImgs) {
        if (img.closest('header, nav, footer, .navbar, [role="dialog"]')) {
          continue;
        }
        const { primary, srcset } = readImgUrls(img);
        if (!primary && !srcset) continue;
        const probe = primary || srcset;
        if (/(logo|avatar|icon|sprite|flag|\.svg($|\?))/i.test(probe)) continue;
        const ir = img.getBoundingClientRect();
        if (ir.width < minW || ir.height < minH) continue;
        if (ir.width > maxW || ir.height > maxH) continue;
        validImgs.push({ img, rect: ir, primary, srcset });
      }

      const ancestorCount = new Map<HTMLElement, number>();
      for (const entry of validImgs) {
        let p = entry.img.parentElement;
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
        const evaluateNode = (node: Element | null) => {
          if (!node) return;
          const inspectEl = (el: Element) => {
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
            const isTag =
              /^H[1-5]$/.test(el.tagName) || el.getAttribute('role') === 'heading';
            if (!hasCount && !hasKeyword && !isTag) return;
            let score = 0;
            if (hasCount) score += 100;
            if (hasKeyword) score += 40;
            if (isTag) score += 25;
            score -= Math.max(0, gridTop - absBottom) * 0.1;
            candidates.push({ text: raw, bottom: absBottom, score });
          };
          inspectEl(node);
          Array.from(
            node.querySelectorAll(
              'h1, h2, h3, h4, h5, [role="heading"], p, span, div',
            ),
          )
            .slice(0, 10)
            .forEach(inspectEl);
        };
        let cur: Element | null = gridEl;
        for (let up = 0; up < 4 && cur; up++) {
          let sib: Element | null = cur.previousElementSibling;
          for (let s = 0; s < 4 && sib; s++) {
            evaluateNode(sib);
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
            rawUrl: string;
            srcset: string;
            canonicalUrlKey: string;
            photoId: string;
            boxTop: number;
            boxLeft: number;
          }>;
          seenKeys: Set<string>;
        }
      >();

      for (const { img, rect: ir, primary, srcset } of validImgs) {
        const { gridContainer, cardRoot } = findGridAndCard(img, ir);
        const cr = cardRoot.getBoundingClientRect();
        const absTop = cr.top + window.scrollY;
        const absLeft = cr.left + window.scrollX;
        const rawUrl = primary || srcset.split(',')[0]?.trim().split(/\s+/)[0] || '';
        if (!rawUrl) continue;

        let canonicalUrlKey = rawUrl;
        try {
          const u = new URL(rawUrl, 'https://portal.agoda.com');
          canonicalUrlKey = `${u.hostname.toLowerCase().replace(/^pix\d+\./, 'pix.').replace(/^q-xx\./, 'pix.')}${u.pathname}`.toLowerCase();
        } catch {
          canonicalUrlKey = rawUrl.split(/[?#]/)[0].toLowerCase();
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
          extractPhotoIdFromDomOrUrl(cardRoot, rawUrl);

        group.cards.push({
          rawUrl,
          srcset,
          canonicalUrlKey,
          photoId,
          boxTop: absTop,
          boxLeft: absLeft,
        });
      }

      const sorted = Array.from(groupMap.values())
        .filter((g) => g.cards.length > 0)
        .sort((a, b) => a.containerTop - b.containerTop);

      return sorted.map((g, gIdx) => {
        g.cards.sort((a, b) =>
          Math.abs(a.boxTop - b.boxTop) < rowBand
            ? a.boxLeft - b.boxLeft
            : a.boxTop - b.boxTop,
        );
        return {
          domSectionIndex: gIdx,
          containerTop: g.containerTop,
          headingText: g.headingText,
          cards: g.cards,
        };
      });
    });

    const parsed: ScannedDomSection[] = rawSections.map((raw) => {
      const heading = parseSectionHeadingText(
        raw.headingText,
        raw.domSectionIndex,
      );
      return {
        sectionId: buildSectionId(
          heading.kind,
          raw.domSectionIndex,
          heading.baseName,
        ),
        sectionTitle: heading.sectionTitle,
        baseName: heading.baseName,
        kind: heading.kind,
        domSectionIndex: raw.domSectionIndex,
        containerTop: raw.containerTop,
        cards: raw.cards.map((c) => ({
          rawUrl: c.rawUrl,
          bestSrcsetUrl: pickBestUrlFromSrcset(c.srcset),
          canonicalUrlKey: c.canonicalUrlKey,
          photoId: c.photoId || extractAgodaPhotoIdFromUrl(c.rawUrl),
          boxTop: c.boxTop,
          boxLeft: c.boxLeft,
        })),
      };
    });

    if (parsed.length > 0 && !parsed.some((s) => s.kind === 'property')) {
      parsed[0].kind = 'property';
      parsed[0].sectionId = 'property_main';
    }

    return parsed;
  }

  /**
   * Smoothly scrolls through the entire Agoda Extranet page to hydrate all lazy-loaded
   * room sections below `Ảnh cơ sở lưu trú`, collecting every room photo cleanly.
   */
  async scanRoomSectionsForAudit(page: Page): Promise<{
    roomSections: ScannedDomSection[];
    items: BeddingAuditPhotoItem[];
  }> {
    await page.evaluate(() => window.scrollTo(0, 0)).catch(() => undefined);
    await this.interruptibleSleep(180);

    const mergedSections = new Map<
      string,
      {
        meta: ScannedDomSection;
        cardMap: Map<string, ScannedDomCard>;
      }
    >();

    const mergeSnapshot = (snapshot: ScannedDomSection[]) => {
      for (const sec of snapshot) {
        const key = `${sec.domSectionIndex}::${sec.sectionTitle.toLowerCase()}`;
        let bucket = mergedSections.get(key);
        if (!bucket) {
          bucket = {
            meta: { ...sec, cards: [] },
            cardMap: new Map<string, ScannedDomCard>(),
          };
          mergedSections.set(key, bucket);
        }
        for (const c of sec.cards) {
          const cardKey =
            c.photoId ||
            `${c.canonicalUrlKey}_${Math.round(c.boxLeft / 25)}_${Math.round(c.boxTop / 25)}`;
          const prev = bucket.cardMap.get(cardKey);
          if (!prev || (!prev.bestSrcsetUrl && c.bestSrcsetUrl)) {
            bucket.cardMap.set(cardKey, c);
          }
        }
      }
    };

    let prevTotalCards = 0;
    let unchangedAtBottomTicks = 0;
    const scanDeadline = Date.now() + 45_000;

    for (let tick = 0; tick < 45; tick++) {
      this.checkStop();
      if (Date.now() > scanDeadline) break;

      const snap = await this.snapshotDomSectionsForAudit(page);
      mergeSnapshot(snap);

      let totalCardsNow = 0;
      for (const b of mergedSections.values()) totalCardsNow += b.cardMap.size;

      const scrollState = await page
        .evaluate(() => {
          const docH = Math.max(
            document.documentElement.scrollHeight,
            document.body?.scrollHeight || 0,
          );
          const vh = window.innerHeight || 760;
          const atBottom = window.scrollY + vh >= docH - 40;
          if (!atBottom) {
            window.scrollBy({
              top: Math.max(420, Math.round(vh * 0.78)),
              behavior: 'instant' as ScrollBehavior,
            });
          }
          return { atBottom };
        })
        .catch(() => ({ atBottom: true }));

      if (scrollState.atBottom) {
        if (totalCardsNow === prevTotalCards) {
          unchangedAtBottomTicks += 1;
          if (unchangedAtBottomTicks >= 2) break;
        } else {
          unchangedAtBottomTicks = 0;
        }
      }
      prevTotalCards = totalCardsNow;

      await this.interruptibleSleep(160);
      if (tick > 0 && tick % 15 === 0) {
        await this.interruptibleSleep(120);
      }
    }

    await page.evaluate(() => window.scrollTo(0, 0)).catch(() => undefined);

    const allMerged: ScannedDomSection[] = Array.from(mergedSections.values())
      .map((b) => {
        const sortedCards = Array.from(b.cardMap.values()).sort((a, c) =>
          Math.abs(a.boxTop - c.boxTop) < 40
            ? a.boxLeft - c.boxLeft
            : a.boxTop - c.boxTop,
        );
        return {
          ...b.meta,
          cards: sortedCards,
        };
      })
      .sort((a, b) => a.containerTop - b.containerTop);

    const roomSections = filterRoomSectionsOnly(allMerged);

    const items: BeddingAuditPhotoItem[] = [];
    for (const sec of roomSections) {
      sec.cards.forEach((card, idx) => {
        const indexInRoom = idx + 1;
        const pid = card.photoId || extractAgodaPhotoIdFromUrl(card.rawUrl);
        const cKey =
          card.canonicalUrlKey || normalizeAgodaImageKey(card.rawUrl);
        const bestCandidate = card.bestSrcsetUrl || card.rawUrl;
        const id =
          pid || `${sec.sectionId}_${indexInRoom}_${cKey.slice(-24)}`;

        items.push({
          id,
          uniquePhotoKey: extractUniquePhotoKey(bestCandidate),
          photoId: pid,
          canonicalUrlKey: cKey,
          roomSectionId: sec.sectionId,
          roomSectionTitle: sec.sectionTitle,
          roomBaseName: sec.baseName,
          domSectionIndex: sec.domSectionIndex,
          indexInRoom,
          thumbUrl: toAgodaLightThumbUrl(card.rawUrl),
          highResUrl: upgradeAgodaUrlToHighRes(bestCandidate, '1024x768'),
          rawUrl: card.rawUrl,
          hasBed: true,
          status: 'error',
          severityLevel: -1,
          flatnessScore: 100,
          zones: [],
          issueVi: 'Đang chờ kiểm tra...',
        });
      });
    }

    return { roomSections, items };
  }

  private recomputeSummaryMetrics(): void {
    let failCount = 0;
    let warnCount = 0;
    let passCount = 0;
    let notBedroomCount = 0;
    let errorCount = 0;

    for (const it of this.state.items) {
      if (it.status === 'fail_wrinkled') failCount += 1;
      else if (it.status === 'warn_wavy') warnCount += 1;
      else if (it.status === 'pass_flat') passCount += 1;
      else if (it.status === 'not_bedroom') notBedroomCount += 1;
      else errorCount += 1;
    }

    this.state.failCount = failCount;
    this.state.warnCount = warnCount;
    this.state.passCount = passCount;
    this.state.notBedroomCount = notBedroomCount;
    this.state.errorCount = errorCount;
    this.state.roomSections = computeRoomSectionSummaries(this.state.items);
  }

  /**
   * Downloads high-res CDN image (concurrency <= 5), normalizes to max 960px long edge
   * at quality 84 (NEVER shrunk to 320px), and returns a clean JPEG buffer.
   */
  private async downloadAndNormalizeHighResJpeg(
    item: BeddingAuditPhotoItem,
    signal: AbortSignal,
    maxEdge = 960,
  ): Promise<Buffer | null> {
    const urls = Array.from(
      new Set([item.highResUrl, item.rawUrl].filter(Boolean)),
    );
    let rawBuf: Buffer | null = null;

    for (const u of urls) {
      if (this.stopRequested || signal.aborted) return null;
      try {
        const resp = await axios.get<ArrayBuffer>(u, {
          responseType: 'arraybuffer',
          timeout: 12000,
          signal,
          headers: {
            'User-Agent': CHROME_UA,
            Referer: 'https://portal.agoda.com/',
          },
        });
        const buf = Buffer.from(resp.data);
        if (buf.length > 0) {
          rawBuf = buf;
          break;
        }
      } catch {
        rawBuf = null;
      }
    }

    if (!rawBuf) return null;

    try {
      return await sharp(rawBuf)
        .rotate()
        .resize(maxEdge, maxEdge, { fit: 'inside', withoutEnlargement: true })
        .jpeg({ quality: maxEdge >= 1024 ? 88 : 84 })
        .toBuffer();
    } catch {
      return null;
    }
  }

  /**
   * Audits every room photo in batches of 4 images/request with global download concurrency 5.
   */
  private async auditBeddingFlatness(
    apiKey: string,
    signal: AbortSignal,
  ): Promise<void> {
    const items = this.state.items;
    if (items.length === 0) return;

    const BATCH_SIZE = 4;
    const batches: Array<{ batchIndex: number; indices: number[] }> = [];
    for (let start = 0; start < items.length; start += BATCH_SIZE) {
      const indices: number[] = [];
      for (let i = start; i < Math.min(items.length, start + BATCH_SIZE); i++) {
        indices.push(i);
      }
      batches.push({ batchIndex: batches.length, indices });
    }

    const downloadLimit = pLimit(5);
    const modelSet = new Set<string>(this.state.modelsUsed);
    const totalBatches = batches.length;
    let donePhotos = 0;
    let doneBatches = 0;

    await runWithConcurrencyPool(batches, 2, async (batch) => {
      this.checkStop();

      // Fetch up to 4 images for this batch bounded globally at concurrency 5
      const preparedImages = await Promise.all(
        batch.indices.map((globalIdx) =>
          downloadLimit(() =>
            this.downloadAndNormalizeHighResJpeg(items[globalIdx], signal),
          ),
        ),
      );

      this.checkStop();

      const validEntries: Array<{
        localIdx: number;
        globalIdx: number;
        buffer: Buffer;
        roomTitle: string;
        indexInRoom: number;
      }> = [];

      batch.indices.forEach((globalIdx, posInBatch) => {
        const buf = preparedImages[posInBatch];
        if (buf && buf.length > 0) {
          validEntries.push({
            localIdx: validEntries.length,
            globalIdx,
            buffer: buf,
            roomTitle: items[globalIdx].roomBaseName,
            indexInRoom: items[globalIdx].indexInRoom,
          });
        } else {
          items[globalIdx].status = 'error';
          items[globalIdx].severityLevel = -1;
          items[globalIdx].issueVi = 'Không tải được ảnh HD từ CDN';
        }
      });

      if (validEntries.length > 0) {
        const parts: unknown[] = [];
        for (const entry of validEntries) {
          parts.push({
            text: `Ảnh idx ${entry.localIdx} — Hạng phòng "${entry.roomTitle}" • Ảnh #${entry.indexInRoom}:`,
          });
          parts.push({
            inlineData: {
              mimeType: 'image/jpeg',
              data: entry.buffer.toString('base64'),
            },
          });
        }
        parts.push({
          text: buildBeddingAuditPrompt(
            validEntries.map((e) => ({
              idx: e.localIdx,
              roomTitle: e.roomTitle,
              indexInRoom: e.indexInRoom,
            })),
          ),
        });

        // Release image buffers right after constructing base64 payload
        validEntries.forEach((e) => {
          (e as { buffer: Buffer | null }).buffer = null;
        });

        try {
          const resp = await this.geminiClient.generateJsonContent(parts, {
            apiKey,
            timeoutMs: 25_000,
            circuitBreakerCooldownMs: 10 * 60_000,
            maxAttempts: 8,
            temperature: 0,
            maxOutputTokens: 1400,
            disableThinking: true,
            signal,
            onCongestion: ({ model, status, reason }) => {
              this.addLog(
                'warn',
                `🔌 [Bedding Batch ${batch.batchIndex + 1}/${totalBatches}] Model ${model} (${status ?? reason}) → chuyển model khỏe...`,
              );
            },
          });

          const modelLabel = resp.shortLabel || resp.model;
          modelSet.add(modelLabel);

          const decoded = decodeBeddingAuditBatchResponse(
            resp.json,
            validEntries.length,
          );

          for (const entry of validEntries) {
            const target = items[entry.globalIdx];
            const ai = decoded.get(entry.localIdx);
            if (!ai) {
              target.status = 'error';
              target.severityLevel = -1;
              target.issueVi = 'AI không trả về kết quả cho ảnh này';
              target.modelUsed = modelLabel;
            } else {
              target.hasBed = ai.hasBed;
              target.status = ai.status;
              target.severityLevel = ai.severityLevel;
              target.flatnessScore = ai.flatnessScore;
              target.zones = ai.zones;
              target.issueVi = ai.issueVi;
              target.modelUsed = modelLabel;
            }
          }
        } catch (err) {
          if (this.stopRequested) throw new Error('__STOPPED__');
          const msg = err instanceof Error ? err.message : String(err);
          this.addLog(
            'warn',
            `⚠️ [Bedding Batch ${batch.batchIndex + 1}/${totalBatches}] lỗi Gemini: ${msg}`,
          );
          for (const entry of validEntries) {
            items[entry.globalIdx].status = 'error';
            items[entry.globalIdx].severityLevel = -1;
            items[entry.globalIdx].issueVi = 'Lỗi gọi AI kiểm tra ảnh này';
          }
        }
      }

      doneBatches += 1;
      donePhotos = Math.min(items.length, donePhotos + batch.indices.length);
      this.state.auditedPhotos = donePhotos;
      this.state.progressPct = Math.min(
        98,
        15 + Math.round((donePhotos / items.length) * 83),
      );
      this.state.modelsUsed = Array.from(modelSet);
      this.recomputeSummaryMetrics();
      this.state.step = `🛏️ Đã soi ${donePhotos}/${items.length} ảnh phòng (Lô ${doneBatches}/${totalBatches} • Nhăn rõ: ${this.state.failCount} | Gợn sóng: ${this.state.warnCount})...`;
      this.emitState();
    });

    await this.verifySuspiciousBeddingWithSecondPass(apiKey, signal);
  }

  private async verifySuspiciousBeddingWithSecondPass(
    apiKey: string,
    signal: AbortSignal,
  ): Promise<void> {
    const suspicious = this.state.items.filter(
      (item) =>
        item.status === 'fail_wrinkled' || item.status === 'warn_wavy',
    );
    if (suspicious.length === 0 || this.stopRequested) return;

    this.addLog(
      'info',
      `🔎 Vòng 2: kiểm tra lại ${suspicious.length} ảnh nghi ngờ ở độ phân giải 1024px để loại bỏ báo lỗi giả.`,
    );
    const modelSet = new Set<string>(this.state.modelsUsed);
    const downloadLimit = pLimit(5);
    const batchSize = 4;

    for (let start = 0; start < suspicious.length; start += batchSize) {
      this.checkStop();
      const batch = suspicious.slice(start, start + batchSize);
      const buffers = await Promise.all(
        batch.map((item) =>
          downloadLimit(() =>
            this.downloadAndNormalizeHighResJpeg(item, signal, 1024),
          ),
        ),
      );

      const validEntries: Array<{
        localIdx: number;
        item: BeddingAuditPhotoItem;
        buffer: Buffer;
      }> = [];
      buffers.forEach((buffer, idx) => {
        if (buffer) validEntries.push({ localIdx: idx, item: batch[idx], buffer });
      });
      if (validEntries.length === 0) continue;

      const parts: unknown[] = [];
      for (const entry of validEntries) {
        parts.push({
          text: `Ảnh idx ${entry.localIdx} — Hạng phòng "${entry.item.roomBaseName}" • Ảnh #${entry.item.indexInRoom}:`,
        });
        parts.push({
          inlineData: {
            mimeType: 'image/jpeg',
            data: entry.buffer.toString('base64'),
          },
        });
      }
      parts.push({
        text: buildSecondPassVerificationPrompt(
          validEntries.map((entry) => ({
            idx: entry.localIdx,
            roomTitle: entry.item.roomBaseName,
            indexInRoom: entry.item.indexInRoom,
            pass1Status: entry.item.status,
            pass1Score: entry.item.flatnessScore,
            pass1IssueVi: entry.item.issueVi,
          })),
        ),
      });

      try {
        const resp = await this.geminiClient.generateJsonContent(parts, {
          apiKey,
          timeoutMs: 30_000,
          circuitBreakerCooldownMs: 10 * 60_000,
          maxAttempts: 8,
          temperature: 0,
          maxOutputTokens: 1400,
          disableThinking: true,
          preferTier: 2,
          signal,
        });
        const modelLabel = resp.shortLabel || resp.model;
        modelSet.add(modelLabel);
        const decoded = decodeBeddingAuditBatchResponse(
          resp.json,
          validEntries.length,
        );
        for (const entry of validEntries) {
          const ai = decoded.get(entry.localIdx);
          if (!ai) continue;
          entry.item.hasBed = ai.hasBed;
          entry.item.status = ai.status;
          entry.item.severityLevel = ai.severityLevel;
          entry.item.flatnessScore = ai.flatnessScore;
          entry.item.zones = ai.zones;
          entry.item.issueVi = ai.issueVi;
          entry.item.modelUsed = modelLabel;
          entry.item.verifiedSecondPass = true;
        }
        this.recomputeSummaryMetrics();
        this.emitState();
      } catch (err) {
        if (this.stopRequested) throw new Error('__STOPPED__');
        const msg = err instanceof Error ? err.message : String(err);
        this.addLog('warn', `⚠️ Vòng 2 kiểm tra lô nghi ngờ thất bại: ${msg}`);
      }
    }

    this.state.modelsUsed = Array.from(modelSet);
  }

  async startBeddingAuditScan(
    dto: StartBeddingAuditDto,
  ): Promise<BeddingAuditState> {
    this.assertNotBusy();

    const apiKey = this.geminiClient.resolveEffectiveKey(dto?.geminiApiKey);
    if (!apiKey) {
      throw new BadRequestException(
        'Chưa cấu hình GEMINI_API_KEY trong backend/.env và chưa nhập API Key tùy chỉnh.',
      );
    }

    this.stopRequested = false;
    this.activeAbortController = new AbortController();

    const cleanUrl = (dto?.agodaUrl || '').trim();
    const initialPropId = extractAgodaPropertyId(cleanUrl);

    this.state = {
      ...EMPTY_BEDDING_STATE(),
      jobId: `bed_audit_${Date.now()}`,
      status: 'scanning',
      agodaUrl: cleanUrl,
      propertyId: initialPropId,
      step: '🔌 Đang kết nối Chrome Port 9222 và quét toàn bộ các Hạng phòng bên dưới...',
      progressPct: 4,
      startedAt: Date.now(),
    };
    this.addLog(
      'info',
      `🛏️ Bắt đầu Kiểm tra Ga Giường Nhăn${initialPropId ? ` cho KS #${initialPropId}` : ''}...`,
    );
    this.emitState();

    void this.runBeddingAuditScan(dto || {}, apiKey);
    return this.getState();
  }

  private async runBeddingAuditScan(
    dto: StartBeddingAuditDto,
    apiKey: string,
  ): Promise<void> {
    let session: {
      browser: Browser;
      page: Page;
      cdpSession: CDPSession | null;
    } | null = null;

    try {
      session = await this.connectOrOpenAgodaPage({
        cdpUrl: dto.cdpUrl,
        agodaUrl: dto.agodaUrl,
        targetTabId: dto.targetTabId,
      });

      this.state.agodaUrl = session.page.url() || this.state.agodaUrl;
      this.state.propertyId =
        extractAgodaPropertyId(this.state.agodaUrl) || this.state.propertyId;

      if (await this.isAgodaLoginRequired(session.page)) {
        this.state.status = 'login_required';
        this.state.step =
          'Vui lòng đăng nhập portal.agoda.com trên Chrome rồi bấm Quét lại.';
        this.addLog('warn', '🔐 Trang Agoda yêu cầu đăng nhập.');
        this.emitState();
        return;
      }

      const hotelTitle = await this.ensureAllPhotosTabActive(session.page);
      this.state.hotelTitle = hotelTitle;
      this.state.progressPct = 10;
      this.state.step =
        '📜 Đang cuộn toàn trang nạp tất cả khối Hạng phòng (bỏ qua Ảnh cơ sở lưu trú)...';
      this.emitState();

      const { roomSections, items } = await this.scanRoomSectionsForAudit(
        session.page,
      );

      await session.cdpSession?.detach().catch(() => undefined);
      await session.browser.close().catch(() => undefined);
      session = null;

      this.checkStop();

      this.state.totalRoomSections = roomSections.length;
      this.state.totalPhotos = items.length;
      this.state.items = items;
      this.state.roomSections = computeRoomSectionSummaries(items);

      if (items.length === 0) {
        this.state.status = 'ready';
        this.state.progressPct = 100;
        this.state.completedAt = Date.now();
        this.state.elapsedMs = this.state.completedAt - this.state.startedAt;
        this.state.step =
          'Không tìm thấy khung Hạng phòng nào bên dưới phần Ảnh cơ sở lưu trú.';
        this.addLog(
          'warn',
          '⚠️ Không phát hiện ảnh trong các Hạng phòng trên trang Agoda này.',
        );
        this.emitState();
        return;
      }

      this.state.status = 'auditing';
      this.state.progressPct = 15;
      this.state.step = `🔬 Đã gom ${items.length} ảnh từ ${roomSections.length} hạng phòng. Đang tải nét cao (960px) & soi ga giường...`;
      this.addLog(
        'info',
        `📸 Thu thập được ${items.length} ảnh thuộc ${roomSections.length} Hạng phòng (đã bỏ qua Ảnh cơ sở lưu trú). Bắt đầu soi nếp nhăn HD...`,
      );
      this.emitState();

      const signal =
        this.activeAbortController?.signal ?? new AbortController().signal;
      await this.auditBeddingFlatness(apiKey, signal);

      this.checkStop();

      this.recomputeSummaryMetrics();
      this.state.status = 'ready';
      this.state.progressPct = 100;
      this.state.completedAt = Date.now();
      this.state.elapsedMs = this.state.completedAt - this.state.startedAt;
      const elapsedSec = (this.state.elapsedMs / 1000).toFixed(1);

      this.state.step = `✅ Hoàn tất trong ${elapsedSec}s! Nhăn rõ: ${this.state.failCount} | Gợn sóng: ${this.state.warnCount} | Đạt chuẩn phẳng: ${this.state.passCount} (Khác: ${this.state.notBedroomCount}).`;
      this.addLog('success', this.state.step);

      this.activityLog?.record({
        step: 'agoda-sorter',
        toolName: 'Kiểm tra Ga Giường Agoda',
        targetName:
          this.state.hotelTitle ||
          `Agoda #${this.state.propertyId || 'Extranet'}`,
        inputSummary: `${roomSections.length} hạng phòng • ${items.length} ảnh`,
        statsText: `Nhăn rõ: ${this.state.failCount} | Gợn sóng: ${this.state.warnCount} | Phẳng chuẩn: ${this.state.passCount}`,
        durationSec: (this.state.elapsedMs || 0) / 1000,
        status: 'success',
      });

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
      this.state.completedAt = Date.now();
      this.state.elapsedMs =
        this.state.startedAt > 0
          ? this.state.completedAt - this.state.startedAt
          : undefined;
      this.state.step = `Lỗi kiểm tra ga giường: ${msg}`;
      this.addLog('error', `❌ ${msg}`);
      this.emitState();
    } finally {
      if (session) {
        await session.cdpSession?.detach().catch(() => undefined);
        await session.browser.close().catch(() => undefined);
      }
    }
  }

  private resolveTargetItems(
    photoIds?: string[],
    includeWarn = true,
  ): BeddingAuditPhotoItem[] {
    if (this.state.items.length === 0) {
      throw new BadRequestException(
        'Chưa có kết quả quét Hạng phòng nào. Hãy bấm Quét & Kiểm tra trước.',
      );
    }

    if (Array.isArray(photoIds) && photoIds.length > 0) {
      const wanted = new Set(photoIds);
      const matched = this.state.items.filter((it) => wanted.has(it.id));
      if (matched.length === 0) {
        throw new BadRequestException(
          'Không tìm thấy ảnh hợp lệ nào trong danh sách đã chọn.',
        );
      }
      return matched;
    }

    const defaults = this.state.items.filter(
      (it) =>
        it.status === 'fail_wrinkled' ||
        (includeWarn && it.status === 'warn_wavy'),
    );
    if (defaults.length === 0) {
      throw new BadRequestException(
        'Không có ảnh ga giường nhăn / gợn sóng nào cần xử lý.',
      );
    }
    return defaults;
  }

  /**
   * Controls Chrome Port 9222 to tick the top-left checkbox (`☑`) ONLY for targeted
   * wrinkled room photos (while unchecking clean room photos and ignoring property photos).
   */
  async selectWrinkledOnAgoda(
    dto: SelectWrinkledOnAgodaDto,
  ): Promise<SelectWrinkledOnAgodaResponse> {
    this.assertNotBusy();
    const targets = this.resolveTargetItems(
      dto?.photoIds,
      dto?.includeWarn ?? true,
    );

    const targetPhotoIdSet = new Set(
      targets.map((t) => t.photoId).filter(Boolean),
    );
    const targetUrlKeySet = new Set(
      targets.map((t) => t.canonicalUrlKey).filter(Boolean),
    );

    const prevStatus = this.state.status;
    this.stopRequested = false;
    this.state.status = 'selecting';
    this.state.step = `☑️ Đang tích chọn ${targets.length} ảnh lỗi trên Chrome Agoda...`;
    this.emitState();

    let session: {
      browser: Browser;
      page: Page;
      cdpSession: CDPSession | null;
    } | null = null;

    try {
      session = await this.connectOrOpenAgodaPage({
        cdpUrl: dto?.cdpUrl,
        agodaUrl: dto?.agodaUrl || this.state.agodaUrl,
        targetTabId: dto?.targetTabId,
      });

      if (await this.isAgodaLoginRequired(session.page)) {
        throw new BadRequestException(
          'Phiên Agoda Extranet đã hết hạn đăng nhập. Vui lòng đăng nhập lại trên Chrome.',
        );
      }

      await this.ensureAllPhotosTabActive(session.page);

      // Hydrate entire page once so every room section DOM exists
      await session.page.evaluate(() => window.scrollTo(0, 0)).catch(() => undefined);
      for (let t = 0; t < 40; t++) {
        this.checkStop();
        const atBottom = await session.page
          .evaluate(() => {
            const docH = Math.max(
              document.documentElement.scrollHeight,
              document.body?.scrollHeight || 0,
            );
            const vh = window.innerHeight || 760;
            const done = window.scrollY + vh >= docH - 40;
            if (!done) {
              window.scrollBy({
                top: Math.max(460, Math.round(vh * 0.8)),
                behavior: 'instant' as ScrollBehavior,
              });
            }
            return done;
          })
          .catch(() => true);
        if (atBottom) break;
        await this.interruptibleSleep(130);
      }

      // Tag every card inside room sections ONLY (skip property photos block)
      const taggedList = await session.page.evaluate(
        ({
          targetPids,
          targetKeys,
        }: {
          targetPids: string[];
          targetKeys: string[];
        }) => {
          const pidSet = new Set(targetPids);
          const keySet = new Set(targetKeys);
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
            if (/(logo|avatar|icon|sprite|flag|\.svg($|\?))/i.test(src)) {
              continue;
            }
            const r = img.getBoundingClientRect();
            if (r.width < 90 || r.height < 65 || r.width > 700 || r.height > 600) {
              continue;
            }
            validImgs.push({ img, rect: r, src });
          }

          const ancCount = new Map<HTMLElement, number>();
          for (const e of validImgs) {
            let p = e.img.parentElement;
            for (let d = 0; d < 10 && p; d++) {
              if (p === document.body || p === document.documentElement) break;
              ancCount.set(p, (ancCount.get(p) || 0) + 1);
              p = p.parentElement;
            }
          }

          const findGridAndCard = (img: HTMLImageElement, ir: DOMRect) => {
            let singleCard: HTMLElement = img.parentElement || img;
            let cur: HTMLElement | null = img.parentElement;
            for (let step = 0; step < 9 && cur; step++) {
              if (cur === document.body || cur === document.documentElement) break;
              const cnt = ancCount.get(cur) || 0;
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
                return { grid: cur, card: dc };
              }
              cur = cur.parentElement;
            }
            return {
              grid: singleCard.parentElement || document.body,
              card: singleCard,
            };
          };

          const findHeading = (gridEl: HTMLElement): string => {
            const gTop = gridEl.getBoundingClientRect().top + window.scrollY;
            let best = '';
            let bestScore = -9999;
            let cur: Element | null = gridEl;
            for (let up = 0; up < 4 && cur; up++) {
              let sib: Element | null = cur.previousElementSibling;
              for (let s = 0; s < 4 && sib; s++) {
                const nodes = [
                  sib,
                  ...Array.from(
                    sib.querySelectorAll('h1,h2,h3,h4,h5,[role="heading"],p,span,div'),
                  ).slice(0, 10),
                ];
                for (const el of nodes) {
                  if (gridEl.contains(el)) continue;
                  const r = el.getBoundingClientRect();
                  const ab = r.bottom + window.scrollY;
                  if (ab > gTop + 14 || gTop - ab > 280) continue;
                  const raw = (el.textContent || '').replace(/\s+/g, ' ').trim();
                  if (!raw || raw.length > 120) continue;
                  if (/mọi ảnh|tất cả ảnh|all photos?|tải ảnh lên|upload/i.test(raw)) {
                    continue;
                  }
                  const hasCnt = /\(\s*\d+\s*\)$/.test(raw);
                  const hasKw =
                    /ảnh cơ sở lưu trú|property photos?|hình ảnh chỗ nghỉ|room|suite|deluxe|standard|superior|studio|villa|family|twin|double|king|queen|phòng/i.test(
                      raw,
                    );
                  if (!hasCnt && !hasKw) continue;
                  const sc =
                    (hasCnt ? 100 : 0) +
                    (hasKw ? 40 : 0) -
                    Math.max(0, gTop - ab) * 0.1;
                  if (sc > bestScore) {
                    bestScore = sc;
                    best = raw;
                  }
                }
                sib = sib.previousElementSibling;
              }
              cur = cur.parentElement;
            }
            return best;
          };

          const extractPid = (cardEl: Element, src: string): string => {
            let cur: Element | null = cardEl;
            for (let i = 0; i < 6 && cur; i++) {
              for (const k of Object.keys(cur)) {
                if (
                  k.startsWith('__reactFiber$') ||
                  k.startsWith('__reactProps$')
                ) {
                  const rec = (cur as unknown as Record<string, unknown>)[k] as
                    | Record<string, unknown>
                    | undefined;
                  const props = (rec?.memoizedProps || rec) as
                    | Record<string, unknown>
                    | undefined;
                  const candidate =
                    props?.photoId ??
                    (props?.photo as Record<string, unknown> | undefined)?.id ??
                    (props?.item as Record<string, unknown> | undefined)?.photoId ??
                    (props?.data as Record<string, unknown> | undefined)?.photoId;
                  if (candidate && /^\d{4,}$/.test(String(candidate))) {
                    return String(candidate);
                  }
                }
              }
              for (const attr of [
                'data-photo-id',
                'data-image-id',
                'data-rbd-draggable-id',
                'data-id',
              ]) {
                const v = cur.getAttribute(attr) || '';
                const m = v.match(/(\d{4,})/);
                if (m?.[1]) return m[1];
              }
              cur = cur.parentElement;
            }
            const mUrl =
              src.match(/\/hotelImages\/\d+\/(\d{4,})\//i) ||
              src.match(/[?&](?:photoId|imageId|id)=(\d{3,})/i) ||
              src.match(/\/(\d{5,})(?:_[a-z0-9]+)?\.(?:jpe?g|png|webp|avif)/i);
            return mUrl?.[1] || '';
          };

          // Clear stale markers
          document
            .querySelectorAll('[data-agy-bed-idx]')
            .forEach((el) => el.removeAttribute('data-agy-bed-idx'));

          const grids = new Map<
            HTMLElement,
            {
              top: number;
              heading: string;
              cards: Array<{ cardEl: HTMLElement; shouldCheck: boolean }>;
              seen: Set<string>;
            }
          >();

          for (const { img, rect, src } of validImgs) {
            const { grid, card } = findGridAndCard(img, rect);
            let canonicalKey = src;
            try {
              const u = new URL(src, 'https://portal.agoda.com');
              canonicalKey = `${u.hostname.toLowerCase().replace(/^pix\d+\./, 'pix.').replace(/^q-xx\./, 'pix.')}${u.pathname}`.toLowerCase();
            } catch {
              canonicalKey = src.split(/[?#]/)[0].toLowerCase();
            }
            const pid = extractPid(card, src);

            let g = grids.get(grid);
            if (!g) {
              g = {
                top: grid.getBoundingClientRect().top + window.scrollY,
                heading: findHeading(grid),
                cards: [],
                seen: new Set<string>(),
              };
              grids.set(grid, g);
            }
            const dedup = `${canonicalKey}_${pid}`;
            if (g.seen.has(dedup)) continue;
            g.seen.add(dedup);

            const shouldCheck =
              (pid && pidSet.has(pid)) || keySet.has(canonicalKey);
            g.cards.push({ cardEl: card, shouldCheck });
          }

          const sortedGrids = Array.from(grids.values())
            .filter((g) => g.cards.length > 0)
            .sort((a, b) => a.top - b.top);

          const hasPropKw = sortedGrids.some((g) =>
            /ảnh cơ sở lưu trú|property photos?|hình ảnh chỗ nghỉ/i.test(
              g.heading,
            ),
          );

          const out: Array<{ idx: number; shouldCheck: boolean }> = [];
          let tagCounter = 0;

          sortedGrids.forEach((g, gIdx) => {
            const isProp =
              /ảnh cơ sở lưu trú|property photos?|hình ảnh chỗ nghỉ|tổng quan/i.test(
                g.heading,
              ) ||
              (!hasPropKw &&
                gIdx === 0 &&
                sortedGrids.length >= 2 &&
                !/room|suite|deluxe|standard|superior|studio|villa|family|twin|double|king|queen|phòng/i.test(
                  g.heading,
                ));
            if (isProp) return;

            for (const c of g.cards) {
              const idx = tagCounter++;
              c.cardEl.setAttribute('data-agy-bed-idx', String(idx));
              out.push({ idx, shouldCheck: c.shouldCheck });
            }
          });

          return out;
        },
        {
          targetPids: Array.from(targetPhotoIdSet),
          targetKeys: Array.from(targetUrlKeySet),
        },
      );

      let selectedCount = 0;
      let uncheckedCount = 0;
      let matchedWantedDomCount = 0;
      let firstSelectedDomIdx: number | null = null;

      for (let i = 0; i < taggedList.length; i++) {
        this.checkStop();
        const entry = taggedList[i];
        if (entry.shouldCheck) matchedWantedDomCount += 1;

        const cardSel = `[data-agy-bed-idx="${entry.idx}"]`;
        const cardLoc = session.page.locator(cardSel).first();
        if ((await cardLoc.count().catch(() => 0)) === 0) continue;

        // Scroll card cleanly into view and hover only if checkbox is hidden or target wants checking
        await cardLoc.scrollIntoViewIfNeeded().catch(() => undefined);
        await cardLoc.hover({ timeout: 1500 }).catch(() => undefined);

        const toggleRes = await session.page.evaluate(
          ({
            selector,
            wantChecked,
          }: {
            selector: string;
            wantChecked: boolean;
          }) => {
            const card = document.querySelector(selector) as HTMLElement | null;
            if (!card) return { status: 'missing' as const };

            const unsafeRe =
              /delete|remove|trash|xóa|xoá|bin|discard/i;

            const isUnsafe = (el: Element): boolean => {
              const meta = [
                el.getAttribute('aria-label') || '',
                el.getAttribute('title') || '',
                el.getAttribute('data-testid') || '',
                typeof (el as HTMLElement).className === 'string'
                  ? (el as HTMLElement).className
                  : '',
                el.textContent || '',
              ].join(' ');
              return unsafeRe.test(meta);
            };

            const cr = card.getBoundingClientRect();
            const checkboxes = Array.from(
              card.querySelectorAll(
                'input[type="checkbox"], [role="checkbox"]',
              ),
            ) as HTMLElement[];

            let targetBox: HTMLElement | null = null;
            for (const cb of checkboxes) {
              if (isUnsafe(cb)) continue;
              const br = cb.getBoundingClientRect();
              // Prefer checkbox in top-left quadrant of the card
              if (br.left <= cr.left + cr.width * 0.55 && br.top <= cr.top + cr.height * 0.55) {
                targetBox = cb;
                break;
              }
            }
            if (!targetBox && checkboxes.length > 0 && !isUnsafe(checkboxes[0])) {
              targetBox = checkboxes[0];
            }

            if (!targetBox) {
              return { status: 'no_checkbox' as const };
            }

            const isCheckedNow =
              targetBox instanceof HTMLInputElement
                ? targetBox.checked
                : targetBox.getAttribute('aria-checked') === 'true' ||
                  targetBox.classList.contains('checked') ||
                  Boolean(
                    targetBox.querySelector('input[type="checkbox"]:checked'),
                  );

            if (isCheckedNow === wantChecked) {
              return { status: 'unchanged' as const, checked: isCheckedNow };
            }

            // Try clicking associated visible label or checkbox directly
            const clickEl =
              targetBox instanceof HTMLInputElement &&
              targetBox.offsetWidth === 0 &&
              targetBox.parentElement &&
              !isUnsafe(targetBox.parentElement)
                ? targetBox.parentElement
                : targetBox;

            clickEl.click();
            const after =
              targetBox instanceof HTMLInputElement
                ? targetBox.checked
                : targetBox.getAttribute('aria-checked') === 'true' ||
                  Boolean(
                    targetBox.querySelector('input[type="checkbox"]:checked'),
                  );

            if (after !== wantChecked) {
              const r = clickEl.getBoundingClientRect();
              if (r.width > 0 && r.height > 0) {
                return {
                  status: 'need_mouse' as const,
                  x: r.left + r.width / 2,
                  y: r.top + r.height / 2,
                };
              }
            }

            return {
              status: wantChecked ? ('checked' as const) : ('unchecked' as const),
            };
          },
          { selector: cardSel, wantChecked: entry.shouldCheck },
        );

        if (toggleRes.status === 'need_mouse') {
          await session.page.mouse
            .click(toggleRes.x, toggleRes.y)
            .catch(() => undefined);
          if (entry.shouldCheck) {
            selectedCount += 1;
            if (firstSelectedDomIdx === null) firstSelectedDomIdx = entry.idx;
          } else {
            uncheckedCount += 1;
          }
        } else if (toggleRes.status === 'checked') {
          selectedCount += 1;
          if (firstSelectedDomIdx === null) firstSelectedDomIdx = entry.idx;
        } else if (
          toggleRes.status === 'unchanged' &&
          toggleRes.checked &&
          entry.shouldCheck
        ) {
          selectedCount += 1;
          if (firstSelectedDomIdx === null) firstSelectedDomIdx = entry.idx;
        } else if (toggleRes.status === 'unchecked') {
          uncheckedCount += 1;
        }

        if (i > 0 && i % 15 === 0) {
          await this.interruptibleSleep(120);
        }
      }

      if (firstSelectedDomIdx !== null) {
        await session.page
          .locator(`[data-agy-bed-idx="${firstSelectedDomIdx}"]`)
          .first()
          .scrollIntoViewIfNeeded()
          .catch(() => undefined);
      }

      await session.page.bringToFront().catch(() => undefined);

      const notFoundCount = Math.max(0, targets.length - matchedWantedDomCount);
      const message = `Đã tích chọn ${selectedCount}/${targets.length} ảnh ga nhăn trên trang Agoda Extranet (bỏ tích ${uncheckedCount} ảnh phẳng${
        notFoundCount > 0 ? `, không khớp ${notFoundCount} ảnh` : ''
      }). Chrome đã được đưa lên trước để bạn kiểm tra hoặc bấm Xóa.`;

      this.state.status = prevStatus === 'selecting' ? 'ready' : prevStatus;
      this.state.lastSelectedOnAgodaCount = selectedCount;
      this.state.step = `☑️ ${message}`;
      this.addLog('success', `☑️ ${message}`);
      this.emitState();

      return {
        ok: true,
        selectedCount,
        uncheckedCount,
        notFoundCount,
        totalRequested: targets.length,
        message,
      };
    } catch (err) {
      this.state.status = 'ready';
      this.emitState();
      throw err;
    } finally {
      if (session) {
        await session.cdpSession?.detach().catch(() => undefined);
        await session.browser.close().catch(() => undefined);
      }
    }
  }

  markPhotoAsPass(photoId: string): BeddingAuditState {
    const cleanId = String(photoId || '').trim();
    if (!cleanId) {
      throw new BadRequestException('Thiếu mã ảnh cần đánh dấu đạt chuẩn.');
    }
    const target = this.state.items.find(
      (item) =>
        item.id === cleanId ||
        item.photoId === cleanId ||
        item.uniquePhotoKey === cleanId,
    );
    if (!target) {
      throw new BadRequestException(
        'Không tìm thấy ảnh trong kết quả kiểm tra hiện tại.',
      );
    }

    target.status = 'pass_flat';
    target.severityLevel = 0;
    target.flatnessScore = Math.max(90, target.flatnessScore);
    target.zones = [];
    target.issueVi = 'Giường phẳng gọn đạt chuẩn thương mại OTA';
    target.manualOverridePass = true;
    this.recomputeSummaryMetrics();
    this.emitState();
    return this.getState();
  }

  /**
   * Downloads highest available resolution from Agoda CDN (concurrency = 5) for targeted
   * wrinkled/wavy room photos and organizes them by room folder for Google Flow Step 3.
   */
  async exportWrinkledPhotos(
    dto: ExportWrinkledDto,
  ): Promise<ExportWrinkledResponse> {
    this.assertNotBusy();
    const targets = this.resolveTargetItems(
      dto?.photoIds,
      dto?.includeWarn ?? true,
    );

    const prevStatus = this.state.status;
    this.stopRequested = false;
    this.state.status = 'exporting';
    this.state.step = `📥 Đang tải ${targets.length} ảnh ga nhăn chất lượng cao để xuất sang Bước 3...`;
    this.emitState();

    const safeProp =
      (dto?.propertyId || this.state.propertyId || 'Extranet').replace(
        /[^a-zA-Z0-9_-]/g,
        '',
      ) || 'Extranet';
    const outputDir = path.resolve(
      process.cwd(),
      'downloads',
      `Agoda_Can_Lam_Phang_${safeProp}`,
    );
    await fs.promises.mkdir(outputDir, { recursive: true });

    const roomFolders: Record<string, number> = {};
    let exportedCount = 0;
    let failedCount = 0;

    try {
      await runWithConcurrencyPool(targets, 5, async (item) => {
        if (this.stopRequested) return;
        const folderName = sanitizeRoomFolderName(item.roomBaseName);
        const roomDir = path.join(outputDir, folderName);
        await fs.promises.mkdir(roomDir, { recursive: true });

        const posStr = String(item.indexInRoom).padStart(2, '0');
        const fileName = `${folderName}__Pos${posStr}.jpg`;
        const destPath = path.join(roomDir, fileName);

        const candidateUrls = Array.from(
          new Set(
            [
              upgradeAgodaUrlToMaxExportRes(item.rawUrl || item.highResUrl),
              item.highResUrl,
              item.rawUrl,
            ].filter(Boolean),
          ),
        );

        let rawBuf: Buffer | null = null;
        for (const u of candidateUrls) {
          try {
            const resp = await axios.get<ArrayBuffer>(u, {
              responseType: 'arraybuffer',
              timeout: 18000,
              headers: {
                'User-Agent': CHROME_UA,
                Referer: 'https://portal.agoda.com/',
              },
            });
            const buf = Buffer.from(resp.data);
            if (buf.length > 0) {
              rawBuf = buf;
              break;
            }
          } catch {
            rawBuf = null;
          }
        }

        if (!rawBuf) {
          failedCount += 1;
          return;
        }

        try {
          await sharp(rawBuf).rotate().jpeg({ quality: 92 }).toFile(destPath);
          exportedCount += 1;
          roomFolders[folderName] = (roomFolders[folderName] || 0) + 1;
        } catch {
          failedCount += 1;
        }
      });

      const message = `Đã xuất ${exportedCount} ảnh cần làm phẳng (${Object.keys(
        roomFolders,
      ).length} hạng phòng) vào "${outputDir}"${
        failedCount > 0 ? ` (${failedCount} ảnh tải lỗi)` : ''
      }.`;

      this.state.status = prevStatus === 'exporting' ? 'ready' : prevStatus;
      this.state.lastExportDir = outputDir;
      this.state.lastExportCount = exportedCount;
      this.state.step = `📥 ${message}`;
      this.addLog('success', `📥 ${message}`);
      this.emitState();

      return {
        outputDir,
        exportedCount,
        failedCount,
        roomFolders,
        message,
      };
    } catch (err) {
      this.state.status = 'ready';
      this.emitState();
      throw err;
    }
  }

  openExportFolder(rawFolderPath?: string): { opened: boolean; path: string } {
    const downloadsRoot = path.resolve(process.cwd(), 'downloads');
    const target = (rawFolderPath || this.state.lastExportDir || '').trim();
    if (!target) {
      throw new BadRequestException('Chưa có thư mục ảnh đã xuất để mở.');
    }
    const resolved = path.resolve(target);
    if (
      !resolved.startsWith(downloadsRoot + path.sep) &&
      resolved !== downloadsRoot
    ) {
      throw new BadRequestException(
        'Đường dẫn thư mục nằm ngoài phạm vi downloads/.',
      );
    }
    if (!fs.existsSync(resolved)) {
      throw new BadRequestException(`Thư mục không tồn tại: ${resolved}`);
    }

    try {
      const child = spawn('explorer.exe', [resolved], {
        detached: true,
        stdio: 'ignore',
      });
      child.unref();
    } catch (err) {
      throw new BadRequestException(
        `Không mở được Windows Explorer: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }

    return { opened: true, path: resolved };
  }
}
