import { Module } from '@nestjs/common';
import { NaverMapController } from './naver-map.controller';
import { NaverMapGateway } from './naver-map.gateway';
import { NaverMapService } from './naver-map.service';

@Module({
  controllers: [NaverMapController],
  providers: [NaverMapService, NaverMapGateway],
})
export class NaverMapModule {}
