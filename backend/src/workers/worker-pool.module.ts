import { Global, Module } from '@nestjs/common';
import { ImageWorkerPoolService } from './image-worker-pool.service';

@Global()
@Module({
  providers: [ImageWorkerPoolService],
  exports: [ImageWorkerPoolService],
})
export class WorkerPoolModule {}
