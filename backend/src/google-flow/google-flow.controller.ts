import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  Optional,
  Post,
  Query,
  Res,
} from '@nestjs/common';
import { Response } from 'express';
import * as fs from 'fs';
import * as path from 'path';
import { FolderOpsService } from '../folder-ops/folder-ops.service';
import { FolderOutputMode } from '../folder-ops/folder-ops.types';
import { ZipStreamerService } from '../folder-ops/zip-streamer.service';
import { GoogleFlowService } from './google-flow.service';
import {
  FlowTask1Config,
  FlowTask2Config,
  ReplyResolutionFallbackPayload,
  Task2DownloadMode,
} from './google-flow.types';
import { MultiFolderUltraService } from './multi-folder-ultra.service';
import { NanoBananaApiService } from './nano-banana-api.service';

@Controller('api/google-flow')
export class GoogleFlowController {
  constructor(
    private readonly googleFlowService: GoogleFlowService,
    @Optional() private readonly multiStation?: MultiFolderUltraService,
    @Optional() private readonly nanoBanana?: NanoBananaApiService,
    @Optional() private readonly folderOps?: FolderOpsService,
    @Optional() private readonly zipStreamer?: ZipStreamerService,
  ) {}

  @Get('status')
  getStatus() {
    return this.googleFlowService.getState();
  }

  @Get('cdp-status')
  async getCdpStatus(
    @Query('cdpUrl') cdpUrl?: string,
    @Query('targetTabId') targetTabId?: string,
  ) {
    return this.googleFlowService.checkCdpStatus(cdpUrl, targetTabId);
  }

  @Post('launch-chrome')
  @HttpCode(200)
  async launchChrome(
    @Body() body: { cdpUrl?: string; targetUrl?: string; forceRestart?: boolean },
  ) {
    return this.googleFlowService.launchWorkingChrome(
      body?.cdpUrl,
      body?.targetUrl,
      Boolean(body?.forceRestart),
    );
  }

  @Post('logs/clear')
  clearLogs() {
    return this.googleFlowService.clearLogs();
  }

  @Post('task1/start')
  async startTask1(@Body() body: FlowTask1Config) {
    return this.googleFlowService.startTask1(body);
  }

  @Post('task1/pause')
  pauseTask1() {
    return this.googleFlowService.pauseTask1();
  }

  @Post('task1/resume')
  resumeTask1() {
    return this.googleFlowService.resumeTask1();
  }

  @Post('task1/stop')
  stopTask1() {
    return this.googleFlowService.stopTask1();
  }

  @Post('task2/start')
  async startTask2(@Body() body: FlowTask2Config) {
    return this.googleFlowService.startTask2(body);
  }

  @Post('task2/pause')
  pauseTask2() {
    return this.googleFlowService.pauseTask2();
  }

  @Post('task2/resume')
  resumeTask2() {
    return this.googleFlowService.resumeTask2();
  }

  @Post('task2/stop')
  stopTask2() {
    return this.googleFlowService.stopTask2();
  }

  @Post('task2/set-mode')
  setTask2Mode(@Body() body: { mode: Task2DownloadMode }) {
    return this.googleFlowService.setTask2DownloadMode(body?.mode);
  }

  @Post('task2/reply-resolution-fallback')
  replyResolutionFallback(@Body() body: ReplyResolutionFallbackPayload) {
    return this.googleFlowService.replyResolutionFallback(body);
  }

  @Get('fallback-records')
  getFallbackRecords() {
    return this.googleFlowService.getFallbackRecords();
  }

  @Post('fallback-records/clear')
  clearFallbackRecords() {
    return this.googleFlowService.clearFallbackRecords();
  }

  @Get('pending-chrome-downloads-count')
  getPendingChromeDownloadsCount() {
    return this.googleFlowService.getPendingChromeDownloadsCount();
  }

  @Post('harvest-chrome-downloads')
  @HttpCode(200)
  harvestChromeDownloads(
    @Body()
    body: {
      targetRootFolderPath?: string;
      moveFiles?: boolean;
      sourceDirs?: string[];
      outputDir?: string;
    },
  ) {
    return this.googleFlowService.harvestChromeDownloads(body || {});
  }

  @Post('open-url')
  async openUrl(
    @Body() body: { cdpUrl?: string; targetTabId?: string; editUrl: string },
  ) {
    return this.googleFlowService.openEditUrlInWorkingChrome(body);
  }

  @Post('task2/retry-1k-upgrade')
  async retry1KUpgrade(
    @Body()
    body: {
      cdpUrl: string;
      targetTabId?: string;
      saveDirectory?: string;
      delayMs?: number;
      refreshOnUpscaleErrorCount?: number;
    },
  ) {
    return this.googleFlowService.startRetry1KUpgrade(body);
  }

  @Post('dual-output')
  async dualOutput(
    @Body()
    body: {
      mode: FolderOutputMode;
      sourceDir?: string;
      targetRootFolderPath?: string;
      verify2k?: boolean;
      require16x9?: boolean;
      zipFileName?: string;
    },
    @Res() res: Response,
  ) {
    if (!this.folderOps || !this.zipStreamer) {
      throw new BadRequestException('Dịch vụ thao tác thư mục chưa sẵn sàng.');
    }

    const candidates = [
      body?.sourceDir,
      this.googleFlowService.getLatestFlowOutputDir(),
      this.multiStation?.getState()?.outputRootDir,
      this.nanoBanana?.getState()?.outputRootDir,
      body?.targetRootFolderPath,
    ]
      .map((s) => (s || '').trim())
      .filter((s) => Boolean(s) && fs.existsSync(s));

    const sourceDir = candidates[0];
    if (!sourceDir) {
      throw new BadRequestException(
        'Chưa có thư mục ảnh đầu ra từ Google Flow để xuất hoặc cập nhật.',
      );
    }

    if (body?.mode === 'zip') {
      const zipName =
        body?.zipFileName || `${path.basename(sourceDir)}_2K_Flow.zip`;
      return this.zipStreamer.streamDirectoryToResponse(res, sourceDir, {
        zipFileName: zipName,
      });
    }

    const targetRoot = (
      body?.targetRootFolderPath ||
      this.multiStation?.getState()?.rootDirPath ||
      this.nanoBanana?.getState()?.rootDirPath ||
      ''
    ).trim();
    if (!targetRoot) {
      throw new BadRequestException(
        'Chưa chọn đường dẫn thư mục gốc trên máy để cập nhật ảnh 2K.',
      );
    }

    const resolvedSource = this.folderOps.resolveExistingDir(sourceDir);
    const resolvedTarget = this.folderOps.resolveExistingDir(targetRoot);

    if (resolvedSource.toLowerCase() === resolvedTarget.toLowerCase()) {
      const result = await this.folderOps.convertFolderToJpgInPlace(
        resolvedTarget,
        {
          quality: 94,
          keepNonImageFiles: true,
          toolName: 'Cập nhật ảnh 2K Google Flow trực tiếp',
        },
      );
      return res.json(result);
    }

    const result = await this.folderOps.mergeSourceDirIntoRootInPlace(
      resolvedSource,
      resolvedTarget,
      {
        overwriteExisting: true,
        convertSourceToJpg: true,
        quality: 94,
        verifyMinWidth: body?.verify2k ? 1920 : undefined,
        requireHorizontal16x9: Boolean(body?.require16x9),
        toolName: 'Ghi cập nhật ảnh 2K Google Flow vào thư mục gốc',
      },
    );
    return res.json(result);
  }
}
