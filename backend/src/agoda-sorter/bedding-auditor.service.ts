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
import { AiHubService } from '../ai-hub/ai-hub.service';
import {
  resolveAppProfileDir,
  verifyRealVisibleChrome9222,
} from '../common/chrome-profile.util';
import { pLimit, runWithConcurrencyPool } from '../common/concurrency.util';
import { GeminiClientService } from '../image-tools/gemini-client.service';
import { KeepAwakeJigglerService } from '../overnight-mode/keep-awake-jiggler.service';
import { OvernightModeService } from '../overnight-mode/overnight-mode.service';
import { AgodaSorterGateway } from './agoda-sorter.gateway';
import { AgodaSectionKind, AgodaSorterLogEntry } from './agoda-sorter.types';
import {
  buildSectionId,
  extractAgodaPhotoIdFromUrl,
  extractAgodaPropertyId,
  parseSectionHeadingText,
} from './agoda-sorter.utils';
import {
  BeddingAuditMode,
  BeddingAuditPhotoItem,
  BeddingAuditState,
  ExportWrinkledDto,
  ExportWrinkledResponse,
  SelectWrinkledOnAgodaDto,
  SelectWrinkledOnAgodaResponse,
  StartBeddingAuditDto,
} from './bedding-auditor.types';
import { OfflineBeddingAnalyzer } from './offline-bedding-analyzer';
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
  uniquePhotoKey: string;
  rawUrl: string;
  bestSrcsetUrl: string;
  boxTop: number;
  boxLeft: number;
}

interface ScannedDomSection {
  sectionId: string;
  sectionTitle: string;
  baseName: string;
  kind: AgodaSectionKind;
  expectedCount?: number;
  domSectionIndex: number;
  containerTop: number;
  cards: ScannedDomCard[];
}

