import { Injectable, Logger, OnModuleInit, Optional } from '@nestjs/common';
import axios from 'axios';
import * as fs from 'fs';
import * as path from 'path';
import sharp from 'sharp';
import { resolveAiHubDataDir } from '../ai-hub/ai-hub.service';
import { SqliteService } from '../database/sqlite.service';
import { KeepAwakeJigglerService } from './keep-awake-jiggler.service';
import {
  DEFAULT_OVERNIGHT_SETTINGS,
  OvernightActiveJobInfo,
  OvernightDeepProfile,
  OvernightSettings,
} from './overnight-mode.types';

export interface SharpImageVerificationResult {
  ok: boolean;
  width: number;
  height: number;
  sizeBytes: number;
  reason?: string;
}

@Injectable()
export class OvernightModeService implements OnModuleInit {
  private readonly logger = new Logger(OvernightModeService.name);
  private readonly settingsPath = path.join(
    resolveAiHubDataDir(),
    'overnight-settings.json',
  );

  private settings: OvernightSettings = { ...DEFAULT_OVERNIGHT_SETTINGS };
  private activeJobs = new Map<string, OvernightActiveJobInfo>();
  private stateListeners: Array<() => void> = [];

  // Telemetry counters for active overnight sessions & Morning Reports
  private sessionNetworkRecoveriesCount = 0;
  private sessionFlowAutoRetriesCount = 0;
  private sessionQuotaWaitCount = 0;

  constructor(
    private readonly keepAwake: KeepAwakeJigglerService,
    @Optional() private readonly sqlite?: SqliteService,
  ) {
    this.loadSettingsFromDisk();
  }

  onModuleInit(): void {
    this.applyRuntimeSharpCaps();
    void this.syncJigglerWorker();
  }

  onStateChanged(cb: () => void): () => void {
    this.stateListeners.push(cb);
    return () => {
      this.stateListeners = this.stateListeners.filter((fn) => fn !== cb);
    };
  }

  private notifyStateChanged(): void {
    for (const cb of this.stateListeners) {
      try {
        cb();
      } catch {
        // ignore listener failure
      }
    }
  }

  private loadSettingsFromDisk(): void {
    try {
      fs.mkdirSync(path.dirname(this.settingsPath), { recursive: true });
      if (!fs.existsSync(this.settingsPath)) {
        this.saveSettingsToDisk();
        return;
      }
      const raw = JSON.parse(fs.readFileSync(this.settingsPath, 'utf8')) as Partial<OvernightSettings>;
      this.settings = {
        ...DEFAULT_OVERNIGHT_SETTINGS,
        ...raw,
        jiggleIntervalSec: Math.max(
          20,
          Math.min(120, Math.round(raw.jiggleIntervalSec ?? 45)),
        ),
        sharpCacheMemoryMb: Math.max(
          16,
          Math.min(128, Math.round(raw.sharpCacheMemoryMb ?? 32)),
        ),
        maxWifiRecoveryMinutes: Math.max(
          5,
          Math.min(180, Math.round(raw.maxWifiRecoveryMinutes ?? 60)),
        ),
      };
    } catch {
      this.settings = { ...DEFAULT_OVERNIGHT_SETTINGS };
    }
  }

