import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  NotFoundException,
  Optional,
  Post,
  Query,
  Res,
} from '@nestjs/common';
import { Response } from 'express';
import * as fs from 'fs';
import * as path from 'path';
import { FolderOpsService } from '../folder-ops/folder-ops.service';
import {
  FolderOutputMode,
  VirtualTreeEntry,
  isSupportedImageExt,
  isSystemJunkName,
} from '../folder-ops/folder-ops.types';
import { InPlaceBackupService } from '../folder-ops/inplace-backup.service';
import { ZipStreamerService } from '../folder-ops/zip-streamer.service';
import { AgodaSorterService } from './agoda-sorter.service';
import {
  AgodaCacheClearResponse,
  ApplyAgodaOrderDto,
  RankAgodaSectionDto,
  ScanAndRankAgodaDto,
} from './agoda-sorter.types';
import {
  ExportWrinkledDto,
  MarkBeddingPhotoPassDto,
  SelectWrinkledOnAgodaDto,
  StartBeddingAuditDto,
} from './bedding-auditor.types';
import { BeddingAuditorService } from './bedding-auditor.service';

@Controller('api/agoda-sorter')
export class AgodaSorterController {
  constructor(
    private readonly agodaSorterService: AgodaSorterService,
    private readonly beddingAuditorService: BeddingAuditorService,
    @Optional() private readonly folderOps?: FolderOpsService,
    @Optional() private readonly zipStreamer?: ZipStreamerService,
    @Optional() private readonly backupService?: InPlaceBackupService,
  ) {}

  @Get('status')
  getStatus() {
    return this.agodaSorterService.getSyncPayload();
  }

  @Get('cdp-status')
  async getCdpStatus(
    @Query('cdpUrl') cdpUrl?: string,
    @Query('targetTabId') targetTabId?: string,
  ) {
    return this.agodaSorterService.checkCdpStatus(cdpUrl, targetTabId);
  }

  @Get('active-tab')
  async getActiveTab(@Query('cdpUrl') cdpUrl?: string) {
    return this.agodaSorterService.getActiveAgodaTab(cdpUrl);
  }

  @Get('thumb-proxy')
  async proxyThumbnail(@Query('url') url: string, @Res() res: Response) {
    const { buffer, contentType } =
      await this.agodaSorterService.proxyThumbnail(url);
    res.setHeader('Content-Type', contentType);
    res.setHeader('Cache-Control', 'public, max-age=600');
    res.send(buffer);
  }

  @Post('launch-chrome')
  @HttpCode(200)
  async launchChrome(
    @Body()
    body?: {
      cdpUrl?: string;
      agodaUrl?: string;
      targetUrl?: string;
      forceRestart?: boolean;
    },
  ) {
    return this.agodaSorterService.launchWorkingChrome(
      body?.cdpUrl,
      body?.targetUrl || body?.agodaUrl,
      Boolean(body?.forceRestart),
    );
  }

  @Post('restart-chrome')
  @HttpCode(200)
  async restartChrome(
    @Body() body?: { cdpUrl?: string; agodaUrl?: string; targetUrl?: string },
  ) {
    return this.agodaSorterService.restartWorkingChrome(
      body?.cdpUrl,
      body?.targetUrl || body?.agodaUrl,
    );
  }

  @Post('scan-and-rank')
  async startScanAndRank(@Body() body: ScanAndRankAgodaDto) {
    return this.agodaSorterService.startScanAndRank(body || {});
  }

  @Post('rank-section')
  async rankSection(@Body() body: RankAgodaSectionDto) {
    return this.agodaSorterService.startRankSection(body);
  }

  @Post('apply-order')
  async startApplyOrder(@Body() body: ApplyAgodaOrderDto) {
    return this.agodaSorterService.startApplyOrder(body);
  }

  @Post('stop')
  stop() {
    return this.agodaSorterService.stopCurrentJob();
  }

  @Delete('cache')
  clearCache(
    @Query('propertyId') propertyId?: string,
  ): AgodaCacheClearResponse {
    return this.agodaSorterService.clearHotelCache(propertyId);
  }

  @Get('bedding-audit/status')
  getBeddingAuditStatus() {
    return this.beddingAuditorService.getState();
  }

  @Post('bedding-audit/scan')
  async startBeddingAuditScan(@Body() body: StartBeddingAuditDto) {
    return this.beddingAuditorService.startBeddingAuditScan(body || {});
  }

