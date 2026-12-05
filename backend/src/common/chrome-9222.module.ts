import { Global, Module } from '@nestjs/common';
import { Chrome9222ManagerService } from './chrome-9222-manager.service';

@Global()
@Module({
  providers: [Chrome9222ManagerService],
  exports: [Chrome9222ManagerService],
})
export class Chrome9222Module {}
