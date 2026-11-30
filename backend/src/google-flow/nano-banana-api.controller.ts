import { Body, Controller, Get, Post } from '@nestjs/common';
import { NanoBananaApiService } from './nano-banana-api.service';
import {
  StartNanoBananaBatchRequest,
  StudioAspectRatio,
  StudioOutputResolution,
  StudioSaveMode,
} from './nano-banana-api.types';

@Controller('api/google-flow/api-studio')
export class NanoBananaApiController {
  constructor(private readonly nanoBananaService: NanoBananaApiService) {}

  @Get('state')
  getState() {
    return this.nanoBananaService.getState();
  }

  @Get('presets')
  getPresets() {
    return this.nanoBananaService.getPresets();
  }

  @Post('check-quota')
  checkQuota(@Body() body?: { geminiApiKey?: string }) {
    return this.nanoBananaService.checkQuota(body?.geminiApiKey);
  }

  @Post('scan-folders')
  scanFolders(
    @Body()
    body: {
      rootDirPath: string;
      aspectRatio?: StudioAspectRatio;
      outputResolution?: StudioOutputResolution;
      saveMode?: StudioSaveMode;
    },
  ) {
    return this.nanoBananaService.scanFolders(body);
  }

  @Post('start')
  startBatch(@Body() body: StartNanoBananaBatchRequest) {
    return this.nanoBananaService.startBatch(body);
  }

  @Post('stop')
  stopBatch() {
    return this.nanoBananaService.stopBatch();
  }
}
