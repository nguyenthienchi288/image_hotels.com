import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import * as fs from 'fs';
import * as path from 'path';

export interface SqliteStatementLike {
  run: (...params: Array<string | number | Uint8Array | null>) => {
    changes: number | bigint;
    lastInsertRowid: number | bigint;
  };
  get: (
    ...params: Array<string | number | Uint8Array | null>
  ) => Record<string, unknown> | undefined;
  all: (
    ...params: Array<string | number | Uint8Array | null>
  ) => Array<Record<string, unknown>>;
}

export interface NodeSqliteDatabaseLike {
  exec: (sql: string) => void;
  prepare: (sql: string) => SqliteStatementLike;
  close: () => void;
}

export interface AsyncJobRecord {
  jobId: string;
  jobType: string;
  status: string;
  progress: number;
  processedCount: number;
  totalCount: number;
  finishEarly: boolean;
  cancelRequested: boolean;
  paramsJson: string | null;
  partialResultJson: string | null;
  errorText: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface ActivityLogRow {
  id: string;
  category: string;
  title: string;
  summary: string;
  metadataJson: string | null;
  createdAt: number;
}

export interface AutomationTraceRow {
  traceId: string;
  moduleName: string;
  targetUrl: string | null;
  errorMessage: string;
  screenshotPath: string | null;
  domSnapshotPath: string | null;
  networkLogJson: string | null;
  createdAt: number;
}

export interface QuotaSlotRow {
  slotId: string;
  dayKey: string;
  requestCount: number;
  tokenCount: number;
  cooldownUntil: number;
}

export function resolveBackendDataDir(): string {
  const customRoot = (process.env.APP_DATA_DIR || '').trim();
  if (customRoot) {
    return path.resolve(customRoot, 'data');
  }
  const cwd = process.cwd();
  const baseName = path.basename(cwd).toLowerCase();
  if (baseName === 'backend') {
    return path.resolve(cwd, 'data');
  }
  if (fs.existsSync(path.join(cwd, 'backend', 'package.json'))) {
    return path.resolve(cwd, 'backend', 'data');
  }
  return path.resolve(__dirname, '..', '..', 'data');
}

export function resolveWorkspaceRootDir(): string {
  const cwd = process.cwd();
  const baseName = path.basename(cwd).toLowerCase();
  if (baseName === 'backend') {
    return path.resolve(cwd, '..');
  }
  if (fs.existsSync(path.join(cwd, 'backend', 'package.json'))) {
    return path.resolve(cwd);
  }
  return path.resolve(__dirname, '..', '..', '..');
}

@Injectable()
export class SqliteService implements OnModuleDestroy {
  private readonly logger = new Logger(SqliteService.name);
  readonly dataDir = resolveBackendDataDir();
  readonly dbPath = path.join(this.dataDir, 'hotels-suite.sqlite');
  private readonly db: NodeSqliteDatabaseLike;

  constructor() {
    fs.mkdirSync(this.dataDir, { recursive: true });
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const sqliteModule = require('node:sqlite') as {
      DatabaseSync: new (filename: string) => NodeSqliteDatabaseLike;
    };
    this.db = new sqliteModule.DatabaseSync(this.dbPath);
    this.initSchema();
    this.logger.log(
      `SQLite WAL database initialized cleanly at ${this.dbPath}`,
    );
  }

  onModuleDestroy(): void {
    try {
      this.db.close();
    } catch {
      // ignore close error on shutdown
    }
  }

