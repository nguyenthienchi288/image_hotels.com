import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import axios from 'axios';
import { spawn } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { Browser, Frame, Page, Response as PwResponse } from 'playwright-core';
import sharp from 'sharp';
import { ActivityLogService } from '../activity-log/activity-log.service';
import { AiHubService } from '../ai-hub/ai-hub.service';
import {
  GeminiClientService,
  GeminiProviderType,
} from '../image-tools/gemini-client.service';
import { KeepAwakeJigglerService } from '../overnight-mode/keep-awake-jiggler.service';
import { OvernightModeService } from '../overnight-mode/overnight-mode.service';
import { Chrome9222ManagerService } from '../common/chrome-9222-manager.service';
import {
  CHROME_CACHE_CAP_ARGS,
  resolveAppProfileDir,
} from '../common/chrome-profile.util';
import { resolveWorkspaceOutputDir } from '../common/workspace-paths.util';
import { GoogleMapsNearbyService } from './google-maps-nearby.service';
import { AsyncJobService } from '../queue/async-job.service';
import { FailureTraceRecorderService } from '../automation-core/failure-trace-recorder.service';
import { NaverMapGateway } from './naver-map.gateway';
import { NaverPlaceScannerSubservice } from './subservices/naver-place-scanner.subservice';
import {
  BuildingAnchorCandidate,
  CandidateImage,
  CategorySearchTask,
  InterceptedPlaceData,
  KO_CATEGORY_DICT,
  NaverHostCallbacks,
  PRESET_CATEGORY_MAP,
  Phase1PlaceCandidate,
} from './subservices/naver-subservice.types';
import { VenueWideFilterSubservice } from './subservices/venue-wide-filter.subservice';
import {
  AddCustomPinterestPlaceDto,
  AddPinterestPhotosToPlaceDto,
  FinalizeNaverMapCopiedFile,
  FinalizeNaverMapDto,
  FinalizeNaverMapResult,
  NaverMapBuildingOrigin,
  NaverMapCategoryKey,
  NaverMapCdpStatus,
  NaverMapCdpTab,
  NaverMapJobState,
  NaverMapLogEntry,
  NaverMapPhoto,
  NaverMapPlace,
  NaverMapPresetCategory,
  NearbyMapProvider,
  RestoreNaverMapSelectionDto,
  RestorePlacePhotosDto,
  StartNaverMapDto,
} from './naver-map.types';
import {
  PinterestSearchService,
  WideShotEvaluationCandidate,
} from './pinterest-search.service';
import {
  buildNaverPlaceUrl,
  buildNaverWalkDirectionsUrl,
  computeDistanceMetrics,
  extractZoomFromNaverUrl,
  normalizeKoreaCoords,
  parseNaverInput,
  sanitizeExportFileBaseName,
  sanitizeExportFolderName,
  toSafeAsciiName,
  unwrapNaverImageUrl,
} from './naver-map.utils';

const CHROME_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const JUNK_IMAGE_REGEX =
  /(icon|logo|marker|sprite|badge|emoji|profile|avatar|static\.naver\.net\/maps|data:image|\.svg|\.gif|placeholder|btn_|ic_)/i;

const EMPTY_JOB = (): NaverMapJobState => ({
  jobId: '',
  mapProvider: 'naver',
  status: 'idle',
  mode: 'building_around',
  buildingQuery: '',
  parsedInputKeyword: '',
  buildingNameEn: '',
  outputPath: '',
  step: 'Sẵn sàng quét xung quanh (Google Maps & Naver Map)',
  currentCategoryLabel: '',
  currentCategoryIndex: 0,
  totalCategories: 0,
  currentPlaceIndex: 0,
  currentPlaceTotal: 0,
  totalPlacesFound: 0,
  totalPhotosSaved: 0,
  pinterestPhotosCount: 0,
  naverPhotosCount: 0,
  googlePhotosCount: 0,
  filteredOutCloseupCount: 0,
  places: [],
  logs: [],
  startedAt: 0,
  lastUpdatedAt: Date.now(),
});

@Injectable()
export class NaverMapService {
  private readonly logger = new Logger(NaverMapService.name);
  get downloadsRoot(): string {
    return resolveWorkspaceOutputDir(false);
  }
  get naverOutputRoot(): string {
    return path.resolve(this.downloadsRoot, 'naver-map');
  }
  private readonly workingProfileDir = resolveAppProfileDir(
    'google-flow-chrome-profile',
  );
  private get translationCachePath(): string {
    return path.resolve(
      this.downloadsRoot,
      'naver-map-translation-cache.json',
    );
  }
  private get latestSessionPath(): string {
    return path.resolve(this.naverOutputRoot, 'latest-session.json');
  }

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

  private seenPlaceIds = new Set<string>();
  private buildingOrigin: NaverMapBuildingOrigin | null = null;

  private interceptedPlaces = new Map<string, InterceptedPlaceData>();
  private allSearchOrder: string[] = [];
  private allSearchBuildingAnchor: BuildingAnchorCandidate | null = null;
  private activePlaceIdForIntercept: string | null = null;
  private activePlaceInterceptedPhotos: string[] = [];

  constructor(
    private readonly gateway: NaverMapGateway,
    private readonly pinterestSearch: PinterestSearchService,
    private readonly googleMapsNearby: GoogleMapsNearbyService,
    private readonly chrome9222: Chrome9222ManagerService,
    private readonly placeScanner: NaverPlaceScannerSubservice,
    private readonly venueFilter: VenueWideFilterSubservice,
    @Optional() private readonly activityLog?: ActivityLogService,
    @Optional() private readonly aiHub?: AiHubService,
    @Optional() private readonly overnightMode?: OvernightModeService,
    @Optional() private readonly keepAwake?: KeepAwakeJigglerService,
    @Optional() private readonly asyncJob?: AsyncJobService,
    @Optional() private readonly traceRecorder?: FailureTraceRecorderService,
  ) {
    fs.mkdirSync(this.naverOutputRoot, { recursive: true });
    this.loadTranslationCache();
    this.restoreLatestSession();
    this.gateway.registerStateProvider(() => this.getSession());
  }

  private createNaverHost(): NaverHostCallbacks {
    return {
      addLog: (level, message) => this.addLog(level, message),
      isStopRequested: () => this.stopRequested,
      getBuildingOrigin: () => this.buildingOrigin,
      getActivePlaceInterceptedPhotos: () => this.activePlaceInterceptedPhotos,
    };
  }

  getSession() {
    if (!this.currentJob.jobId) {
      this.restoreLatestSession();
    }
    return {
      job: this.currentJob,
      cdp: this.cdpState,
    };
  }

  getJobById(jobId?: string): NaverMapJobState | undefined {
    if (!jobId) return this.currentJob;
    return (
      this.jobs.get(jobId) ||
      (this.currentJob.jobId === jobId ? this.currentJob : undefined)
    );
  }

  resolveSafeImagePath(relPath: string): string {
    const cleanRel = (relPath || '').replace(/^\/+/, '');
    if (!cleanRel) {
      throw new BadRequestException('Thiếu đường dẫn ảnh.');
    }
    const normalized = path.resolve(this.naverOutputRoot, cleanRel);
    if (!normalized.startsWith(this.naverOutputRoot + path.sep)) {
      throw new BadRequestException('Đường dẫn ảnh không hợp lệ.');
    }
    if (!fs.existsSync(normalized)) {
      throw new NotFoundException('Không tìm thấy file ảnh trên ổ đĩa.');
    }
    return normalized;
  }

  clearSession(): NaverMapJobState {
    if (this.isRunning) {
      throw new BadRequestException(
        'Đang chạy tiến trình quét, vui lòng bấm Dừng trước khi xóa phiên.',
      );
    }
    this.currentJob = EMPTY_JOB();
    this.buildingOrigin = null;
    try {
      if (fs.existsSync(this.latestSessionPath)) {
        fs.unlinkSync(this.latestSessionPath);
      }
    } catch {
      // ignore
    }
    this.emitJobStatus();
    return this.currentJob;
  }

  private normalizeCdpUrl(raw?: string): string {
    return this.chrome9222.resolveEffectiveCdpUrl(raw);
  }

  private formatTime(): string {
    return new Date().toLocaleTimeString('vi-VN', { hour12: false });
  }

  private addLog(level: NaverMapLogEntry['level'], message: string) {
    const entry: NaverMapLogEntry = {
      timestamp: this.formatTime(),
      level,
      message,
    };
    this.currentJob.logs.push(entry);
    if (this.currentJob.logs.length > 600) {
      this.currentJob.logs.shift();
    }
    this.currentJob.lastUpdatedAt = Date.now();
    this.gateway.emitLog(entry);
    this.logger.log(`[${level}] ${message}`);
  }

  private emitJobStatus() {
    this.currentJob.lastUpdatedAt = Date.now();
    this.gateway.emitStatus({ ...this.currentJob });
  }

  private buildPreviewUrl(relPath: string): string {
    const unixRel = relPath.replace(/\\/g, '/');
    return `/api/naver-map/image?path=${encodeURIComponent(unixRel)}&t=${Date.now()}`;
  }

  private buildStaticLocalUrl(relPath: string): string {
    const segments = relPath
      .replace(/\\/g, '/')
      .split('/')
      .filter(Boolean)
      .map((s) => encodeURIComponent(s));
    return `/downloads/naver-map/${segments.join('/')}`;
  }

  // ==================== SESSION PERSISTENCE ====================

  private persistLatestSession() {
    if (!this.currentJob.jobId) return;
    try {
      fs.mkdirSync(this.naverOutputRoot, { recursive: true });
      fs.writeFileSync(
        this.latestSessionPath,
        JSON.stringify(this.currentJob, null, 2),
        'utf-8',
      );
    } catch {
      // ignore
    }
  }

  private restoreLatestSession() {
    try {
      if (!fs.existsSync(this.latestSessionPath)) return;
      const raw = fs.readFileSync(this.latestSessionPath, 'utf-8');
      const parsed = JSON.parse(raw) as NaverMapJobState;
      if (!parsed || !parsed.jobId) return;

      if (parsed.status === 'running') {
        parsed.status = 'stopped';
        parsed.step = 'Phiên trước đã dừng do khởi động lại máy chủ.';
      }

      parsed.places = (parsed.places || []).map((place) => ({
        ...place,
        selected: place.selected !== false,
        photos: (place.photos || [])
          .filter((ph) => ph.filePath && fs.existsSync(ph.filePath))
          .map((ph) => ({
            ...ph,
            sizeKB: ph.sizeKB || Math.round((ph.sizeBytes || 0) / 1024),
            previewUrl: ph.previewUrl || this.buildPreviewUrl(ph.relativePath),
          })),
      }));
      parsed.totalPlacesFound = parsed.places.length;
      parsed.totalPhotosSaved = parsed.places.reduce(
        (sum, p) => sum + p.photos.length,
        0,
      );

      this.currentJob = parsed;
      this.buildingOrigin = parsed.buildingOrigin || null;
      this.jobs.set(parsed.jobId, parsed);
    } catch {
      // ignore
    }
  }

