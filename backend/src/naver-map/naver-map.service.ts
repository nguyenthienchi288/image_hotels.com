import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import axios from 'axios';
import { spawn } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { Browser, chromium, Frame, Page } from 'playwright';
import sharp from 'sharp';
import { NaverMapGateway } from './naver-map.gateway';
import {
  NaverMapCategoryKey,
  NaverMapCdpStatus,
  NaverMapCdpTab,
  NaverMapJobState,
  NaverMapLogEntry,
  NaverMapPhoto,
  NaverMapPlace,
  NaverMapPresetCategory,
  StartNaverMapDto,
} from './naver-map.types';

interface CategorySearchTask {
  key: NaverMapCategoryKey;
  ko: string;
  groupEn: string;
  groupVi: string;
}

interface SearchListItem {
  index: number;
  nameKo: string;
  categoryKo: string;
  rating?: string;
  reviewCount?: string;
}

interface CandidateImage {
  rawUrl: string;
  originalUrl: string;
  isOfficial: boolean;
}

const PRESET_CATEGORY_MAP: Record<
  NaverMapPresetCategory,
  { ko: string; groupEn: string; groupVi: string }
> = {
  restaurants: {
    ko: '음식점',
    groupEn: 'Restaurants',
    groupVi: 'Nhà hàng / Quán ăn',
  },
  cafes: {
    ko: '카페',
    groupEn: 'Cafes_Bakery',
    groupVi: 'Cafe / Bakery / Lounge',
  },
  bars: {
    ko: '술집',
    groupEn: 'Bars_Pubs',
    groupVi: 'Quán Bar / Pub',
  },
  cocktail_wine: {
    ko: '칵테일바',
    groupEn: 'Cocktail_Wine_Bars',
    groupVi: 'Cocktail & Wine Bar',
  },
  attractions: {
    ko: '명소',
    groupEn: 'Attractions',
    groupVi: 'Địa điểm nổi tiếng',
  },
};

const KO_CATEGORY_DICT: Record<string, { en: string; vi: string }> = {
  음식점: { en: 'Restaurant', vi: 'Nhà hàng / Quán ăn' },
  한식: { en: 'Korean Restaurant', vi: 'Nhà hàng Hàn Quốc' },
  일식: { en: 'Japanese Restaurant', vi: 'Nhà hàng Nhật Bản' },
  중식: { en: 'Chinese Restaurant', vi: 'Nhà hàng Trung Hoa' },
  양식: { en: 'Western Restaurant', vi: 'Nhà hàng Âu' },
  이탈리아음식: { en: 'Italian Restaurant', vi: 'Nhà hàng Ý' },
  프랑스음식: { en: 'French Restaurant', vi: 'Nhà hàng Pháp' },
  아시아음식: { en: 'Asian Restaurant', vi: 'Nhà hàng Á' },
  베트남음식: { en: 'Vietnamese Restaurant', vi: 'Nhà hàng Việt Nam' },
  카페: { en: 'Cafe', vi: 'Quán Cafe' },
  '카페,디저트': { en: 'Cafe & Dessert', vi: 'Cafe & Tráng miệng' },
  베이커리: { en: 'Bakery', vi: 'Tiệm bánh / Bakery' },
  브런치: { en: 'Brunch Cafe', vi: 'Cafe Brunch' },
  브런치카페: { en: 'Brunch Cafe', vi: 'Cafe Brunch' },
  디저트: { en: 'Dessert Cafe', vi: 'Quán tráng miệng' },
  라운지: { en: 'Lounge', vi: 'Lounge' },
  술집: { en: 'Bar & Pub', vi: 'Quán Bar / Pub' },
  요리주점: { en: 'Gastropub', vi: 'Quán nhậu / Gastropub' },
  '호프,요리주점': { en: 'Pub & Gastropub', vi: 'Pub & Đồ nhậu' },
  '바(BAR)': { en: 'Bar', vi: 'Quán Bar' },
  바: { en: 'Bar', vi: 'Quán Bar' },
  칵테일바: { en: 'Cocktail Bar', vi: 'Cocktail Bar' },
  와인: { en: 'Wine Bar', vi: 'Wine Bar' },
  와인바: { en: 'Wine Bar', vi: 'Wine Bar' },
  이자카야: { en: 'Izakaya', vi: 'Quán Izakaya' },
  맥주: { en: 'Craft Beer Pub', vi: 'Quán bia' },
  '맥주,호프': { en: 'Beer Pub', vi: 'Quán bia / Pub' },
  고기요리: { en: 'BBQ & Grill', vi: 'Quán nướng / BBQ' },
  '육류,고기요리': { en: 'BBQ & Meat Grill', vi: 'Quán thịt nướng' },
  '해물,생선요리': { en: 'Seafood Restaurant', vi: 'Nhà hàng hải sản' },
  초밥: { en: 'Sushi', vi: 'Quán Sushi' },
  '초밥,롤': { en: 'Sushi & Roll', vi: 'Quán Sushi & Roll' },
  스테이크: { en: 'Steakhouse', vi: 'Nhà hàng Steak' },
  '스테이크,립': { en: 'Steak & Ribs', vi: 'Nhà hàng Steak & Sườn' },
  명소: { en: 'Attraction', vi: 'Địa điểm nổi tiếng' },
  관광명소: { en: 'Tourist Attraction', vi: 'Điểm tham quan' },
  공원: { en: 'Park', vi: 'Công viên' },
  미술관: { en: 'Art Museum', vi: 'Bảo tàng nghệ thuật' },
  박물관: { en: 'Museum', vi: 'Bảo tàng' },
  전시관: { en: 'Exhibition Hall', vi: 'Triển lãm' },
  복합문화공간: { en: 'Cultural Space', vi: 'Không gian văn hóa' },
};

const CHROME_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const EMPTY_JOB = (): NaverMapJobState => ({
  jobId: '',
  status: 'idle',
  mode: 'building_around',
  buildingQuery: '',
  buildingNameEn: '',
  outputPath: '',
  step: 'Sẵn sàng quét Naver Map',
  currentCategoryLabel: '',
  currentCategoryIndex: 0,
  totalCategories: 0,
  currentPlaceIndex: 0,
  currentPlaceTotal: 0,
  totalPlacesFound: 0,
  totalPhotosSaved: 0,
  places: [],
  logs: [],
  startedAt: 0,
});

@Injectable()
export class NaverMapService {
  private readonly logger = new Logger(NaverMapService.name);
  readonly downloadsRoot = path.resolve(process.cwd(), 'downloads');
  readonly naverOutputRoot = path.resolve(this.downloadsRoot, 'naver-map');
  private readonly workingProfileDir = path.resolve(
    process.cwd(),
    'google-flow-chrome-profile',
  );
  private readonly translationCachePath = path.resolve(
    this.downloadsRoot,
    'naver-map-translation-cache.json',
  );

  private translationCache: Record<string, string> = {};
  private jobs = new Map<string, NaverMapJobState>();
  private currentJob: NaverMapJobState = EMPTY_JOB();
  private cdpState: NaverMapCdpStatus = {
    connected: false,
    cdpUrl: 'http://127.0.0.1:9222',
    allTabsCount: 0,
    naverTabs: [],
    message: 'Chưa kiểm tra kết nối Chrome (9222)',
  };

  private isRunning = false;
  private stopRequested = false;

  constructor(private readonly gateway: NaverMapGateway) {
    fs.mkdirSync(this.naverOutputRoot, { recursive: true });
    this.loadTranslationCache();
    this.gateway.registerStateProvider(() => this.getSyncPayload());
  }

