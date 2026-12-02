import { Module } from '@nestjs/common';
import { ImageToolsModule } from '../image-tools/image-tools.module';
import { AgodaSorterController } from './agoda-sorter.controller';
import { AgodaSorterGateway } from './agoda-sorter.gateway';
import { AgodaSorterService } from './agoda-sorter.service';

@Module({
  imports: [ImageToolsModule],
  controllers: [AgodaSorterController],
  providers: [AgodaSorterService, AgodaSorterGateway],
})
export class AgodaSorterModule {}