  private saveSettingsToDisk(): void {
    try {
      fs.mkdirSync(path.dirname(this.settingsPath), { recursive: true });
      fs.writeFileSync(
        this.settingsPath,
        JSON.stringify(this.settings, null, 2),
        'utf8',
      );
      this.sqlite?.setKv('overnight_settings', this.settings);
    } catch (err) {
      this.logger.warn(
        `Không thể lưu overnight-settings.json: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }

  getSettings(): OvernightSettings {
    return { ...this.settings };
  }

  isOvernightEnabled(): boolean {
    return Boolean(this.settings.overnightModeEnabled);
  }

  getActiveJobs(): OvernightActiveJobInfo[] {
    return Array.from(this.activeJobs.values());
  }

  getDeepProfile(): OvernightDeepProfile {
    const deep = this.isOvernightEnabled();
    if (!deep) {
      return {
        enabled: false,
        scrollStepPx: 500,
        scrollDelayMs: 250,
        downloadConcurrency: 5,
        downloadRetries: 2,
        downloadBackoffMaxMs: 5000,
        sharpIntegrityVerify: false,
        sharpMinWidthPx: 200,
        memoryFlushEveryN: 0,
        memoryFlushSleepMs: 0,
        dedupeMaxPx: 512,
        dedupeConcurrency: 4,
        dedupeFullComparison: false,
        dedupeAiResizePx: 640,
        dedupeAiBorderlineRange: [76, 92],
        geminiConcurrency: 3,
        geminiPacingMultiplier: 1,
        geminiMaxWaitRounds: 8,
        geminiRateLimitSleepMinMs: 2500,
        geminiRateLimitSleepMaxMs: 5000,
        sceneBatchSize: 16,
        sceneResizePx: 320,
        sceneJpegQuality: 68,
        dualModelConsensus: false,
        dualModelConfidenceThreshold: 0.78,
        flowSafeWaitMode: true,
        flowMaxWaitSec: 180,
        flowGenRetries: 1,
        flowRetryWaitSec: 12,
        flowPopoverVerifyTries: 2,
        flowPopoverSettleMs: 350,
        verifyFlow2kStrict: false,
        flow2kMinWidth: 1600,
        pinterestScrollCount: 2,
        pinterestScrollWaitMs: 850,
        wideShotPasses: 1,
        wideShotResizePx: 320,
        wideShotJpegQuality: 68,
        beddingBatchSize: 8,
        beddingResizePx: 640,
        beddingJpegQuality: 78,
        beddingConsensusEnabled: false,
        agodaDragPauseMs: 450,
        agodaMaxRepairPasses: 2,
      };
    }

    return {
      enabled: true,
      scrollStepPx: 350,
      scrollDelayMs: 1500,
      downloadConcurrency: 1,
      downloadRetries: 6,
      downloadBackoffMaxMs: 60_000,
      sharpIntegrityVerify: true,
      sharpMinWidthPx: 300,
      memoryFlushEveryN: 25,
      memoryFlushSleepMs: 500,
      dedupeMaxPx: 512,
      dedupeConcurrency: 1,
      dedupeFullComparison: true,
      dedupeAiResizePx: 768,
      dedupeAiBorderlineRange: [74, 86],
      geminiConcurrency: 1,
      geminiPacingMultiplier: 2.0,
      geminiMaxWaitRounds: 24,
      geminiRateLimitSleepMinMs: 65_000,
      geminiRateLimitSleepMaxMs: 120_000,
      sceneBatchSize: 4,
      sceneResizePx: 640,
      sceneJpegQuality: 82,
      dualModelConsensus: true,
      dualModelConfidenceThreshold: 0.9,
      flowSafeWaitMode: true,
      flowMaxWaitSec: 420,
      flowGenRetries: 3,
      flowRetryWaitSec: 25,
      flowPopoverVerifyTries: 4,
      flowPopoverSettleMs: 650,
      verifyFlow2kStrict: true,
      flow2kMinWidth: 1920,
      pinterestScrollCount: 6,
      pinterestScrollWaitMs: 1200,
      wideShotPasses: 2,
      wideShotResizePx: 640,
      wideShotJpegQuality: 82,
      beddingBatchSize: 2,
      beddingResizePx: 1024,
      beddingJpegQuality: 88,
      beddingConsensusEnabled: true,
      agodaDragPauseMs: 1200,
      agodaMaxRepairPasses: 4,
    };
  }

  async updateSettings(
    partial: Partial<OvernightSettings>,
  ): Promise<OvernightSettings> {
    const next: OvernightSettings = {
      ...this.settings,
      ...partial,
      jiggleIntervalSec: Math.max(
        20,
        Math.min(
          120,
          Math.round(
            partial.jiggleIntervalSec ?? this.settings.jiggleIntervalSec,
          ),
        ),
      ),
      sharpCacheMemoryMb: Math.max(
        16,
        Math.min(
          128,
          Math.round(
            partial.sharpCacheMemoryMb ?? this.settings.sharpCacheMemoryMb,
          ),
        ),
      ),
      maxWifiRecoveryMinutes: Math.max(
        5,
        Math.min(
          180,
          Math.round(
            partial.maxWifiRecoveryMinutes ??
              this.settings.maxWifiRecoveryMinutes,
          ),
        ),
      ),
      updatedAt: Date.now(),
    };

    this.settings = next;
    this.saveSettingsToDisk();
    this.applyRuntimeSharpCaps();
    await this.syncJigglerWorker();
    this.notifyStateChanged();
    return this.getSettings();
  }

  private applyRuntimeSharpCaps(): void {
    try {
      if (this.settings.overnightModeEnabled) {
        sharp.cache({
          memory: this.settings.sharpCacheMemoryMb || 32,
          files: 0,
          items: 40,
        });
        sharp.concurrency(1);
      } else {
        sharp.cache({ memory: 64, files: 0, items: 100 });
        sharp.concurrency(2);
      }
    } catch {
      // ignore sharp init error
    }
  }

  async syncJigglerWorker(): Promise<void> {
    this.keepAwake.setActiveJobsCount(this.activeJobs.size);
    const shouldRun =
      Boolean(this.settings.overnightModeEnabled) &&
      Boolean(this.settings.jigglerEnabled) &&
      (this.settings.jiggleActivationMode === 'always_when_enabled' ||
        this.activeJobs.size > 0);

    await this.keepAwake.syncWorkerDesiredState({
      shouldRun,
      intervalSec: this.settings.jiggleIntervalSec,
      sendVirtualF15Key: this.settings.sendVirtualF15Key,
    });
  }

  registerActiveJob(jobKey: string, label: string): void {
    this.activeJobs.set(jobKey, {
      key: jobKey,
      label,
      startedAt: Date.now(),
    });
    void this.syncJigglerWorker();
    this.notifyStateChanged();
  }

  unregisterActiveJob(jobKey: string): void {
    if (this.activeJobs.delete(jobKey)) {
      void this.syncJigglerWorker();
      this.notifyStateChanged();
    }
  }

  resetSessionCounters(): void {
    this.sessionNetworkRecoveriesCount = 0;
    this.sessionFlowAutoRetriesCount = 0;
    this.sessionQuotaWaitCount = 0;
  }

  recordNetworkRecovery(): void {
    this.sessionNetworkRecoveriesCount += 1;
  }

  recordFlowAutoRetry(): void {
    this.sessionFlowAutoRetriesCount += 1;
  }

  recordQuotaWait(): void {
    this.sessionQuotaWaitCount += 1;
  }

  getSessionCounters() {
    return {
      networkRecoveriesCount: this.sessionNetworkRecoveriesCount,
      flowAutoRetriesCount: this.sessionFlowAutoRetriesCount,
      quotaWaitCount: this.sessionQuotaWaitCount,
    };
  }

  isNetworkError(err: unknown): boolean {
    const axErr = err as { code?: string; message?: string; name?: string };
    const code = String(axErr?.code || '').toUpperCase();
    const msg = String(
      axErr?.message || (err instanceof Error ? err.message : String(err || '')),
    );
    if (
      [
        'ENOTFOUND',
        'ECONNRESET',
        'ETIMEDOUT',
        'EAI_AGAIN',
        'ECONNREFUSED',
        'EHOSTUNREACH',
        'ENETUNREACH',
        'ERR_NETWORK',
        'EPIPE',
      ].includes(code)
    ) {
      return true;
    }
    return /enotfound|econnreset|etimedout|eai_again|fetch failed|network error|socket hang up|err_internet_disconnected|err_name_not_resolved|err_network_changed|err_connection_timed_out|dns.*failed/i.test(
      msg,
    );
  }

  /**
   * Tự động chờ mạng Wi-Fi khôi phục mỗi 15 giây trong tối đa `maxWifiRecoveryMinutes` (mặc định 60 phút)
   * khi bật Chế độ Xuyên Đêm. Trả true khi mạng hoạt động lại.
   */
  async waitForNetworkRecovery(
    contextLabel: string,
    signal?: AbortSignal,
    overrideMaxMin?: number,
    onProgressLog?: (msg: string) => void,
  ): Promise<boolean> {
    if (!this.isOvernightEnabled() || !this.settings.autoWaitWifiRecovery) {
      return false;
    }
    if (signal?.aborted) return false;

    const maxWaitMs =
      Math.max(5, overrideMaxMin ?? this.settings.maxWifiRecoveryMinutes ?? 60) *
      60_000;
    const startedAt = Date.now();
    const probeUrls = [
      'https://clients3.google.com/generate_204',
      'https://www.google.com/generate_204',
    ];

    const startMsg = `📡 [${contextLabel}] Phát hiện rớt mạng Wi-Fi — tạm chờ tự hồi phục tối đa ${Math.round(maxWaitMs / 60000)} phút (kiểm tra mỗi 15s)...`;
    this.logger.warn(startMsg);
    onProgressLog?.(startMsg);

    while (Date.now() - startedAt < maxWaitMs) {
      if (signal?.aborted) return false;
      await this.sleepAbortable(15_000, signal);
      if (signal?.aborted) return false;

      for (const probeUrl of probeUrls) {
        try {
          const resp = await axios.get(probeUrl, {
            timeout: 6000,
            validateStatus: (s) => s >= 200 && s < 500,
          });
          if (resp.status >= 200 && resp.status < 500) {
            const elapsedSec = Math.round((Date.now() - startedAt) / 1000);
            this.recordNetworkRecovery();
            const okMsg = `✅ [${contextLabel}] Mạng Wi-Fi đã kết nối lại sau ${elapsedSec}s! Tự động chạy tiếp tác vụ...`;
            this.logger.log(okMsg);
            onProgressLog?.(okMsg);
            return true;
          }
        } catch {
          // still offline
        }
      }
    }

    return false;
  }

  /**
   * Giải phóng nhẹ bộ nhớ `sharp` mỗi `25` ảnh khi chạy ban đêm để RAM giữ phẳng suốt 10 tiếng.
   */
  async maybeFlushMemory(
    processedCount: number,
    signal?: AbortSignal,
  ): Promise<void> {
    const profile = this.getDeepProfile();
    if (
      !profile.enabled ||
      profile.memoryFlushEveryN <= 0 ||
      processedCount <= 0 ||
      processedCount % profile.memoryFlushEveryN !== 0
    ) {
      return;
    }
    try {
      sharp.cache(false);
      sharp.cache({
        memory: this.settings.sharpCacheMemoryMb || 32,
        files: 0,
        items: 40,
      });
      if (typeof (global as { gc?: () => void }).gc === 'function') {
        (global as { gc: () => void }).gc();
      }
    } catch {
      // ignore
    }
    await this.sleepAbortable(profile.memoryFlushSleepMs, signal);
  }

  /**
   * Hậu kiểm ảnh tải về / xuất 2K bằng `sharp` (decode pixel hoàn chỉnh, kiểm tra kích thước & độ đồng nhất).
   */
  async verifyImageWithSharp(
    input: string | Buffer,
    opts?: {
      minWidth?: number;
      minHeight?: number;
      minSizeBytes?: number;
      requireHorizontal16x9?: boolean;
      flow2kCheck?: boolean;
    },
  ): Promise<SharpImageVerificationResult> {
    try {
      let sizeBytes = 0;
      if (typeof input === 'string') {
        if (!fs.existsSync(input)) {
          return {
            ok: false,
            width: 0,
            height: 0,
            sizeBytes: 0,
            reason: 'Tệp không tồn tại',
          };
        }
        sizeBytes = fs.statSync(input).size;
      } else {
        sizeBytes = input.length;
      }

      const minBytes = opts?.minSizeBytes ?? (opts?.flow2kCheck ? 20_000 : 1024);
      if (sizeBytes < minBytes) {
        return {
          ok: false,
          width: 0,
          height: 0,
          sizeBytes,
          reason: `Kích thước tệp quá nhỏ (${sizeBytes} bytes)`,
        };
      }

      const img = sharp(input, { failOn: 'none' });
      const meta = await img.metadata();
      const width = meta.width || 0;
      const height = meta.height || 0;

      const minW = opts?.minWidth ?? (opts?.flow2kCheck ? 1920 : 300);
      const minH = opts?.minHeight ?? (opts?.flow2kCheck ? 900 : 180);
      if (width < minW || height < minH) {
        return {
          ok: false,
          width,
          height,
          sizeBytes,
          reason: `Độ phân giải không đạt (${width}x${height} < ${minW}x${minH})`,
        };
      }

      if (opts?.requireHorizontal16x9) {
        const ratio = width / Math.max(1, height);
        if (width <= height || ratio < 1.55 || ratio > 1.98) {
          return {
            ok: false,
            width,
            height,
            sizeBytes,
            reason: `Không đúng tỷ lệ ngang 16:9 (${width}x${height}, ratio=${ratio.toFixed(2)})`,
          };
        }
      }

      // Full decode + stats check to catch truncated/blank grey images
      const stats = await img.stats();
      const stdevs = (stats.channels || []).slice(0, 3).map((c) => c.stdev || 0);
      const maxStdev = Math.max(0, ...stdevs);
      if (maxStdev < 1.5) {
        return {
          ok: false,
          width,
          height,
          sizeBytes,
          reason: `Ảnh bị xám/trắng đồng nhất bất thường (stdev=${maxStdev.toFixed(2)})`,
        };
      }

      return { ok: true, width, height, sizeBytes };
    } catch (err) {
      return {
        ok: false,
        width: 0,
        height: 0,
        sizeBytes: 0,
        reason: `File ảnh lỗi hoặc cụt đuôi khi giải mã: ${
          err instanceof Error ? err.message : String(err)
        }`,
      };
    }
  }

  private sleepAbortable(ms: number, signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) return Promise.resolve();
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        if (signal) signal.removeEventListener('abort', onAbort);
        resolve();
      }, ms);
      const onAbort = () => {
        clearTimeout(timer);
        resolve();
      };
      if (signal) {
        signal.addEventListener('abort', onAbort, { once: true });
      }
    });
  }
}
