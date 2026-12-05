import {
  BadRequestException,
  Injectable,
  Logger,
  OnModuleInit,
  Optional,
} from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { spawn } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import sharp from 'sharp';
import { resolveAiHubDataDir } from '../ai-hub/ai-hub.service';
import { MultiFolderUltraService } from '../google-flow/multi-folder-ultra.service';
import { FolderTranslatorService } from '../image-tools/folder-translator.service';
import { ImageDeduplicatorService } from '../image-tools/image-deduplicator.service';
import { ImageToolsService } from '../image-tools/image-tools.service';
import { SceneClassifierService } from '../image-tools/scene-classifier.service';
import { KeepAwakeJigglerService } from './keep-awake-jiggler.service';
import { OvernightModeGateway } from './overnight-mode.gateway';
import { OvernightModeService } from './overnight-mode.service';
import {
  MorningReport,
  MorningReportProjectSummary,
  OvernightCheckpointFile,
  OvernightFlaggedItem,
  OvernightLogEntry,
  OvernightQueueFolderItem,
  OvernightQueueState,
  OvernightStepKey,
  OvernightSyncPayload,
} from './overnight-mode.types';

const IMAGE_EXT_SET = new Set(['.jpg', '.jpeg', '.png', '.webp', '.avif', '.bmp', '.tiff']);
const CJK_HANGUL_RE = /[\u1100-\u11FF\u3040-\u30FF\u3130-\u318F\u3400-\u4DBF\u4E00-\u9FFF\uAC00-\uD7AF]/;

@Injectable()
export class OvernightQueueService implements OnModuleInit {
  private readonly logger = new Logger(OvernightQueueService.name);
  private readonly dataDir = resolveAiHubDataDir();
  private readonly checkpointPath = path.join(
    this.dataDir,
    'overnight-checkpoint.json',
  );
  private readonly reportsPath = path.join(this.dataDir, 'morning-reports.json');

  private queue: OvernightQueueState = this.createEmptyQueueState();
  private reports: MorningReport[] = [];
  private stopRequested = false;
  private abortController: AbortController | null = null;

  constructor(
    private readonly overnightMode: OvernightModeService,
    private readonly keepAwake: KeepAwakeJigglerService,
    private readonly gateway: OvernightModeGateway,
    @Optional() private readonly moduleRef?: ModuleRef,
  ) {
    this.loadPersistence();
    this.gateway.registerSyncProvider(() => this.getFullSyncPayload());
  }

  onModuleInit(): void {
    this.overnightMode.onStateChanged(() => this.emitFullSync());
    this.keepAwake.onStatusChange(() => this.emitFullSync());
  }

  private createEmptyQueueState(): OvernightQueueState {
    return {
      queueId: '',
      status: 'idle',
      currentItemIndex: -1,
      currentStepLabel: 'Sẵn sàng chờ lệnh chạy chuỗi xuyên đêm.',
      items: [],
      startedAt: 0,
      networkRecoveriesCount: 0,
      flowAutoRetriesCount: 0,
      quotaWaitCount: 0,
      flaggedItems: [],
      logs: [],
    };
  }

  private loadPersistence(): void {
    try {
      fs.mkdirSync(this.dataDir, { recursive: true });
      if (fs.existsSync(this.checkpointPath)) {
        const parsed = JSON.parse(
          fs.readFileSync(this.checkpointPath, 'utf8'),
        ) as Partial<OvernightCheckpointFile>;
        if (parsed?.queue) {
          this.queue = {
            ...this.createEmptyQueueState(),
            ...parsed.queue,
            items: Array.isArray(parsed.queue.items) ? parsed.queue.items : [],
            flaggedItems: Array.isArray(parsed.queue.flaggedItems)
              ? parsed.queue.flaggedItems
              : [],
            logs: Array.isArray(parsed.queue.logs)
              ? parsed.queue.logs.slice(-150)
              : [],
          };
          // If process restarted mid-run, transition safely to stopped so user can resume cleanly
          if (this.queue.status === 'running' || this.queue.status === 'stopping') {
            this.queue.status = 'stopped';
            this.queue.currentStepLabel =
              'Phát hiện checkpoint chưa hoàn tất từ phiên trước (có thể bấm Tiếp tục từ Checkpoint).';
            for (const item of this.queue.items) {
              if (item.status === 'running') {
                item.status = 'pending';
              }
            }
          }
        }
      }
      if (fs.existsSync(this.reportsPath)) {
        const parsedReports = JSON.parse(
          fs.readFileSync(this.reportsPath, 'utf8'),
        );
        if (Array.isArray(parsedReports)) {
          this.reports = parsedReports.slice(0, 20) as MorningReport[];
        }
      }
    } catch {
      this.queue = this.createEmptyQueueState();
      this.reports = [];
    }
  }

