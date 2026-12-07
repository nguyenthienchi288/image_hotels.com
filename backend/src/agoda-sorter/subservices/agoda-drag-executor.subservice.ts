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

        let cur: Element | null = targetImg;
        for (let up = 0; up < 7 && cur && cur !== document.body; up++) {
          if (
            cur.getAttribute('draggable') === 'true' ||
            (cur as HTMLElement).draggable === true
          ) {
            hasDraggableAttr = true;
            if (!detectedAttrs.includes('draggable="true"')) {
              detectedAttrs.push('draggable="true"');
            }
          }
          if (cur.hasAttribute('data-rbd-draggable-id')) {
            hasPointerHandlers = true;
            detectedAttrs.push('data-rbd-draggable-id');
          }
          if (cur.getAttribute('aria-roledescription') === 'sortable') {
            hasPointerHandlers = true;
            detectedAttrs.push('aria-roledescription="sortable"');
          }
          for (const k of Object.keys(cur)) {
            if (k.startsWith('__reactProps$')) {
              const propsObj = (cur as unknown as Record<string, unknown>)[
                k
              ] as Record<string, unknown> | undefined;
              if (propsObj && typeof propsObj === 'object') {
                if (
                  typeof propsObj.onDragStart === 'function' ||
                  typeof propsObj.onDragOver === 'function' ||
                  typeof propsObj.onDrop === 'function'
                ) {
                  hasReactDragHandlers = true;
                  detectedAttrs.push('React:onDrag*');
                }
                if (
                  typeof propsObj.onPointerDown === 'function' ||
                  typeof propsObj.onMouseDown === 'function'
                ) {
                  hasPointerHandlers = true;
                  detectedAttrs.push('React:onPointer/MouseDown');
                }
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
        summary: 'POINTER (fallback probe error)',
      }));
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
      dropXRatio?: number;
    },
  ): Promise<void> {
    await page
      .evaluate(
        async ({
          sectionDomIndex,
          expectedCardKeys,
          sKey,
          dKey,
          sPhotoId,
          fromIdx,
          dstIdx,
          dropXRatio,
        }) => {
          const pause = (ms: number) =>
            new Promise<void>((resolve) => setTimeout(resolve, ms));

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
            return '';
          };

          type DragCardNode = {
            cardRoot: HTMLElement;
            key: string;
            absTop: number;
            absLeft: number;
          };

          let scopedCards: DragCardNode[] = [];
          const activeGrid = document.querySelector(
            '[data-his-active-grid="1"]',
          ) as HTMLElement | null;

          if (activeGrid) {
            const gridImgs = Array.from(
              activeGrid.querySelectorAll('img'),
            ) as HTMLImageElement[];
            const seenRoots = new Set<HTMLElement>();
            for (const img of gridImgs) {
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
              for (let up = 0; up < 9 && cur && cur !== activeGrid; up++) {
                if (cur.parentElement === activeGrid) {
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
              scopedCards.push({
                cardRoot,
                key: normKey(src),
                absTop: cr.top + window.scrollY,
                absLeft: cr.left + window.scrollX,
              });
            }
            scopedCards.sort((a, b) =>
              Math.abs(a.absTop - b.absTop) < 40
                ? a.absLeft - b.absLeft
                : a.absTop - b.absTop,
            );
          }

          if (scopedCards.length === 0) {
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

            const gridGroups = new Map<HTMLElement, DragCardNode[]>();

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
            scopedCards = targetSec?.cards || [];
          }

          if (scopedCards.length === 0) return;

          const sCard = scopedCards.find((c) => c.key === sKey);
          const dCard =
            scopedCards[dstIdx] ||
            scopedCards.find((c) => c.key === dKey);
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

          const vh = window.innerHeight || 720;
          const sRectPre = sEl.getBoundingClientRect();
          if (sRectPre.top < 75 || sRectPre.bottom > vh - 30) {
            sEl.scrollIntoView({ block: 'center', behavior: 'instant' });
          }

          const resolvedRatio =
            typeof dropXRatio === 'number'
              ? dropXRatio
              : typeof fromIdx === 'number' && fromIdx > dstIdx
                ? 0.22
                : 0.78;

          const dt = new DataTransfer();
          try {
            dt.effectAllowed = 'move';
            dt.setData('text/plain', sPhotoId || sKey);
          } catch {
            // ignore
          }
          const sr = sEl.getBoundingClientRect();

          // Điểm bắt đầu tránh vùng checkbox góc trên-trái 60x60px
          const startClientX = Math.min(
            sr.right - 12,
            sr.left + Math.max(64, sr.width * 0.54),
          );
          const startClientY = Math.min(
            sr.bottom - 12,
            sr.top + Math.max(64, sr.height * 0.58),
          );

          sEl.dispatchEvent(
            new DragEvent('dragstart', {
              bubbles: true,
              cancelable: true,
              dataTransfer: dt,
              clientX: startClientX,
              clientY: startClientY,
            }),
          );

          // Nhảy cuộn 1 khung hình duy nhất sang thẻ đích trước khi dragenter/dragover/drop
          const dRectPre = dEl.getBoundingClientRect();
          if (dRectPre.top < 75 || dRectPre.bottom > vh - 30) {
            dEl.scrollIntoView({ block: 'center', behavior: 'instant' });
            await pause(15);
          }

          const dr = dEl.getBoundingClientRect();
          const dropClientX = dr.left + dr.width * resolvedRatio;
          const dropClientY = Math.min(
            dr.bottom - 12,
            dr.top + Math.max(60, dr.height * 0.56),
          );

          dEl.dispatchEvent(
            new DragEvent('dragenter', {
              bubbles: true,
              cancelable: true,
              dataTransfer: dt,
              clientX: dropClientX,
              clientY: dropClientY,
            }),
          );
          await pause(12);
          dEl.dispatchEvent(
            new DragEvent('dragover', {
              bubbles: true,
              cancelable: true,
              dataTransfer: dt,
              clientX: dropClientX,
              clientY: dropClientY,
            }),
          );
          await pause(12);
          dEl.dispatchEvent(
            new DragEvent('dragover', {
              bubbles: true,
              cancelable: true,
              dataTransfer: dt,
              clientX: dropClientX,
              clientY: dropClientY,
            }),
          );
          await pause(12);
          dEl.dispatchEvent(
            new DragEvent('drop', {
              bubbles: true,
              cancelable: true,
              dataTransfer: dt,
              clientX: dropClientX,
              clientY: dropClientY,
            }),
          );
          await pause(12);
          sEl.dispatchEvent(
            new DragEvent('dragend', {
              bubbles: true,
              cancelable: true,
              dataTransfer: dt,
              clientX: dropClientX,
              clientY: dropClientY,
            }),
          );
        },
        params,
      )
      .catch(() => undefined);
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

      // Thao tác chuột chuẩn xác: tâm dưới/giữa thẻ nguồn -> nhích 10px -> thả nửa trái (0.28) hoặc nửa phải (0.72) -> giữ yên
      await host.withSafePage!(session, `Kéo thả vị trí #${targetIdx + 1}`, async (page) => {
        await page.mouse.move(pt.startX, pt.startY);
        await page.mouse.down();
        await host.interruptibleSleep(60);
        await page.mouse.move(pt.nudgeX, pt.nudgeY, { steps: 3 });
        await host.interruptibleSleep(50);
        await page.mouse.move(pt.dropX, pt.dropY, { steps: 12 });
        await host.interruptibleSleep(150);
        await page.mouse.up().catch(() => undefined);
      });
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

  async dispatchCdpTeleportDrag(session: AgodaSessionHandle,
    pt: { startX: number; startY: number; nudgeX: number; nudgeY: number; dropX: number; dropY: number },
    retryAttempt: number,
    cardMeta?: {
      srcRect?: { left: number; top: number; width: number; height: number; bottom: number; absTop: number };
      dstRect?: { left: number; top: number; width: number; height: number; bottom: number; absTop: number };
      vh?: number;
      scrollY?: number;
      dstKey?: string;
      dstIdx?: number;
      dropRatio?: number;
    }, host?: AgodaHostCallbacks): Promise<void> {
    const page = session.page;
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

    const nx = Math.round(
      sx + (pt.dropX >= sx ? 10 : -10),
    );
    const ny = Math.round(sy);
    let dx = Math.round(pt.dropX);
    let dy = Math.round(pt.dropY);

    await page.mouse.move(sx, sy, { steps: 2 });
    await page.mouse.down({ button: 'left' });
    await host?.interruptibleSleep(45);
    await page.mouse.move(nx, ny, { steps: 2 });
    await host?.interruptibleSleep(20);

    // Nhảy cuộn 1 khung hình duy nhất (Single-Frame Instant Scroll) tới thẻ đích nếu nằm ngoài màn hình
    if (cardMeta?.dstRect && cardMeta.vh && cardMeta.vh > 0) {
      const vh = cardMeta.vh;
      const curScrollY = cardMeta.scrollY || 0;
      const dstAbsCenterY =
        cardMeta.dstRect.absTop + Math.max(60, cardMeta.dstRect.height * 0.56);
      const safeMinVisY = curScrollY + 80;
      const safeMaxVisY = curScrollY + vh - 50;

      if (dstAbsCenterY < safeMinVisY || dstAbsCenterY > safeMaxVisY) {
        const desiredScrollY = Math.max(0, Math.round(dstAbsCenterY - vh * 0.45));
        const jumpRes = await page
          .evaluate(
            ({ dIdx, dKey, fallbackScrollY, ratio }) => {
              const normKey = (src: string): string => {
                const clean = String(src || '').trim();
                if (!clean) return '';
                let cand = clean;
                if (cand.startsWith('//')) cand = `https:${cand}`;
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

              const activeGrid = document.querySelector(
                '[data-his-active-grid="1"]',
              ) as HTMLElement | null;

              let targetRoot: HTMLElement | null = null;
              if (activeGrid) {
                const imgs = Array.from(
                  activeGrid.querySelectorAll('img'),
                ) as HTMLImageElement[];
                const seen = new Set<HTMLElement>();
                const cards: Array<{ root: HTMLElement; key: string; absTop: number; absLeft: number }> = [];
                for (const img of imgs) {
                  if (img.closest('header, nav, footer, .navbar, [role="dialog"]')) continue;
                  const src = (
                    img.currentSrc ||
                    img.src ||
                    img.getAttribute('data-src') ||
                    ''
                  ).trim();
                  if (!src || src.startsWith('data:') || /(logo|avatar|icon|sprite|flag|\.svg($|\?))/i.test(src)) {
                    continue;
                  }
                  const ir = img.getBoundingClientRect();
                  if (ir.width < 95 || ir.height < 70 || ir.width > 680) continue;
                  let root: HTMLElement = img.parentElement || img;
                  let cur: HTMLElement | null = img.parentElement;
                  for (let up = 0; up < 9 && cur && cur !== activeGrid; up++) {
                    if (cur.parentElement === activeGrid) {
                      root = cur;
                      break;
                    }
                    if (cur.getBoundingClientRect().width <= ir.width * 2.3) {
                      root = cur;
                    }
                    cur = cur.parentElement;
                  }
                  if (seen.has(root)) continue;
                  seen.add(root);
                  const txt = (root.innerText || root.textContent || '')
                    .replace(/\s+/g, ' ')
                    .trim();
                  if (/^\+?\s*(thêm ảnh|add photo|add photos|tải ảnh lên|upload photo)/i.test(txt)) {
                    continue;
                  }
                  const r = root.getBoundingClientRect();
                  cards.push({
                    root,
                    key: normKey(src),
                    absTop: r.top + window.scrollY,
                    absLeft: r.left + window.scrollX,
                  });
                }
                cards.sort((a, b) =>
                  Math.abs(a.absTop - b.absTop) < 40
                    ? a.absLeft - b.absLeft
                    : a.absTop - b.absTop,
                );
                const byIdx = typeof dIdx === 'number' ? cards[dIdx] : undefined;
                const byKey = dKey ? cards.find((c) => c.key === dKey) : undefined;
                targetRoot = (byIdx || byKey)?.root || null;
              }

              if (targetRoot) {
                targetRoot.scrollIntoView({ block: 'center', behavior: 'instant' });
                const dr = targetRoot.getBoundingClientRect();
                const effRatio = typeof ratio === 'number' ? ratio : 0.5;
                return {
                  found: true,
                  dx: Math.round(dr.left + dr.width * effRatio),
                  dy: Math.round(
                    Math.min(dr.bottom - 12, dr.top + Math.max(60, dr.height * 0.56)),
                  ),
                };
              }

              window.scrollTo({ top: fallbackScrollY, behavior: 'instant' as ScrollBehavior });
              return {
                found: false,
                scrollY: window.scrollY,
              };
            },
            {
              dIdx: cardMeta.dstIdx,
              dKey: cardMeta.dstKey || '',
              fallbackScrollY: desiredScrollY,
              ratio: cardMeta.dropRatio,
            },
          )
          .catch(() => ({ found: false, scrollY: desiredScrollY }));

        await host?.interruptibleSleep(20);
        if (
          jumpRes &&
          jumpRes.found &&
          'dx' in jumpRes &&
          'dy' in jumpRes &&
          typeof jumpRes.dx === 'number' &&
          typeof jumpRes.dy === 'number'
        ) {
          dx = jumpRes.dx;
          dy = jumpRes.dy;
        } else {
          const newScrollY =
            jumpRes && 'scrollY' in jumpRes && typeof jumpRes.scrollY === 'number'
              ? jumpRes.scrollY
              : desiredScrollY;
          dy = Math.max(
            75,
            Math.min(vh - 30, Math.round(dstAbsCenterY - newScrollY)),
          );
        }
      }
    }

    await page.mouse.move(dx, dy, { steps: retryAttempt === 0 ? 3 : 4 });
    await host?.interruptibleSleep(45);
    await page.mouse.up({ button: 'left' }).catch(() => undefined);
    await host?.interruptibleSleep(20);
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
      lockedProtocol?: 'html5' | 'pointer';
      skipProtocolFallback?: boolean;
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

    const hasLockedProto = Boolean(params.lockedProtocol);
    const primaryProto: 'html5' | 'pointer' =
      params.lockedProtocol || params.preferredProtocol || 'html5';
    const secondaryProto: 'html5' | 'pointer' =
      primaryProto === 'html5' ? 'pointer' : 'html5';
    const maxAttempts = hasLockedProto ? 2 : 3;

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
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

      // Chỉ cần cuộn ngoài trước nếu giao thức đầu là Pointer (HTML5 tự scrollIntoView bên trong 1 frame)
      if (primaryProto === 'pointer' && !inSafeBand(srcRect, currentSnap.vh)) {
        const scrollTopTarget = Math.max(
          0,
          Math.round(srcRect.absTop - Math.round(currentSnap.vh * 0.4)),
        );
        await session.page
          .evaluate((y) => window.scrollTo({ top: y, behavior: 'instant' as ScrollBehavior }), scrollTopTarget)
          .catch(() => undefined);
        await host.interruptibleSleep(15);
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
          insertSide === 'before' || fromIdx > dstIdx ? 0.22 : 0.78;
        if (proto === 'html5') {
          await this.dispatchHtml5SectionDrag(session.page, {
            sectionDomIndex,
            expectedCardKeys: targetPhotoKeys,
            sKey: moveKey,
            dKey: currentSnap.keys[dstIdx] || '',
            sPhotoId: '',
            fromIdx,
            dstIdx,
            dropXRatio: dropRatio,
          });
        } else {
          if (!inSafeBand(srcRect, currentSnap.vh)) {
            const scrollTopTarget = Math.max(
              0,
              Math.round(srcRect.absTop - Math.round(currentSnap.vh * 0.4)),
            );
            await session.page
              .evaluate((y) => window.scrollTo({ top: y, behavior: 'instant' as ScrollBehavior }), scrollTopTarget)
              .catch(() => undefined);
            await host.interruptibleSleep(15);
            currentSnap = await this.readActiveSectionSnapshot(session.page, {
              sectionDomIndex,
              expectedCardKeys: targetPhotoKeys,
            });
            srcRect = currentSnap.rects[currentSnap.keys.indexOf(moveKey)] || srcRect;
            dstRect = currentSnap.rects[dstIdx] || dstRect;
          }
          const pt = computeDirectionalDropPoint(
            srcRect,
            dstRect,
            fromIdx,
            dstIdx,
            attempt,
            insertSide,
          );
          await this.dispatchCdpTeleportDrag(
            session,
            pt,
            attempt,
            {
              srcRect,
              dstRect,
              vh: currentSnap.vh,
              scrollY: currentSnap.scrollY,
              dstKey: currentSnap.keys[dstIdx] || '',
              dstIdx,
              dropRatio,
            },
            host,
          );
        }

        // Polling nhanh mỗi 30ms (tối đa 350ms, hoặc 450ms nếu chưa đóng modal cảnh báo) thay cho sleep cứng
        const pollMaxMs = !host.isWarningModalDismissed?.() ? 450 : 350;
        const pollStart = Date.now();
        let modalFound = false;
        let modalChecked = false;
        let snapAfter = await this.readActiveSectionSnapshot(session.page, {
          sectionDomIndex,
          expectedCardKeys: targetPhotoKeys,
        });

        while (true) {
          host.checkStop();
          const evalNow = evaluateSnap(snapAfter);
          if (evalNow.ok) {
            break;
          }

          const elapsed = Date.now() - pollStart;
          if (!modalChecked && !host.isWarningModalDismissed?.() && elapsed >= 90) {
            modalChecked = true;
            const modalRes = await this.domScanner.dismissAgodaSortWarningModal(
              session.page,
              host,
            );
            if (modalRes.found) {
              modalFound = true;
              modalInterceptedAny = true;
              await host.interruptibleSleep(120);
              snapAfter = await this.readActiveSectionSnapshot(session.page, {
                sectionDomIndex,
                expectedCardKeys: targetPhotoKeys,
              });
              break;
            }
          }

          if (evalNow.actualIndex !== fromIdx && elapsed >= 90) {
            break;
          }
          if (elapsed >= pollMaxMs) {
            break;
          }
          await host.interruptibleSleep(30);
          snapAfter = await this.readActiveSectionSnapshot(session.page, {
            sectionDomIndex,
            expectedCardKeys: targetPhotoKeys,
          });
        }

        if (!modalChecked && !host.isWarningModalDismissed?.() && !evaluateSnap(snapAfter).ok) {
          const modalRes = await this.domScanner.dismissAgodaSortWarningModal(
            session.page,
            host,
          );
          if (modalRes.found) {
            modalFound = true;
            modalInterceptedAny = true;
            await host.interruptibleSleep(120);
            snapAfter = await this.readActiveSectionSnapshot(session.page, {
              sectionDomIndex,
              expectedCardKeys: targetPhotoKeys,
            });
          }
        }

        return { snapAfter, modalFound };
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
      } else if (attempt === 0 && !hasLockedProto && !params.skipProtocolFallback) {
        // Chỉ dò phương thức dự phòng ở Bước 1 (khi chưa khóa chiến lược kéo thắng cuộc)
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

  async hasVisibleAgodaSaveOrderButton(
    page: Page,
  ): Promise<{ found: boolean; buttonText: string }> {
    const buttonText = await page
      .evaluate(() => {
        const candidates = Array.from(
          document.querySelectorAll('button, [role="button"], input[type="submit"]'),
        ) as HTMLElement[];
        for (const el of candidates) {
          const r = el.getBoundingClientRect();
          if (r.width <= 0 || r.height <= 0) continue;
          const st = window.getComputedStyle(el);
          if (
            st.display === 'none' ||
            st.visibility === 'hidden' ||
            parseFloat(st.opacity || '1') <= 0.05
          ) {
            continue;
          }
          if (
            (el as HTMLButtonElement).disabled ||
            el.getAttribute('aria-disabled') === 'true'
          ) {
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
          const title = (el.getAttribute('title') || '').trim();
          const combined = `${txt} ${aria} ${title}`;
          if (/hủy|cancel|xóa|delete|remove|trash|bin|đóng|close/i.test(combined)) {
            continue;
          }
          if (/^(lưu thứ tự|lưu thay đổi|save order|save changes)$/i.test(txt)) {
            return txt;
          }
        }
        return '';
      })
      .catch(() => '');

    return {
      found: Boolean(buttonText),
      buttonText,
    };
  }

  async clickAgodaSaveOrderButton(
    page: Page,
    host: AgodaHostCallbacks,
    getInFlightCount?: () => number,
    maxWaitMs = 5000,
  ): Promise<{
    found: boolean;
    clicked: boolean;
    saved: boolean;
    buttonText: string;
  }> {
    const clickedText = await page
      .evaluate(() => {
        const candidates = Array.from(
          document.querySelectorAll('button, [role="button"], input[type="submit"]'),
        ) as HTMLElement[];
        for (const el of candidates) {
          const r = el.getBoundingClientRect();
          if (r.width <= 0 || r.height <= 0) continue;
          const st = window.getComputedStyle(el);
          if (
            st.display === 'none' ||
            st.visibility === 'hidden' ||
            parseFloat(st.opacity || '1') <= 0.05
          ) {
            continue;
          }
          if (
            (el as HTMLButtonElement).disabled ||
            el.getAttribute('aria-disabled') === 'true'
          ) {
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
          const title = (el.getAttribute('title') || '').trim();
          const combined = `${txt} ${aria} ${title}`;
          if (/hủy|cancel|xóa|delete|remove|trash|bin|đóng|close/i.test(combined)) {
            continue;
          }
          if (/^(lưu thứ tự|lưu thay đổi|save order|save changes)$/i.test(txt)) {
            el.scrollIntoView({ block: 'center', behavior: 'instant' });
            el.click();
            return txt;
          }
        }
        return '';
      })
      .catch(() => '');

    if (!clickedText) {
      return {
        found: false,
        clicked: false,
        saved: false,
        buttonText: '',
      };
    }

    host.addLog(
      'info',
      `Đã tự động bấm nút "${clickedText}" để lưu thứ tự ảnh lên Agoda Extranet.`,
    );

    const start = Date.now();
    const deadline = start + maxWaitMs;
    let sawInFlight = false;
    let saved = false;

    await host.interruptibleSleep(120);
    while (Date.now() < deadline) {
      host.checkStop();
      const inFlight = getInFlightCount ? getInFlightCount() : 0;
      if (inFlight > 0) sawInFlight = true;

      const uiState = await page
        .evaluate(() => {
          let btnStillVisible = false;
          const btns = Array.from(
            document.querySelectorAll('button, [role="button"], input[type="submit"]'),
          ) as HTMLElement[];
          for (const el of btns) {
            const r = el.getBoundingClientRect();
            if (r.width <= 0 || r.height <= 0) continue;
            const st = window.getComputedStyle(el);
            if (
              st.display === 'none' ||
              st.visibility === 'hidden' ||
              parseFloat(st.opacity || '1') <= 0.05
            ) {
              continue;
            }
            if (
              (el as HTMLButtonElement).disabled ||
              el.getAttribute('aria-disabled') === 'true'
            ) {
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
            if (/^(lưu thứ tự|lưu thay đổi|save order|save changes)$/i.test(txt)) {
              btnStillVisible = true;
              break;
            }
          }

          let sawToast = false;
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
              if (r.width > 0 && r.height > 0) {
                sawToast = true;
                break;
              }
            }
          }

          return { btnStillVisible, sawToast };
        })
        .catch(() => ({ btnStillVisible: false, sawToast: false }));

      const elapsed = Date.now() - start;
      if (uiState.sawToast || !uiState.btnStillVisible) {
        if (inFlight === 0) {
          saved = true;
          break;
        }
      }
      if (sawInFlight && inFlight === 0 && elapsed >= 300) {
        saved = true;
        break;
      }

      await host.interruptibleSleep(80);
    }

    return {
      found: true,
      clicked: true,
      saved,
      buttonText: clickedText,
    };
  }

  async clickSaveButtonIfPresent(
    page: Page,
    host: AgodaHostCallbacks,
    getInFlightCount?: () => number,
  ): Promise<boolean> {
    const saveOrderRes = await this.clickAgodaSaveOrderButton(
      page,
      host,
      getInFlightCount,
      5000,
    );
    if (saveOrderRes.clicked) {
      return true;
    }

    const clicked = await page
      .evaluate(() => {
        const candidates = Array.from(
          document.querySelectorAll('button, [role="button"], input[type="submit"]'),
        ) as HTMLElement[];
        for (const el of candidates) {
          const r = el.getBoundingClientRect();
          if (r.width <= 0 || r.height <= 0) continue;
          const st = window.getComputedStyle(el);
          if (
            st.display === 'none' ||
            st.visibility === 'hidden' ||
            parseFloat(st.opacity || '1') <= 0.05
          ) {
            continue;
          }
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
          const title = (el.getAttribute('title') || '').trim();
          const combined = `${txt} ${aria} ${title}`;
          if (/hủy|cancel|xóa|delete|remove|trash|bin|đóng|close/i.test(combined)) {
            continue;
          }
          if (/^(lưu|lưu thay đổi|lưu thứ tự|áp dụng|xác nhận|save|save order|save changes|apply)$/i.test(txt)) {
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
      await host.interruptibleSleep(600);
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
    await page.mouse.move(hoverX, hoverY, { steps: 4 });
    await host.interruptibleSleep(320);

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
