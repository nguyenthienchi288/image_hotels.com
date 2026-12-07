import { BadRequestException, Injectable, Logger, Optional } from '@nestjs/common';
import axios from 'axios';
import { Page } from 'playwright';
import { SelectorRegistryService } from '../../selectors/selector-registry.service';
import {
  AgodaPhotoSection,
  AgodaSectionKind,
} from '../agoda-sorter.types';
import {
  buildSectionId,
  extractAgodaPhotoIdFromUrl,
  normalizeAgodaImageKey,
  normalizePhotoKey,
  optimizeAgodaThumbUrlForAi,
  parseSectionHeadingText,
} from '../agoda-sorter.utils';
import {
  AGODA_CHROME_UA,
  AgodaHostCallbacks,
  AgodaSessionHandle,
  RawDomAgodaCard,
  RawDomAgodaSection,
} from './agoda-subservice.types';

@Injectable()
export class AgodaDomScannerSubservice {
  private readonly logger = new Logger(AgodaDomScannerSubservice.name);

  constructor(
    @Optional() private readonly selectors?: SelectorRegistryService,
  ) {}

  async dismissAgodaSortWarningModal(page: Page, host: AgodaHostCallbacks): Promise<{
    found: boolean;
    dismissed: boolean;
    checkedDontShowAgain: boolean;
  }> {
    if (!page || page.isClosed()) {
      return { found: false, dismissed: false, checkedDontShowAgain: false };
    }

    const stepResult = await page
      .evaluate(() => {
        const isVisible = (el: Element | null): el is HTMLElement => {
          if (!el || !(el instanceof HTMLElement)) return false;
          const st = window.getComputedStyle(el);
          if (
            st.display === 'none' ||
            st.visibility === 'hidden' ||
            parseFloat(st.opacity || '1') <= 0.01
          ) {
            return false;
          }
          const r = el.getBoundingClientRect();
          return r.width > 12 && r.height > 12;
        };

        const warningRegex =
          /việc sắp xếp lại ảnh ở đây|không phản ánh trên agoda|reordering photos here|may not reflect on agoda|may not be reflected/i;

        const dialogSelectors = [
          '[role="dialog"]',
          '[aria-modal="true"]',
          '.modal',
          '[class*="Modal"]',
          '[class*="modal"]',
          '[class*="Dialog"]',
          '[class*="dialog"]',
        ];
        const candidateDialogs: HTMLElement[] = [];
        for (const sel of dialogSelectors) {
          document.querySelectorAll(sel).forEach((el) => {
            if (isVisible(el)) candidateDialogs.push(el);
          });
        }

        // Bổ sung fallback tìm fixed overlay z-index cao chứa thông báo cảnh báo
        if (candidateDialogs.length === 0) {
          const allDivs = Array.from(document.querySelectorAll('div'));
          for (const d of allDivs) {
            if (!isVisible(d)) continue;
            const st = window.getComputedStyle(d);
            if (st.position !== 'fixed') continue;
            const txt = (d.textContent || '').replace(/\s+/g, ' ').trim();
            if (txt.length >= 25 && txt.length <= 1200 && warningRegex.test(txt)) {
              candidateDialogs.push(d);
            }
          }
        }

        // Chọn container nhỏ nhất vừa chứa thông báo + nút Tiếp tục để tránh chọn nhầm toàn bộ body
        const matchingDialogs = candidateDialogs
          .filter((d) => warningRegex.test(d.textContent || ''))
          .sort((a, b) => {
            const ar = a.getBoundingClientRect();
            const br = b.getBoundingClientRect();
            return ar.width * ar.height - br.width * br.height;
          });

        const modal = matchingDialogs[0];
        if (!modal) {
          return { found: false, clickedContinue: false, checkedDontShowAgain: false };
        }

        let checkedDontShowAgain = false;
        const checkboxCandidates = Array.from(
          modal.querySelectorAll('input[type="checkbox"], [role="checkbox"], label'),
        );
        for (const el of checkboxCandidates) {
          if (!(el instanceof HTMLElement)) continue;
          const labelTxt = (
            el.closest('label')?.textContent ||
            el.parentElement?.textContent ||
            el.textContent ||
            ''
          )
            .replace(/\s+/g, ' ')
            .trim();
          const matchesDontShow =
            /không xem lại|không hiển thị lại|don't show again|do not show again/i.test(
              labelTxt,
            );
          const inputEl =
            el.tagName === 'INPUT'
              ? (el as HTMLInputElement)
              : (el.querySelector('input[type="checkbox"]') as HTMLInputElement | null);
          if (
            matchesDontShow ||
            (checkboxCandidates.length === 1 && inputEl)
          ) {
            if (inputEl) {
              if (!inputEl.checked) {
                inputEl.click();
              }
              checkedDontShowAgain = Boolean(inputEl.checked);
            } else {
              const ariaChecked = el.getAttribute('aria-checked');
              if (ariaChecked !== 'true') {
                el.click();
              }
              checkedDontShowAgain = true;
            }
            if (checkedDontShowAgain) break;
          }
        }

        const btnCandidates = Array.from(
          modal.querySelectorAll('button, [role="button"], a[role="button"]'),
        ).filter((b) => isVisible(b));

        let continueBtn: HTMLElement | null = null;
        for (const b of btnCandidates) {
          const txt = (b.textContent || b.getAttribute('aria-label') || '')
            .replace(/\s+/g, ' ')
            .trim();
          if (!txt) continue;
          if (/^(x|×|close|đóng|hủy|cancel)$/i.test(txt)) continue;
          if (/^(tiếp tục|continue|ok|got it|xác nhận|confirm)$/i.test(txt)) {
            continueBtn = b;
            break;
          }
        }
        if (!continueBtn) {
          for (const b of btnCandidates) {
            const txt = (b.textContent || '').replace(/\s+/g, ' ').trim();
            if (/tiếp tục|continue|got it/i.test(txt)) {
              continueBtn = b;
              break;
            }
          }
        }

        if (continueBtn) {
          continueBtn.click();
          return {
            found: true,
            clickedContinue: true,
            checkedDontShowAgain,
          };
        }

        return {
          found: true,
          clickedContinue: false,
          checkedDontShowAgain,
        };
      })
      .catch(() => ({
        found: false,
        clickedContinue: false,
        checkedDontShowAgain: false,
      }));

