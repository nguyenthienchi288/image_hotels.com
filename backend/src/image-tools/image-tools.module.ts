import { Module } from '@nestjs/common';
import { ImageToolsController } from './image-tools.controller';
import { ImageToolsService } from './image-tools.service';

@Module({
  controllers: [ImageToolsController],
  providers: [ImageToolsService],
})
export class ImageToolsModule {}
