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
import {
  FolderOutputMode,
  VirtualTreeEntry,
} from '../folder-ops/folder-ops.types';
import { InPlaceBackupService } from '../folder-ops/inplace-backup.service';
import { ZipStreamerService } from '../folder-ops/zip-streamer.service';
import { NaverMapService } from './naver-map.service';
import {
  AddCustomPinterestPlaceDto,
  AddPinterestPhotosToPlaceDto,
  FinalizeNaverMapDto,
  NearbyMapProvider,
  PinterestSearchRequest,
  RestoreNaverMapSelectionDto,
  RestorePlacePhotosDto,
  StartNaverMapDto,
} from './naver-map.types';
import { PinterestSearchService } from './pinterest-search.service';

@Controller('api/naver-map')
export class NaverMapController {
  constructor(
    private readonly naverMapService: NaverMapService,
    private readonly pinterestSearchService: PinterestSearchService,
    @Optional() private readonly zipStreamer?: ZipStreamerService,
    @Optional() private readonly folderOps?: FolderOpsService,
    @Optional() private readonly backupService?: InPlaceBackupService,
  ) {}

  @Get('cdp-status')
  checkCdpStatus(@Query('cdpUrl') cdpUrl?: string) {
    return this.naverMapService.checkCdpStatus(cdpUrl);
  }

  @Get('chrome-status')
  checkChromeStatus(@Query('cdpUrl') cdpUrl?: string) {
    return this.naverMapService.checkCdpStatus(cdpUrl);
  }

  @Post('open-chrome')
  openChrome(
    @Body()
    body?: {
      cdpUrl?: string;
      mapProvider?: NearbyMapProvider;
      targetUrl?: string;
    },
  ) {
    return this.naverMapService.openNaverMapOnChrome(
      body?.cdpUrl,
      body?.mapProvider,
      body?.targetUrl,
    );
  }

  @Get('status')
  getStatus() {
    return this.naverMapService.getSession();
  }

  @Get('session')
  getSession() {
    return this.naverMapService.getSession();
  }

  @Get('image')
  serveImage(@Query('path') relPath: string, @Res() res: Response) {
    const absPath = this.naverMapService.resolveSafeImagePath(relPath);
    res.setHeader('Cache-Control', 'no-cache');
    return res.sendFile(absPath);
  }

  @Post('start')
  start(@Body() body: StartNaverMapDto) {
    return this.naverMapService.startJob(body);
  }

  @Post('stop')
  stop() {
    return this.naverMapService.stopJob();
  }

  @Post('clear-session')
  clearSession() {
    return this.naverMapService.clearSession();
  }

  @Post('delete-photo')
  deletePhoto(
    @Body() body: { jobId?: string; placeId: string; photoId: string },
  ) {
    return this.naverMapService.deletePhoto(body);
  }

  @Post('toggle-place')
  togglePlace(
    @Body() body: { jobId?: string; placeId: string; selected: boolean },
  ) {
    return this.naverMapService.togglePlaceSelected(body);
  }

  @Post('toggle-all')
  toggleAll(@Body() body: { jobId?: string; selected: boolean }) {
    return this.naverMapService.toggleAllPlacesSelected(body);
  }

  @Post('rename-place')
  renamePlace(
    @Body() body: { jobId?: string; placeId: string; newNameEn: string },
  ) {
    return this.naverMapService.renamePlaceEn(body);
  }

  @Post('restore-selection')
  restoreSelection(@Body() body: RestoreNaverMapSelectionDto) {
    return this.naverMapService.restorePlacesSelection(body);
  }

  @Post('finalize-images')
  finalizeImages(@Body() body: FinalizeNaverMapDto) {
    return this.naverMapService.finalizeSelectedImages(body);
  }

  @Post('pinterest-search')
  pinterestSearch(@Body() body: PinterestSearchRequest) {
    return this.pinterestSearchService.searchPinterestImages(body || {});
  }

  @Get('pinterest-proxy')
  async pinterestProxy(@Query('url') url: string, @Res() res: Response) {
    const img = await this.pinterestSearchService.fetchSafeProxyImage(url);
    if (!img) {
      throw new NotFoundException('Không tải được ảnh xem trước từ Pinterest.');
    }
    res.setHeader('Content-Type', img.contentType);
    res.setHeader('Cache-Control', 'public, max-age=3600');
    return res.send(img.buffer);
  }

