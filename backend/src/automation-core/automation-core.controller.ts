import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  NotFoundException,
  Optional,
  Param,
  Post,
  Query,
  Res,
} from '@nestjs/common';
import { Response } from 'express';
import * as fs from 'fs';
import { AiHubService } from '../ai-hub/ai-hub.service';
import { Chrome9222ManagerService } from '../common/chrome-9222-manager.service';
import { SqliteService } from '../database/sqlite.service';
import { OvernightModeService } from '../overnight-mode/overnight-mode.service';
import { AsyncJobService } from '../queue/async-job.service';
import { ImageWorkerPoolService } from '../workers/image-worker-pool.service';
import { FailureTraceRecorderService } from './failure-trace-recorder.service';

@Controller('api/automation-core')
export class AutomationCoreController {
  constructor(
    private readonly traceRecorder: FailureTraceRecorderService,
    @Optional() private readonly sqlite?: SqliteService,
    @Optional() private readonly asyncJob?: AsyncJobService,
    @Optional() private readonly aiHub?: AiHubService,
    @Optional() private readonly overnightMode?: OvernightModeService,
    @Optional() private readonly chrome9222?: Chrome9222ManagerService,
    @Optional() private readonly workerPool?: ImageWorkerPoolService,
  ) {}

  @Get('traces')
  listTraces(@Query('limit') limitRaw?: string) {
    const limit = Math.max(1, Math.min(100, Number(limitRaw) || 50));
    return {
      ok: true,
      traces: this.traceRecorder.listTraces(limit),
    };
  }

  @Get('traces/:id/screenshot')
  getTraceScreenshot(@Param('id') id: string, @Res() res: Response) {
    const jpgPath = this.traceRecorder.resolveTraceScreenshotPath(id);
    if (!jpgPath) {
      throw new NotFoundException(`Screenshot not found for trace ${id}`);
    }
    res.setHeader('Content-Type', 'image/jpeg');
    res.setHeader('Cache-Control', 'no-cache');
    return res.sendFile(jpgPath);
  }

  @Post('traces/test')
  async createVerificationTrace(
    @Body()
    body?: {
      moduleName?: string;
      targetUrl?: string;
      errorMessage?: string;
      domSnippet?: string;
      networkLogs?: string[];
    },
  ) {
    const item = await this.traceRecorder.recordSyntheticTrace({
      moduleName: body?.moduleName || 'verify_probe',
      targetUrl: body?.targetUrl || 'http://127.0.0.1:3001/health',
      errorMessage:
        body?.errorMessage || 'Synthetic verification trace snapshot',
      domSnippet: body?.domSnippet,
      networkLogs: body?.networkLogs || [
        'GET /api/automation-core/traces -> synthetic test',
      ],
    });
    return {
      ok: true,
      trace: item,
    };
  }

  @Delete('traces/:id')
  deleteTrace(@Param('id') id: string) {
    const row = this.sqlite?.getTrace(id);
    if (!row) {
      throw new NotFoundException(`Trace ${id} not found`);
    }
    if (row.screenshotPath) {
      fs.promises.unlink(row.screenshotPath).catch(() => undefined);
    }
    if (row.domSnapshotPath) {
      fs.promises.unlink(row.domSnapshotPath).catch(() => undefined);
    }
    this.sqlite?.pruneOldTraces(50);
    // Explicit delete for test trace cleanup
    if (this.sqlite) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const dbAny = (this.sqlite as any).db;
      if (dbAny && typeof dbAny.prepare === 'function') {
        dbAny
          .prepare('DELETE FROM automation_traces WHERE trace_id = ?')
          .run(id);
      }
    }
    return { ok: true, deletedId: id };
  }

  @Post('remote-auth/verify')
  verifyPin(@Body() body?: { pin?: string }) {
    const requiredPin = (process.env.REMOTE_ACCESS_PIN || '').trim();
    if (!requiredPin) {
      return {
        ok: true,
        pinRequired: false,
        verified: true,
      };
    }
    const provided = (body?.pin || '').trim();
    if (!provided || provided !== requiredPin) {
      throw new BadRequestException('Incorrect REMOTE_ACCESS_PIN');
    }
    return {
      ok: true,
      pinRequired: true,
      verified: true,
    };
  }

  @Get('remote-overview')
  async getRemoteOverview() {
    const mem = process.memoryUsage();
    const dbStats = this.sqlite ? this.sqlite.getStats() : null;
    const workerStats = this.workerPool ? this.workerPool.getPoolStats() : null;
    const jobs = this.asyncJob ? this.asyncJob.listLatestJobs(20) : [];
    const aiTelemetry = this.aiHub ? this.aiHub.getTelemetry('all') : null;
    const aiStatus = this.aiHub ? this.aiHub.getStatus() : null;
    const overnightSettings = this.overnightMode
      ? this.overnightMode.getSettings()
      : null;
    const overnightActiveJobs = this.overnightMode
      ? this.overnightMode.getActiveJobs()
      : [];
    const traces = this.traceRecorder.listTraces(12);

    let chromeStatus: {
      connected: boolean;
      visible: boolean;
      port: number;
      tabsCount: number;
      message: string;
    } = {
      connected: false,
      visible: false,
      port: 9222,
      tabsCount: 0,
      message: 'Chrome probe skipped',
    };

    if (this.chrome9222) {
      try {
        const probe = await Promise.race([
          this.chrome9222.getStatus('http://127.0.0.1:9222'),
          new Promise<null>((resolve) => setTimeout(() => resolve(null), 1200)),
        ]);
        if (probe) {
          chromeStatus = {
            connected: probe.connected,
            visible: probe.visible,
            port: probe.port,
            tabsCount: probe.tabsCount,
            message: probe.message,
          };
        } else {
          chromeStatus.message = 'Chrome probe timed out (>1200ms)';
        }
      } catch {
        chromeStatus.message = 'Chrome probe failed';
      }
    }

    return {
      ok: true,
      timestamp: Date.now(),
      pinRequired: Boolean((process.env.REMOTE_ACCESS_PIN || '').trim()),
      process: {
        uptimeSec: Math.round(process.uptime()),
        rssMb: Math.round(mem.rss / (1024 * 1024)),
        heapUsedMb: Math.round(mem.heapUsed / (1024 * 1024)),
        pid: process.pid,
      },
      database: dbStats,
      workerPool: workerStats,
      aiHub: aiStatus
        ? {
            masterEnabled: aiStatus.masterEnabled,
            telemetry: aiTelemetry,
          }
        : null,
      overnightMode: {
        enabled: Boolean(overnightSettings?.overnightModeEnabled),
        keepAwakeEnabled: Boolean(overnightSettings?.jigglerEnabled),
        activeJobs: overnightActiveJobs,
      },
      chrome9222: chromeStatus,
      asyncJobs: jobs,
      recentTraces: traces,
    };
  }
}
