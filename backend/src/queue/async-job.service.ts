import { Injectable, Logger } from '@nestjs/common';
import * as fs from 'fs';
import { AsyncJobRecord, SqliteService } from '../database/sqlite.service';
import { AsyncJobSnapshot, AsyncJobStatus } from './async-job.types';

interface ActiveJobFlags {
  jobId: string;
  jobType: string;
  finishEarly: boolean;
  cancelRequested: boolean;
  processedCount: number;
  totalCount: number;
  partialResult: unknown;
}

@Injectable()
export class AsyncJobService {
  private readonly logger = new Logger(AsyncJobService.name);
  private readonly activeByType = new Map<string, ActiveJobFlags>();
  private readonly activeById = new Map<string, ActiveJobFlags>();

  constructor(private readonly sqlite: SqliteService) {}

  private toSnapshot<T = unknown>(rec: AsyncJobRecord): AsyncJobSnapshot<T> {
    let params: Record<string, unknown> | null = null;
    if (rec.paramsJson) {
      try {
        params = JSON.parse(rec.paramsJson) as Record<string, unknown>;
      } catch {
        params = null;
      }
    }
    let partialResult: T | null = null;
    if (rec.partialResultJson) {
      try {
        partialResult = JSON.parse(rec.partialResultJson) as T;
      } catch {
        partialResult = null;
      }
    }
    return {
      jobId: rec.jobId,
      jobType: rec.jobType,
      status: (rec.status || 'running') as AsyncJobStatus,
      progress: rec.progress,
      processedCount: rec.processedCount,
      totalCount: rec.totalCount,
      finishEarly: rec.finishEarly,
      cancelRequested: rec.cancelRequested,
      params,
      partialResult,
      errorText: rec.errorText,
      createdAt: rec.createdAt,
      updatedAt: rec.updatedAt,
    };
  }

  startJob(
    jobType: string,
    totalCount: number,
    params?: Record<string, unknown>,
    customJobId?: string,
  ): AsyncJobSnapshot {
    const now = Date.now();
    const jobId =
      customJobId ||
      `${jobType}_${now}_${Math.random().toString(36).slice(2, 7)}`;

    const flags: ActiveJobFlags = {
      jobId,
      jobType,
      finishEarly: false,
      cancelRequested: false,
      processedCount: 0,
      totalCount: Math.max(0, totalCount),
      partialResult: null,
    };
    this.activeByType.set(jobType, flags);
    this.activeById.set(jobId, flags);

    const record: AsyncJobRecord = {
      jobId,
      jobType,
      status: 'running',
      progress: 0,
      processedCount: 0,
      totalCount: Math.max(0, totalCount),
      finishEarly: false,
      cancelRequested: false,
      paramsJson: params ? JSON.stringify(params) : null,
      partialResultJson: null,
      errorText: null,
      createdAt: now,
      updatedAt: now,
    };
    this.sqlite.upsertAsyncJob(record);
    return this.toSnapshot(record);
  }

  updateCheckpoint(
    jobIdOrType: string,
    processedCount: number,
    partialResult?: unknown,
    totalCountOverride?: number,
  ): AsyncJobSnapshot | null {
    const active =
      this.activeById.get(jobIdOrType) || this.activeByType.get(jobIdOrType);
    const existing = active
      ? this.sqlite.getAsyncJob(active.jobId)
      : this.sqlite.getAsyncJob(jobIdOrType) ||
        this.sqlite.getLatestAsyncJob(jobIdOrType);

    if (!existing) return null;

    const total = Math.max(
      0,
      totalCountOverride ?? active?.totalCount ?? existing.totalCount,
    );
    const proc = Math.max(0, processedCount);
    const progress =
      total > 0 ? Math.min(99, Math.round((proc / total) * 100)) : existing.progress;

    if (active) {
      active.processedCount = proc;
      active.totalCount = total;
      if (partialResult !== undefined) {
        active.partialResult = partialResult;
      }
    }

    const updated: AsyncJobRecord = {
      ...existing,
      processedCount: proc,
      totalCount: total,
      progress,
      finishEarly: active ? active.finishEarly : existing.finishEarly,
      cancelRequested: active ? active.cancelRequested : existing.cancelRequested,
      partialResultJson:
        partialResult !== undefined
          ? JSON.stringify(partialResult)
          : existing.partialResultJson,
      updatedAt: Date.now(),
    };
    this.sqlite.upsertAsyncJob(updated);
    return this.toSnapshot(updated);
  }

