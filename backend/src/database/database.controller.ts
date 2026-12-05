import { Controller, Get, Query } from '@nestjs/common';
import { HotelCatalogService } from './hotel-catalog.service';
import { SqliteService } from './sqlite.service';

@Controller('api/database')
export class DatabaseController {
  constructor(
    private readonly sqlite: SqliteService,
    private readonly hotelCatalog: HotelCatalogService,
  ) {}

  @Get('stats')
  getStats() {
    return this.sqlite.getStats();
  }

  @Get('hotels/search')
  async searchHotels(
    @Query('q') query = '',
    @Query('limit') limitRaw?: string,
  ) {
    await this.hotelCatalog.ensureIndexed();
    const limit = limitRaw ? Number(limitRaw) : 20;
    return this.hotelCatalog.searchHotels(query, limit);
  }
}
