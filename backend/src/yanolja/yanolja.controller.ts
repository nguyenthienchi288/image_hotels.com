import {
  BadRequestException,
  Controller,
  Get,
  NotFoundException,
  Param,
  Post,
  Res,
  Body,
} from '@nestjs/common';
import archiver from 'archiver';
import { spawn } from 'child_process';
import { Response } from 'express';
import * as fs from 'fs';
import * as path from 'path';
import { YanoljaService } from './yanolja.service';
import { StartYanoljaDto } from './yanolja.types';

@Controller('api/yanolja')
export class YanoljaController {
  constructor(private readonly yanoljaService: YanoljaService) {}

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

    const downloadName = `${job.hotelFolder}.zip`;
    const asciiFallback = downloadName.replace(/[^\x20-\x7E]/g, '_');
    const encodedUtf8 = encodeURIComponent(downloadName);

    res.setHeader('Content-Type', 'application/zip');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encodedUtf8}`,
    );

    const archive = archiver('zip', { zlib: { level: 6 } });
    archive.on('error', (err) => {
      if (!res.headersSent) {
        res.status(500).json({ message: err.message });
      } else {
        res.end();
      }
    });

    archive.pipe(res);
    archive.directory(baseDir, job.hotelFolder);
    await archive.finalize();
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
