import { Injectable, Logger, Optional } from '@nestjs/common';
import axios from 'axios';
import { CDPSession, Page } from 'playwright-core';
import sharp from 'sharp';
import { SelectorRegistryService } from '../../selectors/selector-registry.service';
import {
  buildSectionId,
  extractAgodaPhotoIdFromUrl,
  parseSectionHeadingText,
} from '../agoda-sorter.utils';
import { BeddingAuditPhotoItem } from '../bedding-auditor.types';
import {
  extractUniquePhotoKey,
  filterRoomSectionsOnly,
  pickBestUrlFromSrcset,
  toAgodaLightThumbUrl,
  upgradeAgodaUrlToHighRes,
} from '../bedding-auditor.utils';
import {
  AGODA_CHROME_UA,
  BeddingHostCallbacks,
  ScannedDomCard,
  ScannedDomSection,
} from './agoda-subservice.types';

const CHROME_UA = AGODA_CHROME_UA;

@Injectable()
export class BeddingAuditRunnerSubservice {
  private readonly logger = new Logger(BeddingAuditRunnerSubservice.name);

  constructor(
    @Optional() private readonly selectors?: SelectorRegistryService,
  ) {}

  async applyAgodaCdpBoost(page: Page): Promise<CDPSession | null> {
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

  async isAgodaLoginRequired(page: Page): Promise<boolean> {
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

  async ensureAllPhotosTabActive(page: Page, host?: BeddingHostCallbacks): Promise<string> {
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

    await host?.interruptibleSleep(600);
    return title || 'Agoda Property';
  }

  async snapshotDomSectionsForAudit(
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

  async scanRoomSectionsForAudit(page: Page, host: BeddingHostCallbacks): Promise<{
    roomSections: ScannedDomSection[];
    items: BeddingAuditPhotoItem[];
  }> {
    await page.evaluate(() => window.scrollTo(0, 0)).catch(() => undefined);
    await host?.interruptibleSleep(250);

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
      host.checkStop();
      if (Date.now() > scanDeadline) break;

      const snap = await this.snapshotDomSectionsForAudit(page);
      mergeRoomSnapshot(snap);

      const countNow = globalRoomCards.size;
      const expectedTotal = computeExpectedTotal();

      host.setStep?.(`Đang cuộn gom ảnh phòng: ${countNow}${
        expectedTotal > 0 ? `/${expectedTotal}` : ''
      } ảnh (${sectionMetaByTitle.size} khối phòng)...`);
      if (tick % 3 === 0) {
        host.emitState();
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

      await host?.interruptibleSleep(300);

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
      host.addLog(
        'info',
        `Đã gom ${globalRoomCards.size}/${expectedAfterDown} ảnh khi cuộn xuống — thực hiện cuộn quét ngược bổ sung...`,
      );
      for (let tick = 0; tick < 100; tick++) {
        host.checkStop();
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
        await host?.interruptibleSleep(300);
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

    host.setExpectedCountsClear?.();
    const items: BeddingAuditPhotoItem[] = [];

    for (const sec of roomSections) {
      if (sec.expectedCount) {
        host.setExpectedCount?.(sec.sectionId, sec.expectedCount);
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
    host.addLog(
      'info',
      `Đối chiếu: Thu thập được ${items.length}${
        totalExpected > 0 ? `/${totalExpected}` : ''
      } ảnh thuộc ${roomSections.length} khối phòng (${roomSections
        .map((s) => `${s.sectionTitle}: ${s.cards.length}`)
        .join(', ')}).`,
    );

    return { roomSections, items };
  }

  async downloadAndNormalizeHighResJpeg(item: BeddingAuditPhotoItem,
    signal: AbortSignal,
    maxEdge = 960,
    quality = 84, host: BeddingHostCallbacks): Promise<Buffer | null> {
    const urls = Array.from(
      new Set([item.highResUrl, item.rawUrl].filter(Boolean)),
    );
    let rawBuf: Buffer | null = null;

    for (const u of urls) {
      if (host.isStopRequested() || signal.aborted) return null;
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

  async readBottomSelectionBarCount(page: Page): Promise<number> {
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

  async clearAgodaBottomSelectionBar(page: Page, host: BeddingHostCallbacks): Promise<number> {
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
        await host?.interruptibleSleep(450);
      }
    }

    return this.readBottomSelectionBarCount(page);
  }
}
