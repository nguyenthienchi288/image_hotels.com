import {
  BadRequestException,
  Injectable,
  Logger,
  Optional,
} from '@nestjs/common';
import * as fs from 'fs';
import * as path from 'path';
import { BrowserContext, chromium, Page } from 'playwright';
import { ActivityLogService } from '../activity-log/activity-log.service';
import {
  CHROME_CACHE_CAP_ARGS,
  resolveAppProfileDir,
} from '../common/chrome-profile.util';
import { FolderTranslatorService } from '../image-tools/folder-translator.service';
import { OvernightModeService } from '../overnight-mode/overnight-mode.service';
import { ScraperGateway } from './scraper.gateway';
import {
  AutoRenameConfig,
  DownloadedImage,
  JobState,
  LogEntry,
  ScrapedImage,
  ScrapedTab,
  ScraperBatchRunOptions,
  StartScrapeDto,
  TabProgress,
} from './scraper.types';
import {
  getNextSequenceStartInDir,
  reserveUniqueFileName,
  resolveUnifiedCategoryFolder,
} from './utils/category-merge.util';
import {
  downloadImageFile,
  normalizeImageUrl,
  runWithConcurrency,
} from './utils/downloader.util';
import {
  mapCategoryToEnglish,
  normalizeToEnglishHotelsUrl,
} from './utils/english.util';
import {
  buildAutoRenamedFileName,
  buildImageFileName,
  isAllPhotosCategory,
  sanitizeFolderName,
} from './utils/filename.util';

@Injectable()
export class ScraperService {
  private readonly logger = new Logger(ScraperService.name);
  readonly downloadsRoot = path.resolve(process.cwd(), 'downloads');
  private readonly chromeProfileDir = resolveAppProfileDir('chrome-profile');

  private currentJob: JobState | null = null;
  private jobHistory = new Map<string, JobState>();
  private activeContext: BrowserContext | null = null;
  private abortController: AbortController | null = null;
  private manualResumeResolver: (() => void) | null = null;
  private activeBatchOptions: ScraperBatchRunOptions | null = null;

  constructor(
    private readonly gateway: ScraperGateway,
    private readonly folderTranslator: FolderTranslatorService,
    @Optional() private readonly activityLog?: ActivityLogService,
    @Optional() private readonly overnightMode?: OvernightModeService,
  ) {
    fs.mkdirSync(this.downloadsRoot, { recursive: true });
    fs.mkdirSync(this.chromeProfileDir, { recursive: true });
    this.gateway.registerStateProvider(() => this.currentJob);
  }

  getCurrentJob(): JobState | null {
    return this.currentJob;
  }

  getJobById(jobId: string): JobState | null {
    if (this.currentJob?.jobId === jobId) return this.currentJob;
    return this.jobHistory.get(jobId) || null;
  }

  async startJob(dto: StartScrapeDto): Promise<JobState> {
    if (
      this.currentJob?.status === 'running' ||
      this.currentJob?.status === 'waiting_verification'
    ) {
      throw new BadRequestException(
        'Đang có một tiến trình chạy. Vui lòng chờ hoàn tất hoặc bấm Dừng.',
      );
    }

    const parsedUrl = this.validateUrl(dto.url);
    const englishUrl = normalizeToEnglishHotelsUrl(parsedUrl.toString());
    const headless = dto.headless ?? false;
    const includeAllPhotos = dto.includeAllPhotos ?? true;
    const convertToJpg = dto.convertToJpg ?? true;
    const autoRename = dto.autoRename;

    const jobId = `job_${Date.now()}`;
    const job: JobState = {
      jobId,
      url: englishUrl,
      status: 'running',
      step: 'Đang mở cửa sổ Google Chrome độc lập...',
      hotelName: '',
      hotelFolder: '',
      outputPath: '',
      tabs: [],
      totalImages: 0,
      downloadedImages: 0,
      failedImages: 0,
      logs: [],
      startedAt: Date.now(),
    };

    this.currentJob = job;
    this.jobHistory.set(jobId, job);
    this.abortController = new AbortController();
    this.manualResumeResolver = null;

    this.gateway.emitStatus({ ...job });
    this.addLog(
      'info',
      `Bắt đầu tác vụ mới (${headless ? 'Headless' : 'Visual Mode - Cửa sổ Google Chrome thật'})`,
    );
    if (englishUrl !== parsedUrl.toString()) {
      this.addLog('info', `Đã chuyển URL sang Tiếng Anh: ${englishUrl}`);
    }
    if (convertToJpg) {
      this.addLog('info', 'Chế độ chuẩn hóa ảnh tải về sang .JPG chuẩn (Sharp): BẬT');
    }
    if (autoRename?.enabled) {
      this.addLog(
        'info',
        `Tự động đổi tên khi lưu: BẬT (hậu tố "${autoRename.suffix || '_ai.jpg'}")`,
      );
    }

    void this.runPipeline(
      job,
      headless,
      includeAllPhotos,
      convertToJpg,
      autoRename,
    );
    return job;
  }