    if (!stepResult.found) {
      return { found: false, dismissed: false, checkedDontShowAgain: false };
    }

    const deadline = Date.now() + 1400;
    let dismissed = false;
    while (Date.now() < deadline) {
      await host?.interruptibleSleep(120);
      const stillOpen = await page
        .evaluate(() => {
          const warningRegex =
            /việc sắp xếp lại ảnh ở đây|không phản ánh trên agoda|reordering photos here|may not reflect on agoda|may not be reflected/i;
          const nodes = Array.from(
            document.querySelectorAll(
              '[role="dialog"], [aria-modal="true"], .modal, [class*="Modal"], [class*="Dialog"]',
            ),
          );
          for (const el of nodes) {
            if (!(el instanceof HTMLElement)) continue;
            const st = window.getComputedStyle(el);
            if (
              st.display === 'none' ||
              st.visibility === 'hidden' ||
              parseFloat(st.opacity || '1') <= 0.01
            ) {
              continue;
            }
            const r = el.getBoundingClientRect();
            if (r.width > 12 && r.height > 12 && warningRegex.test(el.textContent || '')) {
              return true;
            }
          }
          return false;
        })
        .catch(() => false);
      if (!stillOpen) {
        dismissed = true;
        break;
      }
    }

    if (dismissed || stepResult.clickedContinue) {
      if (!host.isWarningModalDismissed?.()) {
        host.markWarningModalDismissed?.();
        host.emitState();
      }
      host.addLog(
        'info',
        `Đã tự ${
          stepResult.checkedDontShowAgain ? 'tích "Không xem lại" & ' : ''
        }bấm "Tiếp tục" để đóng modal cảnh báo sắp xếp Agoda.`,
      );
    }

