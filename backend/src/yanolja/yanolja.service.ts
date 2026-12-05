import {
  BadRequestException,
  Injectable,
  Logger,
  Optional,
} from '@nestjs/common';
import axios from 'axios';
import * as fs from 'fs';
import * as path from 'path';
import { BrowserContext, chromium, Page } from 'playwright';
import sharp from 'sharp';
import { ActivityLogService } from '../activity-log/activity-log.service';
import {
  CHROME_CACHE_CAP_ARGS,
  resolveAppProfileDir,
} from '../common/chrome-profile.util';
import { FolderTranslatorService } from '../image-tools/folder-translator.service';
import { OvernightModeService } from '../overnight-mode/overnight-mode.service';
import {
  getNextSequenceStartInDir,
  reserveUniqueFileName,
  resolveUnifiedCategoryFolder,
} from '../scraper/utils/category-merge.util';
import { YanoljaGateway } from './yanolja.gateway';
import {
  StartYanoljaDto,
  YanoljaBatchRunOptions,
  YanoljaDownloadedImage,
  YanoljaGroupProgress,
  YanoljaJobState,
  YanoljaLogEntry,
} from './yanolja.types';

interface ExtractedModalItem {
  kind: 'heading' | 'image';
  absTop: number;
  left: number;
  text?: string;
  src?: string;
}

interface ModalMeta {
  isOpen: boolean;
  hotelName: string;
  expectedTotalPhotos?: number;
  pills: Array<{ label: string; count?: number; index: number }>;
  scrollHeight: number;
  clientHeight: number;
}

interface CollectedGroupTemp {
  rawTitle: string;
  baseName: string;
  expectedCount?: number;
  urls: Map<string, string>;
  firstAbsTop: number;
}

@Injectable()
export class YanoljaService {
  private readonly logger = new Logger(YanoljaService.name);
  readonly downloadsRoot = path.resolve(process.cwd(), 'downloads');
  private readonly chromeProfileDir = resolveAppProfileDir(
    'yanolja-chrome-profile',
  );

  private currentJob: YanoljaJobState | null = null;
  private jobHistory = new Map<string, YanoljaJobState>();
  private activeContext: BrowserContext | null = null;
  private abortController: AbortController | null = null;
  private manualResumeResolver: (() => void) | null = null;
  private pauseRequested = false;
  private pauseResumeResolver: (() => void) | null = null;
  private activeBatchOptions: YanoljaBatchRunOptions | null = null;

  constructor(
    private readonly gateway: YanoljaGateway,
    private readonly folderTranslator: FolderTranslatorService,
    @Optional() private readonly activityLog?: ActivityLogService,
    @Optional() private readonly overnightMode?: OvernightModeService,
  ) {
    fs.mkdirSync(this.downloadsRoot, { recursive: true });
    fs.mkdirSync(this.chromeProfileDir, { recursive: true });
    this.gateway.registerStateProvider(() => this.currentJob);
  }

  getCurrentJob(): YanoljaJobState | null {
    return this.currentJob;
  }

  getJobById(jobId: string): YanoljaJobState | null {
    if (this.currentJob?.jobId === jobId) return this.currentJob;
    return this.jobHistory.get(jobId) || null;
  }

  async startJob(dto: StartYanoljaDto): Promise<YanoljaJobState> {
    if (
      this.currentJob?.status === 'running' ||
      this.currentJob?.status === 'paused' ||
      this.currentJob?.status === 'waiting_verification'
    ) {
      throw new BadRequestException(
        'Đang có một tiến trình tải NOL Yanolja chạy. Vui lòng chờ hoàn tất hoặc bấm Dừng.',
      );
    }

    const parsedUrl = this.validateUrl(dto.url);
    const preserveOriginal = dto.preserveOriginal ?? true;
    const convertToJpg = preserveOriginal ? false : (dto.convertToJpg ?? false);
    const keepCountInFolderName = dto.keepCountInFolderName ?? true;

    const jobId = `yanolja_${Date.now()}`;
    const job: YanoljaJobState = {
      jobId,
      url: parsedUrl.toString(),
      status: 'running',
      step: 'Đang mở cửa sổ Google Chrome thật...',
      hotelName: '',
      hotelFolder: '',
      outputPath: '',
      groups: [],
      totalImages: 0,
      downloadedImages: 0,
      failedImages: 0,
      totalBytes: 0,
      logs: [],
      startedAt: Date.now(),
    };

    this.currentJob = job;
    this.jobHistory.set(jobId, job);
    this.abortController = new AbortController();
    this.manualResumeResolver = null;
    this.pauseRequested = false;
    this.pauseResumeResolver = null;

    this.gateway.emitStatus({ ...job });
    this.addLog('info', 'Khởi động công cụ tải ảnh gốc NOL Yanolja (Chrome Visual Mode)...');
    this.addLog(
      'info',
      preserveOriginal
        ? 'Chế độ tải File Hình Gốc nguyên bản: BẬT (Không nén / giữ nguyên định dạng gốc)'
        : convertToJpg
          ? 'Chế độ tùy chọn: Chuyển sang .JPG nếu file gốc là WebP/PNG'
          : 'Chế độ giữ nguyên định dạng tải về: BẬT',
    );

    void this.runPipeline(job, {
      preserveOriginal,
      convertToJpg,
      keepCountInFolderName,
    });

    return job;
  }

  async runForBatch(
    dto: StartYanoljaDto,
    batchOptions: YanoljaBatchRunOptions,
  ): Promise<YanoljaJobState> {
    if (
      this.currentJob?.status === 'running' ||
      this.currentJob?.status === 'paused' ||
      this.currentJob?.status === 'waiting_verification'
    ) {
      throw new BadRequestException(
        'Đang có một tiến trình tải NOL Yanolja chạy. Vui lòng chờ hoàn tất hoặc bấm Dừng.',
      );
    }

    const parsedUrl = this.validateUrl(dto.url);
    const preserveOriginal = dto.preserveOriginal ?? true;
    const convertToJpg = preserveOriginal ? false : (dto.convertToJpg ?? false);
    const keepCountInFolderName = false;

    const jobId = `yanolja_batch_${Date.now()}`;
    const job: YanoljaJobState = {
      jobId,
      url: parsedUrl.toString(),
      status: 'running',
      step: 'Đang mở cửa sổ Google Chrome thật...',
      hotelName: '',
      hotelFolder: '',
      outputPath: '',
      groups: [],
      totalImages: 0,
      downloadedImages: 0,
      failedImages: 0,
      totalBytes: 0,
      logs: [],
      startedAt: Date.now(),
    };

    this.currentJob = job;
    this.jobHistory.set(jobId, job);
    this.abortController = new AbortController();
    this.manualResumeResolver = null;
    this.pauseRequested = false;
    this.pauseResumeResolver = null;
    this.activeBatchOptions = batchOptions;

    this.gateway.emitStatus({ ...job });
    this.addLog(
      'info',
      'Khởi động NOL Yanolja (Batch Mode — tự động dịch & gộp chung 1 thư mục)...',
    );

    try {
      await this.runPipeline(job, {
        preserveOriginal,
        convertToJpg,
        keepCountInFolderName,
        batchOptions,
      });
      return job;
    } finally {
      this.activeBatchOptions = null;
    }
  }

  pauseJob(): { paused: boolean; message: string } {
    if (!this.currentJob || this.currentJob.status !== 'running') {
      return { paused: false, message: 'Không có tiến trình nào đang chạy.' };
    }
    this.pauseRequested = true;
    this.currentJob.status = 'paused';
    this.currentJob.step = 'Đã tạm dừng';
    this.gateway.emitStatus({ ...this.currentJob });
    this.addLog('warn', 'Người dùng đã tạm dừng tiến trình.');
    return { paused: true, message: 'Đã tạm dừng.' };
  }

  resumeJob(): { resumed: boolean; message: string } {
    if (!this.currentJob || this.currentJob.status !== 'paused') {
      return { resumed: false, message: 'Tiến trình không ở trạng thái tạm dừng.' };
    }
    this.pauseRequested = false;
    this.currentJob.status = 'running';
    this.currentJob.step = 'Đang tiếp tục...';
    if (this.pauseResumeResolver) {
      const res = this.pauseResumeResolver;
      this.pauseResumeResolver = null;
      res();
    }
    this.gateway.emitStatus({ ...this.currentJob });
    this.addLog('info', 'Tiếp tục tiến trình NOL Yanolja...');
    return { resumed: true, message: 'Đang chạy tiếp...' };
  }

  confirmVerificationDone(): { resumed: boolean; message: string } {
    if (
      !this.currentJob ||
      this.currentJob.status !== 'waiting_verification'
    ) {
      return {
        resumed: false,
        message: 'Tiến trình không ở trạng thái chờ xác minh.',
      };
    }

    this.addLog(
      'info',
      'Đã nhận xác nhận từ người dùng — tiếp tục kiểm tra trang NOL Yanolja...',
    );
    if (this.manualResumeResolver) {
      const resolve = this.manualResumeResolver;
      this.manualResumeResolver = null;
      resolve();
    }
    return { resumed: true, message: 'Đang tiếp tục...' };
  }

