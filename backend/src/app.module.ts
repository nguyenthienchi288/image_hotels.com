import { Module } from '@nestjs/common';
import { GoogleFlowModule } from './google-flow/google-flow.module';
import { ImageToolsModule } from './image-tools/image-tools.module';
import { ScraperModule } from './scraper/scraper.module';
import { YanoljaModule } from './yanolja/yanolja.module';

@Module({
  imports: [ScraperModule, ImageToolsModule, GoogleFlowModule, YanoljaModule],
})
export class AppModule {}
