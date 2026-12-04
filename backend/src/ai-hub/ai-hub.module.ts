import { Global, Module } from '@nestjs/common';
import { AiHubController } from './ai-hub.controller';
import { AiHubService } from './ai-hub.service';

@Global()
@Module({
  controllers: [AiHubController],
  providers: [AiHubService],
  exports: [AiHubService],
})
export class AiHubModule {}
