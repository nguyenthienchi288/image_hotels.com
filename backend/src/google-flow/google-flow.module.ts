import { Module } from '@nestjs/common';
import { FlowFallbackStoreService } from './flow-fallback-store.service';
import { GoogleFlowController } from './google-flow.controller';
import { GoogleFlowGateway } from './google-flow.gateway';
import { GoogleFlowService } from './google-flow.service';

@Module({
  controllers: [GoogleFlowController],
  providers: [GoogleFlowService, GoogleFlowGateway, FlowFallbackStoreService],
})
export class GoogleFlowModule {}
