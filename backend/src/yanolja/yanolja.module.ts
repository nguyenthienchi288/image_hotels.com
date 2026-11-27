import { Module } from '@nestjs/common';
import { YanoljaController } from './yanolja.controller';
import { YanoljaGateway } from './yanolja.gateway';
import { YanoljaService } from './yanolja.service';

@Module({
  controllers: [YanoljaController],
  providers: [YanoljaService, YanoljaGateway],
})
export class YanoljaModule {}
