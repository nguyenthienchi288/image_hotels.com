import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Query,
  Req,
  Res,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { spawn } from 'child_process';
import { Request, Response } from 'express';
import * as fs from 'fs';
import * as path from 'path';
import sharp from 'sharp';
import { Optional } from '@nestjs/common';
import { ImageWorkerPoolService } from '../workers/image-worker-pool.service';
import { FolderTranslatorService } from './folder-translator.service';
import { GeminiClientService } from './gemini-client.service';
import {
  CleanDuplicatesDiskRequest,
  ImageDeduplicatorService,
  ScanDuplicatesRequest,
} from './image-deduplicator.service';
import {
  ApplyRenameLocalRequest,
  ImageToolsService,
} from './image-tools.service';
import { SceneClassifierService } from './scene-classifier.service';
import {
  SceneClassifyApplyRequest,
  SceneClassifyScanRequest,
} from './scene-classifier.types';
import {
  StorageCleanupTarget,
  StorageMaintenanceService,
} from './storage-maintenance.service';

@Controller('api/image-tools')
export class ImageToolsController {
  constructor(
    private readonly imageToolsService: ImageToolsService,
    private readonly folderTranslatorService: FolderTranslatorService,
    private readonly imageDeduplicatorService: ImageDeduplicatorService,
    private readonly sceneClassifierService: SceneClassifierService,
    private readonly geminiClientService: GeminiClientService,
    private readonly storageMaintenanceService: StorageMaintenanceService,
    @Optional() private readonly workerPool?: ImageWorkerPoolService,
  ) {}

