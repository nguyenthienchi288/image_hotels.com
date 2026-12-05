import { Global, Module } from '@nestjs/common';
import { CloudStorageService } from './cloud-storage.service';
import { MediaHubController } from './media-hub.controller';
import { MediaOptimizerService } from './media-optimizer.service';
import { OtaManifestService } from './ota-manifest.service';

@Global()
@Module({
  controllers: [MediaHubController],
  providers: [
    MediaOptimizerService,
    CloudStorageService,
    OtaManifestService,
  ],
  exports: [
    MediaOptimizerService,
    CloudStorageService,
    OtaManifestService,
  ],
})
export class MediaHubModule {}
