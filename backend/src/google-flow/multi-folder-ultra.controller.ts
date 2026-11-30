import { Body, Controller, Get, Post, Query } from '@nestjs/common';
import { MultiFolderUltraService } from './multi-folder-ultra.service';
import {
  SavedFolderLinkEntry,
  StartMultiStationRequest,
} from './multi-folder-ultra.types';
import {
  StudioAspectRatio,
  StudioOutputResolution,
  StudioSaveMode,
} from './nano-banana-api.types';

@Controller('api/google-flow/multi-station')
export class MultiFolderUltraController {
  constructor(
    private readonly multiStationService: MultiFolderUltraService,
  ) {}

  @Get('state')
  getState() {
    return this.multiStationService.getState();
  }

  @Get('active-url')
  getActiveUrl(
    @Query('cdpUrl') cdpUrl?: string,
    @Query('targetTabId') targetTabId?: string,
  ) {
    return this.multiStationService.getActiveUrl(cdpUrl, targetTabId);
  }

  @Post('open-url')
  openUrl(
    @Body()
    body: {
      cdpUrl?: string;
      targetTabId?: string;
      url: string;
    },
  ) {
    return this.multiStationService.openUrl(
      body?.cdpUrl || 'http://127.0.0.1:9222',
      body?.targetTabId,
      body?.url,
    );
  }

  @Post('scan')
  scan(
    @Body()
    body: {
      rootDirPath: string;
      cdpUrl?: string;
      targetTabId?: string;
      aspectRatio?: StudioAspectRatio;
      outputResolution?: StudioOutputResolution;
      saveMode?: StudioSaveMode;
    },
  ) {
    return this.multiStationService.scanFoldersAndMatchLibrary(body);
  }

  @Post('save-links')
  saveLinks(
    @Body()
    body: {
      rootDirPath: string;
      links: Record<string, SavedFolderLinkEntry>;
    },
  ) {
    return this.multiStationService.saveLinks(body.rootDirPath, body.links);
  }

  @Post('start')
  start(@Body() body: StartMultiStationRequest) {
    return this.multiStationService.startMultiRun(body);
  }

  @Post('stop')
  stop() {
    return this.multiStationService.stopMultiRun();
  }
}
