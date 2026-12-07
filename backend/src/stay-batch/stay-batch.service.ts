import {
  BadRequestException,
  Injectable,
  Logger,
  Optional,
} from '@nestjs/common';
import * as fs from 'fs';
import * as path from 'path';
import { ActivityLogService } from '../activity-log/activity-log.service';
import { resolveWorkspaceOutputDir } from '../common/workspace-paths.util';
import { FolderTranslatorService } from '../image-tools/folder-translator.service';
import { OvernightModeService } from '../overnight-mode/overnight-mode.service';
import { ScraperService } from '../scraper/scraper.service';
import { DownloadedImage, LogEntry } from '../scraper/scraper.types';
import {
  buildDefaultMergedFolderName,
  extractStayUrlsFromText,
  sanitizeUnifiedRootFolderName,
  StayLinkSource,
} from '../scraper/utils/category-merge.util';
import { YanoljaService } from '../yanolja/yanolja.service';
import { StayBatchGateway } from './stay-batch.gateway';
import {
  BatchLinkItemState,
  StartStayBatchDto,
  StayBatchJobState,
  UnifiedFolderProgress,
} from './stay-batch.types';

@Injectable()
export class StayBatchService {
  private readonly logger = new Logger(StayBatchService.name);
  get downloadsRoot(): string {
    return resolveWorkspaceOutputDir(false);
  }

  private currentBatch: StayBatchJobState | null = null;
  private batchHistory = new Map<string, StayBatchJobState>();
  private stopRequested = false;
  private activeSource: StayLinkSource | null = null;

  constructor(
    private readonly scraperService: ScraperService,
    private readonly yanoljaService: YanoljaService,
    private readonly folderTranslator: FolderTranslatorService,
    private readonly gateway: StayBatchGateway,
    @Optional() private readonly activityLog?: ActivityLogService,
    @Optional() private readonly overnightMode?: OvernightModeService,
  ) {
    fs.mkdirSync(this.downloadsRoot, { recursive: true });
    this.gateway.registerStateProvider(() => this.currentBatch);
  }

  getCurrentBatch(): StayBatchJobState | null {
    return this.currentBatch;
  }

  getBatchById(batchId: string): StayBatchJobState | null {
    if (this.currentBatch?.batchId === batchId) return this.currentBatch;
    return this.batchHistory.get(batchId) || null;
  }