  @Post('bedding-audit/stop')
  stopBeddingAudit() {
    return this.beddingAuditorService.stopCurrentJob();
  }

  @Post('bedding-audit/select-on-agoda')
  async selectWrinkledOnAgoda(@Body() body: SelectWrinkledOnAgodaDto) {
    return this.beddingAuditorService.selectWrinkledOnAgoda(body || {});
  }

  @Post('bedding-audit/export-wrinkled')
  async exportWrinkledPhotos(@Body() body: ExportWrinkledDto) {
    return this.beddingAuditorService.exportWrinkledPhotos(body || {});
  }

  @Post('bedding-audit/open-folder')
  openBeddingExportFolder(@Body() body?: { folderPath?: string }) {
    return this.beddingAuditorService.openExportFolder(body?.folderPath);
  }

  @Post('bedding-audit/mark-pass')
  markBeddingPhotoAsPass(@Body() body: MarkBeddingPhotoPassDto) {
    return this.beddingAuditorService.markPhotoAsPass(body?.photoId);
  }

  @Post('dual-output')
  async dualOutput(
    @Body()
    body: {
      mode: FolderOutputMode;
      targetRootFolderPath?: string;
      sectionId?: string;
      zipFileName?: string;
      orderedItems?: Array<{
        photoId: string;
        thumbUrl?: string;
        tier?: string;
        roomTier?: string;
      }>;
    },
    @Res() res: Response,
  ) {
    if (!this.zipStreamer || !this.folderOps || !this.backupService) {
      throw new BadRequestException('Dịch vụ thao tác thư mục chưa sẵn sàng.');
    }

    const state = this.agodaSorterService.getState();
    const section = body?.sectionId
      ? state.sections.find((s) => s.sectionId === body.sectionId)
      : state.sections.find((s) => s.sectionId === state.activeSectionId) ||
        state.sections[0];

    const rawItems =
      Array.isArray(body?.orderedItems) && body.orderedItems.length > 0
        ? body.orderedItems
        : section?.photos || state.photos || [];

    const hotelLabel = (state.hotelTitle || state.propertyId || 'Agoda_Sorted')
      .replace(/[<>:"/\\|?*]+/g, '_')
      .trim();

    if (rawItems.length > 0) {
      const virtualEntries: VirtualTreeEntry[] = [];
      for (let i = 0; i < rawItems.length; i++) {
        const item = rawItems[i];
        const url = item.thumbUrl || '';
        if (!url) continue;
        try {
          const { buffer } = await this.agodaSorterService.proxyThumbnail(url);
          const validated = await this.folderOps.convertBufferToValidatedJpg(
            buffer,
            92,
          );
          const seq = String(i + 1).padStart(3, '0');
          const tierSlug = (item.roomTier || item.tier || 'photo')
            .replace(/[^a-zA-Z0-9_-]+/g, '_')
            .replace(/^_+|_+$/g, '');
          virtualEntries.push({
            archiveRelativePath: `${hotelLabel}/${seq}_${tierSlug}.jpg`,
            buffer: validated.buffer,
          });
        } catch {
          // Bỏ qua ảnh lỗi khi tải từ CDN
        }
      }

      if (virtualEntries.length === 0) {
        throw new BadRequestException(
          'Không tải được ảnh nào từ danh sách Agoda hiện tại.',
        );
      }

      if (body?.mode === 'zip') {
        const zipName = body?.zipFileName || `${hotelLabel}_7Tier.zip`;
        return this.zipStreamer.streamVirtualEntriesToResponse(
          res,
          virtualEntries,
          zipName,
        );
      }

      const targetRoot = this.folderOps.resolveExistingDir(
        body?.targetRootFolderPath || '',
      );
      const snapshot = await this.backupService.createSnapshot(
        targetRoot,
        'Đồng bộ bộ ảnh sắp xếp Agoda 7 tầng',
      );
      try {
        let written = 0;
        for (const entry of virtualEntries) {
          if (!entry.buffer) continue;
          const relInside = entry.archiveRelativePath.slice(
            hotelLabel.length + 1,
          );
          const destAbs = this.folderOps.resolveInside(targetRoot, relInside);
          await this.folderOps.writeFileAtomic(destAbs, entry.buffer);
          written += 1;
        }
        return res.json({
          ok: true,
          mode: 'inplace',
          snapshotId: snapshot.snapshotId,
          rootFolderPath: targetRoot,
          processedCount: written,
          message: `Đã lưu ${written} ảnh theo thứ tự 7 tầng trực tiếp vào thư mục gốc.`,
        });
      } catch (err) {
        await this.backupService
          .rollbackSnapshot(snapshot.snapshotId)
          .catch(() => undefined);
        throw err;
      }
    }

    // Dự phòng khi chưa quét từ Chrome: thao tác trực tiếp trên thư mục gốc cục bộ
    const localRoot = this.folderOps.resolveExistingDir(
      body?.targetRootFolderPath || '',
    );
    const localEntries: VirtualTreeEntry[] = [];
    const collectLocal = async (dir: string) => {
      const items = await fs.promises
        .readdir(dir, { withFileTypes: true })
        .catch(() => [] as fs.Dirent[]);
      items.sort((a, b) =>
        a.name.localeCompare(b.name, 'vi', { numeric: true, sensitivity: 'base' }),
      );
      for (const item of items) {
        if (isSystemJunkName(item.name)) continue;
        const full = path.join(dir, item.name);
        if (item.isDirectory()) {
          await collectLocal(full);
        } else if (
          item.isFile() &&
          isSupportedImageExt(path.extname(item.name).toLowerCase())
        ) {
          const seq = String(localEntries.length + 1).padStart(3, '0');
          const relDir = path
            .relative(localRoot, path.dirname(full))
            .split(path.sep)
            .join('/');
          const cleanDir =
            relDir && relDir !== '.' ? `${relDir}/` : '';
          localEntries.push({
            archiveRelativePath: `${path.basename(localRoot)}/${cleanDir}${seq}_${path.basename(full, path.extname(full))}.jpg`,
            sourcePath: full,
            transform: 'to_jpg',
            quality: 92,
          });
        }
      }
    };
    await collectLocal(localRoot);

    if (localEntries.length === 0) {
      throw new BadRequestException(
        'Chưa có danh sách ảnh Agoda hoặc ảnh trong thư mục gốc để xử lý.',
      );
    }

    if (body?.mode === 'zip') {
      return this.zipStreamer.streamVirtualEntriesToResponse(
        res,
        localEntries,
        body?.zipFileName || `${path.basename(localRoot)}_7Tier.zip`,
      );
    }

    const renameOps = localEntries.map((ent) => {
      const rel = ent.archiveRelativePath.slice(
        path.basename(localRoot).length + 1,
      );
      const oldRel = path
        .relative(localRoot, ent.sourcePath!)
        .split(path.sep)
        .join('/');
      return { oldRelativePath: oldRel, newRelativePath: rel };
    });

    const result = await this.folderOps.renameBatchInPlace(localRoot, renameOps, {
      toolName: 'Đánh số thứ tự 7 tầng trực tiếp',
    });
    return res.json(result);
  }

  @Post('bedding-audit/dual-output')
  async beddingAuditDualOutput(
    @Body()
    body: {
      mode: FolderOutputMode;
      sourceDir?: string;
      targetRootFolderPath?: string;
      targetSubfolder?: string;
      zipFileName?: string;
    },
    @Res() res: Response,
  ) {
    if (!this.zipStreamer || !this.folderOps) {
      throw new BadRequestException('Dịch vụ thao tác thư mục chưa sẵn sàng.');
    }

    const state = this.beddingAuditorService.getState();
    const sourceDir = (body?.sourceDir || state.lastExportDir || '').trim();
    if (!sourceDir || !fs.existsSync(sourceDir)) {
      throw new NotFoundException(
        'Chưa có thư mục ảnh ga giường đã xuất để đóng gói hoặc đồng bộ.',
      );
    }

    if (body?.mode === 'zip') {
      return this.zipStreamer.streamDirectoryToResponse(res, sourceDir, {
        zipFileName:
          body?.zipFileName || `${path.basename(sourceDir)}_BeddingAudit.zip`,
      });
    }

    const targetRoot = this.folderOps.resolveExistingDir(
      body?.targetRootFolderPath || '',
    );
    const result = await this.folderOps.mergeSourceDirIntoRootInPlace(
      sourceDir,
      targetRoot,
      {
        targetSubfolder: body?.targetSubfolder || 'Bedding_To_Fix',
        overwriteExisting: true,
        toolName: 'Đồng bộ ảnh ga giường cần sửa vào thư mục gốc',
      },
    );
    return res.json(result);
  }
}
