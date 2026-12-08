import {
  BadRequestException,
  Body,
  Controller,
  Get,
  NotFoundException,
  Optional,
  Param,
  Post,
  Query,
  Res,
} from '@nestjs/common';
import { spawn } from 'child_process';
import { Response } from 'express';
import * as fs from 'fs';
import * as path from 'path';
import { FolderOpsService } from '../folder-ops/folder-ops.service';
import { ZipStreamerService } from '../folder-ops/zip-streamer.service';
import { ScraperService } from './scraper.service';
import { StartScrapeDto } from './scraper.types';

@Controller('api/scraper')
export class ScraperController {
  constructor(
    private readonly scraperService: ScraperService,
    @Optional() private readonly zipStreamer?: ZipStreamerService,
    @Optional() private readonly folderOps?: FolderOpsService,
  ) {}

  @Post('start')
  async start(@Body() body: StartScrapeDto) {
    return this.scraperService.startJob(body);
  }

  @Post('stop')
  async stop() {
    return this.scraperService.stopJob();
  }

  @Post('continue')
  async continueAfterVerification() {
    return this.scraperService.confirmVerificationDone();
  }

  @Get('status')
  getStatus() {
    return (
      this.scraperService.getCurrentJob() || {
        status: 'idle',
        step: 'Sẵn sàng',
        tabs: [],
        logs: [],
        totalImages: 0,
        downloadedImages: 0,
        failedImages: 0,
      }
    );
  }

  @Get('download-zip/:jobId')
  async downloadZip(
    @Param('jobId') jobId: string,
    @Query('tab') tabFolder: string | undefined,
    @Res() res: Response,
  ) {
    const job = this.scraperService.getJobById(jobId);
    if (!job || !job.outputPath) {
      throw new NotFoundException('Không tìm thấy dữ liệu tải xuống cho job này.');
    }

    const baseDir = path.resolve(job.outputPath);
    const rootResolved = path.resolve(this.scraperService.downloadsRoot);
    if (!baseDir.startsWith(rootResolved)) {
      throw new BadRequestException('Đường dẫn không hợp lệ.');
    }

    let sourceDir = baseDir;
    let zipInnerPrefix = job.hotelFolder;
    let downloadName = `${job.hotelFolder}.zip`;

    if (tabFolder) {
      const candidate = path.resolve(baseDir, tabFolder);
      if (!candidate.startsWith(baseDir + path.sep)) {
        throw new BadRequestException('Tên tab không hợp lệ.');
      }
      if (!fs.existsSync(candidate)) {
        throw new NotFoundException('Không tìm thấy thư mục tab yêu cầu.');
      }
      sourceDir = candidate;
      zipInnerPrefix = tabFolder;
      downloadName = `${job.hotelFolder} - ${tabFolder}.zip`;
    }

    if (!fs.existsSync(sourceDir)) {
      throw new NotFoundException('Thư mục lưu trữ không tồn tại.');
    }
    if (!this.zipStreamer) {
      throw new BadRequestException('Dịch vụ xuất .ZIP chưa sẵn sàng.');
    }

    return this.zipStreamer.streamDirectoryToResponse(res, sourceDir, {
      zipFileName: downloadName,
      zipInnerPrefix,
    });
  }

  @Post('apply-to-root')
  async applyToRoot(
    @Body()
    body: {
      jobId?: string;
      targetRootFolderPath: string;
      overwriteExisting?: boolean;
    },
  ) {
    if (!this.folderOps) {
      throw new BadRequestException('Dịch vụ thao tác thư mục chưa sẵn sàng.');
    }
    const job = body?.jobId
      ? this.scraperService.getJobById(body.jobId)
      : this.scraperService.getCurrentJob();
    if (!job || !job.outputPath || !fs.existsSync(job.outputPath)) {
      throw new NotFoundException(
        'Chưa có phiên tải Hotels.com hoàn tất để ghi vào thư mục gốc.',
      );
    }

    return this.folderOps.mergeSourceDirIntoRootInPlace(
      job.outputPath,
      body.targetRootFolderPath,
      {
        overwriteExisting: body?.overwriteExisting ?? false,
        toolName: 'Đồng bộ ảnh Hotels.com vào thư mục gốc',
      },
    );
  }

  @Post('open-folder')
  async openFolder(@Body() body: { jobId?: string }) {
    const job = body?.jobId
      ? this.scraperService.getJobById(body.jobId)
      : this.scraperService.getCurrentJob();

    const targetDir = job?.outputPath
      ? path.resolve(job.outputPath)
      : path.resolve(this.scraperService.downloadsRoot);

    const rootResolved = path.resolve(this.scraperService.downloadsRoot);
    if (!targetDir.startsWith(rootResolved)) {
      throw new BadRequestException('Đường dẫn thư mục không hợp lệ.');
    }

    if (!fs.existsSync(targetDir)) {
      fs.mkdirSync(targetDir, { recursive: true });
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