  private initSchema(): void {
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA synchronous = NORMAL;');
    this.db.exec('PRAGMA busy_timeout = 5000;');
    this.db.exec('PRAGMA foreign_keys = ON;');

    this.db.exec(`
      CREATE TABLE IF NOT EXISTS kv_settings (
        key TEXT PRIMARY KEY,
        value_json TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS quota_ledger (
        slot_id TEXT NOT NULL,
        day_key TEXT NOT NULL,
        request_count INTEGER NOT NULL DEFAULT 0,
        token_count INTEGER NOT NULL DEFAULT 0,
        cooldown_until INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (slot_id, day_key)
      );
      CREATE INDEX IF NOT EXISTS idx_quota_ledger_day
        ON quota_ledger (day_key);

      CREATE TABLE IF NOT EXISTS file_signature_cache (
        cache_namespace TEXT NOT NULL,
        signature TEXT NOT NULL,
        result_json TEXT NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (cache_namespace, signature)
      );
      CREATE INDEX IF NOT EXISTS idx_file_sig_ns_updated
        ON file_signature_cache (cache_namespace, updated_at);

      CREATE TABLE IF NOT EXISTS async_jobs (
        job_id TEXT PRIMARY KEY,
        job_type TEXT NOT NULL,
        status TEXT NOT NULL,
        progress INTEGER NOT NULL DEFAULT 0,
        processed_count INTEGER NOT NULL DEFAULT 0,
        total_count INTEGER NOT NULL DEFAULT 0,
        finish_early INTEGER NOT NULL DEFAULT 0,
        cancel_requested INTEGER NOT NULL DEFAULT 0,
        params_json TEXT,
        partial_result_json TEXT,
        error_text TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_async_jobs_type_updated
        ON async_jobs (job_type, updated_at DESC);

      CREATE TABLE IF NOT EXISTS activity_logs (
        id TEXT PRIMARY KEY,
        category TEXT NOT NULL,
        title TEXT NOT NULL,
        summary TEXT NOT NULL,
        metadata_json TEXT,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_activity_logs_created
        ON activity_logs (created_at DESC);

      CREATE TABLE IF NOT EXISTS automation_traces (
        trace_id TEXT PRIMARY KEY,
        module_name TEXT NOT NULL,
        target_url TEXT,
        error_message TEXT NOT NULL,
        screenshot_path TEXT,
        dom_snapshot_path TEXT,
        network_log_json TEXT,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_automation_traces_created
        ON automation_traces (created_at DESC);

      CREATE TABLE IF NOT EXISTS hotel_directory (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        raw_line TEXT NOT NULL,
        normalized_name TEXT NOT NULL,
        source_hint TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_hotel_directory_normalized
        ON hotel_directory (normalized_name);
    `);
  }

  getDatabase(): NodeSqliteDatabaseLike {
    return this.db;
  }

  execTransaction<T>(fn: (db: NodeSqliteDatabaseLike) => T): T {
    this.db.exec('BEGIN IMMEDIATE;');
    try {
      const result = fn(this.db);
      this.db.exec('COMMIT;');
      return result;
    } catch (err) {
      try {
        this.db.exec('ROLLBACK;');
      } catch {
        // ignore rollback error
      }
      throw err;
    }
  }

  getJournalMode(): string {
    const row = this.db.prepare('PRAGMA journal_mode;').get();
    if (!row) return 'unknown';
    const firstKey = Object.keys(row)[0];
    return String(row[firstKey] || 'unknown').toLowerCase();
  }

  getKv<T = unknown>(key: string): T | null {
    const row = this.db
      .prepare('SELECT value_json FROM kv_settings WHERE key = ?')
      .get(key);
    if (!row || typeof row.value_json !== 'string') return null;
    try {
      return JSON.parse(row.value_json) as T;
    } catch {
      return null;
    }
  }

