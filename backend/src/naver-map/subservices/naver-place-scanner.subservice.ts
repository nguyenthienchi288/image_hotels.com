import { Injectable, Logger, Optional } from '@nestjs/common';
import axios from 'axios';
import { Frame, Page } from 'playwright-core';
import { KeepAwakeJigglerService } from '../../overnight-mode/keep-awake-jiggler.service';
import { SelectorRegistryService } from '../../selectors/selector-registry.service';
import {
  extractZoomFromNaverUrl,
  normalizeKoreaCoords,
  unwrapNaverImageUrl,
} from '../naver-map.utils';
import {
  BuildingAnchorCandidate,
  CandidateImage,
  JUNK_IMAGE_REGEX,
  NAVER_CHROME_UA,
  NaverHostCallbacks,
} from './naver-subservice.types';

@Injectable()
export class NaverPlaceScannerSubservice {
  private readonly logger = new Logger(NaverPlaceScannerSubservice.name);

  constructor(
    @Optional() private readonly keepAwake?: KeepAwakeJigglerService,
    @Optional() private readonly selectors?: SelectorRegistryService,
  ) {}

  static extractPlaceIdFromUrlHelper(url: string): string | null {
    const m = url.match(/\/place\/(\d+)/);
    return m ? m[1] : null;
  }

  extractOriginFromAllSearchJson(
    json: unknown,
    fallbackName: string,
  ): BuildingAnchorCandidate | null {
    const root = json as {
      result?: {
        place?: { list?: Array<Record<string, unknown>> };
        address?: {
          list?: Array<Record<string, unknown>>;
          roadAddress?: { list?: Array<Record<string, unknown>> };
          jibunsAddress?: { list?: Array<Record<string, unknown>> };
        };
      };
    };

    const placeList = root?.result?.place?.list;
    if (Array.isArray(placeList) && placeList.length > 0) {
      const firstPlace =
        placeList.find(
          (item) =>
            !item?.isAd && !item?.adId && !item?.sponsor && item?.type !== 'ad',
        ) || placeList[0];
      if (firstPlace) {
        const coords = normalizeKoreaCoords(firstPlace.x, firstPlace.y);
        if (coords) {
          return {
            nameKo: String(firstPlace.name || fallbackName).trim(),
            placeId: firstPlace.id ? String(firstPlace.id).trim() : undefined,
            lat: coords.lat,
            lng: coords.lng,
          };
        }
      }
    }

    const addrCandidates = [
      ...(Array.isArray(root?.result?.address?.list)
        ? root.result.address.list
        : []),
      ...(Array.isArray(root?.result?.address?.roadAddress?.list)
        ? root.result.address.roadAddress.list
        : []),
      ...(Array.isArray(root?.result?.address?.jibunsAddress?.list)
        ? root.result.address.jibunsAddress.list
        : []),
    ];

    for (const addr of addrCandidates) {
      const coords = normalizeKoreaCoords(addr?.x, addr?.y);
      if (coords) {
        const nameKo = String(
          addr?.name ||
            addr?.fullAddress ||
            addr?.roadAddress ||
            fallbackName,
        ).trim();
        return {
          nameKo,
          lat: coords.lat,
          lng: coords.lng,
        };
      }
    }

    return null;
  }