  requestFinishEarly(jobTypeOrId: string): AsyncJobSnapshot | null {
    const byType = this.activeByType.get(jobTypeOrId);
    const byId = this.activeById.get(jobTypeOrId);
    const active = byType || byId;
    if (active) {
      active.finishEarly = true;
    }

    const existing = active
      ? this.sqlite.getAsyncJob(active.jobId)
      : this.sqlite.getAsyncJob(jobTypeOrId) ||
        this.sqlite.getLatestAsyncJob(jobTypeOrId);

    if (!existing) {
      const now = Date.now();
      const synth: AsyncJobRecord = {
        jobId: `${jobTypeOrId}_${now}`,
        jobType: jobTypeOrId,
        status: 'finished_early',
        progress: 100,
        processedCount: 0,
        totalCount: 0,
        finishEarly: true,
        cancelRequested: false,
        paramsJson: null,
        partialResultJson: JSON.stringify({ items: [], note: 'No active job' }),
        errorText: null,
        createdAt: now,
        updatedAt: now,
      };
      this.sqlite.upsertAsyncJob(synth);
      return this.toSnapshot(synth);
    }

    const nextStatus =
      existing.status === 'running' ? 'running' : existing.status;
    const updated: AsyncJobRecord = {
      ...existing,
      status: nextStatus,
      finishEarly: true,
      partialResultJson:
        active?.partialResult !== undefined && active.partialResult !== null
          ? JSON.stringify(active.partialResult)
          : existing.partialResultJson,
      updatedAt: Date.now(),
    };
    this.sqlite.upsertAsyncJob(updated);
    this.logger.log(
      `Finish-early requested for job=${updated.jobId} (${updated.jobType}), processed=${updated.processedCount}/${updated.totalCount}`,
    );
    return this.toSnapshot(updated);
  }

  requestCancel(jobTypeOrId: string): AsyncJobSnapshot | null {
    const active =
      this.activeByType.get(jobTypeOrId) || this.activeById.get(jobTypeOrId);
    if (active) {
      active.cancelRequested = true;
    }
    const existing = active
      ? this.sqlite.getAsyncJob(active.jobId)
      : this.sqlite.getAsyncJob(jobTypeOrId) ||
        this.sqlite.getLatestAsyncJob(jobTypeOrId);
    if (!existing) return null;
    const updated: AsyncJobRecord = {
      ...existing,
      cancelRequested: true,
      updatedAt: Date.now(),
    };
    this.sqlite.upsertAsyncJob(updated);
    return this.toSnapshot(updated);
  }

  isFinishEarlyRequested(jobTypeOrId: string): boolean {
    const active =
      this.activeByType.get(jobTypeOrId) || this.activeById.get(jobTypeOrId);
    if (active) return active.finishEarly;
    const rec =
      this.sqlite.getAsyncJob(jobTypeOrId) ||
      this.sqlite.getLatestAsyncJob(jobTypeOrId);
    return Boolean(rec?.finishEarly);
  }

  isCancelRequested(jobTypeOrId: string): boolean {
    const active =
      this.activeByType.get(jobTypeOrId) || this.activeById.get(jobTypeOrId);
    if (active) return active.cancelRequested;
    const rec =
      this.sqlite.getAsyncJob(jobTypeOrId) ||
      this.sqlite.getLatestAsyncJob(jobTypeOrId);
    return Boolean(rec?.cancelRequested);
  }

