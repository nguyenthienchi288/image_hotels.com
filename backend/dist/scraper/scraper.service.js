"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __decorate = (this && this.__decorate) || function (decorators, target, key, desc) {
    var c = arguments.length, r = c < 3 ? target : desc === null ? desc = Object.getOwnPropertyDescriptor(target, key) : desc, d;
    if (typeof Reflect === "object" && typeof Reflect.decorate === "function") r = Reflect.decorate(decorators, target, key, desc);
    else for (var i = decorators.length - 1; i >= 0; i--) if (d = decorators[i]) r = (c < 3 ? d(r) : c > 3 ? d(target, key, r) : d(target, key)) || r;
    return c > 3 && r && Object.defineProperty(target, key, r), r;
};
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
var __metadata = (this && this.__metadata) || function (k, v) {
    if (typeof Reflect === "object" && typeof Reflect.metadata === "function") return Reflect.metadata(k, v);
};
var ScraperService_1;
Object.defineProperty(exports, "__esModule", { value: true });
exports.ScraperService = void 0;
const common_1 = require("@nestjs/common");
const fs = __importStar(require("fs"));
const path = __importStar(require("path"));
const playwright_1 = require("playwright");
const scraper_gateway_1 = require("./scraper.gateway");
const downloader_util_1 = require("./utils/downloader.util");
const english_util_1 = require("./utils/english.util");
const filename_util_1 = require("./utils/filename.util");
let ScraperService = ScraperService_1 = class ScraperService {
    constructor(gateway) {
        this.gateway = gateway;
        this.logger = new common_1.Logger(ScraperService_1.name);
        this.downloadsRoot = path.resolve(process.cwd(), 'downloads');
        this.chromeProfileDir = path.resolve(process.cwd(), 'chrome-profile');
        this.currentJob = null;
        this.jobHistory = new Map();
        this.activeContext = null;
        this.abortController = null;
        this.manualResumeResolver = null;
        fs.mkdirSync(this.downloadsRoot, { recursive: true });
        fs.mkdirSync(this.chromeProfileDir, { recursive: true });
        this.gateway.registerStateProvider(() => this.currentJob);
    }
    getCurrentJob() {
        return this.currentJob;
    }
    getJobById(jobId) {
        if (this.currentJob?.jobId === jobId)
            return this.currentJob;
        return this.jobHistory.get(jobId) || null;
    }
    async startJob(dto) {
        if (this.currentJob?.status === 'running' ||
            this.currentJob?.status === 'waiting_verification') {
            throw new common_1.BadRequestException('Đang có một tiến trình chạy. Vui lòng chờ hoàn tất hoặc bấm Dừng.');
        }
        const parsedUrl = this.validateUrl(dto.url);
        const englishUrl = (0, english_util_1.normalizeToEnglishHotelsUrl)(parsedUrl.toString());
        const headless = dto.headless ?? false;
        const includeAllPhotos = dto.includeAllPhotos ?? true;
        const convertToJpg = dto.convertToJpg ?? true;
        const autoRename = dto.autoRename;
        const jobId = `job_${Date.now()}`;
        const job = {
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
        this.addLog('info', `Bắt đầu tác vụ mới (${headless ? 'Headless' : 'Visual Mode - Cửa sổ Google Chrome thật'})`);
        if (englishUrl !== parsedUrl.toString()) {
            this.addLog('info', `Đã chuyển URL sang Tiếng Anh: ${englishUrl}`);
        }
        if (convertToJpg) {
            this.addLog('info', 'Chế độ chuẩn hóa ảnh tải về sang .JPG chuẩn (Sharp): BẬT');
        }
        if (autoRename?.enabled) {
            this.addLog('info', `Tự động đổi tên khi lưu: BẬT (hậu tố "${autoRename.suffix || '_ai.jpg'}")`);
        }
        void this.runPipeline(job, headless, includeAllPhotos, convertToJpg, autoRename);
        return job;
    }
    confirmVerificationDone() {
        if (!this.currentJob ||
            this.currentJob.status !== 'waiting_verification') {
            return {
                resumed: false,
                message: 'Tiến trình không ở trạng thái chờ xác minh.',
            };
        }
        this.addLog('info', 'Đã nhận xác nhận "Tôi đã xác minh xong, chạy tiếp" từ người dùng. Đang kiểm tra trang khách sạn...');
        if (this.manualResumeResolver) {
            const resolve = this.manualResumeResolver;
            this.manualResumeResolver = null;
            resolve();
        }
        return { resumed: true, message: 'Đang kiểm tra lại trang và tiếp tục...' };
    }
    async stopJob() {
        if (!this.currentJob ||
            (this.currentJob.status !== 'running' &&
                this.currentJob.status !== 'waiting_verification')) {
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
    validateUrl(rawUrl) {
        let parsed;
        try {
            parsed = new URL((rawUrl || '').trim());
        }
        catch {
            throw new common_1.BadRequestException('Đường dẫn URL không hợp lệ.');
        }
        if (!['http:', 'https:'].includes(parsed.protocol)) {
            throw new common_1.BadRequestException('Chỉ hỗ trợ URL HTTP/HTTPS.');
        }
        if (!parsed.hostname.toLowerCase().includes('hotels.com')) {
            throw new common_1.BadRequestException('Vui lòng nhập đường dẫn khách sạn thuộc tên miền hotels.com.');
        }
        return parsed;
    }
    formatTime() {
        return new Date().toLocaleTimeString('vi-VN', { hour12: false });
    }
    addLog(level, message) {
        if (!this.currentJob)
            return;
        const entry = {
            timestamp: this.formatTime(),
            level,
            message,
        };
        this.currentJob.logs.push(entry);
        if (this.currentJob.logs.length > 500) {
            this.currentJob.logs.shift();
        }
        this.gateway.emitLog(entry);
        this.logger.log(`[${level.toUpperCase()}] ${message}`);
    }
    updateStep(step, extra) {
        if (!this.currentJob)
            return;
        this.currentJob.step = step;
        if (extra) {
            Object.assign(this.currentJob, extra);
        }
        this.gateway.emitStatus({
            step,
            ...extra,
        });
    }
    async launchPersistentBrowser(headless) {
        fs.mkdirSync(this.chromeProfileDir, { recursive: true });
        const launchArgs = [
            '--start-maximized',
            '--disable-blink-features=AutomationControlled',
        ];
        const slowMo = headless ? 40 : 150;
        try {
            this.addLog('info', `Đang mở cửa sổ Google Chrome với profile ./chrome-profile (${headless ? 'headless: true' : 'headless: false'})...`);
            return await playwright_1.chromium.launchPersistentContext(this.chromeProfileDir, {
                headless,
                channel: 'chrome',
                viewport: headless ? { width: 1440, height: 900 } : null,
                ignoreDefaultArgs: ['--enable-automation'],
                args: launchArgs,
                slowMo,
                locale: 'en-US',
            });
        }
        catch (chromeErr) {
            this.addLog('warn', `Không khởi chạy được Chrome channel (${chromeErr instanceof Error ? chromeErr.message : 'unknown'}), chuyển sang Chromium tích hợp...`);
            return await playwright_1.chromium.launchPersistentContext(this.chromeProfileDir, {
                headless,
                viewport: headless ? { width: 1440, height: 900 } : null,
                ignoreDefaultArgs: ['--enable-automation'],
                args: launchArgs,
                slowMo,
                locale: 'en-US',
            });
        }
    }
    async waitForOverviewOrManualVerification(page, job, signal) {
        const isOverviewVisible = async () => page
            .locator('#Overview')
            .first()
            .isVisible()
            .catch(() => false);
        if (await isOverviewVisible()) {
            return;
        }
        await page.waitForTimeout(1500);
        if (await isOverviewVisible()) {
            return;
        }
        job.status = 'waiting_verification';
        this.updateStep('Đang chờ bạn tự xác minh trên cửa sổ Google Chrome thật (tối đa 5 phút)...', { status: 'waiting_verification' });
        this.addLog('warn', 'Chưa thấy #Overview (có thể Hotels.com đang hiện trang "Hãy thể hiện mình là con người..."). Cửa sổ Chrome vẫn được giữ mở — vui lòng tự kéo xác minh trực tiếp trên Chrome, hoặc bấm "Tôi đã xác minh xong, chạy tiếp".');
        await page.bringToFront().catch(() => undefined);
        const maxWaitMs = 5 * 60 * 1000;
        const deadline = Date.now() + maxWaitMs;
        let lastHintTime = Date.now();
        while (Date.now() < deadline) {
            if (signal?.aborted) {
                throw new Error('Đã hủy tiến trình');
            }
            if (page.isClosed()) {
                throw new Error('Cửa sổ Chrome đã bị đóng trước khi hoàn tất xác minh.');
            }
            if (await isOverviewVisible()) {
                job.status = 'running';
                this.updateStep('Đã vượt qua xác minh! Đang lấy thông tin khách sạn...', { status: 'running' });
                this.addLog('success', 'Đã phát hiện #Overview trên Chrome! Tiếp tục mở hộp thoại ảnh và tải về...');
                return;
            }
            let wasManuallyTriggered = false;
            await new Promise((resolve) => {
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
                throw new Error('Đã hủy tiến trình');
            }
            if (wasManuallyTriggered) {
                await page.bringToFront().catch(() => undefined);
                const quickAppear = await page
                    .locator('#Overview')
                    .first()
                    .waitFor({ state: 'visible', timeout: 4000 })
                    .then(() => true)
                    .catch(() => false);
                if (quickAppear) {
                    job.status = 'running';
                    this.updateStep('Đã xác minh xong! Đang lấy thông tin khách sạn...', { status: 'running' });
                    this.addLog('success', 'Đã phát hiện #Overview sau khi bạn xác nhận! Đang tiếp tục mở hộp thoại ảnh...');
                    return;
                }
                this.addLog('warn', 'Trang Chrome vẫn chưa hiện #Overview. Cửa sổ Chrome vẫn giữ mở để bạn hoàn tất xác minh (hệ thống tự kiểm tra mỗi 2 giây)...');
            }
            else if (Date.now() - lastHintTime >= 30000) {
                const remainSec = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
                this.addLog('info', `Vẫn đang giữ Chrome mở để chờ xác minh (#Overview)... còn tối đa ${remainSec}s.`);
                lastHintTime = Date.now();
            }
        }
        throw new Error('Hết thời gian chờ 5 phút nhưng trang khách sạn (#Overview) chưa xuất hiện.');
    }
    async runPipeline(job, headless, includeAllPhotos, convertToJpg, autoRename) {
        let context = null;
        const signal = this.abortController?.signal;
        try {
            context = await this.launchPersistentBrowser(headless);
            this.activeContext = context;
            const existingPages = context.pages();
            const page = existingPages.length > 0 ? existingPages[0] : await context.newPage();
            await page.bringToFront().catch(() => undefined);
            if (signal?.aborted)
                throw new Error('Đã hủy tiến trình');
            this.updateStep('Đang mở trang khách sạn trên Google Chrome...');
            this.addLog('info', `Đang truy cập: ${job.url}`);
            await page.goto(job.url, {
                waitUntil: 'domcontentloaded',
                timeout: 60000,
            });
            await page.bringToFront().catch(() => undefined);
            await page.waitForTimeout(1500);
            await this.waitForOverviewOrManualVerification(page, job, signal);
            if (signal?.aborted)
                throw new Error('Đã hủy tiến trình');
            const rawHotelName = await page.evaluate(() => {
                const h1 = document.querySelector('h1.uitk-heading, h1');
                if (h1 && h1.textContent?.trim())
                    return h1.textContent.trim();
                const apollo = window.__APOLLO_STATE__;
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
            const hotelFolder = (0, filename_util_1.sanitizeFolderName)(hotelName);
            const outputPath = path.join(this.downloadsRoot, hotelFolder);
            fs.mkdirSync(outputPath, { recursive: true });
            this.updateStep('Đã xác định thông tin khách sạn', {
                hotelName,
                hotelFolder,
                outputPath,
            });
            this.addLog('success', `Khách sạn: "${hotelName}" -> Folder: ${hotelFolder}`);
            if (signal?.aborted)
                throw new Error('Đã hủy tiến trình');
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
                throw new Error('Không mở được hộp thoại thư viện ảnh (#app-layer-thumbnail-gallery).');
            }
            await page.waitForTimeout(1000);
            this.addLog('success', 'Đã mở hộp thoại thư viện ảnh');
            this.updateStep('Đang trích xuất dữ liệu ảnh từ __APOLLO_STATE__...');
            let scrapedTabs = await this.extractTabsFromApolloState(page);
            if (scrapedTabs.length > 0) {
                const totalApollo = scrapedTabs.reduce((sum, t) => sum + t.images.length, 0);
                this.addLog('success', `[Apollo State] Phát hiện ${scrapedTabs.length} tabs với tổng ${totalApollo} ảnh chất lượng cao.`);
            }
            else {
                this.addLog('warn', 'Không tìm thấy productGallery trong __APOLLO_STATE__, sẽ dùng fallback DOM khi duyệt từng tab.');
            }
            this.updateStep('Đang duyệt trực quan từng tab danh mục trên Chrome...');
            const domTabs = await this.walkTabsVisually(page, scrapedTabs.length === 0, signal);
            if (scrapedTabs.length === 0) {
                scrapedTabs = domTabs;
                const totalDom = scrapedTabs.reduce((sum, t) => sum + t.images.length, 0);
                this.addLog('success', `[DOM Fallback] Thu thập được ${scrapedTabs.length} tabs với ${totalDom} ảnh.`);
            }
            if (scrapedTabs.length === 0) {
                throw new Error('Không thu thập được danh sách ảnh nào từ trang này.');
            }
            if (!includeAllPhotos) {
                const before = scrapedTabs.length;
                scrapedTabs = scrapedTabs.filter((t) => !(0, filename_util_1.isAllPhotosCategory)(t.categoryName));
                this.addLog('info', `Đã bỏ qua thư mục "Tất cả ảnh" theo cấu hình (${before} -> ${scrapedTabs.length} tabs).`);
            }
            const usedFolders = new Set();
            for (const tab of scrapedTabs) {
                let folder = (0, filename_util_1.sanitizeFolderName)(tab.categoryName);
                let counter = 2;
                while (usedFolders.has(folder.toLowerCase())) {
                    folder = `${(0, filename_util_1.sanitizeFolderName)(tab.categoryName)} (${counter++})`;
                }
                usedFolders.add(folder.toLowerCase());
                tab.folderName = folder;
            }
            if (this.activeContext) {
                await this.activeContext.close().catch(() => undefined);
                this.activeContext = null;
                context = null;
            }
            const tabProgressList = scrapedTabs.map((t, idx) => ({
                tabIndex: idx,
                categoryName: t.categoryName,
                folderName: t.folderName,
                total: t.images.length,
                downloaded: 0,
                failed: 0,
                status: 'pending',
                images: [],
            }));
            const totalImages = tabProgressList.reduce((acc, t) => acc + t.total, 0);
            job.tabs = tabProgressList;
            job.totalImages = totalImages;
            this.gateway.emitTabs(tabProgressList);
            this.updateStep(`Đang tải song song ${totalImages} ảnh vào ${tabProgressList.length} thư mục (concurrency = 5)...`, { totalImages });
            const downloadedUrlCache = new Map();
            for (let i = 0; i < scrapedTabs.length; i++) {
                if (signal?.aborted)
                    throw new Error('Đã hủy tiến trình');
                const scrapedTab = scrapedTabs[i];
                const tabProgress = job.tabs[i];
                const tabDir = path.join(outputPath, tabProgress.folderName);
                fs.mkdirSync(tabDir, { recursive: true });
                tabProgress.status = 'downloading';
                this.gateway.emitProgress({
                    tabIndex: i,
                    tab: { ...tabProgress },
                    totalImages: job.totalImages,
                    downloadedImages: job.downloadedImages,
                    failedImages: job.failedImages,
                });
                this.addLog('info', `Đang tải folder "${tabProgress.folderName}" (${scrapedTab.images.length} ảnh)...`);
                const downloadedItems = new Array(scrapedTab.images.length).fill(null);
                await (0, downloader_util_1.runWithConcurrency)(scrapedTab.images, 5, async (img, idx) => {
                    if (signal?.aborted)
                        return;
                    const seq = idx + 1;
                    const makeFileName = (ext) => autoRename?.enabled
                        ? (0, filename_util_1.buildAutoRenamedFileName)(tabProgress.folderName, idx, autoRename, ext)
                        : (0, filename_util_1.buildImageFileName)(seq, img.description, ext);
                    const baseName = makeFileName('.jpg');
                    const normalizedUrl = (0, downloader_util_1.normalizeImageUrl)(img.url);
                    try {
                        let sizeBytes = 0;
                        let finalExt = '.jpg';
                        const cached = downloadedUrlCache.get(normalizedUrl);
                        let finalFileName = baseName;
                        let destPath = path.join(tabDir, finalFileName);
                        if (cached && fs.existsSync(cached.filePath)) {
                            finalExt = convertToJpg ? '.jpg' : cached.ext;
                            finalFileName = makeFileName(finalExt);
                            destPath = path.join(tabDir, finalFileName);
                            await fs.promises.copyFile(cached.filePath, destPath);
                            sizeBytes = cached.sizeBytes;
                        }
                        else {
                            const res = await (0, downloader_util_1.downloadImageFile)(normalizedUrl, destPath, signal, 2, { convertToJpg, jpegQuality: 92 });
                            sizeBytes = res.sizeBytes;
                            finalExt = res.ext;
                            if (finalExt !== '.jpg') {
                                const correctedName = makeFileName(finalExt);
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
                        const localUrl = `/downloads/${encodeURIComponent(hotelFolder)}/${encodeURIComponent(tabProgress.folderName)}/${encodeURIComponent(finalFileName)}`;
                        downloadedItems[idx] = {
                            index: seq,
                            fileName: finalFileName,
                            filePath: destPath,
                            localUrl,
                            originalUrl: normalizedUrl,
                            description: img.description,
                            sizeBytes,
                        };
                        tabProgress.downloaded += 1;
                        job.downloadedImages += 1;
                    }
                    catch (err) {
                        tabProgress.failed += 1;
                        job.failedImages += 1;
                        this.logger.warn(`Lỗi tải ảnh #${seq} (${normalizedUrl}): ${err instanceof Error ? err.message : String(err)}`);
                    }
                    this.gateway.emitProgress({
                        tabIndex: i,
                        tab: {
                            ...tabProgress,
                            images: downloadedItems.filter(Boolean),
                        },
                        totalImages: job.totalImages,
                        downloadedImages: job.downloadedImages,
                        failedImages: job.failedImages,
                    });
                });
                tabProgress.images = downloadedItems.filter(Boolean);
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
                this.addLog('success', `Hoàn thành folder "${tabProgress.folderName}": ${tabProgress.downloaded}/${tabProgress.total} ảnh` +
                    (tabProgress.failed > 0 ? ` (lỗi ${tabProgress.failed})` : ''));
            }
            if (signal?.aborted) {
                return;
            }
            job.status = 'completed';
            job.completedAt = Date.now();
            job.step = `Hoàn tất! Đã tải ${job.downloadedImages}/${job.totalImages} ảnh vào ${job.tabs.length} thư mục.`;
            this.addLog('success', job.step);
            this.gateway.emitComplete({ ...job });
        }
        catch (err) {
            if (signal?.aborted || job.status === 'stopped') {
                return;
            }
            const message = err instanceof Error ? err.message : 'Có lỗi xảy ra khi xử lý.';
            job.status = 'error';
            job.error = message;
            job.step = `Lỗi: ${message}`;
            job.completedAt = Date.now();
            this.addLog('error', message);
            this.gateway.emitError({ message, job: { ...job } });
        }
        finally {
            this.manualResumeResolver = null;
            if (this.activeContext) {
                await this.activeContext.close().catch(() => undefined);
                this.activeContext = null;
            }
            else if (context) {
                await context.close().catch(() => undefined);
            }
        }
    }
    async openPhotoGalleryDialog(page) {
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
            if (count === 0)
                continue;
            try {
                const visible = await locator.isVisible().catch(() => false);
                if (!visible)
                    continue;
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
            }
            catch {
            }
        }
        return page
            .locator('#app-layer-thumbnail-gallery')
            .isVisible()
            .catch(() => false);
    }
    async extractTabsFromApolloState(page) {
        const rawTabs = await page.evaluate(() => {
            const state = window.__APOLLO_STATE__;
            if (!state || typeof state !== 'object')
                return [];
            const resolveNode = (val, seen = new Set()) => {
                if (val === null || val === undefined)
                    return val;
                if (Array.isArray(val)) {
                    return val.map((item) => resolveNode(item, seen));
                }
                if (typeof val === 'object') {
                    if (typeof val.__ref === 'string') {
                        if (seen.has(val.__ref) || !state[val.__ref])
                            return val;
                        const nextSeen = new Set(seen);
                        nextSeen.add(val.__ref);
                        return resolveNode(state[val.__ref], nextSeen);
                    }
                    const out = {};
                    for (const k of Object.keys(val)) {
                        out[k] = resolveNode(val[k], seen);
                    }
                    return out;
                }
                return val;
            };
            let galleryObj = null;
            const root = state.ROOT_QUERY;
            if (root && typeof root === 'object') {
                const pgKey = Object.keys(root).find((k) => k.startsWith('productGallery('));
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
            const tabs = [];
            for (const cat of galleryObj.categorizedImages) {
                if (!cat)
                    continue;
                const categoryId = String(cat.categoryId || cat.id || '').trim();
                const categoryName = String(cat.categoryName || cat.name || cat.title || 'Other').trim();
                const rawImages = Array.isArray(cat.images) ? cat.images : [];
                const seenUrls = new Set();
                const images = [];
                for (const item of rawImages) {
                    if (!item)
                        continue;
                    const url = String(item?.image?.url || item?.url || item?.imageUrl || '').trim();
                    if (!url || url.startsWith('data:'))
                        continue;
                    if (seenUrls.has(url))
                        continue;
                    seenUrls.add(url);
                    const description = String(item?.description ||
                        item?.image?.description ||
                        item?.accessibility ||
                        '').trim();
                    images.push({ url, description });
                }
                if (images.length > 0) {
                    tabs.push({ categoryId, categoryName, images });
                }
            }
            return tabs;
        });
        return rawTabs.map((t) => {
            const englishCategory = (0, english_util_1.mapCategoryToEnglish)(t.categoryId, t.categoryName);
            return {
                categoryId: t.categoryId,
                categoryName: englishCategory,
                folderName: (0, filename_util_1.sanitizeFolderName)(englishCategory),
                images: t.images,
            };
        });
    }
    async walkTabsVisually(page, collectFromDom, signal) {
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
        this.addLog('info', `Phát hiện ${tabCount} tab danh mục trong hộp thoại ảnh, đang duyệt trực quan...`);
        const collectedTabs = [];
        for (let i = 0; i < tabCount; i++) {
            if (signal?.aborted)
                break;
            const tabBtn = page.locator(tabItemSel).nth(i);
            for (let step = 0; step < 5; step++) {
                const box = await tabBtn.boundingBox().catch(() => null);
                const visible = await tabBtn.isVisible().catch(() => false);
                if (visible && box && box.width > 0 && box.x >= 0)
                    break;
                const nextBtn = page.locator(nextBtnSel).first();
                if (await nextBtn.isVisible().catch(() => false)) {
                    await nextBtn.click({ force: true }).catch(() => undefined);
                    await page.waitForTimeout(250);
                }
                else {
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
                    const englishTab = (0, english_util_1.mapCategoryToEnglish)(undefined, tabName);
                    collectedTabs.push({
                        categoryName: englishTab,
                        folderName: (0, filename_util_1.sanitizeFolderName)(englishTab),
                        images: domImages,
                    });
                }
            }
            else {
                await page
                    .evaluate((sel) => {
                    const container = document.querySelector(sel);
                    if (container) {
                        container.scrollTo({ top: 0, behavior: 'instant' });
                        container.scrollBy({ top: 380, behavior: 'smooth' });
                    }
                }, sheetSel)
                    .catch(() => undefined);
                await page.waitForTimeout(350);
            }
            this.addLog('info', `Đã kiểm tra tab [${i + 1}/${tabCount}]: "${tabName}"`);
        }
        return collectedTabs;
    }
    async scrollSheetAndCollectImages(page, sheetSel) {
        await page
            .evaluate(async (sel) => {
            const el = document.querySelector(sel) || document.documentElement;
            const maxScroll = el.scrollHeight || 2000;
            for (let y = 0; y <= maxScroll; y += 500) {
                el.scrollTo(0, y);
                await new Promise((r) => setTimeout(r, 200));
            }
            el.scrollTo(0, 0);
        }, sheetSel)
            .catch(() => undefined);
        await page.waitForTimeout(500);
        return page.evaluate((sel) => {
            const scope = document.querySelector(sel) || document;
            const imgs = Array.from(scope.querySelectorAll('img.uitk-image-media, img'));
            const seen = new Set();
            const out = [];
            for (const img of imgs) {
                const src = (img.currentSrc || img.src || '').trim();
                if (!src || src.startsWith('data:image/') || src.startsWith('data:')) {
                    continue;
                }
                if (seen.has(src))
                    continue;
                seen.add(src);
                out.push({
                    url: src,
                    description: (img.alt || '').trim(),
                });
            }
            return out;
        }, sheetSel);
    }
};
exports.ScraperService = ScraperService;
exports.ScraperService = ScraperService = ScraperService_1 = __decorate([
    (0, common_1.Injectable)(),
    __metadata("design:paramtypes", [scraper_gateway_1.ScraperGateway])
], ScraperService);
//# sourceMappingURL=scraper.service.js.map