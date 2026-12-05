import { Global, Module } from '@nestjs/common';
import { KeepAwakeJigglerService } from './keep-awake-jiggler.service';
import { OvernightModeController } from './overnight-mode.controller';
import { OvernightModeGateway } from './overnight-mode.gateway';
import { OvernightModeService } from './overnight-mode.service';
import { OvernightQueueService } from './overnight-queue.service';

@Global()
@Module({
  controllers: [OvernightModeController],
  providers: [
    KeepAwakeJigglerService,
    OvernightModeService,
    OvernightQueueService,
    OvernightModeGateway,
  ],
  exports: [
    OvernightModeService,
    KeepAwakeJigglerService,
    OvernightQueueService,
  ],
})
export class OvernightModeModule {}
