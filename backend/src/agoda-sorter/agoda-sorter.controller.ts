import { Body, Controller, Delete, Get, HttpCode, Post, Query, Res } from '@nestjs/common';
import { Response } from 'express';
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
}