  async stopJob(): Promise<{ stopped: boolean; message: string }> {
    if (
      !this.currentJob ||
      (this.currentJob.status !== 'running' &&
        this.currentJob.status !== 'paused' &&
        this.currentJob.status !== 'waiting_verification')
    ) {
      return { stopped: false, message: 'Không có tiến trình nào đang chạy.' };
    }

    this.addLog('warn', 'Đang dừng tiến trình NOL Yanolja theo yêu cầu...');
    this.pauseRequested = false;
    this.abortController?.abort();

    if (this.pauseResumeResolver) {
      const r = this.pauseResumeResolver;
      this.pauseResumeResolver = null;
      r();
    }
    if (this.manualResumeResolver) {
      const r = this.manualResumeResolver;
      this.manualResumeResolver = null;
      r();
    }

    if (this.activeContext) {
      await this.activeContext.close().catch(() => undefined);
      this.activeContext = null;
    }

    this.currentJob.status = 'stopped';
    this.currentJob.step = 'Đã dừng theo yêu cầu';
    this.currentJob.completedAt = Date.now();
    this.gateway.emitStatus({ ...this.currentJob });

    return { stopped: true, message: 'Đã dừng tiến trình.' };
  }

  private validateUrl(rawUrl: string): URL {
    if (!rawUrl || !rawUrl.trim()) {
      throw new BadRequestException('Vui lòng nhập đường dẫn NOL Yanolja.');
    }
    let parsed: URL;
    try {
      parsed = new URL(rawUrl.trim());
    } catch {
      throw new BadRequestException('Đường dẫn URL không hợp lệ.');
    }
    if (!['http:', 'https:'].includes(parsed.protocol)) {
      throw new BadRequestException('URL phải sử dụng HTTP hoặc HTTPS.');
    }
    if (!parsed.hostname.toLowerCase().includes('yanolja.com')) {
      throw new BadRequestException(
        'URL phải thuộc hệ thống NOL Yanolja (ví dụ: nol.yanolja.com).',
      );
    }
    return parsed;
  }

