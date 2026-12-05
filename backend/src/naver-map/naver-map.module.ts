import { Module } from '@nestjs/common';
import { ImageToolsModule } from '../image-tools/image-tools.module';
import { GoogleMapsNearbyService } from './google-maps-nearby.service';
import { NaverMapController } from './naver-map.controller';
import { NaverMapGateway } from './naver-map.gateway';
import { NaverMapService } from './naver-map.service';
import { PinterestSearchService } from './pinterest-search.service';
import { NaverPlaceScannerSubservice } from './subservices/naver-place-scanner.subservice';
import { VenueWideFilterSubservice } from './subservices/venue-wide-filter.subservice';

@Module({
  imports: [ImageToolsModule],
  controllers: [NaverMapController],
  providers: [
    NaverPlaceScannerSubservice,
    VenueWideFilterSubservice,
    NaverMapService,
    NaverMapGateway,
    PinterestSearchService,
    GoogleMapsNearbyService,
  ],
  exports: [PinterestSearchService, GoogleMapsNearbyService],
})
export class NaverMapModule {}
