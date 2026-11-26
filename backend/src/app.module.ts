import { Module } from '@nestjs/common';
import { ImageToolsModule } from './image-tools/image-tools.module';
import { ScraperModule } from './scraper/scraper.module';

@Module({
  imports: [ScraperModule, ImageToolsModule],
})
export class AppModule {}
