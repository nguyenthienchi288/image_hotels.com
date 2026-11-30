import { Module } from '@nestjs/common';
import { FolderTranslatorService } from './folder-translator.service';
import { GeminiClientService } from './gemini-client.service';
import { ImageDeduplicatorService } from './image-deduplicator.service';
import { ImageToolsController } from './image-tools.controller';
import { ImageToolsService } from './image-tools.service';
import { SceneClassifierGateway } from './scene-classifier.gateway';
import { SceneClassifierService } from './scene-classifier.service';

@Module({
  controllers: [ImageToolsController],
  providers: [
    ImageToolsService,
    FolderTranslatorService,
    ImageDeduplicatorService,
    GeminiClientService,
    SceneClassifierService,
    SceneClassifierGateway,
  ],
  exports: [
    ImageToolsService,
    FolderTranslatorService,
    ImageDeduplicatorService,
    GeminiClientService,
    SceneClassifierService,
  ],
})
export class ImageToolsModule {}
