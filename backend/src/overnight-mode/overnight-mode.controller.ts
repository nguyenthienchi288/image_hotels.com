import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Put,
} from '@nestjs/common';
import { KeepAwakeJigglerService } from './keep-awake-jiggler.service';
import { OvernightModeService } from './overnight-mode.service';
import {
  OvernightSettings,
  OvernightStepKey,
} from './overnight-mode.types';
import { OvernightQueueService } from './overnight-queue.service';

@Controller('api/overnight-mode')
export class OvernightModeController {
  constructor(
    private readonly overnightMode: OvernightModeService,
    private readonly keepAwake: KeepAwakeJigglerService,
    private readonly queueService: OvernightQueueService,
  ) {}

  @Get('status')
  getStatus() {
    return this.queueService.getFullSyncPayload();
  }

  @Patch('settings')
  async updateSettings(@Body() body: Partial<OvernightSettings>) {
    await this.overnightMode.updateSettings(body || {});
    return this.queueService.getFullSyncPayload();
  }

  @Post('test-mouse-jiggle')
  async testMouseJiggle() {
    return this.keepAwake.testJiggleVisibleNow();
  }

  @Get('reports')
  getReports() {
    return this.queueService.getReports();
  }

  @Post('queue/items')
  addQueueItem(
    @Body()
    body: {
      folderPath: string;
      displayName?: string;
      steps?: OvernightStepKey[];
      flowUrl?: string;
      useGeminiAiClassify?: boolean;
      dedupeThreshold?: number;
    },
  ) {
    return this.queueService.addQueueItem(body);
  }

  @Put('queue/items')
  replaceQueueItems(
    @Body()
    body: {
      items: Array<{
        id?: string;
        folderPath: string;
        displayName?: string;
        enabled?: boolean;
        steps?: OvernightStepKey[];
        flowUrl?: string;
        useGeminiAiClassify?: boolean;
        dedupeThreshold?: number;
      }>;
    },
  ) {
    return this.queueService.replaceQueueItems(body?.items || []);
  }

  @Delete('queue/items/:id')
  removeQueueItem(@Param('id') id: string) {
    return this.queueService.removeQueueItem(id);
  }

  @Post('queue/start')
  startQueue(@Body() body?: { resumeFromCheckpoint?: boolean }) {
    return this.queueService.startQueue(body);
  }

  @Post('queue/stop')
  stopQueue() {
    return this.queueService.stopQueue();
  }

  @Post('queue/reset-checkpoint')
  resetCheckpoint() {
    return this.queueService.resetCheckpoints();
  }

  @Post('open-folder')
  openFolder(@Body() body: { folderPath: string }) {
    return this.queueService.openFolderInExplorer(body?.folderPath);
  }
}
