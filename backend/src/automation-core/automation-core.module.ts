import { Global, Module } from '@nestjs/common';
import { AuthenticatedApiReplayService } from './authenticated-api-replay.service';
import { AutomationCoreController } from './automation-core.controller';
import { BrowserEngineAdapterFactory } from './browser-engine.adapter';
import { FailureTraceRecorderService } from './failure-trace-recorder.service';

@Global()
@Module({
  controllers: [AutomationCoreController],
  providers: [
    AuthenticatedApiReplayService,
    FailureTraceRecorderService,
    BrowserEngineAdapterFactory,
  ],
  exports: [
    AuthenticatedApiReplayService,
    FailureTraceRecorderService,
    BrowserEngineAdapterFactory,
  ],
})
export class AutomationCoreModule {}
