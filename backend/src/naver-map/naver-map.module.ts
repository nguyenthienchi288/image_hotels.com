import { Module } from '@nestjs/common';
import { ImageToolsModule } from '../image-tools/image-tools.module';
import { NaverMapController } from './naver-map.controller';
import { NaverMapGateway } from './naver-map.gateway';
import { NaverMapService } from './naver-map.service';
import { PinterestSearchService } from './pinterest-search.service';

@Module({
  imports: [ImageToolsModule],
  controllers: [NaverMapController],
  providers: [NaverMapService, NaverMapGateway, PinterestSearchService],
})
export class NaverMapModule {}
