import { Injectable, Logger, Optional } from '@nestjs/common';
import { Page } from 'playwright';
import { KeepAwakeJigglerService } from '../../overnight-mode/keep-awake-jiggler.service';
import { SelectorRegistryService } from '../../selectors/selector-registry.service';
import { AgodaPhotoItem } from '../agoda-sorter.types';
import {
  auditSectionOrderMatch,
  computeDirectionalDropPoint,
  computeNextLisMoveInstruction,
  normalizePhotoKey,
  verifyLisAnchorMove,
  verifyStrictTargetMove,
} from '../agoda-sorter.utils';
import { AgodaDomScannerSubservice } from './agoda-dom-scanner.subservice';
import {
  AgodaHostCallbacks,
  AgodaSessionHandle,
  RawDomAgodaCard,
  RawDomAgodaSection,
} from './agoda-subservice.types';

@Injectable()
export class AgodaDragExecutorSubservice {
  private readonly logger = new Logger(AgodaDragExecutorSubservice.name);

  constructor(
    private readonly domScanner: AgodaDomScannerSubservice,
    @Optional() private readonly keepAwake?: KeepAwakeJigglerService,
    @Optional() private readonly selectors?: SelectorRegistryService,
  ) {}

  findCardInLiveDom(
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

  resolveMatchingLiveSection(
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

  async scrollSectionCardIntoSafeViewport(page: Page,
    absTop: number, host: AgodaHostCallbacks): Promise<void> {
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
    await host.interruptibleSleep(120);
  }

  async locateSectionCardPairRects(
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

  async inspectCardDragType(
    page: Page,
    params: { sectionDomIndex: number; expectedCardKeys: string[] },
  ): Promise<{
    preferredProtocol: 'html5' | 'pointer';
    hasDraggableAttr: boolean;
    hasReactDragHandlers: boolean;
    hasPointerHandlers: boolean;
    summary: string;
  }> {
    return page
      .evaluate(({ sectionDomIndex }) => {
        const activeGrid = document.querySelector(
          '[data-his-active-grid="1"]',
        ) as HTMLElement | null;
        const imgs = Array.from(
          (activeGrid || document).querySelectorAll('img'),
        ) as HTMLImageElement[];
        const targetImg = imgs.find((im) => {
          if (im.closest('header, nav, footer, [role="dialog"]')) return false;
          const r = im.getBoundingClientRect();
          return r.width >= 95 && r.height >= 70 && r.width <= 680;
        });
        if (!targetImg) {
          return {
            preferredProtocol: 'pointer' as const,
            hasDraggableAttr: false,
            hasReactDragHandlers: false,
            hasPointerHandlers: false,
            summary: 'Không tìm thấy thẻ mẫu (mặc định pointer)',
          };
        }

        let hasDraggableAttr = false;
        let hasReactDragHandlers = false;
        let hasPointerHandlers = false;
        const detectedAttrs: string[] = [];

        const scanPropsObject = (propsObj: Record<string, unknown> | undefined) => {
          if (!propsObj || typeof propsObj !== 'object') return;
          if (
            typeof propsObj.onDragStart === 'function' ||
            typeof propsObj.onDragOver === 'function' ||
            typeof propsObj.onDrop === 'function' ||
            typeof propsObj.onDragEnter === 'function'
          ) {
            hasReactDragHandlers = true;
            if (!detectedAttrs.includes('React:onDrag*')) {
              detectedAttrs.push('React:onDrag*');
            }
          }
          if (
            typeof propsObj.onPointerDown === 'function' ||
            typeof propsObj.onMouseDown === 'function'
          ) {
            hasPointerHandlers = true;
            if (!detectedAttrs.includes('React:onPointer/MouseDown')) {
              detectedAttrs.push('React:onPointer/MouseDown');
            }
          }
        };

        let cur: Element | null = targetImg;
        for (let up = 0; up < 7 && cur && cur !== document.body; up++) {
          const isNativeMediaTag = cur.tagName === 'IMG' || cur.tagName === 'A';
          if (
            !isNativeMediaTag &&
            (cur.getAttribute('draggable') === 'true' ||
              (cur as HTMLElement).draggable === true)
          ) {
            hasDraggableAttr = true;
            if (!detectedAttrs.includes('draggable="true"')) {
              detectedAttrs.push('draggable="true"');
            }
          }
          if (cur.hasAttribute('data-rbd-draggable-id')) {
            hasPointerHandlers = true;
            if (!detectedAttrs.includes('data-rbd-draggable-id')) {
              detectedAttrs.push('data-rbd-draggable-id');
            }
          }
          if (cur.getAttribute('aria-roledescription') === 'sortable') {
            hasPointerHandlers = true;
            if (!detectedAttrs.includes('aria-roledescription="sortable"')) {
              detectedAttrs.push('aria-roledescription="sortable"');
            }
          }
          for (const k of Object.keys(cur)) {
            if (k.startsWith('__reactProps$')) {
              scanPropsObject(
                (cur as unknown as Record<string, unknown>)[k] as
                  | Record<string, unknown>
                  | undefined,
              );
            } else if (k.startsWith('__reactFiber$')) {
              let fiber = (cur as unknown as Record<string, unknown>)[k] as
                | Record<string, unknown>
                | null
                | undefined;
              for (let depth = 0; depth < 4 && fiber; depth++) {
                scanPropsObject(
                  (fiber.memoizedProps || fiber.pendingProps) as
                    | Record<string, unknown>
                    | undefined,
                );
                fiber = fiber.return as Record<string, unknown> | null | undefined;
              }
            }
          }
          cur = cur.parentElement;
        }

        const preferredProtocol: 'html5' | 'pointer' =
          hasDraggableAttr || hasReactDragHandlers ? 'html5' : 'pointer';
        return {
          preferredProtocol,
          hasDraggableAttr,
          hasReactDragHandlers,
          hasPointerHandlers,
          summary:
            detectedAttrs.length > 0
              ? `${preferredProtocol.toUpperCase()} (${Array.from(new Set(detectedAttrs)).join(', ')})`
              : `${preferredProtocol.toUpperCase()} (mặc định DOM @ idx ${sectionDomIndex})`,
        };
      }, params)
      .catch(() => ({
        preferredProtocol: 'pointer' as const,
        hasDraggableAttr: false,
        hasReactDragHandlers: false,
        hasPointerHandlers: false,
        summary: 'POINTER (mặc định khi dò DOM lỗi)',
      }));
  }

  async disableNativeOsDrag(page: Page): Promise<void> {
    if (!page || page.isClosed()) return;
    await page
      .evaluate(() => {
        const w = window as unknown as {
          __blockNativeDrag?: (e: Event) => void;
          __hisSavedDraggableStates?: Array<{
            el: HTMLElement;
            hadAttr: boolean;
            attrVal: string | null;
            propVal: boolean;
          }>;
        };

        if (!w.__blockNativeDrag) {
          w.__blockNativeDrag = (e: Event) => {
            e.preventDefault();
            e.stopImmediatePropagation();
          };
        }

        document.removeEventListener('dragstart', w.__blockNativeDrag, true);
        window.removeEventListener('dragstart', w.__blockNativeDrag, true);
        document.addEventListener('dragstart', w.__blockNativeDrag, true);
        window.addEventListener('dragstart', w.__blockNativeDrag, true);

        if (!document.getElementById('__his_no_native_drag_css')) {
          const st = document.createElement('style');
          st.id = '__his_no_native_drag_css';
          st.textContent =
            '[data-his-active-grid="1"], [data-his-active-grid="1"] * { -webkit-user-drag: none !important; user-select: none !important; }';
          (document.head || document.documentElement).appendChild(st);
        }

        if (!Array.isArray(w.__hisSavedDraggableStates)) {
          const gridRoot =
            (document.querySelector('[data-his-active-grid="1"]') as HTMLElement | null) ||
            document.body;
          const saved: Array<{
            el: HTMLElement;
            hadAttr: boolean;
            attrVal: string | null;
            propVal: boolean;
          }> = [];
          if (gridRoot) {
            const targets = Array.from(
              gridRoot.querySelectorAll('img, a, [draggable], [data-rbd-draggable-id], [aria-roledescription="sortable"]'),
            ) as HTMLElement[];
            const uniqueTargets = new Set<HTMLElement>(targets);
            Array.from(gridRoot.children).forEach((child) => {
              if (child instanceof HTMLElement) uniqueTargets.add(child);
            });
            uniqueTargets.forEach((el) => {
              const hadAttr = el.hasAttribute('draggable');
              const attrVal = el.getAttribute('draggable');
              const propVal = Boolean(el.draggable);
              if (hadAttr || propVal || el.tagName === 'IMG' || el.tagName === 'A') {
                saved.push({ el, hadAttr, attrVal, propVal });
                el.draggable = false;
                el.setAttribute('draggable', 'false');
              }
            });
          }
          w.__hisSavedDraggableStates = saved;
        }
      })
      .catch(() => undefined);
  }

  async restoreNativeOsDrag(page?: Page | null): Promise<void> {
    if (!page || page.isClosed()) return;
    await page
      .evaluate(() => {
        const w = window as unknown as {
          __blockNativeDrag?: (e: Event) => void;
          __hisSavedDraggableStates?: Array<{
            el: HTMLElement;
            hadAttr: boolean;
            attrVal: string | null;
            propVal: boolean;
          }>;
        };

        if (w.__blockNativeDrag) {
          document.removeEventListener('dragstart', w.__blockNativeDrag, true);
          window.removeEventListener('dragstart', w.__blockNativeDrag, true);
        }

        document.getElementById('__his_no_native_drag_css')?.remove();

        if (Array.isArray(w.__hisSavedDraggableStates)) {
          for (const rec of w.__hisSavedDraggableStates) {
            try {
              if (!rec.el || !rec.el.isConnected) continue;
              if (rec.hadAttr && rec.attrVal !== null) {
                rec.el.setAttribute('draggable', rec.attrVal);
              } else {
                rec.el.removeAttribute('draggable');
              }
              rec.el.draggable = rec.propVal;
            } catch {
              // Bỏ qua nếu phần tử đã bị gỡ khỏi DOM
            }
          }
          delete w.__hisSavedDraggableStates;
        }
      })
      .catch(() => undefined);
  }

  async dispatchHtml5SectionDrag(
    page: Page,
    params: {
      sectionDomIndex: number;
      expectedCardKeys: string[];
      sKey: string;
      dKey: string;
      sPhotoId: string;
      fromIdx?: number;
      dstIdx: number;
      insertSide?: 'before' | 'after';
      dropXRatio?: number;
    },
  ): Promise<{
    dispatched: boolean;
    method: 'html5_event' | 'html5_react' | 'none';
    domChanged: boolean;
  }> {
    return page
      .evaluate(
        async ({
          sectionDomIndex,
          expectedCardKeys,
          sKey,
          dKey,
          sPhotoId,
          fromIdx,
          dstIdx,
          insertSide,
          dropXRatio,
        }) => {
          const pause = (ms: number) =>
            new Promise<void>((resolve) => setTimeout(resolve, ms));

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

          const normKey = (src: string): string => {
            const clean = String(src || '').trim();
            if (!clean) return '';
            let cand = clean;
            if (cand.startsWith('//')) cand = `https:${cand}`;
            else if (
              !/^[a-z][a-z0-9+.-]*:\/\//i.test(cand) &&
              /^[a-z0-9-]+(?:\.[a-z0-9-]+)+\//i.test(cand)
            ) {
              cand = `https://${cand}`;
            }
            try {
              const u = new URL(cand, 'https://portal.agoda.com');
              return `${u.hostname.toLowerCase().replace(/^pix\d+\./, 'pix.').replace(/^q-xx\./, 'pix.')}${u.pathname}`.toLowerCase();
            } catch {
              return clean
                .replace(/^https?:\/\//i, '')
                .split(/[?#]/)[0]
                .replace(/^(?:pix\d+|q-xx)\./i, 'pix.')
                .toLowerCase();
            }
          };

          const scanCurrentGrid = () => {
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
              const src = readImgUrl(img);
              if (!src || /(logo|avatar|icon|sprite|flag|\.svg($|\?))/i.test(src)) {
                continue;
              }
              const ir = img.getBoundingClientRect();
              if (ir.width < 95 || ir.height < 70 || ir.width > 680) continue;
              validImgs.push({ img, rect: ir, src });
            }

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
                if (cur === document.body || cur === document.documentElement) {
                  break;
                }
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
              const cardText = (cardRoot.innerText || cardRoot.textContent || '')
                .replace(/\s+/g, ' ')
                .trim();
              if (
                /^\+?\s*(thêm ảnh|add photo|add photos|tải ảnh lên|upload photo)/i.test(
                  cardText,
                )
              ) {
                continue;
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
                  gridEl: g,
                  top: g.getBoundingClientRect().top + window.scrollY,
                  cards,
                };
              })
              .sort((a, b) => a.top - b.top);

            const keySet = new Set(expectedCardKeys.map((k) => normKey(k)));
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
            return targetSec || null;
          };

          const targetSec = scanCurrentGrid();
          if (!targetSec) {
            return {
              dispatched: false,
              method: 'none' as const,
              domChanged: false,
            };
          }

          const beforeKeys = targetSec.cards.map((c) => c.key);
          const normSKey = normKey(sKey);
          const normDKey = normKey(dKey);
          let sCard = targetSec.cards.find((c) => c.key === normSKey);
          if (!sCard && sPhotoId) {
            sCard = targetSec.cards.find(
              (c) =>
                c.key.includes(sPhotoId) ||
                (c.cardRoot.outerHTML || '').slice(0, 500).includes(sPhotoId),
            );
          }
          const dCard =
            targetSec.cards[dstIdx] ||
            targetSec.cards.find((c) => c.key === normDKey);
          if (!sCard || !dCard || sCard.cardRoot === dCard.cardRoot) {
            return {
              dispatched: false,
              method: 'none' as const,
              domChanged: false,
            };
          }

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

          const isElemVisible = (el: HTMLElement) => {
            const r = el.getBoundingClientRect();
            const vh = window.innerHeight || 720;
            return r.top >= 65 && r.bottom <= vh - 24;
          };
          if (!isElemVisible(sEl)) {
            sEl.scrollIntoView({ block: 'center', behavior: 'instant' });
            await pause(35);
          }
          if (!isElemVisible(dEl)) {
            dEl.scrollIntoView({ block: 'center', behavior: 'instant' });
            await pause(35);
          }

          const resolvedRatio =
            typeof dropXRatio === 'number'
              ? dropXRatio
              : insertSide === 'before' ||
                  (typeof fromIdx === 'number' && fromIdx > dstIdx)
                ? 0.2
                : 0.8;

          const dt = new DataTransfer();
          try {
            dt.effectAllowed = 'move';
            dt.dropEffect = 'move';
            dt.setData('text/plain', sPhotoId || normSKey);
          } catch {
            // Bỏ qua nếu trình duyệt giới hạn effectAllowed
          }
          const sr = sEl.getBoundingClientRect();
          const dr = dEl.getBoundingClientRect();

          const startClientX = sr.left + sr.width * 0.5;
          const startClientY = sr.top + sr.height * 0.55;
          const dropClientX = dr.left + dr.width * resolvedRatio;
          const dropClientY = dr.top + dr.height * 0.55;

          const makeDragEvent = (
            type: string,
            cx: number,
            cy: number,
          ): DragEvent =>
            new DragEvent(type, {
              bubbles: true,
              cancelable: true,
              composed: true,
              view: window,
              dataTransfer: dt,
              clientX: cx,
              clientY: cy,
            });

          sEl.dispatchEvent(makeDragEvent('dragstart', startClientX, startClientY));
          await pause(35);
          dEl.dispatchEvent(makeDragEvent('dragenter', dropClientX, dropClientY));
          await pause(30);
          dEl.dispatchEvent(makeDragEvent('dragover', dropClientX, dropClientY));
          await pause(40);
          dEl.dispatchEvent(makeDragEvent('dragover', dropClientX, dropClientY));
          await pause(30);
          dEl.dispatchEvent(makeDragEvent('drop', dropClientX, dropClientY));
          await pause(30);
          sEl.dispatchEvent(makeDragEvent('dragend', dropClientX, dropClientY));
          await pause(50);

          const hasOrderChanged = (): boolean => {
            const afterSec = scanCurrentGrid();
            if (!afterSec) return false;
            const afterKeys = afterSec.cards.map((c) => c.key);
            if (afterKeys.length !== beforeKeys.length) return true;
            for (let i = 0; i < beforeKeys.length; i++) {
              if (afterKeys[i] !== beforeKeys[i]) return true;
            }
            return false;
          };

          if (hasOrderChanged()) {
            return {
              dispatched: true,
              method: 'html5_event' as const,
              domChanged: true,
            };
          }

          // Fallback Tầng 1B: Gọi trực tiếp bộ handler React từ __reactProps$ / __reactFiber$
          const findReactHandlers = (
            startNode: HTMLElement,
            handlerNames: string[],
          ): Array<{ el: HTMLElement; props: Record<string, unknown> }> => {
            const hits: Array<{ el: HTMLElement; props: Record<string, unknown> }> =
              [];
            let cur: HTMLElement | null = startNode;
            for (let up = 0; up < 5 && cur && cur !== document.body; up++) {
              for (const k of Object.keys(cur)) {
                if (k.startsWith('__reactProps$')) {
                  const p = (cur as unknown as Record<string, unknown>)[k] as
                    | Record<string, unknown>
                    | undefined;
                  if (
                    p &&
                    handlerNames.some((fn) => typeof p[fn] === 'function')
                  ) {
                    hits.push({ el: cur, props: p });
                  }
                } else if (k.startsWith('__reactFiber$')) {
                  let fiber = (cur as unknown as Record<string, unknown>)[k] as
                    | Record<string, unknown>
                    | null
                    | undefined;
                  for (let d = 0; d < 4 && fiber; d++) {
                    const mp = (fiber.memoizedProps || fiber.pendingProps) as
                      | Record<string, unknown>
                      | undefined;
                    if (
                      mp &&
                      handlerNames.some((fn) => typeof mp[fn] === 'function')
                    ) {
                      hits.push({ el: cur, props: mp });
                    }
                    fiber = fiber.return as
                      | Record<string, unknown>
                      | null
                      | undefined;
                  }
                }
              }
              cur = cur.parentElement;
            }
            return hits;
          };

          const srcHandlers = findReactHandlers(sEl, [
            'onDragStart',
            'onDragEnd',
          ]);
          const dstHandlers = findReactHandlers(dEl, [
            'onDragEnter',
            'onDragOver',
            'onDrop',
          ]);

          if (srcHandlers.length === 0 && dstHandlers.length === 0) {
            return {
              dispatched: true,
              method: 'html5_event' as const,
              domChanged: false,
            };
          }

          const buildSyntheticEvent = (
            type: string,
            targetEl: HTMLElement,
            currentTargetEl: HTMLElement,
            cx: number,
            cy: number,
          ) => {
            let defaultPrevented = false;
            let propagationStopped = false;
            const nativeEvt = makeDragEvent(type, cx, cy);
            return {
              type,
              bubbles: true,
              cancelable: true,
              defaultPrevented,
              isDefaultPrevented: () => defaultPrevented,
              preventDefault: () => {
                defaultPrevented = true;
                try {
                  nativeEvt.preventDefault();
                } catch {
                  // ignore
                }
              },
              isPropagationStopped: () => propagationStopped,
              stopPropagation: () => {
                propagationStopped = true;
                try {
                  nativeEvt.stopPropagation();
                } catch {
                  // ignore
                }
              },
              persist: () => undefined,
              dataTransfer: dt,
              clientX: cx,
              clientY: cy,
              pageX: cx + window.scrollX,
              pageY: cy + window.scrollY,
              target: targetEl,
              currentTarget: currentTargetEl,
              nativeEvent: nativeEvt,
            };
          };

          const invokeAll = (
            list: Array<{ el: HTMLElement; props: Record<string, unknown> }>,
            fnName: string,
            type: string,
            targetEl: HTMLElement,
            cx: number,
            cy: number,
          ) => {
            for (const item of list) {
              const fn = item.props[fnName];
              if (typeof fn === 'function') {
                try {
                  (fn as (e: unknown) => void)(
                    buildSyntheticEvent(type, targetEl, item.el, cx, cy),
                  );
                } catch {
                  // Bỏ qua lỗi từ handler đơn lẻ
                }
              }
            }
          };

          invokeAll(
            srcHandlers,
            'onDragStart',
            'dragstart',
            sEl,
            startClientX,
            startClientY,
          );
          await pause(35);
          invokeAll(
            dstHandlers,
            'onDragEnter',
            'dragenter',
            dEl,
            dropClientX,
            dropClientY,
          );
          await pause(30);
          invokeAll(
            dstHandlers,
            'onDragOver',
            'dragover',
            dEl,
            dropClientX,
            dropClientY,
          );
          await pause(40);
          invokeAll(
            dstHandlers,
            'onDragOver',
            'dragover',
            dEl,
            dropClientX,
            dropClientY,
          );
          await pause(30);
          invokeAll(
            dstHandlers,
            'onDrop',
            'drop',
            dEl,
            dropClientX,
            dropClientY,
          );
          await pause(30);
          invokeAll(
            srcHandlers,
            'onDragEnd',
            'dragend',
            sEl,
            dropClientX,
            dropClientY,
          );
          await pause(50);

          return {
            dispatched: true,
            method: 'html5_react' as const,
            domChanged: hasOrderChanged(),
          };
        },
        params,
      )
      .catch(() => ({
        dispatched: false,
        method: 'none' as const,
        domChanged: false,
      }));
  }

  async placeCardAtTargetIndex(session: AgodaSessionHandle,
    params: {
      sectionId: string;
      sectionDomIndex: number;
      expectedCardKeys: string[];
      targetPhotoKeys: string[];
      targetIdx: number;
      desiredKey: string;
      desiredPhotoId: string;
    }, host: AgodaHostCallbacks): Promise<{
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
      host.checkStop();

      const liveSections = await host.withSafePage!(
        session,
        `Đọc DOM bước #${targetIdx + 1}`,
        (page) => this.domScanner.scanLiveAgodaSections(page),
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
      let pair = await host.withSafePage!(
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
        await this.scrollSectionCardIntoSafeViewport(session.page, midY, host);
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

      // Thao tác chuột Pointer an toàn (tắt draggable + chặn dragstart pha capture chống treo Win32 ::DoDragDrop)
      await this.dispatchSafePointerDrag(
        session,
        pt,
        attempt,
        undefined,
        host,
      );
      await host.interruptibleSleep(220);

      lastMethod = 'pointer';

      let afterSections = await host.withSafePage!(
        session,
        `Xác minh sau kéo #${targetIdx + 1}`,
        (page) => this.domScanner.scanLiveAgodaSections(page),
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
        host.addLog(
          'success',
          `Vị trí #${targetIdx + 1}/${targetPhotoKeys.length} chuẩn: kéo từ #${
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
        await host.interruptibleSleep(250);

        afterSections = await this.domScanner.scanLiveAgodaSections(session.page);
        afterSec = this.resolveMatchingLiveSection(
          afterSections,
          sectionId,
          liveSec.domSectionIndex,
          new Set(expectedCardKeys),
        );
        afterKeys = (afterSec?.cards || []).map((c) => normalizePhotoKey(c));
        strict = verifyStrictTargetMove(afterKeys, targetPhotoKeys, targetIdx);

        if (strict.exactMatch) {
          host.addLog(
            'success',
            `Vị trí #${targetIdx + 1}/${targetPhotoKeys.length} chuẩn (HTML5): kéo từ #${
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
        host.addLog(
          'warn',
          `Vị trí trước #${strict.firstBrokenPrefixIdx + 1} bị xô lệch khi xếp #${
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

      host.addLog(
        'warn',
        `Lệch ô (#${fromIdx + 1} rơi vào #${
          strict.actualIndex + 1
        }, cần #${targetIdx + 1}) — đang chỉnh bù (lần ${attempt + 1}/3)...`,
      );
    }

    const finalSections = await this.domScanner.scanLiveAgodaSections(session.page);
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

  async markActiveSectionGrid(
    page: Page,
    params: { sectionDomIndex: number; expectedCardKeys: string[] },
  ): Promise<{
    activeCardCount: number;
    sectionTopAbs: number;
    sectionBottomAbs: number;
  }> {
    return page
      .evaluate(({ sectionDomIndex, expectedCardKeys }) => {
        document.getElementById('__his_fast_dnd')?.remove();
        document
          .querySelectorAll('[data-his-active-grid]')
          .forEach((el) => el.removeAttribute('data-his-active-grid'));
        document
          .querySelectorAll('[data-his-hidden-section]')
          .forEach((el) => el.removeAttribute('data-his-hidden-section'));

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

        const normKey = (src: string): string => {
          const clean = String(src || '').trim();
          if (!clean) return '';
          let cand = clean;
          if (cand.startsWith('//')) cand = `https:${cand}`;
          else if (
            !/^[a-z][a-z0-9+.-]*:\/\//i.test(cand) &&
            /^[a-z0-9-]+(?:\.[a-z0-9-]+)+\//i.test(cand)
          ) {
            cand = `https://${cand}`;
          }
          try {
            const u = new URL(cand, 'https://portal.agoda.com');
            return `${u.hostname.toLowerCase().replace(/^pix\d+\./, 'pix.').replace(/^q-xx\./, 'pix.')}${u.pathname}`.toLowerCase();
          } catch {
            return clean
              .replace(/^https?:\/\//i, '')
              .split(/[?#]/)[0]
              .replace(/^(?:pix\d+|q-xx)\./i, 'pix.')
              .toLowerCase();
          }
        };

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
          const addTile = img.closest('button, [data-testid*="add"], [class*="add-photo"], [class*="upload"]');
          const addText = (addTile?.textContent || img.parentElement?.textContent || '')
            .replace(/\s+/g, ' ')
            .trim();
          if (/^(?:Thêm ảnh|Add photo|Upload photo|Tải ảnh lên?)$/i.test(addText)) {
            continue;
          }
          const src = readImgUrl(img);
          if (!src || /(logo|avatar|icon|sprite|flag|\.svg($|\?))/i.test(src)) {
            continue;
          }
          const ir = img.getBoundingClientRect();
          if (ir.width < 95 || ir.height < 70 || ir.width > 680) continue;
          validImgs.push({ img, rect: ir, src });
        }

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
          { keys: string[]; cardCount: number }
        >();
        for (const { img, rect: ir, src } of validImgs) {
          let singleCard: HTMLElement = img.parentElement || img;
          let cur: HTMLElement | null = img.parentElement;
          let grid: HTMLElement | null = null;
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
              grid = cur;
              break;
            }
            cur = cur.parentElement;
          }
          if (!grid) grid = singleCard.parentElement || document.body;
          const gEntry = gridGroups.get(grid) || { keys: [], cardCount: 0 };
          gEntry.keys.push(normKey(src));
          gEntry.cardCount += 1;
          gridGroups.set(grid, gEntry);
        }

        const sections = Array.from(gridGroups.entries())
          .map(([grid, data]) => ({
            grid,
            top: grid.getBoundingClientRect().top + window.scrollY,
            keys: data.keys,
            cardCount: data.cardCount,
          }))
          .sort((a, b) => a.top - b.top);

        if (sections.length === 0) {
          return {
            activeCardCount: 0,
            sectionTopAbs: 0,
            sectionBottomAbs: 0,
          };
        }

        const keySet = new Set(expectedCardKeys.map((k) => normKey(k)));
        let activeSec = sections[sectionDomIndex] || sections[0];
        let bestHits = 0;
        for (const sec of sections) {
          let hits = 0;
          for (const k of sec.keys) {
            if (keySet.has(k)) hits += 1;
          }
          if (hits > bestHits) {
            bestHits = hits;
            activeSec = sec;
          }
        }

        const activeGrid = activeSec.grid;
        activeGrid.setAttribute('data-his-active-grid', '1');
        const gr = activeGrid.getBoundingClientRect();
        return {
          activeCardCount: activeSec.cardCount,
          sectionTopAbs: gr.top + window.scrollY,
          sectionBottomAbs: gr.bottom + window.scrollY,
        };
      }, params)
      .catch(() => ({
        activeCardCount: 0,
        sectionTopAbs: 0,
        sectionBottomAbs: 0,
      }));
  }

  async cleanupStaleIsolationDom(page?: Page | null): Promise<void> {
    if (!page || page.isClosed()) return;
    await this.restoreNativeOsDrag(page);
    await page
      .evaluate(() => {
        document.getElementById('__his_fast_dnd')?.remove();
        document
          .querySelectorAll('[data-his-active-grid]')
          .forEach((el) => el.removeAttribute('data-his-active-grid'));
        document
          .querySelectorAll('[data-his-hidden-section]')
          .forEach((el) => el.removeAttribute('data-his-hidden-section'));
      })
      .catch(() => undefined);
  }

  async readActiveSectionSnapshot(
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
    return page
      .evaluate(({ sectionDomIndex, expectedCardKeys }) => {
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

        const normKey = (src: string): string => {
          const clean = String(src || '').trim();
          if (!clean) return '';
          let cand = clean;
          if (cand.startsWith('//')) cand = `https:${cand}`;
          else if (
            !/^[a-z][a-z0-9+.-]*:\/\//i.test(cand) &&
            /^[a-z0-9-]+(?:\.[a-z0-9-]+)+\//i.test(cand)
          ) {
            cand = `https://${cand}`;
          }
          try {
            const u = new URL(cand, 'https://portal.agoda.com');
            return `${u.hostname.toLowerCase().replace(/^pix\d+\./, 'pix.').replace(/^q-xx\./, 'pix.')}${u.pathname}`.toLowerCase();
          } catch {
            return clean
              .replace(/^https?:\/\//i, '')
              .split(/[?#]/)[0]
              .replace(/^(?:pix\d+|q-xx)\./i, 'pix.')
              .toLowerCase();
          }
        };

        const collectGridCards = (grid: HTMLElement) => {
          const imgs = Array.from(
            grid.querySelectorAll('img'),
          ) as HTMLImageElement[];
          const seenRoots = new Set<HTMLElement>();
          const items: Array<{
            key: string;
            rect: {
              left: number;
              top: number;
              width: number;
              height: number;
              bottom: number;
              absTop: number;
            };
            absLeft: number;
          }> = [];

          for (const img of imgs) {
            if (img.closest('header, nav, footer, .navbar, [role="dialog"]')) {
              continue;
            }
            const src = readImgUrl(img);
            if (!src || /(logo|avatar|icon|sprite|flag|\.svg($|\?))/i.test(src)) {
              continue;
            }
            const ir = img.getBoundingClientRect();
            if (ir.width < 95 || ir.height < 70 || ir.width > 680) continue;

            let cardRoot: HTMLElement = img.parentElement || img;
            let cur: HTMLElement | null = img.parentElement;
            for (let up = 0; up < 9 && cur && cur !== grid; up++) {
              if (cur.parentElement === grid) {
                cardRoot = cur;
                break;
              }
              const cr = cur.getBoundingClientRect();
              if (cr.width <= ir.width * 2.3) {
                cardRoot = cur;
              }
              cur = cur.parentElement;
            }

            if (seenRoots.has(cardRoot)) continue;
            seenRoots.add(cardRoot);

            const cText = (cardRoot.innerText || cardRoot.textContent || '')
              .replace(/\s+/g, ' ')
              .trim();
            if (
              /^\+?\s*(thêm ảnh|add photo|add photos|tải ảnh lên|upload photo)/i.test(
                cText,
              )
            ) {
              continue;
            }

            const cr = cardRoot.getBoundingClientRect();
            const absTop = cr.top + window.scrollY;
            items.push({
              key: normKey(src),
              rect: {
                left: cr.left,
                top: cr.top,
                width: cr.width,
                height: cr.height,
                bottom: cr.bottom,
                absTop,
              },
              absLeft: cr.left + window.scrollX,
            });
          }

          items.sort((a, b) =>
            Math.abs(a.rect.absTop - b.rect.absTop) < 40
              ? a.absLeft - b.absLeft
              : a.rect.absTop - b.rect.absTop,
          );
          return items;
        };

        let activeGrid = document.querySelector(
          '[data-his-active-grid="1"]',
        ) as HTMLElement | null;
        let items = activeGrid ? collectGridCards(activeGrid) : [];

        if (items.length === 0) {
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
            const src = readImgUrl(img);
            if (!src || /(logo|avatar|icon|sprite|flag|\.svg($|\?))/i.test(src)) {
              continue;
            }
            const ir = img.getBoundingClientRect();
            if (ir.width < 95 || ir.height < 70 || ir.width > 680) continue;
            validImgs.push({ img, rect: ir, src });
          }

          const ancestorCount = new Map<HTMLElement, number>();
          for (const v of validImgs) {
            let p: HTMLElement | null = v.img.parentElement;
            for (let d = 0; d < 10 && p; d++) {
              if (p === document.body || p === document.documentElement) break;
              ancestorCount.set(p, (ancestorCount.get(p) || 0) + 1);
              p = p.parentElement;
            }
          }

          const grids = new Map<HTMLElement, string[]>();
          for (const { img, rect: ir, src } of validImgs) {
            let cur: HTMLElement | null = img.parentElement;
            let singleCard: HTMLElement = cur || img;
            let grid: HTMLElement | null = null;
            for (let step = 0; step < 9 && cur; step++) {
              if (cur === document.body || cur === document.documentElement) {
                break;
              }
              const cnt = ancestorCount.get(cur) || 0;
              const cr = cur.getBoundingClientRect();
              if (cnt === 1 && cr.width <= ir.width * 2.3) {
                singleCard = cur;
                cur = cur.parentElement;
                continue;
              }
              if (cnt >= 2) {
                grid = cur;
                break;
              }
              cur = cur.parentElement;
            }
            if (!grid) grid = singleCard.parentElement || document.body;
            const arr = grids.get(grid) || [];
            arr.push(normKey(src));
            grids.set(grid, arr);
          }

          const sortedGrids = Array.from(grids.entries())
            .map(([g, ks]) => ({
              g,
              ks,
              top: g.getBoundingClientRect().top + window.scrollY,
            }))
            .sort((a, b) => a.top - b.top);

          const keySet = new Set(expectedCardKeys.map((k) => normKey(k)));
          let bestGrid = sortedGrids[sectionDomIndex]?.g || sortedGrids[0]?.g;
          let bestHits = -1;
          for (const entry of sortedGrids) {
            let hits = 0;
            for (const k of entry.ks) {
              if (keySet.has(k)) hits += 1;
            }
            if (hits > bestHits) {
              bestHits = hits;
              bestGrid = entry.g;
            }
          }

          if (bestGrid) {
            activeGrid = bestGrid;
            activeGrid.setAttribute('data-his-active-grid', '1');
            items = collectGridCards(activeGrid);
          }
        }

        const sectionBottomAbs = activeGrid
          ? activeGrid.getBoundingClientRect().bottom + window.scrollY
          : 0;

        return {
          keys: items.map((it) => it.key),
          rects: items.map((it) => it.rect),
          vh: window.innerHeight || 1200,
          scrollY: window.scrollY,
          sectionBottomAbs,
        };
      }, params)
      .catch(() => ({
        keys: [],
        rects: [],
        vh: 1200,
        scrollY: 0,
        sectionBottomAbs: 0,
      }));
  }

  async dispatchSafePointerDrag(
    session: AgodaSessionHandle,
    pt: { startX: number; startY: number; nudgeX: number; nudgeY: number; dropX: number; dropY: number },
    retryAttempt: number,
    cardMeta?: {
      srcRect?: { left: number; top: number; width: number; height: number; bottom: number; absTop: number };
      dstRect?: { left: number; top: number; width: number; height: number; bottom: number; absTop: number };
      vh?: number;
      scrollY?: number;
    },
    host?: AgodaHostCallbacks,
  ): Promise<void> {
    const page = session.page;
    const sleepFn = host?.interruptibleSleep
      ? (ms: number) => host.interruptibleSleep(ms)
      : (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
    const checkStopFn = host?.checkStop ? () => host.checkStop() : () => undefined;

    await this.keepAwake?.pauseJiggleFor(3500);
    let sx = Math.round(pt.startX);
    let sy = Math.round(pt.startY);
    if (cardMeta?.srcRect) {
      const s = cardMeta.srcRect;
      sx = Math.round(
        Math.min(
          s.left + s.width - 12,
          Math.max(sx, s.left + Math.min(s.width - 14, Math.max(64, s.width * 0.54))),
        ),
      );
      sy = Math.round(
        Math.min(
          s.top + s.height - 12,
          Math.max(sy, s.top + Math.min(s.height - 14, Math.max(64, s.height * 0.58))),
        ),
      );
    }

    const nx = Math.round(sx + (pt.dropX >= sx ? 10 : -10));
    const ny = Math.round(sy);
    const dx = Math.round(pt.dropX);
    let dy = Math.round(pt.dropY);

    // Chốt chặn bắt buộc: vô hiệu hóa draggable="true" trên thẻ & <img> và khóa dragstart ở pha capture
    await this.disableNativeOsDrag(page);

    try {
      checkStopFn();
      await page.mouse.move(sx, sy, { steps: 3 });
      await sleepFn(20);
      checkStopFn();
      await page.mouse.down({ button: 'left' });
      await sleepFn(80);
      await page.mouse.move(nx, ny, { steps: 2 });
      await sleepFn(20);

      if (cardMeta?.dstRect && cardMeta.vh && cardMeta.vh > 0) {
        const vh = cardMeta.vh;
        const curScrollY = cardMeta.scrollY || 0;
        const dstAbsCenterY =
          cardMeta.dstRect.absTop + Math.max(60, cardMeta.dstRect.height * 0.56);
        const safeMinVisY = curScrollY + 95;
        const safeMaxVisY = curScrollY + vh - 65;

        if (dstAbsCenterY < safeMinVisY || dstAbsCenterY > safeMaxVisY) {
          const desiredScrollY = Math.max(0, Math.round(dstAbsCenterY - vh * 0.45));
          const deltaTotal = desiredScrollY - curScrollY;
          const scrollSteps = Math.min(5, Math.max(1, Math.ceil(Math.abs(deltaTotal) / 280)));
          const stepDelta = deltaTotal / scrollSteps;
          for (let s = 1; s <= scrollSteps; s++) {
            checkStopFn();
            await page
              .evaluate(
                (dyStep) => window.scrollBy({ top: dyStep, behavior: 'instant' as ScrollBehavior }),
                Math.round(stepDelta),
              )
              .catch(() => undefined);
            await page.mouse.move(nx + (s % 2 === 0 ? 1 : -1), ny, { steps: 1 });
            await sleepFn(25);
          }
          const newScrollY = await page
            .evaluate(() => window.scrollY)
            .catch(() => curScrollY);
          dy = Math.max(
            75,
            Math.min(vh - 30, Math.round(dstAbsCenterY - newScrollY)),
          );
        }
      }

      // Di chuyển từng bước mượt (tối đa 12 bước) và kiểm tra cờ dừng ở mỗi bước
      const moveSteps = retryAttempt === 0 ? 8 : 10;
      for (let i = 1; i <= moveSteps; i++) {
        checkStopFn();
        const t = i / moveSteps;
        const curX = Math.round(nx + (dx - nx) * t);
        const curY = Math.round(ny + (dy - ny) * t);
        await page.mouse.move(curX, curY, { steps: 1 });
        await sleepFn(8);
      }
      await sleepFn(110);
    } finally {
      await page.mouse.up({ button: 'left' }).catch(() => undefined);
      await this.restoreNativeOsDrag(page);
    }
    await sleepFn(50);
  }

  async dispatchCdpTeleportDrag(
    session: AgodaSessionHandle,
    pt: { startX: number; startY: number; nudgeX: number; nudgeY: number; dropX: number; dropY: number },
    retryAttempt: number,
    cardMeta?: {
      srcRect?: { left: number; top: number; width: number; height: number; bottom: number; absTop: number };
      dstRect?: { left: number; top: number; width: number; height: number; bottom: number; absTop: number };
      vh?: number;
      scrollY?: number;
    },
    host?: AgodaHostCallbacks,
  ): Promise<void> {
    return this.dispatchSafePointerDrag(session, pt, retryAttempt, cardMeta, host);
  }

  async waitForOrderSavedOrSettled(page: Page,
    getInFlightCount: () => number,
    maxWaitMs = 2600, host: AgodaHostCallbacks): Promise<{ sawSavedToast: boolean }> {
    const deadline = Date.now() + maxWaitMs;
    await host.interruptibleSleep(450);

    let sawSavedToast = false;
    while (Date.now() < deadline) {
      host.checkStop();
      const toastHit = await page
        .evaluate(() => {
          const nodes = Array.from(
            document.querySelectorAll(
              '[role="status"], [role="alert"], [class*="toast" i], [class*="snack" i], [class*="alert" i], [class*="notification" i], div, span',
            ),
          );
          for (const n of nodes) {
            const txt = (n.textContent || '').replace(/\s+/g, ' ').trim();
            if (!txt || txt.length > 140) continue;
            if (/đã lưu thứ tự|order saved|photo order saved|thứ tự đã được lưu/i.test(txt)) {
              const r = (n as HTMLElement).getBoundingClientRect();
              if (r.width > 0 && r.height > 0) return true;
            }
          }
          return false;
        })
        .catch(() => false);
      if (toastHit) {
        sawSavedToast = true;
      }
      if (getInFlightCount() === 0 && (sawSavedToast || Date.now() > deadline - maxWaitMs + 750)) {
        break;
      }
      await host.interruptibleSleep(130);
    }

    return { sawSavedToast };
  }

  async executeFastCardMove(session: AgodaSessionHandle,
    params: {
      mode: 'lis' | 'strict';
      sectionDomIndex: number;
      targetPhotoKeys: string[];
      moveKey: string;
      targetIdx?: number;
      anchorSet?: Set<string>;
      preferredProtocol?: 'html5' | 'pointer';
      initialSnapshot?: Awaited<ReturnType<AgodaDragExecutorSubservice['readActiveSectionSnapshot']>>;
    }, host: AgodaHostCallbacks): Promise<{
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
    afterSnapshot: Awaited<ReturnType<AgodaDragExecutorSubservice['readActiveSectionSnapshot']>>;
  }> {
    const { mode, sectionDomIndex, targetPhotoKeys, moveKey } = params;
    let currentSnap =
      params.initialSnapshot ||
      (await this.readActiveSectionSnapshot(session.page, {
        sectionDomIndex,
        expectedCardKeys: targetPhotoKeys,
      }));

    let anyDomChange = false;
    let firstFromIdx = -1;
    let lastMethod: 'pointer' | 'html5' | 'none' = 'none';
    let lastAnchorsIntact = true;
    let lastBrokenPrefix = -1;
    let lastActualIdx = -1;
    let triedBothProtocols = false;
    let modalInterceptedAny = false;

    const primaryProto: 'html5' | 'pointer' =
      params.preferredProtocol || 'html5';
    const secondaryProto: 'html5' | 'pointer' =
      primaryProto === 'html5' ? 'pointer' : 'html5';

    for (let attempt = 0; attempt < 3; attempt++) {
      host.checkStop();
      if (attempt > 0) {
        currentSnap = await this.readActiveSectionSnapshot(session.page, {
          sectionDomIndex,
          expectedCardKeys: targetPhotoKeys,
        });
      }

      const fromIdx = currentSnap.keys.indexOf(moveKey);
      if (firstFromIdx === -1) firstFromIdx = fromIdx;
      if (fromIdx === -1) {
        return {
          ok: false,
          moved: anyDomChange,
          noMove: !anyDomChange,
          triedBothProtocols,
          modalIntercepted: modalInterceptedAny,
          fromIdx,
          actualIndex: -1,
          anchorsIntact: lastAnchorsIntact,
          firstBrokenPrefixIdx: -1,
          method: lastMethod,
          afterSnapshot: currentSnap,
        };
      }

      let dstIdx = params.targetIdx ?? 0;
      let insertSide: 'before' | 'after' | undefined;
      let prevAnchorKey: string | null = null;
      let nextAnchorKey: string | null = null;

      if (mode === 'lis' && params.anchorSet) {
        const instr = computeNextLisMoveInstruction(
          currentSnap.keys,
          targetPhotoKeys,
          params.anchorSet,
          moveKey,
        );
        if (!instr) {
          return {
            ok: false,
            moved: anyDomChange,
            noMove: !anyDomChange,
            triedBothProtocols,
            modalIntercepted: modalInterceptedAny,
            fromIdx,
            actualIndex: fromIdx,
            anchorsIntact: true,
            firstBrokenPrefixIdx: -1,
            method: lastMethod,
            afterSnapshot: currentSnap,
          };
        }
        if (instr.alreadyOrdered) {
          return {
            ok: true,
            alreadyOrdered: true,
            moved: anyDomChange,
            noMove: false,
            triedBothProtocols,
            modalIntercepted: modalInterceptedAny,
            fromIdx,
            actualIndex: fromIdx,
            anchorsIntact: true,
            firstBrokenPrefixIdx: -1,
            method: lastMethod,
            afterSnapshot: currentSnap,
          };
        }
        dstIdx = instr.anchorIdx;
        insertSide = instr.insertSide;
        prevAnchorKey = instr.prevAnchorKey;
        nextAnchorKey = instr.nextAnchorKey;
      } else {
        const preStrict = verifyStrictTargetMove(
          currentSnap.keys,
          targetPhotoKeys,
          dstIdx,
        );
        if (preStrict.exactMatch) {
          return {
            ok: true,
            alreadyOrdered: true,
            moved: anyDomChange,
            noMove: false,
            triedBothProtocols,
            modalIntercepted: modalInterceptedAny,
            fromIdx,
            actualIndex: dstIdx,
            anchorsIntact: true,
            firstBrokenPrefixIdx: -1,
            method: lastMethod,
            afterSnapshot: currentSnap,
          };
        }
        if (fromIdx === dstIdx && preStrict.firstBrokenPrefixIdx !== -1) {
          return {
            ok: false,
            moved: anyDomChange,
            noMove: false,
            triedBothProtocols,
            modalIntercepted: modalInterceptedAny,
            fromIdx,
            actualIndex: fromIdx,
            anchorsIntact: false,
            firstBrokenPrefixIdx: preStrict.firstBrokenPrefixIdx,
            method: lastMethod,
            afterSnapshot: currentSnap,
          };
        }
        insertSide = fromIdx > dstIdx ? 'before' : 'after';
      }

      let srcRect = currentSnap.rects[fromIdx];
      let dstRect = currentSnap.rects[dstIdx];
      if (!srcRect || !dstRect) {
        return {
          ok: false,
          moved: anyDomChange,
          noMove: !anyDomChange,
          triedBothProtocols,
          modalIntercepted: modalInterceptedAny,
          fromIdx,
          actualIndex: fromIdx,
          anchorsIntact: lastAnchorsIntact,
          firstBrokenPrefixIdx: -1,
          method: lastMethod,
          afterSnapshot: currentSnap,
        };
      }

      const inSafeBand = (r: { top: number; bottom: number }, vh: number) =>
        r.top >= 80 && r.bottom <= vh - 24;

      // Cuộn sao cho thẻ nguồn nằm gọn trong màn hình trước khi bấm kéo
      if (!inSafeBand(srcRect, currentSnap.vh)) {
        const scrollTopTarget = Math.max(
          0,
          Math.round(srcRect.absTop - Math.round(currentSnap.vh * 0.35)),
        );
        await session.page
          .evaluate((y) => window.scrollTo(0, y), scrollTopTarget)
          .catch(() => undefined);
        await host.interruptibleSleep(60);
        currentSnap = await this.readActiveSectionSnapshot(session.page, {
          sectionDomIndex,
          expectedCardKeys: targetPhotoKeys,
        });
        srcRect = currentSnap.rects[currentSnap.keys.indexOf(moveKey)];
        dstRect = currentSnap.rects[dstIdx];
        if (!srcRect || !dstRect) {
          return {
            ok: false,
            moved: anyDomChange,
            noMove: !anyDomChange,
            triedBothProtocols,
            modalIntercepted: modalInterceptedAny,
            fromIdx,
            actualIndex: fromIdx,
            anchorsIntact: lastAnchorsIntact,
            firstBrokenPrefixIdx: -1,
            method: lastMethod,
            afterSnapshot: currentSnap,
          };
        }
      }

      const evaluateSnap = (
        snapToCheck: typeof currentSnap,
      ): { ok: boolean; actualIndex: number; anchorsIntact: boolean; firstBrokenPrefixIdx: number } => {
        if (mode === 'lis' && params.anchorSet) {
          const v = verifyLisAnchorMove(
            snapToCheck.keys,
            targetPhotoKeys,
            params.anchorSet,
            moveKey,
            fromIdx,
            prevAnchorKey,
            nextAnchorKey,
          );
          return {
            ok: v.ok,
            actualIndex: v.actualIndex,
            anchorsIntact: v.anchorsIntact,
            firstBrokenPrefixIdx: -1,
          };
        }
        const st = verifyStrictTargetMove(
          snapToCheck.keys,
          targetPhotoKeys,
          dstIdx,
        );
        return {
          ok: st.exactMatch,
          actualIndex: st.actualIndex,
          anchorsIntact: st.firstBrokenPrefixIdx === -1,
          firstBrokenPrefixIdx: st.firstBrokenPrefixIdx,
        };
      };

      const runSingleProtocol = async (proto: 'html5' | 'pointer') => {
        const dropRatio =
          insertSide === 'before' || fromIdx > dstIdx ? 0.2 : 0.8;
        let html5DomChanged = false;
        if (proto === 'html5') {
          const html5Res = await this.dispatchHtml5SectionDrag(session.page, {
            sectionDomIndex,
            expectedCardKeys: targetPhotoKeys,
            sKey: moveKey,
            dKey: currentSnap.keys[dstIdx] || '',
            sPhotoId: '',
            fromIdx,
            dstIdx,
            insertSide,
            dropXRatio: dropRatio,
          });
          html5DomChanged = html5Res.domChanged;
        } else {
          const pt = computeDirectionalDropPoint(
            srcRect,
            dstRect,
            fromIdx,
            dstIdx,
            attempt,
            insertSide,
          );
          await this.dispatchSafePointerDrag(
            session,
            pt,
            attempt,
            {
              srcRect,
              dstRect,
              vh: currentSnap.vh,
              scrollY: currentSnap.scrollY,
            },
            host,
          );
        }

        // Chờ DOM Agoda phản hồi (rút ngắn khi HTML5 đã xác nhận DOM đổi và Modal đã xử lý)
        const settleWaitMs = host.isOvernightEnabled?.()
          ? (host.getOvernightDragPauseMs?.() ?? 1200)
          : !host.isWarningModalDismissed?.()
            ? 550
            : html5DomChanged
              ? 60
              : 180;
        await host.interruptibleSleep(settleWaitMs);
        const modalRes = await this.domScanner.dismissAgodaSortWarningModal(session.page, host);
        if (modalRes.found) {
          modalInterceptedAny = true;
          await host.interruptibleSleep(220);
        }

        const snapAfter = await this.readActiveSectionSnapshot(session.page, {
          sectionDomIndex,
          expectedCardKeys: targetPhotoKeys,
        });
        return { snapAfter, modalFound: modalRes.found };
      };

      // Thử giao thức ưu tiên
      let run1 = await runSingleProtocol(primaryProto);
      let afterSnap = run1.snapAfter;
      let checkRes = evaluateSnap(afterSnap);

      // Nếu Modal vừa cản thao tác đầu tiên khiến DOM chưa kịp đổi -> tự lặp lại chính giao thức đó 1 lần ngay sau khi đóng Modal
      if (checkRes.actualIndex === fromIdx && run1.modalFound) {
        currentSnap = afterSnap;
        srcRect = currentSnap.rects[currentSnap.keys.indexOf(moveKey)] || srcRect;
        dstRect = currentSnap.rects[dstIdx] || dstRect;
        run1 = await runSingleProtocol(primaryProto);
        afterSnap = run1.snapAfter;
        checkRes = evaluateSnap(afterSnap);
      }

      if (checkRes.ok) {
        return {
          ok: true,
          moved: true,
          noMove: false,
          triedBothProtocols,
          modalIntercepted: modalInterceptedAny,
          fromIdx,
          actualIndex: checkRes.actualIndex,
          anchorsIntact: true,
          firstBrokenPrefixIdx: -1,
          method: primaryProto,
          afterSnapshot: afterSnap,
        };
      }

      if (checkRes.actualIndex !== fromIdx) {
        lastMethod = primaryProto;
        anyDomChange = true;
      } else if (attempt === 0) {
        // Phương pháp 1 không làm đổi DOM -> thử Phương pháp 2 (nếu HTML5 đứng im thì thử Pointer, hoặc ngược lại)
        triedBothProtocols = true;
        currentSnap = afterSnap;
        srcRect = currentSnap.rects[currentSnap.keys.indexOf(moveKey)] || srcRect;
        dstRect = currentSnap.rects[dstIdx] || dstRect;
        const run2 = await runSingleProtocol(secondaryProto);
        afterSnap = run2.snapAfter;
        checkRes = evaluateSnap(afterSnap);

        if (checkRes.ok) {
          return {
            ok: true,
            moved: true,
            noMove: false,
            triedBothProtocols: true,
            modalIntercepted: modalInterceptedAny,
            fromIdx,
            actualIndex: checkRes.actualIndex,
            anchorsIntact: true,
            firstBrokenPrefixIdx: -1,
            method: secondaryProto,
            afterSnapshot: afterSnap,
          };
        }

        if (checkRes.actualIndex === fromIdx) {
          return {
            ok: false,
            moved: anyDomChange,
            noMove: true,
            triedBothProtocols: true,
            modalIntercepted: modalInterceptedAny,
            fromIdx,
            actualIndex: fromIdx,
            anchorsIntact: checkRes.anchorsIntact,
            firstBrokenPrefixIdx: checkRes.firstBrokenPrefixIdx,
            method: 'none',
            afterSnapshot: afterSnap,
          };
        }
        lastMethod = secondaryProto;
        anyDomChange = true;
      }

      currentSnap = afterSnap;
      lastAnchorsIntact = checkRes.anchorsIntact;
      lastBrokenPrefix = checkRes.firstBrokenPrefixIdx;
      lastActualIdx = checkRes.actualIndex;

      if (!checkRes.anchorsIntact) {
        return {
          ok: false,
          moved: true,
          noMove: false,
          triedBothProtocols,
          modalIntercepted: modalInterceptedAny,
          fromIdx,
          actualIndex: checkRes.actualIndex,
          anchorsIntact: false,
          firstBrokenPrefixIdx: checkRes.firstBrokenPrefixIdx,
          method: lastMethod,
          afterSnapshot: afterSnap,
        };
      }
    }

    return {
      ok: false,
      moved: anyDomChange,
      noMove: !anyDomChange,
      triedBothProtocols,
      modalIntercepted: modalInterceptedAny,
      fromIdx: firstFromIdx,
      actualIndex: lastActualIdx,
      anchorsIntact: lastAnchorsIntact,
      firstBrokenPrefixIdx: lastBrokenPrefix,
      method: lastMethod,
      afterSnapshot: currentSnap,
    };
  }

  async clickSaveButtonIfPresent(page: Page, host: AgodaHostCallbacks): Promise<boolean> {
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
      host.addLog(
        'info',
        `Đã tự động bấm nút "${clicked}" để lưu thay đổi lên Agoda Extranet.`,
      );
      await host.interruptibleSleep(1000);
      return true;
    }
    return false;
  }

  async detectAgodaAiSortBanner(page: Page): Promise<boolean> {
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

  async trySetMainPhotoViaUi(page: Page,
    params: {
      sectionId: string;
      sectionDomIndex: number;
      expectedCardKeys: string[];
      desiredMainItem: AgodaPhotoItem;
    }, host: AgodaHostCallbacks): Promise<{ updated: boolean; alreadyMain: boolean; detail: string }> {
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

    const firstScan = await this.domScanner.scanLiveAgodaSections(page);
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

    await this.scrollSectionCardIntoSafeViewport(page, card0.box.top, host);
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
    await this.keepAwake?.pauseJiggleFor(3000);
    await page.mouse.move(hoverX, hoverY, { steps: 6 });
    await host.interruptibleSleep(450);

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
        await host.interruptibleSleep(500);
        actionHit = await attemptActionInDom('modal_action');
      }
    }

    if (!actionHit) {
      // Attempt C: Click chính giữa ảnh để kiểm tra xem Agoda có mở modal chi tiết ảnh không
      await page.mouse.click(hoverX, hoverY);
      await host.interruptibleSleep(650);
      actionHit = await attemptActionInDom('modal_action');
    }

    if (actionHit) {
      host.addLog(
        'info',
        `Đã bấm thao tác Ảnh chính trên giao diện Agoda ("${actionHit}"). Đang xác minh...`,
      );
      await host.interruptibleSleep(700);
      await this.clickSaveButtonIfPresent(page, host);
      // Đóng modal chi tiết nếu vẫn mở (không bấm Hủy nếu đó là modal chưa lưu, dùng Escape sau khi đã Save)
      await page.keyboard.press('Escape').catch(() => undefined);
      await host.interruptibleSleep(700);
    }

    const verifyScan = await this.domScanner.scanLiveAgodaSections(page);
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
}
