import { Module } from '@nestjs/common';
import { FolderTranslatorService } from './folder-translator.service';
import { ImageDeduplicatorService } from './image-deduplicator.service';
import { ImageToolsController } from './image-tools.controller';
import { ImageToolsService } from './image-tools.service';

@Module({
  controllers: [ImageToolsController],
  providers: [
    ImageToolsService,
    FolderTranslatorService,
    ImageDeduplicatorService,
  ],
  exports: [
    ImageToolsService,
    FolderTranslatorService,
    ImageDeduplicatorService,
  ],
})
export class ImageToolsModule {}
