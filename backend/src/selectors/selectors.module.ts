import { Global, Module } from '@nestjs/common';
import { SelectorRegistryService } from './selector-registry.service';

@Global()
@Module({
  providers: [SelectorRegistryService],
  exports: [SelectorRegistryService],
})
export class SelectorsModule {}
