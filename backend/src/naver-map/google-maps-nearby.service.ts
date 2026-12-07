import {
  BadRequestException,
  Injectable,
  Logger,
  Optional,
} from '@nestjs/common';
import axios from 'axios';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { Browser, BrowserContext, chromium, Page } from 'playwright-core';
import sharp from 'sharp';
import { AiHubService } from '../ai-hub/ai-hub.service';
import { Chrome9222ManagerService } from '../common/chrome-9222-manager.service';
import {
  CHROME_CACHE_CAP_ARGS,
  cleanProfileSingletonLocks,
  normalizeCdpUrl,
  resolveAppProfileDir,
  resolveSystemChromeExecutablePathSafe,
} from '../common/chrome-profile.util';
import { runWithConcurrencyPool } from '../common/concurrency.util';
import { resolveWorkspaceOutputDir } from '../common/workspace-paths.util';
import { KeepAwakeJigglerService } from '../overnight-mode/keep-awake-jiggler.service';
import { OvernightModeService } from '../overnight-mode/overnight-mode.service';
import {
  NaverMapBuildingOrigin,
  NaverMapCategoryKey,
  NaverMapJobState,
  NaverMapPhoto,
  NaverMapPlace,
  NaverMapPresetCategory,
} from './naver-map.types';
import {
  computeDistanceMetrics,
  computeDHash64,
  isVisualDHashDuplicate,
  toSafeAsciiName,
} from './naver-map.utils';
import {
  PinterestSearchService,
  WideShotEvaluationCandidate,
} from './pinterest-search.service';

const CHROME_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

interface GoogleCategoryMeta {
  key: NaverMapPresetCategory;
  queryEn: string;
  groupEn: string;
  groupVi: string;
  categoryEn: string;
  categoryVi: string;
  defaultMaxKm: number;
}

const GOOGLE_CATEGORY_META: Record<NaverMapPresetCategory, GoogleCategoryMeta> = {
  restaurants: {
    key: 'restaurants',
    queryEn: 'Restaurants',
    groupEn: 'Restaurants',
    groupVi: 'Nhà hàng & Quán ăn',
    categoryEn: 'Restaurant',
    categoryVi: 'Nhà hàng',
    defaultMaxKm: 3.0,
  },
  cafes: {
    key: 'cafes',
    queryEn: 'Cafes and Bakeries',
    groupEn: 'Cafes',
    groupVi: 'Cafe & Tiệm bánh',
    categoryEn: 'Cafe & Bakery',
    categoryVi: 'Cafe / Bánh',
    defaultMaxKm: 3.0,
  },
  bars: {
    key: 'bars',
    queryEn: 'Bars and Pubs',
    groupEn: 'Bars',
    groupVi: 'Quán Bar & Pub',
    categoryEn: 'Bar & Pub',
    categoryVi: 'Quán Bar / Pub',
    defaultMaxKm: 3.0,
  },
  cocktail_wine: {
    key: 'cocktail_wine',
    queryEn: 'Cocktail and Wine Bars',
    groupEn: 'Cocktail_Wine_Bars',
    groupVi: 'Cocktail & Wine Bar',
    categoryEn: 'Cocktail & Wine Bar',
    categoryVi: 'Cocktail & Wine',
    defaultMaxKm: 3.0,
  },
  attractions: {
    key: 'attractions',
    queryEn: 'Tourist Attractions and Landmarks',
    groupEn: 'Attractions',
    groupVi: 'Địa điểm tham quan',
    categoryEn: 'Attraction & Landmark',
    categoryVi: 'Tham quan / Địa danh',
    defaultMaxKm: 8.0,
  },
};

const VI_TO_EN_CUSTOM_DICT: Array<[RegExp, string]> = [
  [/siêu\s*thị|sieu\s*thi|cửa\s*hàng\s*tiện\s*lợi/i, 'Supermarket'],
  [/bến\s*du\s*thuyền|ben\s*du\s*thuyen|cảng/i, 'Marina'],
  [/trung\s*tâm\s*thương\s*mại|tttm/i, 'Shopping Mall'],
  [/công\s*viên|cong\s*vien/i, 'Park'],
  [/hiệu\s*thuốc|nhà\s*thuốc/i, 'Pharmacy'],
  [/tiệm\s*bánh|bánh\s*ngọt/i, 'Bakery'],
  [/bãi\s*biển|bờ\s*biển/i, 'Beach'],
  [/bảo\s*tàng/i, 'Museum'],
  [/phòng\s*gym|thể\s*hình|fitness/i, 'Gym Fitness Center'],
  [/rạp\s*chiếu\s*phim|cinema/i, 'Cinema'],
  [/chợ\s*đêm|chợ\s*truyền\s*thống|chợ/i, 'Market'],
  [/bệnh\s*viện|phòng\s*khám/i, 'Hospital Clinic'],
  [/nhà\s*hàng|quán\s*ăn|ẩm\s*thực/i, 'Restaurant'],
  [/cà\s*phê|cafe|trà\s*sữa/i, 'Cafe'],
  [/quán\s*bar|pub|lounge|rooftop/i, 'Bar Lounge'],
  [/spa|xông\s*hơi|massage/i, 'Spa'],
  [/sân\s*golf/i, 'Golf Club'],
  [/hồ\s*nước|bờ\s*hồ/i, 'Lakefront'],
];

interface GoogleCardCandidate {
  placeId: string;
  nameEn: string;
  href: string;
  rating?: string;
  reviewCount?: string;
  categoryEn?: string;
  addressShort?: string;
  lat?: number;
  lng?: number;
  distanceMeters?: number;
  distanceKm?: number;
  score: number;
}

export interface GoogleMapsAnchorResult extends NaverMapBuildingOrigin {
  formattedAddress: string;
  cityRegionHint: string;
  mapProvider: 'google';
}

export interface GoogleMapsJobCallbacks {
  getJob: () => NaverMapJobState;
  prepareJobOutputFolder: (buildingNameEn: string) => string;
  setBuildingOrigin: (origin: NaverMapBuildingOrigin) => void;
  addLog: (level: 'info' | 'success' | 'warn' | 'error', msg: string) => void;
  emitJobStatus: () => void;
  pushScrapedPlace: (place: NaverMapPlace) => void;
  buildPreviewUrl: (relPath: string) => string;
  buildLocalUrl: (relPath: string) => string;
  isStopRequested: () => boolean;
}

@Injectable()
export class GoogleMapsNearbyService {
  private readonly logger = new Logger(GoogleMapsNearbyService.name);

  constructor(
    private readonly pinterestSearch: PinterestSearchService,
    private readonly chrome9222: Chrome9222ManagerService,
    @Optional() private readonly aiHub?: AiHubService,
    @Optional() private readonly overnightMode?: OvernightModeService,
    @Optional() private readonly keepAwake?: KeepAwakeJigglerService,
  ) {}

  isGoogleMapsUrl(raw?: string): boolean {
    const s = (raw || '').trim();
    return /(?:^https?:\/\/)?(?:www\.|maps\.)?(?:google\.[a-z.]+\/maps|maps\.app\.goo\.gl|goo\.gl\/maps)/i.test(
      s,
    );
  }

  private getIsolatedProfileDir(): string {
    return resolveAppProfileDir('google-maps-chrome-profile');
  }

  private isValidGlobalWgs84(lat: number, lng: number): boolean {
    return (
      Number.isFinite(lat) &&
      Number.isFinite(lng) &&
      lat >= -85 &&
      lat <= 85 &&
      lng >= -180 &&
      lng <= 180 &&
      !(Math.abs(lat) < 0.0001 && Math.abs(lng) < 0.0001)
    );
  }

