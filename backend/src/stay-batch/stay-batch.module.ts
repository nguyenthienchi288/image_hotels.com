import { Module } from '@nestjs/common';
import { ImageToolsModule } from '../image-tools/image-tools.module';
import { ScraperModule } from '../scraper/scraper.module';
import { YanoljaModule } from '../yanolja/yanolja.module';
import { StayBatchController } from './stay-batch.controller';
import { StayBatchGateway } from './stay-batch.gateway';
import { StayBatchService } from './stay-batch.service';

@Module({
  imports: [ScraperModule, YanoljaModule, ImageToolsModule],
  controllers: [StayBatchController],
  providers: [StayBatchService, StayBatchGateway],
})
export class StayBatchModule {}
