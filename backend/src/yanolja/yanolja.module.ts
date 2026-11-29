import { Module } from '@nestjs/common';
import { ImageToolsModule } from '../image-tools/image-tools.module';
import { YanoljaController } from './yanolja.controller';
import { YanoljaGateway } from './yanolja.gateway';
import { YanoljaService } from './yanolja.service';

@Module({
  imports: [ImageToolsModule],
  controllers: [YanoljaController],
  providers: [YanoljaService, YanoljaGateway],
  exports: [YanoljaService, YanoljaGateway],
})
export class YanoljaModule {}
