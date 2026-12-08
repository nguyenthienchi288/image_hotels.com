import {
  BadRequestException,
  Body,
  Controller,
  Get,
  NotFoundException,
  Optional,
  Param,
  Post,
  Res,
} from '@nestjs/common';
import { spawn } from 'child_process';
import { Response } from 'express';
import * as fs from 'fs';
import * as path from 'path';
import { FolderOpsService } from '../folder-ops/folder-ops.service';
import { ZipStreamerService } from '../folder-ops/zip-streamer.service';
import { YanoljaService } from './yanolja.service';
import { StartYanoljaDto } from './yanolja.types';

@Controller('api/yanolja')
export class YanoljaController {
  constructor(
    private readonly yanoljaService: YanoljaService,
    @Optional() private readonly zipStreamer?: ZipStreamerService,
    @Optional() private readonly folderOps?: FolderOpsService,
  ) {}

  @Post('start')
  async start(@Body() body: StartYanoljaDto) {
    return this.yanoljaService.startJob(body);
  }

  @Post('pause')
  pause() {
    return this.yanoljaService.pauseJob();
  }

  @Post('resume')
  resume() {
    return this.yanoljaService.resumeJob();
  }

  @Post('stop')
  async stop() {
    return this.yanoljaService.stopJob();
  }

  @Post('continue')
  continueAfterVerification() {
    return this.yanoljaService.confirmVerificationDone();
  }

  @Get('status')
  getStatus() {
    return (
      this.yanoljaService.getCurrentJob() || {
        jobId: '',
        url: '',
        status: 'idle',
        step: 'Sẵn sàng',
        hotelName: '',
        hotelFolder: '',
        outputPath: '',
        groups: [],
        totalImages: 0,
        downloadedImages: 0,
        failedImages: 0,
        totalBytes: 0,
        logs: [],
        startedAt: 0,
      }
    );
  }

  @Get('download-zip/:jobId')
  async downloadZip(@Param('jobId') jobId: string, @Res() res: Response) {
    const job = this.yanoljaService.getJobById(jobId);
    if (!job || !job.outputPath) {
      throw new NotFoundException('Không tìm thấy dữ liệu tải xuống cho job này.');
    }

    const baseDir = path.resolve(job.outputPath);
    const rootResolved = path.resolve(this.yanoljaService.downloadsRoot);
    if (!baseDir.startsWith(rootResolved + path.sep)) {
      throw new BadRequestException('Đường dẫn không hợp lệ.');
    }
    if (!fs.existsSync(baseDir)) {
      throw new NotFoundException('Thư mục lưu trữ không tồn tại.');
    }
    if (!this.zipStreamer) {
      throw new BadRequestException('Dịch vụ xuất .ZIP chưa sẵn sàng.');
    }

    return this.zipStreamer.streamDirectoryToResponse(res, baseDir, {
      zipFileName: `${job.hotelFolder}.zip`,
      zipInnerPrefix: job.hotelFolder,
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
      ? this.yanoljaService.getJobById(body.jobId)
      : this.yanoljaService.getCurrentJob();
    if (!job || !job.outputPath || !fs.existsSync(job.outputPath)) {
      throw new NotFoundException(
        'Chưa có phiên tải NOL Yanolja hoàn tất để ghi vào thư mục gốc.',
      );
    }

    return this.folderOps.mergeSourceDirIntoRootInPlace(
      job.outputPath,
      body.targetRootFolderPath,
      {
        overwriteExisting: body?.overwriteExisting ?? false,
        toolName: 'Đồng bộ ảnh NOL Yanolja vào thư mục gốc',
      },
    );
  }

  @Post('open-folder')
  openFolder(@Body() body: { jobId?: string }) {
    const job = body?.jobId
      ? this.yanoljaService.getJobById(body.jobId)
      : this.yanoljaService.getCurrentJob();

    const targetDir = job?.outputPath
      ? path.resolve(job.outputPath)
      : path.resolve(this.yanoljaService.downloadsRoot);

    const rootResolved = path.resolve(this.yanoljaService.downloadsRoot);
    if (
      targetDir !== rootResolved &&
      !targetDir.startsWith(rootResolved + path.sep)
    ) {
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