  /**
   * Rule: Always prefer actual pin marker `!3d<lat>!4d<lng>` first; fallback to map center `@<lat>,<lng>` only if absent.
   */
  extractGooglePinCoordsFromUrl(url: string): { lat: number; lng: number } | null {
    const raw = (url || '').trim();
    if (!raw) return null;

    const pinMatches = Array.from(
      raw.matchAll(/!3d(-?\d+\.\d+)!4d(-?\d+\.\d+)/g),
    );
    if (pinMatches.length > 0) {
      const last = pinMatches[pinMatches.length - 1];
      const lat = Number(last[1]);
      const lng = Number(last[2]);
      if (this.isValidGlobalWgs84(lat, lng)) {
        return { lat, lng };
      }
    }

    const viewportMatch = raw.match(/@(-?\d+\.\d+),(-?\d+\.\d+)/);
    if (viewportMatch) {
      const lat = Number(viewportMatch[1]);
      const lng = Number(viewportMatch[2]);
      if (this.isValidGlobalWgs84(lat, lng)) {
        return { lat, lng };
      }
    }
    return null;
  }

  extractGooglePlaceIdFromUrl(url: string): string | undefined {
    const m = (url || '').match(/!1s(0x[0-9a-f]+:0x[0-9a-f]+|ChIJ[A-Za-z0-9_-]+)/i);
    if (m?.[1]) return m[1];
    const cid = (url || '').match(/[?&]cid=(\d+)/i);
    if (cid?.[1]) return `cid_${cid[1]}`;
    return undefined;
  }

  buildGoogleMapsDirectionsUrl(
    origin: { lat: number; lng: number },
    dest: { lat: number; lng: number },
  ): string {
    return `https://www.google.com/maps/dir/?api=1&origin=${origin.lat},${origin.lng}&destination=${dest.lat},${dest.lng}&travelmode=walking`;
  }

  extractCityRegionHint(addressOrText: string, extraHint?: string): string {
    const clean = (addressOrText || '').trim();
    const extra = (extraHint || '').trim();
    const combined = [clean, extra].filter(Boolean).join(', ');

    // Match explicit Canadian / US / major global "City, PROV/Country" pattern
    const cityProvMatch = combined.match(
      /\b(Toronto|Vancouver|Montreal|Montréal|Calgary|Ottawa|Edmonton|Mississauga|Winnipeg|Quebec City|Halifax|Victoria|Hamilton|Waterloo|Banff|Whistler|Niagara Falls|Kelowna|Burnaby|Richmond|Markham|Vaughan|New York|Los Angeles|Chicago|Seattle|San Francisco|Boston|Miami|London|Tokyo|Singapore|Bangkok|Paris)\b(?:\s*,?\s*(ON|BC|QC|AB|MB|NS|NB|SK|NL|PE|NY|CA|WA|IL|MA|FL|Canada|USA|UK))?/i,
    );
    if (cityProvMatch) {
      const city = cityProvMatch[1];
      const region = cityProvMatch[2] || '';
      const hasCanada = /\bCanada\b/i.test(combined);
      if (region && hasCanada && !/^Canada$/i.test(region)) {
        return `${city}, ${region.toUpperCase()}, Canada`;
      }
      return region ? `${city}, ${region}` : hasCanada ? `${city}, Canada` : city;
    }

    const parts = clean
      .split(',')
      .map((s) => s.trim())
      .filter((s) => s && !/^\d+$/.test(s));
    if (parts.length >= 2) {
      const tail = parts.slice(-3).join(', ');
      return tail.replace(/\b[A-Z]\d[A-Z]\s?\d[A-Z]\d\b/g, '').replace(/\s+,/g, ',').trim();
    }
    return extra || clean;
  }

  private ensureHlEnUrl(rawUrl: string): string {
    try {
      const u = new URL(rawUrl);
      u.searchParams.set('hl', 'en');
      return u.toString();
    } catch {
      return rawUrl.includes('?') ? `${rawUrl}&hl=en` : `${rawUrl}?hl=en`;
    }
  }

  private async launchIsolatedGoogleMapsContext(): Promise<BrowserContext> {
    const profileDir = this.getIsolatedProfileDir();
    fs.mkdirSync(profileDir, { recursive: true });
    cleanProfileSingletonLocks(profileDir);

    const executablePath = resolveSystemChromeExecutablePathSafe();
    const launchOpts = {
      headless: true,
      locale: 'en-US',
      viewport: { width: 1440, height: 900 },
      userAgent: CHROME_UA,
      args: [
        ...CHROME_CACHE_CAP_ARGS,
        '--disable-blink-features=AutomationControlled',
        '--no-sandbox',
        '--disable-dev-shm-usage',
        '--lang=en-US',
      ],
    };

    if (executablePath) {
      return await chromium.launchPersistentContext(profileDir, {
        ...launchOpts,
        executablePath,
      });
    }
    return await chromium.launchPersistentContext(profileDir, {
      ...launchOpts,
      channel: 'chrome',
    });
  }

