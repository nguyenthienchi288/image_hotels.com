import { Body, Controller, Get, HttpCode, Post, Query } from '@nestjs/common';
import { GoogleFlowService } from './google-flow.service';
import {
  FlowTask1Config,
  FlowTask2Config,
  ReplyResolutionFallbackPayload,
  Task2DownloadMode,
} from './google-flow.types';

@Controller('api/google-flow')
export class GoogleFlowController {
  constructor(private readonly googleFlowService: GoogleFlowService) {}

  @Get('status')
  getStatus() {
    return this.googleFlowService.getState();
  }

  @Get('cdp-status')
  async getCdpStatus(
    @Query('cdpUrl') cdpUrl?: string,
    @Query('targetTabId') targetTabId?: string,
  ) {
    return this.googleFlowService.checkCdpStatus(cdpUrl, targetTabId);
  }

  @Post('launch-chrome')
  @HttpCode(200)
  async launchChrome(
    @Body() body: { cdpUrl?: string; targetUrl?: string; forceRestart?: boolean },
  ) {
    return this.googleFlowService.launchWorkingChrome(
      body?.cdpUrl,
      body?.targetUrl,
      Boolean(body?.forceRestart),
    );
  }

  @Post('logs/clear')
  clearLogs() {
    return this.googleFlowService.clearLogs();
  }

  @Post('task1/start')
  async startTask1(@Body() body: FlowTask1Config) {
    return this.googleFlowService.startTask1(body);
  }

  @Post('task1/pause')
  pauseTask1() {
    return this.googleFlowService.pauseTask1();
  }

  @Post('task1/resume')
  resumeTask1() {
    return this.googleFlowService.resumeTask1();
  }

  @Post('task1/stop')
  stopTask1() {
    return this.googleFlowService.stopTask1();
  }

  @Post('task2/start')
  async startTask2(@Body() body: FlowTask2Config) {
    return this.googleFlowService.startTask2(body);
  }

  @Post('task2/pause')
  pauseTask2() {
    return this.googleFlowService.pauseTask2();
  }

  @Post('task2/resume')
  resumeTask2() {
    return this.googleFlowService.resumeTask2();
  }

  @Post('task2/stop')
  stopTask2() {
    return this.googleFlowService.stopTask2();
  }

  @Post('task2/set-mode')
  setTask2Mode(@Body() body: { mode: Task2DownloadMode }) {
    return this.googleFlowService.setTask2DownloadMode(body?.mode);
  }

  @Post('task2/reply-resolution-fallback')
  replyResolutionFallback(@Body() body: ReplyResolutionFallbackPayload) {
    return this.googleFlowService.replyResolutionFallback(body);
  }

  @Get('fallback-records')
  getFallbackRecords() {
    return this.googleFlowService.getFallbackRecords();
  }

  @Post('fallback-records/clear')
  clearFallbackRecords() {
    return this.googleFlowService.clearFallbackRecords();
  }

  @Post('open-url')
  async openUrl(
    @Body() body: { cdpUrl?: string; targetTabId?: string; editUrl: string },
  ) {
    return this.googleFlowService.openEditUrlInWorkingChrome(body);
  }

  @Post('task2/retry-1k-upgrade')
  async retry1KUpgrade(
    @Body()
    body: {
      cdpUrl: string;
      targetTabId?: string;
      saveDirectory?: string;
      delayMs?: number;
      refreshOnUpscaleErrorCount?: number;
    },
  ) {
    return this.googleFlowService.startRetry1KUpgrade(body);
  }
}