    return {
      found: true,
      dismissed: dismissed || stepResult.clickedContinue,
      checkedDontShowAgain: stepResult.checkedDontShowAgain,
    };
  }

  async isAgodaLoginRequired(page: Page): Promise<boolean> {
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

  async ensureAllPhotosTabActive(page: Page, host?: AgodaHostCallbacks): Promise<string> {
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

    await host?.interruptibleSleep(700);
    return title || 'Agoda Property';
  }

  async extractAgodaSectionsFromReactFiber(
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

        const propRegex =
          /ảnh cơ sở lưu trú|ảnh nơi lưu trú|property photos?|hình ảnh chỗ nghỉ|ảnh khách sạn|hotel photos?|main property|tổng quan/i;
        const roomRegex =
          /ảnh phòng|room photos?|hạng phòng|phòng ngủ|deluxe|suite|standard|superior|studio|villa|family|twin|double|king|queen/i;

        const propHeading = headingMatches.find(
          (h) => propRegex.test(h.text) && !roomRegex.test(h.text),
        );
        // Nếu trang không ghi tiêu đề riêng cho lưới Cơ sở lưu trú phía trên "Ảnh phòng (...)",
        // trả null để quét thẳng từng lưới DOM theo đúng thứ tự trên-dưới (không lấy nhầm "Ảnh phòng" làm Property).
        if (!propHeading && headingMatches.some((h) => roomRegex.test(h.text))) {
          return null;
        }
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
        if (!expectedPropCount && headingMatches.some((h) => roomRegex.test(h.text))) {
          return null;
        }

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

  async scanLiveAgodaSections(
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
          const addTile = img.closest('button, [data-testid*="add"], [class*="add-photo"], [class*="upload"]');
          const addText = (addTile?.textContent || img.parentElement?.textContent || '')
            .replace(/\s+/g, ' ')
            .trim();
          if (/^(?:Thêm ảnh|Add photo|Upload photo|Tải ảnh lên?)$/i.test(addText)) {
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
          if (
            /^\+?\s*(thêm ảnh|add photo|add photos|tải ảnh lên|upload photo)/i.test(
              cardText,
            )
          ) {
            continue;
          }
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

        let firstRoomHeadingTop = 0;
        const propHeadingRegex =
          /ảnh cơ sở lưu trú|ảnh nơi lưu trú|property photos?|hình ảnh chỗ nghỉ|ảnh khách sạn|hotel photos?|main property|tổng quan/i;
        const roomHeadingRegex =
          /ảnh phòng|room photos?|hạng phòng|phòng ngủ|deluxe|suite|standard|superior|studio|villa|family|twin|double|king|queen/i;
        const allHeadingNodes = Array.from(
          document.querySelectorAll('h1, h2, h3, h4, h5, [role="heading"], div, span, p'),
        );
        for (const el of allHeadingNodes) {
          if (el.closest('header, nav, footer, [role="dialog"]')) continue;
          const r = el.getBoundingClientRect();
          if (r.width <= 0 || r.height <= 0 || r.height > 90) continue;
          const raw = (el.textContent || '').replace(/\s+/g, ' ').trim();
          if (!raw || raw.length > 100) continue;
          if (/mọi ảnh|tất cả ảnh|all photos?|tải ảnh lên|upload/i.test(raw)) {
            continue;
          }
          if (roomHeadingRegex.test(raw) && !propHeadingRegex.test(raw)) {
            const absTopH = r.top + window.scrollY;
            if (firstRoomHeadingTop === 0 || absTopH < firstRoomHeadingTop) {
              firstRoomHeadingTop = absTopH;
            }
          }
        }

        const headingStubs: Array<{ text: string; top: number }> = [];
        if (collectHeadings) {
          const seenH = new Set<string>();
          for (const el of allHeadingNodes) {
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

        return { sectionsOut, headingStubs, firstRoomHeadingTop };
      },
      { collectHeadings: includeHeadingStubs },
    );

    const firstRoomTop = rawEval.firstRoomHeadingTop || 0;
    const parsedSections: RawDomAgodaSection[] = rawEval.sectionsOut.map(
      (raw) => {
        const parsed = parseSectionHeadingText(
          raw.headingText,
          raw.domSectionIndex,
        );
        // Nếu lưới #1 nằm phía trên tiêu đề "Ảnh phòng (...)" mà không có tiêu đề tường minh, luôn coi là Cơ sở lưu trú
        const isAboveFirstRoom =
          raw.domSectionIndex === 0 &&
          firstRoomTop > 0 &&
          raw.containerTop + 20 < firstRoomTop;
        const effectiveKind: AgodaSectionKind = isAboveFirstRoom
          ? 'property'
          : parsed.kind;
        const effectiveTitle =
          effectiveKind === 'property' && !raw.headingText
            ? 'Ảnh cơ sở lưu trú / Tòa nhà & Dịch vụ'
            : parsed.sectionTitle;
        const effectiveBaseName =
          effectiveKind === 'property' && !raw.headingText
            ? 'Ảnh cơ sở lưu trú / Tòa nhà & Dịch vụ'
            : parsed.baseName;

        return {
          sectionId: buildSectionId(
            effectiveKind,
            raw.domSectionIndex,
            effectiveBaseName,
          ),
          sectionTitle: effectiveTitle,
          baseName: effectiveBaseName,
          kind: effectiveKind,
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
      const firstSec = parsedSections[0];
      const looksExplicitRoom =
        /ảnh phòng|room photos?|hạng phòng|phòng ngủ|deluxe|suite|standard|superior|studio|villa|family|twin|double|king|queen/i.test(
          firstSec.sectionTitle,
        ) &&
        !/ảnh cơ sở lưu trú|ảnh nơi lưu trú|property photos?|hình ảnh chỗ nghỉ|ảnh khách sạn|hotel photos?/i.test(
          firstSec.sectionTitle,
        );
      if (!looksExplicitRoom) {
        firstSec.kind = 'property';
        firstSec.sectionId = 'property_main';
      }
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

  async preloadPropertySectionFast(session: AgodaSessionHandle, host: AgodaHostCallbacks, cleanupDom: (page?: Page | null) => Promise<void>): Promise<RawDomAgodaSection[]> {
    // Priority 1: React Fiber state
    const fiberSections = await host.withSafePage!(
      session,
      'Đọc React State',
      (page) => this.extractAgodaSectionsFromReactFiber(page),
    );
    if (fiberSections && fiberSections.length > 0) {
      const propSec =
        fiberSections.find((s) => s.kind === 'property') || fiberSections[0];
      host.addLog(
        'success',
        `Đọc thẳng React State (< 0.5s): lấy ngay ${propSec.cards.length} ảnh [${propSec.sectionTitle}] không cần cuộn trang!`,
      );
      return fiberSections;
    }

    // Priority 2: Cuộn tự nhiên theo từng bước (không mở viewport ảo, không ẩn section)
    host.addLog(
      'info',
      'Đang quét các khu vực ảnh trên Viewport thật 1:1 (tách riêng Ảnh cơ sở lưu trú và Ảnh phòng)...',
    );

    const collectedPropertyMap = new Map<string, RawDomAgodaCard>();
    let bestPropertyHeader = 'Ảnh cơ sở lưu trú / Tòa nhà & Dịch vụ';
    let bestPropertyExpected: number | null = null;
    let latestSections: RawDomAgodaSection[] = [];

    try {
      await host.withSafePage!(session, 'Đưa trang về đầu lưới tự nhiên', async (page) => {
        await cleanupDom(page).catch(() => undefined);
        await host.clearAnyDeviceMetricsOverride?.(session).catch(() => undefined);
        await page
          .evaluate(() => window.scrollTo(0, 0))
          .catch(() => undefined);
      });
      await host?.interruptibleSleep(120);

      const hardDeadline = Date.now() + 15_000;
      let prevCount = 0;
      let unchangedTicks = 0;

      for (let tick = 0; tick < 16; tick++) {
        host.checkStop();
        if (Date.now() > hardDeadline) break;

        const sectionsNow = await host.withSafePage!(
          session,
          `Quét khung nhanh #${tick + 1}`,
          (page) =>
            this.scanLiveAgodaSections(page, {
              includeHeadingStubs: true,
            }),
        );
        latestSections = sectionsNow;

        const propSecNow = sectionsNow.find((s) => s.kind === 'property');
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

        const navMetrics = await host.withSafePage!(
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
                  roomBoundaryTop > 0 && curY + vh >= roomBoundaryTop + 180;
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
        await host?.interruptibleSleep(120);
      }

      await host.withSafePage!(session, 'Cuộn về đầu trang', async (page) => {
        await page.evaluate(() => window.scrollTo(0, 0)).catch(() => undefined);
      });
    } finally {
      await host.clearAnyDeviceMetricsOverride?.(session).catch(() => undefined);
      await host?.interruptibleSleep(120).catch(() => undefined);
    }

    // Hợp nhất các card đã gom trong suốt các nhịp cuộn vào section 'property'
    if (latestSections.length > 0) {
      const propIdx = latestSections.findIndex((s) => s.kind === 'property');
      if (
        propIdx >= 0 &&
        collectedPropertyMap.size > latestSections[propIdx].cards.length
      ) {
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

  async fetchThumbnailBuffers(page: Page | null,
    cards: Array<{ thumbUrl: string }>,
    signal: AbortSignal, host: AgodaHostCallbacks): Promise<Array<Buffer | null>> {
    const results: Array<Buffer | null> = new Array(cards.length).fill(null);
    let cursor = 0;
    const concurrency = 16;

    const worker = async () => {
      while (cursor < cards.length) {
        if (host.isStopRequested() || signal.aborted) return;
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
              'User-Agent': AGODA_CHROME_UA,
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
                'User-Agent': AGODA_CHROME_UA,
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
          results[idx] = rawBuf;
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
        'User-Agent': AGODA_CHROME_UA,
        Referer: 'https://portal.agoda.com/',
      },
    });
    const contentType =
      String(resp.headers['content-type'] || '').split(';')[0] || 'image/jpeg';
    return { buffer: Buffer.from(resp.data), contentType };
  }

  /**
   * Bọc nhẹ fetch/XHR/sendBeacon trong trình duyệt để trả HTTP 200 tức thì cho các gói telemetry nặng
   * (egglytics-ingest, webanalytics, appInsights), tránh bão 413 và phình RAM mà không dùng Request Abort.
   */
  async installAgodaTelemetryShield(page: Page): Promise<boolean> {
    if (!page || page.isClosed()) return false;

    const shieldScript = () => {
      const w = window as unknown as Record<string, unknown>;
      if (w.__hisTelemetryShieldInstalled) return true;
      w.__hisTelemetryShieldInstalled = true;
      w.__hisTelemetryShieldCount = Number(w.__hisTelemetryShieldCount || 0);

      const telemetryRe =
        /egglytics-ingest|webanalytics|appInsights|applicationinsights/i;

      const extractUrl = (input: unknown): string => {
        if (typeof input === 'string') return input;
        if (input && typeof input === 'object') {
          const obj = input as { url?: unknown; href?: unknown };
          if (typeof obj.url === 'string') return obj.url;
          if (typeof obj.href === 'string') return obj.href;
        }
        return String(input || '');
      };

      const origFetch = window.fetch?.bind(window);
      if (typeof origFetch === 'function') {
        window.fetch = function (
          input: RequestInfo | URL,
          init?: RequestInit,
        ): Promise<Response> {
          const u = extractUrl(input);
          if (telemetryRe.test(u)) {
            w.__hisTelemetryShieldCount =
              Number(w.__hisTelemetryShieldCount || 0) + 1;
            return Promise.resolve(
              new Response('{}', {
                status: 200,
                headers: { 'Content-Type': 'application/json' },
              }),
            );
          }
          return origFetch(input, init);
        };
      }

      if (typeof navigator.sendBeacon === 'function') {
        const origBeacon = navigator.sendBeacon.bind(navigator);
        navigator.sendBeacon = function (
          url: string | URL,
          data?: BodyInit | null,
        ): boolean {
          if (telemetryRe.test(String(url || ''))) {
            w.__hisTelemetryShieldCount =
              Number(w.__hisTelemetryShieldCount || 0) + 1;
            return true;
          }
          return origBeacon(url, data);
        };
      }

      const xhrProto = XMLHttpRequest.prototype as XMLHttpRequest & {
        __hisOrigOpen?: XMLHttpRequest['open'];
        __hisOrigSend?: XMLHttpRequest['send'];
      };
      if (!xhrProto.__hisOrigOpen) {
        const origOpen = xhrProto.open;
        const origSend = xhrProto.send;
        xhrProto.__hisOrigOpen = origOpen;
        xhrProto.__hisOrigSend = origSend;

        xhrProto.open = function (
          this: XMLHttpRequest & { __hisShieldedTelemetry?: boolean },
          method: string,
          url: string | URL,
          asyncFlag?: boolean,
          username?: string | null,
          password?: string | null,
        ) {
          this.__hisShieldedTelemetry = telemetryRe.test(String(url || ''));
          return origOpen.apply(
            this,
            [method, url, asyncFlag ?? true, username ?? null, password ?? null],
          );
        } as XMLHttpRequest['open'];

        xhrProto.send = function (
          this: XMLHttpRequest & { __hisShieldedTelemetry?: boolean },
          body?: Document | XMLHttpRequestBodyInit | null,
        ) {
          if (this.__hisShieldedTelemetry) {
            w.__hisTelemetryShieldCount =
              Number(w.__hisTelemetryShieldCount || 0) + 1;
            const xhrRef = this;
            setTimeout(() => {
              try {
                Object.defineProperty(xhrRef, 'readyState', {
                  configurable: true,
                  get: () => 4,
                });
                Object.defineProperty(xhrRef, 'status', {
                  configurable: true,
                  get: () => 200,
                });
                Object.defineProperty(xhrRef, 'statusText', {
                  configurable: true,
                  get: () => 'OK',
                });
                Object.defineProperty(xhrRef, 'responseText', {
                  configurable: true,
                  get: () => '{}',
                });
                Object.defineProperty(xhrRef, 'response', {
                  configurable: true,
                  get: () => '{}',
                });
              } catch {
                // ignore non-configurable runtime environments
              }
              try {
                if (typeof xhrRef.onreadystatechange === 'function') {
                  xhrRef.onreadystatechange(new Event('readystatechange'));
                }
                xhrRef.dispatchEvent(new Event('readystatechange'));
                if (typeof xhrRef.onload === 'function') {
                  xhrRef.onload(new ProgressEvent('load'));
                }
                xhrRef.dispatchEvent(new ProgressEvent('load'));
                if (typeof xhrRef.onloadend === 'function') {
                  xhrRef.onloadend(new ProgressEvent('loadend'));
                }
                xhrRef.dispatchEvent(new ProgressEvent('loadend'));
              } catch {
                // ignore listener errors
              }
            }, 0);
            return;
          }
          return origSend.apply(this, [body ?? null]);
        };
      }

      return true;
    };

    await page.addInitScript(shieldScript).catch(() => undefined);
    const applied = await page.evaluate(shieldScript).catch(() => false);
    return Boolean(applied);
  }
}