  async startBatch(dto: StartStayBatchDto): Promise<StayBatchJobState> {
    if (
      this.currentBatch?.status === 'running' ||
      this.currentBatch?.status === 'waiting_verification'
    ) {
      throw new BadRequestException(
        'Đang có một phiên tải hàng loạt chạy. Vui lòng chờ hoàn tất hoặc bấm Dừng.',
      );
    }

    const activeHotels = this.scraperService.getCurrentJob();
    if (
      activeHotels &&
      (activeHotels.status === 'running' ||
        activeHotels.status === 'waiting_verification')
    ) {
      throw new BadRequestException(
        'Đang có tiến trình Hotels.com đơn lẻ đang chạy. Vui lòng dừng trước khi chạy Batch.',
      );
    }

    const activeYanolja = this.yanoljaService.getCurrentJob();
    if (
      activeYanolja &&
      (activeYanolja.status === 'running' ||
        activeYanolja.status === 'paused' ||
        activeYanolja.status === 'waiting_verification')
    ) {
      throw new BadRequestException(
        'Đang có tiến trình NOL Yanolja đơn lẻ đang chạy. Vui lòng dừng trước khi chạy Batch.',
      );
    }

    const rawText = Array.isArray(dto.urls)
      ? dto.urls.join('\n')
      : dto.rawInput || '';
    const extracted = extractStayUrlsFromText(rawText);

    if (extracted.links.length === 0) {
      throw new BadRequestException(
        'Không tìm thấy đường dẫn Hotels.com hoặc NOL Yanolja hợp lệ nào.',
      );
    }

    const userRoot = sanitizeUnifiedRootFolderName(dto.unifiedRootFolder);
    const initialOutputPath = userRoot
      ? path.join(this.downloadsRoot, userRoot)
      : '';
    if (initialOutputPath) {
      fs.mkdirSync(initialOutputPath, { recursive: true });
    }

    const batchId = `batch_${Date.now()}`;
    const links: BatchLinkItemState[] = extracted.links.map((item, idx) => ({
      index: idx,
      url: item.url,
      source: item.source,
      status: 'pending',
      totalImages: 0,
      downloadedImages: 0,
      failedImages: 0,
      skippedDuplicates: 0,
    }));

    const batch: StayBatchJobState = {
      batchId,
      status: 'running',
      step: `Chuẩn bị chạy tuần tự ${links.length} link vào 1 thư mục hợp nhất...`,
      rootFolder: userRoot,
      outputPath: initialOutputPath,
      currentLinkIndex: 0,
      totalLinks: links.length,
      completedLinks: 0,
      failedLinks: 0,
      totalImages: 0,
      downloadedImages: 0,
      failedImages: 0,
      skippedDuplicates: 0,
      links,
      folders: [],
      logs: [],
      startedAt: Date.now(),
    };

    this.currentBatch = batch;
    this.batchHistory.set(batchId, batch);
    this.stopRequested = false;
    this.activeSource = null;

    this.gateway.emitStatus({ ...batch });
    const hotelsCount = links.filter((l) => l.source === 'hotels').length;
    const yanoljaCount = links.filter((l) => l.source === 'yanolja').length;
    this.addLog(
      batch,
      'info',
      `Khởi chạy Batch ${links.length} link (${yanoljaCount} NOL Yanolja • ${hotelsCount} Hotels.com)` +
        (extracted.duplicateCount > 0
          ? ` — đã loại ${extracted.duplicateCount} link trùng`
          : '') +
        (userRoot ? ` ➔ Thư mục gốc: "${userRoot}"` : ''),
    );

    void this.runBatchQueue(batch, dto);
    return batch;
  }

  async stopBatch(): Promise<{ stopped: boolean; message: string }> {
    if (
      !this.currentBatch ||
      (this.currentBatch.status !== 'running' &&
        this.currentBatch.status !== 'waiting_verification')
    ) {
      return { stopped: false, message: 'Không có phiên tải hàng loạt nào đang chạy.' };
    }

    this.stopRequested = true;
    this.addLog(
      this.currentBatch,
      'warn',
      'Đã nhận lệnh Dừng — đang đóng tiến trình hiện tại một cách an toàn...',
    );

    if (this.activeSource === 'hotels') {
      await this.scraperService.stopJob().catch(() => undefined);
    } else if (this.activeSource === 'yanolja') {
      await this.yanoljaService.stopJob().catch(() => undefined);
    }

    this.currentBatch.status = 'stopped';
    this.currentBatch.step = 'Đã dừng theo yêu cầu người dùng';
    this.currentBatch.completedAt = Date.now();
    for (const l of this.currentBatch.links) {
      if (l.status === 'running' || l.status === 'waiting_verification' || l.status === 'pending') {
        l.status = 'stopped';
      }
    }
    this.gateway.emitStatus({ ...this.currentBatch });

    return { stopped: true, message: 'Đã dừng tiến trình hàng loạt.' };
  }

  confirmVerificationDone(): { resumed: boolean; message: string } {
    if (
      !this.currentBatch ||
      this.currentBatch.status !== 'waiting_verification'
    ) {
      return {
        resumed: false,
        message: 'Phiên hàng loạt không ở trạng thái chờ xác minh.',
      };
    }

    if (this.activeSource === 'hotels') {
      return this.scraperService.confirmVerificationDone();
    }
    if (this.activeSource === 'yanolja') {
      return this.yanoljaService.confirmVerificationDone();
    }
    return { resumed: false, message: 'Không tìm thấy tác vụ con đang chờ xác minh.' };
  }

  private formatTime(): string {
    return new Date().toLocaleTimeString('vi-VN', { hour12: false });
  }

  private addLog(
    batch: StayBatchJobState,
    level: LogEntry['level'],
    message: string,
  ) {
    const entry: LogEntry = {
      timestamp: this.formatTime(),
      level,
      message,
    };
    batch.logs.push(entry);
    if (batch.logs.length > 800) {
      batch.logs.shift();
    }
    this.gateway.emitLog(entry);
    this.logger.log(`[BATCH][${level.toUpperCase()}] ${message}`);
  }