  async fetchAllSearchJson(query: string,
    mapPage?: Page, host?: NaverHostCallbacks): Promise<unknown | null> {
    if (!query.trim()) return null;

    const searchCoord = host?.getBuildingOrigin?.()
      ? `${host?.getBuildingOrigin?.().lng};${host?.getBuildingOrigin?.().lat}`
      : '127.0276;37.4979';

    const hasResultData = (data: unknown): boolean => {
      const rec = data as {
        result?: {
          ncaptcha?: unknown;
          place?: { list?: unknown[] };
          address?: { list?: unknown[] };
        };
      };
      if (!rec?.result || rec.result.ncaptcha) return false;
      const pLen = Array.isArray(rec.result.place?.list)
        ? rec.result.place!.list!.length
        : 0;
      const aLen = Array.isArray(rec.result.address?.list)
        ? rec.result.address!.list!.length
        : 0;
      return pLen > 0 || aLen > 0;
    };

    if (mapPage) {
      try {
        const res = await mapPage.evaluate(
          async ({ q, coord }: { q: string; coord: string }) => {
            const r = await fetch(
              `/p/api/search/allSearch?query=${encodeURIComponent(q)}&type=all&searchCoord=${encodeURIComponent(coord)}`,
              { credentials: 'include' },
            );
            if (!r.ok) return null;
            return r.json();
          },
          { q: query, coord: searchCoord },
        );
        if (hasResultData(res)) return res;
      } catch {
        // fallback
      }
    }

    try {
      const resp = await axios.get(
        'https://map.naver.com/p/api/search/allSearch',
        {
          params: { query, type: 'all', searchCoord },
          timeout: 8000,
          headers: {
            'User-Agent': NAVER_CHROME_UA,
            Referer: 'https://map.naver.com/',
            Accept: 'application/json, text/plain, */*',
          },
        },
      );
      if (hasResultData(resp.data)) return resp.data;
      return null;
    } catch {
      return null;
    }
  }

  async lookupPlaceCoordsViaAllSearch(mapPage: Page | undefined,
    placeId: string,
    nameKo: string,
    address?: string, host?: NaverHostCallbacks): Promise<{ lat: number; lng: number } | null> {
    const queries = Array.from(
      new Set(
        [`${nameKo} ${address || ''}`.trim(), nameKo.trim()].filter(Boolean),
      ),
    );

    for (const q of queries) {
      const data = await this.fetchAllSearchJson(q, mapPage, host);
      if (!data) continue;
      const root = data as {
        result?: { place?: { list?: Array<Record<string, unknown>> } };
      };
      const list = root?.result?.place?.list;
      if (!Array.isArray(list) || list.length === 0) continue;

      const exact =
        list.find((item) => String(item?.id || '').trim() === placeId) ||
        list[0];
      if (!exact) continue;

      const coords = normalizeKoreaCoords(exact.x, exact.y);
      if (coords) return coords;
    }

    return null;
  }

  async extractAnchorCoordsFromFrames(
    page: Page,
  ): Promise<{ lat: number; lng: number } | null> {
    for (const f of page.frames()) {
      const coords = await f
        .evaluate(() => {
          const win = window as unknown as {
            __APOLLO_STATE__?: Record<string, Record<string, unknown>>;
          };
          const state = win.__APOLLO_STATE__;
          if (!state || typeof state !== 'object') return null;

          for (const [k, obj] of Object.entries(state)) {
            if (!obj || typeof obj !== 'object') continue;
            if (!/PlaceDetailBase:|Summary:|PlaceSummary:/i.test(k)) continue;
            if (obj.isAd || obj.adId) continue;

            const c = obj.coordinate as Record<string, unknown> | undefined;
            const rawX = obj.x ?? c?.x ?? c?.longitude;
            const rawY = obj.y ?? c?.y ?? c?.latitude;
            if (rawX !== undefined && rawY !== undefined) {
              return { rawX, rawY };
            }
          }
          return null;
        })
        .catch(() => null);
      if (coords) {
        const normalized = normalizeKoreaCoords(coords.rawX, coords.rawY);
        if (normalized) return normalized;
      }
    }
    return null;
  }