  getSyncPayload() {
    return {
      job: this.currentJob,
      cdp: this.cdpState,
    };
  }

  getJobById(jobId?: string): NaverMapJobState | undefined {
    if (!jobId) return this.currentJob;
    return this.jobs.get(jobId) || (this.currentJob.jobId === jobId ? this.currentJob : undefined);
  }

  private normalizeCdpUrl(raw?: string): string {
    const clean = (raw || 'http://127.0.0.1:9222').trim().replace(/\/+$/, '');
    return clean || 'http://127.0.0.1:9222';
  }

  private formatTime(): string {
    return new Date().toLocaleTimeString('vi-VN', { hour12: false });
  }

  private addLog(
    level: NaverMapLogEntry['level'],
    message: string,
  ) {
    const entry: NaverMapLogEntry = {
      timestamp: this.formatTime(),
      level,
      message,
    };
    this.currentJob.logs.push(entry);
    if (this.currentJob.logs.length > 500) {
      this.currentJob.logs.shift();
    }
    this.gateway.emitLog(entry);
    this.logger.log(`[${level}] ${message}`);
  }

  private emitJobStatus() {
    this.gateway.emitStatus({ ...this.currentJob });
  }

  private loadTranslationCache() {
    try {
      if (fs.existsSync(this.translationCachePath)) {
        const raw = fs.readFileSync(this.translationCachePath, 'utf-8');
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') {
          this.translationCache = parsed as Record<string, string>;
        }
      }
    } catch {
      this.translationCache = {};
    }
  }

  private saveTranslationCache() {
    try {
      fs.mkdirSync(path.dirname(this.translationCachePath), { recursive: true });
      fs.writeFileSync(
        this.translationCachePath,
        JSON.stringify(this.translationCache, null, 2),
        'utf-8',
      );
    } catch {
      // ignore disk cache write error
    }
  }

  private containsHangul(text: string): boolean {
    return /[\uAC00-\uD7AF\u1100-\u11FF\u3130-\u318F]/.test(text || '');
  }

  private isAsciiOnly(text: string): boolean {
    return !/[^\x00-\x7F]/.test(text || '');
  }

  private toSafeAsciiName(input: string, fallback: string): string {
    const clean = (input || '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/đ/g, 'd')
      .replace(/Đ/g, 'D')
      .replace(/[^a-zA-Z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .replace(/_+/g, '_')
      .slice(0, 60);
    return clean || fallback;
  }

  private extractGoogleTranslateChunks(data: unknown): string {
    if (!Array.isArray(data) || !Array.isArray(data[0])) return '';
    return data[0]
      .map((seg: unknown) =>
        Array.isArray(seg) && typeof seg[0] === 'string' ? seg[0] : '',
      )
      .join('')
      .trim();
  }

  private detectSourceLangForMyMemory(text: string): string {
    if (this.containsHangul(text)) return 'ko';
    if (
      /[àáảãạăằắẳẵặâầấẩẫậèéẻẽẹêềếểễệìíỉĩịòóỏõọôồốổỗộơờớởỡợùúủũụưừứửữựỳýỷỹỵđ]/i.test(
        text,
      )
    ) {
      return 'vi';
    }
    return 'en';
  }

  async translateText(
    rawText: string,
    targetLang: 'en' | 'vi' | 'ko',
  ): Promise<string> {
    const text = (rawText || '').normalize('NFC').trim();
    if (!text) return '';

    if (targetLang === 'ko' && this.containsHangul(text)) {
      return text;
    }
    if (targetLang === 'en' && this.isAsciiOnly(text)) {
      return text;
    }

    const dictHit = KO_CATEGORY_DICT[text];
    if (dictHit) {
      if (targetLang === 'en') return dictHit.en;
      if (targetLang === 'vi') return dictHit.vi;
    }

    const cacheKey = `${targetLang}::${text}`;
    if (this.translationCache[cacheKey]) {
      return this.translationCache[cacheKey];
    }

    const headers = { 'User-Agent': CHROME_UA };
    let result: string | null = null;

    // 1. translate.googleapis.com
    try {
      const res = await axios.get(
        'https://translate.googleapis.com/translate_a/single',
        {
          params: {
            client: 'gtx',
            sl: 'auto',
            tl: targetLang,
            dt: 't',
            q: text,
          },
          timeout: 7000,
          headers,
        },
      );
      const joined = this.extractGoogleTranslateChunks(res.data);
      if (joined) result = joined;
    } catch {
      // try fallback
    }

    // 2. translate.google.com
    if (!result) {
      try {
        const res = await axios.get(
          'https://translate.google.com/translate_a/single',
          {
            params: {
              client: 'dict-chrome-ex',
              sl: 'auto',
              tl: targetLang,
              dt: 't',
              q: text,
            },
            timeout: 7000,
            headers,
          },
        );
        const joined = this.extractGoogleTranslateChunks(res.data);
        if (joined) result = joined;
      } catch {
        // try fallback
      }
    }

    // 3. MyMemory fallback
    if (!result) {
      try {
        const srcLang = this.detectSourceLangForMyMemory(text);
        if (srcLang !== targetLang) {
          const res = await axios.get('https://api.mymemory.translated.net/get', {
            params: { q: text, langpair: `${srcLang}|${targetLang}` },
            timeout: 7000,
            headers,
          });
          const txt = res.data?.responseData?.translatedText;
          if (typeof txt === 'string' && txt.trim()) {
            result = txt.trim();
          }
        }
      } catch {
        // fallback exhausted
      }
    }

    const finalText = (result || text).trim();
    if (finalText && finalText !== text) {
      this.translationCache[cacheKey] = finalText;
      this.saveTranslationCache();
    }
    return finalText;
  }

  private async translateCategory(categoryKo: string): Promise<{
    categoryEn: string;
    categoryVi: string;
  }> {
    const cleanKo = (categoryKo || '').trim();
    if (!cleanKo) {
      return { categoryEn: 'Place', categoryVi: 'Địa điểm' };
    }

    if (KO_CATEGORY_DICT[cleanKo]) {
      return {
        categoryEn: KO_CATEGORY_DICT[cleanKo].en,
        categoryVi: KO_CATEGORY_DICT[cleanKo].vi,
      };
    }

    const [en, vi] = await Promise.all([
      this.translateText(cleanKo, 'en'),
      this.translateText(cleanKo, 'vi'),
    ]);

    return {
      categoryEn: en || cleanKo,
      categoryVi: vi || en || cleanKo,
    };
  }

  // ==================== CHROME CDP 9222 ====================

  private isNaverMapUrl(url: string): boolean {
    const lower = (url || '').toLowerCase();
    return lower.includes('map.naver.com');
  }

  async checkCdpStatus(rawCdpUrl?: string): Promise<NaverMapCdpStatus> {
    const cdpUrl = this.normalizeCdpUrl(rawCdpUrl);
    try {
      const resp = await axios.get<
        Array<{ id: string; title: string; url: string; type: string }>
      >(`${cdpUrl}/json/list`, { timeout: 2000 });

      const pages = Array.isArray(resp.data)
        ? resp.data.filter((t) => t.type === 'page')
        : [];

      const naverTabs: NaverMapCdpTab[] = pages
        .filter((t) => this.isNaverMapUrl(t.url))
        .map((t) => ({
          id: t.id,
          title: t.title || 'Naver Map',
          url: t.url,
        }));

      const status: NaverMapCdpStatus = {
        connected: true,
        cdpUrl,
        allTabsCount: pages.length,
        naverTabs,
        message:
          naverTabs.length > 0
            ? `Đã kết nối Chrome 9222 (${naverTabs.length} tab Naver Map / ${pages.length} tab)`
            : `Đã kết nối Chrome 9222 (${pages.length} tab đang mở, chưa có tab Naver Map)`,
      };
      this.cdpState = status;
      this.gateway.emitCdp(status);
      return status;
    } catch {
      const status: NaverMapCdpStatus = {
        connected: false,
        cdpUrl,
        allTabsCount: 0,
        naverTabs: [],
        message: 'Chưa phát hiện cổng Chrome 9222',
      };
      this.cdpState = status;
      this.gateway.emitCdp(status);
      return status;
    }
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
      'Không tìm thấy Google Chrome trên máy. Hãy cài đặt Chrome hoặc tự mở Chrome với cờ --remote-debugging-port=9222.',
    );
  }

  async openNaverMapOnChrome(rawCdpUrl?: string): Promise<NaverMapCdpStatus> {
    const cdpUrl = this.normalizeCdpUrl(rawCdpUrl);
    let status = await this.checkCdpStatus(cdpUrl);

    if (!status.connected) {
      const parsed = new URL(cdpUrl);
      const port = parsed.port || '9222';
      const chromePath = this.findChromeExecutable();
      fs.mkdirSync(this.workingProfileDir, { recursive: true });

      this.addLog(
        'info',
        `Đang khởi chạy Chrome làm việc (port ${port}) và mở https://map.naver.com...`,
      );

      const child = spawn(
        chromePath,
        [
          `--remote-debugging-port=${port}`,
          `--user-data-dir=${this.workingProfileDir}`,
          '--start-maximized',
          '--no-first-run',
          '--no-default-browser-check',
          'https://map.naver.com',
        ],
        { detached: true, stdio: 'ignore' },
      );
      child.unref();

      for (let i = 0; i < 15; i++) {
        await new Promise((r) => setTimeout(r, 700));
        status = await this.checkCdpStatus(cdpUrl);
        if (status.connected) break;
      }

      if (!status.connected) {
        throw new BadRequestException(
          `Không thể kết nối Chrome qua cổng ${port} sau khi khởi chạy.`,
        );
      }
      return status;
    }

    // Đã có Chrome 9222 -> reuse tab map.naver.com hoặc mở thêm 1 tab mới (KHÔNG đóng tab khác)
    let browser: Browser | null = null;
    try {
      browser = await chromium.connectOverCDP(cdpUrl, { timeout: 6000 });
      const pages = browser.contexts().flatMap((c) => c.pages());
      const existingNaver = pages.find((p) => this.isNaverMapUrl(p.url()));

      if (existingNaver) {
        await existingNaver.bringToFront().catch(() => undefined);
        this.addLog('info', 'Đã chuyển sang tab Naver Map đang mở trên Chrome 9222.');
      } else {
        const ctx = browser.contexts()[0];
        if (ctx) {
          const newPage = await ctx.newPage();
          await newPage
            .goto('https://map.naver.com', {
              waitUntil: 'domcontentloaded',
              timeout: 25000,
            })
            .catch(() => undefined);
          await newPage.bringToFront().catch(() => undefined);
          this.addLog('success', 'Đã mở thêm 1 tab Naver Map mới trên Chrome 9222.');
        }
      }
    } finally {
      if (browser) {
        // Với connectOverCDP, browser.close() chỉ ngắt kết nối Playwright, KHÔNG đóng cửa sổ Chrome
        await browser.close().catch(() => undefined);
      }
    }

    return this.checkCdpStatus(cdpUrl);
  }

  private async connectAndPickNaverPage(
    cdpUrl: string,
    requireExistingNaverTab: boolean,
  ): Promise<{ browser: Browser; page: Page }> {
    let browser: Browser;
    try {
      browser = await chromium.connectOverCDP(cdpUrl, { timeout: 6000 });
    } catch (err) {
      throw new BadRequestException(
        `Không kết nối được Chrome CDP (${cdpUrl}). Vui lòng bấm "Mở Naver Map trên Chrome 9222" trước. (${
          err instanceof Error ? err.message : String(err)
        })`,
      );
    }

    const contexts = browser.contexts();
    const pages = contexts.flatMap((c) => c.pages());
    const naverPages = pages.filter((p) => this.isNaverMapUrl(p.url()));

    if (naverPages.length > 0) {
      // Ưu tiên tab đã có /p/search hoặc /p/entry
      const activeNaver =
        naverPages.find((p) => /\/p\/(search|entry)/i.test(p.url())) ||
        naverPages[0];
      await activeNaver.bringToFront().catch(() => undefined);
      return { browser, page: activeNaver };
    }

    if (requireExistingNaverTab) {
      await browser.close().catch(() => undefined);
      throw new BadRequestException(
        'Chế độ 2 yêu cầu đang mở sẵn tab https://map.naver.com có danh sách địa điểm trên Chrome 9222.',
      );
    }

    const ctx = contexts[0];
    if (!ctx) {
      await browser.close().catch(() => undefined);
      throw new BadRequestException('Chrome 9222 chưa có browser context hợp lệ.');
    }

    const page = await ctx.newPage();
    await page.bringToFront().catch(() => undefined);
    return { browser, page };
  }

  // ==================== JOB CONTROL ====================

  async startJob(dto: StartNaverMapDto): Promise<NaverMapJobState> {
    if (this.isRunning) {
      throw new BadRequestException(
        'Đang có tiến trình quét Naver Map chạy. Vui lòng đợi hoặc bấm Dừng lại.',
      );
    }

    const mode = dto?.mode === 'current_view' ? 'current_view' : 'building_around';
    const buildingQuery = (dto?.buildingQuery || '').trim();
    const customKeyword = (dto?.customKeyword || '').trim();
    const categories = Array.isArray(dto?.categories) ? dto.categories : [];
    const maxPlacesPerCategory = Math.min(
      50,
      Math.max(1, Number(dto?.maxPlacesPerCategory) || 10),
    );
    const maxPhotosPerPlace = Math.min(
      30,
      Math.max(1, Number(dto?.maxPhotosPerPlace) || 8),
    );
    const preferOfficialPhotos = dto?.preferOfficialPhotos !== false;
    const cdpUrl = this.normalizeCdpUrl(dto?.cdpUrl);

    if (mode === 'building_around') {
      if (!buildingQuery) {
        throw new BadRequestException(
          'Vui lòng nhập Tên hoặc Địa chỉ tòa nhà bằng tiếng Hàn ở Chế độ 1.',
        );
      }
      if (categories.length === 0 && !customKeyword) {
        throw new BadRequestException(
          'Vui lòng chọn ít nhất 1 nhóm địa điểm hoặc nhập từ khóa tùy chọn.',
        );
      }
    }

    const jobId = `naver_${Date.now()}`;
    this.stopRequested = false;
    this.isRunning = true;

    this.currentJob = {
      jobId,
      status: 'running',
      mode,
      buildingQuery,
      buildingNameEn: '',
      outputPath: '',
      step: 'Đang kết nối Chrome 9222...',
      currentCategoryLabel: '',
      currentCategoryIndex: 0,
      totalCategories: mode === 'current_view' ? 1 : categories.length + (customKeyword ? 1 : 0),
      currentPlaceIndex: 0,
      currentPlaceTotal: 0,
      totalPlacesFound: 0,
      totalPhotosSaved: 0,
      places: [],
      logs: [],
      startedAt: Date.now(),
    };
    this.jobs.set(jobId, this.currentJob);
    this.emitJobStatus();

    void this.runJobAsync({
      mode,
      buildingQuery,
      categories,
      customKeyword,
      maxPlacesPerCategory,
      maxPhotosPerPlace,
      preferOfficialPhotos,
      cdpUrl,
    });

    return this.currentJob;
  }

  stopJob(): { stopped: boolean; message: string } {
    if (!this.isRunning) {
      return { stopped: false, message: 'Không có tiến trình nào đang chạy.' };
    }
    this.stopRequested = true;
    this.currentJob.step = 'Đang dừng an toàn sau địa điểm hiện tại...';
    this.addLog('warn', 'Đã nhận lệnh Dừng — tiến trình sẽ dừng an toàn sau bước hiện tại.');
    this.emitJobStatus();
    return { stopped: true, message: 'Đang dừng an toàn...' };
  }

  async deletePhoto(params: {
    jobId?: string;
    placeId: string;
    photoId: string;
  }): Promise<NaverMapJobState> {
    const job = this.getJobById(params.jobId);
    if (!job || !job.jobId) {
      throw new NotFoundException('Không tìm thấy dữ liệu phiên quét.');
    }

    const place = job.places.find((p) => p.placeId === params.placeId);
    if (!place) {
      throw new NotFoundException('Không tìm thấy địa điểm cần xóa ảnh.');
    }

    const idx = place.photos.findIndex((ph) => ph.photoId === params.photoId);
    if (idx === -1) {
      throw new NotFoundException('Không tìm thấy ảnh cần xóa.');
    }

    const [removed] = place.photos.splice(idx, 1);
    if (removed?.filePath) {
      const resolved = path.resolve(removed.filePath);
      if (
        resolved.startsWith(this.naverOutputRoot + path.sep) &&
        fs.existsSync(resolved)
      ) {
        fs.unlinkSync(resolved);
      }
    }

    job.totalPhotosSaved = job.places.reduce(
      (sum, p) => sum + p.photos.length,
      0,
    );

    if (job.outputPath) {
      this.writeSummaryJson(job);
    }

    this.addLog(
      'info',
      `Đã xóa ảnh ${removed?.fileName || params.photoId} khỏi "${place.nameEn}".`,
    );
    this.emitJobStatus();
    return job;
  }

  // ==================== CORE SCRAPING PIPELINE ====================

  private async runJobAsync(params: {
    mode: 'building_around' | 'current_view';
    buildingQuery: string;
    categories: NaverMapPresetCategory[];
    customKeyword: string;
    maxPlacesPerCategory: number;
    maxPhotosPerPlace: number;
    preferOfficialPhotos: boolean;
    cdpUrl: string;
  }) {
    let browser: Browser | null = null;
    try {
      const {
        mode,
        buildingQuery,
        categories,
        customKeyword,
        maxPlacesPerCategory,
        maxPhotosPerPlace,
        preferOfficialPhotos,
        cdpUrl,
      } = params;

      const conn = await this.connectAndPickNaverPage(
        cdpUrl,
        mode === 'current_view',
      );
      browser = conn.browser;
      const page = conn.page;

      if (mode === 'building_around') {
        await this.executeBuildingAroundMode(page, {
          buildingQuery,
          categories,
          customKeyword,
          maxPlacesPerCategory,
          maxPhotosPerPlace,
          preferOfficialPhotos,
        });
      } else {
        await this.executeCurrentViewMode(page, {
          maxPlacesPerCategory,
          maxPhotosPerPlace,
          preferOfficialPhotos,
        });
      }

      this.currentJob.status = this.stopRequested ? 'stopped' : 'completed';
      this.currentJob.completedAt = Date.now();
      this.currentJob.step = this.stopRequested
        ? `Đã dừng an toàn (${this.currentJob.totalPlacesFound} địa điểm, ${this.currentJob.totalPhotosSaved} ảnh .jpg)`
        : `Hoàn tất! Đã lưu ${this.currentJob.totalPhotosSaved} ảnh .jpg từ ${this.currentJob.totalPlacesFound} địa điểm`;

      if (this.currentJob.outputPath) {
        this.writeSummaryJson(this.currentJob);
      }

      this.addLog(
        this.stopRequested ? 'warn' : 'success',
        this.currentJob.step,
      );
      this.gateway.emitComplete({ ...this.currentJob });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.currentJob.status = 'error';
      this.currentJob.error = message;
      this.currentJob.completedAt = Date.now();
      this.currentJob.step = `Lỗi: ${message}`;
      this.addLog('error', `Lỗi tiến trình: ${message}`);
      this.gateway.emitError({ message });
      this.emitJobStatus();
    } finally {
      this.isRunning = false;
      if (browser) {
        // Chỉ ngắt kết nối Playwright CDP, tuyệt đối KHÔNG đóng Chrome hay tab của người dùng
        await browser.close().catch(() => undefined);
      }
      await this.checkCdpStatus(params.cdpUrl).catch(() => undefined);
    }
  }

  private prepareJobOutputFolder(buildingNameEn: string): string {
    const safeBuilding = this.toSafeAsciiName(
      buildingNameEn,
      `Building_${Date.now()}`,
    );
    const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');
    let candidate = path.join(this.naverOutputRoot, `${safeBuilding}_${stamp}`);
    if (fs.existsSync(candidate)) {
      candidate = path.join(
        this.naverOutputRoot,
        `${safeBuilding}_${Date.now()}`,
      );
    }
    fs.mkdirSync(candidate, { recursive: true });
    return candidate;
  }

  private async executeBuildingAroundMode(
    page: Page,
    params: {
      buildingQuery: string;
      categories: NaverMapPresetCategory[];
      customKeyword: string;
      maxPlacesPerCategory: number;
      maxPhotosPerPlace: number;
      preferOfficialPhotos: boolean;
    },
  ) {
    const {
      buildingQuery,
      categories,
      customKeyword,
      maxPlacesPerCategory,
      maxPhotosPerPlace,
      preferOfficialPhotos,
    } = params;

    this.currentJob.step = `Đang dịch tên tòa nhà "${buildingQuery}" sang tiếng Anh...`;
    this.emitJobStatus();
    const buildingEnRaw = await this.translateText(buildingQuery, 'en');
    const buildingNameEn = buildingEnRaw || buildingQuery;
    this.currentJob.buildingNameEn = buildingNameEn;
    this.currentJob.outputPath = this.prepareJobOutputFolder(buildingNameEn);

    this.addLog(
      'info',
      `Tòa nhà gốc: "${buildingQuery}" -> Tiếng Anh: "${buildingNameEn}" | Thư mục: ${this.currentJob.outputPath}`,
    );

    // Build category task list
    const tasks: CategorySearchTask[] = categories.map((key) => ({
      key,
      ...PRESET_CATEGORY_MAP[key],
    }));

    if (customKeyword) {
      const [koKw, enKw] = await Promise.all([
        this.containsHangul(customKeyword)
          ? Promise.resolve(customKeyword)
          : this.translateText(customKeyword, 'ko'),
        this.translateText(customKeyword, 'en'),
      ]);
      const cleanKo = (koKw || customKeyword).trim();
      const groupEn = this.toSafeAsciiName(enKw || customKeyword, 'Custom_Search');
      this.addLog(
        'info',
        `Từ khóa tùy chọn "${customKeyword}" -> Tiếng Hàn "${cleanKo}" (${groupEn})`,
      );
      tasks.push({
        key: 'custom',
        ko: cleanKo,
        groupEn,
        groupVi: customKeyword,
      });
    }

    this.currentJob.totalCategories = tasks.length;
    this.currentJob.step = `Đang định vị tòa nhà "${buildingQuery}" trên Naver Map...`;
    this.emitJobStatus();

    const buildingSearchUrl = `https://map.naver.com/p/search/${encodeURIComponent(buildingQuery)}`;
    await page.goto(buildingSearchUrl, {
      waitUntil: 'domcontentloaded',
      timeout: 30000,
    });
    await page.waitForTimeout(3000);

    if (this.stopRequested) return;

    // Nếu #searchIframe có danh sách mà bản đồ chưa khóa vào tòa nhà, bấm kết quả đầu tiên để định tâm zoom ~17-18
    const currentUrlBeforeClick = page.url();
    if (!/\/place\/\d+/i.test(currentUrlBeforeClick)) {
      const searchFrame = await this.waitForIframe(page, 'iframe#searchIframe', 7000);
      if (searchFrame) {
        const firstLink = searchFrame
          .locator('a.place_bluelink, .place_bluelink')
          .first();
        if ((await firstLink.count().catch(() => 0)) > 0) {
          await firstLink.click({ timeout: 5000 }).catch(() => undefined);
          await page.waitForTimeout(2500);
        }
      }
    }

    let savedCenterParam: string | null = null;
    try {
      const parsed = new URL(page.url());
      savedCenterParam = parsed.searchParams.get('c');
    } catch {
      savedCenterParam = null;
    }

    if (savedCenterParam) {
      this.addLog(
        'success',
        `Đã định tâm bản đồ quanh tòa nhà (tọa độ c=${savedCenterParam}).`,
      );
    } else {
      this.addLog(
        'warn',
        'Không lấy được tham số ?c= rõ ràng từ URL, sẽ tìm trực tiếp từ khung hiện tại của bản đồ.',
      );
    }

    for (let catIdx = 0; catIdx < tasks.length; catIdx++) {
      if (this.stopRequested) break;

      const task = tasks[catIdx];
      this.currentJob.currentCategoryIndex = catIdx + 1;
      this.currentJob.currentCategoryLabel = `${task.groupVi} (${task.ko})`;
      this.currentJob.step = `Danh mục ${catIdx + 1}/${tasks.length}: Đang tìm "${task.ko}" (${task.groupVi}) quanh tòa nhà...`;
      this.emitJobStatus();
      this.addLog(
        'info',
        `--- Bắt đầu danh mục ${catIdx + 1}/${tasks.length}: ${task.groupVi} (${task.ko}) ---`,
      );

      const categoryUrl = savedCenterParam
        ? `https://map.naver.com/p/search/${encodeURIComponent(task.ko)}?c=${encodeURIComponent(savedCenterParam)}`
        : `https://map.naver.com/p/search/${encodeURIComponent(task.ko)}`;

      await page.goto(categoryUrl, {
        waitUntil: 'domcontentloaded',
        timeout: 30000,
      });
      await page.waitForTimeout(2800);

      // Nếu xuất hiện nút "현 지도에서 검색" (Tìm trong bản đồ hiện tại), bấm để khóa chặt quanh tòa nhà
      await this.clickSearchInCurrentMapIfVisible(page);

      if (this.stopRequested) break;

      await this.scrapeCurrentSearchIframe(page, task, {
        maxPlacesPerCategory,
        maxPhotosPerPlace,
        preferOfficialPhotos,
      });
    }
  }

  private async executeCurrentViewMode(
    page: Page,
    params: {
      maxPlacesPerCategory: number;
      maxPhotosPerPlace: number;
      preferOfficialPhotos: boolean;
    },
  ) {
    const rawSearchVal = await page
      .evaluate(() => {
        const input = document.querySelector(
          'input.input_search, input[placeholder*="검색"], input[type="text"]',
        ) as HTMLInputElement | null;
        return input?.value?.trim() || '';
      })
      .catch(() => '');

    const label = rawSearchVal || 'Current_Map_View';
    const labelEn = (await this.translateText(label, 'en')) || label;
    this.currentJob.buildingQuery = label;
    this.currentJob.buildingNameEn = labelEn;
    this.currentJob.outputPath = this.prepareJobOutputFolder(labelEn);
    this.currentJob.totalCategories = 1;
    this.currentJob.currentCategoryIndex = 1;
    this.currentJob.currentCategoryLabel = `Danh sách hiện tại (${label})`;
    this.currentJob.step =
      'Đang đọc danh sách địa điểm đang mở sẵn trên Chrome 9222...';
    this.emitJobStatus();

    this.addLog(
      'info',
      `Chế độ 2: Quét trực tiếp danh sách đang mở trên Naver Map ("${label}") -> Lưu tại ${this.currentJob.outputPath}`,
    );

    const task: CategorySearchTask = {
      key: 'current_view',
      ko: rawSearchVal || '현재 지도',
      groupEn: 'Current_View',
      groupVi: 'Danh sách hiện tại',
    };

    await this.scrapeCurrentSearchIframe(page, task, params);
  }

  private async clickSearchInCurrentMapIfVisible(page: Page) {
    try {
      const pageBtn = page
        .locator('button, a')
        .filter({ hasText: '현 지도에서 검색' })
        .first();
      if (
        (await pageBtn.count().catch(() => 0)) > 0 &&
        (await pageBtn.isVisible().catch(() => false))
      ) {
        await pageBtn.click({ timeout: 3000 }).catch(() => undefined);
        this.addLog('info', 'Đã bấm "현 지도에서 검색" để lọc đúng vùng bản đồ quanh tòa nhà.');
        await page.waitForTimeout(1800);
        return;
      }

      const searchFrame = await this.waitForIframe(page, 'iframe#searchIframe', 3000);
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
          this.addLog('info', 'Đã bấm "현 지도에서 검색" trong danh sách.');
          await page.waitForTimeout(1800);
        }
      }
    } catch {
      // ignore if button not present
    }
  }

  private async waitForIframe(
    page: Page,
    selector: string,
    timeoutMs = 9000,
  ): Promise<Frame | null> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (this.stopRequested) return null;
      try {
        const el = await page.$(selector);
        if (el) {
          const frame = await el.contentFrame();
          if (frame) {
            const hasBody = await frame
              .evaluate(() => Boolean(document.body))
              .catch(() => false);
            if (hasBody) return frame;
          }
        }
      } catch {
        // retry
      }
      await page.waitForTimeout(300);
    }
    return null;
  }

  private async scrapeCurrentSearchIframe(
    page: Page,
    task: CategorySearchTask,
    params: {
      maxPlacesPerCategory: number;
      maxPhotosPerPlace: number;
      preferOfficialPhotos: boolean;
    },
  ) {
    const searchFrame = await this.waitForIframe(
      page,
      'iframe#searchIframe',
      10000,
    );
    if (!searchFrame) {
      this.addLog(
        'warn',
        `Không tìm thấy danh sách kết quả (#searchIframe) cho nhóm "${task.groupVi}". Bỏ qua nhóm này.`,
      );
      return;
    }

    // Cuộn danh sách #_pcmap_list_scroll_container để lazy-load đủ maxPlacesPerCategory
    let prevCount = 0;
    for (let step = 0; step < 8; step++) {
      if (this.stopRequested) break;
      const count = await searchFrame
        .evaluate(() => {
          const container =
            document.getElementById('_pcmap_list_scroll_container') ||
            Array.from(document.querySelectorAll('div')).find(
              (d) => d.scrollHeight > d.clientHeight + 100 && d.clientHeight > 250,
            ) ||
            document.scrollingElement ||
            document.body;

          if (container) {
            container.scrollTop += 800;
          }

          const rows = Array.from(document.querySelectorAll('li')).filter((li) =>
            Boolean(li.querySelector('a.place_bluelink, .place_bluelink')),
          );
          return rows.length;
        })
        .catch(() => 0);

      if (count >= params.maxPlacesPerCategory) break;
      if (step > 2 && count === prevCount) break;
      prevCount = count;
      await page.waitForTimeout(550);
    }

    // Scroll lại lên đầu để click tuần tự không sót
    await searchFrame
      .evaluate(() => {
        const container =
          document.getElementById('_pcmap_list_scroll_container') ||
          document.scrollingElement;
        if (container) container.scrollTop = 0;
      })
      .catch(() => undefined);

    const items: SearchListItem[] = await searchFrame
      .evaluate((limit: number) => {
        const rows = Array.from(document.querySelectorAll('li')).filter((li) =>
          Boolean(li.querySelector('a.place_bluelink, .place_bluelink')),
        );

        const extracted: Array<{
          index: number;
          nameKo: string;
          categoryKo: string;
          rating?: string;
          reviewCount?: string;
        }> = [];

        for (let i = 0; i < rows.length && extracted.length < limit; i++) {
          const li = rows[i];
          const link = li.querySelector(
            'a.place_bluelink, .place_bluelink',
          ) as HTMLElement | null;
          if (!link) continue;

          // Tên quán thường ở span đầu tiên bên trong .place_bluelink hoặc text của link loại bỏ tag phụ
          const titleSpan =
            link.querySelector('span.TYaxT, span.place_bluelink_name, span') ||
            link;
          const nameKo = (titleSpan.textContent || link.textContent || '')
            .replace(/\s+/g, ' ')
            .trim();
          if (!nameKo) continue;

          const catEl = li.querySelector(
            'span.KCMnt, span.YzBgS, span.category, [class*="category"]',
          );
          const categoryKo = (catEl?.textContent || '').replace(/\s+/g, ' ').trim();

          const fullText = (li.textContent || '').replace(/\s+/g, ' ');
          const starMatch = fullText.match(/별점\s*([0-9]+\.?[0-9]*)/) ||
            fullText.match(/\b([3-5]\.[0-9]{1,2})\b/);
          const reviewMatch = fullText.match(/(?:방문자|블로그)\s*리뷰\s*([0-9,]+)/);

          extracted.push({
            index: i,
            nameKo,
            categoryKo,
            rating: starMatch?.[1],
            reviewCount: reviewMatch?.[1],
          });
        }
        return extracted;
      }, params.maxPlacesPerCategory)
      .catch(() => []);

    if (items.length === 0) {
      this.addLog(
        'warn',
        `Không tìm thấy địa điểm nào trong nhóm "${task.groupVi}".`,
      );
      return;
    }

    this.currentJob.currentPlaceTotal = items.length;
    this.addLog(
      'info',
      `Tìm thấy ${items.length} địa điểm cho nhóm "${task.groupVi}". Bắt đầu bóc ảnh từng địa điểm...`,
    );

    const placeRowsLocator = searchFrame
      .locator('li')
      .filter({ has: searchFrame.locator('a.place_bluelink, .place_bluelink') });

    let lastPlaceId = this.extractPlaceIdFromUrl(page.url()) || '';

    for (let i = 0; i < items.length; i++) {
      if (this.stopRequested) break;

      const listItem = items[i];
      this.currentJob.currentPlaceIndex = i + 1;
      this.currentJob.step = `(${task.groupVi}) Đang mở địa điểm ${i + 1}/${items.length}: ${listItem.nameKo}`;
      this.emitJobStatus();

      try {
        const targetRow = placeRowsLocator.nth(listItem.index);
        const clickEl = targetRow
          .locator('a.place_bluelink, .place_bluelink')
          .first();

        if ((await clickEl.count().catch(() => 0)) === 0) {
          this.addLog('warn', `Bỏ qua "${listItem.nameKo}" (không tìm thấy link click).`);
          continue;
        }

        await clickEl.scrollIntoViewIfNeeded().catch(() => undefined);
        await clickEl.click({ timeout: 6000 });

        const { placeId, entryFrame } = await this.waitForEntryIframeChange(
          page,
          lastPlaceId,
          8500,
        );
        if (placeId) {
          lastPlaceId = placeId;
        }

        if (!entryFrame) {
          this.addLog(
            'warn',
            `Không mở được khung chi tiết (#entryIframe) cho "${listItem.nameKo}". Bỏ qua.`,
          );
          continue;
        }

        const placeResult = await this.extractAndDownloadPlace(
          page,
          entryFrame,
          task,
          listItem,
          i,
          placeId || `idx_${Date.now()}_${i}`,
          params.maxPhotosPerPlace,
          params.preferOfficialPhotos,
        );

        if (placeResult) {
          this.currentJob.places.push(placeResult);
          this.currentJob.totalPlacesFound = this.currentJob.places.length;
          this.currentJob.totalPhotosSaved = this.currentJob.places.reduce(
            (sum, p) => sum + p.photos.length,
            0,
          );
          this.writeSummaryJson(this.currentJob);
          this.gateway.emitPlace(placeResult);
          this.emitJobStatus();
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        this.addLog('warn', `Lỗi khi xử lý "${listItem.nameKo}": ${msg}`);
      }
    }
  }

  private extractPlaceIdFromUrl(url: string): string | null {
    const match = (url || '').match(/\/place\/(\d+)/i);
    return match ? match[1] : null;
  }

  private async waitForEntryIframeChange(
    page: Page,
    prevPlaceId: string,
    timeoutMs: number,
  ): Promise<{ placeId: string | null; entryFrame: Frame | null }> {
    const deadline = Date.now() + timeoutMs;
    let detectedId: string | null = null;

    while (Date.now() < deadline) {
      if (this.stopRequested) return { placeId: detectedId, entryFrame: null };

      const pagePlaceId = this.extractPlaceIdFromUrl(page.url());
      const iframeSrc = await page
        .evaluate(() => {
          const el = document.querySelector('iframe#entryIframe') as HTMLIFrameElement | null;
          return el ? el.getAttribute('src') || el.src || '' : '';
        })
        .catch(() => '');

      const iframePlaceId = this.extractPlaceIdFromUrl(iframeSrc);
      const currentId = iframePlaceId || pagePlaceId;

      if (currentId && currentId !== prevPlaceId) {
        detectedId = currentId;
        const entryFrame = await this.waitForIframe(page, 'iframe#entryIframe', 3500);
        if (entryFrame) {
          await page.waitForTimeout(700);
          return { placeId: detectedId, entryFrame };
        }
      }
      await page.waitForTimeout(250);
    }

    // Fallback nếu cùng placeId hoặc không đổi URL nhưng iframe#entryIframe đã render
    const fallbackFrame = await this.waitForIframe(page, 'iframe#entryIframe', 2500);
    return { placeId: detectedId || prevPlaceId || null, entryFrame: fallbackFrame };
  }

  private async extractAndDownloadPlace(
    page: Page,
    entryFrame: Frame,
    task: CategorySearchTask,
    listItem: SearchListItem,
    indexInCategory: number,
    placeId: string,
    maxPhotosPerPlace: number,
    preferOfficialPhotos: boolean,
  ): Promise<NaverMapPlace | null> {
    // 1. Đọc metadata chi tiết trong #entryIframe (#_title)
    const detailMeta = await entryFrame
      .evaluate(() => {
        const titleRoot = document.getElementById('_title');
        let nameKo = '';
        let categoryKo = '';

        if (titleRoot) {
          const spans = Array.from(titleRoot.querySelectorAll('span')).map((s) =>
            (s.textContent || '').replace(/\s+/g, ' ').trim(),
          );
          if (spans[0]) nameKo = spans[0];
          if (spans[1]) categoryKo = spans[1];
        }

        if (!nameKo) {
          const h1 = document.querySelector('h1, [role="heading"]');
          nameKo = (h1?.textContent || '').replace(/\s+/g, ' ').trim();
        }

        const addrEl = document.querySelector(
          'span.LDgIH, span[class*="address"], [data-nclicks-area-code="adr"]',
        );
        const addressKo = (addrEl?.textContent || '').replace(/\s+/g, ' ').trim();

        const ratingEl = document.querySelector(
          'span.PXMot.LXIwF, span.PXMot em, [class*="star"] em',
        );
        const ratingText = (ratingEl?.textContent || '').replace(/[^0-9.]/g, '');

        return {
          nameKo,
          categoryKo,
          addressKo,
          rating: ratingText || undefined,
        };
      })
      .catch(() => ({
        nameKo: '',
        categoryKo: '',
        addressKo: '',
        rating: undefined,
      }));

    const nameKo = detailMeta.nameKo || listItem.nameKo;
    const categoryKo = detailMeta.categoryKo || listItem.categoryKo || task.ko;
    const rating = detailMeta.rating || listItem.rating;

    // 2. Dịch tên quán & danh mục sang Tiếng Anh + Tiếng Việt
    const [nameEnRaw, catTranslated] = await Promise.all([
      this.translateText(nameKo, 'en'),
      this.translateCategory(categoryKo),
    ]);
    const nameEn = (nameEnRaw || nameKo).trim();
    const safeNameEn = this.toSafeAsciiName(nameEn, `Place_${placeId}`);

    this.addLog(
      'info',
      `[${indexInCategory + 1}] "${nameKo}" -> "${nameEn}" (${catTranslated.categoryVi})`,
    );

    // 3. Chuyển sang tab Hình ảnh (사진) trong #entryIframe
    await this.switchToPhotoTab(entryFrame, page);

    // 4. Thu thập danh sách URL ảnh ứng viên
    const candidates = await this.collectPhotoCandidates(
      entryFrame,
      page,
      maxPhotosPerPlace,
      preferOfficialPhotos,
    );

    const naverUrl = /^\d+$/.test(placeId)
      ? `https://map.naver.com/p/entry/place/${placeId}`
      : page.url();

    const placeFolderName = `${String(indexInCategory + 1).padStart(2, '0')}_${safeNameEn}`;
    const placeFolderPath = path.join(
      this.currentJob.outputPath,
      task.groupEn,
      placeFolderName,
    );
    fs.mkdirSync(placeFolderPath, { recursive: true });

    // 5. Tải ảnh độ phân giải cao + kiểm tra kích thước (>= 300x200) + lọc trùng dHash + chuẩn hóa .jpg
    const savedPhotos: NaverMapPhoto[] = [];
    const savedDHashes: bigint[] = [];

    for (const candidate of candidates) {
      if (this.stopRequested) break;
      if (savedPhotos.length >= maxPhotosPerPlace) break;

      const downloaded = await this.downloadImageBufferWithFallback(
        candidate.originalUrl,
        candidate.rawUrl,
      );
      if (!downloaded) continue;

      try {
        const meta = await sharp(downloaded.buffer).metadata();
        const width = meta.width || 0;
        const height = meta.height || 0;

        // Lọc bỏ ảnh rác / icon quá nhỏ (< 300x200)
        if (width < 300 || height < 200) {
          continue;
        }

        const hash = await this.computeDHash(downloaded.buffer);
        if (preferOfficialPhotos && this.isVisualDuplicate(hash, savedDHashes)) {
          continue;
        }

        const photoIndex = savedPhotos.length + 1;
        const fileName = `${safeNameEn}_${String(photoIndex).padStart(2, '0')}.jpg`;
        const filePath = path.join(placeFolderPath, fileName);

        const outputBuffer = await sharp(downloaded.buffer)
          .rotate()
          .flatten({ background: '#ffffff' })
          .jpeg({ quality: 92, mozjpeg: true })
          .toBuffer();

        fs.writeFileSync(filePath, outputBuffer);
        savedDHashes.push(hash);

        const relFromNaverRoot = path.relative(this.naverOutputRoot, filePath);
        const segments = relFromNaverRoot
          .split(path.sep)
          .filter(Boolean)
          .map((seg) => encodeURIComponent(seg));
        const localUrl = `/downloads/naver-map/${segments.join('/')}`;

        savedPhotos.push({
          photoId: `${placeId}_${photoIndex}_${Date.now()}`,
          index: photoIndex,
          fileName,
          relativePath: relFromNaverRoot.replace(/\\/g, '/'),
          filePath,
          localUrl,
          originalUrl: candidate.originalUrl,
          resolvedUrl: downloaded.resolvedUrl,
          width,
          height,
          sizeBytes: outputBuffer.length,
          isOfficial: candidate.isOfficial,
        });
      } catch {
        // Ảnh hỏng hoặc không decode được -> bỏ qua
      }
    }

    this.addLog(
      savedPhotos.length > 0 ? 'success' : 'warn',
      `   ↳ Đã lưu ${savedPhotos.length} ảnh .jpg chuẩn cho "${nameEn}"`,
    );

    return {
      placeId,
      indexInCategory: indexInCategory + 1,
      categoryKey: task.key,
      categoryGroupEn: task.groupEn,
      categoryGroupVi: task.groupVi,
      nameKo,
      nameEn,
      safeNameEn,
      categoryKo,
      categoryEn: catTranslated.categoryEn,
      categoryVi: catTranslated.categoryVi,
      rating,
      reviewCount: listItem.reviewCount,
      addressKo: detailMeta.addressKo || undefined,
      naverUrl,
      folderPath: placeFolderPath,
      photos: savedPhotos,
    };
  }

  private async switchToPhotoTab(entryFrame: Frame, page: Page) {
    const selectors = [
      entryFrame.locator('a[href*="/photo"]').first(),
      entryFrame.locator('[role="tab"], a').filter({ hasText: /^사진$/ }).first(),
      entryFrame.locator('[role="tab"], a').filter({ hasText: '사진' }).first(),
    ];

    for (const loc of selectors) {
      try {
        if ((await loc.count().catch(() => 0)) > 0) {
          await loc.click({ timeout: 4000 });
          await page.waitForTimeout(1600);
          return;
        }
      } catch {
        // try next selector
      }
    }
  }

  private async collectPhotoCandidates(
    entryFrame: Frame,
    page: Page,
    maxPhotosPerPlace: number,
    preferOfficialPhotos: boolean,
  ): Promise<CandidateImage[]> {
    const collected: CandidateImage[] = [];
    const seenOriginal = new Set<string>();

    const appendFromFrame = async (markedOfficial: boolean, scrolls = 3) => {
      for (let s = 0; s < scrolls; s++) {
        if (this.stopRequested) break;
        await entryFrame
          .evaluate(() => {
            window.scrollBy(0, 900);
          })
          .catch(() => undefined);
        await page.waitForTimeout(450);
      }

      const rawUrls: string[] = await entryFrame
        .evaluate(() => {
          const urls: string[] = [];
          const junkRegex =
            /(icon|logo|marker|sprite|badge|emoji|profile|avatar|static\.naver\.net\/maps|data:image|\.svg|\.gif|placeholder|btn_|ic_)/i;

          const imgs = Array.from(document.querySelectorAll('img'));
          for (const img of imgs) {
            const rect = img.getBoundingClientRect();
            // Bỏ qua các thumbnail/icon hiển thị quá nhỏ nếu đã render có kích thước
            if (rect.width > 0 && rect.height > 0 && (rect.width < 60 || rect.height < 60)) {
              continue;
            }
            const src =
              img.getAttribute('src') ||
              img.getAttribute('data-src') ||
              img.getAttribute('data-lazy-src') ||
              '';
            if (!src || junkRegex.test(src)) continue;
            if (/^https?:\/\//i.test(src)) {
              urls.push(src);
            }
          }

          // Một số ô ảnh dùng background-image
          const bgNodes = Array.from(
            document.querySelectorAll('[style*="background-image"]'),
          );
          for (const el of bgNodes) {
            const rect = el.getBoundingClientRect();
            if (rect.width > 0 && rect.height > 0 && (rect.width < 60 || rect.height < 60)) {
              continue;
            }
            const style = (el as HTMLElement).style?.backgroundImage || '';
            const match = style.match(/url\(["']?(https?:\/\/[^"')]+)["']?\)/i);
            if (match?.[1] && !junkRegex.test(match[1])) {
              urls.push(match[1]);
            }
          }
          return urls;
        })
        .catch(() => []);

      for (const rawUrl of rawUrls) {
        const originalUrl = this.unwrapNaverImageUrl(rawUrl);
        if (!originalUrl) continue;
        const normKey = originalUrl.split('#')[0];
        if (seenOriginal.has(normKey)) continue;
        seenOriginal.add(normKey);

        const isOfficial =
          markedOfficial ||
          /(ldb-phinf|naverbooking|place-phinf)/i.test(originalUrl);
        collected.push({ rawUrl, originalUrl, isOfficial });
      }
    };

    if (preferOfficialPhotos) {
      // Thử chip "업체" (ảnh chính thức từ chủ quán)
      const clickedOfficial = await this.clickChipIfPresent(
        entryFrame,
        page,
        /^업체$/,
      );
      if (clickedOfficial) {
        await appendFromFrame(true, 3);
      }

      // Nếu chưa dư dả, thử chip "내부" (không gian nội thất)
      if (collected.length < maxPhotosPerPlace * 2) {
        const clickedInterior = await this.clickChipIfPresent(
          entryFrame,
          page,
          /^내부$/,
        );
        if (clickedInterior) {
          await appendFromFrame(true, 3);
        }
      }

      // Quay về tab mặc định "전체" nếu cần thêm ảnh dự phòng
      if (collected.length < maxPhotosPerPlace * 2) {
        await this.clickChipIfPresent(entryFrame, page, /^전체$/);
        await appendFromFrame(false, 4);
      }
    } else {
      await appendFromFrame(false, 5);
    }

    if (preferOfficialPhotos) {
      collected.sort((a, b) => Number(b.isOfficial) - Number(a.isOfficial));
    }

    return collected;
  }

  private async clickChipIfPresent(
    entryFrame: Frame,
    page: Page,
    pattern: RegExp,
  ): Promise<boolean> {
    try {
      const chip = entryFrame
        .locator('a, button, [role="tab"]')
        .filter({ hasText: pattern })
        .first();
      if (
        (await chip.count().catch(() => 0)) > 0 &&
        (await chip.isVisible().catch(() => false))
      ) {
        await chip.click({ timeout: 3000 }).catch(() => undefined);
        await page.waitForTimeout(950);
        return true;
      }
    } catch {
      // chip not available
    }
    return false;
  }

  private unwrapNaverImageUrl(rawUrl: string): string {
    try {
      const parsed = new URL(rawUrl);
      if (
        parsed.hostname.includes('search.pstatic.net') &&
        parsed.searchParams.has('src')
      ) {
        const inner = parsed.searchParams.get('src') || '';
        if (inner && /^https?:\/\//i.test(inner)) {
          return inner;
        }
      }
      return rawUrl;
    } catch {
      return rawUrl;
    }
  }

  private async downloadImageBufferWithFallback(
    originalUrl: string,
    rawUrl: string,
  ): Promise<{ buffer: Buffer; resolvedUrl: string } | null> {
    const reqHeaders = {
      Referer: 'https://pcmap.place.naver.com/',
      'User-Agent': CHROME_UA,
      Accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
    };

    const candidates = [
      originalUrl,
      `https://search.pstatic.net/common/?autoRotate=true&quality=95&type=w1500&src=${encodeURIComponent(originalUrl)}`,
    ];
    if (rawUrl && rawUrl !== originalUrl) {
      candidates.push(rawUrl);
    }

    for (const targetUrl of candidates) {
      try {
        const resp = await axios.get<ArrayBuffer>(targetUrl, {
          responseType: 'arraybuffer',
          timeout: 12000,
          headers: reqHeaders,
          maxRedirects: 5,
        });
        const contentType = String(resp.headers['content-type'] || '').toLowerCase();
        if (contentType && !contentType.includes('image') && !contentType.includes('octet-stream')) {
          continue;
        }
        const buf = Buffer.from(resp.data);
        if (buf.length < 4096) continue;
        return { buffer: buf, resolvedUrl: targetUrl };
      } catch {
        // try next fallback URL
      }
    }
    return null;
  }

  private async computeDHash(buffer: Buffer): Promise<bigint> {
    const { data } = await sharp(buffer)
      .rotate()
      .greyscale()
      .resize(9, 8, { fit: 'fill' })
      .raw()
      .toBuffer({ resolveWithObject: true });

    let hash = 0n;
    let bitIndex = 0n;
    for (let y = 0; y < 8; y++) {
      for (let x = 0; x < 8; x++) {
        const left = data[y * 9 + x];
        const right = data[y * 9 + x + 1];
        if (left > right) {
          hash |= 1n << bitIndex;
        }
        bitIndex += 1n;
      }
    }
    return hash;
  }

  private hammingDistance64(a: bigint, b: bigint): number {
    let x = a ^ b;
    let count = 0;
    while (x > 0n) {
      x &= x - 1n;
      count += 1;
    }
    return count;
  }

  private isVisualDuplicate(hash: bigint, existingHashes: bigint[]): boolean {
    for (const other of existingHashes) {
      if (this.hammingDistance64(hash, other) <= 6) {
        return true;
      }
    }
    return false;
  }

  private writeSummaryJson(job: NaverMapJobState) {
    if (!job.outputPath) return;
    try {
      const summaryPath = path.join(job.outputPath, 'places_summary.json');
      const payload = {
        jobId: job.jobId,
        mode: job.mode,
        buildingQuery: job.buildingQuery,
        buildingNameEn: job.buildingNameEn,
        totalPlacesFound: job.totalPlacesFound,
        totalPhotosSaved: job.totalPhotosSaved,
        updatedAt: new Date().toISOString(),
        places: job.places.map((p) => ({
          placeId: p.placeId,
          indexInCategory: p.indexInCategory,
          categoryKey: p.categoryKey,
          categoryGroupEn: p.categoryGroupEn,
          categoryGroupVi: p.categoryGroupVi,
          nameKo: p.nameKo,
          nameEn: p.nameEn,
          safeNameEn: p.safeNameEn,
          categoryKo: p.categoryKo,
          categoryEn: p.categoryEn,
          categoryVi: p.categoryVi,
          rating: p.rating,
          reviewCount: p.reviewCount,
          addressKo: p.addressKo,
          naverUrl: p.naverUrl,
          photos: p.photos.map((ph) => ({
            photoId: ph.photoId,
            index: ph.index,
            fileName: ph.fileName,
            relativePath: ph.relativePath,
            localUrl: ph.localUrl,
            originalUrl: ph.originalUrl,
            width: ph.width,
            height: ph.height,
            sizeBytes: ph.sizeBytes,
            isOfficial: ph.isOfficial,
          })),
        })),
      };
      fs.writeFileSync(summaryPath, JSON.stringify(payload, null, 2), 'utf-8');
    } catch {
      // ignore summary write error
    }
  }
}
