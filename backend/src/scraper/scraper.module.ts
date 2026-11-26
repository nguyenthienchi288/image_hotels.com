import { Module } from '@nestjs/common';
import { ScraperController } from './scraper.controller';
import { ScraperGateway } from './scraper.gateway';
import { ScraperService } from './scraper.service';

@Module({
  controllers: [ScraperController],
  providers: [ScraperService, ScraperGateway],
})
export class ScraperModule {}
