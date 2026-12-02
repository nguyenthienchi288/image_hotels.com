import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import * as fs from 'fs';
import * as path from 'path';
import {
  ActivityLogEntry,
  ActivityStatus,
  ActivityStepKey,
  CreateActivityLogDto,
} from './activity-log.types';

const MAX_ACTIVITY_ENTRIES = 200;
export const ACTIVITY_LOG_FILE_PATH = 'ACTIVITY_LOG_FILE_PATH';

@Injectable()
export class ActivityLogService {
  private readonly logger = new Logger(ActivityLogService.name);
  private loaded = false;
  private entries: ActivityLogEntry[] = [];
  private readonly historyFilePath: string;

  constructor(
    @Optional()
    @Inject(ACTIVITY_LOG_FILE_PATH)
    customFilePath?: string,
  ) {
    if (customFilePath) {
      this.historyFilePath = path.resolve(customFilePath);
    } else {
      this.historyFilePath = path.resolve(
        __dirname,
        '..',
        '..',
        'data',
        'activity-history.json',
      );
    }
  }

  private trimStr(raw: unknown, maxLen: number): string {
    return String(raw ?? '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, maxLen);
  }

  private normalizeStep(raw: unknown): ActivityStepKey {
    if (
      raw === 'step1' ||
      raw === 'step2' ||
      raw === 'step3' ||
      raw === 'naver-map' ||
      raw === 'agoda-sorter'
    ) {
      return raw;
    }
    return 'step2';
  }

  private normalizeStatus(raw: unknown): ActivityStatus {
    if (raw === 'success' || raw === 'stopped' || raw === 'error') {
      return raw;
    }
    return 'success';
  }

  private ensureLoaded(): void {
    if (this.loaded) return;
    this.loaded = true;
    try {
      if (!fs.existsSync(this.historyFilePath)) {
        this.entries = [];
        return;
      }
      const raw = fs.readFileSync(this.historyFilePath, 'utf-8');
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        this.entries = parsed.slice(0, MAX_ACTIVITY_ENTRIES);
      } else {
        this.entries = [];
      }
    } catch (err) {
      this.logger.warn(
        `Không đọc được file lịch sử hoạt động: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      this.entries = [];
    }
  }

  private persist(): void {
    try {
      fs.mkdirSync(path.dirname(this.historyFilePath), { recursive: true });
      fs.writeFileSync(
        this.historyFilePath,
        JSON.stringify(this.entries),
        'utf-8',
      );
    } catch (err) {
      this.logger.warn(
        `Không ghi được file lịch sử hoạt động: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }

  list(): ActivityLogEntry[] {
    this.ensureLoaded();
    return this.entries;
  }

  record(dto: CreateActivityLogDto): ActivityLogEntry {
    this.ensureLoaded();
    const duration = Number(dto.durationSec ?? 0);
    const entry: ActivityLogEntry = {
      id: `act_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      createdAt: Date.now(),
      step: this.normalizeStep(dto.step),
      toolName: this.trimStr(dto.toolName || 'Tool', 80),
      targetName: this.trimStr(dto.targetName || '', 140),
      inputSummary: this.trimStr(dto.inputSummary || '', 180),
      outputDir: this.trimStr(dto.outputDir || '', 300),
      statsText: this.trimStr(dto.statsText || '', 200),
      durationSec:
        Number.isFinite(duration) && duration >= 0
          ? Number(duration.toFixed(1))
          : 0,
      status: this.normalizeStatus(dto.status),
    };

    this.entries = [entry, ...this.entries].slice(0, MAX_ACTIVITY_ENTRIES);
    this.persist();
    return entry;
  }

  removeById(id: string): { deleted: boolean } {
    this.ensureLoaded();
    const before = this.entries.length;
    this.entries = this.entries.filter((item) => item.id !== id);
    const deleted = this.entries.length !== before;
    if (deleted) {
      this.persist();
    }
    return { deleted };
  }

  clearAll(): { cleared: boolean } {
    this.loaded = true;
    this.entries = [];
    this.persist();
    return { cleared: true };
  }
}