  async runForBatch(
    dto: StartScrapeDto,
    batchOptions: ScraperBatchRunOptions,
  ): Promise<JobState> {
    if (
      this.currentJob?.status === 'running' ||
      this.currentJob?.status === 'waiting_verification'
    ) {
      throw new BadRequestException(
        'Đang có một tiến trình Hotels.com chạy. Vui lòng chờ hoàn tất hoặc bấm Dừng.',
      );
    }

    const parsedUrl = this.validateUrl(dto.url);
    const englishUrl = normalizeToEnglishHotelsUrl(parsedUrl.toString());
    const headless = dto.headless ?? false;
    const includeAllPhotos = dto.includeAllPhotos ?? true;
    const convertToJpg = dto.convertToJpg ?? true;
    const autoRename = dto.autoRename;

    const jobId = `job_batch_${Date.now()}`;
    const job: JobState = {
      jobId,
      url: englishUrl,
      status: 'running',
      step: 'Đang mở cửa sổ Google Chrome độc lập...',
      hotelName: '',
      hotelFolder: '',
      outputPath: '',
      tabs: [],
      totalImages: 0,
      downloadedImages: 0,
      failedImages: 0,
      logs: [],
      startedAt: Date.now(),
    };

    this.currentJob = job;
    this.jobHistory.set(jobId, job);
    this.abortController = new AbortController();
    this.manualResumeResolver = null;
    this.activeBatchOptions = batchOptions;

    this.gateway.emitStatus({ ...job });
    if (englishUrl !== parsedUrl.toString()) {
      this.addLog('info', `Đã chuyển URL sang Tiếng Anh: ${englishUrl}`);
    }

    try {
      await this.runPipeline(
        job,
        headless,
        includeAllPhotos,
        convertToJpg,
        autoRename,
        batchOptions,
      );
      return job;
    } finally {
      this.activeBatchOptions = null;
    }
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
      'Đã nhận xác nhận "Tôi đã xác minh xong, chạy tiếp" từ người dùng. Đang kiểm tra trang khách sạn...',
    );
    if (this.manualResumeResolver) {
      const resolve = this.manualResumeResolver;
      this.manualResumeResolver = null;
      resolve();
    }
    return { resumed: true, message: 'Đang kiểm tra lại trang và tiếp tục...' };
  }

  async stopJob(): Promise<{ stopped: boolean; message: string }> {
    if (
      !this.currentJob ||
      (this.currentJob.status !== 'running' &&
        this.currentJob.status !== 'waiting_verification')
    ) {
      return { stopped: false, message: 'Không có tiến trình nào đang chạy.' };
    }

    this.addLog('warn', 'Người dùng yêu cầu dừng tiến trình...');
    this.abortController?.abort();
    if (this.manualResumeResolver) {
      const resolve = this.manualResumeResolver;
      this.manualResumeResolver = null;
      resolve();
    }

    this.currentJob.status = 'stopped';
    this.currentJob.step = 'Đã dừng theo yêu cầu';
    this.currentJob.completedAt = Date.now();

    if (this.activeContext) {
      await this.activeContext.close().catch(() => undefined);
      this.activeContext = null;
    }

    this.gateway.emitStatus({
      status: this.currentJob.status,
      step: this.currentJob.step,
      completedAt: this.currentJob.completedAt,
    });
    return { stopped: true, message: 'Đã dừng tiến trình.' };
  }

  private validateUrl(rawUrl: string): URL {
    let parsed: URL;
    try {
      parsed = new URL((rawUrl || '').trim());
    } catch {
      throw new BadRequestException('Đường dẫn URL không hợp lệ.');
    }

    if (!['http:', 'https:'].includes(parsed.protocol)) {
      throw new BadRequestException('Chỉ hỗ trợ URL HTTP/HTTPS.');
    }

    if (!parsed.hostname.toLowerCase().includes('hotels.com')) {
      throw new BadRequestException(
        'Vui lòng nhập đường dẫn khách sạn thuộc tên miền hotels.com.',
      );
    }

    return parsed;
  }

  private formatTime(): string {
    return new Date().toLocaleTimeString('vi-VN', { hour12: false });
  }

  private addLog(level: LogEntry['level'], message: string) {
    if (!this.currentJob) return;
    const entry: LogEntry = {
      timestamp: this.formatTime(),
      level,
      message,
    };
    this.currentJob.logs.push(entry);
    if (this.currentJob.logs.length > 500) {
      this.currentJob.logs.shift();
    }
    this.gateway.emitLog(entry);
    this.activeBatchOptions?.onLog?.(entry);
    this.logger.log(`[${level.toUpperCase()}] ${message}`);
  }

  private updateStep(step: string, extra?: Partial<JobState>) {
    if (!this.currentJob) return;
    this.currentJob.step = step;
    if (extra) {
      Object.assign(this.currentJob, extra);
    }
    this.gateway.emitStatus({
      step,
      ...extra,
    });
    this.activeBatchOptions?.onStep?.(step);
  }

  private async launchPersistentBrowser(
    headless: boolean,
  ): Promise<BrowserContext> {
    fs.mkdirSync(this.chromeProfileDir, { recursive: true });
    const launchArgs = [
      '--start-maximized',
      '--disable-blink-features=AutomationControlled',
      ...CHROME_CACHE_CAP_ARGS,
    ];
    const slowMo = headless ? 40 : 150;

    try {
      this.addLog(
        'info',
        `Đang mở cửa sổ Google Chrome với profile ./chrome-profile (${headless ? 'headless: true' : 'headless: false'})...`,
      );
      return await chromium.launchPersistentContext(this.chromeProfileDir, {
        headless,
        channel: 'chrome',
        viewport: headless ? { width: 1440, height: 900 } : null,
        ignoreDefaultArgs: ['--enable-automation'],
        args: launchArgs,
        slowMo,
        locale: 'en-US',
      });
    } catch (chromeErr) {
      this.addLog(
        'warn',
        `Không khởi chạy được Chrome channel (${chromeErr instanceof Error ? chromeErr.message : 'unknown'}), chuyển sang Chromium tích hợp...`,
      );
      return await chromium.launchPersistentContext(this.chromeProfileDir, {
        headless,
        viewport: headless ? { width: 1440, height: 900 } : null,
        ignoreDefaultArgs: ['--enable-automation'],
        args: launchArgs,
        slowMo,
        locale: 'en-US',
      });
    }
  }

  private async waitForOverviewOrManualVerification(
    page: Page,
    job: JobState,
    signal?: AbortSignal,
  ): Promise<void> {
    const isOverviewVisible = async () =>
      page
        .locator('#Overview')
        .first()
        .isVisible()
        .catch(() => false);

    if (await isOverviewVisible()) {
      return;
    }

    // Kiểm tra thêm một nhịp ngắn trong trường hợp DOM đang hydrate
    await page.waitForTimeout(1500);
    if (await isOverviewVisible()) {
      return;
    }

    // Không tìm thấy #Overview (có thể đang ở trang xác minh "Hãy thể hiện mình là con người...")
    // Tuyệt đối KHÔNG đóng Chrome hay dừng lỗi: giữ nguyên cửa sổ Chrome thật và chờ tối đa 5 phút.
    job.status = 'waiting_verification';
    this.updateStep(
      'Đang chờ bạn tự xác minh trên cửa sổ Google Chrome thật (tối đa 5 phút)...',
      { status: 'waiting_verification' },
    );
    this.activeBatchOptions?.onVerificationChange?.(
      true,
      'Hotels.com đang yêu cầu xác minh trên cửa sổ Google Chrome thật. Hãy hoàn tất rồi bấm Tiếp tục.',
    );
    this.addLog(
      'warn',
      'Chưa thấy #Overview (có thể Hotels.com đang hiện trang "Hãy thể hiện mình là con người..."). Cửa sổ Chrome vẫn được giữ mở — vui lòng tự kéo xác minh trực tiếp trên Chrome, hoặc bấm "Tôi đã xác minh xong, chạy tiếp".',
    );
    await page.bringToFront().catch(() => undefined);

    const maxWaitMs = 5 * 60 * 1000;
    const deadline = Date.now() + maxWaitMs;
    let lastHintTime = Date.now();

    while (Date.now() < deadline) {
      if (signal?.aborted) {
        this.activeBatchOptions?.onVerificationChange?.(false);
        throw new Error('Đã hủy tiến trình');
      }
      if (page.isClosed()) {
        this.activeBatchOptions?.onVerificationChange?.(false);
        throw new Error('Cửa sổ Chrome đã bị đóng trước khi hoàn tất xác minh.');
      }

      if (await isOverviewVisible()) {
        job.status = 'running';
        this.activeBatchOptions?.onVerificationChange?.(false);
        this.updateStep(
          'Đã vượt qua xác minh! Đang lấy thông tin khách sạn...',
          { status: 'running' },
        );
        this.addLog(
          'success',
          'Đã phát hiện #Overview trên Chrome! Tiếp tục mở hộp thoại ảnh và tải về...',
        );
        return;
      }

      let wasManuallyTriggered = false;
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          if (this.manualResumeResolver === onManual) {
            this.manualResumeResolver = null;
          }
          resolve();
        }, 2000);

        const onManual = () => {
          clearTimeout(timer);
          wasManuallyTriggered = true;
          resolve();
        };
        this.manualResumeResolver = onManual;
      });

      if (signal?.aborted) {
        this.activeBatchOptions?.onVerificationChange?.(false);
        throw new Error('Đã hủy tiến trình');
      }

      if (wasManuallyTriggered) {
        await page.bringToFront().catch(() => undefined);
        // Chờ tối đa 4 giây nếu trang vừa redirect xong sau khi user xác minh
        const quickAppear = await page
          .locator('#Overview')
          .first()
          .waitFor({ state: 'visible', timeout: 4000 })
          .then(() => true)
          .catch(() => false);

        if (quickAppear) {
          job.status = 'running';
          this.activeBatchOptions?.onVerificationChange?.(false);
          this.updateStep(
            'Đã xác minh xong! Đang lấy thông tin khách sạn...',
            { status: 'running' },
          );
          this.addLog(
            'success',
            'Đã phát hiện #Overview sau khi bạn xác nhận! Đang tiếp tục mở hộp thoại ảnh...',
          );
          return;
        }

        this.addLog(
          'warn',
          'Trang Chrome vẫn chưa hiện #Overview. Cửa sổ Chrome vẫn giữ mở để bạn hoàn tất xác minh (hệ thống tự kiểm tra mỗi 2 giây)...',
        );
      } else if (Date.now() - lastHintTime >= 30000) {
        const remainSec = Math.max(
          0,
          Math.ceil((deadline - Date.now()) / 1000),
        );
        this.addLog(
          'info',
          `Vẫn đang giữ Chrome mở để chờ xác minh (#Overview)... còn tối đa ${remainSec}s.`,
        );
        lastHintTime = Date.now();
      }
    }

    this.activeBatchOptions?.onVerificationChange?.(false);
    throw new Error(
      'Hết thời gian chờ 5 phút nhưng trang khách sạn (#Overview) chưa xuất hiện.',
    );
  }

  private async runPipeline(
    job: JobState,
    headless: boolean,
    includeAllPhotos: boolean,
    convertToJpg: boolean,
    autoRename?: AutoRenameConfig,
    batchOptions?: ScraperBatchRunOptions,
  ) {
    let context: BrowserContext | null = null;
    const signal = this.abortController?.signal;
    const overnightKey = `hotels_${job.jobId}`;
    this.overnightMode?.registerActiveJob(overnightKey, `Tải Hotels.com: ${job.url}`);

    try {
      context = await this.launchPersistentBrowser(headless);
      this.activeContext = context;

      const existingPages = context.pages();
      const page =
        existingPages.length > 0 ? existingPages[0] : await context.newPage();

      await page.bringToFront().catch(() => undefined);

      if (signal?.aborted) throw new Error('Đã hủy tiến trình');

      this.updateStep('Đang mở trang khách sạn trên Google Chrome...');
      this.addLog('info', `Đang truy cập: ${job.url}`);

      await page.goto(job.url, {
        waitUntil: 'domcontentloaded',
        timeout: 60000,
      });

      await page.bringToFront().catch(() => undefined);
      await page.waitForTimeout(1500);

      // Chờ #Overview xuất hiện; nếu gặp trang xác minh thì giữ nguyên Chrome và poll mỗi 2s trong tối đa 5 phút
      await this.waitForOverviewOrManualVerification(page, job, signal);

      if (signal?.aborted) throw new Error('Đã hủy tiến trình');

      // Lấy tên khách sạn
      const rawHotelName = await page.evaluate(() => {
        const h1 = document.querySelector('h1.uitk-heading, h1');
        if (h1 && h1.textContent?.trim()) return h1.textContent.trim();

        const apollo = (window as any).__APOLLO_STATE__;
        if (apollo) {
          for (const key of Object.keys(apollo)) {
            if (apollo[key]?.summary?.name)
              return String(apollo[key].summary.name);
            if (apollo[key]?.propertyInfo?.name)
              return String(apollo[key].propertyInfo.name);
          }
        }
        return (document.title || 'Hotels_Com_Property').split('|')[0].trim();
      });

      const hotelName = rawHotelName.normalize('NFC').trim() || 'Khach_san';
      batchOptions?.onHotelDetected?.(hotelName);

      let hotelFolder = sanitizeFolderName(hotelName);
      let outputPath = path.join(this.downloadsRoot, hotelFolder);
      if (batchOptions) {
        const shared = await batchOptions.resolveSharedOutputDir(hotelName);
        hotelFolder = shared.rootFolder;
        outputPath = shared.outputPath;
      } else {
        fs.mkdirSync(outputPath, { recursive: true });
      }

      this.updateStep('Đã xác định thông tin khách sạn', {
        hotelName,
        hotelFolder,
        outputPath,
      });
      this.addLog('success', `Khách sạn: "${hotelName}" -> Folder: ${hotelFolder}`);

      if (signal?.aborted) throw new Error('Đã hủy tiến trình');

      // Cuộn tới #Overview và mở thư viện ảnh
      this.updateStep('Đang mở hộp thoại thư viện ảnh trên Chrome...');
      await page.bringToFront().catch(() => undefined);
      await page
        .locator('#Overview')
        .first()
        .scrollIntoViewIfNeeded()
        .catch(() => undefined);
      await page.waitForTimeout(500);

      const galleryOpened = await this.openPhotoGalleryDialog(page);
      if (!galleryOpened) {
        throw new Error(
          'Không mở được hộp thoại thư viện ảnh (#app-layer-thumbnail-gallery).',
        );
      }

      await page.waitForTimeout(1000);
      this.addLog('success', 'Đã mở hộp thoại thư viện ảnh');

      // Cách 1: Trích xuất trực tiếp từ __APOLLO_STATE__
      this.updateStep('Đang trích xuất dữ liệu ảnh từ __APOLLO_STATE__...');
      let scrapedTabs = await this.extractTabsFromApolloState(page);

      if (scrapedTabs.length > 0) {
        const totalApollo = scrapedTabs.reduce(
          (sum, t) => sum + t.images.length,
          0,
        );
        this.addLog(
          'success',
          `[Apollo State] Phát hiện ${scrapedTabs.length} tabs với tổng ${totalApollo} ảnh chất lượng cao.`,
        );
      } else {
        this.addLog(
          'warn',
          'Không tìm thấy productGallery trong __APOLLO_STATE__, sẽ dùng fallback DOM khi duyệt từng tab.',
        );
      }

      // Luôn duyệt trực quan các tab trên Chrome (và thu thập DOM fallback nếu Cách 1 rỗng)
      this.updateStep('Đang duyệt trực quan từng tab danh mục trên Chrome...');
      const domTabs = await this.walkTabsVisually(
        page,
        scrapedTabs.length === 0,
        signal,
      );

      if (scrapedTabs.length === 0) {
        scrapedTabs = domTabs;
        const totalDom = scrapedTabs.reduce((sum, t) => sum + t.images.length, 0);
        this.addLog(
          'success',
          `[DOM Fallback] Thu thập được ${scrapedTabs.length} tabs với ${totalDom} ảnh.`,
        );
      }

      if (scrapedTabs.length === 0) {
        throw new Error('Không thu thập được danh sách ảnh nào từ trang này.');
      }

      // Lọc bỏ "Tất cả ảnh" nếu người dùng tắt tùy chọn
      if (!includeAllPhotos) {
        const before = scrapedTabs.length;
        scrapedTabs = scrapedTabs.filter(
          (t) => !isAllPhotosCategory(t.categoryName),
        );
        this.addLog(
          'info',
          `Đã bỏ qua thư mục "Tất cả ảnh" theo cấu hình (${before} -> ${scrapedTabs.length} tabs).`,
        );
      }

      // Đảm bảo tên folder thống nhất khi chạy Batch hoặc chống trùng trong chế độ đơn lẻ
      if (batchOptions) {
        const mergedMap = new Map<string, ScrapedTab>();
        for (const tab of scrapedTabs) {
          const unifiedFolder = await resolveUnifiedCategoryFolder({
            rawName: tab.categoryName,
            categoryId: tab.categoryId,
            translator: this.folderTranslator,
            outputPath,
            workflowKey: 'step1_scraper_translate',
          });
          const key = unifiedFolder.toLowerCase();
          const existingTab = mergedMap.get(key);
          if (!existingTab) {
            mergedMap.set(key, {
              categoryId: tab.categoryId,
              categoryName: unifiedFolder.replace(/_/g, ' '),
              folderName: unifiedFolder,
              images: [...tab.images],
            });
          } else {
            const seenInTab = new Set(
              existingTab.images.map((im) => normalizeImageUrl(im.url)),
            );
            for (const im of tab.images) {
              const normU = normalizeImageUrl(im.url);
              if (!seenInTab.has(normU)) {
                seenInTab.add(normU);
                existingTab.images.push(im);
              }
            }
          }
        }
        scrapedTabs = Array.from(mergedMap.values());
      } else {
        const usedFolders = new Set<string>();
        for (const tab of scrapedTabs) {
          let folder = sanitizeFolderName(tab.categoryName);
          let counter = 2;
          while (usedFolders.has(folder.toLowerCase())) {
            folder = `${sanitizeFolderName(tab.categoryName)} (${counter++})`;
          }
          usedFolders.add(folder.toLowerCase());
          tab.folderName = folder;
        }
      }

      // Đóng persistent context ngay sau khi quét xong để giải phóng profile & tài nguyên
      if (this.activeContext) {
        await this.activeContext.close().catch(() => undefined);
        this.activeContext = null;
        context = null;
      }

      const currentLinkSeenUrls = new Set<string>();
      const preparedTabImages: ScrapedImage[][] = scrapedTabs.map((t) => {
        if (!batchOptions) return t.images;
        const folderKey = t.folderName.toLowerCase();
        let folderUrlSet = batchOptions.seenInFolderUrls.get(folderKey);
        if (!folderUrlSet) {
          folderUrlSet = new Set<string>();
          batchOptions.seenInFolderUrls.set(folderKey, folderUrlSet);
        }
        const filtered: ScrapedImage[] = [];
        for (const im of t.images) {
          const normUrl = normalizeImageUrl(im.url);
          if (
            batchOptions.seenPreviousLinkUrls.has(normUrl) ||
            folderUrlSet.has(normUrl)
          ) {
            batchOptions.onDuplicateSkipped?.();
            continue;
          }
          folderUrlSet.add(normUrl);
          currentLinkSeenUrls.add(normUrl);
          filtered.push(im);
        }
        return filtered;
      });

      // Khởi tạo tiến trình các tab
      const tabProgressList: TabProgress[] = scrapedTabs.map((t, idx) => ({
        tabIndex: idx,
        categoryName: t.categoryName,
        folderName: t.folderName,
        total: preparedTabImages[idx].length,
        downloaded: 0,
        failed: 0,
        status: 'pending',
        images: [],
      }));

      const totalImages = tabProgressList.reduce((acc, t) => acc + t.total, 0);
      job.tabs = tabProgressList;
      job.totalImages = totalImages;
      this.gateway.emitTabs(tabProgressList);
      this.updateStep(
        `Đang tải song song ${totalImages} ảnh vào ${tabProgressList.length} thư mục (concurrency = 5)...`,
        { totalImages },
      );

      // Tải ảnh song song theo từng tab (concurrency = 5)
      const downloadedUrlCache = new Map<
        string,
        { filePath: string; sizeBytes: number; ext: string }
      >();

      for (let i = 0; i < scrapedTabs.length; i++) {
        if (signal?.aborted) throw new Error('Đã hủy tiến trình');

        const imagesForTab = preparedTabImages[i];
        const tabProgress = job.tabs[i];
        if (imagesForTab.length === 0) {
          tabProgress.status = 'done';
          continue;
        }
        const tabDir = path.join(outputPath, tabProgress.folderName);
        fs.mkdirSync(tabDir, { recursive: true });

        const startSeq = batchOptions ? getNextSequenceStartInDir(tabDir) : 1;
        const tabDirKey = path.resolve(tabDir).toLowerCase();
        let reservedInDir = batchOptions?.reservedFilesByDir.get(tabDirKey);
        if (batchOptions && !reservedInDir) {
          reservedInDir = new Set<string>();
          batchOptions.reservedFilesByDir.set(tabDirKey, reservedInDir);
        }

        batchOptions?.onFolderStarted?.(
          tabProgress.folderName,
          tabProgress.categoryName,
          imagesForTab.length,
        );

        tabProgress.status = 'downloading';
        this.gateway.emitProgress({
          tabIndex: i,
          tab: { ...tabProgress },
          totalImages: job.totalImages,
          downloadedImages: job.downloadedImages,
          failedImages: job.failedImages,
        });
        this.addLog(
          'info',
          `Đang tải folder "${tabProgress.folderName}" (${imagesForTab.length} ảnh)...`,
        );

        const downloadedItems: (DownloadedImage | null)[] = new Array(
          imagesForTab.length,
        ).fill(null);

        const deepProfile = this.overnightMode?.getDeepProfile();
        const dlConcurrency = deepProfile?.enabled
          ? deepProfile.downloadConcurrency
          : 5;
        let processedInTab = 0;

        await runWithConcurrency(imagesForTab, dlConcurrency, async (img, idx) => {
          if (signal?.aborted) return;
          const seq = startSeq + idx;
          const makeFileName = (ext: string) =>
            autoRename?.enabled
              ? buildAutoRenamedFileName(
                  tabProgress.folderName,
                  seq - 1,
                  autoRename,
                  ext,
                )
              : buildImageFileName(seq, img.description, ext);

          const baseName = makeFileName('.jpg');
          const normalizedUrl = normalizeImageUrl(img.url);

          try {
            let sizeBytes = 0;
            let finalExt = '.jpg';
            const cached = downloadedUrlCache.get(normalizedUrl);
            let finalFileName =
              batchOptions && reservedInDir
                ? reserveUniqueFileName(tabDir, baseName, reservedInDir)
                : baseName;
            let destPath = path.join(tabDir, finalFileName);

            if (cached && fs.existsSync(cached.filePath)) {
              finalExt = convertToJpg ? '.jpg' : cached.ext;
              const desiredWithExt = makeFileName(finalExt);
              finalFileName =
                finalExt === '.jpg'
                  ? finalFileName
                  : batchOptions && reservedInDir
                    ? reserveUniqueFileName(tabDir, desiredWithExt, reservedInDir)
                    : desiredWithExt;
              destPath = path.join(tabDir, finalFileName);
              await fs.promises.copyFile(cached.filePath, destPath);
              sizeBytes = cached.sizeBytes;
            } else {
              const res = await downloadImageFile(
                normalizedUrl,
                destPath,
                signal,
                deepProfile?.enabled ? deepProfile.downloadRetries : 2,
                {
                  convertToJpg,
                  jpegQuality: 92,
                  verifyWithSharp: Boolean(deepProfile?.sharpIntegrityVerify),
                  minWidthPx: deepProfile?.sharpMinWidthPx || 300,
                  backoffMaxMs: deepProfile?.downloadBackoffMaxMs || 5000,
                  onNetworkRecoveryWait: async (err) => {
                    if (
                      this.overnightMode?.isOvernightEnabled() &&
                      this.overnightMode.isNetworkError(err)
                    ) {
                      return this.overnightMode.waitForNetworkRecovery(
                        'Hotels.com',
                        signal,
                        undefined,
                        (msg) => this.addLog('warn', msg),
                      );
                    }
                    return false;
                  },
                },
              );
              processedInTab += 1;
              await this.overnightMode?.maybeFlushMemory(processedInTab, signal);
              sizeBytes = res.sizeBytes;
              finalExt = res.ext;
              if (finalExt !== '.jpg') {
                const desiredWithExt = makeFileName(finalExt);
                const correctedName =
                  batchOptions && reservedInDir
                    ? reserveUniqueFileName(tabDir, desiredWithExt, reservedInDir)
                    : desiredWithExt;
                const correctedPath = path.join(tabDir, correctedName);
                await fs.promises.rename(destPath, correctedPath);
                finalFileName = correctedName;
                destPath = correctedPath;
              }
              downloadedUrlCache.set(normalizedUrl, {
                filePath: destPath,
                sizeBytes,
                ext: finalExt,
              });
            }

            const localUrl = `/downloads/${encodeURIComponent(
              hotelFolder,
            )}/${encodeURIComponent(tabProgress.folderName)}/${encodeURIComponent(
              finalFileName,
            )}`;

            const downloadedObj: DownloadedImage = {
              index: seq,
              fileName: finalFileName,
              filePath: destPath,
              localUrl,
              originalUrl: normalizedUrl,
              description: img.description,
              sizeBytes,
            };
            downloadedItems[idx] = downloadedObj;

            tabProgress.downloaded += 1;
            job.downloadedImages += 1;
            batchOptions?.onImageDownloaded?.(
              tabProgress.folderName,
              tabProgress.categoryName,
              downloadedObj,
            );
          } catch (err) {
            tabProgress.failed += 1;
            job.failedImages += 1;
            batchOptions?.onImageFailed?.(
              tabProgress.folderName,
              tabProgress.categoryName,
            );
            this.logger.warn(
              `Lỗi tải ảnh #${seq} (${normalizedUrl}): ${
                err instanceof Error ? err.message : String(err)
              }`,
            );
          }

          this.gateway.emitProgress({
            tabIndex: i,
            tab: {
              ...tabProgress,
              images: downloadedItems.filter(Boolean) as DownloadedImage[],
            },
            totalImages: job.totalImages,
            downloadedImages: job.downloadedImages,
            failedImages: job.failedImages,
          });
        });

        tabProgress.images = downloadedItems.filter(Boolean) as DownloadedImage[];
        tabProgress.status =
          tabProgress.failed > 0 && tabProgress.downloaded === 0
            ? 'error'
            : 'done';

        this.gateway.emitProgress({
          tabIndex: i,
          tab: { ...tabProgress },
          totalImages: job.totalImages,
          downloadedImages: job.downloadedImages,
          failedImages: job.failedImages,
        });

        this.addLog(
          'success',
          `Hoàn thành folder "${tabProgress.folderName}": ${tabProgress.downloaded}/${tabProgress.total} ảnh` +
            (tabProgress.failed > 0 ? ` (lỗi ${tabProgress.failed})` : ''),
        );
      }

      if (batchOptions) {
        for (const u of currentLinkSeenUrls) {
          batchOptions.seenPreviousLinkUrls.add(u);
        }
      }

      if (signal?.aborted) {
        return;
      }

      job.status = 'completed';
      job.completedAt = Date.now();
      job.step = `Hoàn tất! Đã tải ${job.downloadedImages}/${job.totalImages} ảnh vào ${job.tabs.length} thư mục.`;
      this.addLog('success', job.step);
      this.gateway.emitComplete({ ...job });
      if (!batchOptions) {
        this.activityLog?.record({
          step: 'step1',
          toolName: 'Tải Hotels.com',
          targetName: job.hotelName || job.hotelFolder || 'Hotels.com',
          inputSummary: job.url,
          outputDir: job.outputPath,
          statsText: `${job.downloadedImages}/${job.totalImages} ảnh • ${job.tabs.length} thư mục`,
          durationSec: (job.completedAt - job.startedAt) / 1000,
          status: 'success',
        });
      }
    } catch (err) {
      if (signal?.aborted || job.status === 'stopped') {
        if (!batchOptions) {
          this.activityLog?.record({
            step: 'step1',
            toolName: 'Tải Hotels.com',
            targetName: job.hotelName || job.hotelFolder || 'Hotels.com',
            inputSummary: job.url,
            outputDir: job.outputPath,
            statsText: `Đã dừng (${job.downloadedImages} ảnh)`,
            durationSec: (Date.now() - job.startedAt) / 1000,
            status: 'stopped',
          });
        }
        return;
      }
      const message =
        err instanceof Error ? err.message : 'Có lỗi xảy ra khi xử lý.';
      job.status = 'error';
      job.error = message;
      job.step = `Lỗi: ${message}`;
      job.completedAt = Date.now();
      this.addLog('error', message);
      this.gateway.emitError({ message, job: { ...job } });
      if (!batchOptions) {
        this.activityLog?.record({
          step: 'step1',
          toolName: 'Tải Hotels.com',
          targetName: job.hotelName || job.hotelFolder || 'Hotels.com',
          inputSummary: job.url,
          outputDir: job.outputPath,
          statsText: `Lỗi: ${message}`,
          durationSec: (job.completedAt - job.startedAt) / 1000,
          status: 'error',
        });
      }
    } finally {
      this.overnightMode?.unregisterActiveJob(overnightKey);
      this.manualResumeResolver = null;
      if (this.activeContext) {
        await this.activeContext.close().catch(() => undefined);
        this.activeContext = null;
      } else if (context) {
        await context.close().catch(() => undefined);
      }
    }
  }

  private async openPhotoGalleryDialog(page: Page): Promise<boolean> {
    const triggerSelectors = [
      '#Overview button.uitk-button-overlay',
      '#Overview figure button.uitk-image-link',
      'button[aria-label*="ảnh"]',
      'button[aria-label*="photo" i]',
      '[data-stid="open-hotel-gallery"]',
      '#Overview button[type="button"]',
    ];

    for (const selector of triggerSelectors) {
      const locator = page.locator(selector).first();
      const count = await locator.count().catch(() => 0);
      if (count === 0) continue;

      try {
        const visible = await locator.isVisible().catch(() => false);
        if (!visible) continue;

        this.addLog('info', `Click mở thư viện ảnh (${selector})...`);
        await locator.click({ timeout: 5000 });

        const dialog = page
          .locator('#app-layer-thumbnail-gallery, [role="dialog"]')
          .first();
        const appeared = await dialog
          .waitFor({ state: 'visible', timeout: 8000 })
          .then(() => true)
          .catch(() => false);

        if (appeared) {
          return true;
        }
      } catch {
        // Thử selector tiếp theo
      }
    }

    return page
      .locator('#app-layer-thumbnail-gallery')
      .isVisible()
      .catch(() => false);
  }

  private async extractTabsFromApolloState(page: Page): Promise<ScrapedTab[]> {
    const rawTabs = await page.evaluate(() => {
      const state = (window as any).__APOLLO_STATE__;
      if (!state || typeof state !== 'object') return [];

      const resolveNode = (val: any, seen = new Set<string>()): any => {
        if (val === null || val === undefined) return val;
        if (Array.isArray(val)) {
          return val.map((item) => resolveNode(item, seen));
        }
        if (typeof val === 'object') {
          if (typeof val.__ref === 'string') {
            if (seen.has(val.__ref) || !state[val.__ref]) return val;
            const nextSeen = new Set(seen);
            nextSeen.add(val.__ref);
            return resolveNode(state[val.__ref], nextSeen);
          }
          const out: Record<string, any> = {};
          for (const k of Object.keys(val)) {
            out[k] = resolveNode(val[k], seen);
          }
          return out;
        }
        return val;
      };

      let galleryObj: any = null;
      const root = state.ROOT_QUERY;
      if (root && typeof root === 'object') {
        const pgKey = Object.keys(root).find((k) =>
          k.startsWith('productGallery('),
        );
        if (pgKey) {
          galleryObj = resolveNode(root[pgKey]);
        }
      }

      if (!galleryObj || !Array.isArray(galleryObj.categorizedImages)) {
        for (const key of Object.keys(state)) {
          if (Array.isArray(state[key]?.categorizedImages)) {
            galleryObj = resolveNode(state[key]);
            break;
          }
        }
      }

      if (!galleryObj || !Array.isArray(galleryObj.categorizedImages)) {
        return [];
      }

      const tabs: Array<{
        categoryId: string;
        categoryName: string;
        images: Array<{ url: string; description: string }>;
      }> = [];

      for (const cat of galleryObj.categorizedImages) {
        if (!cat) continue;
        const categoryId = String(cat.categoryId || cat.id || '').trim();
        const categoryName = String(
          cat.categoryName || cat.name || cat.title || 'Other',
        ).trim();
        const rawImages = Array.isArray(cat.images) ? cat.images : [];
        const seenUrls = new Set<string>();
        const images: Array<{ url: string; description: string }> = [];

        for (const item of rawImages) {
          if (!item) continue;
          const url = String(
            item?.image?.url || item?.url || item?.imageUrl || '',
          ).trim();
          if (!url || url.startsWith('data:')) continue;
          if (seenUrls.has(url)) continue;
          seenUrls.add(url);

          const description = String(
            item?.description ||
              item?.image?.description ||
              item?.accessibility ||
              '',
          ).trim();
          images.push({ url, description });
        }

        if (images.length > 0) {
          tabs.push({ categoryId, categoryName, images });
        }
      }

      return tabs;
    });

    return rawTabs.map((t) => {
      const englishCategory = mapCategoryToEnglish(t.categoryId, t.categoryName);
      return {
        categoryId: t.categoryId,
        categoryName: englishCategory,
        folderName: sanitizeFolderName(englishCategory),
        images: t.images,
      };
    });
  }

  private async walkTabsVisually(
    page: Page,
    collectFromDom: boolean,
    signal?: AbortSignal,
  ): Promise<ScrapedTab[]> {
    const dialogSelector = '#app-layer-thumbnail-gallery';
    const hasGalleryId = await page
      .locator(dialogSelector)
      .isVisible()
      .catch(() => false);
    const rootSel = hasGalleryId ? dialogSelector : '[role="dialog"]';

    const tabItemSel = `${rootSel} [data-stid="carousel-container"] [data-stid="carousel-item"] button.uitk-card-link`;
    const nextBtnSel = `${rootSel} [data-stid="carousel-nav-next"]`;
    const sheetSel = `${rootSel} .uitk-sheet-content`;

    await page
      .locator(tabItemSel)
      .first()
      .waitFor({ state: 'visible', timeout: 8000 })
      .catch(() => undefined);

    const tabCount = await page.locator(tabItemSel).count().catch(() => 0);
    if (tabCount === 0) {
      this.addLog('warn', 'Không tìm thấy danh sách tab danh mục trong hộp thoại.');
      return [];
    }

    this.addLog(
      'info',
      `Phát hiện ${tabCount} tab danh mục trong hộp thoại ảnh, đang duyệt trực quan...`,
    );

    const collectedTabs: ScrapedTab[] = [];

    for (let i = 0; i < tabCount; i++) {
      if (signal?.aborted) break;

      const tabBtn = page.locator(tabItemSel).nth(i);

      for (let step = 0; step < 5; step++) {
        const box = await tabBtn.boundingBox().catch(() => null);
        const visible = await tabBtn.isVisible().catch(() => false);
        if (visible && box && box.width > 0 && box.x >= 0) break;

        const nextBtn = page.locator(nextBtnSel).first();
        if (await nextBtn.isVisible().catch(() => false)) {
          await nextBtn.click({ force: true }).catch(() => undefined);
          await page.waitForTimeout(250);
        } else {
          await tabBtn.scrollIntoViewIfNeeded().catch(() => undefined);
          break;
        }
      }

      const tabName = await tabBtn
        .evaluate((el) => {
          const nameAttr = el.getAttribute('name');
          const scrim = el.querySelector('.in-bottom-scrim')?.textContent;
          const text = el.textContent;
          return (nameAttr || scrim || text || '').trim();
        })
        .catch(() => `Tab ${i + 1}`);

      await tabBtn.click({ force: true }).catch(() => undefined);
      await page.waitForTimeout(450);

      if (collectFromDom) {
        const domImages = await this.scrollSheetAndCollectImages(page, sheetSel);
        if (domImages.length > 0) {
          const englishTab = mapCategoryToEnglish(undefined, tabName);
          collectedTabs.push({
            categoryName: englishTab,
            folderName: sanitizeFolderName(englishTab),
            images: domImages,
          });
        }
      } else {
        const deepProfile = this.overnightMode?.getDeepProfile();
        const stepPx = deepProfile?.enabled ? deepProfile.scrollStepPx : 380;
        const waitMs = deepProfile?.enabled ? deepProfile.scrollDelayMs : 350;
        await page
          .evaluate(
            ({ sel, step }) => {
              const container = document.querySelector(sel);
              if (container) {
                container.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
                container.scrollBy({ top: step, behavior: 'smooth' });
              }
            },
            { sel: sheetSel, step: stepPx },
          )
          .catch(() => undefined);
        await page.waitForTimeout(waitMs);
      }

      this.addLog('info', `Đã kiểm tra tab [${i + 1}/${tabCount}]: "${tabName}"`);
    }

    return collectedTabs;
  }

  private async scrollSheetAndCollectImages(
    page: Page,
    sheetSel: string,
  ): Promise<ScrapedImage[]> {
    const deepProfile = this.overnightMode?.getDeepProfile();
    const stepPx = deepProfile?.enabled ? deepProfile.scrollStepPx : 500;
    const waitMs = deepProfile?.enabled ? deepProfile.scrollDelayMs : 200;

    await page
      .evaluate(
        async ({ sel, step, delay }) => {
          const el = document.querySelector(sel) || document.documentElement;
          const maxScroll = el.scrollHeight || 2000;
          for (let y = 0; y <= maxScroll; y += step) {
            el.scrollTo(0, y);
            await new Promise((r) => setTimeout(r, delay));
          }
          el.scrollTo(0, 0);
        },
        { sel: sheetSel, step: stepPx, delay: waitMs },
      )
      .catch(() => undefined);

    await page.waitForTimeout(500);

    return page.evaluate((sel) => {
      const scope = document.querySelector(sel) || document;
      const imgs = Array.from(
        scope.querySelectorAll('img.uitk-image-media, img'),
      ) as HTMLImageElement[];
      const seen = new Set<string>();
      const out: Array<{ url: string; description: string }> = [];

      for (const img of imgs) {
        const src = (img.currentSrc || img.src || '').trim();
        if (!src || src.startsWith('data:image/') || src.startsWith('data:')) {
          continue;
        }
        if (seen.has(src)) continue;
        seen.add(src);
        out.push({
          url: src,
          description: (img.alt || '').trim(),
        });
      }
      return out;
    }, sheetSel);
  }
}