  async ensureTightZoom(
    page: Page,
    targetMinZoom = 17.5,
    host?: NaverHostCallbacks,
  ) {
    let currentZoom = extractZoomFromNaverUrl(page.url());
    if (currentZoom !== undefined && currentZoom >= targetMinZoom) {
      host?.addLog(
        'info',
        `Mức zoom bản đồ hiện tại đang chuẩn sát tòa nhà (zoom=${currentZoom}).`,
      );
      return;
    }

    host?.addLog(
      'info',
      `Đang phóng to bản đồ từ zoom=${currentZoom ?? '?'} lên mức >= ${targetMinZoom} sát chân tòa nhà...`,
    );

    for (let attempt = 0; attempt < 8; attempt++) {
      if (Boolean(host?.isStopRequested())) break;
      currentZoom = extractZoomFromNaverUrl(page.url());
      if (currentZoom !== undefined && currentZoom >= targetMinZoom) {
        host?.addLog('success', `Đã khóa zoom sát tòa nhà (zoom=${currentZoom}).`);
        return;
      }

      const prevZoom = currentZoom;
      let clickedBtn = false;

      const zoomBtnSelectors = [
        'button.btn_Widget_zoomin',
        'button.btn_zoom_in',
        'button[title*="확대"]',
        'button[aria-label*="확대"]',
        '.btn_zoom_in',
      ];
      for (const sel of zoomBtnSelectors) {
        const btn = page.locator(sel).first();
        if (
          (await btn.count().catch(() => 0)) > 0 &&
          (await btn.isVisible().catch(() => false))
        ) {
          await btn.click({ timeout: 2500 }).catch(() => undefined);
          clickedBtn = true;
          break;
        }
      }

      await page.waitForTimeout(450);
      const afterBtnZoom = extractZoomFromNaverUrl(page.url());
      if (!clickedBtn || afterBtnZoom === prevZoom) {
        const vp = page.viewportSize() || { width: 1280, height: 800 };
        await this.keepAwake?.pauseJiggleFor(3000);
        await page.mouse.move(
          Math.round(vp.width * 0.72),
          Math.round(vp.height * 0.5),
        );
        await page.mouse.wheel(0, -600);
        await page.waitForTimeout(550);
      }
    }
  }

  async searchCategoryInPlace(
    page: Page,
    koKeyword: string,
  ): Promise<boolean> {
    try {
      const clearBtn = page
        .locator(
          'button.btn_clear, button[aria-label*="삭제"], button[title*="삭제"], .search_input_box button[class*="clear"]',
        )
        .first();
      if (
        (await clearBtn.count().catch(() => 0)) > 0 &&
        (await clearBtn.isVisible().catch(() => false))
      ) {
        await clearBtn.click({ timeout: 2500 }).catch(() => undefined);
        await page.waitForTimeout(300);
      }

      const inputSelectors = [
        'input.input_search',
        '.search_input_box input',
        'input[placeholder*="검색"]',
        'input[role="combobox"]',
      ];

      for (const sel of inputSelectors) {
        const inputLoc = page.locator(sel).first();
        if (
          (await inputLoc.count().catch(() => 0)) > 0 &&
          (await inputLoc.isVisible().catch(() => false))
        ) {
          await inputLoc.click({ timeout: 3500 });
          await page.keyboard.press('Control+A').catch(() => undefined);
          await page.keyboard.press('Backspace').catch(() => undefined);
          await inputLoc.fill(koKeyword, { timeout: 3500 });
          await page.waitForTimeout(250);
          await inputLoc.press('Enter');
          return true;
        }
      }
      return false;
    } catch {
      return false;
    }
  }

  async clickSearchInCurrentMapIfVisible(
    page: Page,
    host?: NaverHostCallbacks,
  ) {
    try {
      const outerBtn = page
        .locator('button, a')
        .filter({ hasText: '현 지도에서 검색' })
        .first();
      if (
        (await outerBtn.count().catch(() => 0)) > 0 &&
        (await outerBtn.isVisible().catch(() => false))
      ) {
        await outerBtn.click({ timeout: 3000 }).catch(() => undefined);
        host?.addLog(
          'info',
          'Đã bấm nút "현 지도에서 검색" khóa vùng bản đồ hiện tại.',
        );
        await page.waitForTimeout(2000);
        return;
      }

      const searchFrame = await this.findSearchFrame(page, 2000, host);
      if (searchFrame) {
        const frameBtn = searchFrame
          .locator('button, a')
          .filter({ hasText: '현 지도에서 검색' })
          .first();
        if (
          (await frameBtn.count().catch(() => 0)) > 0 &&
          (await frameBtn.isVisible().catch(() => false))
        ) {
          await frameBtn.click({ timeout: 3000 }).catch(() => undefined);
          host?.addLog('info', 'Đã bấm "현 지도에서 검색" trong khung danh sách.');
          await page.waitForTimeout(2000);
        }
      }
    } catch {
      // ignore
    }
  }

