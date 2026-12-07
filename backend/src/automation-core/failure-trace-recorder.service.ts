import { Injectable, Logger } from '@nestjs/common';
import * as fs from 'fs';
import * as path from 'path';
import { Page } from 'playwright-core';
import sharp from 'sharp';
import { AutomationTraceRow, SqliteService } from '../database/sqlite.service';

export interface FailureTraceItem {
  traceId: string;
  moduleName: string;
  targetUrl: string | null;
  errorMessage: string;
  screenshotUrl: string | null;
  domSnapshotPath: string | null;
  networkLogs: string[];
  createdAt: number;
}

@Injectable()
export class FailureTraceRecorderService {
  private readonly logger = new Logger(FailureTraceRecorderService.name);
  readonly tracesDir: string;

  constructor(private readonly sqlite: SqliteService) {
    this.tracesDir = path.join(this.sqlite.dataDir, 'traces');
    fs.mkdirSync(this.tracesDir, { recursive: true });
  }

  private sanitizeDomHtml(rawHtml: string): string {
    const withoutScripts = (rawHtml || '')
      .replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, '<!-- script stripped -->')
      .replace(
        /(password|token|authorization|cookie|secret|api[_-]?key)\s*[:=]\s*(['"`])[^'"`]{4,}\2/gi,
        '$1=$2[REDACTED]$2',
      );
    return withoutScripts.slice(0, 120_000);
  }

  private toItem(row: AutomationTraceRow): FailureTraceItem {
    let logs: string[] = [];
    if (row.networkLogJson) {
      try {
        const parsed = JSON.parse(row.networkLogJson);
        if (Array.isArray(parsed)) {
          logs = parsed.map((x) => String(x)).slice(-15);
        }
      } catch {
        logs = [];
      }
    }
    return {
      traceId: row.traceId,
      moduleName: row.moduleName,
      targetUrl: row.targetUrl,
      errorMessage: row.errorMessage,
      screenshotUrl: row.screenshotPath
        ? `/api/automation-core/traces/${encodeURIComponent(row.traceId)}/screenshot`
        : null,
      domSnapshotPath: row.domSnapshotPath,
      networkLogs: logs,
      createdAt: row.createdAt,
    };
  }

  private pruneAndRemoveDiskFiles(): void {
    const removed = this.sqlite.pruneOldTraces(10);
    for (const stale of removed) {
      if (stale.screenshotPath) {
        fs.promises.unlink(stale.screenshotPath).catch(() => undefined);
      }
      if (stale.domSnapshotPath) {
        fs.promises.unlink(stale.domSnapshotPath).catch(() => undefined);
      }
    }
  }

  async capturePageFailure(
    moduleName: string,
    page: Page | null | undefined,
    error: unknown,
    recentLogs: string[] = [],
  ): Promise<FailureTraceItem | null> {
    const traceId = `trace_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const errorMessage =
      error instanceof Error ? error.message : String(error || 'Unknown error');
    const targetUrl = page
      ? await Promise.resolve()
          .then(() => page.url())
          .catch(() => null)
      : null;

    let screenshotPath: string | null = null;
    let domSnapshotPath: string | null = null;

    try {
      if (page && !page.isClosed()) {
        const rawShot = await page
          .screenshot({ type: 'png', fullPage: false, timeout: 5000 })
          .catch(() => null);
        if (rawShot) {
          const outJpg = path.join(this.tracesDir, `${traceId}.jpg`);
          await sharp(rawShot)
            .resize(1280, 1280, { fit: 'inside', withoutEnlargement: true })
            .jpeg({ quality: 70, mozjpeg: true })
            .toFile(outJpg);
          screenshotPath = outJpg;
        }

        const rawHtml = await page
          .content()
          .catch(() => '<html><body><!-- unavailable --></body></html>');
        const outDom = path.join(this.tracesDir, `${traceId}.dom.html`);
        await fs.promises.writeFile(
          outDom,
          this.sanitizeDomHtml(rawHtml),
          'utf8',
        );
        domSnapshotPath = outDom;
      }

      const row: AutomationTraceRow = {
        traceId,
        moduleName,
        targetUrl,
        errorMessage: errorMessage.slice(0, 1000),
        screenshotPath,
        domSnapshotPath,
        networkLogJson: JSON.stringify(recentLogs.slice(-15)),
        createdAt: Date.now(),
      };
      this.sqlite.insertTrace(row);
      this.pruneAndRemoveDiskFiles();
      return this.toItem(row);
    } catch (recErr) {
      this.logger.warn(
        `Failed to record trace for ${moduleName}: ${
          recErr instanceof Error ? recErr.message : String(recErr)
        }`,
      );
      return null;
    }
  }

  async recordSyntheticTrace(params: {
    moduleName: string;
    targetUrl?: string;
    errorMessage: string;
    domSnippet?: string;
    networkLogs?: string[];
  }): Promise<FailureTraceItem> {
    const traceId = `trace_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const outJpg = path.join(this.tracesDir, `${traceId}.jpg`);
    const outDom = path.join(this.tracesDir, `${traceId}.dom.html`);

    await sharp({
      create: {
        width: 320,
        height: 180,
        channels: 3,
        background: { r: 248, g: 250, b: 252 },
      },
    })
      .jpeg({ quality: 72 })
      .toFile(outJpg);

    const domContent = this.sanitizeDomHtml(
      params.domSnippet ||
        `<html><body><h3>Trace ${traceId}</h3><p>${params.errorMessage}</p></body></html>`,
    );
    await fs.promises.writeFile(outDom, domContent, 'utf8');

    const row: AutomationTraceRow = {
      traceId,
      moduleName: params.moduleName,
      targetUrl: params.targetUrl ?? null,
      errorMessage: params.errorMessage.slice(0, 1000),
      screenshotPath: outJpg,
      domSnapshotPath: outDom,
      networkLogJson: JSON.stringify((params.networkLogs || []).slice(-15)),
      createdAt: Date.now(),
    };
    this.sqlite.insertTrace(row);
    this.pruneAndRemoveDiskFiles();
    return this.toItem(row);
  }

  listTraces(limit = 50): FailureTraceItem[] {
    return this.sqlite.listTraces(limit).map((r) => this.toItem(r));
  }

  getTrace(traceId: string): FailureTraceItem | null {
    const row = this.sqlite.getTrace(traceId);
    return row ? this.toItem(row) : null;
  }

  resolveTraceScreenshotPath(traceId: string): string | null {
    const row = this.sqlite.getTrace(traceId);
    if (!row?.screenshotPath) return null;
    const resolved = path.resolve(row.screenshotPath);
    const rootResolved = path.resolve(this.tracesDir);
    if (!resolved.startsWith(rootResolved + path.sep)) {
      return null;
    }
    if (!fs.existsSync(resolved)) return null;
    return resolved;
  }
}