const EMPTY_BEDDING_STATE = (): BeddingAuditState => ({
  jobId: '',
  status: 'idle',
  auditMode: 'balanced_6keys',
  agodaUrl: '',
  propertyId: '',
  hotelTitle: '',
  step: 'Sẵn sàng quét các Hạng phòng trên Agoda để kiểm tra độ phẳng ga giường.',
  loadBalanceBanner: '',
  offlineFallbackCount: 0,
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
  private expectedCountsBySection = new Map<string, number>();
  private stopRequested = false;
  private activeAbortController: AbortController | null = null;

  constructor(
    private readonly gateway: AgodaSorterGateway,
    private readonly geminiClient: GeminiClientService,
    private readonly offlineAnalyzer: OfflineBeddingAnalyzer,
    @Optional() private readonly activityLog?: ActivityLogService,
    @Optional() private readonly aiHub?: AiHubService,
    @Optional() private readonly overnightMode?: OvernightModeService,
    @Optional() private readonly keepAwake?: KeepAwakeJigglerService,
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
    const v = await verifyRealVisibleChrome9222(
      cleanCdp,
      resolveAppProfileDir('google-flow-chrome-profile'),
    );
    if (!v.alive) {
      throw new BadRequestException(
        `Không kết nối được Chrome Port 9222 (${cleanCdp}). Hãy bấm "Mở Chrome làm việc" trước.`,
      );
    }
    if (!v.visible || v.isHeadless) {
      throw new BadRequestException(
        `${v.errorDetail || 'Chrome Port 9222 đang chạy ẩn/HeadlessChrome (HWND=0)'}. Hãy bấm "Mở Chrome làm việc" để dọn sạch tiến trình ẩn và mở cửa sổ thật.`,
      );
    }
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
   * Captures heading-anchored photo grids from the live Agoda Extranet DOM.
   * Deduplicates strictly by invariant `uniquePhotoKey` (never by folder prefix or DOM `photoId`).
   */
  private async snapshotDomSectionsForAudit(
    page: Page,
  ): Promise<ScannedDomSection[]> {
    const rawSections = await page.evaluate(() => {
      const minW = 80;
      const minH = 55;
      const maxW = 720;
      const maxH = 620;
      const rowBand = 40;

      const extractUniquePhotoKeyInline = (rawUrl: string): string => {
        const clean = String(rawUrl || '').trim();
        if (!clean || clean.startsWith('data:') || clean.startsWith('blob:')) {
          return '';
        }
        if (/(logo|avatar|icon|sprite|flag|placeholder|\.svg($|\?))/i.test(clean)) {
          return '';
        }
        try {
          const parsed = new URL(clean, 'https://portal.agoda.com');
          const host = parsed.hostname.toLowerCase();
          let pathname = parsed.pathname.toLowerCase().replace(/\/+$/, '');
          if (host.includes('bstatic.com')) {
            pathname = pathname.replace(
              /\/(?:max\d+(?:x\d+)?|square\d+)\//i,
              '/img/',
            );
          }
          const segments = pathname.split('/').filter(Boolean);
          const lastSegment = segments[segments.length - 1] || '';
          const hasExt = /\.(?:jpe?g|png|webp|avif|bmp|heic)$/i.test(
            lastSegment,
          );
          const hasHash =
            /[a-z0-9_-]{8,}/i.test(lastSegment) && !/^\d+$/.test(lastSegment);
          if (!lastSegment || (!hasExt && !hasHash)) return '';
          if (pathname.length < 20) return '';
          return pathname;
        } catch {
          return '';
        }
      };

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

      const propHeadingRe =
        /^(?:Ảnh cơ sở lưu trú|Property photos?|Hình ảnh chỗ nghỉ|Ảnh khách sạn|Hotel photos?|Main property|Tổng quan)\s*(?:\(\s*(\d+)\s*\))?$/i;
      const roomHeadingRe =
        /^(?:Ảnh phòng|Room photos?)\s*(?:\(\s*(\d+)\s*\))?$/i;
      const tabIgnoreRe =
        /^(?:Mọi ảnh|Tất cả ảnh|All photos?|Tải ảnh lên|Upload photos?|Ảnh chính|Main photo)(?:\s*\(\d+\))?$/i;

      const rawHeadingCandidates: Array<{
        el: HTMLElement;
        text: string;
        absTop: number;
        absBottom: number;
        isProp: boolean;
        isExplicitRoom: boolean;
      }> = [];

      const textEls = Array.from(
        document.querySelectorAll('h1, h2, h3, h4, h5, [role="heading"], div, span, p'),
      ) as HTMLElement[];

      for (const el of textEls) {
        if (el.closest('header, nav, footer, [role="dialog"]')) continue;
        if (el.children.length > 3) continue;
        const r = el.getBoundingClientRect();
        if (r.width <= 0 || r.height <= 0 || r.height > 90) continue;
        const raw = (el.innerText || el.textContent || '')
          .replace(/\s+/g, ' ')
          .trim();
        if (!raw || raw.length < 3 || raw.length > 110) continue;
        if (tabIgnoreRe.test(raw)) continue;
        if (/selected|đã chọn|gắn thẻ|xóa/i.test(raw)) continue;

        const isProp = propHeadingRe.test(raw);
        const isExplicitRoom = roomHeadingRe.test(raw);
        const hasCount = /\(\s*\d+\s*\)$/.test(raw);
        if (!isProp && !isExplicitRoom && !hasCount) continue;

        rawHeadingCandidates.push({
          el,
          text: raw,
          absTop: r.top + window.scrollY,
          absBottom: r.bottom + window.scrollY,
          isProp,
          isExplicitRoom,
        });
      }

      rawHeadingCandidates.sort((a, b) => a.absTop - b.absTop);
      const headings: typeof rawHeadingCandidates = [];
      for (const cand of rawHeadingCandidates) {
        const dup = headings.find(
          (h) =>
            h.text.toLowerCase() === cand.text.toLowerCase() &&
            Math.abs(h.absTop - cand.absTop) < 35,
        );
        if (!dup) {
          headings.push(cand);
        } else if (!cand.el.contains(dup.el) && dup.el.contains(cand.el)) {
          const idx = headings.indexOf(dup);
          headings[idx] = cand;
        }
      }

      const allImgs = Array.from(
        document.querySelectorAll('img'),
      ) as HTMLImageElement[];

      const validImgs: Array<{
        img: HTMLImageElement;
        cardRoot: HTMLElement;
        rawUrl: string;
        srcset: string;
        uniqueKey: string;
        absTop: number;
        absLeft: number;
      }> = [];

      const findCardRoot = (img: HTMLImageElement, ir: DOMRect): HTMLElement => {
        let cur: HTMLElement | null = img.parentElement;
        let chosen: HTMLElement = img.parentElement || img;
        for (let step = 0; step < 6 && cur; step++) {
          if (cur === document.body || cur === document.documentElement) break;
          const cr = cur.getBoundingClientRect();
          if (cr.width <= ir.width * 1.9 && cr.height <= ir.height * 2.1) {
            if (cur.querySelectorAll('img').length > 1) break;
            chosen = cur;
            cur = cur.parentElement;
          } else {
            break;
          }
        }
        return chosen;
      };

      for (const img of allImgs) {
        if (img.closest('header, nav, footer, .navbar, [role="dialog"]')) {
          continue;
        }
        const { primary, srcset } = readImgUrls(img);
        const probe =
          primary ||
          (srcset.split(',')[0]?.trim().split(/\s+/)[0] || '');
        const uniqueKey = extractUniquePhotoKeyInline(probe);
        if (!uniqueKey) continue;

        const ir = img.getBoundingClientRect();
        if (ir.width < minW || ir.height < minH) continue;
        if (ir.width > maxW || ir.height > maxH) continue;

        const cardRoot = findCardRoot(img, ir);
        const cardTxt = (cardRoot.innerText || cardRoot.textContent || '')
          .replace(/\s+/g, ' ')
          .trim();
        if (/^(?:\+?\s*)?(?:Thêm ảnh|Add photo|Upload photo)/i.test(cardTxt)) {
          continue;
        }

        const cr = cardRoot.getBoundingClientRect();
        validImgs.push({
          img,
          cardRoot,
          rawUrl: probe,
          srcset,
          uniqueKey,
          absTop: cr.top + window.scrollY,
          absLeft: cr.left + window.scrollX,
        });
      }

      const sectionContainers: Array<{
        headingIdx: number;
        containerEl: HTMLElement | null;
      }> = headings.map((h, hIdx) => {
        let bestContainer: HTMLElement | null = null;
        let bestImgCount = 0;
        let cur: HTMLElement | null = h.el.parentElement;
        for (let up = 0; up < 6 && cur; up++) {
          if (cur === document.body || cur === document.documentElement) break;
          const containsOtherHeading = headings.some(
            (other, oIdx) => oIdx !== hIdx && cur!.contains(other.el),
          );
          if (containsOtherHeading) break;

          const countInside = validImgs.filter((v) => cur!.contains(v.img)).length;
          if (countInside > bestImgCount) {
            bestImgCount = countInside;
            bestContainer = cur;
          }
          cur = cur.parentElement;
        }
        return { headingIdx: hIdx, containerEl: bestContainer };
      });

      const buckets = new Map<
        number,
        {
          domSectionIndex: number;
          headingText: string;
          containerTop: number;
          cards: Array<{
            uniquePhotoKey: string;
            rawUrl: string;
            srcset: string;
            boxTop: number;
            boxLeft: number;
          }>;
          seenKeys: Set<string>;
        }
      >();

      const getOrCreateBucket = (
        hIdx: number,
        headingText: string,
        containerTop: number,
      ) => {
        let b = buckets.get(hIdx);
        if (!b) {
          b = {
            domSectionIndex: hIdx,
            headingText,
            containerTop,
            cards: [],
            seenKeys: new Set<string>(),
          };
          buckets.set(hIdx, b);
        }
        return b;
      };

      for (const entry of validImgs) {
        let matchedHIdx = -1;
        for (const sc of sectionContainers) {
          if (sc.containerEl && sc.containerEl.contains(entry.img)) {
            matchedHIdx = sc.headingIdx;
            break;
          }
        }

        if (matchedHIdx === -1 && headings.length > 0) {
          for (let hIdx = headings.length - 1; hIdx >= 0; hIdx--) {
            if (headings[hIdx].absTop <= entry.absTop + 20) {
              matchedHIdx = hIdx;
              break;
            }
          }
        }

        if (matchedHIdx >= 0) {
          const hMeta = headings[matchedHIdx];
          const b = getOrCreateBucket(matchedHIdx, hMeta.text, hMeta.absTop);
          if (!b.seenKeys.has(entry.uniqueKey)) {
            b.seenKeys.add(entry.uniqueKey);
            b.cards.push({
              uniquePhotoKey: entry.uniqueKey,
              rawUrl: entry.rawUrl,
              srcset: entry.srcset,
              boxTop: entry.absTop,
              boxLeft: entry.absLeft,
            });
          }
        } else {
          const b = getOrCreateBucket(999, 'Ảnh phòng', entry.absTop);
          if (!b.seenKeys.has(entry.uniqueKey)) {
            b.seenKeys.add(entry.uniqueKey);
            b.cards.push({
              uniquePhotoKey: entry.uniqueKey,
              rawUrl: entry.rawUrl,
              srcset: entry.srcset,
              boxTop: entry.absTop,
              boxLeft: entry.absLeft,
            });
          }
        }
      }

      headings.forEach((h, hIdx) => {
        getOrCreateBucket(hIdx, h.text, h.absTop);
      });

      return Array.from(buckets.values())
        .sort((a, b) => a.containerTop - b.containerTop)
        .map((g, idx) => {
          g.cards.sort((a, b) =>
            Math.abs(a.boxTop - b.boxTop) < rowBand
              ? a.boxLeft - b.boxLeft
              : a.boxTop - b.boxTop,
          );
          return {
            domSectionIndex: idx,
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
        expectedCount: heading.expectedCount ?? undefined,
        domSectionIndex: raw.domSectionIndex,
        containerTop: raw.containerTop,
        cards: raw.cards.map((c) => ({
          uniquePhotoKey: c.uniquePhotoKey,
          rawUrl: c.rawUrl,
          bestSrcsetUrl: pickBestUrlFromSrcset(c.srcset),
          boxTop: c.boxTop,
          boxLeft: c.boxLeft,
        })),
      };
    });

    if (parsed.length > 0 && !parsed.some((s) => s.kind === 'property')) {
      const firstLooksRoom = /^(?:Ảnh phòng|Room photos?)/i.test(
        parsed[0].sectionTitle,
      );
      if (!firstLooksRoom) {
        parsed[0].kind = 'property';
        parsed[0].sectionId = 'property_main';
      }
    }

    return parsed;
  }

  /**
   * Scrolls step-by-step (`450px` / `300ms` settle) across the page accumulating EVERY
   * room photo strictly keyed by `uniquePhotoKey` (zero collisions, capturing 100% of
   * `Ảnh phòng (N)` & room blocks).
   */
  async scanRoomSectionsForAudit(page: Page): Promise<{
    roomSections: ScannedDomSection[];
    items: BeddingAuditPhotoItem[];
  }> {
    await page.evaluate(() => window.scrollTo(0, 0)).catch(() => undefined);
    await this.interruptibleSleep(250);

    const sectionMetaByTitle = new Map<
      string,
      Omit<ScannedDomSection, 'cards'>
    >();
    const globalRoomCards = new Map<
      string,
      ScannedDomCard & { sectionKey: string }
    >();

    const mergeRoomSnapshot = (snapshot: ScannedDomSection[]) => {
      const roomOnly = filterRoomSectionsOnly(snapshot);
      for (const sec of roomOnly) {
        const secKey = sec.sectionTitle.toLowerCase();
        if (!sectionMetaByTitle.has(secKey)) {
          sectionMetaByTitle.set(secKey, {
            sectionId: sec.sectionId,
            sectionTitle: sec.sectionTitle,
            baseName: sec.baseName,
            kind: sec.kind,
            expectedCount: sec.expectedCount,
            domSectionIndex: sec.domSectionIndex,
            containerTop: sec.containerTop,
          });
        } else {
          const prevMeta = sectionMetaByTitle.get(secKey)!;
          if (sec.expectedCount && !prevMeta.expectedCount) {
            prevMeta.expectedCount = sec.expectedCount;
          }
        }

        for (const c of sec.cards) {
          if (!c.uniquePhotoKey || c.uniquePhotoKey.length < 20) continue;
          const prev = globalRoomCards.get(c.uniquePhotoKey);
          if (!prev || (!prev.bestSrcsetUrl && c.bestSrcsetUrl)) {
            globalRoomCards.set(c.uniquePhotoKey, {
              ...c,
              sectionKey: secKey,
            });
          }
        }
      }
    };

    const computeExpectedTotal = (): number => {
      let sum = 0;
      for (const meta of sectionMetaByTitle.values()) {
        if (meta.expectedCount && meta.expectedCount > 0) {
          sum += meta.expectedCount;
        }
      }
      return sum;
    };

    let prevCount = 0;
    let unchangedAtBottomTicks = 0;
    const scanDeadline = Date.now() + 90_000;

    for (let tick = 0; tick < 140; tick++) {
      this.checkStop();
      if (Date.now() > scanDeadline) break;

      const snap = await this.snapshotDomSectionsForAudit(page);
      mergeRoomSnapshot(snap);

      const countNow = globalRoomCards.size;
      const expectedTotal = computeExpectedTotal();

      this.state.step = `📜 Đang cuộn gom ảnh phòng: ${countNow}${
        expectedTotal > 0 ? `/${expectedTotal}` : ''
      } ảnh (${sectionMetaByTitle.size} khối phòng)...`;
      if (tick % 3 === 0) {
        this.emitState();
      }

      const scrollState = await page
        .evaluate(() => {
          const docH = Math.max(
            document.documentElement.scrollHeight,
            document.body?.scrollHeight || 0,
          );
          const vh = window.innerHeight || 760;
          const atBottom = window.scrollY + vh >= docH - 30;
          if (!atBottom) {
            window.scrollBy({
              top: 450,
              behavior: 'instant' as ScrollBehavior,
            });
          }
          return { atBottom };
        })
        .catch(() => ({ atBottom: true }));

      await this.interruptibleSleep(300);

      if (scrollState.atBottom) {
        if (countNow === prevCount) {
          unchangedAtBottomTicks += 1;
          if (unchangedAtBottomTicks >= 2) break;
        } else {
          unchangedAtBottomTicks = 0;
        }
      }
      prevCount = countNow;
    }

    const expectedAfterDown = computeExpectedTotal();
    if (expectedAfterDown > 0 && globalRoomCards.size < expectedAfterDown) {
      this.addLog(
        'info',
        `🔎 Đã gom ${globalRoomCards.size}/${expectedAfterDown} ảnh khi cuộn xuống — thực hiện cuộn quét ngược bổ sung...`,
      );
      for (let tick = 0; tick < 100; tick++) {
        this.checkStop();
        const snap = await this.snapshotDomSectionsForAudit(page);
        mergeRoomSnapshot(snap);
        if (globalRoomCards.size >= expectedAfterDown) break;
        const atTop = await page
          .evaluate(() => {
            if (window.scrollY <= 10) return true;
            window.scrollBy({
              top: -450,
              behavior: 'instant' as ScrollBehavior,
            });
            return false;
          })
          .catch(() => true);
        if (atTop) break;
        await this.interruptibleSleep(300);
      }
    }

    await page.evaluate(() => window.scrollTo(0, 0)).catch(() => undefined);

    const groupedCards = new Map<string, ScannedDomCard[]>();
    for (const card of globalRoomCards.values()) {
      let arr = groupedCards.get(card.sectionKey);
      if (!arr) {
        arr = [];
        groupedCards.set(card.sectionKey, arr);
      }
      arr.push(card);
    }

    const roomSections: ScannedDomSection[] = Array.from(
      sectionMetaByTitle.entries(),
    )
      .map(([secKey, meta]) => {
        const cards = (groupedCards.get(secKey) || []).sort((a, b) =>
          Math.abs(a.boxTop - b.boxTop) < 40
            ? a.boxLeft - b.boxLeft
            : a.boxTop - b.boxTop,
        );
        return {
          ...meta,
          cards,
        };
      })
      .filter((sec) => sec.cards.length > 0)
      .sort((a, b) => a.containerTop - b.containerTop);

    this.expectedCountsBySection.clear();
    const items: BeddingAuditPhotoItem[] = [];

    for (const sec of roomSections) {
      if (sec.expectedCount) {
        this.expectedCountsBySection.set(sec.sectionId, sec.expectedCount);
      }
      sec.cards.forEach((card, idx) => {
        const indexInRoom = idx + 1;
        const bestCandidate = card.bestSrcsetUrl || card.rawUrl;
        const pid = extractAgodaPhotoIdFromUrl(card.rawUrl);

        items.push({
          id: card.uniquePhotoKey,
          uniquePhotoKey: card.uniquePhotoKey,
          photoId: pid,
          canonicalUrlKey: card.uniquePhotoKey,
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

    const totalExpected = computeExpectedTotal();
    this.addLog(
      'info',
      `📋 Đối chiếu: Thu thập được ${items.length}${
        totalExpected > 0 ? `/${totalExpected}` : ''
      } ảnh thuộc ${roomSections.length} khối phòng (${roomSections
        .map((s) => `${s.sectionTitle}: ${s.cards.length}`)
        .join(', ')}).`,
    );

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
    this.state.roomSections = computeRoomSectionSummaries(
      this.state.items,
      this.expectedCountsBySection,
    );
  }

  /**
   * Downloads high-res CDN image and normalizes to `maxEdge` (`960px` for Pass 1,
   * `1024px` for Pass 2) without over-compressing fabric detail.
   */
  private async downloadAndNormalizeHighResJpeg(
    item: BeddingAuditPhotoItem,
    signal: AbortSignal,
    maxEdge = 960,
    quality = 84,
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
        .jpeg({ quality })
        .toBuffer();
    } catch {
      return null;
    }
  }

  /**
   * Executes Offline SigLIP + DoG rescue scoring on prepared image buffers when
   * running in `offline_only` mode or when online Gemini slots are exhausted.
   */
  private async applyOfflineAuditForEntry(
    item: BeddingAuditPhotoItem,
    buffer: Buffer,
    modelSet: Set<string>,
    isRescue: boolean,
  ): Promise<void> {
    const verdict = await this.offlineAnalyzer.analyzeBufferOffline(buffer);
    const engineLabel =
      verdict.engine === 'offline_siglip_dog'
        ? isRescue
          ? 'Offline SigLIP+DoG (Cứu hộ)'
          : 'Offline SigLIP+DoG'
        : isRescue
          ? 'Offline DoG (Cứu hộ)'
          : 'Offline DoG';
    item.hasBed = verdict.hasBed;
    item.status = verdict.status;
    item.severityLevel = verdict.severityLevel;
    item.flatnessScore = verdict.flatnessScore;
    item.zones = verdict.zones;
    item.issueVi = verdict.issueVi;
    item.modelUsed = engineLabel;
    modelSet.add(engineLabel);
    if (isRescue) {
      this.state.offlineFallbackCount =
        (this.state.offlineFallbackCount ?? 0) + 1;
    }
  }

  /**
   * 2-Pass AI & Hybrid Bedding Flatness Audit:
   * - `balanced_6keys`: Pass 1 sends BATCH_SIZE=8 (640px/Q78) across 48 slots (concurrency=4),
   *   Pass 2 verifies suspected photos (<85) at 960px/Q86 (`PASS2_BATCH_SIZE=2`, `preferTier:2`),
   *   and automatically rescues failed batches via `OfflineBeddingAnalyzer`.
   * - `hybrid_saver`: Pre-filters non-bedrooms offline via SigLIP (`0 tokens`), then sends
   *   remaining bedrooms through the 6-key matrix + Pass 2.
   * - `offline_only`: Pure local SigLIP + Sharp DoG scoring at 640px/Q82 (`0 tokens`).
   */
  private async auditBeddingFlatness(
    apiKey: string,
    auditMode: BeddingAuditMode,
    signal: AbortSignal,
  ): Promise<void> {
    const items = this.state.items;
    if (items.length === 0) return;

    const downloadLimit = pLimit(5);
    const modelSet = new Set<string>(this.state.modelsUsed);

    if (auditMode === 'offline_only') {
      const OFFLINE_BATCH = 6;
      const offlineBatches: number[][] = [];
      for (let i = 0; i < items.length; i += OFFLINE_BATCH) {
        const slice: number[] = [];
        for (let k = i; k < Math.min(items.length, i + OFFLINE_BATCH); k++) {
          slice.push(k);
        }
        offlineBatches.push(slice);
      }

      let donePhotos = 0;
      await runWithConcurrencyPool(offlineBatches, 2, async (indices) => {
        this.checkStop();
        const buffers = await Promise.all(
          indices.map((globalIdx) =>
            downloadLimit(() =>
              this.downloadAndNormalizeHighResJpeg(
                items[globalIdx],
                signal,
                640,
                82,
              ),
            ),
          ),
        );
        this.checkStop();

        for (let pos = 0; pos < indices.length; pos++) {
          const globalIdx = indices[pos];
          const buf = buffers[pos];
          if (!buf || buf.length === 0) {
            items[globalIdx].status = 'error';
            items[globalIdx].severityLevel = -1;
            items[globalIdx].issueVi = 'Không tải được ảnh HD từ CDN';
          } else {
            await this.applyOfflineAuditForEntry(
              items[globalIdx],
              buf,
              modelSet,
              false,
            );
          }
        }

        donePhotos = Math.min(items.length, donePhotos + indices.length);
        this.state.auditedPhotos = donePhotos;
        this.state.progressPct = Math.min(
          98,
          15 + Math.round((donePhotos / items.length) * 83),
        );
        this.state.modelsUsed = Array.from(modelSet);
        this.recomputeSummaryMetrics();
        this.state.step = `📴 [Offline 0 Token] Đã soi ${donePhotos}/${items.length} ảnh (Nhăn: ${this.state.failCount} • Gợn: ${this.state.warnCount})...`;
        this.emitState();
      });
      return;
    }

    const isOvernight = Boolean(this.overnightMode?.isOvernightEnabled());
    const deepProfile = this.overnightMode?.getDeepProfile();
    const BATCH_SIZE = isOvernight ? deepProfile?.beddingBatchSize || 2 : 8;
    const pass1Concurrency = isOvernight ? deepProfile?.geminiConcurrency || 1 : 4;
    const pass1Px = isOvernight ? deepProfile?.beddingResizePx || 1024 : 640;
    const pass1Q = isOvernight ? deepProfile?.beddingJpegQuality || 88 : 78;
    const batches: Array<{ batchIndex: number; indices: number[] }> = [];
    for (let start = 0; start < items.length; start += BATCH_SIZE) {
      const indices: number[] = [];
      for (let i = start; i < Math.min(items.length, start + BATCH_SIZE); i++) {
        indices.push(i);
      }
      batches.push({ batchIndex: batches.length, indices });
    }

    const totalBatches = batches.length;
    let donePhotos = 0;
    let doneBatches = 0;
    let hybridFilteredNonBed = 0;

    // PASS 1 (ban ngày: 640px/8 ảnh; ban đêm: 1024px/2 ảnh tuần tự)
    await runWithConcurrencyPool(batches, pass1Concurrency, async (batch) => {
      this.checkStop();

      const preparedImages = await Promise.all(
        batch.indices.map((globalIdx) =>
          downloadLimit(() =>
            this.downloadAndNormalizeHighResJpeg(
              items[globalIdx],
              signal,
              pass1Px,
              pass1Q,
            ),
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
        offlineCache?: Awaited<ReturnType<OfflineBeddingAnalyzer['analyzeBufferOffline']>>;
      }> = [];

      for (let posInBatch = 0; posInBatch < batch.indices.length; posInBatch++) {
        const globalIdx = batch.indices[posInBatch];
        const buf = preparedImages[posInBatch];
        if (!buf || buf.length === 0) {
          items[globalIdx].status = 'error';
          items[globalIdx].severityLevel = -1;
          items[globalIdx].issueVi = 'Không tải được ảnh HD từ CDN';
          continue;
        }

        if (auditMode === 'hybrid_saver') {
          const preVerdict = await this.offlineAnalyzer.analyzeBufferOffline(
            buf,
            { skipSiglipIfUnavailable: false },
          );
          if (!preVerdict.hasBed) {
            items[globalIdx].hasBed = false;
            items[globalIdx].status = 'not_bedroom';
            items[globalIdx].severityLevel = -1;
            items[globalIdx].flatnessScore = 100;
            items[globalIdx].zones = [];
            items[globalIdx].issueVi = preVerdict.issueVi;
            items[globalIdx].modelUsed = 'Offline Filter (0 Token)';
            modelSet.add('Offline Filter (0 Token)');
            hybridFilteredNonBed += 1;
            continue;
          }
          validEntries.push({
            localIdx: validEntries.length,
            globalIdx,
            buffer: buf,
            roomTitle: items[globalIdx].roomBaseName,
            indexInRoom: items[globalIdx].indexInRoom,
            offlineCache: preVerdict,
          });
        } else {
          validEntries.push({
            localIdx: validEntries.length,
            globalIdx,
            buffer: buf,
            roomTitle: items[globalIdx].roomBaseName,
            indexInRoom: items[globalIdx].indexInRoom,
          });
        }
      }

      if (validEntries.length > 0) {
        const parts: unknown[] = [];
        for (const entry of validEntries) {
          parts.push({
            text: `Ảnh idx ${entry.localIdx} — "${entry.roomTitle}" #${entry.indexInRoom}:`,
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

        try {
          const resp = this.aiHub
            ? await this.aiHub.generateJsonForWorkflow(
                'tool_agoda_sorter_audit',
                parts,
                {
                  profile: 'vision_precision',
                  apiKey: apiKey || undefined,
                  timeoutMs: 22_000,
                  maxAttempts: 12,
                  temperature: 0,
                  maxOutputTokens: 1200,
                  disableThinking: true,
                  signal,
                  onCongestion: ({ model, status, reason }) => {
                    this.addLog(
                      'warn',
                      `🔌 [Vòng 1 • Lô ${batch.batchIndex + 1}/${totalBatches}] Slot ${model} (${status ?? reason}) → chuyển Key/Model khỏe...`,
                    );
                  },
                },
              )
            : await this.geminiClient.generateJsonContent(parts, {
                apiKey: apiKey || undefined,
                timeoutMs: 22_000,
                maxAttempts: 12,
                temperature: 0,
                maxOutputTokens: 1200,
                disableThinking: true,
                signal,
                onCongestion: ({ model, status, reason }) => {
                  this.addLog(
                    'warn',
                    `🔌 [Vòng 1 • Lô ${batch.batchIndex + 1}/${totalBatches}] Slot ${model} (${status ?? reason}) → chuyển Key/Model khỏe...`,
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
              if (entry.offlineCache) {
                target.hasBed = entry.offlineCache.hasBed;
                target.status = entry.offlineCache.status;
                target.severityLevel = entry.offlineCache.severityLevel;
                target.flatnessScore = entry.offlineCache.flatnessScore;
                target.zones = entry.offlineCache.zones;
                target.issueVi = `${entry.offlineCache.issueVi} (Cứu hộ)`;
                target.modelUsed = 'Offline SigLIP+DoG (Cứu hộ)';
                this.state.offlineFallbackCount =
                  (this.state.offlineFallbackCount ?? 0) + 1;
              } else {
                await this.applyOfflineAuditForEntry(
                  target,
                  entry.buffer,
                  modelSet,
                  true,
                );
              }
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
            `🛟 [Vòng 1 • Lô ${batch.batchIndex + 1}/${totalBatches}] Gemini nghẽn (${msg}) → kích hoạt Cứu hộ Offline 0 Token cho ${validEntries.length} ảnh.`,
          );
          for (const entry of validEntries) {
            const target = items[entry.globalIdx];
            if (entry.offlineCache) {
              target.hasBed = entry.offlineCache.hasBed;
              target.status = entry.offlineCache.status;
              target.severityLevel = entry.offlineCache.severityLevel;
              target.flatnessScore = entry.offlineCache.flatnessScore;
              target.zones = entry.offlineCache.zones;
              target.issueVi = `${entry.offlineCache.issueVi} (Cứu hộ)`;
              target.modelUsed = 'Offline SigLIP+DoG (Cứu hộ)';
              modelSet.add('Offline SigLIP+DoG (Cứu hộ)');
              this.state.offlineFallbackCount =
                (this.state.offlineFallbackCount ?? 0) + 1;
            } else {
              await this.applyOfflineAuditForEntry(
                target,
                entry.buffer,
                modelSet,
                true,
              );
            }
          }
        } finally {
          validEntries.forEach((e) => {
            (e as { buffer: Buffer | null }).buffer = null;
          });
        }
      }

      doneBatches += 1;
      donePhotos = Math.min(items.length, donePhotos + batch.indices.length);
      this.state.auditedPhotos = donePhotos;
      this.state.progressPct = Math.min(
        76,
        15 + Math.round((donePhotos / items.length) * 61),
      );
      this.state.modelsUsed = Array.from(modelSet);
      this.state.loadBalanceBanner =
        this.geminiClient.getMatrixTelemetry('vision').summaryBanner;
      this.recomputeSummaryMetrics();
      this.state.step =
        auditMode === 'hybrid_saver'
          ? `⚡ [Hybrid • Lô ${doneBatches}/${totalBatches}] Đã soi ${donePhotos}/${items.length} (Lọc ${hybridFilteredNonBed} ảnh không giường 0 token • Nghi ngờ: ${this.state.failCount + this.state.warnCount})...`
          : `🔬 [Vòng 1 • Lô ${doneBatches}/${totalBatches}] Đã soi ${donePhotos}/${items.length} ảnh (Nghi ngờ: ${this.state.failCount + this.state.warnCount})...`;
      this.emitState();
    });

    this.checkStop();

    // PASS 2: Second-Pass Verification (ở Chế độ Xuyên Đêm, kiểm chứng cả các ảnh nghi ngờ < 90 hoặc phòng ngủ bằng Model Flash độc lập)
    const suspectIndices: number[] = [];
    items.forEach((it, idx) => {
      if (
        it.hasBed &&
        (it.status === 'fail_wrinkled' || it.status === 'warn_wavy') &&
        it.flatnessScore < (isOvernight ? 90 : 85)
      ) {
        suspectIndices.push(idx);
      }
    });

    if (suspectIndices.length > 0) {
      this.addLog(
        'info',
        `🔎 [Xác minh Vòng 2] Kiểm chứng lại ${suspectIndices.length} ảnh nghi ngờ ở độ phân giải ${isOvernight ? '1024px' : '960px'} (ưu tiên Flash đầy đủ Tier 2) để loại bỏ lỗi nhận nhầm ánh đèn vàng / độ phồng gối...`,
      );

      const PASS2_BATCH_SIZE = 2;
      const pass2Batches: Array<{ batchIndex: number; indices: number[] }> = [];
      for (let s = 0; s < suspectIndices.length; s += PASS2_BATCH_SIZE) {
        pass2Batches.push({
          batchIndex: pass2Batches.length,
          indices: suspectIndices.slice(s, s + PASS2_BATCH_SIZE),
        });
      }

      let verifiedCount = 0;
      let clearedFalsePositives = 0;

      await runWithConcurrencyPool(
        pass2Batches,
        isOvernight ? 1 : 3,
        async (batch) => {
        this.checkStop();

        const hdBuffers = await Promise.all(
          batch.indices.map((globalIdx) =>
            downloadLimit(() =>
              this.downloadAndNormalizeHighResJpeg(
                items[globalIdx],
                signal,
                isOvernight ? 1024 : 960,
                isOvernight ? 88 : 86,
              ),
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
          pass1Status: string;
          pass1Score: number;
          pass1IssueVi: string;
        }> = [];

        batch.indices.forEach((globalIdx, pos) => {
          const buf = hdBuffers[pos];
          const it = items[globalIdx];
          if (buf && buf.length > 0) {
            validEntries.push({
              localIdx: validEntries.length,
              globalIdx,
              buffer: buf,
              roomTitle: it.roomBaseName,
              indexInRoom: it.indexInRoom,
              pass1Status: it.status,
              pass1Score: it.flatnessScore,
              pass1IssueVi: it.issueVi,
            });
          }
        });

        if (validEntries.length > 0) {
          const parts: unknown[] = [];
          for (const entry of validEntries) {
            parts.push({
              text: `Ảnh đối chứng idx ${entry.localIdx} — "${entry.roomTitle}" • Ảnh #${entry.indexInRoom}:`,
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
              validEntries.map((e) => ({
                idx: e.localIdx,
                roomTitle: e.roomTitle,
                indexInRoom: e.indexInRoom,
                pass1Status: e.pass1Status,
                pass1Score: e.pass1Score,
                pass1IssueVi: e.pass1IssueVi,
              })),
            ),
          });

          validEntries.forEach((e) => {
            (e as { buffer: Buffer | null }).buffer = null;
          });

          try {
            const firstPassModels = validEntries
              .map((e) => items[e.globalIdx]?.modelUsed?.trim())
              .filter(Boolean) as string[];
            const resp = this.aiHub
              ? await this.aiHub.generateJsonForWorkflow(
                  'tool_agoda_sorter_audit',
                  parts,
                  {
                    profile: 'vision_precision',
                    apiKey: apiKey || undefined,
                    preferTier: 2,
                    excludeModels: isOvernight ? firstPassModels : undefined,
                    timeoutMs: 25_000,
                    maxAttempts: 10,
                    temperature: 0,
                    maxOutputTokens: 1000,
                    disableThinking: true,
                    signal,
                    onCongestion: ({ model, status, reason }) => {
                      this.addLog(
                        'warn',
                        `🔌 [Vòng 2 • Lô ${batch.batchIndex + 1}/${pass2Batches.length}] Slot ${model} (${status ?? reason}) → chuyển Key/Model khỏe...`,
                      );
                    },
                  },
                )
              : await this.geminiClient.generateJsonContent(parts, {
                  apiKey: apiKey || undefined,
                  preferTier: 2,
                  timeoutMs: 25_000,
                  maxAttempts: 10,
                  temperature: 0,
                  maxOutputTokens: 1000,
                  disableThinking: true,
                  signal,
                  onCongestion: ({ model, status, reason }) => {
                    this.addLog(
                      'warn',
                      `🔌 [Vòng 2 • Lô ${batch.batchIndex + 1}/${pass2Batches.length}] Slot ${model} (${status ?? reason}) → chuyển Key/Model khỏe...`,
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
              if (ai) {
                const wasDefect =
                  target.status === 'fail_wrinkled' ||
                  target.status === 'warn_wavy';
                const nowCleared =
                  ai.status === 'pass_flat' || ai.status === 'not_bedroom';
                if (wasDefect && nowCleared) {
                  clearedFalsePositives += 1;
                }
                target.hasBed = ai.hasBed;
                target.status = ai.status;
                target.severityLevel = ai.severityLevel;
                target.flatnessScore = ai.flatnessScore;
                target.zones = ai.zones;
                target.issueVi = ai.issueVi;
                target.modelUsed = `${modelLabel} (V2)`;
                target.verifiedSecondPass = true;
              }
            }
          } catch (err) {
            if (this.stopRequested) throw new Error('__STOPPED__');
            this.addLog(
              'warn',
              `⚠️ [Vòng 2 • Lô ${batch.batchIndex + 1}/${pass2Batches.length}] giữ nguyên kết quả Vòng 1 (${
                err instanceof Error ? err.message : String(err)
              }).`,
            );
          }
        }

        verifiedCount += batch.indices.length;
        this.state.progressPct = Math.min(
          98,
          76 + Math.round((verifiedCount / suspectIndices.length) * 22),
        );
        this.state.modelsUsed = Array.from(modelSet);
        this.state.loadBalanceBanner =
          this.geminiClient.getMatrixTelemetry('vision').summaryBanner;
        this.recomputeSummaryMetrics();
        this.state.step = `🔎 [Xác minh Vòng 2] ${verifiedCount}/${suspectIndices.length} ảnh (đã minh oan ${clearedFalsePositives} ảnh phẳng đẹp)...`;
        this.emitState();
      });

      this.addLog(
        'info',
        `🛡️ Hoàn tất Xác minh Vòng 2 trên ${suspectIndices.length} ảnh nghi ngờ: đã nâng chuẩn ${clearedFalsePositives} ảnh phẳng đẹp (bóng đèn/độ phồng gối), giữ lại ${this.state.failCount} Nhăn rõ & ${this.state.warnCount} Gợn sóng.`,
      );
    }
  }

  async startBeddingAuditScan(
    dto: StartBeddingAuditDto,
  ): Promise<BeddingAuditState> {
    this.assertNotBusy();

    const requestedMode: BeddingAuditMode = dto?.auditMode || 'balanced_6keys';
    const explicitKey = (dto?.geminiApiKey || '').trim();
    const apiKey = this.geminiClient.resolveEffectiveKey(explicitKey);
    const apiEnabled = this.aiHub
      ? this.aiHub.isWorkflowEnabled('tool_agoda_sorter_audit', explicitKey)
      : this.geminiClient.hasAnyActiveKey(explicitKey);

    let auditMode: BeddingAuditMode = requestedMode;
    let downgradedBySwitch = false;
    if (auditMode !== 'offline_only' && !apiEnabled) {
      auditMode = 'offline_only';
      downgradedBySwitch = true;
    }

    this.stopRequested = false;
    this.activeAbortController = new AbortController();

    const cleanUrl = (dto?.agodaUrl || '').trim();
    const initialPropId = extractAgodaPropertyId(cleanUrl);
    const loadBalanceBanner =
      auditMode === 'offline_only'
        ? 'Offline SigLIP+DoG • 0 Token'
        : this.geminiClient.getMatrixTelemetry('vision').summaryBanner;

    this.expectedCountsBySection.clear();
    this.state = {
      ...EMPTY_BEDDING_STATE(),
      jobId: `bed_audit_${Date.now()}`,
      status: 'scanning',
      auditMode,
      agodaUrl: cleanUrl,
      propertyId: initialPropId,
      loadBalanceBanner,
      offlineFallbackCount: 0,
      step: '🔌 Đang kết nối Chrome Port 9222 và quét toàn bộ khối Ảnh phòng...',
      progressPct: 4,
      startedAt: Date.now(),
    };
    const modeLabel =
      auditMode === 'offline_only'
        ? 'Offline 0 Token'
        : auditMode === 'hybrid_saver'
          ? 'Hybrid Tiết kiệm'
          : 'Ma trận 6 Keys × 8 Models';
    this.addLog(
      'info',
      `🛏️ Bắt đầu Kiểm tra Ga Giường Nhăn [${modeLabel}]${initialPropId ? ` cho KS #${initialPropId}` : ''}...`,
    );
    if (downgradedBySwitch) {
      this.addLog(
        'warn',
        '📴 Công tắc Gemini API cho Agoda đang TẮT → tự động chuyển sang 100% Offline (SigLIP + Sharp DoG 0 Token).',
      );
    }
    this.emitState();

    void this.runBeddingAuditScan(dto || {}, apiKey, auditMode);
    return this.getState();
  }

  private async runBeddingAuditScan(
    dto: StartBeddingAuditDto,
    apiKey: string,
    auditMode: BeddingAuditMode,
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
        '📜 Đang cuộn từng bước 450px thu thập toàn bộ Ảnh phòng & Hạng phòng (bỏ qua Ảnh cơ sở lưu trú)...';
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
      this.recomputeSummaryMetrics();

      if (items.length === 0) {
        this.state.status = 'ready';
        this.state.progressPct = 100;
        this.state.completedAt = Date.now();
        this.state.elapsedMs = this.state.completedAt - this.state.startedAt;
        this.state.step =
          'Không tìm thấy ảnh nào trong mục Ảnh phòng / Hạng phòng bên dưới.';
        this.addLog(
          'warn',
          '⚠️ Không phát hiện ảnh trong mục Ảnh phòng trên trang Agoda này.',
        );
        this.emitState();
        return;
      }

      this.state.status = 'auditing';
      this.state.progressPct = 15;
      this.state.step =
        auditMode === 'offline_only'
          ? `📴 Đã gom ${items.length} ảnh từ ${roomSections.length} khối phòng. Đang chạy phân tích Offline 0 Token (640px)...`
          : `🔬 Đã gom ${items.length} ảnh từ ${roomSections.length} khối phòng. Đang tải 640px & soi ga giường qua Ma trận 6 Keys...`;
      this.emitState();

      const signal =
        this.activeAbortController?.signal ?? new AbortController().signal;
      await this.auditBeddingFlatness(apiKey, auditMode, signal);

      this.checkStop();

      if (auditMode !== 'offline_only') {
        this.state.loadBalanceBanner =
          this.geminiClient.getMatrixTelemetry('vision').summaryBanner;
      }

      this.recomputeSummaryMetrics();
      this.state.status = 'ready';
      this.state.progressPct = 100;
      this.state.completedAt = Date.now();
      this.state.elapsedMs = this.state.completedAt - this.state.startedAt;
      const elapsedSec = (this.state.elapsedMs / 1000).toFixed(1);

      this.state.step = `✅ Hoàn tất trong ${elapsedSec}s! Nhăn rõ: ${this.state.failCount} | Gợn sóng: ${this.state.warnCount} | Đạt chuẩn phẳng: ${this.state.passCount} | Không gian khác: ${this.state.notBedroomCount}.`;
      this.addLog('success', this.state.step);

      this.activityLog?.record({
        step: 'agoda-sorter',
        toolName: 'Kiểm tra Ga Giường Agoda',
        targetName:
          this.state.hotelTitle ||
          `Agoda #${this.state.propertyId || 'Extranet'}`,
        inputSummary: `${roomSections.length} khối phòng • ${items.length} ảnh`,
        statsText: `Nhăn rõ: ${this.state.failCount} | Gợn sóng: ${this.state.warnCount} | Phẳng chuẩn: ${this.state.passCount} | Khác: ${this.state.notBedroomCount}`,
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

  /**
   * 1-click manual override marking a photo clean & removing it from defect targets.
   */
  markPhotoAsPass(photoId: string): BeddingAuditState {
    const cleanId = (photoId || '').trim();
    if (!cleanId) {
      throw new BadRequestException('Thiếu photoId cần đánh dấu đạt chuẩn.');
    }
    const target = this.state.items.find(
      (it) =>
        it.id === cleanId ||
        it.uniquePhotoKey === cleanId ||
        it.photoId === cleanId,
    );
    if (!target) {
      throw new BadRequestException(
        `Không tìm thấy ảnh "${cleanId}" trong kết quả quét hiện tại.`,
      );
    }

    target.hasBed = true;
    target.status = 'pass_flat';
    target.severityLevel = 0;
    target.flatnessScore = Math.max(92, target.flatnessScore);
    target.zones = [];
    target.issueVi = 'Đã duyệt tay đạt chuẩn phẳng';
    target.manualOverridePass = true;

    this.recomputeSummaryMetrics();
    this.addLog(
      'info',
      `✅ Duyệt tay Đạt chuẩn phẳng: ${target.roomBaseName} • Ảnh #${target.indexInRoom}`,
    );
    this.emitState();
    return this.getState();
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
      const matched = this.state.items.filter(
        (it) => wanted.has(it.id) || wanted.has(it.uniquePhotoKey),
      );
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
   * Reads the bottom selection floating bar count (`XX selected` / `XX đã chọn`) on Agoda Extranet.
   */
  private async readBottomSelectionBarCount(page: Page): Promise<number> {
    return page
      .evaluate(() => {
        const vh = window.innerHeight || 760;
        const els = Array.from(
          document.querySelectorAll('div, section, aside, footer'),
        ) as HTMLElement[];

        let bestCount = 0;
        for (const el of els) {
          const r = el.getBoundingClientRect();
          if (r.width < 120 || r.height <= 0 || r.height > 150) continue;
          if (r.bottom < vh - 150 || r.top < vh * 0.5) continue;
          const txt = (el.innerText || el.textContent || '')
            .replace(/\s+/g, ' ')
            .trim();
          if (!txt || txt.length > 220) continue;
          const m = txt.match(/(\d+)\s*(?:selected|đã chọn|ảnh đã chọn)/i);
          if (m?.[1]) {
            bestCount = Math.max(bestCount, Number(m[1]));
          }
        }
        return bestCount;
      })
      .catch(() => 0);
  }

  /**
   * Resets Agoda's bottom floating selection bar to `0 selected` by clicking ONLY
   * the rightmost close `X` button on that bar (strictly avoiding Delete / Select All / Tag).
   */
  private async clearAgodaBottomSelectionBar(page: Page): Promise<number> {
    for (let attempt = 0; attempt < 2; attempt++) {
      const currentCount = await this.readBottomSelectionBarCount(page);
      if (currentCount === 0) return 0;

      const closePoint = await page
        .evaluate(() => {
          const vh = window.innerHeight || 760;
          const vw = window.innerWidth || 1280;
          const unsafeActionRe =
            /chọn tất cả|select all|bỏ chọn tất|deselect all|gắn thẻ|tag|xóa|xoá|delete|trash|remove/i;

          const bars = (
            Array.from(
              document.querySelectorAll('div, section, aside, footer'),
            ) as HTMLElement[]
          ).filter((el) => {
            const r = el.getBoundingClientRect();
            if (r.width < 160 || r.height <= 0 || r.height > 150) return false;
            if (r.bottom < vh - 150 || r.top < vh * 0.5) return false;
            const txt = (el.innerText || el.textContent || '').trim();
            return /(\d+)\s*(?:selected|đã chọn|ảnh đã chọn)/i.test(txt);
          });

          bars.sort((a, b) => {
            const ra = a.getBoundingClientRect();
            const rb = b.getBoundingClientRect();
            return ra.width * ra.height - rb.width * rb.height;
          });

          const bar = bars[0];
          if (bar) {
            const br = bar.getBoundingClientRect();
            const btns = Array.from(
              bar.querySelectorAll('button, [role="button"], a'),
            ) as HTMLElement[];

            const safeRightBtns = btns
              .map((b) => ({
                b,
                r: b.getBoundingClientRect(),
                meta: [
                  b.innerText || '',
                  b.getAttribute('aria-label') || '',
                  b.getAttribute('title') || '',
                  b.getAttribute('data-testid') || '',
                ]
                  .join(' ')
                  .trim(),
              }))
              .filter(({ r, meta }) => {
                if (r.width <= 0 || r.height <= 0) return false;
                if (unsafeActionRe.test(meta)) return false;
                return r.left >= br.left + br.width * 0.65;
              })
              .sort((a, b) => b.r.right - a.r.right);

            if (safeRightBtns.length > 0) {
              const target = safeRightBtns[0].r;
              return {
                x: target.left + target.width / 2,
                y: target.top + target.height / 2,
              };
            }
          }

          const globalRightBtns = (
            Array.from(
              document.querySelectorAll('button, [role="button"]'),
            ) as HTMLElement[]
          )
            .map((b) => ({
              r: b.getBoundingClientRect(),
              meta: [
                b.innerText || '',
                b.getAttribute('aria-label') || '',
                b.getAttribute('title') || '',
              ]
                .join(' ')
                .trim(),
            }))
            .filter(({ r, meta }) => {
              if (r.width <= 0 || r.height <= 0 || r.width > 64 || r.height > 64) {
                return false;
              }
              if (unsafeActionRe.test(meta)) return false;
              return r.bottom > vh - 120 && r.left > vw * 0.75;
            })
            .sort((a, b) => b.r.right - a.r.right);

          if (globalRightBtns.length > 0) {
            const target = globalRightBtns[0].r;
            return {
              x: target.left + target.width / 2,
              y: target.top + target.height / 2,
            };
          }

          return null;
        })
        .catch(() => null);

      if (closePoint) {
        await page.mouse.click(closePoint.x, closePoint.y).catch(() => undefined);
        await this.interruptibleSleep(450);
      }
    }

    return this.readBottomSelectionBarCount(page);
  }

  /**
   * Strict 4-Step Safe Agoda Selection:
   * 1. Pre-flight check on invariant `uniquePhotoKey` (`>= 20` chars).
   * 2. Reset Agoda selection bar to `0 selected` via the rightmost close `X` button.
   * 3. Click ONLY exact `uniquePhotoKey` matches ONCE (hard-capped at `clicked <= targetKeys.size`).
   * 4. Post-flight verification + mandatory auto-rollback to `0 selected` if count exceeds target.
   */
  async selectWrinkledOnAgoda(
    dto: SelectWrinkledOnAgodaDto,
  ): Promise<SelectWrinkledOnAgodaResponse> {
    this.assertNotBusy();
    const targets = this.resolveTargetItems(
      dto?.photoIds,
      dto?.includeWarn ?? true,
    );

    // STEP 1: Pre-flight check
    const targetKeys = new Set(
      targets
        .map((t) =>
          extractUniquePhotoKey(
            t.uniquePhotoKey || t.canonicalUrlKey || t.rawUrl || t.highResUrl,
          ),
        )
        .filter((k) => k.length >= 20),
    );

    if (targetKeys.size === 0) {
      return {
        ok: false,
        rolledBack: false,
        selectedCount: 0,
        uncheckedCount: 0,
        notFoundCount: targets.length,
        totalRequested: 0,
        message:
          'Không có mã hash URL hợp lệ (>= 20 ký tự) để tích chọn an toàn trên Agoda.',
      };
    }

    const prevStatus = this.state.status;
    this.stopRequested = false;
    this.state.status = 'selecting';
    this.state.step = `☑️ [An toàn] Đang định vị & tích đúng ${targetKeys.size} ảnh lỗi trên Chrome Agoda...`;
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

      // STEP 2: Reset bottom bar to `0 selected`
      const remainingBeforeClear = await this.clearAgodaBottomSelectionBar(
        session.page,
      );
      if (remainingBeforeClear > 0) {
        throw new BadRequestException(
          `Không thể reset thanh chọn Agoda về 0 (vẫn còn ${remainingBeforeClear} selected). Hãy bấm nút X trên thanh dưới đáy Agoda rồi thử lại.`,
        );
      }

      // STEP 3: Scroll room area and click strictly matching cards (hard cap <= targetKeys.size)
      await session.page
        .evaluate(() => window.scrollTo(0, 0))
        .catch(() => undefined);
      await this.interruptibleSleep(200);

      const alreadyClickedKeys = new Set<string>();
      const scrollDeadline = Date.now() + 90_000;
      let firstClickedScrollY: number | null = null;

      for (let tick = 0; tick < 140; tick++) {
        this.checkStop();
        if (alreadyClickedKeys.size >= targetKeys.size) break;
        if (Date.now() > scrollDeadline) break;

        const remainingKeysArr = Array.from(targetKeys).filter(
          (k) => !alreadyClickedKeys.has(k),
        );
        if (remainingKeysArr.length === 0) break;

        const viewScan = await session.page.evaluate(
          (wantedKeys: string[]) => {
            const wantedSet = new Set(wantedKeys);
            const extractKeyInline = (rawUrl: string): string => {
              const clean = String(rawUrl || '').trim();
              if (!clean || clean.startsWith('data:') || clean.startsWith('blob:')) {
                return '';
              }
              if (/(logo|avatar|icon|sprite|flag|placeholder|\.svg($|\?))/i.test(clean)) {
                return '';
              }
              try {
                const parsed = new URL(clean, 'https://portal.agoda.com');
                const host = parsed.hostname.toLowerCase();
                let pathname = parsed.pathname.toLowerCase().replace(/\/+$/, '');
                if (host.includes('bstatic.com')) {
                  pathname = pathname.replace(
                    /\/(?:max\d+(?:x\d+)?|square\d+)\//i,
                    '/img/',
                  );
                }
                const lastSeg = pathname.split('/').filter(Boolean).pop() || '';
                const hasExt = /\.(?:jpe?g|png|webp|avif|bmp|heic)$/i.test(lastSeg);
                const hasHash =
                  /[a-z0-9_-]{8,}/i.test(lastSeg) && !/^\d+$/.test(lastSeg);
                if (!lastSeg || (!hasExt && !hasHash) || pathname.length < 20) {
                  return '';
                }
                return pathname;
              } catch {
                return '';
              }
            };

            const propHeadingRe =
              /^(?:Ảnh cơ sở lưu trú|Property photos?|Hình ảnh chỗ nghỉ|Ảnh khách sạn|Hotel photos?)\s*(?:\(\s*(\d+)\s*\))?$/i;
            const roomStartRe =
              /^(?:Ảnh phòng|Room photos?)\s*(?:\(\s*(\d+)\s*\))?$/i;

            let propBottom = -1;
            let roomTop = -1;
            const textNodes = Array.from(
              document.querySelectorAll('h1, h2, h3, h4, h5, [role="heading"], div, span, p'),
            ) as HTMLElement[];

            for (const el of textNodes) {
              if (el.children.length > 3) continue;
              const txt = (el.innerText || el.textContent || '')
                .replace(/\s+/g, ' ')
                .trim();
              if (!txt || txt.length > 100) continue;
              const r = el.getBoundingClientRect();
              if (r.width <= 0 || r.height <= 0 || r.height > 90) continue;
              const absT = r.top + window.scrollY;
              if (propHeadingRe.test(txt)) {
                propBottom = Math.max(propBottom, absT);
              } else if (roomStartRe.test(txt)) {
                roomTop = roomTop === -1 ? absT : Math.min(roomTop, absT);
              }
            }

            const matched: string[] = [];
            const imgs = Array.from(
              document.querySelectorAll('img'),
            ) as HTMLImageElement[];

            for (const img of imgs) {
              if (img.closest('header, nav, footer, .navbar, [role="dialog"]')) {
                continue;
              }
              const ir = img.getBoundingClientRect();
              if (ir.width < 80 || ir.height < 55 || ir.width > 720 || ir.height > 620) {
                continue;
              }
              const absImgTop = ir.top + window.scrollY;
              if (roomTop >= 0 && absImgTop < roomTop - 10) continue;
              if (roomTop === -1 && propBottom >= 0 && absImgTop < propBottom + 20) {
                continue;
              }

              const src = (
                img.currentSrc ||
                img.src ||
                img.getAttribute('data-src') ||
                ''
              ).trim();
              const k = extractKeyInline(src);
              if (k && wantedSet.has(k) && !matched.includes(k)) {
                matched.push(k);
              }
            }
            return { matched, roomTop, propBottom };
          },
          remainingKeysArr,
        );

        const matchingKeysInView = viewScan.matched;
        const boundRoomTop = viewScan.roomTop;
        const boundPropBottom = viewScan.propBottom;

        for (const keyToClick of matchingKeysInView) {
          this.checkStop();
          if (alreadyClickedKeys.size >= targetKeys.size) break;
          if (alreadyClickedKeys.has(keyToClick)) continue;

          const preparedClick = await session.page.evaluate(
            (arg: { targetKey: string; roomTop: number; propBottom: number }) => {
              const extractKeyInline = (rawUrl: string): string => {
                const clean = String(rawUrl || '').trim();
                if (!clean || clean.startsWith('data:') || clean.startsWith('blob:')) {
                  return '';
                }
                try {
                  const parsed = new URL(clean, 'https://portal.agoda.com');
                  const host = parsed.hostname.toLowerCase();
                  let pathname = parsed.pathname.toLowerCase().replace(/\/+$/, '');
                  if (host.includes('bstatic.com')) {
                    pathname = pathname.replace(
                      /\/(?:max\d+(?:x\d+)?|square\d+)\//i,
                      '/img/',
                    );
                  }
                  return pathname;
                } catch {
                  return '';
                }
              };

              const imgs = Array.from(
                document.querySelectorAll('img'),
              ) as HTMLImageElement[];

              for (const img of imgs) {
                if (img.closest('header, nav, footer, .navbar, [role="dialog"]')) {
                  continue;
                }
                const ir = img.getBoundingClientRect();
                if (ir.width < 80 || ir.height < 55 || ir.width > 720 || ir.height > 620) {
                  continue;
                }
                const absImgTop = ir.top + window.scrollY;
                if (arg.roomTop >= 0 && absImgTop < arg.roomTop - 10) continue;
                if (arg.roomTop === -1 && arg.propBottom >= 0 && absImgTop < arg.propBottom + 20) {
                  continue;
                }
                const src = (
                  img.currentSrc ||
                  img.src ||
                  img.getAttribute('data-src') ||
                  ''
                ).trim();
                if (extractKeyInline(src) !== arg.targetKey) continue;

                let cardRoot: HTMLElement = img.parentElement || img;
                let cur: HTMLElement | null = img.parentElement;
                for (let s = 0; s < 6 && cur; s++) {
                  if (cur === document.body || cur === document.documentElement) break;
                  const cr = cur.getBoundingClientRect();
                  if (cr.width <= ir.width * 1.9 && cr.height <= ir.height * 2.1) {
                    if (cur.querySelectorAll('img').length > 1) break;
                    cardRoot = cur;
                    cur = cur.parentElement;
                  } else {
                    break;
                  }
                }

                cardRoot.scrollIntoView({
                  block: 'center',
                  behavior: 'instant' as ScrollBehavior,
                });
                return true;
              }
              return false;
            },
            {
              targetKey: keyToClick,
              roomTop: boundRoomTop,
              propBottom: boundPropBottom,
            },
          );

          if (!preparedClick) continue;
          await this.interruptibleSleep(180);

          const clickInfo = await session.page.evaluate(
            (arg: { targetKey: string; roomTop: number; propBottom: number }) => {
              const extractKeyInline = (rawUrl: string): string => {
                const clean = String(rawUrl || '').trim();
                if (!clean || clean.startsWith('data:') || clean.startsWith('blob:')) {
                  return '';
                }
                try {
                  const parsed = new URL(clean, 'https://portal.agoda.com');
                  const host = parsed.hostname.toLowerCase();
                  let pathname = parsed.pathname.toLowerCase().replace(/\/+$/, '');
                  if (host.includes('bstatic.com')) {
                    pathname = pathname.replace(
                      /\/(?:max\d+(?:x\d+)?|square\d+)\//i,
                      '/img/',
                    );
                  }
                  return pathname;
                } catch {
                  return '';
                }
              };

              const imgs = Array.from(
                document.querySelectorAll('img'),
              ) as HTMLImageElement[];

              for (const img of imgs) {
                if (img.closest('header, nav, footer, .navbar, [role="dialog"]')) {
                  continue;
                }
                const ir = img.getBoundingClientRect();
                if (ir.width < 80 || ir.height < 55 || ir.width > 720 || ir.height > 620) {
                  continue;
                }
                const absImgTop = ir.top + window.scrollY;
                if (arg.roomTop >= 0 && absImgTop < arg.roomTop - 10) continue;
                if (arg.roomTop === -1 && arg.propBottom >= 0 && absImgTop < arg.propBottom + 20) {
                  continue;
                }
                const src = (
                  img.currentSrc ||
                  img.src ||
                  img.getAttribute('data-src') ||
                  ''
                ).trim();
                if (extractKeyInline(src) !== arg.targetKey) continue;

                let cardRoot: HTMLElement = img.parentElement || img;
                let cur: HTMLElement | null = img.parentElement;
                for (let s = 0; s < 6 && cur; s++) {
                  if (cur === document.body || cur === document.documentElement) break;
                  const cr = cur.getBoundingClientRect();
                  if (cr.width <= ir.width * 1.9 && cr.height <= ir.height * 2.1) {
                    if (cur.querySelectorAll('img').length > 1) break;
                    cardRoot = cur;
                    cur = cur.parentElement;
                  } else {
                    break;
                  }
                }

                const vh = window.innerHeight || 760;
                let cr = cardRoot.getBoundingClientRect();
                if (cr.top < 150) {
                  window.scrollBy({
                    top: cr.top - 180,
                    behavior: 'instant' as ScrollBehavior,
                  });
                  cr = cardRoot.getBoundingClientRect();
                } else if (cr.bottom > vh - 120) {
                  window.scrollBy({
                    top: cr.bottom - (vh - 150),
                    behavior: 'instant' as ScrollBehavior,
                  });
                  cr = cardRoot.getBoundingClientRect();
                }

                if (cr.top < 120 || cr.bottom > vh - 100) {
                  return null;
                }

                const unsafeRe = /delete|remove|trash|xóa|xoá|bin|discard/i;
                const topLeftCheckboxes = (
                  Array.from(
                    cardRoot.querySelectorAll('input[type="checkbox"], [role="checkbox"]'),
                  ) as HTMLElement[]
                ).filter((cb) => {
                  const meta = [
                    cb.getAttribute('aria-label') || '',
                    cb.getAttribute('title') || '',
                    cb.getAttribute('data-testid') || '',
                    cb.textContent || '',
                  ].join(' ');
                  if (unsafeRe.test(meta)) return false;
                  const br = cb.getBoundingClientRect();
                  return (
                    br.width > 0 &&
                    br.height > 0 &&
                    br.left <= cr.left + 44 &&
                    br.top <= cr.top + 44
                  );
                });

                let clickX = cr.left + 20;
                let clickY = cr.top + 20;
                let alreadyChecked = false;

                if (topLeftCheckboxes.length > 0) {
                  const cb = topLeftCheckboxes[0];
                  const br = cb.getBoundingClientRect();
                  clickX = br.left + br.width / 2;
                  clickY = br.top + br.height / 2;
                  alreadyChecked =
                    cb instanceof HTMLInputElement
                      ? cb.checked
                      : cb.getAttribute('aria-checked') === 'true' ||
                        Boolean(cb.querySelector('input:checked'));
                }

                return {
                  clickX,
                  clickY,
                  hoverX: cr.left + cr.width * 0.5,
                  hoverY: cr.top + cr.height * 0.5,
                  alreadyChecked,
                  scrollY: window.scrollY,
                };
              }
              return null;
            },
            {
              targetKey: keyToClick,
              roomTop: boundRoomTop,
              propBottom: boundPropBottom,
            },
          );

          if (!clickInfo) continue;

          await this.keepAwake?.pauseJiggleFor(3000);
          await session.page.mouse
            .move(clickInfo.hoverX, clickInfo.hoverY)
            .catch(() => undefined);
          await this.interruptibleSleep(100);

          if (!clickInfo.alreadyChecked) {
            await session.page.mouse
              .click(clickInfo.clickX, clickInfo.clickY)
              .catch(() => undefined);
            await this.interruptibleSleep(180);
          }

          alreadyClickedKeys.add(keyToClick);
          if (firstClickedScrollY === null) {
            firstClickedScrollY = clickInfo.scrollY;
          }

          if (alreadyClickedKeys.size >= targetKeys.size) break;
        }

        if (alreadyClickedKeys.size >= targetKeys.size) break;

        const atBottom = await session.page
          .evaluate(() => {
            const docH = Math.max(
              document.documentElement.scrollHeight,
              document.body?.scrollHeight || 0,
            );
            const vh = window.innerHeight || 760;
            const done = window.scrollY + vh >= docH - 30;
            if (!done) {
              window.scrollBy({
                top: 450,
                behavior: 'instant' as ScrollBehavior,
              });
            }
            return done;
          })
          .catch(() => true);

        if (atBottom) break;
        await this.interruptibleSleep(250);
      }

      // STEP 4: Post-flight verification & Mandatory Auto-Rollback
      await this.interruptibleSleep(400);
      const actualSelected = await this.readBottomSelectionBarCount(
        session.page,
      );
      const notFoundCount = Math.max(
        0,
        targetKeys.size - alreadyClickedKeys.size,
      );

      if (actualSelected > targetKeys.size) {
        await this.clearAgodaBottomSelectionBar(session.page);
        await session.page.bringToFront().catch(() => undefined);

        const warnMsg = `⚠️ Phát hiện Agoda tích chọn ${actualSelected} ảnh (vượt quá giới hạn ${targetKeys.size} ảnh mục tiêu) — Hệ thống đã TỰ ĐỘNG HỦY CHỌN VỀ 0 để bảo vệ an toàn dữ liệu!`;
        this.state.status = prevStatus === 'selecting' ? 'ready' : prevStatus;
        this.state.lastSelectedOnAgodaCount = 0;
        this.state.step = warnMsg;
        this.addLog('warn', warnMsg);
        this.emitState();

        return {
          ok: false,
          rolledBack: true,
          actualBeforeRollback: actualSelected,
          selectedCount: 0,
          uncheckedCount: 0,
          notFoundCount,
          totalRequested: targetKeys.size,
          message: warnMsg,
        };
      }

      if (firstClickedScrollY !== null) {
        await session.page
          .evaluate((y) => window.scrollTo(0, y), firstClickedScrollY)
          .catch(() => undefined);
      }

      await session.page.bringToFront().catch(() => undefined);

      const ok = actualSelected === targetKeys.size;
      const msg = ok
        ? `✅ Đã tích chọn chính xác ${actualSelected}/${targetKeys.size} ảnh lỗi trên Agoda Extranet. Chrome đã được đưa lên trước để bạn kiểm tra.`
        : `☑️ Đã tích chọn ${actualSelected}/${targetKeys.size} ảnh trên Agoda${
            notFoundCount > 0 ? ` (không thấy ${notFoundCount} ảnh trên DOM)` : ''
          }.`;

      this.state.status = prevStatus === 'selecting' ? 'ready' : prevStatus;
      this.state.lastSelectedOnAgodaCount = actualSelected;
      this.state.step = msg;
      this.addLog(ok ? 'success' : 'warn', msg);
      this.emitState();

      return {
        ok,
        rolledBack: false,
        selectedCount: actualSelected,
        uncheckedCount: 0,
        notFoundCount,
        totalRequested: targetKeys.size,
        message: msg,
      };
    } catch (err) {
      if (this.stopRequested) {
        this.state.status = 'stopped';
        this.state.step =
          'Đã dừng tiến trình tích chọn ảnh ga giường trên Agoda.';
        this.emitState();
      } else {
        this.state.status = 'ready';
        this.emitState();
      }
      throw err;
    } finally {
      if (session) {
        await session.cdpSession?.detach().catch(() => undefined);
        await session.browser.close().catch(() => undefined);
      }
    }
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

      if (this.stopRequested) {
        throw new Error('__STOPPED__');
      }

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
      if (this.stopRequested) {
        this.state.status = 'stopped';
        this.state.step =
          'Đã dừng tiến trình xuất ảnh ga giường theo yêu cầu.';
      } else {
        this.state.status = 'ready';
      }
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