  private sanitizeFolderNameNfc(raw: string, fallback = 'Folder'): string {
    const cleaned = (raw || '')
      .normalize('NFC')
      .replace(/[\\/:*?"<>|]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .replace(/\.+$/g, '');
    return cleaned || fallback;
  }

  private splitGroupNameAndCount(rawTitle: string): {
    baseName: string;
    expectedCount?: number;
  } {
    const norm = (rawTitle || '').normalize('NFC').replace(/\s+/g, ' ').trim();
    const mParens = norm.match(/^(.*?)\s*\((\d+)\)\s*$/);
    if (mParens) {
      return {
        baseName: mParens[1].trim() || norm,
        expectedCount: Number(mParens[2]),
      };
    }
    const mTail = norm.match(/^(대표사진)\s+(\d+)\s*$/);
    if (mTail) {
      return {
        baseName: mTail[1],
        expectedCount: Number(mTail[2]),
      };
    }
    return { baseName: norm };
  }

  private buildCanonicalKey(rawUrl: string): string {
    const candidates = this.resolveOriginalYanoljaUrl(rawUrl);
    const first = candidates[0] || rawUrl;
    return first.split('?')[0].split('#')[0].trim();
  }

  resolveOriginalYanoljaUrl(rawUrl: string): string[] {
    const out: string[] = [];
    const pushUnique = (u: string) => {
      const clean = (u || '').trim();
      if (clean && /^https?:\/\//i.test(clean) && !out.includes(clean)) {
        out.push(clean);
      }
    };

    if (!rawUrl) return out;
    let working = rawUrl.trim();
    if (working.startsWith('//')) {
      working = `https:${working}`;
    }

    // 1. Gỡ bọc Next.js Image Optimizer (/_next/image?url=...)
    try {
      const u = new URL(working, 'https://nol.yanolja.com');
      if (u.pathname.includes('/_next/image')) {
        const inner = u.searchParams.get('url');
        if (inner) {
          working = decodeURIComponent(inner).trim();
          if (working.startsWith('//')) working = `https:${working}`;
        }
      }
    } catch {
      // Giữ working hiện tại
    }

    // 2. Xóa bỏ query string giảm chất lượng
    let cleanNoQuery = working.split('#')[0];
    try {
      const u2 = new URL(working);
      u2.search = '';
      u2.hash = '';
      cleanNoQuery = u2.toString();
    } catch {
      const qIdx = cleanNoQuery.indexOf('?');
      if (qIdx >= 0) cleanNoQuery = cleanNoQuery.slice(0, qIdx);
    }

    // 3. Xử lý CDN Yanolja (/v5/YYYY/MM/DD/HH/<width>/<hash>.<ext> hoặc các segment resize)
    const widthSegmentMatch = cleanNoQuery.match(
      /^(https?:\/\/[^/]+\/v\d+\/\d{4}\/\d{2}\/\d{2}\/\d{2})\/(\d{2,5})\/([^/?#]+)$/i,
    );
    if (widthSegmentMatch) {
      const prefix = widthSegmentMatch[1];
      const filePart = widthSegmentMatch[3];
      pushUnique(`${prefix}/${filePart}`);
      pushUnique(`${prefix}/1280/${filePart}`);
      pushUnique(cleanNoQuery);
      pushUnique(working);
      return out;
    }

    // Một số path yaimg khác có dạng .../<width>/<hash>.<ext>
    const generalYaimgWidth = cleanNoQuery.match(
      /^(https?:\/\/yaimg\.yanolja\.com\/.+?)\/(\d{3,4})\/([^/?#]+\.[a-z0-9]{2,5})$/i,
    );
    if (generalYaimgWidth) {
      const prefix = generalYaimgWidth[1];
      const filePart = generalYaimgWidth[3];
      pushUnique(`${prefix}/${filePart}`);
      pushUnique(`${prefix}/1280/${filePart}`);
      pushUnique(cleanNoQuery);
      pushUnique(working);
      return out;
    }

    // 4. Xử lý đường dẫn chứa /resize/
    if (/\/resize\//i.test(cleanNoQuery)) {
      pushUnique(cleanNoQuery.replace(/\/resize\//i, '/'));
    }

    pushUnique(cleanNoQuery);
    pushUnique(working);
    return out;
  }

  private getFileKeyFromUrl(rawUrl: string): string {
    const clean = (rawUrl || '').split('?')[0].split('#')[0];
    const parts = clean.split('/').filter(Boolean);
    const last = parts[parts.length - 1] || '';
    return last.replace(/\.[a-z0-9]{2,5}$/i, '').toLowerCase();
  }

  private addLog(level: YanoljaLogEntry['level'], message: string) {
    if (!this.currentJob) return;
    const entry: YanoljaLogEntry = {
      timestamp: new Date().toLocaleTimeString('vi-VN', { hour12: false }),
      level,
      message,
    };
    this.currentJob.logs.push(entry);
    if (this.currentJob.logs.length > 500) {
      this.currentJob.logs.shift();
    }
    this.gateway.emitLog(entry);
    this.activeBatchOptions?.onLog?.(entry);
  }

  private updateStep(step: string) {
    if (!this.currentJob) return;
    this.currentJob.step = step;
    this.gateway.emitStatus({ ...this.currentJob });
    this.activeBatchOptions?.onStep?.(step);
  }

  private async checkPauseOrStop() {
    if (this.abortController?.signal.aborted) {
      throw new Error('Đã dừng theo yêu cầu người dùng.');
    }
    while (this.pauseRequested) {
      await new Promise<void>((resolve) => {
        this.pauseResumeResolver = resolve;
      });
      if (this.abortController?.signal.aborted) {
        throw new Error('Đã dừng theo yêu cầu người dùng.');
      }
    }
  }

  private async interruptibleSleep(ms: number) {
    const end = Date.now() + Math.max(0, ms);
    while (Date.now() < end) {
      await this.checkPauseOrStop();
      await new Promise((r) => setTimeout(r, Math.min(250, end - Date.now())));
    }
  }

  private async launchRealChrome(): Promise<BrowserContext> {
    const launchOptions = {
      headless: false,
      viewport: null as null,
      ignoreDefaultArgs: ['--enable-automation'],
      args: [
        '--start-maximized',
        '--disable-blink-features=AutomationControlled',
        '--no-first-run',
        '--no-default-browser-check',
        '--lang=ko-KR',
        ...CHROME_CACHE_CAP_ARGS,
      ],
    };

    try {
      const ctx = await chromium.launchPersistentContext(this.chromeProfileDir, {
        ...launchOptions,
        channel: 'chrome',
      });
      await ctx.addInitScript(() => {
        Object.defineProperty(navigator, 'webdriver', { get: () => undefined });
      });
      return ctx;
    } catch (err) {
      this.addLog(
        'warn',
        `Không mở được Chrome channel chuẩn (${
          err instanceof Error ? err.message : String(err)
        }), chuyển sang Chromium đi kèm...`,
      );
      const ctx = await chromium.launchPersistentContext(
        this.chromeProfileDir,
        launchOptions,
      );
      await ctx.addInitScript(() => {
        Object.defineProperty(navigator, 'webdriver', { get: () => undefined });
      });
      return ctx;
    }
  }

  private async detectBotChallenge(page: Page): Promise<boolean> {
    return page
      .evaluate(() => {
        const txt = (document.body?.innerText || '').toLowerCase();
        const title = (document.title || '').toLowerCase();
        const hasPhotos =
          document.querySelectorAll('img').length >= 4 ||
          txt.includes('전체 사진') ||
          txt.includes('대표사진');
        if (hasPhotos) return false;
        return (
          /로봇이 아닙니다|보안 확인|자동화된 접근|비정상적인 접근|just a moment|verify you are human|captcha|access denied/.test(
            `${title} ${txt}`,
          ) || !!document.querySelector('#captcha, .g-recaptcha, iframe[src*="captcha"]')
        );
      })
      .catch(() => false);
  }

  private async waitIfVerificationRequired(
    page: Page,
    job: YanoljaJobState,
  ): Promise<void> {
    if (!(await this.detectBotChallenge(page))) return;

    job.status = 'waiting_verification';
    job.step =
      'Phát hiện màn hình xác minh trên NOL Yanolja! Hãy thao tác trực tiếp trên Chrome rồi bấm Tiếp tục.';
    this.gateway.emitStatus({ ...job });
    this.activeBatchOptions?.onVerificationChange?.(true, job.step);
    this.addLog(
      'warn',
      'Phát hiện xác minh/CAPTCHA trên NOL Yanolja. Giữ nguyên cửa sổ Chrome để bạn xử lý...',
    );

    const maxWaitMs = 5 * 60 * 1000;
    const deadline = Date.now() + maxWaitMs;
    while (Date.now() < deadline) {
      try {
        await this.checkPauseOrStop();
      } catch (err) {
        this.activeBatchOptions?.onVerificationChange?.(false);
        throw err;
      }

      let manualTriggered = false;
      await Promise.race([
        new Promise<void>((resolve) => {
          this.manualResumeResolver = () => {
            manualTriggered = true;
            resolve();
          };
          setTimeout(resolve, 2000);
        }),
      ]);
      this.manualResumeResolver = null;

      try {
        await this.checkPauseOrStop();
      } catch (err) {
        this.activeBatchOptions?.onVerificationChange?.(false);
        throw err;
      }
      const stillBlocked = await this.detectBotChallenge(page);
      if (!stillBlocked || manualTriggered) {
        if (!stillBlocked) break;
        this.addLog(
          'warn',
          'Trang vẫn đang ở màn hình xác minh, tiếp tục giữ Chrome chờ...',
        );
      }
    }

    job.status = 'running';
    this.activeBatchOptions?.onVerificationChange?.(false);
    this.gateway.emitStatus({ ...job });
    this.addLog('success', 'Đã vượt qua màn hình xác minh, tiếp tục cào ảnh...');
  }

  private parseJsonAndExtractApiData(
    payloads: any[],
    nextData: any,
    nextFChunks: string[],
  ): {
    hotelName: string;
    apiGroups: CollectedGroupTemp[];
    apiUrlByFileKey: Map<string, string>;
  } {
    const apiUrlByFileKey = new Map<string, string>();
    const groupMap = new Map<string, CollectedGroupTemp>();
    let hotelName = '';

    const registerUrl = (rawUrl: string) => {
      const candidates = this.resolveOriginalYanoljaUrl(rawUrl);
      const best = candidates[0] || rawUrl;
      const key = this.getFileKeyFromUrl(best);
      if (key && best && !apiUrlByFileKey.has(key)) {
        apiUrlByFileKey.set(key, best);
      }
      return best;
    };

    const addToGroup = (groupTitle: string, urls: string[]) => {
      if (!groupTitle || urls.length === 0) return;
      const normTitle = groupTitle.normalize('NFC').replace(/\s+/g, ' ').trim();
      const { baseName, expectedCount } = this.splitGroupNameAndCount(normTitle);
      const key = baseName.toLowerCase();
      let g = groupMap.get(key);
      if (!g) {
        g = {
          rawTitle: normTitle,
          baseName,
          expectedCount,
          urls: new Map(),
          firstAbsTop: Number.MAX_SAFE_INTEGER,
        };
        groupMap.set(key, g);
      }
      for (const u of urls) {
        const best = registerUrl(u);
        const cKey = this.buildCanonicalKey(best);
        if (!g.urls.has(cKey)) {
          g.urls.set(cKey, best);
        }
      }
    };

    const extractUrlsFromArray = (arr: any[]): string[] => {
      const urls: string[] = [];
      for (const item of arr) {
        if (typeof item === 'string' && /^https?:\/\/.+yanolja/i.test(item)) {
          urls.push(item);
        } else if (item && typeof item === 'object') {
          const candidate =
            item.originUrl ||
            item.originalUrl ||
            item.url ||
            item.imageUrl ||
            item.imgUrl ||
            item.src ||
            item.path;
          if (typeof candidate === 'string' && /^https?:\/\//i.test(candidate)) {
            urls.push(candidate);
          }
        }
      }
      return urls;
    };

    const visitObject = (obj: any, depth = 0) => {
      if (!obj || typeof obj !== 'object' || depth > 14) return;
      if (Array.isArray(obj)) {
        for (const el of obj) {
          visitObject(el, depth + 1);
        }
        return;
      }

      if (
        !hotelName &&
        typeof obj.name === 'string' &&
        (obj.propertyId || obj.stayId || obj.placeId || obj.rooms)
      ) {
        hotelName = obj.name;
      }
      if (!hotelName && typeof obj.propertyName === 'string') {
        hotelName = obj.propertyName;
      }

      // Nhóm ảnh phòng
      const rName =
        obj.roomName ||
        obj.roomTypeName ||
        (obj.roomType && obj.roomType.name) ||
        (Array.isArray(obj.images) || Array.isArray(obj.photos) || Array.isArray(obj.roomImages)
          ? obj.name || obj.title || obj.categoryName
          : '');
      const imgArrays = [
        obj.images,
        obj.photos,
        obj.roomImages,
        obj.imageUrls,
        obj.photoUrls,
        obj.media,
      ].filter((a) => Array.isArray(a) && a.length > 0);

      if (typeof rName === 'string' && rName.trim() && imgArrays.length > 0) {
        for (const arr of imgArrays) {
          const urls = extractUrlsFromArray(arr);
          if (urls.length > 0) {
            addToGroup(rName, urls);
          }
        }
      }

      // Ảnh đại diện cấp property
      for (const repKey of [
        'representativePhotos',
        'representativeImages',
        'mainPhotos',
        'propertyPhotos',
        'placeImages',
      ]) {
        if (Array.isArray(obj[repKey]) && obj[repKey].length > 0) {
          const urls = extractUrlsFromArray(obj[repKey]);
          if (urls.length > 0) {
            addToGroup('대표사진', urls);
          }
        }
      }

      for (const val of Object.values(obj)) {
        if (typeof val === 'string' && /yaimg\.yanolja\.com/i.test(val)) {
          registerUrl(val);
        } else if (val && typeof val === 'object') {
          visitObject(val, depth + 1);
        }
      }
    };

    for (const p of payloads) visitObject(p, 0);
    if (nextData) visitObject(nextData, 0);

    // Quét thêm chunk self.__next_f của Next.js App Router
    for (const chunk of nextFChunks) {
      if (typeof chunk !== 'string') continue;
      const unescaped = chunk.replace(/\\"/g, '"').replace(/\\\//g, '/');
      const urlMatches =
        unescaped.match(
          /https?:\/\/yaimg\.yanolja\.com\/[^"'\s<>\\)]+/gi,
        ) || [];
      for (const m of urlMatches) {
        registerUrl(m);
      }
      // Tìm các cặp JSON nhúng có "name"/"roomName" và "images"/"photos"
      const jsonObjMatches =
        unescaped.match(/\{[^{}]*"(?:name|roomName)"\s*:\s*"[^"]+"[^{}]*\}/g) ||
        [];
      for (const snippet of jsonObjMatches) {
        try {
          visitObject(JSON.parse(snippet), 0);
        } catch {
          // Bỏ qua snippet không trọn vẹn
        }
      }
    }

    return {
      hotelName,
      apiGroups: Array.from(groupMap.values()),
      apiUrlByFileKey,
    };
  }

  private async getModalMeta(page: Page): Promise<ModalMeta> {
    return page.evaluate(() => {
      const vw = window.innerWidth;
      const vh = window.innerHeight;

      const isVisible = (el: Element): boolean => {
        const st = window.getComputedStyle(el);
        const r = el.getBoundingClientRect();
        return (
          st.display !== 'none' &&
          st.visibility !== 'hidden' &&
          parseFloat(st.opacity || '1') > 0 &&
          r.width > 0 &&
          r.height > 0
        );
      };

      const findModalRoot = (): HTMLElement | null => {
        const dialogs = Array.from(
          document.querySelectorAll(
            '[role="dialog"], [aria-modal="true"], .ReactModal__Content, div, section',
          ),
        ) as HTMLElement[];

        let best: HTMLElement | null = null;
        let bestScore = -1;

        for (const el of dialogs) {
          if (!isVisible(el)) continue;
          const st = window.getComputedStyle(el);
          const isFixedOrDialog =
            st.position === 'fixed' ||
            el.getAttribute('role') === 'dialog' ||
            el.getAttribute('aria-modal') === 'true';
          if (!isFixedOrDialog) continue;

          const r = el.getBoundingClientRect();
          if (r.width < vw * 0.45 || r.height < vh * 0.45) continue;
          const txt = (el.innerText || '').trim();
          const hasAllPhotosHeader = txt.includes('전체 사진');
          const hasRepAndRoom = txt.includes('대표사진') || txt.includes('객실');
          if (!hasAllPhotosHeader && !hasRepAndRoom) continue;

          const imgs = el.querySelectorAll('img').length;
          if (imgs < 1 && !hasAllPhotosHeader) continue;

          const score =
            (hasAllPhotosHeader ? 1000 : 0) +
            (hasRepAndRoom ? 500 : 0) +
            imgs * 5 -
            Math.round((r.width * r.height) / 50000);
          if (score > bestScore) {
            bestScore = score;
            best = el;
          }
        }
        return best;
      };

      const modal = findModalRoot();

      // Tên tòa nhà / khách sạn trên trang chính
      let hotelName = '';
      const h1s = Array.from(document.querySelectorAll('h1'));
      for (const h1 of h1s) {
        if (!isVisible(h1)) continue;
        const t = (h1.innerText || h1.textContent || '').trim();
        if (t && !t.includes('전체 사진') && t.length <= 120) {
          hotelName = t;
          break;
        }
      }
      if (!hotelName) {
        const ogTitle =
          document
            .querySelector('meta[property="og:title"]')
            ?.getAttribute('content') || '';
        hotelName = (ogTitle || document.title || '').trim();
      }
      hotelName = hotelName
        .replace(/\s*[-|·]\s*(NOL|야놀자|Yanolja).*$/i, '')
        .trim();

      let expectedTotalPhotos: number | undefined;
      const allBtns = Array.from(
        document.querySelectorAll('button, a, [role="button"]'),
      );
      for (const b of allBtns) {
        const t = (b.textContent || '').replace(/\s+/g, ' ').trim();
        const m = t.match(/전체\s*사진\s*\(?(\d+)\)?/);
        if (m) {
          expectedTotalPhotos = Number(m[1]);
          break;
        }
      }

      if (!modal) {
        return {
          isOpen: false,
          hotelName,
          expectedTotalPhotos,
          pills: [],
          scrollHeight: 0,
          clientHeight: 0,
        };
      }

      // Tìm scrollable container bên trong modal
      const scrollCandidates = [
        modal,
        ...(Array.from(modal.querySelectorAll('*')) as HTMLElement[]),
      ];
      let scrollEl: HTMLElement | null = null;
      let maxScrollArea = 0;
      for (const el of scrollCandidates) {
        if (!isVisible(el)) continue;
        const st = window.getComputedStyle(el);
        const canScroll =
          el.scrollHeight > el.clientHeight + 25 &&
          (st.overflowY === 'auto' ||
            st.overflowY === 'scroll' ||
            st.overflowY === 'overlay' ||
            el === modal);
        if (!canScroll) continue;
        const r = el.getBoundingClientRect();
        if (r.height < 200 || r.width < 250) continue;
        const area = r.width * r.height + el.scrollHeight;
        if (area > maxScrollArea) {
          maxScrollArea = area;
          scrollEl = el;
        }
      }

      // Đọc các pill danh mục đầu modal (대표사진 15, 객실 644, ...)
      const mRect = modal.getBoundingClientRect();
      const pills: Array<{ label: string; count?: number; index: number }> = [];
      const modalBtns = Array.from(
        modal.querySelectorAll('button, [role="tab"], [role="button"], a'),
      );
      let pillIdx = 0;
      for (const b of modalBtns) {
        if (!isVisible(b)) continue;
        const r = b.getBoundingClientRect();
        if (r.top < mRect.top || r.top > mRect.top + 180) continue;
        if (r.height > 75 || r.width > 360) continue;
        const txt = (b.textContent || '').replace(/\s+/g, ' ').trim();
        if (!txt || txt.includes('전체 사진')) continue;
        const mCount = txt.match(/^(.+?)\s*\(?(\d+)\)?$/);
        if (mCount && mCount[1].trim().length <= 30) {
          pills.push({
            label: mCount[1].trim(),
            count: Number(mCount[2]),
            index: pillIdx,
          });
        } else if (
          /^(대표사진|객실|외관|시설|부대시설|기타|공용공간)$/i.test(txt)
        ) {
          pills.push({ label: txt, index: pillIdx });
        }
        pillIdx++;
      }

      if (!expectedTotalPhotos && pills.length > 0) {
        const sum = pills.reduce((acc, p) => acc + (p.count || 0), 0);
        if (sum > 0) expectedTotalPhotos = sum;
      }

      return {
        isOpen: true,
        hotelName,
        expectedTotalPhotos,
        pills,
        scrollHeight: scrollEl ? scrollEl.scrollHeight : document.body.scrollHeight,
        clientHeight: scrollEl ? scrollEl.clientHeight : window.innerHeight,
      };
    });
  }

  private async ensurePhotoModalOpen(page: Page): Promise<ModalMeta> {
    let meta = await this.getModalMeta(page);
    if (meta.isOpen) return meta;

    // Thử click nút "전체 사진" / "전체 사진 (N)"
    const triggerBtn = page
      .locator('button, a, [role="button"]')
      .filter({ hasText: /전체\s*사진/i })
      .first();

    if (await triggerBtn.isVisible().catch(() => false)) {
      this.addLog('info', 'Đang bấm nút "전체 사진" để mở hộp thoại danh sách ảnh...');
      await triggerBtn.click({ timeout: 5000 }).catch(() => undefined);
    } else {
      // Fallback: tìm phần tử text ngắn "전체 사진" nằm góc ảnh bìa
      await page.evaluate(() => {
        const els = Array.from(document.querySelectorAll('div, span, p, button, a'));
        for (const el of els) {
          const t = (el.textContent || '').replace(/\s+/g, ' ').trim();
          if (/^전체\s*사진(?:\s*\(\d+\))?$/.test(t)) {
            (el as HTMLElement).click();
            break;
          }
        }
      });
    }

    const deadline = Date.now() + 7000;
    while (Date.now() < deadline) {
      await this.interruptibleSleep(400);
      meta = await this.getModalMeta(page);
      if (meta.isOpen) break;
    }
    return meta;
  }

  private async readVisibleModalElements(page: Page): Promise<{
    scrollTop: number;
    scrollHeight: number;
    clientHeight: number;
    items: ExtractedModalItem[];
  }> {
    return page.evaluate(() => {
      const vw = window.innerWidth;
      const vh = window.innerHeight;

      const isVisible = (el: Element): boolean => {
        const st = window.getComputedStyle(el);
        const r = el.getBoundingClientRect();
        return (
          st.display !== 'none' &&
          st.visibility !== 'hidden' &&
          parseFloat(st.opacity || '1') > 0 &&
          r.width > 0 &&
          r.height > 0
        );
      };

      const dialogs = Array.from(
        document.querySelectorAll(
          '[role="dialog"], [aria-modal="true"], .ReactModal__Content, div, section',
        ),
      ) as HTMLElement[];

      let modal: HTMLElement | null = null;
      let bestScore = -1;
      for (const el of dialogs) {
        if (!isVisible(el)) continue;
        const st = window.getComputedStyle(el);
        const isFixedOrDialog =
          st.position === 'fixed' ||
          el.getAttribute('role') === 'dialog' ||
          el.getAttribute('aria-modal') === 'true';
        if (!isFixedOrDialog) continue;

        const r = el.getBoundingClientRect();
        if (r.width < vw * 0.45 || r.height < vh * 0.45) continue;
        const txt = (el.innerText || '').trim();
        if (!txt.includes('전체 사진') && !txt.includes('대표사진') && !txt.includes('객실')) {
          continue;
        }
        const imgs = el.querySelectorAll('img').length;
        const score =
          (txt.includes('전체 사진') ? 1000 : 0) +
          imgs * 5 -
          Math.round((r.width * r.height) / 50000);
        if (score > bestScore) {
          bestScore = score;
          modal = el;
        }
      }

      if (!modal) {
        return { scrollTop: 0, scrollHeight: 0, clientHeight: 0, items: [] };
      }

      const candidates = [
        modal,
        ...(Array.from(modal.querySelectorAll('*')) as HTMLElement[]),
      ];
      let container: HTMLElement = modal;
      let maxScore = 0;
      for (const el of candidates) {
        if (!isVisible(el)) continue;
        const st = window.getComputedStyle(el);
        const canScroll =
          el.scrollHeight > el.clientHeight + 25 &&
          (st.overflowY === 'auto' ||
            st.overflowY === 'scroll' ||
            st.overflowY === 'overlay' ||
            el === modal);
        if (!canScroll) continue;
        const r = el.getBoundingClientRect();
        if (r.height < 200 || r.width < 250) continue;
        const score = r.width * r.height + el.scrollHeight;
        if (score > maxScore) {
          maxScore = score;
          container = el;
        }
      }

      const cRect = container.getBoundingClientRect();
      const scrollTop = container.scrollTop;
      const items: ExtractedModalItem[] = [];

      const pickBestSrcFromImg = (img: HTMLImageElement): string => {
        const srcset = (
          img.getAttribute('srcset') ||
          img.getAttribute('data-srcset') ||
          ''
        ).trim();
        if (srcset) {
          const parsed = srcset
            .split(',')
            .map((part) => {
              const tokens = part.trim().split(/\s+/);
              const u = tokens[0] || '';
              const desc = tokens[1] || '';
              const weight = desc.endsWith('w')
                ? parseInt(desc, 10)
                : desc.endsWith('x')
                  ? parseFloat(desc) * 1000
                  : 1;
              return { u, weight: Number.isNaN(weight) ? 1 : weight };
            })
            .filter((x) => x.u && !x.u.startsWith('data:image/'));
          parsed.sort((a, b) => b.weight - a.weight);
          if (parsed[0]?.u) return parsed[0].u;
        }
        const candidates = [
          img.getAttribute('data-original'),
          img.getAttribute('data-src'),
          img.getAttribute('data-lazy-src'),
          img.currentSrc,
          img.getAttribute('src'),
        ];
        for (const c of candidates) {
          if (
            c &&
            !c.startsWith('data:image/') &&
            !c.endsWith('.svg') &&
            !/\/icons?\//i.test(c)
          ) {
            return c;
          }
        }
        return '';
      };

      // 1. Thu thập các thẻ ảnh visible trong container
      const imgs = Array.from(container.querySelectorAll('img'));
      for (const img of imgs) {
        if (!isVisible(img)) continue;
        const r = img.getBoundingClientRect();
        if (r.width < 60 || r.height < 60) continue;
        const src = pickBestSrcFromImg(img);
        if (!src) continue;
        items.push({
          kind: 'image',
          absTop: Math.round(r.top - cRect.top + scrollTop),
          left: Math.round(r.left),
          src,
        });
      }

      // 2. Thu thập các tiêu đề nhóm (ví dụ "대표사진", "패밀리 스위트 오션 A +고층 (42)")
      const seenHeadings = new Set<string>();
      const textEls = Array.from(
        container.querySelectorAll('h1, h2, h3, h4, h5, p, span, strong, div'),
      ) as HTMLElement[];

      for (const el of textEls) {
        if (!isVisible(el)) continue;
        if (el.closest('button, [role="button"], [role="tab"]')) continue;
        if (el.querySelector('img')) continue;

        const r = el.getBoundingClientRect();
        if (r.height < 14 || r.height > 56) continue;
        if (r.width < 20 || r.left > cRect.left + cRect.width * 0.55) continue;

        // Tránh wrapper ngoài chứa cả nhiều block con
        if (el.childElementCount > 4) continue;

        const txt = (el.innerText || el.textContent || '')
          .replace(/\s+/g, ' ')
          .trim();
        if (!txt || txt.length > 85) continue;
        if (/^(전체\s*사진|닫기|close|\+?\d+|\d+\s*\/\s*\d+)$/i.test(txt)) {
          continue;
        }
        // Không nhận dạng số lẻ như "(42)" làm tiêu đề riêng khi thẻ cha đã ghép tên phòng + (42)
        if (/^\(\d+\)$/.test(txt)) continue;

        const isKnownHeadingShape =
          /^대표사진(?:\s*\(\d+\))?$/.test(txt) ||
          /^.+\(\d+\)$/.test(txt) ||
          /^h[1-5]$/i.test(el.tagName);

        if (!isKnownHeadingShape) {
          // Hoặc thẻ tiêu đề nằm tách dòng ngay trên lưới ảnh (không nằm cạnh anh em cùng dòng khác)
          const st = window.getComputedStyle(el);
          const fontSize = parseFloat(st.fontSize || '14');
          const fontWeight = parseInt(st.fontWeight || '400', 10);
          if (fontSize < 14 && fontWeight < 600) continue;
        }

        const absTop = Math.round(r.top - cRect.top + scrollTop);
        const dedupeKey = `${Math.round(absTop / 8)}_${txt}`;
        if (seenHeadings.has(dedupeKey)) continue;

        // Loại bỏ phần tử con lặp lại nếu phần tử cha ở cùng dòng đã lấy đủ "<Tên phòng> (42)"
        const parentText = (el.parentElement?.innerText || '')
          .replace(/\s+/g, ' ')
          .trim();
        if (
          el.parentElement &&
          el.parentElement !== container &&
          parentText.length > txt.length &&
          parentText.length <= 85 &&
          /\(\d+\)$/.test(parentText)
        ) {
          continue;
        }

        seenHeadings.add(dedupeKey);
        items.push({
          kind: 'heading',
          absTop,
          left: Math.round(r.left),
          text: txt,
        });
      }

      items.sort((a, b) => a.absTop - b.absTop || a.left - b.left);

      return {
        scrollTop,
        scrollHeight: container.scrollHeight,
        clientHeight: container.clientHeight,
        items,
      };
    });
  }

  private async scrollModalContainerTo(page: Page, targetTop: number): Promise<void> {
    await page.evaluate((topVal) => {
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const isVisible = (el: Element): boolean => {
        const st = window.getComputedStyle(el);
        const r = el.getBoundingClientRect();
        return (
          st.display !== 'none' &&
          st.visibility !== 'hidden' &&
          r.width > 0 &&
          r.height > 0
        );
      };

      const dialogs = Array.from(
        document.querySelectorAll(
          '[role="dialog"], [aria-modal="true"], .ReactModal__Content, div, section',
        ),
      ) as HTMLElement[];
      let modal: HTMLElement | null = null;
      let bestScore = -1;
      for (const el of dialogs) {
        if (!isVisible(el)) continue;
        const st = window.getComputedStyle(el);
        const isFixedOrDialog =
          st.position === 'fixed' ||
          el.getAttribute('role') === 'dialog' ||
          el.getAttribute('aria-modal') === 'true';
        if (!isFixedOrDialog) continue;

        const r = el.getBoundingClientRect();
        if (r.width < vw * 0.45 || r.height < vh * 0.45) continue;
        const txt = (el.innerText || '').trim();
        if (!txt.includes('전체 사진') && !txt.includes('대표사진') && !txt.includes('객실')) {
          continue;
        }
        const imgs = el.querySelectorAll('img').length;
        const score = (txt.includes('전체 사진') ? 1000 : 0) + imgs * 5;
        if (score > bestScore) {
          bestScore = score;
          modal = el;
        }
      }
      if (!modal) return;

      const candidates = [
        modal,
        ...(Array.from(modal.querySelectorAll('*')) as HTMLElement[]),
      ];
      let container: HTMLElement = modal;
      let maxScore = 0;
      for (const el of candidates) {
        if (!isVisible(el)) continue;
        const st = window.getComputedStyle(el);
        const canScroll =
          el.scrollHeight > el.clientHeight + 25 &&
          (st.overflowY === 'auto' ||
            st.overflowY === 'scroll' ||
            st.overflowY === 'overlay' ||
            el === modal);
        if (!canScroll) continue;
        const r = el.getBoundingClientRect();
        if (r.height < 200 || r.width < 250) continue;
        const score = r.width * r.height + el.scrollHeight;
        if (score > maxScore) {
          maxScore = score;
          container = el;
        }
      }

      container.scrollTo({ top: Math.max(0, topVal), behavior: 'instant' as ScrollBehavior });
    }, targetTop);
  }

  private async scrollAndCollectModal(
    page: Page,
    groupMap: Map<string, CollectedGroupTemp>,
    defaultGroupTitle: string,
    apiUrlByFileKey: Map<string, string>,
  ): Promise<void> {
    await this.scrollModalContainerTo(page, 0);
    await this.interruptibleSleep(350);

    let currentGroupKey = '';
    const ensureGroup = (rawTitle: string, absTop: number): CollectedGroupTemp => {
      const cleanTitle = rawTitle.normalize('NFC').replace(/\s+/g, ' ').trim();
      const { baseName, expectedCount } = this.splitGroupNameAndCount(cleanTitle);
      const key = baseName.toLowerCase();
      let g = groupMap.get(key);
      if (!g) {
        g = {
          rawTitle: cleanTitle,
          baseName,
          expectedCount,
          urls: new Map(),
          firstAbsTop: absTop,
        };
        groupMap.set(key, g);
      } else {
        if (expectedCount !== undefined && g.expectedCount === undefined) {
          g.expectedCount = expectedCount;
          g.rawTitle = `${baseName} (${expectedCount})`;
        }
        if (absTop < g.firstAbsTop) {
          g.firstAbsTop = absTop;
        }
      }
      return g;
    };

    let currentOffset = 0;
    let lastScrollTop = -1;
    let stagnantSteps = 0;

    for (let step = 0; step < 300; step++) {
      await this.checkPauseOrStop();

      const snap = await this.readVisibleModalElements(page);
      for (const item of snap.items) {
        if (item.kind === 'heading' && item.text) {
          const g = ensureGroup(item.text, item.absTop);
          currentGroupKey = g.baseName.toLowerCase();
        } else if (item.kind === 'image' && item.src) {
          let targetGroup = currentGroupKey ? groupMap.get(currentGroupKey) : undefined;
          if (!targetGroup) {
            targetGroup = ensureGroup(defaultGroupTitle, item.absTop);
            currentGroupKey = targetGroup.baseName.toLowerCase();
          }
          const fKey = this.getFileKeyFromUrl(item.src);
          const upgraded = (fKey && apiUrlByFileKey.get(fKey)) || item.src;
          const bestUrl =
            this.resolveOriginalYanoljaUrl(upgraded)[0] || upgraded;
          const cKey = this.buildCanonicalKey(bestUrl);
          if (!targetGroup.urls.has(cKey)) {
            targetGroup.urls.set(cKey, bestUrl);
          }
        }
      }

      if (snap.scrollTop + snap.clientHeight >= snap.scrollHeight - 8) {
        break;
      }
      if (snap.scrollTop === lastScrollTop && step > 0) {
        stagnantSteps += 1;
        if (stagnantSteps >= 3) break;
      } else {
        stagnantSteps = 0;
      }
      lastScrollTop = snap.scrollTop;

      const deepProfile = this.overnightMode?.getDeepProfile();
      const stepPx = deepProfile?.enabled
        ? deepProfile.scrollStepPx
        : snap.scrollHeight > 12000
          ? 650
          : 400;
      const waitMs = deepProfile?.enabled
        ? deepProfile.scrollDelayMs
        : snap.scrollHeight > 12000
          ? 150
          : 300;
      currentOffset = snap.scrollTop + stepPx;
      await this.scrollModalContainerTo(page, currentOffset);
      await this.interruptibleSleep(waitMs);
    }

    // Kiểm tra các nhóm có (N) bị thiếu ảnh do lazy-load chậm -> quay lại vùng nhóm đó nạp nốt
    for (const group of groupMap.values()) {
      if (
        group.expectedCount &&
        group.urls.size < group.expectedCount &&
        Number.isFinite(group.firstAbsTop) &&
        group.firstAbsTop < Number.MAX_SAFE_INTEGER
      ) {
        this.addLog(
          'info',
          `Nhóm "${group.rawTitle}" mới nạp ${group.urls.size}/${group.expectedCount} ảnh, đang cuộn chậm kiểm tra lại...`,
        );
        const startTop = Math.max(0, group.firstAbsTop - 80);
        for (let offset = startTop; offset <= startTop + 2000; offset += 250) {
          await this.checkPauseOrStop();
          await this.scrollModalContainerTo(page, offset);
          await this.interruptibleSleep(450);

          const snap = await this.readVisibleModalElements(page);
          let inTarget = false;
          for (const item of snap.items) {
            if (item.kind === 'heading' && item.text) {
              const { baseName } = this.splitGroupNameAndCount(item.text);
              inTarget =
                baseName.toLowerCase() === group.baseName.toLowerCase();
            } else if (item.kind === 'image' && item.src && inTarget) {
              const fKey = this.getFileKeyFromUrl(item.src);
              const upgraded = (fKey && apiUrlByFileKey.get(fKey)) || item.src;
              const bestUrl =
                this.resolveOriginalYanoljaUrl(upgraded)[0] || upgraded;
              const cKey = this.buildCanonicalKey(bestUrl);
              if (!group.urls.has(cKey)) {
                group.urls.set(cKey, bestUrl);
              }
            }
          }
          if (group.urls.size >= group.expectedCount) break;
        }
      }
    }
  }

  private async clickModalPill(page: Page, pillLabel: string): Promise<boolean> {
    return page
      .evaluate((targetLabel) => {
        const vw = window.innerWidth;
        const vh = window.innerHeight;
        const isVisible = (el: Element): boolean => {
          const st = window.getComputedStyle(el);
          const r = el.getBoundingClientRect();
          return (
            st.display !== 'none' &&
            st.visibility !== 'hidden' &&
            r.width > 0 &&
            r.height > 0
          );
        };
        const dialogs = Array.from(
          document.querySelectorAll(
            '[role="dialog"], [aria-modal="true"], .ReactModal__Content, div, section',
          ),
        ) as HTMLElement[];
        for (const el of dialogs) {
          if (!isVisible(el)) continue;
          const st = window.getComputedStyle(el);
          const isFixedOrDialog =
            st.position === 'fixed' ||
            el.getAttribute('role') === 'dialog' ||
            el.getAttribute('aria-modal') === 'true';
          if (!isFixedOrDialog) continue;

          const r = el.getBoundingClientRect();
          if (r.width < vw * 0.45 || r.height < vh * 0.45) continue;
          const btns = Array.from(
            el.querySelectorAll('button, [role="tab"], [role="button"], a'),
          ) as HTMLElement[];
          for (const b of btns) {
            if (!isVisible(b)) continue;
            const br = b.getBoundingClientRect();
            if (br.top > r.top + 180) continue;
            const txt = (b.textContent || '').replace(/\s+/g, ' ').trim();
            if (txt.startsWith(targetLabel)) {
              b.click();
              return true;
            }
          }
        }
        return false;
      }, pillLabel)
      .catch(() => false);
  }

  private detectImageExtension(
    buffer: Buffer,
    contentType?: string,
    url?: string,
  ): string {
    if (buffer.length >= 12) {
      // JPEG
      if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
        return '.jpg';
      }
      // PNG
      if (
        buffer[0] === 0x89 &&
        buffer[1] === 0x50 &&
        buffer[2] === 0x4e &&
        buffer[3] === 0x47
      ) {
        return '.png';
      }
      // WEBP
      if (
        buffer.toString('ascii', 0, 4) === 'RIFF' &&
        buffer.toString('ascii', 8, 12) === 'WEBP'
      ) {
        return '.webp';
      }
      // GIF
      if (buffer.toString('ascii', 0, 3) === 'GIF') {
        return '.gif';
      }
    }

    const ct = (contentType || '').toLowerCase();
    if (ct.includes('png')) return '.png';
    if (ct.includes('webp')) return '.webp';
    if (ct.includes('avif')) return '.avif';
    if (ct.includes('gif')) return '.gif';
    if (ct.includes('jpeg') || ct.includes('jpg')) return '.jpg';

    const urlExtMatch = (url || '')
      .split('?')[0]
      .match(/\.(jpe?g|png|webp|avif|gif)$/i);
    if (urlExtMatch) {
      const ext = urlExtMatch[1].toLowerCase();
      return ext === 'jpeg' ? '.jpg' : `.${ext}`;
    }

    return '.jpg';
  }

  private async downloadOriginalWithFallback(rawUrl: string): Promise<{
    buffer: Buffer;
    resolvedUrl: string;
    contentType: string;
  }> {
    const candidates = this.resolveOriginalYanoljaUrl(rawUrl);
    const deepProfile = this.overnightMode?.getDeepProfile();
    const maxOuterRetries = deepProfile?.enabled ? deepProfile.downloadRetries : 1;
    let lastError = 'Không tải được ảnh';

    for (let retry = 0; retry < maxOuterRetries; retry++) {
      for (const candidate of candidates) {
        try {
          const res = await axios.get<ArrayBuffer>(candidate, {
            responseType: 'arraybuffer',
            timeout: 25000,
            maxRedirects: 5,
            signal: this.abortController?.signal,
            headers: {
              Referer: 'https://nol.yanolja.com/',
              Origin: 'https://nol.yanolja.com',
              Accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
              'User-Agent':
                'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
            },
            validateStatus: (s) => s >= 200 && s < 300,
          });

          const contentType = String(res.headers['content-type'] || '');
          const buffer = Buffer.from(res.data);
          if (buffer.length < 1024) {
            lastError = `File quá nhỏ (${buffer.length} bytes)`;
            continue;
          }
          if (contentType && /text\/html|application\/json/i.test(contentType)) {
            lastError = `Phản hồi không phải ảnh (${contentType})`;
            continue;
          }
          if (deepProfile?.sharpIntegrityVerify && this.overnightMode) {
            const vRes = await this.overnightMode.verifyImageWithSharp(buffer, {
              minWidth: deepProfile.sharpMinWidthPx || 300,
              minHeight: 150,
            });
            if (!vRes.ok) {
              lastError = vRes.reason || 'Ảnh hỏng khi giải mã sharp';
              continue;
            }
          }
          return { buffer, resolvedUrl: candidate, contentType };
        } catch (err) {
          if (this.abortController?.signal.aborted) throw err;
          lastError = err instanceof Error ? err.message : String(err);
          if (
            deepProfile?.enabled &&
            this.overnightMode?.isNetworkError(err)
          ) {
            await this.overnightMode.waitForNetworkRecovery(
              'NOL Yanolja',
              this.abortController?.signal,
              undefined,
              (msg) => this.addLog('warn', msg),
            );
          }
        }
      }
      if (retry + 1 < maxOuterRetries && !this.abortController?.signal.aborted) {
        const backoff = Math.min(
          deepProfile?.downloadBackoffMaxMs || 60_000,
          1000 * Math.pow(2, retry),
        );
        await this.interruptibleSleep(backoff);
      }
    }

    throw new Error(lastError);
  }

  private async runWithConcurrency<T>(
    items: T[],
    concurrency: number,
    worker: (item: T, index: number) => Promise<void>,
  ): Promise<void> {
    let cursor = 0;
    const workers = Array.from(
      { length: Math.max(1, Math.min(concurrency, items.length)) },
      async () => {
        while (true) {
          await this.checkPauseOrStop();
          const idx = cursor++;
          if (idx >= items.length) return;
          await worker(items[idx], idx);
        }
      },
    );
    await Promise.all(workers);
  }

  private async runPipeline(
    job: YanoljaJobState,
    options: {
      preserveOriginal: boolean;
      convertToJpg: boolean;
      keepCountInFolderName: boolean;
      batchOptions?: YanoljaBatchRunOptions;
    },
  ) {
    const batchOptions = options.batchOptions;
    const capturedPayloads: any[] = [];
    const overnightKey = `yanolja_${job.jobId}`;
    this.overnightMode?.registerActiveJob(overnightKey, `Tải Yanolja: ${job.url}`);

    try {
      this.updateStep('Đang mở cửa sổ Google Chrome thật (headless: false)...');
      this.activeContext = await this.launchRealChrome();

      const page =
        this.activeContext.pages()[0] || (await this.activeContext.newPage());
      await page.bringToFront().catch(() => undefined);

      page.on('response', async (response) => {
        try {
          const rUrl = response.url();
          if (!rUrl.includes('yanolja.com')) return;
          const ct = response.headers()['content-type'] || '';
          if (!ct.includes('json')) return;
          const json = await response.json().catch(() => null);
          if (json) capturedPayloads.push(json);
        } catch {
          // Bỏ qua lỗi đọc response
        }
      });

      this.updateStep('Đang mở trang NOL Yanolja...');
      this.addLog('info', `Đang truy cập: ${job.url}`);

      await page.goto(job.url, {
        waitUntil: 'domcontentloaded',
        timeout: 45000,
      });
      await page.bringToFront().catch(() => undefined);
      await this.interruptibleSleep(2500);

      await this.waitIfVerificationRequired(page, job);

      this.updateStep('Đang mở hộp thoại danh sách ảnh (전체 사진)...');
      let modalMeta = await this.ensurePhotoModalOpen(page);

      // Đọc dữ liệu Next.js (__NEXT_DATA__ và __next_f)
      const nextPayload = await page
        .evaluate(() => {
          const nextData = (window as any).__NEXT_DATA__ || null;
          const nextF = Array.isArray((window as any).__next_f)
            ? (window as any).__next_f
                .map((entry: any) =>
                  Array.isArray(entry) ? String(entry[1] || '') : '',
                )
                .filter(Boolean)
            : [];
          return { nextData, nextF };
        })
        .catch(() => ({ nextData: null, nextF: [] as string[] }));

      const apiExtracted = this.parseJsonAndExtractApiData(
        capturedPayloads,
        nextPayload.nextData,
        nextPayload.nextF,
      );

      const rawHotelName =
        modalMeta.hotelName || apiExtracted.hotelName || `Yanolja_${Date.now()}`;
      job.hotelName = rawHotelName.normalize('NFC');
      batchOptions?.onHotelDetected?.(job.hotelName);

      if (batchOptions) {
        const shared = await batchOptions.resolveSharedOutputDir(job.hotelName);
        job.hotelFolder = shared.rootFolder;
        job.outputPath = shared.outputPath;
      } else {
        job.hotelFolder = this.sanitizeFolderNameNfc(
          job.hotelName,
          `Yanolja_${Date.now()}`,
        );
        job.outputPath = path.join(this.downloadsRoot, job.hotelFolder);
        await fs.promises.mkdir(job.outputPath, { recursive: true });
      }
      job.expectedTotalPhotos = modalMeta.expectedTotalPhotos;

      this.gateway.emitStatus({ ...job });
      this.addLog(
        'success',
        `Khách sạn: "${job.hotelName}"${
          modalMeta.expectedTotalPhotos
            ? ` • Tổng ảnh hiển thị dự kiến: ${modalMeta.expectedTotalPhotos}`
            : ''
        }`,
      );

      const domGroupMap = new Map<string, CollectedGroupTemp>();
      const repPill = modalMeta.pills.find((p) => p.label.includes('대표사진'));
      const defaultTitle = repPill?.count
        ? `대표사진 (${repPill.count})`
        : '대표사진';

      if (modalMeta.isOpen) {
        this.updateStep(
          'Đang cuộn & quét cộng dồn toàn bộ nhóm ảnh trong hộp thoại 전체 사진...',
        );
        await this.scrollAndCollectModal(
          page,
          domGroupMap,
          defaultTitle,
          apiExtracted.apiUrlByFileKey,
        );

        // Kiểm tra chéo các nút pill danh mục (phòng trường hợp 대표사진 / 객실 là các tab tách rời)
        const currentTotal = Array.from(domGroupMap.values()).reduce(
          (sum, g) => sum + g.urls.size,
          0,
        );
        const pillSum = modalMeta.pills.reduce(
          (sum, p) => sum + (p.count || 0),
          0,
        );

        if (
          modalMeta.pills.length > 1 &&
          pillSum > 0 &&
          currentTotal < pillSum * 0.9
        ) {
          for (const pill of modalMeta.pills) {
            await this.checkPauseOrStop();
            const pillGroupTitle = pill.count
              ? `${pill.label} (${pill.count})`
              : pill.label;
            const { baseName } = this.splitGroupNameAndCount(pill.label);
            const existingGroup = domGroupMap.get(baseName.toLowerCase());
            if (
              existingGroup &&
              pill.count &&
              existingGroup.urls.size >= pill.count
            ) {
              continue;
            }

            this.addLog(
              'info',
              `Kiểm tra bổ sung từ danh mục "${pillGroupTitle}"...`,
            );
            const clicked = await this.clickModalPill(page, pill.label);
            if (clicked) {
              await this.interruptibleSleep(600);
              await this.scrollAndCollectModal(
                page,
                domGroupMap,
                pillGroupTitle,
                apiExtracted.apiUrlByFileKey,
              );
            }
          }
        }
      } else {
        this.addLog(
          'warn',
          'Không phát hiện modal 전체 사진 mở tự động — sử dụng dữ liệu ảnh thu từ API/Next.js.',
        );
      }

      // Hợp nhất dữ liệu DOM & API (bổ sung nhóm/ảnh nếu DOM chưa nạp đủ)
      for (const apiGrp of apiExtracted.apiGroups) {
        const key = apiGrp.baseName.toLowerCase();
        const existing = domGroupMap.get(key);
        if (!existing) {
          if (domGroupMap.size === 0 || apiGrp.urls.size > 0) {
            domGroupMap.set(key, apiGrp);
          }
        } else if (
          existing.expectedCount &&
          existing.urls.size < existing.expectedCount
        ) {
          for (const [cKey, url] of apiGrp.urls.entries()) {
            if (!existing.urls.has(cKey)) {
              existing.urls.set(cKey, url);
            }
          }
        }
      }

      // Chuẩn hóa lại tên nhóm 대표사진 nếu có count từ pill
      if (repPill?.count) {
        const repGrp = domGroupMap.get('대표사진');
        if (repGrp && !/\(\d+\)$/.test(repGrp.rawTitle)) {
          repGrp.rawTitle = `대표사진 (${repGrp.expectedCount || repPill.count})`;
        }
      }

      let finalGroupsList = Array.from(domGroupMap.values()).filter(
        (g) => g.urls.size > 0,
      );

      if (finalGroupsList.length === 0) {
        throw new Error(
          'Không thu thập được ảnh nào từ trang NOL Yanolja. Hãy kiểm tra lại cửa sổ Chrome.',
        );
      }

      // Nếu chạy Batch: dịch & đồng bộ tên hạng mục sang tiếng Anh chuẩn rồi gộp nhóm trùng tên
      const currentLinkSeenUrls = new Set<string>();
      let resolvedFolderNames: string[] = [];

      if (batchOptions) {
        const mergedByFolder = new Map<
          string,
          { group: CollectedGroupTemp; folderName: string }
        >();

        for (const g of finalGroupsList) {
          const unifiedFolder = await resolveUnifiedCategoryFolder({
            rawName: g.baseName,
            translator: this.folderTranslator,
            outputPath: job.outputPath,
            workflowKey: 'step1_scraper_translate',
          });
          const folderKey = unifiedFolder.toLowerCase();
          let folderUrlSet = batchOptions.seenInFolderUrls.get(folderKey);
          if (!folderUrlSet) {
            folderUrlSet = new Set<string>();
            batchOptions.seenInFolderUrls.set(folderKey, folderUrlSet);
          }

          let entry = mergedByFolder.get(folderKey);
          if (!entry) {
            entry = {
              folderName: unifiedFolder,
              group: {
                rawTitle: unifiedFolder.replace(/_/g, ' '),
                baseName: unifiedFolder,
                urls: new Map<string, string>(),
                firstAbsTop: g.firstAbsTop,
              },
            };
            mergedByFolder.set(folderKey, entry);
          }

          for (const [cKey, bestUrl] of g.urls.entries()) {
            const canonical = this.buildCanonicalKey(bestUrl);
            if (
              batchOptions.seenPreviousLinkUrls.has(canonical) ||
              folderUrlSet.has(canonical)
            ) {
              batchOptions.onDuplicateSkipped?.();
              continue;
            }
            if (!entry.group.urls.has(cKey)) {
              entry.group.urls.set(cKey, bestUrl);
              folderUrlSet.add(canonical);
              currentLinkSeenUrls.add(canonical);
            }
          }
        }

        const mergedEntries = Array.from(mergedByFolder.values()).filter(
          (e) => e.group.urls.size > 0,
        );
        finalGroupsList = mergedEntries.map((e) => e.group);
        resolvedFolderNames = mergedEntries.map((e) => e.folderName);
      }

      // Khởi tạo tiến độ từng nhóm
      const usedFolderNames = new Set<string>();
      job.groups = finalGroupsList.map((g, idx) => {
        let folderName: string;
        if (batchOptions) {
          folderName = resolvedFolderNames[idx] || g.baseName;
        } else {
          const baseClean = this.sanitizeFolderNameNfc(
            g.baseName,
            `Group_${idx + 1}`,
          );
          const rawWithCount = g.expectedCount
            ? `${baseClean} (${g.expectedCount})`
            : this.sanitizeFolderNameNfc(g.rawTitle, baseClean);

          folderName = options.keepCountInFolderName ? rawWithCount : baseClean;
          folderName = this.sanitizeFolderNameNfc(
            folderName,
            `Group_${idx + 1}`,
          );

          if (usedFolderNames.has(folderName.toLowerCase())) {
            folderName = `${folderName} (${idx + 1})`;
          }
          usedFolderNames.add(folderName.toLowerCase());
        }

        return {
          groupIndex: idx,
          groupName: g.rawTitle,
          folderName,
          expectedCount: g.expectedCount,
          total: g.urls.size,
          downloaded: 0,
          failed: 0,
          totalBytes: 0,
          status: 'pending',
          images: [],
        };
      });

      job.totalImages = job.groups.reduce((s, g) => s + g.total, 0);
      this.gateway.emitGroups(job.groups);
      this.addLog(
        'success',
        `Đã quét xong ${job.groups.length} nhóm • Tổng cộng ${job.totalImages} ảnh! Bắt đầu tải file gốc...`,
      );

      // Tải từng nhóm với đa luồng concurrency = 6
      for (let gIdx = 0; gIdx < finalGroupsList.length; gIdx++) {
        await this.checkPauseOrStop();

        const rawGroup = finalGroupsList[gIdx];
        const groupState = job.groups[gIdx];
        groupState.status = 'downloading';

        const groupDir = path.join(job.outputPath, groupState.folderName);
        await fs.promises.mkdir(groupDir, { recursive: true });

        const startSeq = batchOptions ? getNextSequenceStartInDir(groupDir) : 1;
        const groupDirKey = path.resolve(groupDir).toLowerCase();
        let reservedInDir = batchOptions?.reservedFilesByDir.get(groupDirKey);
        if (batchOptions && !reservedInDir) {
          reservedInDir = new Set<string>();
          batchOptions.reservedFilesByDir.set(groupDirKey, reservedInDir);
        }

        batchOptions?.onFolderStarted?.(
          groupState.folderName,
          groupState.groupName,
          groupState.total,
        );

        this.updateStep(
          `Đang tải nhóm ${gIdx + 1}/${finalGroupsList.length}: ${groupState.folderName} (${groupState.total} ảnh)`,
        );
        this.gateway.emitProgress({
          groupIndex: gIdx,
          group: { ...groupState },
          totalImages: job.totalImages,
          downloadedImages: job.downloadedImages,
          failedImages: job.failedImages,
          totalBytes: job.totalBytes,
        });

        const urlList = Array.from(rawGroup.urls.values());
        const dlConcurrency = this.overnightMode?.isOvernightEnabled() ? 1 : 6;
        let processedCount = 0;
        await this.runWithConcurrency(urlList, dlConcurrency, async (imgUrl, itemIdx) => {
          const indexNum = startSeq + itemIdx;
          try {
            const { buffer, resolvedUrl, contentType } =
              await this.downloadOriginalWithFallback(imgUrl);

            let width: number | undefined;
            let height: number | undefined;
            let format: string | undefined;
            try {
              const meta = await sharp(buffer).metadata();
              width = meta.width;
              height = meta.height;
              format = meta.format;
            } catch {
              // Giữ nguyên nếu sharp không đọc được metadata
            }

            let outBuffer = buffer;
            let ext = this.detectImageExtension(buffer, contentType, resolvedUrl);

            if (!options.preserveOriginal && options.convertToJpg && ext !== '.jpg') {
              try {
                outBuffer = await sharp(buffer)
                  .rotate()
                  .flatten({ background: '#ffffff' })
                  .jpeg({ quality: 95, mozjpeg: true })
                  .toBuffer();
                ext = '.jpg';
                format = 'jpeg';
              } catch {
                // Giữ nguyên buffer gốc nếu convert lỗi
              }
            }

            const desiredFileName = `${String(indexNum).padStart(3, '0')}${ext}`;
            const fileName =
              batchOptions && reservedInDir
                ? reserveUniqueFileName(groupDir, desiredFileName, reservedInDir)
                : desiredFileName;
            const destPath = path.join(groupDir, fileName);
            await fs.promises.writeFile(destPath, outBuffer);
            processedCount += 1;
            await this.overnightMode?.maybeFlushMemory(
              processedCount,
              this.abortController?.signal,
            );

            const downloadedItem: YanoljaDownloadedImage = {
              index: indexNum,
              fileName,
              filePath: destPath,
              localUrl: `/downloads/${encodeURIComponent(job.hotelFolder)}/${encodeURIComponent(groupState.folderName)}/${encodeURIComponent(fileName)}`,
              originalUrl: imgUrl,
              resolvedUrl,
              sizeBytes: outBuffer.length,
              width,
              height,
              format,
            };

            groupState.images.push(downloadedItem);
            groupState.downloaded += 1;
            groupState.totalBytes += outBuffer.length;
            if (!groupState.sampleResolution && width && height) {
              groupState.sampleResolution = `${width}x${height}`;
            }

            job.downloadedImages += 1;
            job.totalBytes += outBuffer.length;
            batchOptions?.onImageDownloaded?.(
              groupState.folderName,
              groupState.groupName,
              downloadedItem,
            );
          } catch (err) {
            groupState.failed += 1;
            job.failedImages += 1;
            batchOptions?.onImageFailed?.(
              groupState.folderName,
              groupState.groupName,
            );
            this.addLog(
              'error',
              `Lỗi tải ảnh #${indexNum} (${groupState.folderName}): ${
                err instanceof Error ? err.message : String(err)
              }`,
            );
          }

          this.gateway.emitProgress({
            groupIndex: gIdx,
            group: { ...groupState },
            totalImages: job.totalImages,
            downloadedImages: job.downloadedImages,
            failedImages: job.failedImages,
            totalBytes: job.totalBytes,
          });
        });

        groupState.images.sort((a, b) => a.index - b.index);
        groupState.status =
          groupState.failed > 0 && groupState.downloaded === 0
            ? 'error'
            : 'done';
        this.gateway.emitProgress({
          groupIndex: gIdx,
          group: { ...groupState },
          totalImages: job.totalImages,
          downloadedImages: job.downloadedImages,
          failedImages: job.failedImages,
          totalBytes: job.totalBytes,
        });

        this.addLog(
          'success',
          `✓ Xong nhóm "${groupState.folderName}": ${groupState.downloaded}/${groupState.total} ảnh${groupState.sampleResolution ? ` (${groupState.sampleResolution})` : ''}`,
        );
      }

      if (batchOptions) {
        for (const u of currentLinkSeenUrls) {
          batchOptions.seenPreviousLinkUrls.add(u);
        }
      }

      job.status = 'completed';
      job.completedAt = Date.now();
      job.step = `Hoàn tất! Đã tải ${job.downloadedImages}/${job.totalImages} file ảnh gốc vào "${job.hotelFolder}".`;
      this.gateway.emitComplete({ ...job });
      this.addLog('success', job.step);
      if (!batchOptions) {
        this.activityLog?.record({
          step: 'step1',
          toolName: 'Tải NOL Yanolja',
          targetName: job.hotelName || job.hotelFolder || 'NOL Yanolja',
          inputSummary: job.url,
          outputDir: job.outputPath,
          statsText: `${job.downloadedImages}/${job.totalImages} ảnh • ${job.groups.length} nhóm`,
          durationSec: (job.completedAt - job.startedAt) / 1000,
          status: 'success',
        });
      }
    } catch (err) {
      if (this.abortController?.signal.aborted) {
        if (!batchOptions) {
          this.activityLog?.record({
            step: 'step1',
            toolName: 'Tải NOL Yanolja',
            targetName: job.hotelName || job.hotelFolder || 'NOL Yanolja',
            inputSummary: job.url,
            outputDir: job.outputPath,
            statsText: `Đã dừng (${job.downloadedImages} ảnh)`,
            durationSec: (Date.now() - job.startedAt) / 1000,
            status: 'stopped',
          });
        }
        return;
      }
      const msg = err instanceof Error ? err.message : String(err);
      job.status = 'error';
      job.error = msg;
      job.step = `Lỗi: ${msg}`;
      job.completedAt = Date.now();
      this.addLog('error', msg);
      this.gateway.emitError(msg, { ...job });
      if (!batchOptions) {
        this.activityLog?.record({
          step: 'step1',
          toolName: 'Tải NOL Yanolja',
          targetName: job.hotelName || job.hotelFolder || 'NOL Yanolja',
          inputSummary: job.url,
          outputDir: job.outputPath,
          statsText: `Lỗi: ${msg}`,
          durationSec: (job.completedAt - job.startedAt) / 1000,
          status: 'error',
        });
      }
    } finally {
      this.overnightMode?.unregisterActiveJob(overnightKey);
      if (this.activeContext) {
        await this.activeContext.close().catch(() => undefined);
        this.activeContext = null;
      }
    }
  }
}