  setKv(key: string, value: unknown): void {
    const now = Date.now();
    const jsonStr = JSON.stringify(value);
    this.db
      .prepare(
        `INSERT INTO kv_settings (key, value_json, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
      )
      .run(key, jsonStr, now);
  }

  upsertQuotaSlot(slot: QuotaSlotRow): void {
    this.db
      .prepare(
        `INSERT INTO quota_ledger (slot_id, day_key, request_count, token_count, cooldown_until)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(slot_id, day_key) DO UPDATE SET
           request_count = excluded.request_count,
           token_count = excluded.token_count,
           cooldown_until = excluded.cooldown_until`,
      )
      .run(
        slot.slotId,
        slot.dayKey,
        slot.requestCount,
        slot.tokenCount,
        slot.cooldownUntil,
      );
  }

  getQuotaForDay(dayKey: string): QuotaSlotRow[] {
    const rows = this.db
      .prepare(
        'SELECT slot_id, day_key, request_count, token_count, cooldown_until FROM quota_ledger WHERE day_key = ?',
      )
      .all(dayKey);
    return rows.map((r) => ({
      slotId: String(r.slot_id || ''),
      dayKey: String(r.day_key || ''),
      requestCount: Number(r.request_count || 0),
      tokenCount: Number(r.token_count || 0),
      cooldownUntil: Number(r.cooldown_until || 0),
    }));
  }

  getFileCache<T = unknown>(cacheNamespace: string, signature: string): T | null {
    const row = this.db
      .prepare(
        'SELECT result_json FROM file_signature_cache WHERE cache_namespace = ? AND signature = ?',
      )
      .get(cacheNamespace, signature);
    if (!row || typeof row.result_json !== 'string') return null;
    try {
      return JSON.parse(row.result_json) as T;
    } catch {
      return null;
    }
  }

  setFileCache(cacheNamespace: string, signature: string, result: unknown): void {
    const now = Date.now();
    this.db
      .prepare(
        `INSERT INTO file_signature_cache (cache_namespace, signature, result_json, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(cache_namespace, signature) DO UPDATE SET
           result_json = excluded.result_json,
           updated_at = excluded.updated_at`,
      )
      .run(cacheNamespace, signature, JSON.stringify(result), now);
  }

  upsertAsyncJob(job: AsyncJobRecord): void {
    this.db
      .prepare(
        `INSERT INTO async_jobs (
           job_id, job_type, status, progress, processed_count, total_count,
           finish_early, cancel_requested, params_json, partial_result_json,
           error_text, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(job_id) DO UPDATE SET
           job_type = excluded.job_type,
           status = excluded.status,
           progress = excluded.progress,
           processed_count = excluded.processed_count,
           total_count = excluded.total_count,
           finish_early = excluded.finish_early,
           cancel_requested = excluded.cancel_requested,
           params_json = COALESCE(excluded.params_json, async_jobs.params_json),
           partial_result_json = COALESCE(excluded.partial_result_json, async_jobs.partial_result_json),
           error_text = excluded.error_text,
           updated_at = excluded.updated_at`,
      )
      .run(
        job.jobId,
        job.jobType,
        job.status,
        job.progress,
        job.processedCount,
        job.totalCount,
        job.finishEarly ? 1 : 0,
        job.cancelRequested ? 1 : 0,
        job.paramsJson,
        job.partialResultJson,
        job.errorText,
        job.createdAt,
        job.updatedAt,
      );
  }

  private mapAsyncJobRow(row: Record<string, unknown>): AsyncJobRecord {
    return {
      jobId: String(row.job_id || ''),
      jobType: String(row.job_type || ''),
      status: String(row.status || ''),
      progress: Number(row.progress || 0),
      processedCount: Number(row.processed_count || 0),
      totalCount: Number(row.total_count || 0),
      finishEarly: Number(row.finish_early || 0) === 1,
      cancelRequested: Number(row.cancel_requested || 0) === 1,
      paramsJson: typeof row.params_json === 'string' ? row.params_json : null,
      partialResultJson:
        typeof row.partial_result_json === 'string'
          ? row.partial_result_json
          : null,
      errorText: typeof row.error_text === 'string' ? row.error_text : null,
      createdAt: Number(row.created_at || 0),
      updatedAt: Number(row.updated_at || 0),
    };
  }

  getAsyncJob(jobId: string): AsyncJobRecord | null {
    const row = this.db
      .prepare('SELECT * FROM async_jobs WHERE job_id = ?')
      .get(jobId);
    return row ? this.mapAsyncJobRow(row) : null;
  }

  getLatestAsyncJob(jobType: string): AsyncJobRecord | null {
    const row = this.db
      .prepare(
        'SELECT * FROM async_jobs WHERE job_type = ? ORDER BY updated_at DESC LIMIT 1',
      )
      .get(jobType);
    return row ? this.mapAsyncJobRow(row) : null;
  }

  listLatestAsyncJobs(limit = 20): AsyncJobRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM async_jobs ORDER BY updated_at DESC LIMIT ?')
      .all(Math.max(1, Math.min(100, limit)));
    return rows.map((r) => this.mapAsyncJobRow(r));
  }

  upsertActivityLog(row: ActivityLogRow): void {
    this.db
      .prepare(
        `INSERT INTO activity_logs (id, category, title, summary, metadata_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           category = excluded.category,
           title = excluded.title,
           summary = excluded.summary,
           metadata_json = excluded.metadata_json,
           created_at = excluded.created_at`,
      )
      .run(
        row.id,
        row.category,
        row.title,
        row.summary,
        row.metadataJson,
        row.createdAt,
      );
  }

  removeActivityLog(id: string): void {
    this.db.prepare('DELETE FROM activity_logs WHERE id = ?').run(id);
  }

  clearActivityLogs(): void {
    this.db.exec('DELETE FROM activity_logs;');
  }

  listActivityLogs(limit = 200): ActivityLogRow[] {
    const rows = this.db
      .prepare('SELECT * FROM activity_logs ORDER BY created_at DESC LIMIT ?')
      .all(Math.max(1, Math.min(500, limit)));
    return rows.map((r) => ({
      id: String(r.id || ''),
      category: String(r.category || ''),
      title: String(r.title || ''),
      summary: String(r.summary || ''),
      metadataJson:
        typeof r.metadata_json === 'string' ? r.metadata_json : null,
      createdAt: Number(r.created_at || 0),
    }));
  }

  insertTrace(row: AutomationTraceRow): void {
    this.db
      .prepare(
        `INSERT INTO automation_traces (
           trace_id, module_name, target_url, error_message,
           screenshot_path, dom_snapshot_path, network_log_json, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(trace_id) DO UPDATE SET
           module_name = excluded.module_name,
           target_url = excluded.target_url,
           error_message = excluded.error_message,
           screenshot_path = excluded.screenshot_path,
           dom_snapshot_path = excluded.dom_snapshot_path,
           network_log_json = excluded.network_log_json,
           created_at = excluded.created_at`,
      )
      .run(
        row.traceId,
        row.moduleName,
        row.targetUrl,
        row.errorMessage,
        row.screenshotPath,
        row.domSnapshotPath,
        row.networkLogJson,
        row.createdAt,
      );
  }

  getTrace(traceId: string): AutomationTraceRow | null {
    const row = this.db
      .prepare('SELECT * FROM automation_traces WHERE trace_id = ?')
      .get(traceId);
    if (!row) return null;
    return {
      traceId: String(row.trace_id || ''),
      moduleName: String(row.module_name || ''),
      targetUrl: typeof row.target_url === 'string' ? row.target_url : null,
      errorMessage: String(row.error_message || ''),
      screenshotPath:
        typeof row.screenshot_path === 'string' ? row.screenshot_path : null,
      domSnapshotPath:
        typeof row.dom_snapshot_path === 'string'
          ? row.dom_snapshot_path
          : null,
      networkLogJson:
        typeof row.network_log_json === 'string' ? row.network_log_json : null,
      createdAt: Number(row.created_at || 0),
    };
  }

  listTraces(limit = 50): AutomationTraceRow[] {
    const rows = this.db
      .prepare(
        'SELECT * FROM automation_traces ORDER BY created_at DESC LIMIT ?',
      )
      .all(Math.max(1, Math.min(100, limit)));
    return rows.map((r) => ({
      traceId: String(r.trace_id || ''),
      moduleName: String(r.module_name || ''),
      targetUrl: typeof r.target_url === 'string' ? r.target_url : null,
      errorMessage: String(r.error_message || ''),
      screenshotPath:
        typeof r.screenshot_path === 'string' ? r.screenshot_path : null,
      domSnapshotPath:
        typeof r.dom_snapshot_path === 'string'
          ? r.dom_snapshot_path
          : null,
      networkLogJson:
        typeof r.network_log_json === 'string' ? r.network_log_json : null,
      createdAt: Number(r.created_at || 0),
    }));
  }

  pruneOldTraces(keepLatest = 50): AutomationTraceRow[] {
    const allRows = this.listTraces(200);
    if (allRows.length <= keepLatest) return [];
    const stale = allRows.slice(keepLatest);
    const delStmt = this.db.prepare(
      'DELETE FROM automation_traces WHERE trace_id = ?',
    );
    this.execTransaction(() => {
      for (const item of stale) {
        delStmt.run(item.traceId);
      }
    });
    return stale;
  }

  countTable(tableName:
    | 'kv_settings'
    | 'quota_ledger'
    | 'file_signature_cache'
    | 'async_jobs'
    | 'activity_logs'
    | 'automation_traces'
    | 'hotel_directory'): number {
    const row = this.db.prepare(`SELECT COUNT(*) AS cnt FROM ${tableName}`).get();
    return Number(row?.cnt || 0);
  }

  private measureDbGroupBytes(): number {
    let total = 0;
    for (const p of [this.dbPath, `${this.dbPath}-wal`, `${this.dbPath}-shm`]) {
      try {
        if (fs.existsSync(p)) {
          total += fs.statSync(p).size;
        }
      } catch {
        // ignore stat error
      }
    }
    return total;
  }

  compactDatabase(): {
    beforeBytes: number;
    afterBytes: number;
    freedBytes: number;
  } {
    const beforeBytes = this.measureDbGroupBytes();
    this.db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
    this.db.exec('VACUUM;');
    this.db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
    const afterBytes = this.measureDbGroupBytes();
    return {
      beforeBytes,
      afterBytes,
      freedBytes: Math.max(0, beforeBytes - afterBytes),
    };
  }

  getStats() {
    let dbSizeBytes = 0;
    try {
      if (fs.existsSync(this.dbPath)) {
        dbSizeBytes = fs.statSync(this.dbPath).size;
      }
    } catch {
      dbSizeBytes = 0;
    }
    return {
      ok: true,
      dbPath: this.dbPath,
      dbSizeBytes,
      journalMode: this.getJournalMode(),
      tables: {
        kv_settings: this.countTable('kv_settings'),
        quota_ledger: this.countTable('quota_ledger'),
        file_signature_cache: this.countTable('file_signature_cache'),
        async_jobs: this.countTable('async_jobs'),
        activity_logs: this.countTable('activity_logs'),
        automation_traces: this.countTable('automation_traces'),
        hotel_directory: this.countTable('hotel_directory'),
      },
    };
  }
}
