import { Module } from '@nestjs/common';
import { ImageToolsModule } from '../image-tools/image-tools.module';
import { FlowFallbackStoreService } from './flow-fallback-store.service';
import { GoogleFlowController } from './google-flow.controller';
import { GoogleFlowGateway } from './google-flow.gateway';
import { GoogleFlowService } from './google-flow.service';
import { MultiFolderUltraController } from './multi-folder-ultra.controller';
import { MultiFolderUltraService } from './multi-folder-ultra.service';
import { NanoBananaApiController } from './nano-banana-api.controller';
import { NanoBananaApiService } from './nano-banana-api.service';
import { PromptLibraryController } from './prompt-library.controller';
import { PromptLibraryService } from './prompt-library.service';

@Module({
  imports: [ImageToolsModule],
  controllers: [
    GoogleFlowController,
    PromptLibraryController,
    NanoBananaApiController,
    MultiFolderUltraController,
  ],
  providers: [
    GoogleFlowService,
    GoogleFlowGateway,
    FlowFallbackStoreService,
    PromptLibraryService,
    NanoBananaApiService,
    MultiFolderUltraService,
  ],
  exports: [GoogleFlowService, MultiFolderUltraService],
})
export class GoogleFlowModule {}