  private async dismissGoogleConsentIfPresent(page: Page): Promise<void> {
    try {
      const url = page.url();
      if (!/consent\.google\.com/i.test(url)) {
        const dialogBtn = page
          .locator(
            'form[action*="consent"] button, button:has-text("Accept all"), button:has-text("Reject all"), button:has-text("I agree")',
          )
          .first();
        if (await dialogBtn.isVisible({ timeout: 800 }).catch(() => false)) {
          await dialogBtn.click({ timeout: 2500 }).catch(() => undefined);
          await page.waitForTimeout(800);
        }
        return;
      }

      const btn = page
        .locator(
          'button:has-text("Accept all"), button:has-text("Reject all"), button:has-text("I agree"), form button[type="submit"]',
        )
        .first();
      if (await btn.isVisible({ timeout: 2500 }).catch(() => false)) {
        await Promise.all([
          page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 10000 }).catch(() => undefined),
          btn.click({ timeout: 3000 }),
        ]);
      }
    } catch {
      // ignore consent form dismissal errors
    }
  }

  private async resolveShortGoogleMapsUrl(rawUrl: string): Promise<string> {
    if (!/maps\.app\.goo\.gl|goo\.gl\/maps/i.test(rawUrl)) return rawUrl;
    try {
      const res = await axios.get(rawUrl, {
        maxRedirects: 10,
        timeout: 12000,
        validateStatus: (s) => s >= 200 && s < 400,
        headers: { 'User-Agent': CHROME_UA, 'Accept-Language': 'en-US,en;q=0.9' },
      });
      const finalUrl =
        (res.request as { res?: { responseUrl?: string } })?.res?.responseUrl ||
        rawUrl;
      return finalUrl;
    } catch {
      return rawUrl;
    }
  }

  private async nominatimFallbackGeocode(
    query: string,
    countryOrCityHint?: string,
  ): Promise<GoogleMapsAnchorResult | null> {
    const clean = (query || '').trim();
    if (!clean) return null;
    const candidates: string[] = [
      countryOrCityHint && !clean.toLowerCase().includes(countryOrCityHint.toLowerCase())
        ? `${clean}, ${countryOrCityHint}`
        : clean,
    ];
    // Strip leading condo tower label before comma/dash (e.g. "Parade II - CityPlace, 15 Iceboat Terrace, Toronto...")
    const commaParts = clean.split(',').map((s) => s.trim()).filter(Boolean);
    if (commaParts.length >= 2) {
      candidates.push(commaParts.slice(1).join(', '));
    }
    const dashParts = clean.split(/\s+[-–]\s+/).map((s) => s.trim()).filter(Boolean);
    if (dashParts.length >= 2) {
      candidates.push(dashParts.slice(1).join(', '));
    }
    if (commaParts.length >= 3) {
      candidates.push(commaParts.slice(-3).join(', '));
    }

    for (const q of Array.from(new Set(candidates))) {
      try {
        const res = await axios.get<
          Array<{
            lat?: string;
            lon?: string;
            display_name?: string;
            name?: string;
            address?: {
              city?: string;
              town?: string;
              municipality?: string;
              state?: string;
              state_district?: string;
              country?: string;
            };
          }>
        >('https://nominatim.openstreetmap.org/search', {
          params: { q, format: 'json', addressdetails: 1, limit: 3 },
          timeout: 10_000,
          headers: {
            'User-Agent': 'HotelsImageDownloader/1.0 (local-research)',
            'Accept-Language': 'en',
          },
        });
        const hit = Array.isArray(res.data) ? res.data[0] : undefined;
        if (!hit?.lat || !hit?.lon) continue;
        const lat = Number(hit.lat);
        const lng = Number(hit.lon);
        if (!this.isValidGlobalWgs84(lat, lng)) continue;

        const nameEn =
          commaParts[0]?.length > 2
            ? commaParts[0]
            : hit.name || hit.display_name?.split(',')[0] || clean;
        const formattedAddress = hit.display_name || clean;
        const cityParts = [
          hit.address?.city || hit.address?.town || hit.address?.municipality || '',
          hit.address?.state || '',
          hit.address?.country || '',
        ].filter(Boolean);
        const cityRegionHint =
          cityParts.length > 0
            ? cityParts.join(', ')
            : this.extractCityRegionHint(formattedAddress, countryOrCityHint);

        return {
          nameEn,
          nameKo: nameEn,
          formattedAddress,
          cityRegionHint,
          lat,
          lng,
          mapProvider: 'google',
        };
      } catch {
        // try next variation
      }
    }
    return null;
  }

  /**
   * Step 1: Resolves a Google Maps building/address/short-link/coords string into a verified pin coordinate.
   * Launches an isolated Playwright context ONLY when needed and always closes it in `finally`.
   */
  async resolveBuildingAnchor(
    rawInput: string,
    opts?: {
      page?: Page;
      countryOrCityHint?: string;
      onLog?: (level: 'info' | 'warn' | 'success' | 'error', msg: string) => void;
    },
  ): Promise<GoogleMapsAnchorResult> {
    const clean = (rawInput || '').trim();
    if (!clean) {
      throw new BadRequestException(
        'Vui lòng nhập Tên tòa nhà / Địa chỉ hoặc dán link Google Maps.',
      );
    }

    const log = opts?.onLog || (() => undefined);

    // 1. Direct "lat, lng"
    const coordMatch = clean.match(/^\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*$/);
    if (coordMatch) {
      const lat = Number(coordMatch[1]);
      const lng = Number(coordMatch[2]);
      if (this.isValidGlobalWgs84(lat, lng)) {
        const hint = opts?.countryOrCityHint || `${lat.toFixed(5)}, ${lng.toFixed(5)}`;
        return {
          nameEn: opts?.countryOrCityHint || `Location_${lat.toFixed(4)}_${lng.toFixed(4)}`,
          nameKo: opts?.countryOrCityHint || `Location_${lat.toFixed(4)}_${lng.toFixed(4)}`,
          formattedAddress: `${lat.toFixed(6)}, ${lng.toFixed(6)}`,
          cityRegionHint: hint,
          lat,
          lng,
          mapProvider: 'google',
        };
      }
    }

    // 2. Short link redirect expansion
    let expandedUrl = clean;
    if (/maps\.app\.goo\.gl|goo\.gl\/maps/i.test(clean)) {
      expandedUrl = await this.resolveShortGoogleMapsUrl(clean);
      const pinFromExpanded = this.extractGooglePinCoordsFromUrl(expandedUrl);
      if (pinFromExpanded && /\/maps\/place\//i.test(expandedUrl)) {
        const titleFromSlug = decodeURIComponent(
          (expandedUrl.match(/\/maps\/place\/([^/]+)/i)?.[1] || '').replace(/\+/g, ' '),
        ).trim();
        const nameEn = titleFromSlug || 'Selected Building';
        return {
          nameEn,
          nameKo: nameEn,
          formattedAddress: titleFromSlug || expandedUrl,
          cityRegionHint: this.extractCityRegionHint(nameEn, opts?.countryOrCityHint),
          lat: pinFromExpanded.lat,
          lng: pinFromExpanded.lng,
          placeId: this.extractGooglePlaceIdFromUrl(expandedUrl),
          mapProvider: 'google',
        };
      }
    }

    // 3. Extract directly if full Google Maps URL already has exact !3d...!4d... pin
    if (this.isGoogleMapsUrl(expandedUrl) && /!3d-?\d+\.\d+!4d-?\d+\.\d+/.test(expandedUrl)) {
      const pinCoords = this.extractGooglePinCoordsFromUrl(expandedUrl);
      if (pinCoords) {
        const slugRaw = decodeURIComponent(
          (expandedUrl.match(/\/maps\/(?:place|search)\/([^/]+)/i)?.[1] || '').replace(/\+/g, ' '),
        ).trim();
        const parts = slugRaw.split(',').map((s) => s.trim()).filter(Boolean);
        const nameEn = parts[0] || slugRaw || 'Selected Building';
        return {
          nameEn,
          nameKo: nameEn,
          formattedAddress: slugRaw || `${pinCoords.lat.toFixed(6)}, ${pinCoords.lng.toFixed(6)}`,
          cityRegionHint: this.extractCityRegionHint(slugRaw, opts?.countryOrCityHint),
          lat: pinCoords.lat,
          lng: pinCoords.lng,
          placeId: this.extractGooglePlaceIdFromUrl(expandedUrl),
          mapProvider: 'google',
        };
      }
    }

    // 4. Playwright resolution on Google Maps (?hl=en) with full `!3d...!4d...` pin extraction
    let ownedContext: BrowserContext | null = null;
    let page = opts?.page;
    try {
      if (!page) {
        ownedContext = await this.launchIsolatedGoogleMapsContext();
        page = await ownedContext.newPage();
      }

      const targetUrl = this.isGoogleMapsUrl(expandedUrl)
        ? this.ensureHlEnUrl(expandedUrl)
        : `https://www.google.com/maps/search/${encodeURIComponent(
            opts?.countryOrCityHint &&
              !clean.toLowerCase().includes(opts.countryOrCityHint.toLowerCase())
              ? `${clean}, ${opts.countryOrCityHint}`
              : clean,
          )}?hl=en`;

      await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 22_000 });
      await this.dismissGoogleConsentIfPresent(page);
      await page.waitForTimeout(1800);

      // If search list shown instead of place detail, click the first result or wait for URL update
      if (/\/maps\/search\//i.test(page.url()) && !/!3d-?\d+\.\d+!4d-?\d+\.\d+/.test(page.url())) {
        const firstCard = page.locator('a[href*="/maps/place/"]').first();
        if (await firstCard.isVisible({ timeout: 2500 }).catch(() => false)) {
          await firstCard.click({ timeout: 4000 }).catch(() => undefined);
          await page.waitForTimeout(1800);
        }
      }

      // Wait briefly for URL to contain pin `!3d...!4d...` or viewport `@lat,lng`
      for (let i = 0; i < 6; i++) {
        if (/!3d-?\d+\.\d+!4d-?\d+\.\d+/.test(page.url())) break;
        await page.waitForTimeout(450);
      }

      const currentUrl = page.url();
      const extracted = await page
        .evaluate(() => {
          const h1 =
            (
              document.querySelector('h1.DUwDvf, h1[data-attrid="title"]') as HTMLElement | null
            )?.innerText?.trim() || '';
          const addrEl = document.querySelector(
            '[data-item-id="address"], button[data-tooltip*="address" i], [aria-label^="Address:"]',
          ) as HTMLElement | null;
          const addrRaw =
            addrEl?.getAttribute('aria-label')?.replace(/^Address:\s*/i, '') ||
            addrEl?.innerText ||
            '';
          const canonicalLink =
            (document.querySelector('link[rel="canonical"]') as HTMLLinkElement | null)?.href || '';
          return {
            title: h1,
            address: addrRaw.replace(/\s+/g, ' ').trim(),
            canonicalLink,
          };
        })
        .catch(() => ({ title: '', address: '', canonicalLink: '' }));

      const coords =
        this.extractGooglePinCoordsFromUrl(currentUrl) ||
        this.extractGooglePinCoordsFromUrl(extracted.canonicalLink);

      if (coords) {
        const genericHeadingRe =
          /^(?:results|search|search results|google maps|sponsored|kết quả|bản đồ)$/i;
        const cleanTitle =
          extracted.title && !genericHeadingRe.test(extracted.title.trim())
            ? extracted.title.trim()
            : '';
        const slugRaw = currentUrl.match(/\/maps\/place\/([^/@?#]+)/i)?.[1] || '';
        const urlSlugTitle = slugRaw
          ? decodeURIComponent(slugRaw)
              .replace(/\+/g, ' ')
              .split(',')[0]
              ?.trim() || ''
          : '';
        const fallbackTitle = clean.split(',')[0]?.trim() || 'Target Building';
        const nameEn = cleanTitle || urlSlugTitle || fallbackTitle;
        const formattedAddress = extracted.address || clean;
        const cityRegionHint = this.extractCityRegionHint(
          formattedAddress,
          opts?.countryOrCityHint || clean,
        );
        return {
          nameEn,
          nameKo: nameEn,
          formattedAddress,
          cityRegionHint,
          lat: coords.lat,
          lng: coords.lng,
          placeId:
            this.extractGooglePlaceIdFromUrl(currentUrl) ||
            this.extractGooglePlaceIdFromUrl(extracted.canonicalLink),
          mapProvider: 'google',
        };
      }
    } catch (err) {
      log(
        'warn',
        `Google Maps Playwright geocode tạm lỗi (${err instanceof Error ? err.message : String(err)}), chuyển sang Nominatim fallback...`,
      );
    } finally {
      if (ownedContext) {
        await ownedContext.close().catch(() => undefined);
      }
    }

    // 5. Resilient OpenStreetMap Nominatim fallback
    const nomHit = await this.nominatimFallbackGeocode(clean, opts?.countryOrCityHint);
    if (nomHit) {
      return nomHit;
    }

    throw new BadRequestException(
      `Không xác định được tọa độ ghim Google Maps cho "${clean}". Vui lòng dán link Google Maps đầy đủ hoặc nhập kèm Thành phố / Quốc gia.`,
    );
  }

  /**
   * Normalizes custom keywords into English for Google Maps queries. NEVER translates into Korean.
   */
  async normalizeCustomKeywordToEnglish(rawKeyword: string): Promise<string> {
    const clean = (rawKeyword || '').trim();
    if (!clean) return '';

    const hasVietnameseOrNonAscii = /[^\x20-\x7E]/.test(clean);
    if (!hasVietnameseOrNonAscii) return clean;

    // 1. Fast AI Hub text_fast translation when tool_naver_pinterest_wide is enabled
    if (this.aiHub?.isWorkflowEnabled('tool_naver_pinterest_wide')) {
      try {
        const prompt = `Translate this hospitality / nearby place search keyword to concise natural English for Google Maps search (keep comma separation if multiple): "${clean}". Reply JSON ONLY: {"en":"..."}`;
        const res = await this.aiHub.generateJsonForWorkflow(
          'tool_naver_pinterest_wide',
          [{ text: prompt }],
          {
            profile: 'text_fast',
            timeoutMs: 8000,
            maxOutputTokens: 120,
            temperature: 0,
            disableThinking: true,
          },
        );
        const en = String((res.json as { en?: string })?.en || '').trim();
        if (en) return en;
      } catch {
        // Fallback smoothly to internal VI -> EN dictionary
      }
    }

    // 2. Offline deterministic VI -> EN dictionary + accent stripping
    const segments = clean
      .split(',')
      .map((seg) => seg.trim())
      .filter(Boolean)
      .map((seg) => {
        for (const [re, en] of VI_TO_EN_CUSTOM_DICT) {
          if (re.test(seg)) return en;
        }
        return seg
          .normalize('NFD')
          .replace(/[\u0300-\u036f]/g, '')
          .replace(/đ/g, 'd')
          .replace(/Đ/g, 'D')
          .trim();
      });

    return segments.join(', ');
  }

  private normalizeBuildingShortForSearch(anchor: GoogleMapsAnchorResult): string {
    if (anchor.cityRegionHint) return anchor.cityRegionHint;
    const parts = (anchor.formattedAddress || anchor.nameEn || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    return parts.slice(-3).join(', ') || anchor.nameEn;
  }

  private async scrollAndCollectGooglePlaceCards(params: {
    page: Page;
    anchor: GoogleMapsAnchorResult;
    maxPlaces: number;
    maxRadiusKm: number;
    seenPlaceKeys: Set<string>;
    isOvernight: boolean;
    isStopRequested: () => boolean;
  }): Promise<GoogleCardCandidate[]> {
    const {
      page,
      anchor,
      maxPlaces,
      maxRadiusKm,
      seenPlaceKeys,
      isOvernight,
      isStopRequested,
    } = params;

    await this.dismissGoogleConsentIfPresent(page);
    await page.waitForTimeout(isOvernight ? 2400 : 1600);

    const scrollSteps = isOvernight ? 10 : 6;
    const scrollWaitMs = isOvernight ? 1400 : 900;

    for (let s = 0; s < scrollSteps; s++) {
      if (isStopRequested()) break;
      const reachedEnd = await page
        .evaluate((stepIdx: number) => {
          const feed = document.querySelector('div[role="feed"]');
          if (feed) {
            const prevTop = feed.scrollTop;
            feed.scrollBy(0, 750);
            const endMarker = /You've reached the end of the list/i.test(
              feed.textContent || '',
            );
            return endMarker || (stepIdx > 1 && feed.scrollTop === prevTop);
          }
          window.scrollBy(0, 600);
          return false;
        }, s)
        .catch(() => true);

      await page.waitForTimeout(scrollWaitMs);
      if (reachedEnd && s >= 2) break;
    }

    const rawCards = await page
      .evaluate(() => {
        const anchors = Array.from(
          document.querySelectorAll('div[role="feed"] a[href*="/maps/place/"], a.hfpxzc[href*="/maps/place/"]'),
        ) as HTMLAnchorElement[];

        return anchors.map((a) => {
          const href = a.href || '';
          const container =
            (a.closest('[jsaction*="mouseover"]') as HTMLElement | null) ||
            a.parentElement ||
            a;
          const fullText = (container?.innerText || '').trim();
          const isSponsored = /\bSponsored\b|\bQuảng cáo\b/i.test(
            fullText.slice(0, 80),
          );
          const ariaLabel = (a.getAttribute('aria-label') || '').trim();
          const lines = fullText
            .split(/\r?\n/)
            .map((l) => l.trim())
            .filter(Boolean);
          const nameEn =
            ariaLabel ||
            lines.find((l) => !/^Sponsored$/i.test(l) && l.length >= 2) ||
            '';

          const ratingEl = container?.querySelector('[role="img"][aria-label*="stars" i], span.MW4etd');
          const ratingLabel =
            ratingEl?.getAttribute('aria-label') || ratingEl?.textContent || '';
          const rMatch = ratingLabel.match(/(\d(?:\.\d)?)/);
          const rating = rMatch ? rMatch[1] : undefined;

          const revEl = container?.querySelector('span.UY7F9');
          const revMatch = (revEl?.textContent || ratingLabel).match(
            /\(?([\d,]+)\)?\s*(?:reviews?)?$/,
          );
          const reviewCount = revMatch ? revMatch[1].replace(/,/g, '') : undefined;

          const metaLine = lines.find((l) => l.includes('·')) || '';
          const categoryEn = metaLine.split('·')[0]?.trim() || '';
          const addressShort = metaLine.split('·').slice(-1)[0]?.trim() || '';

          return {
            href,
            nameEn,
            rating,
            reviewCount,
            categoryEn,
            addressShort,
            isSponsored,
          };
        });
      })
      .catch(() => []);

    const anchorSlug = toSafeAsciiName(anchor.nameEn, '').toLowerCase();
    const collected: GoogleCardCandidate[] = [];

    for (const card of rawCards) {
      if (card.isSponsored || !card.href || !card.nameEn) continue;
      const pid =
        this.extractGooglePlaceIdFromUrl(card.href) ||
        `gm_${crypto
          .createHash('md5')
          .update(card.href.split('?')[0])
          .digest('hex')
          .slice(0, 12)}`;

      if (seenPlaceKeys.has(pid)) continue;
      if (anchor.placeId && pid === anchor.placeId) continue;

      const coords = this.extractGooglePinCoordsFromUrl(card.href);
      let distanceMeters: number | undefined;
      let distanceKm: number | undefined;
      if (coords) {
        const dm = computeDistanceMetrics(
          { lat: anchor.lat, lng: anchor.lng },
          coords,
        );
        distanceMeters = dm.distanceMeters;
        distanceKm = dm.distanceKm;

        // Exclude the building origin itself
        const cardSlug = toSafeAsciiName(card.nameEn, '').toLowerCase();
        if (
          distanceMeters < 20 &&
          anchorSlug &&
          (cardSlug === anchorSlug ||
            cardSlug.includes(anchorSlug) ||
            anchorSlug.includes(cardSlug))
        ) {
          continue;
        }
        if (distanceKm > maxRadiusKm) {
          continue;
        }
      }

      const ratingNum = Number(card.rating || 0);
      const revNum = Number(card.reviewCount || 0);
      const distPenalty = (distanceKm ?? 1.5) * 18;
      const ratingBonus = ratingNum >= 4.0 ? ratingNum * 6 : ratingNum * 2;
      const revBonus = Math.min(20, Math.log10(Math.max(1, revNum + 1)) * 8);
      const score = ratingBonus + revBonus - distPenalty;

      collected.push({
        placeId: pid,
        nameEn: card.nameEn,
        href: card.href,
        rating: card.rating,
        reviewCount: card.reviewCount,
        categoryEn: card.categoryEn,
        addressShort: card.addressShort,
        lat: coords?.lat,
        lng: coords?.lng,
        distanceMeters,
        distanceKm,
        score,
      });
    }

    collected.sort((a, b) => b.score - a.score);
    const chosen = collected.slice(0, maxPlaces);
    for (const c of chosen) {
      seenPlaceKeys.add(c.placeId);
    }
    return chosen;
  }

  private normalizeGoogleImageCandidateUrl(rawUrl: string): string[] {
    const clean = (rawUrl || '').trim();
    if (
      !clean ||
      clean.startsWith('data:') ||
      /streetviewpixels|maps\.gstatic\.com|\/a\/|\/a-\/|avatar|profile|favicon|logo/i.test(
        clean,
      )
    ) {
      return [];
    }

    if (!/(googleusercontent\.com|ggpht\.com)/i.test(clean)) {
      return [];
    }

    // Strip tiny dimension suffixes (=w...-h...-k-no, =s..., -no) cleanly
    const stripped = clean.replace(/=[ws]\d[^/?#]*$/i, '');
    return Array.from(
      new Set([
        `${stripped}=w2048-h1536-k-no`,
        `${stripped}=s1600`,
        clean,
      ]),
    );
  }

  private async scrapeGooglePlaceDetailAndPhotos(params: {
    detailPage: Page;
    candidate: GoogleCardCandidate;
    anchor: GoogleMapsAnchorResult;
    maxPhotos: number;
    preferOfficialPhotos: boolean;
    preferPinterestWidePhotos: boolean;
    wideShotOnly: boolean;
    categoryKey: NaverMapCategoryKey;
    categoryGroupEn: string;
    categoryGroupVi: string;
    categoryVi: string;
    categoryEnFallback: string;
    indexInCategory: number;
    jobOutputPath: string;
    buildPreviewUrl: (relPath: string) => string;
    buildLocalUrl: (relPath: string) => string;
    isOvernight: boolean;
    isStopRequested: () => boolean;
  }): Promise<{
    place: NaverMapPlace;
    pinterestSaved: number;
    googleSaved: number;
    filteredOutCloseupCount: number;
  }> {
    const {
      detailPage,
      candidate,
      anchor,
      maxPhotos,
      preferPinterestWidePhotos,
      wideShotOnly,
      categoryKey,
      categoryGroupEn,
      categoryGroupVi,
      categoryVi,
      categoryEnFallback,
      indexInCategory,
      jobOutputPath,
      buildPreviewUrl,
      buildLocalUrl,
      isOvernight,
      isStopRequested,
    } = params;

    await detailPage.goto(this.ensureHlEnUrl(candidate.href), {
      waitUntil: 'domcontentloaded',
      timeout: 24_000,
    });
    await this.dismissGoogleConsentIfPresent(detailPage);
    await detailPage.waitForTimeout(isOvernight ? 2200 : 1400);

    const detailUrl = detailPage.url();
    const detailInfo = await detailPage
      .evaluate(() => {
        const title =
          (
            document.querySelector('h1.DUwDvf, h1[data-attrid="title"]') as HTMLElement | null
          )?.innerText?.trim() || '';
        const addrEl = document.querySelector('[data-item-id="address"]') as HTMLElement | null;
        const phoneEl = document.querySelector('[data-item-id^="phone:"]') as HTMLElement | null;
        const catBtn = document.querySelector('button.DkEaL') as HTMLElement | null;
        const hrsEl = document.querySelector('[data-item-id="oh"]') as HTMLElement | null;
        const ratingSpan = document.querySelector('div.F7nice span[aria-hidden="true"]') as HTMLElement | null;
        return {
          title,
          addressEn: (addrEl?.innerText || '').replace(/\s+/g, ' ').trim(),
          phone: (phoneEl?.innerText || '').replace(/\s+/g, ' ').trim(),
          categoryEn: (catBtn?.innerText || '').trim(),
          businessHours: (hrsEl?.getAttribute('aria-label') || hrsEl?.innerText || '').trim(),
          rating: (ratingSpan?.innerText || '').trim(),
        };
      })
      .catch(() => ({
        title: '',
        addressEn: '',
        phone: '',
        categoryEn: '',
        businessHours: '',
        rating: '',
      }));

    const genericPlaceHeadingRe =
      /^(?:results|search|search results|google maps|sponsored|kết quả|bản đồ)$/i;
    const validDetailTitle =
      detailInfo.title && !genericPlaceHeadingRe.test(detailInfo.title.trim())
        ? detailInfo.title.trim()
        : '';
    const nameEn = validDetailTitle || candidate.nameEn;
    const addressEn = detailInfo.addressEn || candidate.addressShort || anchor.cityRegionHint;
    const resolvedCoords =
      this.extractGooglePinCoordsFromUrl(detailUrl) ||
      (candidate.lat !== undefined && candidate.lng !== undefined
        ? { lat: candidate.lat, lng: candidate.lng }
        : undefined);

    const metrics = resolvedCoords
      ? computeDistanceMetrics(
          { lat: anchor.lat, lng: anchor.lng },
          resolvedCoords,
        )
      : undefined;

    const googleMapsUrl = detailUrl || candidate.href;
    const googleDirectionsUrl = resolvedCoords
      ? this.buildGoogleMapsDirectionsUrl(anchor, resolvedCoords)
      : undefined;

    const safeNameEn = toSafeAsciiName(nameEn, `Place_${indexInCategory}`);
    const idxStr = String(indexInCategory).padStart(2, '0');
    const folderName = `${idxStr}_${safeNameEn}`;
    const placeFolderPath = path.join(jobOutputPath, categoryGroupEn, folderName);
    fs.mkdirSync(placeFolderPath, { recursive: true });

    const savedPhotos: NaverMapPhoto[] = [];
    const seenSha256 = new Set<string>();
    const savedDHashes: bigint[] = [];
    let pinterestSaved = 0;
    let googleSaved = 0;
    let filteredOutCloseupCount = 0;

    const saveCandidateBuffer = async (opts: {
      buffer: Buffer;
      originalUrl: string;
      resolvedUrl: string;
      source: 'pinterest' | 'google_maps';
      isOfficial: boolean;
      wideShotTag?: string;
      sourcePinUrl?: string;
    }): Promise<boolean> => {
      if (savedPhotos.length >= maxPhotos) return false;
      const sha = crypto.createHash('sha256').update(opts.buffer).digest('hex');
      if (seenSha256.has(sha)) return false;

      const meta = await sharp(opts.buffer, { failOn: 'none' }).metadata();
      const w = meta.width || 0;
      const h = meta.height || 0;
      // Strict landscape + min width 600px requirement
      if (w < 600 || h < 350 || w < h) {
        return false;
      }

      const dHash = await computeDHash64(opts.buffer);
      if (isVisualDHashDuplicate(dHash, savedDHashes, 6)) {
        return false;
      }

      const jpegBuf = await sharp(opts.buffer, { failOn: 'none' })
        .rotate()
        .flatten({ background: '#ffffff' })
        .jpeg({ quality: 92, mozjpeg: true })
        .toBuffer();

      const finalMeta = await sharp(jpegBuf, { failOn: 'none' }).metadata();
      const outW = finalMeta.width || w;
      const outH = finalMeta.height || h;

      seenSha256.add(sha);
      savedDHashes.push(dHash);

      const photoIndex = savedPhotos.length + 1;
      const fileName = `${safeNameEn}_${String(photoIndex).padStart(2, '0')}.jpg`;
      const filePath = path.join(placeFolderPath, fileName);
      await fs.promises.writeFile(filePath, jpegBuf);

      const relFromOutput = path
        .relative(path.resolve(resolveWorkspaceOutputDir(false), 'naver-map'), filePath)
        .split(path.sep)
        .join('/');

      savedPhotos.push({
        photoId: `gm_photo_${photoIndex}_${sha.slice(0, 8)}`,
        index: photoIndex,
        fileName,
        relativePath: relFromOutput,
        filePath,
        localUrl: buildLocalUrl(relFromOutput),
        previewUrl: buildPreviewUrl(relFromOutput),
        originalUrl: opts.originalUrl,
        resolvedUrl: opts.resolvedUrl,
        width: outW,
        height: outH,
        sizeBytes: jpegBuf.length,
        sizeKB: Math.round(jpegBuf.length / 1024),
        isOfficial: opts.isOfficial,
        source: opts.source,
        wideShotTag: opts.wideShotTag,
        sourcePinUrl: opts.sourcePinUrl,
      });
      return true;
    };

    // ---- Source 1: International Pinterest Web Search ----
    if (preferPinterestWidePhotos && !isStopRequested()) {
      try {
        const pinResp = await this.pinterestSearch.searchPinterestImages({
          nameEn,
          addressEn,
          buildingQuery: anchor.nameEn,
          cityRegionHint: anchor.cityRegionHint,
          mapProvider: 'google',
          categoryKey,
          limit: Math.min(14, maxPhotos * 2),
          wideShotOnly,
          aiVerifyWideShot: false,
        });

        const downloadedPins: Array<{
          buffer: Buffer;
          originalUrl: string;
          resolvedUrl: string;
          pinUrl?: string;
        }> = [];
        const downloadPool = pinResp.results.slice(0, Math.min(12, maxPhotos * 2));
        await runWithConcurrencyPool(
          downloadPool,
          isOvernight ? 1 : 4,
          async (pin) => {
            if (isStopRequested()) return;
            const dl = await this.pinterestSearch.resolveAndDownloadBestPinterestImage(
              pin.highResUrl || pin.imageUrl,
            );
            if (dl && dl.width >= 600 && dl.width >= dl.height) {
              downloadedPins.push({
                buffer: dl.buffer,
                originalUrl: pin.imageUrl,
                resolvedUrl: dl.resolvedUrl,
                pinUrl: pin.pinUrl,
              });
            }
          },
        );

        if (downloadedPins.length > 0) {
          let evals = downloadedPins.map(() => ({
            keep: true,
            score: 85,
            reason: 'pinterest_landscape',
          }));
          if (wideShotOnly) {
            const evalCands: WideShotEvaluationCandidate[] = downloadedPins.map((d) => ({
              buffer: d.buffer,
              source: 'pinterest',
              label: nameEn,
            }));
            evals = await this.pinterestSearch.evaluateWideShotVenueCandidates(evalCands);
          }

          for (let i = 0; i < downloadedPins.length; i++) {
            if (savedPhotos.length >= maxPhotos || isStopRequested()) break;
            if (!evals[i]?.keep) {
              filteredOutCloseupCount += 1;
              continue;
            }
            const ok = await saveCandidateBuffer({
              buffer: downloadedPins[i].buffer,
              originalUrl: downloadedPins[i].originalUrl,
              resolvedUrl: downloadedPins[i].resolvedUrl,
              source: 'pinterest',
              isOfficial: false,
              wideShotTag: evals[i]?.reason,
              sourcePinUrl: downloadedPins[i].pinUrl,
            });
            if (ok) pinterestSaved += 1;
          }
        }
      } catch {
        // fallback cleanly to Google Maps photos
      }
    }

    // ---- Source 2: Google Maps Place Wide Photos (2K upgraded URLs) ----
    if (savedPhotos.length < maxPhotos && !isStopRequested()) {
      try {
        // Click hero / Photos button
        const photosBtn = detailPage
          .locator(
            'button[aria-label*="Photo" i], button.aoRNLd, div.ZKCDEc button',
          )
          .first();
        if (await photosBtn.isVisible({ timeout: 2500 }).catch(() => false)) {
          await photosBtn.click({ timeout: 4000 }).catch(() => undefined);
          await detailPage.waitForTimeout(isOvernight ? 2000 : 1300);
        }

        // Click allowed atmosphere / exterior / interior / by owner tab (FORBID Food & drink / Menu / Street View)
        await detailPage
          .evaluate(() => {
            const tabs = Array.from(
              document.querySelectorAll('button[role="tab"], div[role="tab"], button.hh2c6, button[aria-label]'),
            ) as HTMLElement[];
            const forbidRe = /\b(food|drink|menu|dish|street\s*view|360)\b/i;
            const priorityPatterns = [
              /\bby\s*owner\b/i,
              /\b(vibe|atmosphere)\b/i,
              /\b(outside|exterior)\b/i,
              /\b(inside|interior)\b/i,
            ];
            for (const pat of priorityPatterns) {
              const target = tabs.find((el) => {
                const txt = (el.innerText || el.getAttribute('aria-label') || '').trim();
                return txt && !forbidRe.test(txt) && pat.test(txt);
              });
              if (target) {
                target.click();
                return true;
              }
            }
            return false;
          })
          .catch(() => false);

        await detailPage.waitForTimeout(isOvernight ? 1800 : 1100);

        // Scroll photo gallery panel lightly to load high-res cards
        for (let gs = 0; gs < (isOvernight ? 5 : 3); gs++) {
          await detailPage
            .evaluate(() => {
              const scroller =
                document.querySelector('div[role="main"] div.m6QErb.DxyBCb') ||
                document.querySelector('div.m6QErb');
              if (scroller) scroller.scrollBy(0, 700);
            })
            .catch(() => undefined);
          await detailPage.waitForTimeout(isOvernight ? 900 : 550);
        }

        const rawImgUrls = await detailPage
          .evaluate(() => {
            const found: string[] = [];
            document.querySelectorAll('img').forEach((img) => {
              const s = (img.currentSrc || img.src || img.getAttribute('data-src') || '').trim();
              if (s) found.push(s);
            });
            document.querySelectorAll('[style*="background-image"]').forEach((el) => {
              const bg = (el as HTMLElement).style.backgroundImage || '';
              const m = bg.match(/url\(["']?(https?:\/\/[^"')]+)["']?\)/i);
              if (m?.[1]) found.push(m[1]);
            });
            return found;
          })
          .catch(() => [] as string[]);

        const candidateUrlLists: string[][] = [];
        const seenBaseUrl = new Set<string>();
        for (const u of rawImgUrls) {
          const upgraded = this.normalizeGoogleImageCandidateUrl(u);
          if (upgraded.length === 0) continue;
          const baseKey = upgraded[0].split('=')[0];
          if (seenBaseUrl.has(baseKey)) continue;
          seenBaseUrl.add(baseKey);
          candidateUrlLists.push(upgraded);
          if (candidateUrlLists.length >= Math.min(18, maxPhotos * 3)) break;
        }

        const fetchedGoogleImgs: Array<{
          buffer: Buffer;
          originalUrl: string;
          resolvedUrl: string;
        }> = [];
        const retries = isOvernight ? 6 : 3;

        await runWithConcurrencyPool(
          candidateUrlLists,
          isOvernight ? 1 : 4,
          async (urlList) => {
            if (isStopRequested()) return;
            for (const candUrl of urlList) {
              for (let attempt = 0; attempt < retries; attempt++) {
                try {
                  const res = await axios.get<ArrayBuffer>(candUrl, {
                    responseType: 'arraybuffer',
                    timeout: 20_000,
                    headers: { 'User-Agent': CHROME_UA },
                  });
                  const ct = String(res.headers['content-type'] || '');
                  if (ct && !ct.toLowerCase().startsWith('image/')) break;
                  const buf = Buffer.from(res.data);
                  if (buf.length < 15_000) break;
                  const meta = await sharp(buf, { failOn: 'none' }).metadata();
                  if ((meta.width || 0) >= 600 && (meta.width || 0) >= (meta.height || 0)) {
                    fetchedGoogleImgs.push({
                      buffer: buf,
                      originalUrl: urlList[urlList.length - 1],
                      resolvedUrl: candUrl,
                    });
                    return;
                  }
                  break;
                } catch (err) {
                  if (
                    isOvernight &&
                    this.overnightMode?.isNetworkError(err)
                  ) {
                    await this.overnightMode.waitForNetworkRecovery('Google Maps Photo');
                  } else if (attempt + 1 < retries) {
                    await new Promise((r) => setTimeout(r, 800 * (attempt + 1)));
                  }
                }
              }
            }
          },
        );

        if (fetchedGoogleImgs.length > 0) {
          let evals = fetchedGoogleImgs.map(() => ({
            keep: true,
            score: 80,
            reason: 'google_maps_landscape',
          }));
          if (wideShotOnly) {
            const evalCands: WideShotEvaluationCandidate[] = fetchedGoogleImgs.map((d) => ({
              buffer: d.buffer,
              source: 'google_maps',
              label: nameEn,
            }));
            evals = await this.pinterestSearch.evaluateWideShotVenueCandidates(evalCands);
          }

          for (let i = 0; i < fetchedGoogleImgs.length; i++) {
            if (savedPhotos.length >= maxPhotos || isStopRequested()) break;
            if (!evals[i]?.keep) {
              filteredOutCloseupCount += 1;
              continue;
            }
            const ok = await saveCandidateBuffer({
              buffer: fetchedGoogleImgs[i].buffer,
              originalUrl: fetchedGoogleImgs[i].originalUrl,
              resolvedUrl: fetchedGoogleImgs[i].resolvedUrl,
              source: 'google_maps',
              isOfficial: true,
              wideShotTag: evals[i]?.reason,
            });
            if (ok) googleSaved += 1;
          }
        }
      } catch {
        // ignore gallery scrape errors cleanly
      }
    }

    const place: NaverMapPlace = {
      placeId: candidate.placeId,
      indexInCategory,
      selected: true,
      mapProvider: 'google',
      categoryKey,
      categoryGroupEn,
      categoryGroupVi,
      nameKo: nameEn,
      nameEn,
      safeNameEn,
      categoryKo: '',
      categoryEn: detailInfo.categoryEn || candidate.categoryEn || categoryEnFallback,
      categoryVi,
      rating: detailInfo.rating || candidate.rating,
      reviewCount: candidate.reviewCount,
      addressEn,
      phone: detailInfo.phone || undefined,
      businessHours: detailInfo.businessHours || undefined,
      summaryVi: `${detailInfo.categoryEn || categoryEnFallback} tại ${anchor.cityRegionHint || addressEn}`,
      naverUrl: googleMapsUrl,
      naverDirectionsUrl: googleDirectionsUrl,
      googleMapsUrl,
      googleDirectionsUrl,
      folderPath: placeFolderPath,
      lat: resolvedCoords?.lat,
      lng: resolvedCoords?.lng,
      distanceMeters: metrics?.distanceMeters ?? candidate.distanceMeters,
      distanceKm: metrics?.distanceKm ?? candidate.distanceKm,
      walkingDistanceKm: metrics?.walkingDistanceKm,
      walkingMinutes: metrics?.walkingMinutes,
      photos: savedPhotos,
    };

    return { place, pinterestSaved, googleSaved, filteredOutCloseupCount };
  }

  /**
   * Main orchestration entrypoint called by `NaverMapService` when `mapProvider === 'google'`.
   * Mode 1 uses an isolated headless browser profile (`google-maps-chrome-profile`, port 0);
   * Mode 2 reads open `google.com/maps` tabs on Chrome 9222 without disrupting user tabs.
   */
  async runNearbyJob(params: {
    mode: 'building_around' | 'current_view';
    rawBuildingInput: string;
    rawRefBuilding: string;
    rawDirectUrl: string;
    categories: NaverMapPresetCategory[];
    customKeyword: string;
    maxPlacesPerCategory: number;
    maxPhotosPerPlace: number;
    radiusKm?: number;
    countryOrCityHint?: string;
    preferOfficialPhotos: boolean;
    preferPinterestWidePhotos: boolean;
    wideShotOnly: boolean;
    cdpUrl: string;
    callbacks: GoogleMapsJobCallbacks;
  }): Promise<void> {
    const { callbacks } = params;
    const job = callbacks.getJob();
    const isOvernight = Boolean(this.overnightMode?.isOvernightEnabled());

    let isolatedCtx: BrowserContext | null = null;
    let cdpBrowser: Browser | null = null;
    let mapPage: Page | null = null;
    let detailPage: Page | null = null;
    let createdTempMapPage: Page | null = null;

    try {
      if (params.mode === 'building_around') {
        callbacks.addLog(
          'info',
          'Đang khởi chạy trình duyệt độc lập cho Google Maps (google-maps-chrome-profile, tách biệt hoàn toàn Port 9222)...',
        );
        isolatedCtx = await this.launchIsolatedGoogleMapsContext();
        mapPage = await isolatedCtx.newPage();
        detailPage = await isolatedCtx.newPage();
      } else {
        const cleanCdp = this.chrome9222.resolveEffectiveCdpUrl(params.cdpUrl);
        const healthyStatus = await this.chrome9222.ensureHealthyBrowser(
          params.rawDirectUrl && this.isGoogleMapsUrl(params.rawDirectUrl)
            ? this.ensureHlEnUrl(params.rawDirectUrl)
            : 'https://www.google.com/maps?hl=en',
          {
            cdpUrl: cleanCdp,
            preferredUrlMatcher: (u) => this.isGoogleMapsUrl(u),
            onLog: (lvl, msg) => callbacks.addLog(lvl, msg),
          },
        );
        const conn = await this.chrome9222.connectCdpBrowser({
          cdpUrl: healthyStatus.cdpUrl,
          autoHeal: false,
          timeoutMs: 30000,
        });
        cdpBrowser = conn.browser;
        const ctx = cdpBrowser.contexts()[0];
        if (!ctx) {
          throw new BadRequestException(
            `Chrome cổng ${healthyStatus.port} không có context hợp lệ.`,
          );
        }
        const pages = cdpBrowser.contexts().flatMap((c) => c.pages());
        if (params.rawDirectUrl && this.isGoogleMapsUrl(params.rawDirectUrl)) {
          createdTempMapPage = await ctx.newPage();
          mapPage = createdTempMapPage;
          await mapPage.goto(this.ensureHlEnUrl(params.rawDirectUrl), {
            waitUntil: 'domcontentloaded',
            timeout: 24_000,
          });
          await this.dismissGoogleConsentIfPresent(mapPage);
        } else {
          mapPage =
            pages.find((p) => !p.isClosed() && this.isGoogleMapsUrl(p.url())) || null;
          if (!mapPage) {
            throw new BadRequestException(
              `Không thấy tab google.com/maps nào đang mở trên Chrome cổng ${healthyStatus.port} (hoặc hãy dán link danh mục Google Maps).`,
            );
          }
        }
        detailPage = await ctx.newPage();
      }

      // ---- Step 1: Resolve Building Anchor ----
      const anchorInput =
        params.mode === 'building_around'
          ? params.rawBuildingInput
          : params.rawRefBuilding || params.rawDirectUrl;

      let anchor: GoogleMapsAnchorResult;
      if (anchorInput) {
        job.step = 'Đang định vị ghim tọa độ tòa nhà trên Google Maps...';
        callbacks.emitJobStatus();
        anchor = await this.resolveBuildingAnchor(anchorInput, {
          page: detailPage,
          countryOrCityHint: params.countryOrCityHint,
          onLog: (lvl, m) => callbacks.addLog(lvl, m),
        });
      } else {
        const curCoords = this.extractGooglePinCoordsFromUrl(mapPage.url()) || {
          lat: 43.64257,
          lng: -79.38705,
        };
        anchor = {
          nameEn: 'Google_Maps_Current_View',
          nameKo: 'Google_Maps_Current_View',
          formattedAddress: `${curCoords.lat.toFixed(5)}, ${curCoords.lng.toFixed(5)}`,
          cityRegionHint: params.countryOrCityHint || '',
          lat: curCoords.lat,
          lng: curCoords.lng,
          mapProvider: 'google',
        };
      }

      callbacks.setBuildingOrigin(anchor);
      job.buildingOrigin = anchor;
      job.buildingNameEn = anchor.nameEn;
      job.buildingCoords = { lat: anchor.lat, lng: anchor.lng };
      job.countryOrCityHint = anchor.cityRegionHint;
      job.outputPath = callbacks.prepareJobOutputFolder(anchor.nameEn);
      callbacks.addLog(
        'success',
        `Đã chốt tâm Google Maps: "${anchor.nameEn}" (${anchor.lat.toFixed(5)}, ${anchor.lng.toFixed(5)}) — Khu vực: ${anchor.cityRegionHint || anchor.formattedAddress}`,
      );
      callbacks.emitJobStatus();

      const seenPlaceKeys = new Set<string>();
      const shortBuildingAddr = this.normalizeBuildingShortForSearch(anchor);
      const userRadius =
        params.radiusKm && Number(params.radiusKm) > 0
          ? Number(params.radiusKm)
          : 3.0;

      interface CategoryTask {
        key: NaverMapCategoryKey;
        queryEn: string;
        groupEn: string;
        groupVi: string;
        categoryEn: string;
        categoryVi: string;
        maxKm: number;
      }

      const tasks: CategoryTask[] = [];
      if (params.mode === 'building_around') {
        for (const catKey of params.categories) {
          const meta = GOOGLE_CATEGORY_META[catKey];
          if (!meta) continue;
          tasks.push({
            key: catKey,
            queryEn: meta.queryEn,
            groupEn: meta.groupEn,
            groupVi: meta.groupVi,
            categoryEn: meta.categoryEn,
            categoryVi: meta.categoryVi,
            maxKm:
              catKey === 'attractions'
                ? Math.max(userRadius, meta.defaultMaxKm)
                : userRadius,
          });
        }
        if (params.customKeyword) {
          const enCustom = await this.normalizeCustomKeywordToEnglish(
            params.customKeyword,
          );
          if (enCustom) {
            tasks.push({
              key: 'custom',
              queryEn: enCustom,
              groupEn: toSafeAsciiName(enCustom, 'Custom_Places'),
              groupVi: `Từ khóa: ${enCustom}`,
              categoryEn: enCustom,
              categoryVi: enCustom,
              maxKm: userRadius,
            });
          }
        }
      } else {
        tasks.push({
          key: 'current_view',
          queryEn: '',
          groupEn: 'Current_View',
          groupVi: 'Danh sách Google Maps hiện tại',
          categoryEn: 'Nearby Place',
          categoryVi: 'Địa điểm lân cận',
          maxKm: Math.max(userRadius, 8.0),
        });
      }

      job.totalCategories = tasks.length;
      let processedPhotoFlushCounter = 0;

      for (let catIdx = 0; catIdx < tasks.length; catIdx++) {
        if (callbacks.isStopRequested()) break;
        const task = tasks[catIdx];
        job.currentCategoryIndex = catIdx + 1;
        job.currentCategoryLabel = task.groupVi;
        job.step = `[${catIdx + 1}/${tasks.length}] Đang tìm "${task.groupVi}" quanh ${anchor.nameEn} (<= ${task.maxKm} km)...`;
        callbacks.emitJobStatus();

        if (params.mode === 'building_around') {
          const searchStr = `${task.queryEn} near ${shortBuildingAddr}`;
          const searchUrl = `https://www.google.com/maps/search/${encodeURIComponent(
            searchStr,
          )}/@${anchor.lat},${anchor.lng},16z?hl=en`;
          await mapPage.goto(searchUrl, {
            waitUntil: 'domcontentloaded',
            timeout: 24_000,
          });
        }

        const candidates = await this.scrollAndCollectGooglePlaceCards({
          page: mapPage,
          anchor,
          maxPlaces: params.maxPlacesPerCategory,
          maxRadiusKm: task.maxKm,
          seenPlaceKeys,
          isOvernight,
          isStopRequested: callbacks.isStopRequested,
        });

        callbacks.addLog(
          'info',
          `[${task.groupVi}] Thu thập được ${candidates.length} địa điểm phù hợp trong bán kính ${task.maxKm} km.`,
        );

        job.currentPlaceTotal = candidates.length;
        for (let pIdx = 0; pIdx < candidates.length; pIdx++) {
          if (callbacks.isStopRequested()) break;
          const cand = candidates[pIdx];
          job.currentPlaceIndex = pIdx + 1;
          job.step = `[${catIdx + 1}/${tasks.length}] Lấy thông tin & ảnh rộng: "${cand.nameEn}" (${pIdx + 1}/${candidates.length})...`;
          callbacks.emitJobStatus();

          const res = await this.scrapeGooglePlaceDetailAndPhotos({
            detailPage,
            candidate: cand,
            anchor,
            maxPhotos: params.maxPhotosPerPlace,
            preferOfficialPhotos: params.preferOfficialPhotos,
            preferPinterestWidePhotos: params.preferPinterestWidePhotos,
            wideShotOnly: params.wideShotOnly,
            categoryKey: task.key,
            categoryGroupEn: task.groupEn,
            categoryGroupVi: task.groupVi,
            categoryVi: task.categoryVi,
            categoryEnFallback: task.categoryEn,
            indexInCategory: pIdx + 1,
            jobOutputPath: job.outputPath,
            buildPreviewUrl: callbacks.buildPreviewUrl,
            buildLocalUrl: callbacks.buildLocalUrl,
            isOvernight,
            isStopRequested: callbacks.isStopRequested,
          });

          job.pinterestPhotosCount =
            (job.pinterestPhotosCount || 0) + res.pinterestSaved;
          job.googlePhotosCount = (job.googlePhotosCount || 0) + res.googleSaved;
          job.filteredOutCloseupCount =
            (job.filteredOutCloseupCount || 0) + res.filteredOutCloseupCount;

          callbacks.pushScrapedPlace(res.place);
          processedPhotoFlushCounter += res.place.photos.length;
          if (isOvernight) {
            await this.overnightMode?.maybeFlushMemory(processedPhotoFlushCounter);
          }
        }
      }
    } finally {
      if (createdTempMapPage && !createdTempMapPage.isClosed()) {
        await createdTempMapPage.close().catch(() => undefined);
      }
      if (detailPage && !detailPage.isClosed()) {
        await detailPage.close().catch(() => undefined);
      }
      if (isolatedCtx) {
        await isolatedCtx.close().catch(() => undefined);
      }
      if (cdpBrowser) {
        await cdpBrowser.close().catch(() => undefined);
      }
    }
  }
}
