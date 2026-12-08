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
import { StayBatchService } from './stay-batch.service';
import { StartStayBatchDto } from './stay-batch.types';

@Controller('api/stay-batch')
export class StayBatchController {
  constructor(
    private readonly stayBatchService: StayBatchService,
    @Optional() private readonly zipStreamer?: ZipStreamerService,
    @Optional() private readonly folderOps?: FolderOpsService,
  ) {}

  @Post('start')
  start(@Body() body: StartStayBatchDto) {
    return this.stayBatchService.startBatch(body);
  }

  @Post('stop')
  stop() {
    return this.stayBatchService.stopBatch();
  }

  @Post('continue')
  continueAfterVerification() {
    return this.stayBatchService.confirmVerificationDone();
  }

  @Get('status')
  getStatus() {
    return (
      this.stayBatchService.getCurrentBatch() || {
        batchId: '',
        status: 'idle',
        step: 'Sẵn sàng tải đa link hỗn hợp',
        rootFolder: '',
        outputPath: '',
        currentLinkIndex: 0,
        totalLinks: 0,
        completedLinks: 0,
        failedLinks: 0,
        totalImages: 0,
        downloadedImages: 0,
        failedImages: 0,
        skippedDuplicates: 0,
        links: [],
        folders: [],
        logs: [],
        startedAt: 0,
      }
    );
  }

  @Post('open-folder')
  openFolder(@Body() body?: { batchId?: string }) {
    const batch = body?.batchId
      ? this.stayBatchService.getBatchById(body.batchId)
      : this.stayBatchService.getCurrentBatch();

    const targetDir = batch?.outputPath
      ? path.resolve(batch.outputPath)
      : path.resolve(this.stayBatchService.downloadsRoot);

    const rootResolved = path.resolve(this.stayBatchService.downloadsRoot);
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

  @Get('download-zip/:batchId')
  async downloadZip(
    @Param('batchId') batchId: string,
    @Query('folder') folder: string | undefined,
    @Res() res: Response,
  ) {
    const batch = this.stayBatchService.getBatchById(batchId);
    if (!batch || !batch.outputPath) {
      throw new NotFoundException(
        'Không tìm thấy dữ liệu tải xuống cho phiên batch này.',
      );
    }

    const baseDir = path.resolve(batch.outputPath);
    const rootResolved = path.resolve(this.stayBatchService.downloadsRoot);
    if (!baseDir.startsWith(rootResolved + path.sep)) {
      throw new BadRequestException('Đường dẫn không hợp lệ.');
    }

    let sourceDir = baseDir;
    let zipInnerPrefix = batch.rootFolder || 'Merged_Stay';
    let downloadName = `${zipInnerPrefix}.zip`;

    if (folder) {
      const candidate = path.resolve(baseDir, folder);
      if (!candidate.startsWith(baseDir + path.sep)) {
        throw new BadRequestException('Tên thư mục phân loại không hợp lệ.');
      }
      if (!fs.existsSync(candidate)) {
        throw new NotFoundException('Không tìm thấy thư mục con yêu cầu.');
      }
      sourceDir = candidate;
      zipInnerPrefix = folder;
      downloadName = `${batch.rootFolder || 'Merged_Stay'} - ${folder}.zip`;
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
      batchId?: string;
      targetRootFolderPath: string;
      overwriteExisting?: boolean;
    },
  ) {
    if (!this.folderOps) {
      throw new BadRequestException('Dịch vụ thao tác thư mục chưa sẵn sàng.');
    }
    const batch = body?.batchId
      ? this.stayBatchService.getBatchById(body.batchId)
      : this.stayBatchService.getCurrentBatch();
    if (!batch || !batch.outputPath || !fs.existsSync(batch.outputPath)) {
      throw new NotFoundException(
        'Chưa có phiên tải gộp đa link hoàn tất để ghi vào thư mục gốc.',
      );
    }

    return this.folderOps.mergeSourceDirIntoRootInPlace(
      batch.outputPath,
      body.targetRootFolderPath,
      {
        overwriteExisting: body?.overwriteExisting ?? false,
        toolName: 'Đồng bộ ảnh Tải gộp đa link vào thư mục gốc',
      },
    );
  }
}