  async waitForStrictPlaceIdChange(page: Page,
    prevPlaceId: string,
    timeoutMs: number, host: NaverHostCallbacks): Promise<string | null> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (Boolean(host?.isStopRequested())) return null;
      const pageId = NaverPlaceScannerSubservice.extractPlaceIdFromUrlHelper(page.url());
      const iframeSrc = await page
        .evaluate(() => {
          const el = document.querySelector(
            'iframe#entryIframe',
          ) as HTMLIFrameElement | null;
          return el ? el.getAttribute('src') || el.src || '' : '';
        })
        .catch(() => '');
      const frameId = NaverPlaceScannerSubservice.extractPlaceIdFromUrlHelper(iframeSrc);
      const current = frameId || pageId;
      if (current && current !== prevPlaceId) {
        return current;
      }
      await page.waitForTimeout(220);
    }
    return null;
  }

  async findSearchFrame(page: Page,
    timeoutMs = 9000, host?: NaverHostCallbacks): Promise<Frame | null> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (Boolean(host?.isStopRequested())) return null;
      try {
        const el = await page.$('iframe#searchIframe');
        if (el) {
          const frame = await el.contentFrame();
          if (frame) {
            const ready = await frame
              .evaluate(() => Boolean(document.body))
              .catch(() => false);
            if (ready) return frame;
          }
        }
        const byUrl = page
          .frames()
          .find(
            (f) =>
              f.url().includes('pcmap.place.naver.com') &&
              (f.url().includes('/list') || f.url().includes('search')),
          );
        if (byUrl) {
          const ready = await byUrl
            .evaluate(() => Boolean(document.body))
            .catch(() => false);
          if (ready) return byUrl;
        }
      } catch {
        // retry
      }
      await page.waitForTimeout(300);
    }
    return null;
  }

  async findEntryFrame(page: Page,
    timeoutMs = 5000, host?: NaverHostCallbacks): Promise<Frame | null> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (Boolean(host?.isStopRequested())) return null;
      try {
        const el = await page.$('iframe#entryIframe');
        if (el) {
          const frame = await el.contentFrame();
          if (frame) {
            const ready = await frame
              .evaluate(() => Boolean(document.body))
              .catch(() => false);
            if (ready) return frame;
          }
        }
        const byUrl = page
          .frames()
          .find(
            (f) =>
              f.url().includes('pcmap.place.naver.com') &&
              f.url().includes('/place/'),
          );
        if (byUrl) {
          const ready = await byUrl
            .evaluate(() => Boolean(document.body))
            .catch(() => false);
          if (ready) return byUrl;
        }
      } catch {
        // retry
      }
      await page.waitForTimeout(250);
    }
    return null;
  }

  async extractDetailFromFrame(frame: Frame, placeId: string) {
    return frame
      .evaluate((pid: string) => {
        const win = window as unknown as {
          __APOLLO_STATE__?: Record<string, Record<string, unknown>>;
        };
        const apollo = win.__APOLLO_STATE__ || {};
        const base =
          apollo[`PlaceDetailBase:${pid}`] ||
          Object.entries(apollo).find(([k]) =>
            k.startsWith('PlaceDetailBase:'),
          )?.[1];

        let nameKo = typeof base?.name === 'string' ? base.name : '';
        let categoryKo =
          typeof base?.category === 'string'
            ? base.category
            : Array.isArray(base?.category)
              ? (base.category as unknown[])
                  .filter((x) => typeof x === 'string')
                  .join(',')
              : '';
        let roadAddressKo =
          typeof base?.roadAddress === 'string' ? base.roadAddress : '';
        let addressKo = typeof base?.address === 'string' ? base.address : '';
        let phone =
          typeof base?.phone === 'string'
            ? base.phone
            : typeof base?.virtualPhone === 'string'
              ? base.virtualPhone
              : '';
        let rating =
          base?.visitorReviewsScore !== undefined &&
          base?.visitorReviewsScore !== null
            ? String(base.visitorReviewsScore)
            : '';
        let reviewCount =
          base?.visitorReviewsTotal !== undefined &&
          base?.visitorReviewsTotal !== null
            ? String(base.visitorReviewsTotal)
            : '';
        const microArr = Array.isArray(base?.microReviews)
          ? (base.microReviews as unknown[]).filter((x) => typeof x === 'string')
          : [];
        let descriptionKo =
          typeof base?.description === 'string'
            ? base.description
            : microArr.join(' · ');

        const cObj = base?.coordinate as Record<string, unknown> | undefined;
        let rawX: unknown = base?.x ?? cObj?.x ?? cObj?.longitude;
        let rawY: unknown = base?.y ?? cObj?.y ?? cObj?.latitude;

        // Quét đệ quy mọi object trong __APOLLO_STATE__ tìm tọa độ Hàn Quốc nếu base thiếu
        if (rawX === undefined || rawY === undefined) {
          const stack: unknown[] = [apollo];
          const seen = new Set<unknown>();
          while (stack.length > 0) {
            const curr = stack.pop();
            if (!curr || typeof curr !== 'object' || seen.has(curr)) continue;
            seen.add(curr);
            const rec = curr as Record<string, unknown>;
            const cx = rec.x ?? rec.longitude;
            const cy = rec.y ?? rec.latitude;
            const nx = Number(cx);
            const ny = Number(cy);
            if (
              (nx > 124 && nx < 132 && ny > 33 && ny < 39) ||
              Math.abs(nx) > 1000000
            ) {
              rawX = cx;
              rawY = cy;
              break;
            }
            for (const v of Object.values(rec)) {
              if (v && typeof v === 'object') stack.push(v);
            }
          }
        }

        let businessHours = '';

        const apolloPhotos: string[] = [];
        for (const [k, obj] of Object.entries(apollo)) {
          if (!obj || typeof obj !== 'object') continue;
          if (!businessHours && /BusinessHours/i.test(k)) {
            const statusText =
              typeof obj.status === 'string'
                ? obj.status
                : typeof obj.description === 'string'
                  ? obj.description
                  : '';
            if (statusText) businessHours = statusText;
          }
          for (const field of ['origin', 'originalUrl', 'imageUrl', 'url']) {
            const v = obj[field];
            if (
              typeof v === 'string' &&
              /^https?:\/\//i.test(v) &&
              v.includes('pstatic.net')
            ) {
              apolloPhotos.push(v);
            }
          }
        }

        const titleRoot = document.getElementById('_title');
        if (titleRoot) {
          const spans = Array.from(titleRoot.querySelectorAll('span')).map((s) =>
            (s.textContent || '').replace(/\s+/g, ' ').trim(),
          );
          if (!nameKo && spans[0]) nameKo = spans[0];
          if (!categoryKo && spans[1]) categoryKo = spans[1];
        }
        if (!nameKo) {
          const h1 = document.querySelector('h1, [role="heading"]');
          nameKo = (h1?.textContent || '').replace(/\s+/g, ' ').trim();
        }
        if (!roadAddressKo && !addressKo) {
          const addrEl = document.querySelector(
            'span.LDgIH, span[class*="address"], [data-nclicks-area-code="adr"]',
          );
          addressKo = (addrEl?.textContent || '').replace(/\s+/g, ' ').trim();
        }
        if (!phone) {
          const telEl = document.querySelector('span.xlx7Q, a[href^="tel:"]');
          phone = (telEl?.textContent || '').replace(/\s+/g, ' ').trim();
        }
        if (!businessHours) {
          const hourEl = document.querySelector(
            'div.O8qbU.pSavy em, div.A_cdD em, div.y6tNq span',
          );
          businessHours = (hourEl?.textContent || '')
            .replace(/\s+/g, ' ')
            .trim();
        }
        if (!rating) {
          const ratingEl = document.querySelector(
            'span.PXMot.LXIwF, span.PXMot em, [class*="star"] em',
          );
          rating = (ratingEl?.textContent || '').replace(/[^0-9.]/g, '');
        }
        if (!descriptionKo) {
          const descEl = document.querySelector(
            'div.zPfVt, span.zPfVt, [class*="description"]',
          );
          descriptionKo = (descEl?.textContent || '')
            .replace(/\s+/g, ' ')
            .trim();
        }

        return {
          nameKo: nameKo || undefined,
          categoryKo: categoryKo || undefined,
          addressKo: addressKo || undefined,
          roadAddressKo: roadAddressKo || undefined,
          phone: phone || undefined,
          businessHours: businessHours || undefined,
          rating: rating || undefined,
          reviewCount: reviewCount || undefined,
          descriptionKo: descriptionKo || undefined,
          rawX,
          rawY,
          apolloPhotos,
        };
      }, placeId)
      .catch(() => ({
        nameKo: undefined,
        categoryKo: undefined,
        addressKo: undefined,
        roadAddressKo: undefined,
        phone: undefined,
        businessHours: undefined,
        rating: undefined,
        reviewCount: undefined,
        descriptionKo: undefined,
        rawX: undefined,
        rawY: undefined,
        apolloPhotos: [] as string[],
      }));
  }

  async collectPhotoCandidatesFromFrame(frame: Frame,
    page: Page,
    seedPhotos: string[],
    netPhotos: string[],
    apolloPhotos: string[],
    maxPhotosPerPlace: number,
    preferOfficialPhotos: boolean,
    wideShotOnly = true, host?: NaverHostCallbacks): Promise<CandidateImage[]> {
    const collected: CandidateImage[] = [];
    const seenOriginal = new Set<string>();

    const addRawUrl = (rawUrl: string, markedOfficial: boolean) => {
      if (!rawUrl || JUNK_IMAGE_REGEX.test(rawUrl)) return;
      if (!/^https?:\/\//i.test(rawUrl)) return;
      const originalUrl = unwrapNaverImageUrl(rawUrl);
      const normKey = originalUrl.split('#')[0];
      if (!originalUrl || seenOriginal.has(normKey)) return;
      seenOriginal.add(normKey);

      const isOfficial =
        markedOfficial ||
        /(ldb-phinf|naverbooking|place-phinf)/i.test(originalUrl);
      collected.push({ rawUrl, originalUrl, isOfficial });
    };

    const appendFromFrameDom = async (
      markedOfficial: boolean,
      scrolls = 3,
    ) => {
      for (let s = 0; s < scrolls; s++) {
        if (Boolean(host?.isStopRequested())) break;
        await frame
          .evaluate(() => {
            window.scrollBy(0, 1000);
          })
          .catch(() => undefined);
        await page.waitForTimeout(420);
      }

      const rawUrls: string[] = await frame
        .evaluate(() => {
          const urls: string[] = [];
          const junk =
            /(icon|logo|marker|sprite|badge|emoji|profile|avatar|static\.naver\.net\/maps|data:image|\.svg|\.gif|placeholder|btn_|ic_)/i;

          for (const img of Array.from(document.querySelectorAll('img'))) {
            const rect = img.getBoundingClientRect();
            if (
              rect.width > 0 &&
              rect.height > 0 &&
              (rect.width < 55 || rect.height < 55)
            ) {
              continue;
            }
            const src =
              img.getAttribute('src') ||
              img.getAttribute('data-src') ||
              img.getAttribute('data-lazy-src') ||
              '';
            if (src && /^https?:\/\//i.test(src) && !junk.test(src)) {
              urls.push(src);
            }
          }

          for (const el of Array.from(
            document.querySelectorAll('[style*="background-image"]'),
          )) {
            const rect = el.getBoundingClientRect();
            if (
              rect.width > 0 &&
              rect.height > 0 &&
              (rect.width < 55 || rect.height < 55)
            ) {
              continue;
            }
            const bg = (el as HTMLElement).style?.backgroundImage || '';
            const m = bg.match(/url\(["']?(https?:\/\/[^"')]+)["']?\)/i);
            if (m?.[1] && !junk.test(m[1])) {
              urls.push(m[1]);
            }
          }

          return urls;
        })
        .catch(() => []);

      for (const u of rawUrls) {
        addRawUrl(u, markedOfficial);
      }
    };

    if (wideShotOnly) {
      // Ưu tiên tuyệt đối các tab không gian tổng thể; bỏ qua hoàn toàn 음식 / 메뉴 / 영수증
      const spaceTabs: Array<{ pattern: RegExp; official: boolean }> = [
        { pattern: /^(외부|외관)$/, official: true },
        { pattern: /^내부$/, official: true },
        { pattern: /^전경$/, official: true },
        { pattern: /^업체$/, official: true },
      ];
      for (const tab of spaceTabs) {
        if (Boolean(host?.isStopRequested())) break;
        const clicked = await this.clickChipIfPresent(frame, page, tab.pattern);
        if (clicked) {
          await appendFromFrameDom(tab.official, 3);
        }
        if (collected.length >= maxPhotosPerPlace * 2) break;
      }

      if (collected.length < maxPhotosPerPlace * 2) {
        await this.clickChipIfPresent(frame, page, /^전체$/);
        await appendFromFrameDom(false, 3);
      }
    } else if (preferOfficialPhotos) {
      const clickedOfficial = await this.clickChipIfPresent(
        frame,
        page,
        /^업체$/,
      );
      if (clickedOfficial) {
        await appendFromFrameDom(true, 3);
      }

      if (collected.length < maxPhotosPerPlace * 2) {
        const clickedInterior = await this.clickChipIfPresent(
          frame,
          page,
          /^내부$/,
        );
        if (clickedInterior) {
          await appendFromFrameDom(true, 3);
        }
      }

      if (collected.length < maxPhotosPerPlace * 2) {
        await this.clickChipIfPresent(frame, page, /^전체$/);
        await appendFromFrameDom(false, 4);
      }
    } else {
      await appendFromFrameDom(false, 4);
    }

    for (const u of [
      ...apolloPhotos,
      ...(host?.getActivePlaceInterceptedPhotos?.() ?? []),
      ...netPhotos,
      ...seedPhotos,
    ]) {
      addRawUrl(u, false);
    }

    if (preferOfficialPhotos) {
      collected.sort((a, b) => Number(b.isOfficial) - Number(a.isOfficial));
    }

    return collected;
  }

  async clickChipIfPresent(
    frame: Frame,
    page: Page,
    pattern: RegExp,
  ): Promise<boolean> {
    try {
      const excludedTabRe = /^(음식|메뉴|메뉴판|영수증|가격)$/i;
      const chip = frame
        .locator('a, button, [role="tab"]')
        .filter({ hasText: pattern })
        .first();
      if (
        (await chip.count().catch(() => 0)) > 0 &&
        (await chip.isVisible().catch(() => false))
      ) {
        const chipTxt = ((await chip.innerText().catch(() => '')) || '').trim();
        if (excludedTabRe.test(chipTxt)) return false;
        await chip.click({ timeout: 3000 }).catch(() => undefined);
        await page.waitForTimeout(850);
        return true;
      }
    } catch {
      // ignore
    }
    return false;
  }
}
