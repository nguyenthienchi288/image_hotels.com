import { Module } from '@nestjs/common';
import { FolderTranslatorService } from './folder-translator.service';
import { GeminiClientService } from './gemini-client.service';
import { GeminiModelRouter } from './gemini-model-router.service';
import { ImageDeduplicatorService } from './image-deduplicator.service';
import { ImageToolsController } from './image-tools.controller';
import { ImageToolsService } from './image-tools.service';
import { SceneClassifierGateway } from './scene-classifier.gateway';
import { SceneClassifierService } from './scene-classifier.service';
import { StorageMaintenanceService } from './storage-maintenance.service';

@Module({
  controllers: [ImageToolsController],
  providers: [
    ImageToolsService,
    FolderTranslatorService,
    ImageDeduplicatorService,
    GeminiModelRouter,
    GeminiClientService,
    SceneClassifierService,
    SceneClassifierGateway,
    StorageMaintenanceService,
  ],
  exports: [
    ImageToolsService,
    FolderTranslatorService,
    ImageDeduplicatorService,
    GeminiModelRouter,
    GeminiClientService,
    SceneClassifierService,
    StorageMaintenanceService,
  ],
})
export class ImageToolsModule {}
