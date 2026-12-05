import { Module } from '@nestjs/common';
import { ImageToolsModule } from '../image-tools/image-tools.module';
import { AgodaSorterCacheService } from './agoda-sorter-cache.service';
import { AgodaSorterController } from './agoda-sorter.controller';
import { AgodaSorterGateway } from './agoda-sorter.gateway';
import { AgodaSorterService } from './agoda-sorter.service';
import { BeddingAuditorService } from './bedding-auditor.service';
import { OfflineBeddingAnalyzer } from './offline-bedding-analyzer';
import { AgodaApiReplaySubservice } from './subservices/agoda-api-replay.subservice';
import { AgodaDomScannerSubservice } from './subservices/agoda-dom-scanner.subservice';
import { AgodaDragExecutorSubservice } from './subservices/agoda-drag-executor.subservice';
import { BeddingAuditRunnerSubservice } from './subservices/bedding-audit-runner.subservice';

@Module({
  imports: [ImageToolsModule],
  controllers: [AgodaSorterController],
  providers: [
    AgodaDomScannerSubservice,
    AgodaDragExecutorSubservice,
    AgodaApiReplaySubservice,
    BeddingAuditRunnerSubservice,
    AgodaSorterService,
    OfflineBeddingAnalyzer,
    BeddingAuditorService,
    AgodaSorterGateway,
    AgodaSorterCacheService,
  ],
})
export class AgodaSorterModule {}
