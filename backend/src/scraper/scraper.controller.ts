import {
  BadRequestException,
  Body,
  Controller,
  Get,
  NotFoundException,
  Param,
  Post,
  Query,
  Res,
} from '@nestjs/common';
import archiver from 'archiver';
import { spawn } from 'child_process';
import { Response } from 'express';
import * as fs from 'fs';
import * as path from 'path';
import { ScraperService } from './scraper.service';
import { StartScrapeDto } from './scraper.types';

@Controller('api/scraper')
export class ScraperController {
  constructor(private readonly scraperService: ScraperService) {}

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
    archive.directory(sourceDir, zipInnerPrefix);
    await archive.finalize();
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
