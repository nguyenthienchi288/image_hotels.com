import { Module } from '@nestjs/common';
import { ActivityLogModule } from './activity-log/activity-log.module';
import { AgodaSorterModule } from './agoda-sorter/agoda-sorter.module';
import { AiHubModule } from './ai-hub/ai-hub.module';
import { AutomationCoreModule } from './automation-core/automation-core.module';
import { Chrome9222Module } from './common/chrome-9222.module';
import { DatabaseModule } from './database/database.module';
import { FolderOpsModule } from './folder-ops/folder-ops.module';
import { GoogleFlowModule } from './google-flow/google-flow.module';
import { ImageToolsModule } from './image-tools/image-tools.module';
import { MediaHubModule } from './media-hub/media-hub.module';
import { NaverMapModule } from './naver-map/naver-map.module';
import { OvernightModeModule } from './overnight-mode/overnight-mode.module';
import { AsyncJobModule } from './queue/async-job.module';
import { ScraperModule } from './scraper/scraper.module';
import { SelectorsModule } from './selectors/selectors.module';
import { StayBatchModule } from './stay-batch/stay-batch.module';
import { WorkerPoolModule } from './workers/worker-pool.module';
import { YanoljaModule } from './yanolja/yanolja.module';

@Module({
  imports: [
    DatabaseModule,
    FolderOpsModule,
    WorkerPoolModule,
    AsyncJobModule,
    SelectorsModule,
    AutomationCoreModule,
    MediaHubModule,
    Chrome9222Module,
    AiHubModule,
    OvernightModeModule,
    ActivityLogModule,
    ScraperModule,
    ImageToolsModule,
    GoogleFlowModule,
    YanoljaModule,
    NaverMapModule,
    AgodaSorterModule,
    StayBatchModule,
  ],
})
export class AppModule {}
