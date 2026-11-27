import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Post,
  Query,
  Res,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { Response } from 'express';
import { FolderTranslatorService } from './folder-translator.service';
import {
  CleanDuplicatesDiskRequest,
  ImageDeduplicatorService,
  ScanDuplicatesRequest,
} from './image-deduplicator.service';
import {
  ApplyRenameLocalRequest,
  ImageToolsService,
} from './image-tools.service';

@Controller('api/image-tools')
export class ImageToolsController {
  constructor(
    private readonly imageToolsService: ImageToolsService,
    private readonly folderTranslatorService: FolderTranslatorService,
    private readonly imageDeduplicatorService: ImageDeduplicatorService,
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
}