  completeJob(
    jobIdOrType: string,
    finalResult: unknown,
    processedCount?: number,
    forcedStatus?: AsyncJobStatus,
  ): AsyncJobSnapshot | null {
    const active =
      this.activeById.get(jobIdOrType) || this.activeByType.get(jobIdOrType);
    const existing = active
      ? this.sqlite.getAsyncJob(active.jobId)
      : this.sqlite.getAsyncJob(jobIdOrType) ||
        this.sqlite.getLatestAsyncJob(jobIdOrType);

    if (!existing) return null;

    const wasFinishEarly = active
      ? active.finishEarly
      : existing.finishEarly;
    const wasCancel = active
      ? active.cancelRequested
      : existing.cancelRequested;
    const status: AsyncJobStatus =
      forcedStatus ||
      (wasFinishEarly
        ? 'finished_early'
        : wasCancel
          ? 'cancelled'
          : 'completed');

    if (active) {
      this.activeById.delete(active.jobId);
      if (this.activeByType.get(active.jobType)?.jobId === active.jobId) {
        this.activeByType.delete(active.jobType);
      }
    }

    const updated: AsyncJobRecord = {
      ...existing,
      status,
      progress: 100,
      processedCount:
        processedCount ?? active?.processedCount ?? existing.processedCount,
      finishEarly: wasFinishEarly,
      cancelRequested: wasCancel,
      partialResultJson: JSON.stringify(finalResult),
      updatedAt: Date.now(),
    };
    this.sqlite.upsertAsyncJob(updated);
    return this.toSnapshot(updated);
  }

  failJob(jobIdOrType: string, errorMessage: string): AsyncJobSnapshot | null {
    const active =
      this.activeById.get(jobIdOrType) || this.activeByType.get(jobIdOrType);
    const existing = active
      ? this.sqlite.getAsyncJob(active.jobId)
      : this.sqlite.getAsyncJob(jobIdOrType) ||
        this.sqlite.getLatestAsyncJob(jobIdOrType);

    if (!existing) return null;
    if (active) {
      this.activeById.delete(active.jobId);
      if (this.activeByType.get(active.jobType)?.jobId === active.jobId) {
        this.activeByType.delete(active.jobType);
      }
    }

    const updated: AsyncJobRecord = {
      ...existing,
      status: 'error',
      errorText: errorMessage,
      updatedAt: Date.now(),
    };
    this.sqlite.upsertAsyncJob(updated);
    return this.toSnapshot(updated);
  }

  getLatest<T = unknown>(jobType: string): AsyncJobSnapshot<T> | null {
    const rec = this.sqlite.getLatestAsyncJob(jobType);
    return rec ? this.toSnapshot<T>(rec) : null;
  }

  listLatestJobs(limit = 20): AsyncJobSnapshot[] {
    return this.sqlite
      .listLatestAsyncJobs(limit)
      .map((rec) => this.toSnapshot(rec));
  }

  buildFileSignature(filePath: string): string {
    try {
      const stat = fs.statSync(filePath);
      return `${filePath}|${stat.size}|${Math.trunc(stat.mtimeMs)}`;
    } catch {
      return `${filePath}|0|0`;
    }
  }

  getCachedFileResult<T = unknown>(
    cacheNamespace: string,
    filePathOrSignature: string,
  ): T | null {
    const sig = filePathOrSignature.includes('|')
      ? filePathOrSignature
      : this.buildFileSignature(filePathOrSignature);
    return this.sqlite.getFileCache<T>(cacheNamespace, sig);
  }

  setCachedFileResult(
    cacheNamespace: string,
    filePathOrSignature: string,
    result: unknown,
  ): void {
    const sig = filePathOrSignature.includes('|')
      ? filePathOrSignature
      : this.buildFileSignature(filePathOrSignature);
    this.sqlite.setFileCache(cacheNamespace, sig, result);
  }
}
