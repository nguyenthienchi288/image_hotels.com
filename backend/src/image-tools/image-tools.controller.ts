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
import { ImageToolsService, RenameOperationDto } from './image-tools.service';

@Controller('api/image-tools')
export class ImageToolsController {
  constructor(private readonly imageToolsService: ImageToolsService) {}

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

  @Post('apply-rename-local')
  async applyRenameLocal(
    @Body()
    body: {
      hotelFolder: string;
      operations: RenameOperationDto[];
    },
  ) {
    return this.imageToolsService.applyRenameLocal(
      body?.hotelFolder,
      body?.operations,
    );
  }
}
