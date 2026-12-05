import { Global, Module } from '@nestjs/common';
import { AsyncJobController } from './async-job.controller';
import { AsyncJobService } from './async-job.service';

@Global()
@Module({
  controllers: [AsyncJobController],
  providers: [AsyncJobService],
  exports: [AsyncJobService],
})
export class AsyncJobModule {}
