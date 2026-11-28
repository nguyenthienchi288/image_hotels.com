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
import { NaverMapService } from './naver-map.service';
import { StartNaverMapDto } from './naver-map.types';

@Controller('api/naver-map')
export class NaverMapController {
  constructor(private readonly naverMapService: NaverMapService) {}

  @Get('cdp-status')
  checkCdpStatus(@Query('cdpUrl') cdpUrl?: string) {
    return this.naverMapService.checkCdpStatus(cdpUrl);
  }

  @Post('open-chrome')
  openChrome(@Body() body?: { cdpUrl?: string }) {
    return this.naverMapService.openNaverMapOnChrome(body?.cdpUrl);
  }

  @Get('status')
  getStatus() {
    return this.naverMapService.getSyncPayload();
  }

  @Post('start')
  start(@Body() body: StartNaverMapDto) {
    return this.naverMapService.startJob(body);
  }

  @Post('stop')
  stop() {
    return this.naverMapService.stopJob();
  }

  @Post('delete-photo')
  deletePhoto(
    @Body() body: { jobId?: string; placeId: string; photoId: string },
  ) {
    return this.naverMapService.deletePhoto(body);
  }

  @Post('open-folder')
  openFolder(@Body() body?: { jobId?: string }) {
    const job = this.naverMapService.getJobById(body?.jobId);
    const targetDir = job?.outputPath
      ? path.resolve(job.outputPath)
      : path.resolve(this.naverMapService.naverOutputRoot);

    const rootResolved = path.resolve(this.naverMapService.downloadsRoot);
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

  @Get('download-zip/:jobId')
  async downloadZip(@Param('jobId') jobId: string, @Res() res: Response) {
    const job = this.naverMapService.getJobById(jobId);
    if (!job || !job.outputPath) {
      throw new NotFoundException('Không tìm thấy dữ liệu tải xuống cho phiên quét này.');
    }

    const baseDir = path.resolve(job.outputPath);
    const rootResolved = path.resolve(this.naverMapService.downloadsRoot);
    if (!baseDir.startsWith(rootResolved + path.sep)) {
      throw new BadRequestException('Đường dẫn không hợp lệ.');
    }
    if (!fs.existsSync(baseDir)) {
      throw new NotFoundException('Thư mục lưu trữ không tồn tại.');
    }

    const folderLabel = path.basename(baseDir) || 'naver_map_nearby';
    const downloadName = `${folderLabel}.zip`;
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
    archive.directory(baseDir, folderLabel);
    await archive.finalize();
  }
}