  private saveCheckpoint(): void {
    try {
      fs.mkdirSync(this.dataDir, { recursive: true });
      const payload: OvernightCheckpointFile = {
        version: 1,
        savedAt: Date.now(),
        queue: {
          ...this.queue,
          logs: this.queue.logs.slice(-120),
        },
      };
      fs.writeFileSync(
        this.checkpointPath,
        JSON.stringify(payload, null, 2),
        'utf8',
      );
    } catch (err) {
      this.logger.warn(
        `Không thể lưu overnight-checkpoint.json: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }

  private saveReports(): void {
    try {
      fs.mkdirSync(this.dataDir, { recursive: true });
      fs.writeFileSync(
        this.reportsPath,
        JSON.stringify(this.reports.slice(0, 20), null, 2),
        'utf8',
      );
    } catch (err) {
      this.logger.warn(
        `Không thể lưu morning-reports.json: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }

  getFullSyncPayload(): OvernightSyncPayload {
    return {
      settings: this.overnightMode.getSettings(),
      deepProfile: this.overnightMode.getDeepProfile(),
      jiggler: this.keepAwake.getStatus(),
      activeJobs: this.overnightMode.getActiveJobs(),
      queue: {
        ...this.queue,
        items: this.queue.items.map((it) => ({ ...it })),
        flaggedItems: [...this.queue.flaggedItems],
        logs: [...this.queue.logs],
      },
      latestReport: this.reports[0] || null,
      reports: [...this.reports],
    };
  }

  getReports(): MorningReport[] {
    return [...this.reports];
  }

  private emitFullSync(): void {
    this.gateway.emitSync(this.getFullSyncPayload());
  }

  private addLog(
    level: OvernightLogEntry['level'],
    message: string,
  ): void {
    const entry: OvernightLogEntry = {
      id: `ov_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      timestamp: Date.now(),
      level,
      message,
    };
    this.queue.logs = [...this.queue.logs.slice(-249), entry];
    this.gateway.emitLog(entry);
    this.emitFullSync();
  }

  private addFlaggedItem(item: Omit<OvernightFlaggedItem, 'id' | 'timestamp'>): void {
    this.queue.flaggedItems.push({
      id: `flag_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      timestamp: Date.now(),
      ...item,
    });
  }

  replaceQueueItems(
    items: Array<{
      id?: string;
      folderPath: string;
      displayName?: string;
      enabled?: boolean;
      steps?: OvernightStepKey[];
      flowUrl?: string;
      useGeminiAiClassify?: boolean;
      dedupeThreshold?: number;
    }>,
  ): OvernightSyncPayload {
    if (this.queue.status === 'running') {
      throw new BadRequestException(
        'Không thể thay đổi toàn bộ danh sách trong khi hàng đợi đang chạy.',
      );
    }
    const existingById = new Map(this.queue.items.map((i) => [i.id, i]));
    this.queue.items = items
      .map((raw, idx) => {
        const cleanPath = path.resolve((raw.folderPath || '').trim());
        if (!raw.folderPath || !path.isAbsolute(cleanPath)) {
          throw new BadRequestException(
            `Đường dẫn thư mục không hợp lệ: ${raw.folderPath}`,
          );
        }
        const prev = raw.id ? existingById.get(raw.id) : undefined;
        const steps: OvernightStepKey[] =
          Array.isArray(raw.steps) && raw.steps.length > 0
            ? raw.steps
            : ['prepare_jpg', 'dedupe', 'scene_classify', 'rename_en'];
        return {
          id: raw.id || prev?.id || `ovitem_${Date.now()}_${idx}`,
          folderPath: cleanPath,
          displayName:
            (raw.displayName || '').trim() || path.basename(cleanPath),
          enabled: raw.enabled ?? true,
          steps,
          flowUrl: (raw.flowUrl || '').trim() || undefined,
          useGeminiAiClassify: raw.useGeminiAiClassify ?? true,
          dedupeThreshold: raw.dedupeThreshold ?? 82,
          status: prev?.status || 'pending',
          currentStep: prev?.currentStep || null,
          completedSteps: prev?.completedSteps || [],
          outputDirPath: prev?.outputDirPath,
          inputImagesCount: prev?.inputImagesCount,
          outputImagesCount: prev?.outputImagesCount,
          startedAt: prev?.startedAt,
          completedAt: prev?.completedAt,
          error: prev?.error,
        } satisfies OvernightQueueFolderItem;
      });
    this.saveCheckpoint();
    this.emitFullSync();
    return this.getFullSyncPayload();
  }

  addQueueItem(raw: {
    folderPath: string;
    displayName?: string;
    steps?: OvernightStepKey[];
    flowUrl?: string;
    useGeminiAiClassify?: boolean;
    dedupeThreshold?: number;
  }): OvernightSyncPayload {
    const cleanPath = path.resolve((raw.folderPath || '').trim());
    if (!raw.folderPath || !path.isAbsolute(cleanPath)) {
      throw new BadRequestException(
        'Đường dẫn thư mục không hợp lệ (cần đường dẫn tuyệt đối trên Windows).',
      );
    }
    if (!fs.existsSync(cleanPath) || !fs.statSync(cleanPath).isDirectory()) {
      throw new BadRequestException(`Thư mục không tồn tại: ${cleanPath}`);
    }
    const next: OvernightQueueFolderItem = {
      id: `ovitem_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      folderPath: cleanPath,
      displayName: (raw.displayName || '').trim() || path.basename(cleanPath),
      enabled: true,
      steps:
        Array.isArray(raw.steps) && raw.steps.length > 0
          ? raw.steps
          : ['prepare_jpg', 'dedupe', 'scene_classify', 'rename_en'],
      flowUrl: (raw.flowUrl || '').trim() || undefined,
      useGeminiAiClassify: raw.useGeminiAiClassify ?? true,
      dedupeThreshold: raw.dedupeThreshold ?? 82,
      status: 'pending',
      currentStep: null,
      completedSteps: [],
    };
    this.queue.items.push(next);
    this.saveCheckpoint();
    this.emitFullSync();
    return this.getFullSyncPayload();
  }

  removeQueueItem(id: string): OvernightSyncPayload {
    const target = this.queue.items.find((it) => it.id === id);
    if (target && target.status === 'running') {
      throw new BadRequestException(
        'Không thể xóa dự án đang chạy. Vui lòng bấm Dừng trước.',
      );
    }
    this.queue.items = this.queue.items.filter((it) => it.id !== id);
    this.saveCheckpoint();
    this.emitFullSync();
    return this.getFullSyncPayload();
  }

  resetCheckpoints(): OvernightSyncPayload {
    if (this.queue.status === 'running') {
      throw new BadRequestException('Vui lòng dừng hàng đợi trước khi đặt lại checkpoint.');
    }
    this.queue.status = 'idle';
    this.queue.currentItemIndex = -1;
    this.queue.currentStepLabel = 'Đã đặt lại checkpoint. Sẵn sàng chạy lại từ đầu.';
    this.queue.flaggedItems = [];
    for (const item of this.queue.items) {
      item.status = 'pending';
      item.currentStep = null;
      item.completedSteps = [];
      item.error = undefined;
      item.startedAt = undefined;
      item.completedAt = undefined;
      item.outputDirPath = undefined;
    }
    this.saveCheckpoint();
    this.emitFullSync();
    return this.getFullSyncPayload();
  }

  async startQueue(options?: {
    resumeFromCheckpoint?: boolean;
  }): Promise<OvernightSyncPayload> {
    if (this.queue.status === 'running') {
      throw new BadRequestException('Hàng đợi Chạy Xuyên Đêm đang hoạt động.');
    }
    const enabledItems = this.queue.items.filter((i) => i.enabled);
    if (enabledItems.length === 0) {
      throw new BadRequestException(
        'Hàng đợi chưa có dự án nào được chọn. Vui lòng thêm ít nhất 1 thư mục.',
      );
    }

    // Tự động bật Chế độ Xuyên Đêm (và Win32 Mouse Jiggler) khi khởi chạy Hàng đợi Xuyên Đêm
    if (!this.overnightMode.isOvernightEnabled()) {
      await this.overnightMode.updateSettings({ overnightModeEnabled: true });
    }

    const resume = options?.resumeFromCheckpoint !== false;
    if (!resume) {
      this.resetCheckpoints();
    }

    this.stopRequested = false;
    this.abortController = new AbortController();
    this.overnightMode.resetSessionCounters();

    this.queue.queueId = `ovq_${Date.now()}`;
    this.queue.status = 'running';
    this.queue.startedAt = Date.now();
    this.queue.completedAt = undefined;
    this.queue.networkRecoveriesCount = 0;
    this.queue.flowAutoRetriesCount = 0;
    this.queue.quotaWaitCount = 0;
    if (!resume) {
      this.queue.flaggedItems = [];
    }
    this.queue.currentStepLabel = '🌙 Khởi động chuỗi chạy kỹ xuyên đêm...';
    this.saveCheckpoint();
    this.emitFullSync();

    void this.executeQueueLoop();
    return this.getFullSyncPayload();
  }

  stopQueue(): OvernightSyncPayload {
    if (this.queue.status === 'running') {
      this.stopRequested = true;
      this.queue.status = 'stopping';
      this.queue.currentStepLabel =
        '⏹ Đang dừng an toàn và lưu checkpoint bước hiện tại...';
      this.abortController?.abort();

      // Dừng nhẹ MultiFolderUltra nếu đang chạy bước Flow
      try {
        const ultra = this.moduleRef?.get(MultiFolderUltraService, {
          strict: false,
        });
        if (ultra && ultra.getState().status === 'running') {
          ultra.stopMultiRun();
        }
      } catch {
        // ignore
      }
      this.emitFullSync();
    }
    return this.getFullSyncPayload();
  }

  private getService<T>(token: new (...args: never[]) => T): T {
    if (!this.moduleRef) {
      throw new Error('ModuleRef chưa sẵn sàng.');
    }
    const inst = this.moduleRef.get(token, { strict: false });
    if (!inst) {
      throw new Error(`Không tìm thấy service ${token.name} trong DI container.`);
    }
    return inst;
  }

  private countImagesInDir(dir: string): number {
    if (!dir || !fs.existsSync(dir)) return 0;
    let count = 0;
    const walk = (cur: string) => {
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(cur, { withFileTypes: true });
      } catch {
        return;
      }
      for (const e of entries) {
        if (
          e.name.startsWith('.') ||
          e.name === '_Duplicates_Backup' ||
          e.name === '_raw_backup'
        ) {
          continue;
        }
        const full = path.join(cur, e.name);
        if (e.isDirectory()) {
          walk(full);
        } else if (
          e.isFile() &&
          IMAGE_EXT_SET.has(path.extname(e.name).toLowerCase())
        ) {
          count += 1;
        }
      }
    };
    walk(dir);
    return count;
  }

  private async executeQueueLoop(): Promise<void> {
    const jobKey = 'overnight_batch_queue';
    this.overnightMode.registerActiveJob(
      jobKey,
      '🌙 Hàng đợi chạy chuỗi đa thư mục xuyên đêm',
    );
    const startJiggles = this.keepAwake.getStatus().totalJigglesCount;

    try {
      for (let i = 0; i < this.queue.items.length; i++) {
        if (this.stopRequested) break;
        const item = this.queue.items[i];
        if (!item.enabled) {
          item.status = 'skipped';
          continue;
        }
        if (item.status === 'completed') {
          this.addLog(
            'info',
            `⏭️ Bỏ qua "${item.displayName}" (đã hoàn tất ở checkpoint trước).`,
          );
          continue;
        }

        this.queue.currentItemIndex = i;
        item.status = 'running';
        item.startedAt = item.startedAt || Date.now();
        item.error = undefined;
        item.inputImagesCount =
          item.inputImagesCount ?? this.countImagesInDir(item.folderPath);

        let workingDir = item.outputDirPath || item.folderPath;
        if (!fs.existsSync(workingDir)) {
          workingDir = item.folderPath;
        }

        this.addLog(
          'info',
          `🚀 [${i + 1}/${this.queue.items.length}] Bắt đầu xử lý "${item.displayName}" (${item.inputImagesCount} ảnh)...`,
        );
        this.saveCheckpoint();

        try {
          for (const step of item.steps) {
            if (this.stopRequested) throw new Error('__STOPPED__');
            if (item.completedSteps.includes(step)) {
              this.addLog(
                'info',
                `✓ Bước [${step}] của "${item.displayName}" đã hoàn tất ở checkpoint, bỏ qua.`,
              );
              continue;
            }

            item.currentStep = step;
            this.queue.currentStepLabel = `🌙 [${item.displayName}] Đang chạy bước: ${step}...`;
            this.saveCheckpoint();
            this.emitFullSync();

            if (step === 'prepare_jpg') {
              await this.runStepPrepareJpg(item, workingDir);
            } else if (step === 'dedupe') {
              await this.runStepDedupe(item, workingDir);
            } else if (step === 'scene_classify') {
              workingDir = await this.runStepSceneClassify(item, workingDir);
              item.outputDirPath = workingDir;
            } else if (step === 'rename_en') {
              workingDir = await this.runStepRenameEn(item, workingDir);
              item.outputDirPath = workingDir;
            } else if (step === 'google_flow_ultra') {
              await this.runStepGoogleFlowUltra(item, workingDir);
            }

            item.completedSteps.push(step);
            item.outputImagesCount = this.countImagesInDir(workingDir);
            this.saveCheckpoint();
            this.emitFullSync();
          }

          item.currentStep = null;
          item.status = 'completed';
          item.outputDirPath = workingDir;
          item.outputImagesCount = this.countImagesInDir(workingDir);
          item.completedAt = Date.now();
          this.addLog(
            'success',
            `✅ Hoàn thành toàn bộ chuỗi cho "${item.displayName}" → ${item.outputImagesCount} ảnh (${workingDir}).`,
          );
          this.saveCheckpoint();
          this.emitFullSync();
        } catch (err) {
          if (
            this.stopRequested ||
            (err instanceof Error && err.message === '__STOPPED__')
          ) {
            item.status = 'pending';
            throw err;
          }
          const msg = err instanceof Error ? err.message : String(err);
          item.status = 'failed';
          item.error = msg;
          item.completedAt = Date.now();
          this.addFlaggedItem({
            folderName: item.displayName,
            step: String(item.currentStep || 'queue'),
            filePath: workingDir,
            reason: msg,
          });
          this.addLog(
            'error',
            `❌ Lỗi ở dự án "${item.displayName}" (bước ${item.currentStep}): ${msg}. Tiếp tục dự án kế tiếp...`,
          );
          this.saveCheckpoint();
          this.emitFullSync();
        }
      }

      const hasFailed = this.queue.items.some((it) => it.status === 'failed');
      this.queue.status = this.stopRequested
        ? 'stopped'
        : hasFailed
          ? 'completed'
          : 'completed';
      this.queue.currentItemIndex = -1;
      this.queue.completedAt = Date.now();
      this.queue.currentStepLabel = this.stopRequested
        ? '⏹ Đã dừng an toàn theo yêu cầu.'
        : '🌅 Đã hoàn tất toàn bộ hàng đợi xuyên đêm và xuất Báo cáo Buổi sáng!';

      const counters = this.overnightMode.getSessionCounters();
      this.queue.networkRecoveriesCount = counters.networkRecoveriesCount;
      this.queue.flowAutoRetriesCount = counters.flowAutoRetriesCount;
      this.queue.quotaWaitCount = counters.quotaWaitCount;

      const jigglesDelta = Math.max(
        0,
        this.keepAwake.getStatus().totalJigglesCount - startJiggles,
      );
      this.generateAndSaveMorningReport(
        this.stopRequested
          ? 'stopped'
          : hasFailed
            ? 'partial_error'
            : 'completed',
        jigglesDelta,
      );
      this.saveCheckpoint();
      this.emitFullSync();
    } catch (err) {
      if (
        this.stopRequested ||
        (err instanceof Error && err.message === '__STOPPED__')
      ) {
        this.queue.status = 'stopped';
        this.queue.completedAt = Date.now();
        this.queue.currentStepLabel = '⏹ Đã dừng an toàn (đã lưu checkpoint).';
        const jigglesDelta = Math.max(
          0,
          this.keepAwake.getStatus().totalJigglesCount - startJiggles,
        );
        this.generateAndSaveMorningReport('stopped', jigglesDelta);
      } else {
        const msg = err instanceof Error ? err.message : String(err);
        this.queue.status = 'error';
        this.queue.completedAt = Date.now();
        this.queue.currentStepLabel = `Lỗi hàng đợi: ${msg}`;
      }
      this.saveCheckpoint();
      this.emitFullSync();
    } finally {
      this.overnightMode.unregisterActiveJob(jobKey);
    }
  }

  private async runStepPrepareJpg(
    item: OvernightQueueFolderItem,
    workingDir: string,
  ): Promise<void> {
    this.addLog(
      'info',
      `🖼️ [${item.displayName}] Bước Chuẩn hóa .JPG & Hậu kiểm Sharp...`,
    );
    const imageTools = this.getService(ImageToolsService);
    const files = await imageTools.walkImageFiles(workingDir);
    let convertedCount = 0;
    let corruptCount = 0;

    for (let idx = 0; idx < files.length; idx++) {
      if (this.stopRequested) throw new Error('__STOPPED__');
      const filePath = files[idx];
      const ext = path.extname(filePath).toLowerCase();

      const verifyRes = await this.overnightMode.verifyImageWithSharp(filePath, {
        minWidth: 120,
        minHeight: 90,
        minSizeBytes: 512,
      });
      if (!verifyRes.ok) {
        corruptCount += 1;
        this.addFlaggedItem({
          folderName: item.displayName,
          step: 'prepare_jpg',
          filePath,
          fileName: path.basename(filePath),
          reason: `Ảnh lỗi/không giải mã được: ${verifyRes.reason}`,
        });
        continue;
      }

      if (ext !== '.jpg') {
        const buf = await fs.promises.readFile(filePath);
        const jpgBuf = await imageTools.convertBufferToJpg(buf, 95);
        const dir = path.dirname(filePath);
        const base = path.basename(filePath, path.extname(filePath));
        let dest = path.join(dir, `${base}.jpg`);
        if (dest.toLowerCase() !== filePath.toLowerCase() && fs.existsSync(dest)) {
          dest = path.join(dir, `${base}_${Date.now()}.jpg`);
        }
        await fs.promises.writeFile(dest, jpgBuf);
        if (dest.toLowerCase() !== filePath.toLowerCase()) {
          await fs.promises.unlink(filePath).catch(() => undefined);
        }
        convertedCount += 1;
      }
      await this.overnightMode.maybeFlushMemory(idx + 1, this.abortController?.signal);
    }

    this.addLog(
      'success',
      `🖼️ [${item.displayName}] Chuẩn hóa .JPG xong: đổi định dạng ${convertedCount}/${files.length} ảnh${corruptCount > 0 ? `, phát hiện ${corruptCount} ảnh lỗi (đã ghi vào Báo cáo sáng)` : ''}.`,
    );
  }

  private async runStepDedupe(
    item: OvernightQueueFolderItem,
    workingDir: string,
  ): Promise<void> {
    this.addLog(
      'info',
      `🧹 [${item.displayName}] Bước Lọc trùng 4 tầng (512px) giữ ảnh nét & độ phân giải cao nhất...`,
    );
    const deduper = this.getService(ImageDeduplicatorService);
    const scanRes = await deduper.scanDuplicates({
      localFolderPath: workingDir,
      similarityThreshold: item.dedupeThreshold ?? 82,
    });

    const duplicateRelativePaths: string[] = [];
    for (const cluster of scanRes.clusters || []) {
      for (const it of cluster.items || []) {
        if (!it.isRecommendedKeep && it.relativePath) {
          duplicateRelativePaths.push(it.relativePath);
        }
      }
    }

    if (duplicateRelativePaths.length > 0) {
      await deduper.cleanDuplicatesOnDisk({
        localFolderPath: workingDir,
        action: 'backup',
        duplicateRelativePaths,
        renumberAiFiles: false,
      });
    }

    this.addLog(
      'success',
      `🧹 [${item.displayName}] Lọc trùng xong: phát hiện ${scanRes.clusters.length} cụm trùng, đã cất an toàn ${duplicateRelativePaths.length} ảnh trùng vào _Duplicates_Backup.`,
    );
  }

  private async runStepSceneClassify(
    item: OvernightQueueFolderItem,
    workingDir: string,
  ): Promise<string> {
    this.addLog(
      'info',
      `🧠 [${item.displayName}] Bước Phân loại 13 Không gian & Lọc rác (640px + Kiểm chứng chéo 2 Model)...`,
    );
    const classifier = this.getService(SceneClassifierService);
    const scanRes = await classifier.scanFolder({
      rootDirPath: workingDir,
      geminiTurbo: item.useGeminiAiClassify ?? true,
      useCenterCrop: true,
    });

    const keptItems = scanRes.items.filter((it) => !it.isRejected);
    const rejectedItems = scanRes.items.filter((it) => Boolean(it.isRejected));

    for (const r of rejectedItems) {
      this.addFlaggedItem({
        folderName: item.displayName,
        step: 'scene_classify',
        filePath: r.filePath,
        fileName: r.fileName,
        reason: `Đã lọc bỏ (${r.rejectReason || r.category}): độ tin cậy ${(r.confidence * 100).toFixed(0)}%`,
      });
    }
    for (const low of keptItems.filter((k) => k.needsReview && k.confidence < 0.7)) {
      this.addFlaggedItem({
        folderName: item.displayName,
        step: 'scene_classify',
        filePath: low.filePath,
        fileName: low.fileName,
        reason: `Độ tự tin thấp (${(low.confidence * 100).toFixed(0)}% -> ${low.category}), nên xem lại nhanh.`,
      });
    }

    if (keptItems.length === 0) {
      this.addLog(
        'warn',
        `⚠️ [${item.displayName}] Không còn ảnh hợp lệ nào sau khi phân loại, giữ nguyên thư mục hiện tại.`,
      );
      return workingDir;
    }

    const parent = path.dirname(workingDir);
    const base = path.basename(workingDir);
    const classifiedOut = path.join(parent, `${base}_Classified`);
    const applyRes = await classifier.applyClassification({
      rootDirPath: workingDir,
      outputDirPath: classifiedOut,
      structureMode: 'ota_tree',
      operationMode: 'copy',
      keepRoomFolderPrefix: true,
      items: keptItems.map((it) => ({
        id: it.id,
        filePath: it.filePath,
        sourceFolder: it.sourceFolder,
        category: it.category,
      })),
    });

    this.addLog(
      'success',
      `🧠 [${item.displayName}] Phân loại xong: giữ ${applyRes.totalProcessed} ảnh sạch (lọc ${rejectedItems.length} ảnh rác/chữ/decor) → ${applyRes.outputDir}`,
    );
    return applyRes.outputDir;
  }

  private async runStepRenameEn(
    item: OvernightQueueFolderItem,
    workingDir: string,
  ): Promise<string> {
    this.addLog(
      'info',
      `🔤 [${item.displayName}] Bước Dịch tên Tiếng Anh & Đổi tên *_ai.jpg (kiểm tra 0% ký tự CJK/Hangul)...`,
    );
    const translator = this.getService(FolderTranslatorService);
    const imageTools = this.getService(ImageToolsService);

    const files = await imageTools.walkImageFiles(workingDir);
    if (files.length === 0) return workingDir;

    const rootBase = path.basename(workingDir);
    const byFolderRel = new Map<string, string[]>();
    const rawNamesToTranslate = new Set<string>([rootBase]);

    for (const full of files) {
      const rel = path.relative(workingDir, full).replace(/\\/g, '/');
      const dirRel = path.dirname(rel);
      const list = byFolderRel.get(dirRel) || [];
      list.push(rel);
      byFolderRel.set(dirRel, list);
      if (dirRel && dirRel !== '.') {
        for (const seg of dirRel.split('/')) {
          if (seg) rawNamesToTranslate.add(seg);
        }
      }
    }

    const transRes = await translator.translateFolders(
      Array.from(rawNamesToTranslate),
      true,
      'step2_folder_translate',
    );
    const mapEn = new Map<string, string>();
    for (const tr of transRes.items || []) {
      let cleanEn = (tr.translated || tr.original || 'Gallery')
        .replace(/[^\x20-\x7E]/g, ' ')
        .replace(/[<>:"/\\|?*]+/g, ' ')
        .replace(/\s+/g, '_')
        .replace(/^_+|_+$/g, '');
      if (!cleanEn || CJK_HANGUL_RE.test(cleanEn)) {
        cleanEn = 'Space';
      }
      mapEn.set(tr.original, cleanEn);
    }

    const operations: Array<{ oldRelativePath: string; newRelativePath: string }> = [];
    for (const [dirRel, relFiles] of byFolderRel.entries()) {
      const sorted = [...relFiles].sort((a, b) => a.localeCompare(b));
      const newSegs =
        dirRel && dirRel !== '.'
          ? dirRel.split('/').map((seg) => mapEn.get(seg) || seg)
          : [];
      const folderSlug = (newSegs[newSegs.length - 1] || mapEn.get(rootBase) || 'Hotel')
        .replace(/\s+/g, '_')
        .replace(/^_+|_+$/g, '');

      for (let idx = 0; idx < sorted.length; idx++) {
        const oldRel = sorted[idx];
        const fileName = `${folderSlug}_${idx + 1}_ai.jpg`;
        const newRel =
          newSegs.length > 0 ? [...newSegs, fileName].join('/') : fileName;
        if (CJK_HANGUL_RE.test(newRel)) {
          this.addFlaggedItem({
            folderName: item.displayName,
            step: 'rename_en',
            fileName,
            reason: `Tên sau dịch còn ký tự tượng hình: ${newRel}`,
          });
        }
        operations.push({ oldRelativePath: oldRel, newRelativePath: newRel });
      }
    }

    const targetRootName = mapEn.get(rootBase);
    const renameRes = await imageTools.applyRenameLocal({
      localFolderPath: workingDir,
      newRootFolderName:
        targetRootName && targetRootName !== rootBase ? targetRootName : undefined,
      operations,
      cleanupEmptyDirs: true,
    });

    this.addLog(
      'success',
      `🔤 [${item.displayName}] Đổi tên thành công ${renameRes.renamedCount} ảnh → ${renameRes.outputPath}`,
    );
    return renameRes.outputPath || workingDir;
  }

  private async runStepGoogleFlowUltra(
    item: OvernightQueueFolderItem,
    workingDir: string,
  ): Promise<void> {
    this.addLog(
      'info',
      `✨ [${item.displayName}] Bước Google Flow 2K ULTRA (Chế độ Đợi Xong 100%, Max 420s, Retry 3 lần, Hậu kiểm 1920px)...`,
    );
    const ultra = this.getService(MultiFolderUltraService);
    const scan = await ultra.scanFoldersAndMatchLibrary({
      rootDirPath: workingDir,
      cdpUrl: 'http://127.0.0.1:9222',
      aspectRatio: '16:9',
      outputResolution: '2K',
      saveMode: 'in_place_backup',
    });

    const runnableFolders = scan.folders.map((f) => ({
      relativePath: f.relativePath,
      displayName: f.displayName,
      enabled: f.imageCount > 0 && Boolean(item.flowUrl || f.savedFlowUrl),
      category: f.category,
      flowUrl: f.savedFlowUrl || item.flowUrl,
      modelOverride: f.savedModelOverride || 'auto',
      aspectRatioOverride: '16:9' as const,
      lightingPresetOverride: f.savedLightingOverride || 'inherit',
      customPrompt: f.savedCustomPrompt,
    }));

    const enabledCount = runnableFolders.filter((f) => f.enabled).length;
    if (enabledCount === 0) {
      this.addFlaggedItem({
        folderName: item.displayName,
        step: 'google_flow_ultra',
        filePath: workingDir,
        reason:
          'Không tìm thấy link Google Flow đã gán cho các thư mục con trong Thư viện Flow.',
      });
      this.addLog(
        'warn',
        `⚠️ [${item.displayName}] Chưa có link Google Flow khớp trong thư mục ${workingDir} — ghi chú vào Báo cáo sáng.`,
      );
      return;
    }

    await ultra.startMultiRun({
      rootDirPath: workingDir,
      cdpUrl: 'http://127.0.0.1:9222',
      runMode: 'full_auto',
      saveMode: 'in_place_backup',
      resumeSkipCompleted: true,
      config: {
        aspectRatio: '16:9',
        outputResolution: '2K',
        safeWaitMode: true,
        maxWaitTimeoutSec: 420,
        retryOnGenError: true,
      },
      folders: runnableFolders,
    });

    while (true) {
      if (this.stopRequested) {
        ultra.stopMultiRun();
        throw new Error('__STOPPED__');
      }
      const st = ultra.getState();
      if (st.status !== 'running') {
        if (st.status === 'error') {
          throw new Error(st.error || 'Lỗi trong Google Flow ULTRA');
        }
        break;
      }
      await new Promise((r) => setTimeout(r, 1500));
    }

    this.addLog(
      'success',
      `✨ [${item.displayName}] Hoàn tất Google Flow 2K ULTRA cho ${enabledCount} thư mục con!`,
    );
  }

  private generateAndSaveMorningReport(
    status: MorningReport['status'],
    jigglesTriggered: number,
  ): MorningReport {
    const completedAt = Date.now();
    const startedAt = this.queue.startedAt || completedAt;
    const totalDurationSec = Math.max(
      1,
      Math.round((completedAt - startedAt) / 1000),
    );
    const counters = this.overnightMode.getSessionCounters();

    const projects: MorningReportProjectSummary[] = this.queue.items.map((it) => ({
      folderPath: it.folderPath,
      displayName: it.displayName,
      outputDirPath: it.outputDirPath || it.folderPath,
      status:
        it.status === 'completed'
          ? 'completed'
          : it.status === 'failed'
            ? 'failed'
            : it.status === 'skipped'
              ? 'skipped'
              : 'stopped',
      inputCount: it.inputImagesCount ?? 0,
      outputCount: it.outputImagesCount ?? 0,
      completedSteps: [...it.completedSteps],
      durationSec:
        it.startedAt && (it.completedAt || completedAt)
          ? Math.max(
              1,
              Math.round(((it.completedAt || completedAt) - it.startedAt) / 1000),
            )
          : 0,
      error: it.error,
    }));

    const doneCount = projects.filter((p) => p.status === 'completed').length;
    const totalOutImages = projects.reduce((a, b) => a + b.outputCount, 0);
    const report: MorningReport = {
      reportId: `mr_${completedAt}`,
      createdAt: completedAt,
      startedAt,
      completedAt,
      totalDurationSec,
      status,
      jigglesTriggered,
      networkRecoveriesCount: counters.networkRecoveriesCount,
      flowAutoRetriesCount: counters.flowAutoRetriesCount,
      quotaWaitCount: counters.quotaWaitCount,
      projects,
      flaggedItems: [...this.queue.flaggedItems],
      summaryText: `Hoàn tất ${doneCount}/${projects.length} dự án (${totalOutImages} ảnh đầu ra) trong ${Math.round(totalDurationSec / 60)} phút • ${jigglesTriggered} lần rê chuột giữ thức • ${counters.networkRecoveriesCount} lần tự nối Wi-Fi • ${this.queue.flaggedItems.length} mục lưu ý.`,
    };

    this.reports = [report, ...this.reports].slice(0, 20);
    this.saveReports();
    return report;
  }

  openFolderInExplorer(folderPath: string): { opened: boolean; path: string } {
    const raw = (folderPath || '').trim();
    if (!raw || !path.isAbsolute(raw)) {
      throw new BadRequestException('Đường dẫn thư mục không hợp lệ.');
    }
    const targetDir = path.resolve(raw);
    if (!fs.existsSync(targetDir) || !fs.statSync(targetDir).isDirectory()) {
      throw new BadRequestException(`Thư mục không tồn tại: ${targetDir}`);
    }
    if (process.platform === 'win32') {
      const child = spawn('explorer.exe', [targetDir], {
        detached: true,
        stdio: 'ignore',
      });
      child.unref();
    }
    return { opened: true, path: targetDir };
  }
}