  // ==================== TRANSLATION CACHE ====================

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
      // ignore
    }
  }

  private containsHangul(text: string): boolean {
    return this.venueFilter.containsHangul(text);
  }

  private isAsciiOnly(text: string): boolean {
    return this.venueFilter.isAsciiOnly(text);
  }

  private extractGoogleTranslateChunks(data: unknown): string {
    return this.venueFilter.extractGoogleTranslateChunks(data);
  }

  private detectSourceLangForMyMemory(text: string): string {
    return this.venueFilter.detectSourceLangForMyMemory(text);
  }

  async translateText(
    rawText: string,
    targetLang: 'en' | 'vi' | 'ko',
  ): Promise<string> {
    const text = (rawText || '').normalize('NFC').trim();
    if (!text) return '';

    if (targetLang === 'ko' && this.containsHangul(text)) return text;
    if (targetLang === 'en' && this.isAsciiOnly(text)) return text;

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

    if (
      (targetLang === 'en' || targetLang === 'vi') &&
      this.aiHub?.isWorkflowEnabled('tool_naver_pinterest_wide')
    ) {
      try {
        const langLabel = targetLang === 'vi' ? 'Vietnamese' : 'natural English';
        const aiRes = await this.aiHub.generateJsonForWorkflow(
          'tool_naver_pinterest_wide',
          [
            {
              text: `Translate this Korean/travel venue name or short phrase cleanly into ${langLabel}. Keep proper brand names accurate. Reply ONLY JSON {"t":"..."}. Input: ${JSON.stringify(text)}`,
            },
          ],
          {
            profile: 'text_fast',
            timeoutMs: 9000,
            temperature: 0,
            maxOutputTokens: 90,
            disableThinking: true,
          },
        );
        const t = (aiRes.json as { t?: string } | null)?.t;
        if (typeof t === 'string' && t.trim()) {
          result = t.trim();
        }
      } catch {
        // fall through cleanly to free endpoint translation
      }
    }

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
      // fallback
    }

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
        // fallback
      }
    }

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
        // exhausted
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

  // ==================== CHROME CDP 9222 MANAGEMENT ====================

  private isNaverMapUrl(url: string): boolean {
    const lower = (url || '').toLowerCase();
    return lower.includes('map.naver.com');
  }

  private detectMapProvider(params: {
    mapProvider?: NearbyMapProvider;
    buildingQuery?: string;
    directUrl?: string;
    referenceBuilding?: string;
  }): NearbyMapProvider {
    if (params.mapProvider === 'google') return 'google';
    const probe = `${params.buildingQuery || ''} ${params.directUrl || ''} ${params.referenceBuilding || ''}`;
    if (this.googleMapsNearby.isGoogleMapsUrl(probe)) return 'google';
    if (params.mapProvider === 'naver') return 'naver';
    return 'naver';
  }

  async checkCdpStatus(rawCdpUrl?: string): Promise<NaverMapCdpStatus> {
    const cdpUrl = this.normalizeCdpUrl(rawCdpUrl);
    const v = await this.chrome9222.getStatus(cdpUrl);

    const naverTabs: NaverMapCdpTab[] = v.pages
      .filter((t) => this.isNaverMapUrl(t.url))
      .map((t) => ({
        id: t.id,
        title: t.title || 'Naver Map',
        url: t.url,
      }));

    const googleTabs: NaverMapCdpTab[] = v.pages
      .filter((t) => this.googleMapsNearby.isGoogleMapsUrl(t.url))
      .map((t) => ({
        id: t.id,
        title: t.title || 'Google Maps',
        url: t.url,
      }));

    if (!v.alive) {
      const status: NaverMapCdpStatus = {
        ok: false,
        connected: false,
        reason: 'not_running',
        detailReason: v.detailReason,
        isGhostProcess: false,
        ghostPid: null,
        hwnd: null,
        mainWindowHandle: null,
        pid: null,
        isHeadless: false,
        bounds: null,
        tabsCount: 0,
        cdpUrl: v.cdpUrl,
        allTabsCount: 0,
        naverTabs: [],
        googleTabs: [],
        message: `Chưa phát hiện cửa sổ Chrome trên cổng ${v.port} (sẽ tự khởi chạy khi bấm Mở hoặc Bắt đầu).`,
      };
      this.cdpState = status;
      this.gateway.emitCdp(status);
      return status;
    }

    if (!v.connected || !v.visible || v.isHeadless || !v.hwnd) {
      const status: NaverMapCdpStatus = {
        ok: false,
        connected: false,
        reason: 'hidden_or_headless_process',
        detailReason: v.detailReason,
        isGhostProcess: v.isGhostProcess,
        ghostPid: v.ghostPid,
        hwnd: v.hwnd,
        mainWindowHandle: v.mainWindowHandle,
        pid: v.pid,
        isHeadless: v.isHeadless,
        bounds: v.bounds,
        activeUrl: v.activeUrl,
        tabsCount: v.tabsCount,
        cdpUrl: v.cdpUrl,
        allTabsCount: v.allTabsCount,
        naverTabs,
        googleTabs,
        message:
          v.errorDetail ||
          v.message ||
          `Cổng Chrome ${v.port} đang bị tiến trình ẩn hoặc không phản hồi CDP. Hãy bấm Mở để dọn và mở lại cửa sổ thật.`,
      };
      this.cdpState = status;
      this.gateway.emitCdp(status);
      return status;
    }

    const mapTabsCount = naverTabs.length + googleTabs.length;
    const status: NaverMapCdpStatus = {
      ok: true,
      connected: true,
      reason: 'ready',
      detailReason: v.detailReason,
      isGhostProcess: false,
      ghostPid: null,
      hwnd: v.hwnd,
      mainWindowHandle: v.hwnd,
      pid: v.pid,
      isHeadless: false,
      bounds: v.bounds,
      activeUrl: v.activeUrl,
      tabsCount: v.allTabsCount,
      cdpUrl: v.cdpUrl,
      allTabsCount: v.allTabsCount,
      naverTabs,
      googleTabs,
      message:
        mapTabsCount > 0
          ? `Đã kết nối Chrome cổng ${v.port} thật (PID=${v.pid}, HWND=${v.hwnd}, ${googleTabs.length} tab Google Maps, ${naverTabs.length} tab Naver Map)`
          : `Đã kết nối Chrome cổng ${v.port} thật (PID=${v.pid}, HWND=${v.hwnd}, ${v.allTabsCount} tab đang mở)`,
    };
    this.cdpState = status;
    this.gateway.emitCdp(status);
    return status;
  }

  private async ensureChrome9222Running(
    cdpUrl: string,
    mapProvider: NearbyMapProvider = 'naver',
    customTargetUrl?: string,
  ): Promise<NaverMapCdpStatus> {
    const startUrl =
      (customTargetUrl || '').trim() ||
      (mapProvider === 'google'
        ? 'https://www.google.com/maps?hl=en'
        : 'https://map.naver.com');
    const launched = await this.chrome9222.openOrFocusChrome9222(startUrl, {
      cdpUrl,
      preferredUrlMatcher: (u) =>
        mapProvider === 'google'
          ? this.googleMapsNearby.isGoogleMapsUrl(u)
          : this.isNaverMapUrl(u),
      onLog: (level, msg) => this.addLog(level, msg),
    });

    return this.checkCdpStatus(
      launched.cdpUrl || this.chrome9222.getActiveCdpUrl(),
    );
  }

  async openNaverMapOnChrome(
    rawCdpUrl?: string,
    mapProvider: NearbyMapProvider = 'naver',
    customTargetUrl?: string,
  ): Promise<NaverMapCdpStatus> {
    const cdpUrl = this.normalizeCdpUrl(rawCdpUrl);
    return this.ensureChrome9222Running(cdpUrl, mapProvider, customTargetUrl);
  }

  private async connectAndPickNaverPage(
    cdpUrl: string,
    requireExistingNaverTab: boolean,
  ): Promise<{ browser: Browser; page: Page }> {
    const ensured = await this.ensureChrome9222Running(cdpUrl);
    const conn = await this.chrome9222.connectCdpBrowser({
      cdpUrl: ensured.cdpUrl,
      autoHeal: false,
      timeoutMs: 30000,
    });
    const browser = conn.browser;

    try {
      const contexts = browser.contexts();
      const pages = contexts.flatMap((c) => c.pages());
      const naverPages = pages.filter((p) => this.isNaverMapUrl(p.url()));

      if (naverPages.length > 0) {
        const activeNaver =
          naverPages.find((p) => /\/p\/(search|entry)/i.test(p.url())) ||
          naverPages[0];
        await activeNaver.bringToFront().catch(() => undefined);
        return { browser, page: activeNaver };
      }

      if (requireExistingNaverTab) {
        throw new BadRequestException(
          'Chế độ 2 yêu cầu đang mở sẵn tab https://map.naver.com trên Chrome làm việc (hoặc dán trực tiếp link danh mục Naver Map).',
        );
      }

      const ctx = contexts[0];
      if (!ctx) {
        throw new BadRequestException(
          'Chrome làm việc chưa có browser context hợp lệ.',
        );
      }

      const page = await ctx.newPage();
      await page.bringToFront().catch(() => undefined);
      return { browser, page };
    } catch (err) {
      await conn.disconnect();
      throw err;
    }
  }

  // ==================== RESOLVE BUILDING ORIGIN & COORDS ====================

  private extractOriginFromAllSearchJson(
    json: unknown,
    fallbackName: string,
  ): BuildingAnchorCandidate | null {
    return this.placeScanner.extractOriginFromAllSearchJson(json, fallbackName);
  }

  private async fetchAllSearchJson(
    query: string,
    mapPage?: Page,
  ): Promise<unknown | null> {
    return this.placeScanner.fetchAllSearchJson(query, mapPage, this.createNaverHost());
  }

  private async resolveBuildingCoordinates(
    rawInput: string,
    mapPage?: Page,
  ): Promise<NaverMapBuildingOrigin | null> {
    const cleanRaw = (rawInput || '').trim();
    if (!cleanRaw) return null;

    // 0. Hỗ trợ nhập trực tiếp tọa độ "lat, lng" (ví dụ: 37.4923, 127.0123)
    const coordMatch = cleanRaw.match(
      /^\s*(-?\d+(?:\.\d+)?)\s*[,;\s]\s*(-?\d+(?:\.\d+)?)\s*$/,
    );
    if (coordMatch) {
      const directCoords = normalizeKoreaCoords(coordMatch[2], coordMatch[1]);
      if (directCoords) {
        return {
          nameKo: cleanRaw,
          nameEn: `Pin (${directCoords.lat.toFixed(4)}, ${directCoords.lng.toFixed(4)})`,
          lat: directCoords.lat,
          lng: directCoords.lng,
        };
      }
    }

    const parsed = parseNaverInput(cleanRaw);
    const keyword = parsed.keyword || cleanRaw;

    let anchor: BuildingAnchorCandidate | null = null;

    // 1. Kiểm tra nếu allSearch interceptor vừa bắt được tọa độ tòa nhà
    if (this.allSearchBuildingAnchor) {
      anchor = { ...this.allSearchBuildingAnchor };
    }

    // 2. Ưu tiên gọi /p/api/search/allSearch trong Chrome 9222 (hoặc backend axios)
    if (!anchor) {
      const json = await this.fetchAllSearchJson(keyword, mapPage);
      if (json) {
        anchor = this.extractOriginFromAllSearchJson(json, keyword);
      }
    }

    // 3. Thử đọc __APOLLO_STATE__ trên các frame nếu đang mở Chrome
    if (!anchor && mapPage) {
      const fromFrames = await this.extractAnchorCoordsFromFrames(mapPage);
      if (fromFrames) {
        anchor = {
          nameKo: keyword,
          placeId: parsed.placeId,
          lat: fromFrames.lat,
          lng: fromFrames.lng,
        };
      }
    }

    // 4. Fallback Nominatim OpenStreetMap
    if (!anchor) {
      try {
        const nom = await axios.get<
          Array<{ lat?: string; lon?: string; display_name?: string }>
        >('https://nominatim.openstreetmap.org/search', {
          params: {
            format: 'json',
            countrycodes: 'kr',
            limit: '1',
            q: keyword,
          },
          timeout: 7000,
          headers: { 'User-Agent': 'HotelsImageSuite/1.0' },
        });
        const hit = Array.isArray(nom.data) ? nom.data[0] : undefined;
        const coords = hit ? normalizeKoreaCoords(hit.lon, hit.lat) : null;
        if (coords) {
          anchor = {
            nameKo: keyword,
            placeId: parsed.placeId,
            lat: coords.lat,
            lng: coords.lng,
          };
        }
      } catch {
        // exhausted
      }
    }

    if (!anchor) return null;

    const nameKo = anchor.nameKo || keyword;
    const nameEn = (await this.translateText(nameKo, 'en')) || nameKo;

    return {
      nameKo,
      nameEn,
      lat: anchor.lat,
      lng: anchor.lng,
      placeId: anchor.placeId || parsed.placeId,
    };
  }

  private async lookupPlaceCoordsViaAllSearch(
    mapPage: Page | undefined,
    placeId: string,
    nameKo: string,
    address?: string,
  ): Promise<{ lat: number; lng: number } | null> {
    return this.placeScanner.lookupPlaceCoordsViaAllSearch(mapPage, placeId, nameKo, address, this.createNaverHost());
  }

  private applyDistanceAndUrlsToPlace(
    place: NaverMapPlace,
    origin: NaverMapBuildingOrigin | null,
  ) {
    place.naverUrl = buildNaverPlaceUrl(place.placeId);

    if (origin && place.lat !== undefined && place.lng !== undefined) {
      const metrics = computeDistanceMetrics(origin, {
        lat: place.lat,
        lng: place.lng,
      });
      place.distanceMeters = metrics.distanceMeters;
      place.distanceKm = metrics.distanceKm;
      place.walkingDistanceKm = metrics.walkingDistanceKm;
      place.walkingMinutes = metrics.walkingMinutes;
      place.naverDirectionsUrl = buildNaverWalkDirectionsUrl(origin, {
        nameKo: place.nameKo,
        placeId: place.placeId,
        lat: place.lat,
        lng: place.lng,
      });
    } else {
      place.distanceMeters = undefined;
      place.distanceKm = undefined;
      place.walkingDistanceKm = undefined;
      place.walkingMinutes = undefined;
      place.naverDirectionsUrl = undefined;
    }
  }

  async recalculateDistance(params: {
    jobId?: string;
    referenceBuilding: string;
    mapProvider?: NearbyMapProvider;
    cdpUrl?: string;
    autoLaunchChrome?: boolean;
  }): Promise<NaverMapJobState> {
    const job = this.getJobById(params?.jobId);
    if (!job || !job.jobId) {
      throw new NotFoundException(
        'Chưa có phiên quét nào để tính khoảng cách.',
      );
    }

    const refInput = (params?.referenceBuilding || '').trim();
    if (!refInput) {
      throw new BadRequestException(
        'Vui lòng nhập Tên tòa nhà gốc hoặc Link bản đồ của tòa nhà để đo khoảng cách.',
      );
    }

    const isGoogle =
      params?.mapProvider === 'google' ||
      job.mapProvider === 'google' ||
      this.googleMapsNearby.isGoogleMapsUrl(refInput);

    if (isGoogle) {
      const origin = await this.googleMapsNearby.resolveBuildingAnchor(
        refInput,
        {
          countryOrCityHint: job.countryOrCityHint,
          onLog: (lvl, msg) => this.addLog(lvl, msg),
        },
      );
      this.buildingOrigin = origin;
      job.buildingOrigin = origin;
      job.buildingCoords = { lat: origin.lat, lng: origin.lng };

      for (const place of job.places) {
        if (place.lat !== undefined && place.lng !== undefined) {
          const metrics = computeDistanceMetrics(
            { lat: origin.lat, lng: origin.lng },
            { lat: place.lat, lng: place.lng },
          );
          place.distanceMeters = metrics.distanceMeters;
          place.distanceKm = metrics.distanceKm;
          place.walkingDistanceKm = metrics.walkingDistanceKm;
          place.walkingMinutes = metrics.walkingMinutes;
          const dirUrl = this.googleMapsNearby.buildGoogleMapsDirectionsUrl(
            origin,
            { lat: place.lat, lng: place.lng },
          );
          place.googleDirectionsUrl = dirUrl;
          place.naverDirectionsUrl = dirUrl;
        }
      }

      this.writeSummaryJson(job);
      this.persistLatestSession();
      this.addLog(
        'success',
        `Đã tính lại khoảng cách km trên Google Maps từ "${origin.nameEn}" (${origin.lat.toFixed(5)}, ${origin.lng.toFixed(5)}) cho ${job.places.length} địa điểm.`,
      );
      this.emitJobStatus();
      return job;
    }

    let browser: Browser | null = null;
    let mapPage: Page | undefined;
    let createdTempMapPage: Page | undefined;

    try {
      this.allSearchBuildingAnchor = null;
      let origin = await this.resolveBuildingCoordinates(refInput);

      const cdpUrl = this.normalizeCdpUrl(params?.cdpUrl);
      let cdp = await this.checkCdpStatus(cdpUrl);
      if (!origin && !cdp.connected && params?.autoLaunchChrome !== false) {
        cdp = await this.ensureChrome9222Running(cdpUrl);
      }

      if (cdp.connected) {
        try {
          const conn = await this.chrome9222.connectCdpBrowser({
            cdpUrl: cdp.cdpUrl,
            autoHeal: false,
            timeoutMs: 30000,
          });
          browser = conn.browser;
          const pages = browser.contexts().flatMap((c) => c.pages());
          mapPage = pages.find((p) => this.isNaverMapUrl(p.url()));
          if (!mapPage && browser.contexts()[0]) {
            createdTempMapPage = await browser.contexts()[0].newPage();
            mapPage = createdTempMapPage;
            await mapPage
              .goto('https://map.naver.com', {
                waitUntil: 'domcontentloaded',
                timeout: 20000,
              })
              .catch(() => undefined);
          }
          if (!origin && mapPage) {
            origin = await this.resolveBuildingCoordinates(refInput, mapPage);
          }
        } catch {
          // Bỏ qua lỗi kết nối phụ trợ CDP
        }
      }

      if (!origin) {
        throw new BadRequestException(
          `Không xác định được tọa độ GPS cho "${refInput}". Hãy mở Naver Map trên Chrome 9222 hoặc kiểm tra lại tên/link tòa nhà.`,
        );
      }

      this.buildingOrigin = origin;
      job.buildingOrigin = origin;
      job.buildingCoords = { lat: origin.lat, lng: origin.lng };

      let updatedCoordsCount = 0;
      for (const place of job.places) {
        if (place.lat === undefined || place.lng === undefined) {
          const found = await this.lookupPlaceCoordsViaAllSearch(
            mapPage,
            place.placeId,
            place.nameKo,
            place.roadAddressKo || place.addressKo,
          );
          if (found) {
            place.lat = found.lat;
            place.lng = found.lng;
            updatedCoordsCount += 1;
          }
        }
        this.applyDistanceAndUrlsToPlace(place, origin);
      }

      this.writeSummaryJson(job);
      this.persistLatestSession();
      this.addLog(
        'success',
        `Đã tính lại khoảng cách km từ mốc "${origin.nameEn}" (${origin.nameKo}) cho ${job.places.length} địa điểm${
          updatedCoordsCount > 0
            ? ` (bổ sung tọa độ ${updatedCoordsCount} quán)`
            : ''
        }.`,
      );
      this.emitJobStatus();
      return job;
    } finally {
      if (createdTempMapPage && !createdTempMapPage.isClosed()) {
        await createdTempMapPage.close().catch(() => undefined);
      }
      if (browser) {
        await browser.close().catch(() => undefined);
      }
    }
  }

  // ==================== JOB START / STOP / INSPECTION ACTIONS ====================

  async startJob(dto: StartNaverMapDto): Promise<NaverMapJobState> {
    if (this.isRunning) {
      throw new BadRequestException(
        'Đang có tiến trình quét xung quanh đang chạy. Vui lòng đợi hoặc bấm Dừng lại.',
      );
    }

    const mode =
      dto?.mode === 'current_view' ? 'current_view' : 'building_around';
    const rawBuildingInput = (dto?.buildingQuery || '').trim();
    const rawRefBuilding = (dto?.referenceBuilding || '').trim();
    const rawDirectUrl = (dto?.directUrl || '').trim();
    const mapProvider = this.detectMapProvider({
      mapProvider: dto?.mapProvider,
      buildingQuery: rawBuildingInput,
      directUrl: rawDirectUrl,
      referenceBuilding: rawRefBuilding,
    });
    const parsedInput = parseNaverInput(rawBuildingInput || rawDirectUrl);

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
    const radiusKm =
      dto?.radiusKm && Number(dto.radiusKm) > 0
        ? Math.min(25, Math.max(0.5, Number(dto.radiusKm)))
        : 3.0;
    const countryOrCityHint = (dto?.countryOrCityHint || '').trim() || undefined;
    const preferOfficialPhotos = dto?.preferOfficialPhotos !== false;
    const preferPinterestWidePhotos = dto?.preferPinterestWidePhotos !== false;
    const wideShotOnly = dto?.wideShotOnly !== false;
    const cdpUrl = this.normalizeCdpUrl(dto?.cdpUrl);

    if (mode === 'building_around') {
      if (mapProvider === 'google') {
        if (!rawBuildingInput) {
          throw new BadRequestException(
            'Vui lòng nhập Tên tòa nhà / Địa chỉ (Canada, Quốc tế) hoặc dán link Google Maps.',
          );
        }
      } else if (!rawBuildingInput || (!parsedInput.keyword && !parsedInput.placeId)) {
        throw new BadRequestException(
          'Vui lòng nhập Tên tòa nhà tiếng Hàn hoặc dán link https://map.naver.com/... hợp lệ.',
        );
      }
      if (categories.length === 0 && !customKeyword) {
        throw new BadRequestException(
          'Vui lòng chọn ít nhất 1 nhóm địa điểm hoặc nhập từ khóa tùy chọn.',
        );
      }
    }

    const jobId = `${mapProvider === 'google' ? 'gmap' : 'naver'}_${Date.now()}`;
    this.stopRequested = false;
    this.isRunning = true;
    this.seenPlaceIds.clear();
    this.buildingOrigin = null;
    this.interceptedPlaces.clear();
    this.allSearchOrder = [];
    this.allSearchBuildingAnchor = null;
    this.activePlaceIdForIntercept = null;
    this.activePlaceInterceptedPhotos = [];

    this.currentJob = {
      jobId,
      mapProvider,
      status: 'running',
      mode,
      buildingQuery: rawBuildingInput || rawRefBuilding || rawDirectUrl,
      parsedInputKeyword:
        mapProvider === 'google'
          ? rawBuildingInput || rawRefBuilding || rawDirectUrl
          : parsedInput.keyword || '',
      buildingNameEn: '',
      radiusKm,
      countryOrCityHint,
      outputPath: '',
      step:
        mapProvider === 'google'
          ? 'Đang khởi chạy trình duyệt độc lập cho Google Maps...'
          : 'Đang kết nối / mở Chrome 9222...',
      currentCategoryLabel: '',
      currentCategoryIndex: 0,
      totalCategories:
        mode === 'current_view' ? 1 : categories.length + (customKeyword ? 1 : 0),
      currentPlaceIndex: 0,
      currentPlaceTotal: 0,
      totalPlacesFound: 0,
      totalPhotosSaved: 0,
      pinterestPhotosCount: 0,
      naverPhotosCount: 0,
      googlePhotosCount: 0,
      filteredOutCloseupCount: 0,
      places: [],
      logs: [],
      startedAt: Date.now(),
      lastUpdatedAt: Date.now(),
    };
    this.jobs.set(jobId, this.currentJob);
    this.emitJobStatus();

    if (mapProvider === 'google') {
      void this.runGoogleMapsJobAsync({
        mode,
        rawBuildingInput,
        rawRefBuilding,
        rawDirectUrl,
        categories,
        customKeyword,
        maxPlacesPerCategory,
        maxPhotosPerPlace,
        radiusKm,
        countryOrCityHint,
        preferOfficialPhotos,
        preferPinterestWidePhotos,
        wideShotOnly,
        cdpUrl,
      });
    } else {
      void this.runJobAsync({
        mode,
        rawBuildingInput,
        rawRefBuilding,
        rawDirectUrl,
        parsedInput,
        categories,
        customKeyword,
        maxPlacesPerCategory,
        maxPhotosPerPlace,
        preferOfficialPhotos,
        preferPinterestWidePhotos,
        wideShotOnly,
        cdpUrl,
      });
    }

    return this.currentJob;
  }

  private async runGoogleMapsJobAsync(params: {
    mode: 'building_around' | 'current_view';
    rawBuildingInput: string;
    rawRefBuilding: string;
    rawDirectUrl: string;
    categories: NaverMapPresetCategory[];
    customKeyword: string;
    maxPlacesPerCategory: number;
    maxPhotosPerPlace: number;
    radiusKm: number;
    countryOrCityHint?: string;
    preferOfficialPhotos: boolean;
    preferPinterestWidePhotos: boolean;
    wideShotOnly: boolean;
    cdpUrl: string;
  }) {
    try {
      await this.googleMapsNearby.runNearbyJob({
        ...params,
        callbacks: {
          getJob: () => this.currentJob,
          prepareJobOutputFolder: (nameEn) => this.prepareJobOutputFolder(nameEn),
          setBuildingOrigin: (origin) => {
            this.buildingOrigin = origin;
          },
          addLog: (lvl, msg) => this.addLog(lvl, msg),
          emitJobStatus: () => this.emitJobStatus(),
          pushScrapedPlace: (place) => this.pushScrapedPlace(place),
          buildPreviewUrl: (relPath) => this.buildPreviewUrl(relPath),
          buildLocalUrl: (relPath) => this.buildStaticLocalUrl(relPath),
          isStopRequested: () => this.stopRequested,
        },
      });

      this.currentJob.status = this.stopRequested ? 'stopped' : 'completed';
      this.currentJob.completedAt = Date.now();
      this.currentJob.step = this.stopRequested
        ? `Đã dừng an toàn (${this.currentJob.totalPlacesFound} địa điểm, ${this.currentJob.totalPhotosSaved} ảnh .jpg)`
        : `Hoàn tất Google Maps! Đã cào ${this.currentJob.totalPlacesFound} địa điểm & ${this.currentJob.totalPhotosSaved} ảnh .jpg`;

      if (this.currentJob.outputPath) {
        this.writeSummaryJson(this.currentJob);
      }
      this.persistLatestSession();
      this.addLog(
        this.stopRequested ? 'warn' : 'success',
        this.currentJob.step,
      );
      this.gateway.emitComplete({ ...this.currentJob });
      this.activityLog?.record({
        step: 'naver-map',
        toolName: 'Quét Google Maps Nearby',
        targetName:
          this.currentJob.buildingNameEn ||
          this.currentJob.buildingQuery ||
          'Google Maps',
        outputDir: this.currentJob.outputPath,
        statsText: `${this.currentJob.totalPlacesFound} địa điểm • ${this.currentJob.totalPhotosSaved} ảnh (Pinterest: ${this.currentJob.pinterestPhotosCount || 0} • Google Maps: ${this.currentJob.googlePhotosCount || 0} • Lọc bỏ cận cảnh: ${this.currentJob.filteredOutCloseupCount || 0})`,
        durationSec:
          ((this.currentJob.completedAt || Date.now()) -
            (this.currentJob.startedAt || Date.now())) /
          1000,
        status: this.stopRequested ? 'stopped' : 'success',
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.currentJob.status = 'error';
      this.currentJob.error = message;
      this.currentJob.completedAt = Date.now();
      this.currentJob.step = `Lỗi Google Maps: ${message}`;
      this.persistLatestSession();
      this.addLog('error', `Lỗi Google Maps: ${message}`);
      this.gateway.emitError({ message });
      this.emitJobStatus();
      this.activityLog?.record({
        step: 'naver-map',
        toolName: 'Quét Google Maps Nearby',
        targetName:
          this.currentJob.buildingNameEn ||
          this.currentJob.buildingQuery ||
          'Google Maps',
        outputDir: this.currentJob.outputPath,
        statsText: `Lỗi: ${message}`,
        durationSec:
          ((this.currentJob.completedAt || Date.now()) -
            (this.currentJob.startedAt || Date.now())) /
          1000,
        status: 'error',
      });
    } finally {
      this.isRunning = false;
    }
  }

  stopJob(): { stopped: boolean; message: string } {
    if (!this.isRunning) {
      return { stopped: false, message: 'Không có tiến trình nào đang chạy.' };
    }
    this.stopRequested = true;
    this.currentJob.step = 'Đang dừng an toàn sau địa điểm hiện tại...';
    this.addLog(
      'warn',
      'Đã nhận lệnh Dừng — tiến trình sẽ dừng an toàn sau bước hiện tại.',
    );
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
    this.persistLatestSession();
    this.addLog(
      'info',
      `Đã xóa ảnh ${removed?.fileName || params.photoId} khỏi "${place.nameEn}".`,
    );
    this.emitJobStatus();
    return job;
  }

  togglePlaceSelected(params: {
    jobId?: string;
    placeId: string;
    selected: boolean;
  }): NaverMapJobState {
    const job = this.getJobById(params.jobId);
    if (!job || !job.jobId) {
      throw new NotFoundException('Không tìm thấy phiên quét.');
    }
    const place = job.places.find((p) => p.placeId === params.placeId);
    if (!place) {
      throw new NotFoundException('Không tìm thấy địa điểm.');
    }
    place.selected = Boolean(params.selected);
    this.writeSummaryJson(job);
    this.persistLatestSession();
    this.emitJobStatus();
    return job;
  }

  toggleAllPlacesSelected(params: {
    jobId?: string;
    selected: boolean;
  }): NaverMapJobState {
    const job = this.getJobById(params.jobId);
    if (!job || !job.jobId) {
      throw new NotFoundException('Không tìm thấy phiên quét.');
    }
    const flag = Boolean(params.selected);
    for (const place of job.places) {
      place.selected = flag;
    }
    this.writeSummaryJson(job);
    this.persistLatestSession();
    this.emitJobStatus();
    return job;
  }

  renamePlaceEn(params: {
    jobId?: string;
    placeId: string;
    newNameEn: string;
  }): NaverMapJobState {
    const job = this.getJobById(params.jobId);
    if (!job || !job.jobId) {
      throw new NotFoundException('Không tìm thấy phiên quét.');
    }
    const place = job.places.find((p) => p.placeId === params.placeId);
    if (!place) {
      throw new NotFoundException('Không tìm thấy địa điểm.');
    }

    const cleanNameEn = (params.newNameEn || '').trim();
    if (!cleanNameEn) {
      throw new BadRequestException('Tên tiếng Anh mới không được để trống.');
    }

    const newSafeNameEn = toSafeAsciiName(cleanNameEn, `Place_${place.placeId}`);
    const newFolderName = `${String(place.indexInCategory).padStart(2, '0')}_${newSafeNameEn}`;
    const parentCatDir = path.dirname(place.folderPath);
    let newFolderPath = path.join(parentCatDir, newFolderName);

    if (
      newFolderPath !== place.folderPath &&
      fs.existsSync(place.folderPath)
    ) {
      if (fs.existsSync(newFolderPath)) {
        newFolderPath = path.join(
          parentCatDir,
          `${newFolderName}_${place.placeId.slice(-4)}`,
        );
      }
      fs.renameSync(place.folderPath, newFolderPath);
    } else if (!fs.existsSync(newFolderPath)) {
      fs.mkdirSync(newFolderPath, { recursive: true });
    }

    for (let i = 0; i < place.photos.length; i++) {
      const ph = place.photos[i];
      const oldCurrentPath = path.join(newFolderPath, path.basename(ph.filePath));
      const newFileName = `${newSafeNameEn}_${String(i + 1).padStart(2, '0')}.jpg`;
      const newFilePath = path.join(newFolderPath, newFileName);

      if (oldCurrentPath !== newFilePath && fs.existsSync(oldCurrentPath)) {
        fs.renameSync(oldCurrentPath, newFilePath);
      }

      const relFromNaverRoot = path
        .relative(this.naverOutputRoot, newFilePath)
        .replace(/\\/g, '/');
      ph.fileName = newFileName;
      ph.filePath = newFilePath;
      ph.relativePath = relFromNaverRoot;
      ph.localUrl = this.buildStaticLocalUrl(relFromNaverRoot);
      ph.previewUrl = this.buildPreviewUrl(relFromNaverRoot);
    }

    place.nameEn = cleanNameEn;
    place.safeNameEn = newSafeNameEn;
    place.folderPath = newFolderPath;

    this.writeSummaryJson(job);
    this.persistLatestSession();
    this.addLog(
      'success',
      `Đã đổi tên địa điểm "${place.nameKo}" -> "${cleanNameEn}" (${newFolderName})`,
    );
    this.emitJobStatus();
    return job;
  }

  restorePlacesSelection(params: RestoreNaverMapSelectionDto): NaverMapJobState {
    const job = this.getJobById(params.jobId);
    if (!job || !job.jobId) {
      throw new NotFoundException('Không tìm thấy phiên quét.');
    }

    const selections = params.selections || {};
    for (const place of job.places) {
      if (Object.prototype.hasOwnProperty.call(selections, place.placeId)) {
        place.selected = Boolean(selections[place.placeId]);
      }
    }

    this.writeSummaryJson(job);
    this.persistLatestSession();
    this.emitJobStatus();
    return job;
  }

  finalizeSelectedImages(dto: FinalizeNaverMapDto): FinalizeNaverMapResult {
    const job = this.getJobById(dto.jobId);
    if (!job || !job.jobId || !job.outputPath) {
      throw new NotFoundException(
        'Không tìm thấy dữ liệu thư mục cho phiên quét này.',
      );
    }

    const baseDir = path.resolve(job.outputPath);
    const naverRootResolved = path.resolve(this.naverOutputRoot);
    if (
      !baseDir.startsWith(naverRootResolved + path.sep) ||
      !fs.existsSync(baseDir)
    ) {
      throw new BadRequestException(
        'Thư mục phiên quét gốc không tồn tại hoặc không hợp lệ.',
      );
    }

    if (!Array.isArray(dto.places) || dto.places.length === 0) {
      throw new BadRequestException(
        'Chưa có địa điểm nào được chọn để chốt danh sách.',
      );
    }

    const safeFolderName = sanitizeExportFolderName(
      dto.folderName,
      'final_selected_images',
    );
    const targetDir = path.resolve(baseDir, safeFolderName);
    if (path.dirname(targetDir) !== baseDir) {
      throw new BadRequestException('Tên thư mục tổng hợp không hợp lệ.');
    }

    // Bảo vệ tuyệt đối thư mục dữ liệu thô ban đầu khỏi việc bị xóa/ghi đè
    const targetLower = targetDir.toLowerCase();
    const rawGroupConflicts = job.places.some(
      (p) => (p.categoryGroupEn || '').toLowerCase() === safeFolderName.toLowerCase(),
    );
    const rawPathConflicts = job.places.some((p) => {
      if (p.folderPath) {
        const pFolder = path.resolve(p.folderPath).toLowerCase();
        if (
          pFolder === targetLower ||
          pFolder.startsWith(targetLower + path.sep) ||
          targetLower.startsWith(pFolder + path.sep)
        ) {
          return true;
        }
      }
      return p.photos.some((ph) => {
        if (!ph.filePath) return false;
        const phPath = path.resolve(ph.filePath).toLowerCase();
        return phPath.startsWith(targetLower + path.sep);
      });
    });

    if (rawGroupConflicts || rawPathConflicts) {
      throw new BadRequestException(
        'Tên thư mục tổng hợp trùng với thư mục chứa ảnh gốc. Vui lòng chọn tên khác (ví dụ: final_selected_images).',
      );
    }

    // Làm sạch nội dung cũ trong thư mục tổng hợp để lần chốt mới không sót ảnh cũ
    if (fs.existsSync(targetDir)) {
      for (const entry of fs.readdirSync(targetDir)) {
        fs.rmSync(path.join(targetDir, entry), {
          recursive: true,
          force: true,
        });
      }
    } else {
      fs.mkdirSync(targetDir, { recursive: true });
    }

    const placeMap = new Map<string, NaverMapPlace>();
    for (const p of job.places) {
      placeMap.set(p.placeId, p);
    }

    const usedBaseNames = new Map<string, number>();
    const usedFileNames = new Set<string>();
    const copiedFiles: FinalizeNaverMapCopiedFile[] = [];
    const manifestPlaces: Array<{
      placeId: string;
      nameKo: string;
      nameEn: string;
      categoryGroupEn: string;
      categoryGroupVi: string;
      categoryVi: string;
      rating?: string;
      distanceKm?: number;
      naverUrl: string;
      exportedFiles: string[];
    }> = [];

    let skippedMissingPhotos = 0;

    for (const item of dto.places) {
      const place = placeMap.get(item.placeId);
      if (!place) continue;

      const allowedPhotoIds = new Set(
        Array.isArray(item.photoIds) ? item.photoIds : [],
      );
      const validPhotos: Array<{ photo: NaverMapPhoto; resolvedSrc: string }> =
        [];

      for (const ph of place.photos) {
        if (!allowedPhotoIds.has(ph.photoId)) continue;
        if (!ph.filePath) {
          skippedMissingPhotos += 1;
          continue;
        }
        const resolvedSrc = path.resolve(ph.filePath);
        if (
          !resolvedSrc.startsWith(naverRootResolved + path.sep) ||
          !fs.existsSync(resolvedSrc)
        ) {
          skippedMissingPhotos += 1;
          continue;
        }
        validPhotos.push({ photo: ph, resolvedSrc });
      }

      if (validPhotos.length === 0) continue;

      const effectiveNameEn = (
        item.nameEn ||
        place.nameEn ||
        place.safeNameEn ||
        ''
      ).trim();
      const baseRaw = sanitizeExportFileBaseName(
        effectiveNameEn,
        place.placeId,
      );
      const baseKey = baseRaw.toLowerCase();
      const occurrence = (usedBaseNames.get(baseKey) || 0) + 1;
      usedBaseNames.set(baseKey, occurrence);
      const uniqueBase =
        occurrence === 1 ? baseRaw : `${baseRaw}_${occurrence}`;

      const exportedForPlace: string[] = [];

      for (let i = 0; i < validPhotos.length; i++) {
        const { photo, resolvedSrc } = validPhotos[i];
        const idxStr = String(i + 1).padStart(2, '0');
        let finalFileName = `${uniqueBase}_${idxStr}.jpg`;
        let suffixCounter = 2;
        while (usedFileNames.has(finalFileName.toLowerCase())) {
          finalFileName = `${uniqueBase}_${idxStr}_v${suffixCounter}.jpg`;
          suffixCounter += 1;
        }
        usedFileNames.add(finalFileName.toLowerCase());

        const destPath = path.join(targetDir, finalFileName);
        fs.copyFileSync(resolvedSrc, destPath);

        copiedFiles.push({
          placeId: place.placeId,
          placeNameEn: effectiveNameEn || place.nameEn,
          sourceFileName: photo.fileName,
          finalFileName,
        });
        exportedForPlace.push(finalFileName);
      }

      manifestPlaces.push({
        placeId: place.placeId,
        nameKo: place.nameKo,
        nameEn: effectiveNameEn || place.nameEn,
        categoryGroupEn: place.categoryGroupEn,
        categoryGroupVi: place.categoryGroupVi,
        categoryVi: place.categoryVi,
        rating: place.rating,
        distanceKm: place.distanceKm,
        naverUrl: place.naverUrl,
        exportedFiles: exportedForPlace,
      });
    }

    if (copiedFiles.length === 0) {
      throw new BadRequestException(
        'Không có file ảnh .jpg hợp lệ nào để sao chép vào thư mục tổng hợp.',
      );
    }

    const finalizedAt = new Date().toISOString();
    // Lưu file JSON đối chiếu ở thư mục cha bên ngoài để thư mục tổng hợp CHỈ chứa duy nhất ảnh .jpg
    const manifestPath = path.join(baseDir, 'finalized_places.json');
    const manifestPayload = {
      jobId: job.jobId,
      buildingQuery: job.buildingQuery,
      buildingNameEn: job.buildingNameEn,
      folderName: safeFolderName,
      outputDir: targetDir,
      finalizedAt,
      totalPlaces: manifestPlaces.length,
      totalPhotosCopied: copiedFiles.length,
      skippedMissingPhotos,
      places: manifestPlaces,
    };
    fs.writeFileSync(
      manifestPath,
      JSON.stringify(manifestPayload, null, 2),
      'utf-8',
    );

    this.addLog(
      'success',
      `Đã chốt & sao chép ${copiedFiles.length} ảnh từ ${manifestPlaces.length} địa điểm vào "${safeFolderName}".`,
    );

    this.activityLog?.record({
      step: 'naver-map',
      toolName: 'Chốt ảnh Naver Map',
      targetName: job.buildingNameEn || job.buildingQuery || safeFolderName,
      outputDir: targetDir,
      statsText: `${copiedFiles.length} ảnh từ ${manifestPlaces.length} địa điểm`,
      durationSec: 0,
      status: 'success',
    });

    return {
      success: true,
      folderName: safeFolderName,
      outputDir: targetDir,
      parentDir: baseDir,
      manifestPath,
      totalPlaces: manifestPlaces.length,
      totalPhotosCopied: copiedFiles.length,
      skippedMissingPhotos,
      files: copiedFiles,
      finalizedAt,
    };
  }

  // ==================== NETWORK INTERCEPTION ====================

  private attachNetworkInterceptor(page: Page): () => void {
    const handler = async (response: PwResponse) => {
      try {
        const url = response.url();
        if (
          !url.includes('map.naver.com/p/api/search/allSearch') &&
          !url.includes('pcmap-api.place.naver.com/graphql')
        ) {
          return;
        }
        const status = response.status();
        if (status < 200 || status >= 300) return;

        const text = await response.text().catch(() => '');
        if (!text || text.length < 10) return;

        let json: unknown;
        try {
          json = JSON.parse(text);
        } catch {
          return;
        }

        if (url.includes('allSearch')) {
          this.consumeAllSearchPayload(json);
        } else if (url.includes('graphql')) {
          this.consumeGraphqlPayload(json);
        }
      } catch {
        // ignore
      }
    };

    page.on('response', handler);
    return () => {
      page.off('response', handler);
    };
  }

  private consumeAllSearchPayload(json: unknown) {
    const extractedAnchor = this.extractOriginFromAllSearchJson(json, '');
    if (extractedAnchor) {
      this.allSearchBuildingAnchor = extractedAnchor;
    }

    const root = json as {
      result?: {
        place?: {
          list?: Array<Record<string, unknown>>;
        };
      };
    };

    const list = root?.result?.place?.list;
    if (!Array.isArray(list)) return;

    this.allSearchOrder = [];
    for (const item of list) {
      const id = String(item?.id || '').trim();
      const name = String(item?.name || '').trim();
      if (!id || !name) continue;

      const isAd = Boolean(
        item.isAd || item.adId || item.sponsor || item.type === 'ad',
      );
      if (isAd) continue;

      const coords = normalizeKoreaCoords(item.x, item.y);

      const photos: string[] = [];
      if (typeof item.thumUrl === 'string' && item.thumUrl) {
        photos.push(item.thumUrl);
      }
      if (Array.isArray(item.thumUrls)) {
        for (const u of item.thumUrls) {
          if (typeof u === 'string' && u) photos.push(u);
        }
      }

      const categoryArr = Array.isArray(item.category)
        ? (item.category as unknown[]).filter((x) => typeof x === 'string')
        : [];
      const category =
        categoryArr.join(',') ||
        (typeof item.category === 'string' ? item.category : '');

      const microArr = Array.isArray(item.microReview)
        ? (item.microReview as unknown[]).filter((x) => typeof x === 'string')
        : [];

      const existing = this.interceptedPlaces.get(id);
      this.interceptedPlaces.set(id, {
        id,
        name: name || existing?.name,
        category: category || existing?.category,
        lat: coords?.lat ?? existing?.lat,
        lng: coords?.lng ?? existing?.lng,
        isAd: false,
        address: String(item.address || existing?.address || ''),
        roadAddress: String(item.roadAddress || existing?.roadAddress || ''),
        phone: String(item.tel || existing?.phone || ''),
        rating:
          item.visitorReviewScore !== undefined &&
          item.visitorReviewScore !== null
            ? String(item.visitorReviewScore)
            : existing?.rating,
        reviewCount:
          item.reviewCount !== undefined && item.reviewCount !== null
            ? String(item.reviewCount)
            : existing?.reviewCount,
        businessHours: String(
          (item.bizhourInfo as string) || existing?.businessHours || '',
        ),
        description: microArr.join(' · ') || existing?.description || '',
        photos: Array.from(new Set([...(existing?.photos || []), ...photos])),
      });
      this.allSearchOrder.push(id);
    }
  }

  private consumeGraphqlPayload(json: unknown) {
    const discoveredPhotos: string[] = [];
    const seenVisited = new Set<unknown>();

    const walk = (node: unknown, depth: number) => {
      if (!node || typeof node !== 'object' || depth > 10) return;
      if (seenVisited.has(node)) return;
      seenVisited.add(node);

      if (Array.isArray(node)) {
        for (const child of node) walk(child, depth + 1);
        return;
      }

      const rec = node as Record<string, unknown>;

      if (
        (typeof rec.id === 'string' || typeof rec.id === 'number') &&
        typeof rec.name === 'string' &&
        (rec.roadAddress !== undefined ||
          rec.address !== undefined ||
          rec.category !== undefined ||
          rec.visitorReviewsScore !== undefined)
      ) {
        const id = String(rec.id);
        const isAd = Boolean(rec.isAd || rec.adId);
        if (!isAd) {
          const existing = this.interceptedPlaces.get(id);
          const cat = Array.isArray(rec.category)
            ? (rec.category as unknown[])
                .filter((x) => typeof x === 'string')
                .join(',')
            : typeof rec.category === 'string'
              ? rec.category
              : existing?.category;

          const ratingVal =
            rec.visitorReviewsScore ??
            rec.visitorReviewScore ??
            existing?.rating;
          const reviewVal =
            rec.visitorReviewsTotal ?? rec.reviewCount ?? existing?.reviewCount;

          const coordObj = rec.coordinate as
            | Record<string, unknown>
            | undefined;
          const coords = normalizeKoreaCoords(
            rec.x ?? coordObj?.x ?? coordObj?.longitude,
            rec.y ?? coordObj?.y ?? coordObj?.latitude,
          );

          this.interceptedPlaces.set(id, {
            id,
            name: String(rec.name || existing?.name || ''),
            category: cat,
            lat: coords?.lat ?? existing?.lat,
            lng: coords?.lng ?? existing?.lng,
            isAd: false,
            address: String(rec.address || existing?.address || ''),
            roadAddress: String(rec.roadAddress || existing?.roadAddress || ''),
            phone: String(
              rec.phone || rec.virtualPhone || existing?.phone || '',
            ),
            rating:
              ratingVal !== undefined && ratingVal !== null
                ? String(ratingVal)
                : existing?.rating,
            reviewCount:
              reviewVal !== undefined && reviewVal !== null
                ? String(reviewVal)
                : existing?.reviewCount,
            businessHours: String(
              rec.businessHours ||
                rec.bizhourInfo ||
                existing?.businessHours ||
                '',
            ),
            description: String(
              rec.description ||
                (Array.isArray(rec.microReviews)
                  ? (rec.microReviews as unknown[]).join(' · ')
                  : existing?.description || ''),
            ),
            photos: existing?.photos || [],
          });
        }
      }

      for (const key of ['origin', 'originalUrl', 'imageUrl', 'url', 'thumUrl']) {
        const val = rec[key];
        if (
          typeof val === 'string' &&
          /^https?:\/\//i.test(val) &&
          /(pstatic\.net|naver\.net|blogfiles|postfiles|ldb-phinf|naverbooking)/i.test(
            val,
          ) &&
          !JUNK_IMAGE_REGEX.test(val)
        ) {
          discoveredPhotos.push(val);
        }
      }

      for (const value of Object.values(rec)) {
        if (value && typeof value === 'object') {
          walk(value, depth + 1);
        }
      }
    };

    walk(json, 0);

    if (discoveredPhotos.length > 0 && this.activePlaceIdForIntercept) {
      const unique = Array.from(new Set(discoveredPhotos));
      this.activePlaceInterceptedPhotos.push(...unique);
      const target = this.interceptedPlaces.get(this.activePlaceIdForIntercept);
      if (target) {
        target.photos = Array.from(new Set([...target.photos, ...unique]));
      }
    }
  }

  // ==================== MAIN ORCHESTRATION (BƯỚC 0 + PHA 1 + PHA 2) ====================

  private async runJobAsync(params: {
    mode: 'building_around' | 'current_view';
    rawBuildingInput: string;
    rawRefBuilding: string;
    rawDirectUrl: string;
    parsedInput: ReturnType<typeof parseNaverInput>;
    categories: NaverMapPresetCategory[];
    customKeyword: string;
    maxPlacesPerCategory: number;
    maxPhotosPerPlace: number;
    preferOfficialPhotos: boolean;
    preferPinterestWidePhotos: boolean;
    wideShotOnly: boolean;
    cdpUrl: string;
  }) {
    let browser: Browser | null = null;
    let mapPage: Page | null = null;
    let detailPage: Page | null = null;
    let detachMapInterceptor: (() => void) | null = null;
    let detachDetailInterceptor: (() => void) | null = null;

    try {
      const conn = await this.connectAndPickNaverPage(
        params.cdpUrl,
        params.mode === 'current_view' && !params.parsedInput.isUrl,
      );
      browser = conn.browser;
      mapPage = conn.page;
      detachMapInterceptor = this.attachNetworkInterceptor(mapPage);

      detailPage = await mapPage.context().newPage();
      detachDetailInterceptor = this.attachNetworkInterceptor(detailPage);
      await mapPage.bringToFront().catch(() => undefined);

      if (params.mode === 'building_around') {
        await this.executeBuildingAroundMode(mapPage, detailPage, {
          rawBuildingInput: params.rawBuildingInput,
          parsedInput: params.parsedInput,
          categories: params.categories,
          customKeyword: params.customKeyword,
          maxPlacesPerCategory: params.maxPlacesPerCategory,
          maxPhotosPerPlace: params.maxPhotosPerPlace,
          preferOfficialPhotos: params.preferOfficialPhotos,
          preferPinterestWidePhotos: params.preferPinterestWidePhotos,
          wideShotOnly: params.wideShotOnly,
        });
      } else {
        await this.executeCurrentViewMode(mapPage, detailPage, {
          parsedInput: params.parsedInput,
          rawRefBuilding: params.rawRefBuilding,
          maxPlacesPerCategory: params.maxPlacesPerCategory,
          maxPhotosPerPlace: params.maxPhotosPerPlace,
          preferOfficialPhotos: params.preferOfficialPhotos,
          preferPinterestWidePhotos: params.preferPinterestWidePhotos,
          wideShotOnly: params.wideShotOnly,
        });
      }

      this.currentJob.status = this.stopRequested ? 'stopped' : 'completed';
      this.currentJob.completedAt = Date.now();
      this.currentJob.step = this.stopRequested
        ? `Đã dừng an toàn (${this.currentJob.totalPlacesFound} địa điểm khác nhau, ${this.currentJob.totalPhotosSaved} ảnh .jpg)`
        : `Hoàn tất! Đã cào ${this.currentJob.totalPlacesFound} địa điểm riêng biệt & ${this.currentJob.totalPhotosSaved} ảnh .jpg`;

      if (this.currentJob.outputPath) {
        this.writeSummaryJson(this.currentJob);
      }
      this.persistLatestSession();

      this.addLog(
        this.stopRequested ? 'warn' : 'success',
        this.currentJob.step,
      );
      this.gateway.emitComplete({ ...this.currentJob });
      this.activityLog?.record({
        step: 'naver-map',
        toolName: 'Quét Naver Map Nearby',
        targetName:
          this.currentJob.buildingNameEn ||
          this.currentJob.parsedInputKeyword ||
          this.currentJob.buildingQuery ||
          'Naver Map',
        outputDir: this.currentJob.outputPath,
        statsText: `${this.currentJob.totalPlacesFound} địa điểm • ${this.currentJob.totalPhotosSaved} ảnh (Pinterest: ${this.currentJob.pinterestPhotosCount || 0} • Naver: ${this.currentJob.naverPhotosCount || 0} • Lọc bỏ cận cảnh: ${this.currentJob.filteredOutCloseupCount || 0})`,
        durationSec:
          ((this.currentJob.completedAt || Date.now()) -
            (this.currentJob.startedAt || Date.now())) /
          1000,
        status: this.stopRequested ? 'stopped' : 'success',
      });
      this.asyncJob?.completeJob(
        'naver_map',
        {
          totalPlacesFound: this.currentJob.totalPlacesFound,
          totalPhotosSaved: this.currentJob.totalPhotosSaved,
        },
        this.currentJob.totalPlacesFound,
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.asyncJob?.failJob('naver_map', message);
      void this.traceRecorder?.capturePageFailure(
        'naver_map',
        detailPage || mapPage,
        err,
        this.currentJob.logs.slice(-15).map((l) => l.message),
      );
      this.currentJob.status = 'error';
      this.currentJob.error = message;
      this.currentJob.completedAt = Date.now();
      this.currentJob.step = `Lỗi: ${message}`;
      this.persistLatestSession();
      this.addLog('error', `Lỗi tiến trình: ${message}`);
      this.gateway.emitError({ message });
      this.emitJobStatus();
      this.activityLog?.record({
        step: 'naver-map',
        toolName: 'Quét Naver Map Nearby',
        targetName:
          this.currentJob.buildingNameEn ||
          this.currentJob.buildingQuery ||
          'Naver Map',
        outputDir: this.currentJob.outputPath,
        statsText: `Lỗi: ${message}`,
        durationSec:
          ((this.currentJob.completedAt || Date.now()) -
            (this.currentJob.startedAt || Date.now())) /
          1000,
        status: 'error',
      });
    } finally {
      this.isRunning = false;
      this.activePlaceIdForIntercept = null;
      if (detachDetailInterceptor) detachDetailInterceptor();
      if (detachMapInterceptor) detachMapInterceptor();
      if (detailPage) {
        await detailPage.close().catch(() => undefined);
      }
      if (browser) {
        await browser.close().catch(() => undefined);
      }
      await this.checkCdpStatus(params.cdpUrl).catch(() => undefined);
    }
  }

  private prepareJobOutputFolder(buildingNameEn: string): string {
    const safeBuilding = toSafeAsciiName(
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

  // ==================== BƯỚC 0: ĐỊNH TÂM TÒA NHÀ + ÉP ZOOM 17.5 ====================

  private async executeBuildingAroundMode(
    mapPage: Page,
    detailPage: Page,
    params: {
      rawBuildingInput: string;
      parsedInput: ReturnType<typeof parseNaverInput>;
      categories: NaverMapPresetCategory[];
      customKeyword: string;
      maxPlacesPerCategory: number;
      maxPhotosPerPlace: number;
      preferOfficialPhotos: boolean;
      preferPinterestWidePhotos: boolean;
      wideShotOnly: boolean;
    },
  ) {
    const {
      parsedInput,
      categories,
      customKeyword,
      maxPlacesPerCategory,
      maxPhotosPerPlace,
      preferOfficialPhotos,
      preferPinterestWidePhotos,
      wideShotOnly,
    } = params;

    const buildingKeyword = parsedInput.keyword || params.rawBuildingInput;
    if (parsedInput.isUrl) {
      this.addLog(
        'info',
        `Đã tách từ khóa từ URL Naver Map: "${buildingKeyword}"${
          parsedInput.zoomLevel ? ` (zoom gốc=${parsedInput.zoomLevel})` : ''
        }`,
      );
    }

    this.currentJob.step = `Bước 0: Đang dịch tên tòa nhà "${buildingKeyword}" sang tiếng Anh...`;
    this.emitJobStatus();

    const buildingEnRaw = await this.translateText(buildingKeyword, 'en');
    const buildingNameEn = buildingEnRaw || buildingKeyword;
    this.currentJob.buildingNameEn = buildingNameEn;
    this.currentJob.outputPath = this.prepareJobOutputFolder(buildingNameEn);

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
      const groupEn = toSafeAsciiName(enKw || customKeyword, 'Custom_Search');
      tasks.push({
        key: 'custom',
        ko: cleanKo,
        groupEn,
        groupVi: customKeyword,
      });
    }

    this.currentJob.totalCategories = tasks.length;
    this.currentJob.step = `Bước 0: Đang định tâm bản đồ ngay tại "${buildingKeyword}"...`;
    this.emitJobStatus();

    const initialUrl =
      parsedInput.isUrl && parsedInput.normalizedUrl
        ? parsedInput.normalizedUrl
        : `https://map.naver.com/p/search/${encodeURIComponent(buildingKeyword)}`;

    this.addLog('info', `[Bước 0] Mở URL định tâm tòa nhà: ${initialUrl}`);
    await mapPage.goto(initialUrl, {
      waitUntil: 'domcontentloaded',
      timeout: 30000,
    });
    await mapPage.waitForTimeout(3200);

    if (this.stopRequested) return;

    const hasEntryInitially = (await this.findEntryFrame(mapPage, 1000)) !== null;
    if (!hasEntryInitially) {
      const sf = await this.findSearchFrame(mapPage, 5000);
      if (sf) {
        const firstBuildingLink = sf
          .locator('li a.place_bluelink, li a.tzwk0, li a[role="button"]')
          .first();
        if ((await firstBuildingLink.count().catch(() => 0)) > 0) {
          await firstBuildingLink.click({ timeout: 5000 }).catch(() => undefined);
          await mapPage.waitForTimeout(2400);
        }
      }
    }

    // Xác định buildingOrigin chuẩn WGS84
    const origin = await this.resolveBuildingCoordinates(
      params.rawBuildingInput,
      mapPage,
    );
    if (origin) {
      this.buildingOrigin = origin;
      this.currentJob.buildingOrigin = origin;
      this.currentJob.buildingCoords = { lat: origin.lat, lng: origin.lng };
      this.currentJob.buildingNameEn = origin.nameEn || buildingNameEn;
      this.addLog(
        'success',
        `[Bước 0] Mốc tòa nhà: "${origin.nameEn}" (${origin.nameKo}) | GPS: ${origin.lat.toFixed(6)}, ${origin.lng.toFixed(6)}`,
      );
    } else {
      this.addLog(
        'warn',
        '[Bước 0] Không lấy được tọa độ GPS tòa nhà từ API — vẫn tiếp tục quét vị trí trên bản đồ.',
      );
    }

    const closeEntryBtn = mapPage
      .locator('button.btn_close, button[aria-label*="닫기"]')
      .first();
    if (
      (await closeEntryBtn.count().catch(() => 0)) > 0 &&
      (await closeEntryBtn.isVisible().catch(() => false))
    ) {
      await closeEntryBtn.click({ timeout: 2500 }).catch(() => undefined);
      await mapPage.waitForTimeout(500);
    }

    await this.ensureTightZoom(mapPage, 17.5);

    for (let catIdx = 0; catIdx < tasks.length; catIdx++) {
      if (this.stopRequested) break;

      const task = tasks[catIdx];
      this.currentJob.currentCategoryIndex = catIdx + 1;
      this.currentJob.currentCategoryLabel = `${task.groupVi} (${task.ko})`;
      this.currentJob.step = `Danh mục ${catIdx + 1}/${tasks.length}: Đang định vị "${task.ko}" sát tòa nhà...`;
      this.emitJobStatus();
      this.addLog(
        'info',
        `=== Danh mục ${catIdx + 1}/${tasks.length}: ${task.groupVi} (${task.ko}) ===`,
      );

      this.allSearchOrder = [];

      const okSearch = await this.searchCategoryInPlace(mapPage, task.ko);
      if (!okSearch) {
        this.addLog(
          'warn',
          `Không tìm thấy thanh tìm kiếm SPA cho "${task.ko}", bỏ qua danh mục này.`,
        );
        continue;
      }

      await mapPage.waitForTimeout(2300);

      const zoomAfterEnter = extractZoomFromNaverUrl(mapPage.url());
      if (zoomAfterEnter !== undefined && zoomAfterEnter < 17.5) {
        this.addLog(
          'warn',
          `Naver tự kéo zoom về ${zoomAfterEnter} — đang phóng to lại (>= 17.5)...`,
        );
        await this.ensureTightZoom(mapPage, 17.5);
      }

      await this.clickSearchInCurrentMapIfVisible(mapPage);

      if (this.stopRequested) break;

      const candidates = await this.phase1CollectUniqueCandidates(
        mapPage,
        task,
        maxPlacesPerCategory,
      );

      if (candidates.length === 0) {
        this.addLog(
          'warn',
          `Pha 1 không tìm thấy địa điểm mới cho nhóm "${task.groupVi}".`,
        );
        continue;
      }

      await this.phase2ScrapeCandidatesOnDetailTab(
        mapPage,
        detailPage,
        task,
        candidates,
        maxPhotosPerPlace,
        preferOfficialPhotos,
        preferPinterestWidePhotos,
        wideShotOnly,
      );
    }
  }

  private async executeCurrentViewMode(
    mapPage: Page,
    detailPage: Page,
    params: {
      parsedInput: ReturnType<typeof parseNaverInput>;
      rawRefBuilding: string;
      maxPlacesPerCategory: number;
      maxPhotosPerPlace: number;
      preferOfficialPhotos: boolean;
      preferPinterestWidePhotos: boolean;
      wideShotOnly: boolean;
    },
  ) {
    if (params.parsedInput.isUrl && params.parsedInput.normalizedUrl) {
      const targetUrl = params.parsedInput.normalizedUrl;
      if (mapPage.url() !== targetUrl) {
        this.addLog('info', `Đang mở URL trực tiếp ở Chế độ 2: ${targetUrl}`);
        await mapPage.goto(targetUrl, {
          waitUntil: 'domcontentloaded',
          timeout: 30000,
        });
        await mapPage.waitForTimeout(3000);
      }
    }

    // Nếu người dùng cung cấp tên/link Tòa nhà mốc ở Chế độ 2 -> định vị tọa độ tòa nhà để đo km!
    if (params.rawRefBuilding) {
      const origin = await this.resolveBuildingCoordinates(
        params.rawRefBuilding,
        mapPage,
      );
      if (origin) {
        this.buildingOrigin = origin;
        this.currentJob.buildingOrigin = origin;
        this.currentJob.buildingCoords = { lat: origin.lat, lng: origin.lng };
        this.addLog(
          'success',
          `[Mốc đo khoảng cách Chế độ 2] ${origin.nameEn} (${origin.nameKo}) | GPS: ${origin.lat.toFixed(6)}, ${origin.lng.toFixed(6)}`,
        );
      }
    }

    const rawSearchVal = await mapPage
      .evaluate(() => {
        const input = document.querySelector(
          'input.input_search, .search_input_box input, input[placeholder*="검색"]',
        ) as HTMLInputElement | null;
        return input?.value?.trim() || '';
      })
      .catch(() => '');

    const label =
      params.parsedInput.keyword || rawSearchVal || 'Current_Map_View';
    const labelEn = (await this.translateText(label, 'en')) || label;

    this.currentJob.parsedInputKeyword = label;
    this.currentJob.buildingNameEn =
      this.buildingOrigin?.nameEn || labelEn;
    this.currentJob.outputPath = this.prepareJobOutputFolder(labelEn);
    this.currentJob.totalCategories = 1;
    this.currentJob.currentCategoryIndex = 1;
    this.currentJob.currentCategoryLabel = `Chế độ 2 (${label})`;
    this.currentJob.step = `Pha 1: Đang đọc danh sách đang hiển thị "${label}"...`;
    this.emitJobStatus();

    const task: CategorySearchTask = {
      key: 'current_view',
      ko: label,
      groupEn: toSafeAsciiName(labelEn, 'Current_View'),
      groupVi: label || 'Danh sách hiện tại',
    };

    const candidates = await this.phase1CollectUniqueCandidates(
      mapPage,
      task,
      params.maxPlacesPerCategory,
    );

    if (candidates.length === 0) {
      this.addLog(
        'warn',
        'Không tìm thấy địa điểm nào trong danh sách hiện tại trên Chrome.',
      );
      return;
    }

    await this.phase2ScrapeCandidatesOnDetailTab(
      mapPage,
      detailPage,
      task,
      candidates,
      params.maxPhotosPerPlace,
      params.preferOfficialPhotos,
      params.preferPinterestWidePhotos,
      params.wideShotOnly,
    );
  }

  private async extractAnchorCoordsFromFrames(
    page: Page,
  ): Promise<{ lat: number; lng: number } | null> {
    return this.placeScanner.extractAnchorCoordsFromFrames(page);
  }

  private async ensureTightZoom(page: Page, targetMinZoom = 17.5) {
    return this.placeScanner.ensureTightZoom(page, targetMinZoom, this.createNaverHost());
  }

  private async searchCategoryInPlace(
    page: Page,
    koKeyword: string,
  ): Promise<boolean> {
    return this.placeScanner.searchCategoryInPlace(page, koKeyword);
  }

  private async clickSearchInCurrentMapIfVisible(page: Page) {
    return this.placeScanner.clickSearchInCurrentMapIfVisible(page, this.createNaverHost());
  }

  // ==================== PHA 1: THU THẬP PLACEID DUY NHẤT ====================

  private async phase1CollectUniqueCandidates(
    mapPage: Page,
    task: CategorySearchTask,
    maxPlacesPerCategory: number,
  ): Promise<Phase1PlaceCandidate[]> {
    this.currentJob.step = `Pha 1 (${task.groupVi}): Đang thu thập danh sách ID duy nhất...`;
    this.emitJobStatus();

    const searchFrame = await this.findSearchFrame(mapPage, 9000);

    if (!searchFrame) {
      const singleId = this.extractPlaceIdFromUrl(mapPage.url());
      if (singleId && !this.seenPlaceIds.has(singleId)) {
        this.seenPlaceIds.add(singleId);
        return [
          {
            placeId: singleId,
            nameKo: '',
            categoryKo: task.ko,
            seedPhotos: [],
          },
        ];
      }
      return [];
    }

    let prevRows = 0;
    for (let step = 0; step < 8; step++) {
      if (this.stopRequested) break;
      const rowCount = await searchFrame
        .evaluate(() => {
          const byId = document.getElementById('_pcmap_list_scroll_container');
          const fallbackContainer = Array.from(
            document.querySelectorAll('div, ul'),
          ).find(
            (el) =>
              el.scrollHeight > el.clientHeight + 100 &&
              el.clientHeight > 200,
          );
          const container =
            byId ||
            fallbackContainer ||
            document.scrollingElement ||
            document.body;
          if (container) container.scrollTop += 800;
          return document.querySelectorAll('li').length;
        })
        .catch(() => 0);

      if (rowCount >= maxPlacesPerCategory + 8) break;
      if (step > 2 && rowCount === prevRows) break;
      prevRows = rowCount;
      await mapPage.waitForTimeout(500);
    }

    await searchFrame
      .evaluate(() => {
        const byId = document.getElementById('_pcmap_list_scroll_container');
        if (byId) byId.scrollTop = 0;
        else if (document.scrollingElement) document.scrollingElement.scrollTop = 0;
      })
      .catch(() => undefined);

    const domRows = await searchFrame
      .evaluate(() => {
        const listContainer = document.getElementById(
          '_pcmap_list_scroll_container',
        );
        const topLis = listContainer
          ? Array.from(listContainer.querySelectorAll('ul > li'))
          : Array.from(document.querySelectorAll('li'));
        const rowsSource =
          topLis.length > 0 ? topLis : Array.from(document.querySelectorAll('li'));

        const results: Array<{
          domIndex: number;
          isTopLevelUl: boolean;
          nameKo: string;
          categoryKo: string;
          rating?: string;
          reviewCount?: string;
          seedPhotos: string[];
        }> = [];

        for (let i = 0; i < rowsSource.length; i++) {
          const li = rowsSource[i];

          const hasAdLink = Boolean(
            li.querySelector('a[href*="adcr.naver.com"], [class*="ad_"]'),
          );
          const hasAdBadge = Array.from(
            li.querySelectorAll('span, em, a, div'),
          ).some((el) => {
            const t = (el.textContent || '').trim();
            return t === '광고' || t === 'AD';
          });
          if (hasAdLink || hasAdBadge) continue;

          const titleLink =
            li.querySelector('a.place_bluelink') ||
            li.querySelector('a.tzwk0') ||
            Array.from(li.querySelectorAll('a')).find((a) =>
              Boolean(
                a.querySelector(
                  'span.TYaxT, span.YwYLL, span.O_Uah, span.place_bluelink_name',
                ),
              ),
            ) ||
            li.querySelector('a[role="button"]');
          if (!titleLink) continue;

          const spanTitle =
            titleLink.querySelector(
              'span.TYaxT, span.YwYLL, span.O_Uah, span.place_bluelink_name, span',
            ) || titleLink;
          const nameKo = (spanTitle.textContent || titleLink.textContent || '')
            .replace(/\s+/g, ' ')
            .trim();
          if (!nameKo) continue;

          const catEl = li.querySelector(
            'span.KCMnt, span.YzBgS, span.category, [class*="category"]',
          );
          const categoryKo = (catEl?.textContent || '')
            .replace(/\s+/g, ' ')
            .trim();

          const liText = (li.textContent || '').replace(/\s+/g, ' ');
          const starMatch =
            liText.match(/별점\s*([0-9]+\.?[0-9]*)/) ||
            liText.match(/\b([3-5]\.[0-9]{1,2})\b/);
          const reviewMatch = liText.match(
            /(?:방문자|블로그)\s*리뷰\s*([0-9,]+)/,
          );

          const imgs = Array.from(li.querySelectorAll('img'))
            .map(
              (img) =>
                img.getAttribute('src') || img.getAttribute('data-src') || '',
            )
            .filter(
              (s) => /^https?:\/\//i.test(s) && s.includes('pstatic.net'),
            );

          results.push({
            domIndex: i,
            isTopLevelUl: Boolean(listContainer && topLis.length > 0),
            nameKo,
            categoryKo,
            rating: starMatch?.[1],
            reviewCount: reviewMatch?.[1],
            seedPhotos: imgs,
          });
        }
        return results;
      })
      .catch(() => []);

    const apolloItems = await searchFrame
      .evaluate(() => {
        const win = window as unknown as {
          __APOLLO_STATE__?: Record<string, Record<string, unknown>>;
        };
        const state = win.__APOLLO_STATE__;
        if (!state || typeof state !== 'object') return [];

        const list: Array<{
          placeId: string;
          nameKo: string;
          categoryKo: string;
          rawX?: unknown;
          rawY?: unknown;
          addressKo?: string;
          roadAddressKo?: string;
          phone?: string;
          rating?: string;
          reviewCount?: string;
          seedPhotos: string[];
        }> = [];

        for (const [key, val] of Object.entries(state)) {
          if (!val || typeof val !== 'object') continue;
          if (/AdSummary:/i.test(key) || val.isAd || val.adId) continue;

          const isSummaryKey = /Summary:/i.test(key);
          const hasCore =
            (typeof val.id === 'string' || typeof val.id === 'number') &&
            typeof val.name === 'string' &&
            (typeof val.category === 'string' || Array.isArray(val.category));
          if (!isSummaryKey && !hasCore) continue;

          const id = String(val.id || key.split(':')[1] || '').trim();
          const nameKo = String(val.name || '').trim();
          if (!id || !/^\d+$/.test(id) || !nameKo) continue;

          const cat = Array.isArray(val.category)
            ? (val.category as unknown[])
                .filter((x) => typeof x === 'string')
                .join(',')
            : String(val.category || '');

          const cObj = val.coordinate as Record<string, unknown> | undefined;
          const rawX = val.x ?? cObj?.x ?? cObj?.longitude;
          const rawY = val.y ?? cObj?.y ?? cObj?.latitude;

          const photos: string[] = [];
          if (typeof val.imageUrl === 'string' && val.imageUrl) {
            photos.push(val.imageUrl);
          }
          if (Array.isArray(val.imageUrls)) {
            for (const u of val.imageUrls) {
              if (typeof u === 'string' && u) photos.push(u);
            }
          }

          list.push({
            placeId: id,
            nameKo,
            categoryKo: cat,
            rawX,
            rawY,
            addressKo: typeof val.address === 'string' ? val.address : undefined,
            roadAddressKo:
              typeof val.roadAddress === 'string' ? val.roadAddress : undefined,
            phone: typeof val.phone === 'string' ? val.phone : undefined,
            rating:
              val.visitorReviewScore !== undefined &&
              val.visitorReviewScore !== null
                ? String(val.visitorReviewScore)
                : undefined,
            reviewCount:
              val.visitorReviewCount !== undefined &&
              val.visitorReviewCount !== null
                ? String(val.visitorReviewCount)
                : undefined,
            seedPhotos: photos,
          });
        }
        return list;
      })
      .catch(() => []);

    this.addLog(
      'info',
      `[Pha 1 - ${task.groupVi}] Non-Ad DOM=${domRows.length}, Apollo=${apolloItems.length}, allSearch=${this.allSearchOrder.length}`,
    );

    const norm = (s: string) => s.replace(/\s+/g, '').toLowerCase();
    const apolloByName = new Map<string, (typeof apolloItems)[number]>();
    for (const a of apolloItems) {
      if (!apolloByName.has(norm(a.nameKo))) {
        apolloByName.set(norm(a.nameKo), a);
      }
    }

    const netByName = new Map<string, InterceptedPlaceData>();
    for (const id of this.allSearchOrder) {
      const rec = this.interceptedPlaces.get(id);
      if (rec?.name && !netByName.has(norm(rec.name))) {
        netByName.set(norm(rec.name), rec);
      }
    }

    const resolvedCandidates: Phase1PlaceCandidate[] = [];
    const localSeenIds = new Set<string>();
    const unresolvedDomRows: typeof domRows = [];

    const tryPushCandidate = (cand: Phase1PlaceCandidate) => {
      if (!cand.placeId || !/^\d+$/.test(cand.placeId)) return;
      if (this.seenPlaceIds.has(cand.placeId) || localSeenIds.has(cand.placeId)) {
        return;
      }
      localSeenIds.add(cand.placeId);

      if (
        this.buildingOrigin &&
        cand.lat !== undefined &&
        cand.lng !== undefined
      ) {
        cand.distanceMeters = computeDistanceMetrics(this.buildingOrigin, {
          lat: cand.lat,
          lng: cand.lng,
        }).distanceMeters;
      }
      resolvedCandidates.push(cand);
    };

    for (const row of domRows) {
      const key = norm(row.nameKo);
      const ap = apolloByName.get(key);
      const net =
        (ap?.placeId ? this.interceptedPlaces.get(ap.placeId) : undefined) ||
        netByName.get(key);

      const apCoords = ap ? normalizeKoreaCoords(ap.rawX, ap.rawY) : null;
      const resolvedId = ap?.placeId || net?.id;
      if (resolvedId) {
        tryPushCandidate({
          placeId: resolvedId,
          nameKo: row.nameKo,
          categoryKo:
            row.categoryKo || ap?.categoryKo || net?.category || task.ko,
          lat: apCoords?.lat ?? net?.lat,
          lng: apCoords?.lng ?? net?.lng,
          rating: row.rating || ap?.rating || net?.rating,
          reviewCount: row.reviewCount || ap?.reviewCount || net?.reviewCount,
          addressKo: ap?.addressKo || net?.address,
          roadAddressKo: ap?.roadAddressKo || net?.roadAddress,
          phone: ap?.phone || net?.phone,
          businessHours: net?.businessHours,
          descriptionKo: net?.description,
          seedPhotos: Array.from(
            new Set([
              ...(net?.photos || []),
              ...(ap?.seedPhotos || []),
              ...row.seedPhotos,
            ]),
          ),
        });
      } else {
        unresolvedDomRows.push(row);
      }
    }

    for (const ap of apolloItems) {
      const net = this.interceptedPlaces.get(ap.placeId);
      const apCoords = normalizeKoreaCoords(ap.rawX, ap.rawY);
      tryPushCandidate({
        placeId: ap.placeId,
        nameKo: ap.nameKo,
        categoryKo: ap.categoryKo || net?.category || task.ko,
        lat: apCoords?.lat ?? net?.lat,
        lng: apCoords?.lng ?? net?.lng,
        rating: ap.rating || net?.rating,
        reviewCount: ap.reviewCount || net?.reviewCount,
        addressKo: ap.addressKo || net?.address,
        roadAddressKo: ap.roadAddressKo || net?.roadAddress,
        phone: ap.phone || net?.phone,
        businessHours: net?.businessHours,
        descriptionKo: net?.description,
        seedPhotos: Array.from(
          new Set([...(net?.photos || []), ...ap.seedPhotos]),
        ),
      });
    }

    for (const id of this.allSearchOrder) {
      const net = this.interceptedPlaces.get(id);
      if (!net?.name) continue;
      tryPushCandidate({
        placeId: net.id,
        nameKo: net.name,
        categoryKo: net.category || task.ko,
        lat: net.lat,
        lng: net.lng,
        rating: net.rating,
        reviewCount: net.reviewCount,
        addressKo: net.address,
        roadAddressKo: net.roadAddress,
        phone: net.phone,
        businessHours: net.businessHours,
        descriptionKo: net.description,
        seedPhotos: [...net.photos],
      });
    }

    if (
      resolvedCandidates.length < maxPlacesPerCategory &&
      unresolvedDomRows.length > 0
    ) {
      let prevUrlId = this.extractPlaceIdFromUrl(mapPage.url()) || '';

      for (const row of unresolvedDomRows) {
        if (this.stopRequested) break;
        if (resolvedCandidates.length >= maxPlacesPerCategory + 3) break;

        try {
          await mapPage.keyboard.press('Escape').catch(() => undefined);
          const overlayClose = mapPage
            .locator('button[aria-label*="닫기"]')
            .first();
          if (
            (await overlayClose.count().catch(() => 0)) > 0 &&
            (await overlayClose.isVisible().catch(() => false))
          ) {
            await overlayClose.click({ timeout: 1500 }).catch(() => undefined);
          }

          const rowRoot = row.isTopLevelUl
            ? searchFrame
                .locator('#_pcmap_list_scroll_container ul > li')
                .nth(row.domIndex)
            : searchFrame.locator('li').nth(row.domIndex);

          const titleTextLoc = rowRoot
            .locator(
              'a.place_bluelink span, a.tzwk0 span, span.TYaxT, span.YwYLL, span.O_Uah, a.place_bluelink',
            )
            .first();

          if ((await titleTextLoc.count().catch(() => 0)) === 0) continue;

          await titleTextLoc.scrollIntoViewIfNeeded().catch(() => undefined);
          await titleTextLoc.click({ timeout: 4000 });

          const newId = await this.waitForStrictPlaceIdChange(
            mapPage,
            prevUrlId,
            4000,
          );
          if (!newId) continue;
          prevUrlId = newId;

          if (this.seenPlaceIds.has(newId) || localSeenIds.has(newId)) {
            continue;
          }

          const net = this.interceptedPlaces.get(newId);
          tryPushCandidate({
            placeId: newId,
            nameKo: row.nameKo,
            categoryKo: row.categoryKo || net?.category || task.ko,
            lat: net?.lat,
            lng: net?.lng,
            rating: row.rating || net?.rating,
            reviewCount: row.reviewCount || net?.reviewCount,
            addressKo: net?.address,
            roadAddressKo: net?.roadAddress,
            phone: net?.phone,
            businessHours: net?.businessHours,
            descriptionKo: net?.description,
            seedPhotos: Array.from(
              new Set([...(net?.photos || []), ...row.seedPhotos]),
            ),
          });
        } catch {
          // ignore
        }
      }
    }

    if (this.buildingOrigin) {
      resolvedCandidates.sort((a, b) => {
        const da = a.distanceMeters ?? Number.MAX_SAFE_INTEGER;
        const db = b.distanceMeters ?? Number.MAX_SAFE_INTEGER;
        return da - db;
      });
    }

    const picked = resolvedCandidates.slice(0, maxPlacesPerCategory);
    for (const item of picked) {
      this.seenPlaceIds.add(item.placeId);
    }

    this.addLog(
      'success',
      `[Pha 1 - ${task.groupVi}] Chốt ${picked.length} placeId duy nhất: ${picked
        .map((p) =>
          p.distanceMeters !== undefined
            ? `${p.placeId} (~${(p.distanceMeters / 1000).toFixed(2)} km)`
            : p.placeId,
        )
        .join(', ')}`,
    );

    return picked;
  }

  private async waitForStrictPlaceIdChange(
    page: Page,
    prevPlaceId: string,
    timeoutMs: number,
  ): Promise<string | null> {
    return this.placeScanner.waitForStrictPlaceIdChange(page, prevPlaceId, timeoutMs, this.createNaverHost());
  }

  // ==================== PHA 2: CÀO CHI TIẾT, TỌA ĐỘ & ẢNH GỐC ====================

  private async phase2ScrapeCandidatesOnDetailTab(
    mapPage: Page,
    detailPage: Page,
    task: CategorySearchTask,
    candidates: Phase1PlaceCandidate[],
    maxPhotosPerPlace: number,
    preferOfficialPhotos: boolean,
    preferPinterestWidePhotos = true,
    wideShotOnly = true,
  ) {
    this.currentJob.currentPlaceTotal = candidates.length;
    this.emitJobStatus();

    for (let i = 0; i < candidates.length; i++) {
      if (this.stopRequested) break;

      const cand = candidates[i];
      this.currentJob.currentPlaceIndex = i + 1;
      this.currentJob.step = `Pha 2 (${task.groupVi}) [${i + 1}/${candidates.length}]: Đang lấy chi tiết, tọa độ & ảnh góc rộng ID ${cand.placeId}...`;
      this.emitJobStatus();

      try {
        this.activePlaceIdForIntercept = cand.placeId;
        this.activePlaceInterceptedPhotos = [];

        await detailPage.goto(
          `https://pcmap.place.naver.com/place/${cand.placeId}/home`,
          { waitUntil: 'domcontentloaded', timeout: 22000 },
        );
        await detailPage.waitForTimeout(1300);

        const homeMeta = await this.extractDetailFromFrame(
          detailPage.mainFrame(),
          cand.placeId,
        );

        const netData = this.interceptedPlaces.get(cand.placeId);
        const nameKo =
          homeMeta.nameKo ||
          cand.nameKo ||
          netData?.name ||
          `Place ${cand.placeId}`;
        const categoryKo =
          homeMeta.categoryKo ||
          cand.categoryKo ||
          netData?.category ||
          task.ko;
        const roadAddressKo = homeMeta.roadAddressKo || cand.roadAddressKo || netData?.roadAddress;
        const addressKo =
          homeMeta.addressKo ||
          cand.addressKo ||
          netData?.address ||
          roadAddressKo;
        const phone = homeMeta.phone || cand.phone || netData?.phone;
        const businessHours =
          homeMeta.businessHours || cand.businessHours || netData?.businessHours;
        const rating = homeMeta.rating || cand.rating || netData?.rating;
        const reviewCount =
          homeMeta.reviewCount || cand.reviewCount || netData?.reviewCount;
        const descriptionKo =
          homeMeta.descriptionKo || cand.descriptionKo || netData?.description;

        // Đảm bảo tọa độ WGS84 hợp lệ (từ Frame / Phase 1 / Network -> Fallback allSearch)
        const homeCoords = normalizeKoreaCoords(homeMeta.rawX, homeMeta.rawY);
        let lat = homeCoords?.lat ?? cand.lat ?? netData?.lat;
        let lng = homeCoords?.lng ?? cand.lng ?? netData?.lng;

        if (lat === undefined || lng === undefined) {
          const fallbackCoords = await this.lookupPlaceCoordsViaAllSearch(
            mapPage,
            cand.placeId,
            nameKo,
            roadAddressKo || addressKo,
          );
          if (fallbackCoords) {
            lat = fallbackCoords.lat;
            lng = fallbackCoords.lng;
          }
        }

        const [nameEnRaw, catTranslated, addressEnRaw, summaryViRaw] =
          await Promise.all([
            this.translateText(nameKo, 'en'),
            this.translateCategory(categoryKo),
            roadAddressKo || addressKo
              ? this.translateText(roadAddressKo || addressKo || '', 'en')
              : Promise.resolve(''),
            descriptionKo
              ? this.translateText(descriptionKo, 'vi')
              : Promise.resolve(''),
          ]);

        const nameEn = (nameEnRaw || nameKo).trim();
        const safeNameEn = toSafeAsciiName(nameEn, `Place_${cand.placeId}`);

        const placeFolderName = `${String(i + 1).padStart(2, '0')}_${safeNameEn}`;
        const placeFolderPath = path.join(
          this.currentJob.outputPath,
          task.groupEn,
          placeFolderName,
        );
        fs.mkdirSync(placeFolderPath, { recursive: true });

        const savedPhotos: NaverMapPhoto[] = [];
        const savedDHashes: bigint[] = [];
        let pinterestSavedForPlace = 0;
        let naverSavedForPlace = 0;
        let filteredOutForPlace = 0;

        // 1. ƯU TIÊN NGUỒN ẢNH PINTEREST GÓC RỘNG TRƯỚC
        if (preferPinterestWidePhotos && !this.stopRequested) {
          try {
            const pinSearch = await this.pinterestSearch.searchPinterestImages({
              nameEn,
              nameKo,
              addressEn: addressEnRaw || undefined,
              addressKo: roadAddressKo || addressKo,
              buildingQuery: this.currentJob.buildingQuery,
              categoryKey: task.key,
              limit: Math.max(maxPhotosPerPlace * 2, 10),
              wideShotOnly,
              aiVerifyWideShot: false,
            });

            const downloadedPins: Array<{
              buffer: Buffer;
              resolvedUrl: string;
              originalUrl: string;
              pinUrl?: string;
            }> = [];

            for (const pin of pinSearch.results) {
              if (this.stopRequested) break;
              if (downloadedPins.length >= Math.min(10, maxPhotosPerPlace * 2)) {
                break;
              }
              const dl = await this.pinterestSearch.resolveAndDownloadBestPinterestImage(
                pin.imageUrl,
              );
              if (dl) {
                downloadedPins.push({
                  buffer: dl.buffer,
                  resolvedUrl: dl.resolvedUrl,
                  originalUrl: pin.highResUrl || pin.imageUrl,
                  pinUrl: pin.pinUrl,
                });
              }
            }

            if (downloadedPins.length > 0) {
              const evalResults = wideShotOnly
                ? await this.pinterestSearch.evaluateWideShotVenueCandidates(
                    downloadedPins.map<WideShotEvaluationCandidate>((d) => ({
                      buffer: d.buffer,
                      source: 'pinterest',
                    })),
                  )
                : downloadedPins.map(() => ({
                    keep: true,
                    score: 70,
                    reason: 'unfiltered',
                  }));

              for (let idx = 0; idx < downloadedPins.length; idx++) {
                if (this.stopRequested || savedPhotos.length >= maxPhotosPerPlace) {
                  break;
                }
                const ev = evalResults[idx];
                if (wideShotOnly && !ev.keep) {
                  filteredOutForPlace += 1;
                  continue;
                }

                const dl = downloadedPins[idx];
                try {
                  const meta = await sharp(dl.buffer).metadata();
                  const width = meta.width || 0;
                  const height = meta.height || 0;
                  if (width < 300 || height < 200) continue;

                  const hash = await this.computeDHash(dl.buffer);
                  if (this.isVisualDuplicate(hash, savedDHashes)) continue;

                  const photoIndex = savedPhotos.length + 1;
                  const fileName = `${safeNameEn}_${String(photoIndex).padStart(2, '0')}.jpg`;
                  const filePath = path.join(placeFolderPath, fileName);

                  const outputBuffer = await sharp(dl.buffer)
                    .rotate()
                    .flatten({ background: '#ffffff' })
                    .jpeg({ quality: 92, mozjpeg: true })
                    .toBuffer();

                  fs.writeFileSync(filePath, outputBuffer);
                  savedDHashes.push(hash);
                  pinterestSavedForPlace += 1;

                  const relFromNaverRoot = path
                    .relative(this.naverOutputRoot, filePath)
                    .replace(/\\/g, '/');

                  savedPhotos.push({
                    photoId: `${cand.placeId}_pin_${photoIndex}_${Date.now()}`,
                    index: photoIndex,
                    fileName,
                    relativePath: relFromNaverRoot,
                    filePath,
                    localUrl: this.buildStaticLocalUrl(relFromNaverRoot),
                    previewUrl: this.buildPreviewUrl(relFromNaverRoot),
                    originalUrl: dl.originalUrl,
                    resolvedUrl: dl.resolvedUrl,
                    width,
                    height,
                    sizeBytes: outputBuffer.length,
                    sizeKB: Math.max(1, Math.round(outputBuffer.length / 1024)),
                    isOfficial: false,
                    source: 'pinterest',
                    wideShotTag: ev.reason,
                    sourcePinUrl: dl.pinUrl,
                  });
                } catch {
                  // skip invalid
                }
              }
            }
          } catch (pinErr) {
            this.logger.debug(
              `Pinterest wide search skipped for "${nameEn}": ${
                pinErr instanceof Error ? pinErr.message : String(pinErr)
              }`,
            );
          }
        }

        // 2. BÙ TỪ NAVER MAP KHÔNG GIAN TỔNG THỂ (외부 / 내부 / 전경 / 업체) NẾU CHƯA ĐỦ SỐ ẢNH
        if (savedPhotos.length < maxPhotosPerPlace && !this.stopRequested) {
          await detailPage.goto(
            `https://pcmap.place.naver.com/place/${cand.placeId}/photo`,
            { waitUntil: 'domcontentloaded', timeout: 22000 },
          );
          await detailPage.waitForTimeout(1500);

          const photoMeta = await this.extractDetailFromFrame(
            detailPage.mainFrame(),
            cand.placeId,
          );
          const allApolloPhotos = Array.from(
            new Set([...homeMeta.apolloPhotos, ...photoMeta.apolloPhotos]),
          );

          const photoCandidates = await this.collectPhotoCandidatesFromFrame(
            detailPage.mainFrame(),
            detailPage,
            cand.seedPhotos,
            netData?.photos || [],
            allApolloPhotos,
            maxPhotosPerPlace,
            preferOfficialPhotos,
            wideShotOnly,
          );

          const needed = maxPhotosPerPlace - savedPhotos.length;
          const naverDownloaded: Array<{
            buffer: Buffer;
            resolvedUrl: string;
            candidate: CandidateImage;
          }> = [];

          for (const candidate of photoCandidates) {
            if (this.stopRequested) break;
            if (naverDownloaded.length >= Math.min(12, Math.max(needed * 2, 6))) {
              break;
            }
            const downloaded = await this.downloadImageBufferWithFallback(
              candidate.originalUrl,
              candidate.rawUrl,
            );
            if (downloaded) {
              naverDownloaded.push({
                buffer: downloaded.buffer,
                resolvedUrl: downloaded.resolvedUrl,
                candidate,
              });
            }
          }

          if (naverDownloaded.length > 0) {
            const evalResults = wideShotOnly
              ? await this.pinterestSearch.evaluateWideShotVenueCandidates(
                  naverDownloaded.map<WideShotEvaluationCandidate>((d) => ({
                    buffer: d.buffer,
                    source: 'naver',
                  })),
                )
              : naverDownloaded.map(() => ({
                  keep: true,
                  score: 70,
                  reason: 'unfiltered',
                }));

            for (let idx = 0; idx < naverDownloaded.length; idx++) {
              if (this.stopRequested || savedPhotos.length >= maxPhotosPerPlace) {
                break;
              }
              const ev = evalResults[idx];
              if (wideShotOnly && !ev.keep) {
                filteredOutForPlace += 1;
                continue;
              }

              const dl = naverDownloaded[idx];
              try {
                const meta = await sharp(dl.buffer).metadata();
                const width = meta.width || 0;
                const height = meta.height || 0;
                if (width < 250 || height < 180) continue;

                const hash = await this.computeDHash(dl.buffer);
                if (
                  preferOfficialPhotos &&
                  this.isVisualDuplicate(hash, savedDHashes)
                ) {
                  continue;
                }

                const photoIndex = savedPhotos.length + 1;
                const fileName = `${safeNameEn}_${String(photoIndex).padStart(2, '0')}.jpg`;
                const filePath = path.join(placeFolderPath, fileName);

                const outputBuffer = await sharp(dl.buffer)
                  .rotate()
                  .flatten({ background: '#ffffff' })
                  .jpeg({ quality: 92, mozjpeg: true })
                  .toBuffer();

                fs.writeFileSync(filePath, outputBuffer);
                savedDHashes.push(hash);
                naverSavedForPlace += 1;

                const relFromNaverRoot = path
                  .relative(this.naverOutputRoot, filePath)
                  .replace(/\\/g, '/');

                savedPhotos.push({
                  photoId: `${cand.placeId}_${photoIndex}_${Date.now()}`,
                  index: photoIndex,
                  fileName,
                  relativePath: relFromNaverRoot,
                  filePath,
                  localUrl: this.buildStaticLocalUrl(relFromNaverRoot),
                  previewUrl: this.buildPreviewUrl(relFromNaverRoot),
                  originalUrl: dl.candidate.originalUrl,
                  resolvedUrl: dl.resolvedUrl,
                  width,
                  height,
                  sizeBytes: outputBuffer.length,
                  sizeKB: Math.max(1, Math.round(outputBuffer.length / 1024)),
                  isOfficial: dl.candidate.isOfficial,
                  source: 'naver',
                  wideShotTag: ev.reason,
                });
              } catch {
                // skip invalid
              }
            }
          }
        }

        this.currentJob.pinterestPhotosCount =
          (this.currentJob.pinterestPhotosCount || 0) + pinterestSavedForPlace;
        this.currentJob.naverPhotosCount =
          (this.currentJob.naverPhotosCount || 0) + naverSavedForPlace;
        this.currentJob.filteredOutCloseupCount =
          (this.currentJob.filteredOutCloseupCount || 0) + filteredOutForPlace;

        const placeResult: NaverMapPlace = {
          placeId: cand.placeId,
          indexInCategory: i + 1,
          selected: true,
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
          reviewCount,
          addressKo,
          roadAddressKo,
          addressEn: addressEnRaw || undefined,
          phone,
          businessHours,
          descriptionKo,
          summaryVi: summaryViRaw || undefined,
          naverUrl: buildNaverPlaceUrl(cand.placeId),
          folderPath: placeFolderPath,
          lat,
          lng,
          photos: savedPhotos,
        };

        this.applyDistanceAndUrlsToPlace(placeResult, this.buildingOrigin);

        this.addLog(
          savedPhotos.length > 0 ? 'success' : 'warn',
          `[${i + 1}] "${nameEn}" (${cand.placeId})${
            placeResult.distanceKm !== undefined
              ? ` • Cách ${placeResult.distanceKm} km (~${placeResult.walkingMinutes}p đi bộ)`
              : ''
          } • ${savedPhotos.length} ảnh (Pinterest: ${pinterestSavedForPlace}, Naver: ${naverSavedForPlace}${
            filteredOutForPlace > 0 ? `, lọc bỏ ${filteredOutForPlace} cận cảnh` : ''
          })`,
        );

        this.pushScrapedPlace(placeResult);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        this.addLog('warn', `Lỗi Pha 2 tại placeId=${cand.placeId}: ${msg}`);
      } finally {
        this.activePlaceIdForIntercept = null;
        this.activePlaceInterceptedPhotos = [];
      }
    }
  }

  private pushScrapedPlace(place: NaverMapPlace) {
    this.currentJob.places.push(place);
    this.currentJob.totalPlacesFound = this.currentJob.places.length;
    this.currentJob.totalPhotosSaved = this.currentJob.places.reduce(
      (sum, p) => sum + p.photos.length,
      0,
    );
    this.writeSummaryJson(this.currentJob);
    this.persistLatestSession();
    this.gateway.emitPlace(place);
    this.emitJobStatus();
  }

  private extractPlaceIdFromUrl(url: string): string | null {
    const match = (url || '').match(/\/place\/(\d+)/i);
    return match ? match[1] : null;
  }

  private async findSearchFrame(
    page: Page,
    timeoutMs = 9000,
  ): Promise<Frame | null> {
    return this.placeScanner.findSearchFrame(page, timeoutMs, this.createNaverHost());
  }

  private async findEntryFrame(
    page: Page,
    timeoutMs = 5000,
  ): Promise<Frame | null> {
    return this.placeScanner.findEntryFrame(page, timeoutMs, this.createNaverHost());
  }

  private async extractDetailFromFrame(frame: Frame, placeId: string) {
    return this.placeScanner.extractDetailFromFrame(frame, placeId);
  }

  private async collectPhotoCandidatesFromFrame(
    frame: Frame,
    page: Page,
    seedPhotos: string[],
    netPhotos: string[],
    apolloPhotos: string[],
    maxPhotosPerPlace: number,
    preferOfficialPhotos: boolean,
    wideShotOnly = true,
  ): Promise<CandidateImage[]> {
    return this.placeScanner.collectPhotoCandidatesFromFrame(frame, page, seedPhotos, netPhotos, apolloPhotos, maxPhotosPerPlace, preferOfficialPhotos, wideShotOnly, this.createNaverHost());
  }

  private async clickChipIfPresent(
    frame: Frame,
    page: Page,
    pattern: RegExp,
  ): Promise<boolean> {
    return this.placeScanner.clickChipIfPresent(frame, page, pattern);
  }

  // ==================== IMAGE DOWNLOAD + DHASH ====================

  private async downloadImageBufferWithFallback(
    originalUrl: string,
    rawUrl: string,
  ): Promise<{ buffer: Buffer; resolvedUrl: string } | null> {
    return this.venueFilter.downloadImageBufferWithFallback(originalUrl, rawUrl);
  }

  private async computeDHash(buffer: Buffer): Promise<bigint> {
    return this.venueFilter.computeDHash(buffer);
  }

  private hammingDistance64(a: bigint, b: bigint): number {
    return this.venueFilter.hammingDistance64(a, b);
  }

  private isVisualDuplicate(hash: bigint, existingHashes: bigint[]): boolean {
    return this.venueFilter.isVisualDuplicate(hash, existingHashes);
  }

  // ==================== PINTEREST INTERACTIVE ACTIONS ====================

  async addPinterestPhotosToPlace(dto: AddPinterestPhotosToPlaceDto): Promise<{
    job: NaverMapJobState;
    previousPhotos: NaverMapPhoto[];
    addedPhotos: NaverMapPhoto[];
  }> {
    const job = this.getJobById(dto.jobId);
    if (!job || !job.jobId) {
      throw new NotFoundException('Không tìm thấy phiên quét Naver Map hiện tại.');
    }
    const place = job.places.find((p) => p.placeId === dto.placeId);
    if (!place) {
      throw new NotFoundException('Không tìm thấy địa điểm cần thêm ảnh Pinterest.');
    }
    if (!Array.isArray(dto.items) || dto.items.length === 0) {
      throw new BadRequestException('Chưa chọn ảnh Pinterest nào.');
    }

    const folderPath =
      place.folderPath ||
      path.join(
        job.outputPath || this.prepareJobOutputFolder('Pinterest_Places'),
        place.categoryGroupEn || 'Custom',
        `${String(place.indexInCategory || 1).padStart(2, '0')}_${place.safeNameEn}`,
      );
    fs.mkdirSync(folderPath, { recursive: true });
    place.folderPath = folderPath;

    const previousPhotos = place.photos.map((ph) => ({ ...ph }));
    const addedPhotos: NaverMapPhoto[] = [];
    let seq = place.photos.length + 1;

    for (const item of dto.items) {
      const targetUrl = item.highResUrl || item.imageUrl;
      const dl =
        await this.pinterestSearch.resolveAndDownloadBestPinterestImage(
          targetUrl,
        );
      if (!dl) continue;

      let fileName = `${place.safeNameEn}_pin_${String(seq).padStart(2, '0')}.jpg`;
      let filePath = path.join(folderPath, fileName);
      while (fs.existsSync(filePath)) {
        seq += 1;
        fileName = `${place.safeNameEn}_pin_${String(seq).padStart(2, '0')}.jpg`;
        filePath = path.join(folderPath, fileName);
      }
      seq += 1;

      const outBuf = await sharp(dl.buffer)
        .rotate()
        .flatten({ background: '#ffffff' })
        .jpeg({ quality: 92, mozjpeg: true })
        .toBuffer();

      fs.writeFileSync(filePath, outBuf);
      const relFromRoot = path
        .relative(this.naverOutputRoot, filePath)
        .replace(/\\/g, '/');

      addedPhotos.push({
        photoId: `${place.placeId}_pin_${Date.now()}_${addedPhotos.length}`,
        index:
          dto.mode === 'replace'
            ? addedPhotos.length + 1
            : place.photos.length + addedPhotos.length + 1,
        fileName,
        relativePath: relFromRoot,
        filePath,
        localUrl: this.buildStaticLocalUrl(relFromRoot),
        previewUrl: this.buildPreviewUrl(relFromRoot),
        originalUrl: dl.resolvedUrl,
        resolvedUrl: dl.resolvedUrl,
        width: dl.width,
        height: dl.height,
        sizeBytes: outBuf.length,
        sizeKB: Math.max(1, Math.round(outBuf.length / 1024)),
        isOfficial: false,
        source: 'pinterest',
        wideShotTag: item.wideShotReason || 'pinterest_manual',
        sourcePinUrl: item.pinUrl,
      });
    }

    if (addedPhotos.length === 0) {
      throw new BadRequestException(
        'Không tải được ảnh Pinterest hợp lệ (link bị chặn hoặc kích thước quá nhỏ).',
      );
    }

    if (dto.mode === 'replace') {
      place.photos = addedPhotos;
    } else {
      place.photos = [...place.photos, ...addedPhotos];
    }

    job.totalPhotosSaved = job.places.reduce(
      (sum, p) => sum + p.photos.length,
      0,
    );
    job.pinterestPhotosCount = job.places.reduce(
      (sum, p) =>
        sum + p.photos.filter((ph) => ph.source === 'pinterest').length,
      0,
    );
    job.naverPhotosCount = job.places.reduce(
      (sum, p) =>
        sum + p.photos.filter((ph) => ph.source !== 'pinterest').length,
      0,
    );

    if (job.outputPath) this.writeSummaryJson(job);
    this.persistLatestSession();
    this.addLog(
      'success',
      `📌 Pinterest (${dto.mode === 'replace' ? 'Thay thế' : 'Thêm'}): đã lưu ${addedPhotos.length} ảnh góc rộng cho "${place.nameEn}".`,
    );
    this.emitJobStatus();

    this.activityLog?.record({
      step: 'naver-map',
      toolName: 'Tìm ảnh Pinterest cho địa điểm',
      targetName: place.nameEn,
      outputDir: folderPath,
      statsText: `${dto.mode === 'replace' ? 'Thay thế' : 'Thêm'} ${addedPhotos.length} ảnh Pinterest góc rộng`,
      durationSec: 0,
      status: 'success',
    });

    return { job, previousPhotos, addedPhotos };
  }

  restorePlacePhotos(dto: RestorePlacePhotosDto): NaverMapJobState {
    const job = this.getJobById(dto.jobId);
    if (!job || !job.jobId) {
      throw new NotFoundException('Không tìm thấy phiên quét.');
    }
    const place = job.places.find((p) => p.placeId === dto.placeId);
    if (!place) {
      throw new NotFoundException('Không tìm thấy địa điểm.');
    }

    place.photos = Array.isArray(dto.photos)
      ? dto.photos.map((ph) => ({ ...ph }))
      : [];

    if (Array.isArray(dto.removeAddedFilePaths)) {
      for (const fp of dto.removeAddedFilePaths) {
        if (!fp) continue;
        const resolved = path.resolve(fp);
        if (
          resolved.startsWith(this.naverOutputRoot + path.sep) &&
          fs.existsSync(resolved)
        ) {
          fs.unlinkSync(resolved);
        }
      }
    }

    job.totalPhotosSaved = job.places.reduce(
      (sum, p) => sum + p.photos.length,
      0,
    );
    if (job.outputPath) this.writeSummaryJson(job);
    this.persistLatestSession();
    this.emitJobStatus();
    return job;
  }

  async addCustomPinterestPlace(dto: AddCustomPinterestPlaceDto): Promise<{
    job: NaverMapJobState;
    place: NaverMapPlace;
  }> {
    const cleanNameEn = (dto.placeNameEn || '').trim();
    if (!cleanNameEn) {
      throw new BadRequestException(
        'Vui lòng nhập tên Tiếng Anh cho địa điểm Pinterest.',
      );
    }
    if (!Array.isArray(dto.items) || dto.items.length === 0) {
      throw new BadRequestException('Chưa chọn ảnh Pinterest nào.');
    }

    if (!this.currentJob.jobId) {
      const outDir = this.prepareJobOutputFolder('Pinterest_Search');
      this.currentJob = {
        ...EMPTY_JOB(),
        jobId: `pinterest_${Date.now()}`,
        status: 'completed',
        buildingQuery: dto.searchQuery || cleanNameEn,
        buildingNameEn: cleanNameEn,
        outputPath: outDir,
        step: 'Tìm kiếm ảnh góc rộng từ Pinterest Web',
        startedAt: Date.now(),
        completedAt: Date.now(),
      };
      this.jobs.set(this.currentJob.jobId, this.currentJob);
    }

    const job = this.getJobById(dto.jobId) || this.currentJob;
    if (!job.outputPath) {
      job.outputPath = this.prepareJobOutputFolder(
        job.buildingNameEn || 'Pinterest_Search',
      );
    }

    const placeId = `pin_custom_${Date.now()}`;
    const safeNameEn = toSafeAsciiName(cleanNameEn, `Pinterest_${Date.now()}`);
    const existingPinPlaces = job.places.filter(
      (p) => p.categoryKey === 'pinterest_custom',
    ).length;
    const indexInCategory = existingPinPlaces + 1;
    const placeFolderPath = path.join(
      job.outputPath,
      'Pinterest_Custom',
      `${String(indexInCategory).padStart(2, '0')}_${safeNameEn}`,
    );
    fs.mkdirSync(placeFolderPath, { recursive: true });

    const savedPhotos: NaverMapPhoto[] = [];
    for (const item of dto.items) {
      const dl =
        await this.pinterestSearch.resolveAndDownloadBestPinterestImage(
          item.highResUrl || item.imageUrl,
        );
      if (!dl) continue;

      const idx = savedPhotos.length + 1;
      const fileName = `${safeNameEn}_${String(idx).padStart(2, '0')}.jpg`;
      const filePath = path.join(placeFolderPath, fileName);
      const outBuf = await sharp(dl.buffer)
        .rotate()
        .flatten({ background: '#ffffff' })
        .jpeg({ quality: 92, mozjpeg: true })
        .toBuffer();
      fs.writeFileSync(filePath, outBuf);

      const relFromRoot = path
        .relative(this.naverOutputRoot, filePath)
        .replace(/\\/g, '/');

      savedPhotos.push({
        photoId: `${placeId}_${idx}_${Date.now()}`,
        index: idx,
        fileName,
        relativePath: relFromRoot,
        filePath,
        localUrl: this.buildStaticLocalUrl(relFromRoot),
        previewUrl: this.buildPreviewUrl(relFromRoot),
        originalUrl: dl.resolvedUrl,
        resolvedUrl: dl.resolvedUrl,
        width: dl.width,
        height: dl.height,
        sizeBytes: outBuf.length,
        sizeKB: Math.max(1, Math.round(outBuf.length / 1024)),
        isOfficial: false,
        source: 'pinterest',
        wideShotTag: item.wideShotReason || 'pinterest_web',
        sourcePinUrl: item.pinUrl,
      });
    }

    if (savedPhotos.length === 0) {
      throw new BadRequestException(
        'Không tải được ảnh Pinterest hợp lệ nào cho địa điểm này.',
      );
    }

    const newPlace: NaverMapPlace = {
      placeId,
      indexInCategory,
      selected: true,
      categoryKey: 'pinterest_custom',
      categoryGroupEn: 'Pinterest_Custom',
      categoryGroupVi: '📌 Pinterest Tự do',
      nameKo: dto.searchQuery || cleanNameEn,
      nameEn: cleanNameEn,
      safeNameEn,
      categoryKo: 'Pinterest',
      categoryEn: 'Pinterest Wide View',
      categoryVi: 'Ảnh Pinterest góc rộng',
      summaryVi: dto.searchQuery
        ? `Tìm tự do trên Pinterest Web (${dto.searchQuery})`
        : 'Tìm tự do trên Pinterest Web',
      naverUrl:
        savedPhotos[0]?.sourcePinUrl ||
        `https://www.pinterest.com/search/pins/?q=${encodeURIComponent(dto.searchQuery || cleanNameEn)}`,
      folderPath: placeFolderPath,
      photos: savedPhotos,
    };

    job.places.push(newPlace);
    job.totalPlacesFound = job.places.length;
    job.totalPhotosSaved = job.places.reduce((s, p) => s + p.photos.length, 0);
    job.pinterestPhotosCount = job.places.reduce(
      (s, p) => s + p.photos.filter((ph) => ph.source === 'pinterest').length,
      0,
    );

    this.writeSummaryJson(job);
    this.persistLatestSession();
    this.addLog(
      'success',
      `🔎 Đã tạo mục Pinterest "${cleanNameEn}" với ${savedPhotos.length} ảnh .jpg góc rộng.`,
    );
    this.emitJobStatus();

    this.activityLog?.record({
      step: 'naver-map',
      toolName: 'Tìm tự do Pinterest Web',
      targetName: cleanNameEn,
      inputSummary: dto.searchQuery || cleanNameEn,
      outputDir: placeFolderPath,
      statsText: `${savedPhotos.length} ảnh Pinterest góc rộng`,
      durationSec: 0,
      status: 'success',
    });

    return { job, place: newPlace };
  }

  private writeSummaryJson(job: NaverMapJobState) {
    if (!job.outputPath) return;
    try {
      const summaryPath = path.join(job.outputPath, 'places_summary.json');
      const payload = {
        jobId: job.jobId,
        mapProvider: job.mapProvider || 'naver',
        mode: job.mode,
        buildingQuery: job.buildingQuery,
        parsedInputKeyword: job.parsedInputKeyword,
        buildingNameEn: job.buildingNameEn,
        radiusKm: job.radiusKm,
        countryOrCityHint: job.countryOrCityHint,
        buildingCoords: job.buildingCoords,
        buildingOrigin: job.buildingOrigin,
        totalPlacesFound: job.totalPlacesFound,
        totalPhotosSaved: job.totalPhotosSaved,
        pinterestPhotosCount: job.pinterestPhotosCount || 0,
        naverPhotosCount: job.naverPhotosCount || 0,
        googlePhotosCount: job.googlePhotosCount || 0,
        filteredOutCloseupCount: job.filteredOutCloseupCount || 0,
        updatedAt: new Date().toISOString(),
        places: job.places.map((p) => ({
          placeId: p.placeId,
          indexInCategory: p.indexInCategory,
          selected: p.selected,
          mapProvider: p.mapProvider || job.mapProvider || 'naver',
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
          roadAddressKo: p.roadAddressKo,
          addressEn: p.addressEn,
          phone: p.phone,
          businessHours: p.businessHours,
          descriptionKo: p.descriptionKo,
          summaryVi: p.summaryVi,
          lat: p.lat,
          lng: p.lng,
          distanceMeters: p.distanceMeters,
          distanceKm: p.distanceKm,
          walkingDistanceKm: p.walkingDistanceKm,
          walkingMinutes: p.walkingMinutes,
          naverUrl: p.naverUrl,
          naverDirectionsUrl: p.naverDirectionsUrl,
          googleMapsUrl: p.googleMapsUrl,
          googleDirectionsUrl: p.googleDirectionsUrl,
          photos: p.photos.map((ph) => ({
            photoId: ph.photoId,
            index: ph.index,
            fileName: ph.fileName,
            relativePath: ph.relativePath,
            localUrl: ph.localUrl,
            previewUrl: ph.previewUrl,
            originalUrl: ph.originalUrl,
            width: ph.width,
            height: ph.height,
            sizeBytes: ph.sizeBytes,
            sizeKB: ph.sizeKB,
            isOfficial: ph.isOfficial,
            source: ph.source,
            wideShotTag: ph.wideShotTag,
            sourcePinUrl: ph.sourcePinUrl,
          })),
        })),
      };
      fs.writeFileSync(summaryPath, JSON.stringify(payload, null, 2), 'utf-8');
    } catch {
      // ignore
    }
  }
}