  @Post('convert-to-jpg')
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: 50 * 1024 * 1024 },
    }),
  )
  async convertToJpg(
    @UploadedFile() file: Express.Multer.File,
    @Body('quality') qualityRaw: string | undefined,
    @Res() res: Response,
  ) {
    if (!file || !file.buffer) {
      throw new BadRequestException('Thiếu file ảnh tải lên.');
    }
    const quality = qualityRaw ? Number(qualityRaw) : 90;
    const jpgBuffer = await this.imageToolsService.convertBufferToJpg(
      file.buffer,
      Number.isFinite(quality) ? quality : 90,
    );

    res.setHeader('Content-Type', 'image/jpeg');
    res.setHeader('Content-Length', String(jpgBuffer.length));
    res.send(jpgBuffer);
  }

  @Get('downloads-folders')
  async listDownloadsFolders() {
    return this.imageToolsService.listDownloadedHotels();
  }

  @Get('hotel-files')
  async getHotelFiles(@Query('hotelFolder') hotelFolder: string) {
    return this.imageToolsService.listHotelFiles(hotelFolder);
  }

  @Get('local-folder-files')
  async getLocalFolderFiles(@Query('folderPath') folderPath: string) {
    return this.imageToolsService.listLocalFolderFiles(folderPath);
  }

  @Get('local-preview')
  async previewLocalFile(
    @Query('filePath') filePath: string,
    @Res() res: Response,
  ) {
    const resolved = this.imageToolsService.resolveLocalPreviewFile(filePath);
    res.sendFile(resolved);
  }

  @Post('translate-folders')
  async translateFolders(
    @Body() body: { folderNames: string[]; stripTrailingCount?: boolean },
  ) {
    if (!Array.isArray(body?.folderNames)) {
      throw new BadRequestException('Danh sách folderNames phải là mảng.');
    }
    return this.folderTranslatorService.translateFolders(
      body.folderNames,
      body.stripTrailingCount ?? true,
    );
  }

  @Post('apply-rename-local')
  async applyRenameLocal(@Body() body: ApplyRenameLocalRequest) {
    return this.imageToolsService.applyRenameLocal(body);
  }

  @Post('scan-duplicates')
  async scanDuplicates(@Body() body: ScanDuplicatesRequest) {
    return this.imageDeduplicatorService.scanDuplicates(body || {});
  }

  @Post('clean-duplicates-disk')
  async cleanDuplicatesDisk(@Body() body: CleanDuplicatesDiskRequest) {
    return this.imageDeduplicatorService.cleanDuplicatesOnDisk(body);
  }

  @Get('thumb')
  async serveLightThumbnail(
    @Query('path') imgPath: string | undefined,
    @Query('url') downloadsUrl: string | undefined,
    @Query('w') widthRaw: string | undefined,
    @Res() res: Response,
  ) {
    const cleanUrl = (downloadsUrl || '').trim();
    const resolved = cleanUrl
      ? this.imageToolsService.resolveDownloadsRelativeFile(cleanUrl)
      : this.imageToolsService.resolveLocalPreviewFile(imgPath || '');

    res.setHeader('Cache-Control', 'public, max-age=3600');
    const parsedW = widthRaw ? Number(widthRaw) : 280;
    const safeW =
      Number.isFinite(parsedW) && parsedW > 0
        ? Math.min(800, Math.max(80, Math.round(parsedW)))
        : 280;

    try {
      let thumbBuffer: Buffer | null = null;
      if (this.workerPool?.isWorkerScriptAvailable()) {
        try {
          const workerRes = await this.workerPool.generateThumbnail(
            { filePath: resolved, width: safeW, quality: 72 },
            'high',
          );
          thumbBuffer = Buffer.from(workerRes.jpegBase64, 'base64');
        } catch {
          thumbBuffer = null;
        }
      }
      if (!thumbBuffer) {
        thumbBuffer = await sharp(resolved)
          .rotate()
          .resize(safeW, safeW, { fit: 'inside', withoutEnlargement: true })
          .jpeg({ quality: 72 })
          .toBuffer();
      }
      res.setHeader('Content-Type', 'image/jpeg');
      res.setHeader('Content-Length', String(thumbBuffer.length));
      return res.send(thumbBuffer);
    } catch {
      return res.sendFile(resolved);
    }
  }

  @Get('storage-stats')
  async getStorageStats() {
    return this.storageMaintenanceService.getStorageStats();
  }

  @Post('storage-cleanup')
  async runStorageCleanup(
    @Body() body?: { targets?: StorageCleanupTarget[] },
  ) {
    return this.storageMaintenanceService.cleanupStorage(body?.targets);
  }

  @Post('storage-ultra-slim')
  async runUltraSlimCleanup() {
    return this.storageMaintenanceService.runUltraSlimCleanup();
  }

  @Get('workspace-output')
  async getWorkspaceOutput() {
    return this.storageMaintenanceService.getWorkspaceOutputStatus();
  }

  @Patch('workspace-output')
  async updateWorkspaceOutput(
    @Body() body: { workspaceOutputDir?: string | null },
  ) {
    try {
      return this.storageMaintenanceService.updateWorkspaceOutputDir(
        body?.workspaceOutputDir ?? null,
      );
    } catch (err) {
      throw new BadRequestException(
        err instanceof Error
          ? err.message
          : 'Không cập nhật được đường dẫn thư mục tải ảnh.',
      );
    }
  }

  @Post('workspace-output/migrate')
  async migrateDownloadsToExternal(
    @Body() body?: { targetDir?: string },
  ) {
    try {
      return await this.storageMaintenanceService.migrateDownloadsToExternalDir(
        body?.targetDir,
      );
    } catch (err) {
      throw new BadRequestException(
        err instanceof Error
          ? err.message
          : 'Không di chuyển được thư mục downloads.',
      );
    }
  }

  @Post('workspace-output/clean-downloads')
  async cleanDownloadsExplicit(@Body() body?: { confirm?: boolean }) {
    if (body?.confirm !== true) {
      throw new BadRequestException(
        'Yêu cầu xác nhận confirm: true trước khi xóa ảnh trong thư mục downloads.',
      );
    }
    return this.storageMaintenanceService.cleanDownloadsFolderExplicit();
  }

  @Get('preview')
  async previewThumbnail(
    @Query('path') imgPath: string,
    @Query('w') widthRaw: string | undefined,
    @Query('full') fullRaw: string | undefined,
    @Res() res: Response,
  ) {
    const resolved = this.imageToolsService.resolveLocalPreviewFile(imgPath);
    res.setHeader('Cache-Control', 'public, max-age=3600');

    const width = widthRaw ? Number(widthRaw) : 0;
    if (fullRaw === '1' || !Number.isFinite(width) || width <= 0) {
      return res.sendFile(resolved);
    }

    const safeW = Math.min(1200, Math.max(80, Math.round(width)));
    const q = safeW <= 360 ? 72 : 80;
    try {
      const thumbBuffer = await sharp(resolved)
        .rotate()
        .resize(safeW, safeW, { fit: 'inside', withoutEnlargement: true })
        .jpeg({ quality: q })
        .toBuffer();
      res.setHeader('Content-Type', 'image/jpeg');
      res.setHeader('Content-Length', String(thumbBuffer.length));
      return res.send(thumbBuffer);
    } catch {
      return res.sendFile(resolved);
    }
  }

  @Get('classify-status')
  getClassifyStatus() {
    return this.sceneClassifierService.getStatus();
  }

  @Get('gemini-config')
  getGeminiConfig() {
    return this.geminiClientService.getConfigStatus();
  }

  @Post('gemini-test')
  testGeminiKey(@Body() body?: { geminiApiKey?: string }) {
    return this.geminiClientService.testKey(body?.geminiApiKey);
  }

  @Get('gemini-pool')
  getGeminiPoolStatus() {
    return this.geminiClientService.getPoolStatus();
  }

  @Post('gemini-pool/keys')
  addGeminiPoolKey(
    @Body()
    body: {
      label?: string;
      apiKey: string;
      projectNumber?: string;
    },
  ) {
    return this.geminiClientService.addManagedKey(body);
  }

  @Patch('gemini-pool/keys/:id')
  toggleGeminiPoolKey(
    @Param('id') id: string,
    @Body() body: { enabled?: boolean; label?: string },
  ) {
    return this.geminiClientService.toggleManagedKey(id, body);
  }

  @Delete('gemini-pool/keys/:id')
  removeGeminiPoolKey(@Param('id') id: string) {
    return this.geminiClientService.removeManagedKey(id);
  }

  @Post('gemini-test-pool')
  testGeminiKeyPool() {
    return this.geminiClientService.testKeyPool();
  }

  @Post('classify-scan')
  async classifyScan(
    @Body() body: SceneClassifyScanRequest,
    @Req() req: Request,
  ) {
    // Quét AI thư mục hàng trăm ảnh có thể mất vài phút (đặc biệt lần đầu nạp model)
    req.setTimeout(0);
    return this.sceneClassifierService.scanFolder(body);
  }

  @Post('classify-cancel')
  classifyCancel(@Body() body?: { scanId?: string }) {
    return this.sceneClassifierService.cancelScan(body?.scanId);
  }

  @Post('classify-apply')
  async classifyApply(@Body() body: SceneClassifyApplyRequest) {
    return this.sceneClassifierService.applyClassification(body);
  }

  @Post('open-local-folder')
  async openLocalFolder(@Body() body: { folderPath: string }) {
    const raw = (body?.folderPath || '').trim();
    if (!raw || !path.isAbsolute(raw)) {
      throw new BadRequestException('Đường dẫn thư mục không hợp lệ.');
    }
    const targetDir = path.resolve(raw);
    const stat = await fs.promises.stat(targetDir).catch(() => null);
    if (!stat || !stat.isDirectory()) {
      throw new BadRequestException(`Thư mục không tồn tại: ${targetDir}`);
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