  private emitBatchProgress(batch: StayBatchJobState) {
    this.gateway.emitProgress({
      step: batch.step,
      rootFolder: batch.rootFolder,
      outputPath: batch.outputPath,
      currentLinkIndex: batch.currentLinkIndex,
      completedLinks: batch.completedLinks,
      failedLinks: batch.failedLinks,
      totalImages: batch.totalImages,
      downloadedImages: batch.downloadedImages,
      failedImages: batch.failedImages,
      skippedDuplicates: batch.skippedDuplicates,
      links: batch.links.map((l) => ({ ...l })),
      folders: batch.folders.map((f) => ({ ...f })),
    });
  }

  private async runBatchQueue(
    batch: StayBatchJobState,
    dto: StartStayBatchDto,
  ) {
    this.overnightMode?.registerActiveJob(
      'stay_batch_downloader',
      'Tải đa link Hotels & Yanolja',
    );
    try {
      await this.executeBatchLinks(batch, dto);
    } finally {
      this.overnightMode?.unregisterActiveJob('stay_batch_downloader');
    }
  }

  private async executeBatchLinks(
    batch: StayBatchJobState,
    dto: StartStayBatchDto,
  ) {
    const seenPreviousLinkUrls = new Set<string>();
    const seenInFolderUrls = new Map<string, Set<string>>();
    const reservedFilesByDir = new Map<string, Set<string>>();
    const folderMap = new Map<string, UnifiedFolderProgress>();

    const ensureFolderEntry = (
      folderName: string,
      categoryName: string,
    ): UnifiedFolderProgress => {
      const key = folderName.toLowerCase();
      let existing = folderMap.get(key);
      if (!existing) {
        existing = {
          tabIndex: batch.folders.length,
          folderName,
          categoryName: categoryName || folderName.replace(/_/g, ' '),
          total: 0,
          downloaded: 0,
          failed: 0,
          status: 'downloading',
          images: [],
        };
        folderMap.set(key, existing);
        batch.folders.push(existing);
      }
      return existing;
    };

    const resolveSharedOutputDir = async (detectedHotelName?: string) => {
      if (batch.outputPath && batch.rootFolder) {
        fs.mkdirSync(batch.outputPath, { recursive: true });
        return { rootFolder: batch.rootFolder, outputPath: batch.outputPath };
      }

      let candidateName = (detectedHotelName || '').trim();
      if (candidateName && /[^\x00-\x7F]/.test(candidateName)) {
        try {
          const translated = await this.folderTranslator.translateFolders(
            [candidateName],
            true,
            'step1_scraper_translate',
          );
          candidateName = translated.translations[candidateName] || candidateName;
        } catch {
          // fallback below
        }
      }

      let rootFolder = sanitizeUnifiedRootFolderName(candidateName);
      if (!rootFolder) {
        rootFolder = buildDefaultMergedFolderName();
      }
      const outputPath = path.join(this.downloadsRoot, rootFolder);
      fs.mkdirSync(outputPath, { recursive: true });

      batch.rootFolder = rootFolder;
      batch.outputPath = outputPath;
      this.addLog(
        batch,
        'success',
        `📁 Đã tạo thư mục gốc hợp nhất: "${rootFolder}" (${outputPath})`,
      );
      this.gateway.emitStatus({ ...batch });
      return { rootFolder, outputPath };
    };

    for (let i = 0; i < batch.links.length; i++) {
      if (this.stopRequested) {
        break;
      }

      const link = batch.links[i];
      const sourceLabel =
        link.source === 'hotels' ? 'Hotels.com' : 'NOL Yanolja';
      const prefix = `[Link ${i + 1}/${batch.totalLinks} • ${sourceLabel}]`;

      link.status = 'running';
      link.startedAt = Date.now();
      batch.currentLinkIndex = i;
      batch.step = `${prefix} Đang khởi chạy: ${link.url}`;
      this.emitBatchProgress(batch);
      this.addLog(batch, 'info', `${prefix} Bắt đầu xử lý: ${link.url}`);

      const onLog = (entry: LogEntry) => {
        this.addLog(batch, entry.level, `${prefix} ${entry.message}`);
      };
      const onStep = (step: string) => {
        batch.step = `${prefix} ${step}`;
        this.emitBatchProgress(batch);
      };
      const onVerificationChange = (waiting: boolean, message?: string) => {
        if (this.stopRequested) return;
        link.status = waiting ? 'waiting_verification' : 'running';
        batch.status = waiting ? 'waiting_verification' : 'running';
        if (message) {
          batch.step = `${prefix} ${message}`;
        }
        this.gateway.emitStatus({ ...batch });
      };
      const onHotelDetected = (hotelName: string) => {
        link.hotelName = hotelName;
        this.emitBatchProgress(batch);
      };
      const onFolderStarted = (
        folderName: string,
        categoryName: string,
        expectedDelta: number,
      ) => {
        const grp = ensureFolderEntry(folderName, categoryName);
        grp.total += expectedDelta;
        grp.status = 'downloading';
        link.totalImages += expectedDelta;
        batch.totalImages += expectedDelta;
        this.emitBatchProgress(batch);
      };
      const onDuplicateSkipped = () => {
        link.skippedDuplicates += 1;
        batch.skippedDuplicates += 1;
      };

      try {
        this.activeSource = link.source;

        if (link.source === 'hotels') {
          const res = await this.scraperService.runForBatch(
            {
              url: link.url,
              headless: dto.headless ?? false,
              includeAllPhotos: dto.includeAllPhotos ?? true,
              convertToJpg: dto.convertHotelsToJpg ?? true,
              autoRename: dto.autoRename,
            },
            {
              resolveSharedOutputDir,
              seenPreviousLinkUrls,
              seenInFolderUrls,
              reservedFilesByDir,
              onLog,
              onStep,
              onVerificationChange,
              onHotelDetected,
              onFolderStarted,
              onImageDownloaded: (folderName, categoryName, img) => {
                const grp = ensureFolderEntry(folderName, categoryName);
                grp.downloaded += 1;
                grp.images.push(img);
                link.downloadedImages += 1;
                batch.downloadedImages += 1;
                this.emitBatchProgress(batch);
              },
              onImageFailed: (folderName, categoryName) => {
                const grp = ensureFolderEntry(folderName, categoryName);
                grp.failed += 1;
                link.failedImages += 1;
                batch.failedImages += 1;
                this.emitBatchProgress(batch);
              },
              onDuplicateSkipped,
            },
          );

          if (this.stopRequested || res.status === 'stopped') {
            link.status = 'stopped';
            link.completedAt = Date.now();
            break;
          }
          if (res.status === 'error') {
            throw new Error(res.error || 'Hotels.com gặp lỗi không xác định.');
          }
        } else {
          const res = await this.yanoljaService.runForBatch(
            {
              url: link.url,
              preserveOriginal: dto.preserveYanoljaOriginal ?? true,
              convertToJpg:
                (dto.preserveYanoljaOriginal ?? true)
                  ? false
                  : (dto.convertYanoljaToJpg ?? false),
              keepCountInFolderName: false,
            },
            {
              resolveSharedOutputDir,
              seenPreviousLinkUrls,
              seenInFolderUrls,
              reservedFilesByDir,
              onLog,
              onStep,
              onVerificationChange,
              onHotelDetected,
              onFolderStarted,
              onImageDownloaded: (folderName, categoryName, img) => {
                const grp = ensureFolderEntry(folderName, categoryName);
                grp.downloaded += 1;
                const mappedImg: DownloadedImage = {
                  index: img.index,
                  fileName: img.fileName,
                  filePath: img.filePath,
                  localUrl: img.localUrl,
                  originalUrl: img.originalUrl,
                  description: `${link.hotelName || 'Yanolja'} • ${categoryName}`,
                  sizeBytes: img.sizeBytes,
                };
                grp.images.push(mappedImg);
                link.downloadedImages += 1;
                batch.downloadedImages += 1;
                this.emitBatchProgress(batch);
              },
              onImageFailed: (folderName, categoryName) => {
                const grp = ensureFolderEntry(folderName, categoryName);
                grp.failed += 1;
                link.failedImages += 1;
                batch.failedImages += 1;
                this.emitBatchProgress(batch);
              },
              onDuplicateSkipped,
            },
          );

          if (this.stopRequested || res.status === 'stopped') {
            link.status = 'stopped';
            link.completedAt = Date.now();
            break;
          }
          if (res.status === 'error') {
            throw new Error(res.error || 'NOL Yanolja gặp lỗi không xác định.');
          }
        }

        link.status = 'done';
        link.completedAt = Date.now();
        batch.completedLinks += 1;
        this.addLog(
          batch,
          'success',
          `✅ ${prefix} Hoàn tất "${link.hotelName || link.url}": tải ${link.downloadedImages} ảnh` +
            (link.skippedDuplicates > 0
              ? ` (bỏ qua ${link.skippedDuplicates} ảnh trùng URL)`
              : ''),
        );
      } catch (err) {
        if (this.stopRequested) {
          link.status = 'stopped';
          link.completedAt = Date.now();
          break;
        }
        const msg = err instanceof Error ? err.message : String(err);
        link.status = 'error';
        link.error = msg;
        link.completedAt = Date.now();
        batch.failedLinks += 1;
        this.addLog(
          batch,
          'error',
          `❌ ${prefix} Lỗi: ${msg} — Tự động chuyển sang link kế tiếp...`,
        );
      } finally {
        this.activeSource = null;
        this.emitBatchProgress(batch);
      }

      if (!this.stopRequested && i < batch.links.length - 1) {
        const interDelay = this.overnightMode?.isOvernightEnabled() ? 2000 : 600;
        await new Promise((r) => setTimeout(r, interDelay));
      }
    }

    for (const grp of batch.folders) {
      grp.status =
        grp.failed > 0 && grp.downloaded === 0 ? 'error' : 'done';
    }

    batch.completedAt = Date.now();
    if (this.stopRequested) {
      batch.status = 'stopped';
      batch.step = `Đã dừng batch (${batch.completedLinks}/${batch.totalLinks} link hoàn tất • ${batch.downloadedImages} ảnh).`;
      this.gateway.emitStatus({ ...batch });
      this.activityLog?.record({
        step: 'step1',
        toolName: 'Tải đa link hỗn hợp',
        targetName: batch.rootFolder || `${batch.totalLinks} link`,
        inputSummary: `${batch.totalLinks} link`,
        outputDir: batch.outputPath,
        statsText: `Đã dừng (${batch.completedLinks}/${batch.totalLinks} link • ${batch.downloadedImages} ảnh)`,
        durationSec: (batch.completedAt - batch.startedAt) / 1000,
        status: 'stopped',
      });
    } else {
      batch.status =
        batch.completedLinks === 0 && batch.failedLinks > 0
          ? 'error'
          : 'completed';
      batch.step =
        `Hoàn tất Batch! Thành công ${batch.completedLinks}/${batch.totalLinks} link` +
        (batch.failedLinks > 0 ? ` (lỗi ${batch.failedLinks})` : '') +
        ` • Tổng ${batch.downloadedImages} ảnh vào "${batch.rootFolder || 'downloads'}"` +
        (batch.skippedDuplicates > 0
          ? ` • Khử ${batch.skippedDuplicates} ảnh trùng URL`
          : '');
      this.addLog(
        batch,
        batch.status === 'error' ? 'error' : 'success',
        batch.step,
      );
      this.gateway.emitComplete({ ...batch });
      this.activityLog?.record({
        step: 'step1',
        toolName: 'Tải đa link hỗn hợp',
        targetName: batch.rootFolder || `${batch.totalLinks} link`,
        inputSummary: `${batch.totalLinks} link`,
        outputDir: batch.outputPath,
        statsText: `${batch.completedLinks}/${batch.totalLinks} link • ${batch.downloadedImages} ảnh`,
        durationSec: (batch.completedAt - batch.startedAt) / 1000,
        status: batch.status === 'error' ? 'error' : 'success',
      });
    }
  }
}
