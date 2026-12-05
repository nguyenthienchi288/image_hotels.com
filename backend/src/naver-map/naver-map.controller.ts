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

    // Đóng gói chỉ các địa điểm và hình ảnh đã được người dùng duyệt chọn
    for (const place of selectedPlaces) {
      const placeDirName =
        path.basename(place.folderPath) ||
        `${String(place.indexInCategory).padStart(2, '0')}_${place.safeNameEn}`;
      for (const photo of place.photos) {
        if (photo.filePath && fs.existsSync(photo.filePath)) {
          const entryName = `${folderLabel}/${place.categoryGroupEn}/${placeDirName}/${photo.fileName}`;
          archive.file(photo.filePath, { name: entryName });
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
    archive.append(JSON.stringify(summaryPayload, null, 2), {
      name: `${folderLabel}/places_summary.json`,
    });

    await archive.finalize();
  }
}