  @Post('place/add-pinterest-photos')
  addPinterestPhotosToPlace(@Body() body: AddPinterestPhotosToPlaceDto) {
    return this.naverMapService.addPinterestPhotosToPlace(body);
  }

  @Post('place/restore-photos')
  restorePlacePhotos(@Body() body: RestorePlacePhotosDto) {
    return this.naverMapService.restorePlacePhotos(body);
  }

  @Post('pinterest-add-custom-place')
  addCustomPinterestPlace(@Body() body: AddCustomPinterestPlaceDto) {
    return this.naverMapService.addCustomPinterestPlace(body);
  }

  @Post('recalculate-distance')
  recalculateDistance(
    @Body()
    body: {
      jobId?: string;
      referenceBuilding: string;
      mapProvider?: NearbyMapProvider;
      cdpUrl?: string;
      autoLaunchChrome?: boolean;
    },
  ) {
    return this.naverMapService.recalculateDistance(body);
  }

  @Post('open-folder')
  openFolder(@Body() body?: { jobId?: string; folderPath?: string }) {
    const job = this.naverMapService.getJobById(body?.jobId);
    const targetDir = body?.folderPath
      ? path.resolve(body.folderPath)
      : job?.outputPath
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
      throw new NotFoundException(
        'Không tìm thấy dữ liệu tải xuống cho phiên quét này.',
      );
    }

    const baseDir = path.resolve(job.outputPath);
    const rootResolved = path.resolve(this.naverMapService.downloadsRoot);
    if (!baseDir.startsWith(rootResolved + path.sep)) {
      throw new BadRequestException('Đường dẫn không hợp lệ.');
    }
    if (!fs.existsSync(baseDir)) {
      throw new NotFoundException('Thư mục lưu trữ không tồn tại.');
    }

    const selectedPlaces = job.places.filter((p) => p.selected !== false);
    if (selectedPlaces.length === 0) {
      throw new BadRequestException(
        'Chưa có địa điểm nào được chọn để đóng gói .ZIP.',
      );
    }

    const folderLabel = path.basename(baseDir) || 'naver_map_nearby';
    const downloadName = `${folderLabel}.zip`;

    if (!this.zipStreamer) {
      throw new BadRequestException('Dịch vụ xuất .ZIP chưa sẵn sàng.');
    }

    const entries: VirtualTreeEntry[] = [];
    for (const place of selectedPlaces) {
      const placeDirName =
        path.basename(place.folderPath) ||
        `${String(place.indexInCategory).padStart(2, '0')}_${place.safeNameEn}`;
      for (const photo of place.photos) {
        if (photo.filePath && fs.existsSync(photo.filePath)) {
          entries.push({
            archiveRelativePath: `${folderLabel}/${place.categoryGroupEn}/${placeDirName}/${photo.fileName}`,
            sourcePath: photo.filePath,
          });
        }
      }
    }

    const summaryPayload = {
      jobId: job.jobId,
      buildingQuery: job.buildingQuery,
      buildingNameEn: job.buildingNameEn,
      exportedAt: new Date().toISOString(),
      selectedPlacesCount: selectedPlaces.length,
      places: selectedPlaces,
    };
    entries.push({
      archiveRelativePath: `${folderLabel}/places_summary.json`,
      buffer: Buffer.from(JSON.stringify(summaryPayload, null, 2), 'utf8'),
    });

