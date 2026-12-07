import { Injectable, Logger, OnModuleDestroy, Optional } from '@nestjs/common';
import axios from 'axios';
import * as net from 'net';
import { Browser, BrowserContext, chromium, Page } from 'playwright-core';
import sharp from 'sharp';
import { AiHubService } from '../ai-hub/ai-hub.service';
import {
  CHROME_CACHE_CAP_ARGS,
  resolveSystemChromeExecutablePathSafe,
} from '../common/chrome-profile.util';
import {
  extractJsonFromGeminiText,
  GeminiClientService,
} from '../image-tools/gemini-client.service';
import { SceneClassifierService } from '../image-tools/scene-classifier.service';
import { OvernightModeService } from '../overnight-mode/overnight-mode.service';
import {
  NaverMapCategoryKey,
  NearbyMapProvider,
  PinterestSearchResponse,
  PinterestSearchResultItem,
} from './naver-map.types';

const CHROME_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const KO_LOCATION_MAP: Array<[RegExp, string]> = [
  [/해운대|haeundae/i, 'Haeundae Busan'],
  [/광안리|gwangalli/i, 'Gwangalli Busan'],
  [/서면|seomyeon/i, 'Seomyeon Busan'],
  [/남포|nampo/i, 'Nampo Busan'],
  [/기장|gijang/i, 'Gijang Busan'],
  [/강남|gangnam/i, 'Gangnam Seoul'],
  [/서초|seocho/i, 'Seocho Seoul'],
  [/명동|myeongdong/i, 'Myeongdong Seoul'],
  [/홍대|hongdae/i, 'Hongdae Seoul'],
  [/성수|seongsu/i, 'Seongsu Seoul'],
  [/이태원|itaewon/i, 'Itaewon Seoul'],
  [/종로|jongno/i, 'Jongno Seoul'],
  [/잠실|jamsil/i, 'Jamsil Seoul'],
  [/여의도|yeouido/i, 'Yeouido Seoul'],
  [/한남|hannam/i, 'Hannam Seoul'],
  [/송도|songdo/i, 'Songdo Incheon'],
  [/부산|busan/i, 'Busan'],
  [/서울|seoul/i, 'Seoul'],
  [/제주|jeju/i, 'Jeju'],
  [/인천|incheon/i, 'Incheon'],
  [/대구|daegu/i, 'Daegu'],
  [/대전|daejeon/i, 'Daejeon'],
  [/광주|gwangju/i, 'Gwangju'],
  [/경주|gyeongju/i, 'Gyeongju'],
  [/강릉|gangneung/i, 'Gangneung'],
  [/속초|sokcho/i, 'Sokcho'],
  [/여수|yeosu/i, 'Yeosu'],
  [/전주|jeonju/i, 'Jeonju'],
];

const JUNK_PIN_TITLE_RE =
  /\b(menu|price|recipe|quote|wallpaper|lockscreen|iphone|template|flyer|poster|infographic|collage|aesthetic\s+board|moodboard|logo|icon|sticker)\b/i;

const PINIMG_SIZE_PATH_RE =
  /^(https?:\/\/i\.pinimg\.com\/)(?:236x|474x|564x|736x|1200x|originals)(\/.+)$/i;

const ALLOWED_PROXY_HOST_RE =
  /(^|\.)(pinimg\.com|bing\.net|bing\.com|googleusercontent\.com|ggpht\.com|pstatic\.net|naver\.net)$/i;

export interface WideShotEvaluationCandidate {
  buffer: Buffer;
  source: 'pinterest' | 'naver' | 'google_maps';
  label?: string;
}

export interface WideShotEvaluationResult {
  keep: boolean;
  score: number;
  reason: string;
}

