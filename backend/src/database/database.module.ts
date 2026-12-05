import { Global, Module } from '@nestjs/common';
import { DatabaseController } from './database.controller';
import { HotelCatalogService } from './hotel-catalog.service';
import { MigrationService } from './migration.service';
import { SqliteService } from './sqlite.service';

@Global()
@Module({
  controllers: [DatabaseController],
  providers: [SqliteService, MigrationService, HotelCatalogService],
  exports: [SqliteService, MigrationService, HotelCatalogService],
})
export class DatabaseModule {}
