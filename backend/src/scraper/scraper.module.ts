import { Module } from '@nestjs/common';
import { ImageToolsModule } from '../image-tools/image-tools.module';
import { ScraperController } from './scraper.controller';
import { ScraperGateway } from './scraper.gateway';
import { ScraperService } from './scraper.service';

@Module({
  imports: [ImageToolsModule],
  controllers: [ScraperController],
  providers: [ScraperService, ScraperGateway],
  exports: [ScraperService, ScraperGateway],
})
export class ScraperModule {}
