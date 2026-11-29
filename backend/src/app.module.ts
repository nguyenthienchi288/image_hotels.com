import { Module } from '@nestjs/common';
import { GoogleFlowModule } from './google-flow/google-flow.module';
import { ImageToolsModule } from './image-tools/image-tools.module';
import { NaverMapModule } from './naver-map/naver-map.module';
import { ScraperModule } from './scraper/scraper.module';
import { StayBatchModule } from './stay-batch/stay-batch.module';
import { YanoljaModule } from './yanolja/yanolja.module';

@Module({
  imports: [
    ScraperModule,
    ImageToolsModule,
    GoogleFlowModule,
    YanoljaModule,
    NaverMapModule,
    StayBatchModule,
  ],
})
export class AppModule {}