export function extractInternationalCityHint(
  cityRegionHint?: string,
  addressEn?: string,
  buildingQuery?: string,
): string {
  const candidates = [cityRegionHint, addressEn, buildingQuery]
    .map((s) => (s || '').trim())
    .filter(Boolean);

  const caCityMatch = candidates
    .join(' ')
    .match(
      /\b(Toronto|Vancouver|Montreal|Montréal|Calgary|Ottawa|Edmonton|Mississauga|Winnipeg|Quebec City|Halifax|Victoria|Hamilton|Waterloo|Banff|Whistler|Niagara Falls|Kelowna|London|New York|Los Angeles|Chicago|Seattle|San Francisco|Boston|Miami|Tokyo|Singapore|Bangkok|London|Paris)\b(?:\s*,?\s*(ON|BC|QC|AB|MB|NS|NB|SK|NL|PE|CA|US|NY|WA))?/i,
    );
  if (caCityMatch) {
    return caCityMatch[2]
      ? `${caCityMatch[1]} ${caCityMatch[2].toUpperCase()}`
      : caCityMatch[1];
  }

  for (const raw of candidates) {
    if (/^https?:\/\//i.test(raw)) continue;
    const parts = raw
      .split(',')
      .map((p) => p.trim())
      .filter((p) => p && !/^\d+$/.test(p));
    if (parts.length >= 2) {
      const meaningful = parts.filter(
        (p) => !/^(Canada|USA|United States|[A-Z]\d[A-Z]\s?\d[A-Z]\d|\d{5})$/i.test(p),
      );
      if (meaningful.length >= 2) {
        const city = meaningful[meaningful.length - 2].replace(/\b[A-Z]\d[A-Z]\s?\d[A-Z]\d\b/g, '').trim();
        const region = meaningful[meaningful.length - 1].replace(/\b[A-Z]\d[A-Z]\s?\d[A-Z]\d\b/g, '').trim();
        const combined = `${city} ${region}`.replace(/\s+/g, ' ').trim();
        if (combined && !/[\uAC00-\uD7AF]/.test(combined)) {
          return combined;
        }
      }
      if (meaningful.length === 1 && !/[\uAC00-\uD7AF]/.test(meaningful[0])) {
        return meaningful[0];
      }
    }
  }
  return '';
}

export function extractAreaHint(
  addressEn?: string,
  addressKo?: string,
  buildingQuery?: string,
): string {
  const combined = `${addressEn || ''} ${addressKo || ''} ${buildingQuery || ''}`;
  for (const [re, en] of KO_LOCATION_MAP) {
    if (re.test(combined)) return en;
  }
  const enCity = (addressEn || '').match(
    /\b(Seoul|Busan|Jeju|Incheon|Daegu|Daejeon|Gwangju|Gyeongju|Gangneung|Sokcho|Yeosu|Jeonju|Suwon|Ulsan)\b/i,
  );
  return enCity ? enCity[1] : '';
}

export function buildWideShotQueries(params: {
  query?: string;
  nameEn?: string;
  nameKo?: string;
  addressEn?: string;
  addressKo?: string;
  buildingQuery?: string;
  cityRegionHint?: string;
  mapProvider?: NearbyMapProvider;
  categoryKey?: NaverMapCategoryKey;
}): {
  primaryQuery: string;
  secondaryQuery: string;
  areaHint: string;
} {
  const manual = (params.query || '').trim();
  const koAreaHint = extractAreaHint(
    params.addressEn,
    params.addressKo,
    params.buildingQuery,
  );
  const nameEn = (params.nameEn || '').trim();
  const nameKo = (params.nameKo || '').trim();

  const hasHangul = /[\uAC00-\uD7AF\u3130-\u318F]/.test(
    `${nameKo} ${params.addressKo || ''} ${manual}`,
  );
  const isInternational =
    params.mapProvider === 'google' ||
    (!hasHangul && !koAreaHint && Boolean(params.cityRegionHint || params.addressEn));

  let enSuffix = 'architecture exterior interior wide view';
  let koSuffix = '외관 내부 전경';
  if (params.categoryKey === 'cafes') {
    enSuffix = 'cafe architecture interior exterior wide view';
    koSuffix = '카페 외관 내부 전경';
  } else if (
    params.categoryKey === 'bars' ||
    params.categoryKey === 'cocktail_wine'
  ) {
    enSuffix = 'bar lounge interior architecture wide view';
    koSuffix = '바 내부 인테리어 전경';
  } else if (params.categoryKey === 'attractions') {
    enSuffix = 'landmark panoramic architecture wide view';
    koSuffix = '전경 풍경 외관';
  } else if (params.categoryKey === 'restaurants') {
    enSuffix = 'restaurant architecture interior exterior wide view';
    koSuffix = '외관 내부 인테리어 전경';
  }

  if (isInternational) {
    const cityHint = extractInternationalCityHint(
      params.cityRegionHint,
      params.addressEn,
      params.buildingQuery,
    );
    if (manual) {
      const hasWideWord =
        /\b(wide|exterior|interior|architecture|facade|panoram|view|building)\b/i.test(
          manual,
        );
      const primaryQuery = hasWideWord
        ? manual
        : [manual, cityHint, enSuffix].filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
      const secondaryQuery = [manual, cityHint].filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
      return { primaryQuery, secondaryQuery, areaHint: cityHint };
    }

    const venueName = nameEn || nameKo;
    const quotedVenue = venueName ? `"${venueName.replace(/"/g, '')}"` : '';
    const primaryQuery = [quotedVenue, cityHint, 'architecture interior exterior wide view']
      .filter(Boolean)
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim();
    const secondaryQuery = [venueName, cityHint]
      .filter(Boolean)
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim();
    return { primaryQuery, secondaryQuery, areaHint: cityHint };
  }

  const areaHint = koAreaHint;
  if (manual) {
    const hasWideWord =
      /\b(wide|exterior|interior|architecture|facade|panoram|view|building)\b|외관|내부|전경/i.test(
        manual,
      );
    const primaryQuery = hasWideWord ? manual : `${manual} ${enSuffix}`.trim();
    const secondaryQuery = nameKo
      ? `${nameKo} ${areaHint} ${koSuffix}`.replace(/\s+/g, ' ').trim()
      : `${manual} building facade wide shot`.trim();
    return { primaryQuery, secondaryQuery, areaHint };
  }

  const baseEn = nameEn || nameKo;
  const primaryQuery = [baseEn, areaHint, enSuffix]
    .filter(Boolean)
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
  const secondaryQuery = [nameKo || baseEn, koSuffix]
    .filter(Boolean)
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();

  return { primaryQuery, secondaryQuery, areaHint };
}

/**
 * Generates ordered Pinterest CDN URL candidates from highest resolution
 * (`/originals/`, trying `.png`/`.jpg` extension fallback) down to `/1200x/` -> `/736x/`.
 */
export function upgradePinterestUrlCandidates(rawUrl: string): string[] {
  const clean = (rawUrl || '').trim();
  if (!clean) return [];

  const m = clean.match(PINIMG_SIZE_PATH_RE);
  if (!m) return [clean];

  const host = m[1];
  const tail = m[2];
  const candidates: string[] = [`${host}originals${tail}`];

  if (/\.jpe?g$/i.test(tail)) {
    candidates.push(`${host}originals${tail.replace(/\.jpe?g$/i, '.png')}`);
  } else if (/\.png$/i.test(tail)) {
    candidates.push(`${host}originals${tail.replace(/\.png$/i, '.jpg')}`);
  } else if (/\.webp$/i.test(tail)) {
    candidates.push(`${host}originals${tail.replace(/\.webp$/i, '.jpg')}`);
    candidates.push(`${host}originals${tail.replace(/\.webp$/i, '.png')}`);
  }

  candidates.push(`${host}1200x${tail}`);
  candidates.push(`${host}736x${tail}`);
  if (!candidates.includes(clean)) {
    candidates.push(clean);
  }
  return Array.from(new Set(candidates));
}

function extractPinimgKey(url: string): string {
  const m = url.match(/\/([0-9a-f]{2}\/[0-9a-f]{2}\/[0-9a-f]{2}\/[^/?#]+)/i);
  if (m?.[1]) {
    return m[1].replace(/\.(jpg|jpeg|png|webp)$/i, '').toLowerCase();
  }
  return url.split('?')[0].toLowerCase();
}

@Injectable()
export class PinterestSearchService implements OnModuleDestroy {
  private readonly logger = new Logger(PinterestSearchService.name);
  private sharedBrowser: Browser | null = null;
  private browserLaunchPromise: Promise<Browser | null> | null = null;
  private idleCloseTimer: NodeJS.Timeout | null = null;
  private activeSearches = 0;

  constructor(
    private readonly geminiClient: GeminiClientService,
    @Optional() private readonly sceneClassifier?: SceneClassifierService,
    @Optional() private readonly aiHub?: AiHubService,
    @Optional() private readonly overnightMode?: OvernightModeService,
  ) {}

  async onModuleDestroy(): Promise<void> {
    if (this.idleCloseTimer) {
      clearTimeout(this.idleCloseTimer);
      this.idleCloseTimer = null;
    }
    if (this.sharedBrowser) {
      await this.sharedBrowser.close().catch(() => undefined);
      this.sharedBrowser = null;
    }
  }

  private scheduleBrowserIdleClose() {
    if (this.idleCloseTimer) clearTimeout(this.idleCloseTimer);
    this.idleCloseTimer = setTimeout(() => {
      if (this.activeSearches > 0) {
        this.scheduleBrowserIdleClose();
        return;
      }
      if (this.sharedBrowser) {
        void this.sharedBrowser.close().catch(() => undefined);
        this.sharedBrowser = null;
      }
    }, 90_000);
  }

  private async getBrowser(): Promise<Browser | null> {
    if (this.sharedBrowser && this.sharedBrowser.isConnected()) {
      this.scheduleBrowserIdleClose();
      return this.sharedBrowser;
    }
    if (this.browserLaunchPromise) {
      return this.browserLaunchPromise;
    }

    this.browserLaunchPromise = (async () => {
      const executablePath = resolveSystemChromeExecutablePathSafe();
      const launchOpts = {
        headless: true,
        args: [
          '--no-sandbox',
          '--disable-dev-shm-usage',
          '--disable-blink-features=AutomationControlled',
          ...CHROME_CACHE_CAP_ARGS,
        ],
      };
      try {
        const b = executablePath
          ? await chromium.launch({ ...launchOpts, executablePath })
          : await chromium.launch({ ...launchOpts, channel: 'chrome' });
        this.sharedBrowser = b;
        this.scheduleBrowserIdleClose();
        return b;
      } catch (err) {
        this.logger.warn(
          `Không khởi tạo được Chrome hệ thống cho Pinterest: ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
        return null;
      } finally {
        this.browserLaunchPromise = null;
      }
    })();

    return this.browserLaunchPromise;
  }

  // ==================== PINTEREST WEB SEARCH + FALLBACK ====================

  private extractPinsFromJsonTree(
    root: unknown,
    out: Array<{
      imageUrl: string;
      pinUrl?: string;
      title?: string;
      width?: number;
      height?: number;
    }>,
  ) {
    if (!root || typeof root !== 'object') return;
    const stack: unknown[] = [root];
    const visited = new Set<unknown>();

    while (stack.length > 0 && out.length < 80) {
      const curr = stack.pop();
      if (!curr || typeof curr !== 'object' || visited.has(curr)) continue;
      visited.add(curr);

      if (Array.isArray(curr)) {
        for (let i = curr.length - 1; i >= 0; i--) {
          stack.push(curr[i]);
        }
        continue;
      }

      const rec = curr as Record<string, unknown>;
      const imagesObj = rec.images as Record<string, Record<string, unknown>> | undefined;
      if (imagesObj && typeof imagesObj === 'object') {
        const best =
          imagesObj.orig ||
          imagesObj['1200x'] ||
          imagesObj['736x'] ||
          imagesObj['564x'] ||
          imagesObj['474x'];
        const url = typeof best?.url === 'string' ? best.url : '';
        if (url && url.includes('pinimg.com')) {
          const id = rec.id ? String(rec.id) : '';
          out.push({
            imageUrl: url,
            pinUrl: /^\d+$/.test(id)
              ? `https://www.pinterest.com/pin/${id}/`
              : undefined,
            title:
              (typeof rec.title === 'string' && rec.title) ||
              (typeof rec.grid_title === 'string' && rec.grid_title) ||
              (typeof rec.description === 'string' && rec.description) ||
              '',
            width: Number(best?.width || 0) || undefined,
            height: Number(best?.height || 0) || undefined,
          });
        }
      }

      for (const val of Object.values(rec)) {
        if (val && typeof val === 'object') {
          stack.push(val);
        }
      }
    }
  }

  private async searchViaPinterestPlaywright(
    query: string,
    limit: number,
  ): Promise<
    Array<{
      imageUrl: string;
      pinUrl?: string;
      title?: string;
      width?: number;
      height?: number;
    }>
  > {
    this.activeSearches += 1;
    let ctx: BrowserContext | null = null;
    let page: Page | null = null;
    const collected: Array<{
      imageUrl: string;
      pinUrl?: string;
      title?: string;
      width?: number;
      height?: number;
    }> = [];

    try {
      const browser = await this.getBrowser();
      if (!browser) return [];

      ctx = await browser.newContext({
        userAgent: CHROME_UA,
        viewport: { width: 1440, height: 900 },
        locale: 'en-US',
      });
      page = await ctx.newPage();

      page.on('response', async (res) => {
        try {
          const url = res.url();
          if (
            !url.includes('BaseSearchResource') &&
            !url.includes('SearchResource') &&
            !url.includes('/resource/')
          ) {
            return;
          }
          if (res.status() < 200 || res.status() >= 300) return;
          const json = await res.json().catch(() => null);
          if (json) {
            this.extractPinsFromJsonTree(json, collected);
          }
        } catch {
          // ignore
        }
      });

      const searchUrl = `https://www.pinterest.com/search/pins/?q=${encodeURIComponent(query)}&rs=typed`;
      await page.goto(searchUrl, {
        waitUntil: 'domcontentloaded',
        timeout: 18_000,
      });
      await page.waitForTimeout(1800);

      const scrollLoops = this.overnightMode?.isOvernightEnabled()
        ? this.overnightMode.getDeepProfile().pinterestScrollCount
        : 2;
      const scrollWaitMs = this.overnightMode?.isOvernightEnabled()
        ? this.overnightMode.getDeepProfile().pinterestScrollWaitMs
        : 850;
      for (let i = 0; i < scrollLoops; i++) {
        await page.evaluate(() => window.scrollBy(0, 1200)).catch(() => undefined);
        await page.waitForTimeout(scrollWaitMs);
      }

      // Đọc thêm __PWS_DATA__ / relay scripts + DOM img[src*="i.pinimg.com"]
      const domExtracted = await page
        .evaluate(() => {
          const items: Array<{
            imageUrl: string;
            pinUrl?: string;
            title?: string;
            width?: number;
            height?: number;
          }> = [];

          const pwsEl = document.getElementById('__PWS_DATA__');
          if (pwsEl?.textContent) {
            try {
              const parsed = JSON.parse(pwsEl.textContent);
              items.push({ imageUrl: '__PWS_JSON__', title: JSON.stringify(parsed).slice(0, 1) });
            } catch {
              // ignore
            }
          }

          for (const img of Array.from(
            document.querySelectorAll('img[src*="i.pinimg.com"]'),
          )) {
            const el = img as HTMLImageElement;
            const srcSet = el.getAttribute('srcset') || '';
            let bestUrl = el.currentSrc || el.getAttribute('src') || '';
            if (srcSet) {
              const parts = srcSet
                .split(',')
                .map((s) => s.trim().split(/\s+/)[0])
                .filter((u) => u.includes('i.pinimg.com'));
              if (parts.length > 0) {
                bestUrl = parts[parts.length - 1];
              }
            }
            if (!bestUrl || !bestUrl.includes('i.pinimg.com')) continue;
            if (/\/(30x30|50x50|60x60|75x75|avatars)\//i.test(bestUrl)) continue;

            const anchor = el.closest('a[href*="/pin/"]') as HTMLAnchorElement | null;
            items.push({
              imageUrl: bestUrl,
              pinUrl: anchor?.href || undefined,
              title: el.getAttribute('alt') || '',
              width: el.naturalWidth || Math.round(el.getBoundingClientRect().width) || undefined,
              height:
                el.naturalHeight || Math.round(el.getBoundingClientRect().height) || undefined,
            });
          }
          return items;
        })
        .catch(() => []);

      const pwsRaw = await page
        .evaluate(() => document.getElementById('__PWS_DATA__')?.textContent || '')
        .catch(() => '');
      if (pwsRaw) {
        try {
          this.extractPinsFromJsonTree(JSON.parse(pwsRaw), collected);
        } catch {
          // ignore
        }
      }

      for (const row of domExtracted) {
        if (row.imageUrl && row.imageUrl !== '__PWS_JSON__') {
          collected.push(row);
        }
      }

      return collected.slice(0, Math.max(limit * 3, 24));
    } catch (err) {
      this.logger.debug(
        `Pinterest direct search skipped: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      return collected;
    } finally {
      this.activeSearches = Math.max(0, this.activeSearches - 1);
      if (page) await page.close().catch(() => undefined);
      if (ctx) await ctx.close().catch(() => undefined);
    }
  }

  private async searchViaBingPinterestFallback(
    query: string,
    wideFilter: boolean,
    limit: number,
  ): Promise<
    Array<{
      imageUrl: string;
      pinUrl?: string;
      title?: string;
      width?: number;
      height?: number;
    }>
  > {
    const out: Array<{
      imageUrl: string;
      pinUrl?: string;
      title?: string;
      width?: number;
      height?: number;
    }> = [];

    const q = `site:pinterest.com ${query}`.replace(/\s+/g, ' ').trim();
    const params: Record<string, string> = {
      q,
      form: 'HDRSC2',
    };
    if (wideFilter) {
      params.qft = '+filterui:aspect-wide';
    }

    try {
      const resp = await axios.get<string>('https://www.bing.com/images/search', {
        params,
        timeout: 10_000,
        headers: {
          'User-Agent': CHROME_UA,
          Accept: 'text/html,application/xhtml+xml',
          'Accept-Language': 'en-US,en;q=0.9',
        },
      });
      const html = String(resp.data || '');
      const attrRegex = /m="([^"]*murl[^"]*)"/g;
      let match: RegExpExecArray | null;
      while ((match = attrRegex.exec(html)) !== null && out.length < limit * 3) {
        try {
          const decoded = match[1]
            .replace(/&quot;/g, '"')
            .replace(/&amp;/g, '&')
            .replace(/&#39;/g, "'");
          const meta = JSON.parse(decoded) as {
            murl?: string;
            purl?: string;
            t?: string;
          };
          if (meta.murl && /^https?:\/\//i.test(meta.murl)) {
            out.push({
              imageUrl: meta.murl,
              pinUrl: meta.purl,
              title: meta.t || '',
            });
          }
        } catch {
          // ignore malformed item
        }
      }
    } catch (err) {
      this.logger.debug(
        `Bing site:pinterest.com fallback failed: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }

    return out;
  }

  /**
   * Searches Pinterest Web directly (with automatic Bing `site:pinterest.com` fallback),
   * upgrades URLs to highest resolution, filters collages/portrait-long moodboards,
   * and optionally runs AI WideShotVenueFilter.
   */
  async searchPinterestImages(params: {
    query?: string;
    nameEn?: string;
    nameKo?: string;
    addressEn?: string;
    addressKo?: string;
    buildingQuery?: string;
    cityRegionHint?: string;
    mapProvider?: NearbyMapProvider;
    categoryKey?: NaverMapCategoryKey;
    limit?: number;
    wideShotOnly?: boolean;
    aiVerifyWideShot?: boolean;
  }): Promise<PinterestSearchResponse> {
    const limit = Math.min(36, Math.max(4, Number(params.limit) || 18));
    const wideShotOnly = params.wideShotOnly !== false;
    const { primaryQuery, secondaryQuery } = buildWideShotQueries(params);

    const rawHits: Array<{
      imageUrl: string;
      pinUrl?: string;
      title?: string;
      width?: number;
      height?: number;
      provider: 'pinterest_web' | 'bing_pinterest';
    }> = [];

    // 1. Tìm trực tiếp trên Web Pinterest bằng Playwright
    const directPins = await this.searchViaPinterestPlaywright(
      primaryQuery,
      limit,
    );
    for (const p of directPins) {
      rawHits.push({ ...p, provider: 'pinterest_web' });
    }

    // 2. Fallback Bing Images site:pinterest.com nếu Pinterest giới hạn hoặc ít kết quả
    if (rawHits.length < limit) {
      const bingWide = await this.searchViaBingPinterestFallback(
        primaryQuery,
        wideShotOnly,
        limit,
      );
      for (const b of bingWide) {
        rawHits.push({ ...b, provider: 'bing_pinterest' });
      }
    }

    if (rawHits.length < Math.ceil(limit / 2) && secondaryQuery !== primaryQuery) {
      const bingSecondary = await this.searchViaBingPinterestFallback(
        secondaryQuery,
        false,
        limit,
      );
      for (const b of bingSecondary) {
        rawHits.push({ ...b, provider: 'bing_pinterest' });
      }
    }

    const dedupMap = new Map<string, PinterestSearchResultItem>();
    for (const hit of rawHits) {
      if (!hit.imageUrl || !/^https?:\/\//i.test(hit.imageUrl)) continue;
      if (hit.title && JUNK_PIN_TITLE_RE.test(hit.title)) continue;

      if (
        wideShotOnly &&
        hit.width &&
        hit.height &&
        (hit.height > hit.width * 1.35 || hit.width < 320 || hit.height < 210)
      ) {
        continue;
      }

      const key = extractPinimgKey(hit.imageUrl);
      if (dedupMap.has(key)) continue;

      const upgraded = upgradePinterestUrlCandidates(hit.imageUrl);
      const bestUrl = upgraded[0] || hit.imageUrl;
      const w = hit.width || 0;
      const h = hit.height || 0;
      const isWideAspect = w > 0 && h > 0 ? w >= h : true;

      let score = 50;
      if (hit.provider === 'pinterest_web') score += 15;
      if (isWideAspect) score += 25;
      if (w >= 1000) score += 15;
      if (
        /\b(exterior|interior|architecture|facade|lobby|cafe|restaurant|lounge|wide|view|building)\b/i.test(
          hit.title || '',
        )
      ) {
        score += 12;
      }

      dedupMap.set(key, {
        id: `pin_${dedupMap.size + 1}_${Buffer.from(key).toString('base64url').slice(0, 10)}`,
        imageUrl: hit.imageUrl,
        highResUrl: bestUrl,
        pinUrl: hit.pinUrl,
        title: (hit.title || '').trim(),
        width: w,
        height: h,
        isWideAspect,
        sourceProvider: hit.provider,
        score,
      });
    }

    const candidates = Array.from(dedupMap.values())
      .sort((a, b) => (b.score || 0) - (a.score || 0))
      .slice(0, limit);

    // Tùy chọn lọc thị giác AI cho modal tìm kiếm khi người dùng bật
    if (params.aiVerifyWideShot && candidates.length > 0) {
      const probeLimit = Math.min(10, candidates.length);
      const evalTargets: WideShotEvaluationCandidate[] = [];
      const evalIdxMap: number[] = [];

      for (let i = 0; i < probeLimit; i++) {
        const dl = await this.resolveAndDownloadBestPinterestImage(
          candidates[i].imageUrl,
        );
        if (dl) {
          candidates[i].highResUrl = dl.resolvedUrl;
          candidates[i].width = dl.width;
          candidates[i].height = dl.height;
          candidates[i].isWideAspect = dl.width >= dl.height;
          if (!wideShotOnly || dl.height <= dl.width * 1.35) {
            evalTargets.push({
              buffer: dl.buffer,
              source: 'pinterest',
              label: candidates[i].title,
            });
            evalIdxMap.push(i);
          } else {
            candidates[i].score = -1;
          }
        }
      }

      if (evalTargets.length > 0) {
        const evalRes = await this.evaluateWideShotVenueCandidates(evalTargets);
        for (let j = 0; j < evalTargets.length; j++) {
          const item = candidates[evalIdxMap[j]];
          if (!evalRes[j].keep) {
            item.score = -1;
          } else {
            item.wideShotReason = evalRes[j].reason;
            item.score = Math.max(item.score || 0, evalRes[j].score + 20);
          }
        }
      }
    }

    const finalResults = candidates
      .filter((c) => (c.score ?? 0) >= 0)
      .sort((a, b) => (b.score || 0) - (a.score || 0));

    return {
      query: primaryQuery,
      usedFallbackSearch: finalResults.some(
        (r) => r.sourceProvider === 'bing_pinterest',
      ),
      results: finalResults,
    };
  }

  // ==================== HIGH-RES UPGRADE & SAFE DOWNLOAD ====================

  /**
   * Tries `/originals/` (with `.jpg`/`.png` extension variants), `/1200x/`, `/736x/`,
   * and original URL sequentially to always return the highest-resolution live image buffer.
   */
  async resolveAndDownloadBestPinterestImage(rawUrl: string): Promise<{
    buffer: Buffer;
    resolvedUrl: string;
    width: number;
    height: number;
  } | null> {
    const candidates = upgradePinterestUrlCandidates(rawUrl);
    for (const candidateUrl of candidates) {
      try {
        const resp = await axios.get<ArrayBuffer>(candidateUrl, {
          responseType: 'arraybuffer',
          timeout: 8000,
          maxRedirects: 5,
          headers: {
            'User-Agent': CHROME_UA,
            Referer: 'https://www.pinterest.com/',
            Accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
          },
        });

        const ct = String(resp.headers['content-type'] || '').toLowerCase();
        if (ct && !ct.includes('image') && !ct.includes('octet-stream')) {
          continue;
        }
        const buffer = Buffer.from(resp.data);
        if (buffer.length < 4096) continue;

        const meta = await sharp(buffer).metadata();
        const width = meta.width || 0;
        const height = meta.height || 0;
        if (width < 260 || height < 180) continue;

        return { buffer, resolvedUrl: candidateUrl, width, height };
      } catch {
        // thử URL fallback kế tiếp
      }
    }
    return null;
  }

  /**
   * Safe image proxy for frontend preview of Pinterest / Bing thumbnails without SSRF risk.
   */
  async fetchSafeProxyImage(
    rawUrl: string,
  ): Promise<{ buffer: Buffer; contentType: string } | null> {
    let parsed: URL;
    try {
      parsed = new URL((rawUrl || '').trim());
    } catch {
      return null;
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    const host = parsed.hostname.toLowerCase();
    if (
      host === 'localhost' ||
      net.isIP(host) !== 0 ||
      !ALLOWED_PROXY_HOST_RE.test(host)
    ) {
      return null;
    }

    const candidates = host.includes('pinimg.com')
      ? upgradePinterestUrlCandidates(parsed.toString()).slice(-3)
      : [parsed.toString()];

    for (const target of candidates) {
      try {
        const resp = await axios.get<ArrayBuffer>(target, {
          responseType: 'arraybuffer',
          timeout: 8000,
          maxRedirects: 4,
          headers: {
            'User-Agent': CHROME_UA,
            Referer: 'https://www.pinterest.com/',
            Accept: 'image/*,*/*;q=0.8',
          },
        });
        const buf = Buffer.from(resp.data);
        if (buf.length < 512) continue;
        return {
          buffer: buf,
          contentType: String(resp.headers['content-type'] || 'image/jpeg'),
        };
      } catch {
        // next
      }
    }
    return null;
  }

  // ==================== WIDE-SHOT VENUE FILTER (GEMINI + LOCAL SIGLIP) ====================

  /**
   * Filters candidate venue images to KEEP only wide-angle exterior facades,
   * wide interior architecture/seating views, and panoramic landmarks, while REJECTING
   * close-up food/drinks/cups/bottles, menus, posters, decor props, and selfies.
   */
  async evaluateWideShotVenueCandidates(
    candidates: WideShotEvaluationCandidate[],
    opts?: { geminiApiKey?: string },
  ): Promise<WideShotEvaluationResult[]> {
    if (candidates.length === 0) return [];

    const results: WideShotEvaluationResult[] = candidates.map(() => ({
      keep: true,
      score: 60,
      reason: 'heuristic_pass',
    }));

    // 1. Pre-check kích thước & tỷ lệ khung hình (chặn collage dọc / ảnh quá nhỏ)
    const activeIndices: number[] = [];
    const compressedForGemini: Array<{ idx: number; base64: string }> = [];

    const deepProfile = this.overnightMode?.getDeepProfile();
    const isOvernight = Boolean(deepProfile?.enabled);
    const resizePx = isOvernight ? deepProfile!.wideShotResizePx : 320;
    const jpegQ = isOvernight ? deepProfile!.wideShotJpegQuality : 68;
    const maxGeminiCandidates = isOvernight ? Math.min(20, candidates.length) : 12;

    for (let i = 0; i < candidates.length; i++) {
      try {
        const meta = await sharp(candidates[i].buffer).metadata();
        const w = meta.width || 0;
        const h = meta.height || 0;
        if (w < 300 || h < 200) {
          results[i] = { keep: false, score: 0, reason: 'too_small' };
          continue;
        }
        const maxPortraitRatio = candidates[i].source === 'pinterest' ? 1.35 : 1.45;
        if (h > w * maxPortraitRatio) {
          results[i] = {
            keep: false,
            score: 0,
            reason: 'tall_collage_portrait_reject',
          };
          continue;
        }

        activeIndices.push(i);
        if (compressedForGemini.length < maxGeminiCandidates) {
          const thumb = await sharp(candidates[i].buffer)
            .rotate()
            .toColorspace('srgb')
            .flatten({ background: '#ffffff' })
            .removeAlpha()
            .resize(resizePx, resizePx, { fit: 'inside', withoutEnlargement: true })
            .jpeg({ quality: jpegQ, mozjpeg: true })
            .toBuffer();
          compressedForGemini.push({
            idx: i,
            base64: thumb.toString('base64'),
          });
        }
      } catch {
        results[i] = { keep: false, score: 0, reason: 'invalid_image' };
      }
    }

    if (activeIndices.length === 0) return results;

    // 2. Ưu tiên AiHub (`tool_naver_pinterest_wide`) hoặc Gemini Model Router
    const apiAllowed = this.aiHub
      ? this.aiHub.isWorkflowEnabled('tool_naver_pinterest_wide', opts?.geminiApiKey)
      : this.geminiClient.hasAnyActiveKey(opts?.geminiApiKey);
    const apiKey = this.geminiClient.resolveEffectiveKey(opts?.geminiApiKey);
    if (apiAllowed && compressedForGemini.length > 0) {
      try {
        const promptText =
          `Filter venue photos 0..${compressedForGemini.length - 1} for a luxury travel guide.\n` +
          `KEEP (k=1): Wide-angle building exterior/storefront facade, wide interior room/cafe/restaurant/bar view showing architecture and multiple tables/seating, or wide panoramic landmark/street view.\n` +
          `REJECT (k=0): Close-up food/dish/meat/noodles/dessert, coffee cup/drink glass/bottle close-up, hands holding items, menu/price board/Korean text poster/flyer, small flower vase/decor detail, or person selfie/portrait.\n` +
          `Output ONLY JSON array: [{"i":0,"k":1,"s":90,"r":"wide_interior"}] (i=index,k=1|0,s=score 0..100,r=short_tag).`;

        const parts: unknown[] = [{ text: promptText }];
        for (let b = 0; b < compressedForGemini.length; b++) {
          parts.push({ text: `[${b}]` });
          parts.push({
            inlineData: {
              mimeType: 'image/jpeg',
              data: compressedForGemini[b].base64,
            },
          });
        }

        const resp = this.aiHub
          ? await this.aiHub.generateJsonForWorkflow(
              'tool_naver_pinterest_wide',
              parts,
              {
                profile: 'vision_bulk',
                apiKey: apiKey || undefined,
                timeoutMs: 18_000,
                temperature: 0,
                maxOutputTokens: 500,
                disableThinking: true,
              },
            )
          : await this.geminiClient.generateJsonContent(parts, {
              apiKey,
              timeoutMs: 18_000,
              temperature: 0,
              maxOutputTokens: 500,
              disableThinking: true,
            });

        const parsed = Array.isArray(resp.json)
          ? resp.json
          : extractJsonFromGeminiText(resp.rawText);

        if (Array.isArray(parsed)) {
          let matchedAny = false;
          for (const row of parsed) {
            const rec = row as Record<string, unknown>;
            const bIdx = Number(rec?.i);
            if (
              !Number.isInteger(bIdx) ||
              bIdx < 0 ||
              bIdx >= compressedForGemini.length
            ) {
              continue;
            }
            const origIdx = compressedForGemini[bIdx].idx;
            const keep = rec?.k === 1 || rec?.k === true;
            const score = Math.min(
              100,
              Math.max(0, Number(rec?.s ?? (keep ? 85 : 15))),
            );
            const reason = String(rec?.r || (keep ? 'wide_venue' : 'closeup_reject')).slice(
              0,
              40,
            );
            results[origIdx] = { keep, score, reason };
            matchedAny = true;
          }
          if (matchedAny) {
            // Vòng 2 trong Chế độ Chạy Kỹ Xuyên Đêm: lọc kiểm chứng chéo lại toàn bộ ứng viên đã giữ ở 640px để sạch bóng đồ ăn/text
            if (isOvernight) {
              const pass1Model = resp.model;
              const survivors = compressedForGemini.filter(
                (item) => results[item.idx]?.keep,
              );
              if (survivors.length > 0) {
                try {
                  const strictPrompt =
                    `STRICT PASS 2 AUDIT for venue wide architectural shots 0..${survivors.length - 1}.\n` +
                    `Reject (k=0) ANY close-up food dish, beverage/coffee cup, plated dessert, hanging text sign/menu/poster, or flower vase closeup.\n` +
                    `Keep (k=1) ONLY genuine wide-angle interior architecture or exterior storefront building shots.\n` +
                    `Reply ONLY JSON array: [{"i":0,"k":1,"s":90,"r":"verified_wide"}].`;
                  const strictParts: unknown[] = [{ text: strictPrompt }];
                  survivors.forEach((sItem, sIdx) => {
                    strictParts.push({ text: `[${sIdx}]` });
                    strictParts.push({
                      inlineData: { mimeType: 'image/jpeg', data: sItem.base64 },
                    });
                  });
                  const resp2 = this.aiHub
                    ? await this.aiHub.generateJsonForWorkflow(
                        'tool_naver_pinterest_wide',
                        strictParts,
                        {
                          profile: 'vision_precision',
                          preferTier: 2,
                          excludeModels: pass1Model ? [pass1Model] : undefined,
                          apiKey: apiKey || undefined,
                          timeoutMs: 22_000,
                          temperature: 0,
                          maxOutputTokens: 500,
                          disableThinking: true,
                        },
                      )
                    : await this.geminiClient.generateJsonContent(strictParts, {
                        preferTier: 2,
                        excludeModels: pass1Model ? [pass1Model] : undefined,
                        apiKey,
                        timeoutMs: 22_000,
                        temperature: 0,
                        maxOutputTokens: 500,
                        disableThinking: true,
                      });
                  const parsed2 = Array.isArray(resp2.json)
                    ? resp2.json
                    : extractJsonFromGeminiText(resp2.rawText);
                  if (Array.isArray(parsed2)) {
                    for (const row2 of parsed2) {
                      const rec2 = row2 as Record<string, unknown>;
                      const sIdx = Number(rec2?.i);
                      if (
                        !Number.isInteger(sIdx) ||
                        sIdx < 0 ||
                        sIdx >= survivors.length
                      ) {
                        continue;
                      }
                      const origIdx2 = survivors[sIdx].idx;
                      const keep2 = rec2?.k === 1 || rec2?.k === true;
                      if (!keep2) {
                        results[origIdx2] = {
                          keep: false,
                          score: Number(rec2?.s ?? 20),
                          reason: String(rec2?.r || 'pass2_strict_reject').slice(0, 40),
                        };
                      }
                    }
                  }
                } catch {
                  // keep Pass 1 result if Pass 2 verification skips
                }
              }
            }
            return results;
          }
        }
      } catch (err) {
        this.logger.debug(
          `WideShotVenueFilter Gemini fallback to Local AI: ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      }
    }

    // 3. Offline Fallback: Local SigLIP/CLIP qua SceneClassifierService
    if (this.sceneClassifier) {
      for (const idx of activeIndices.slice(0, 12)) {
        const sig = await this.sceneClassifier.scoreImageBufferForWideShot(
          candidates[idx].buffer,
        );
        if (sig) {
          results[idx] = sig;
        }
      }
    }

    return results;
  }
}