    await this.zipStreamer.streamVirtualEntriesToResponse(
      res,
      entries,
      downloadName,
    );
  }

  @Post('dual-output')
  async dualOutput(
    @Body()
    body: {
      jobId?: string;
      mode: FolderOutputMode;
      targetRootFolderPath?: string;
      targetSubfolder?: string;
      folderName?: string;
      places?: FinalizeNaverMapDto['places'];
      zipFileName?: string;
    },
    @Res() res: Response,
  ) {
    if (!this.zipStreamer || !this.folderOps || !this.backupService) {
      throw new BadRequestException('Dịch vụ thao tác thư mục chưa sẵn sàng.');
    }

    const job = this.naverMapService.getJobById(body?.jobId);
    if (!job || !job.jobId || !job.outputPath) {
      throw new NotFoundException(
        'Chưa có phiên quét địa điểm xung quanh để xuất hoặc cập nhật.',
      );
    }

    const selectedPlaces = job.places.filter((p) => p.selected !== false);
    const requestedPlaces =
      Array.isArray(body?.places) && body.places.length > 0
        ? body.places
        : selectedPlaces.map((p) => ({
            placeId: p.placeId,
            nameEn: p.nameEn,
            photoIds: p.photos.map((ph) => ph.photoId),
          }));

    const placeMap = new Map(job.places.map((p) => [p.placeId, p]));
    const packedPhotos: Array<{ srcPath: string; fileName: string }> = [];
    const usedFileNames = new Set<string>();
    const usedBases = new Map<string, number>();

    for (const reqPlace of requestedPlaces) {
      const place = placeMap.get(reqPlace.placeId);
      if (!place) continue;
      const allowIds = new Set(reqPlace.photoIds || []);
      const validPhotos = place.photos.filter(
        (ph) => allowIds.has(ph.photoId) && ph.filePath && fs.existsSync(ph.filePath),
      );
      if (validPhotos.length === 0) continue;

      const rawBase = (reqPlace.nameEn || place.nameEn || place.safeNameEn || place.placeId)
        .normalize('NFC')
        .replace(/[^a-zA-Z0-9_-]+/g, '_')
        .replace(/^_+|_+$/g, '') || place.placeId;
      const occ = (usedBases.get(rawBase.toLowerCase()) || 0) + 1;
      usedBases.set(rawBase.toLowerCase(), occ);
      const uniqueBase = occ === 1 ? rawBase : `${rawBase}_${occ}`;

      validPhotos.forEach((ph, idx) => {
        const ext = path.extname(ph.filePath).toLowerCase() || '.jpg';
        const num = String(idx + 1).padStart(2, '0');
        let fileName = `${uniqueBase}_${num}${ext}`;
        let dup = 2;
        while (usedFileNames.has(fileName.toLowerCase())) {
          fileName = `${uniqueBase}_${num}_v${dup++}${ext}`;
        }
        usedFileNames.add(fileName.toLowerCase());
        packedPhotos.push({ srcPath: ph.filePath, fileName });
      });
    }

    if (packedPhotos.length === 0) {
      throw new BadRequestException(
        'Chưa có ảnh địa điểm nào được chọn để xuất.',
      );
    }

    const subName = (body?.targetSubfolder || '08_Surrounding_Views').trim();

    if (body?.mode === 'zip') {
      const folderLabel =
        (body?.folderName || '').trim() ||
        path.basename(job.outputPath) ||
        'Surrounding_Views';
      const virtualEntries: VirtualTreeEntry[] = packedPhotos.map((p) => ({
        archiveRelativePath: `${folderLabel}/${p.fileName}`,
        sourcePath: p.srcPath,
      }));
      const zipName = body?.zipFileName || `${folderLabel}.zip`;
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
      'Cập nhật ảnh xung quanh Naver Map',
    );

    const destDir = subName
      ? this.folderOps.resolveInside(targetRoot, subName)
      : targetRoot;
    await fs.promises.mkdir(destDir, { recursive: true });

    let copiedCount = 0;
    try {
      for (const item of packedPhotos) {
        const buf = await this.folderOps.readBufferForSharp(item.srcPath);
        await this.folderOps.writeFileAtomic(
          path.join(destDir, item.fileName),
          buf,
        );
        copiedCount += 1;
      }
      return res.json({
        ok: true,
        mode: 'inplace',
        snapshotId: snapshot.snapshotId,
        rootFolderPath: targetRoot,
        targetDir: destDir,
        processedCount: copiedCount,
        message: `Đã cập nhật ${copiedCount} ảnh cảnh quan xung quanh vào "${subName || path.basename(targetRoot)}".`,
      });
    } catch (err) {
      await this.backupService
        .rollbackSnapshot(snapshot.snapshotId)
        .catch(() => undefined);
      throw err;
    }
  }
}
