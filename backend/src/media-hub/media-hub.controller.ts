import { Body, Controller, Get, Optional, Post, Res } from '@nestjs/common';
import { Response } from 'express';
import { FolderOutputMode } from '../folder-ops/folder-ops.types';
import { SqliteService } from '../database/sqlite.service';
import { AsyncJobService } from '../queue/async-job.service';
import { ImageWorkerPoolService } from '../workers/image-worker-pool.service';
import { CloudStorageService } from './cloud-storage.service';
import {
  CloudStorageConfigDto,
  CloudUploadRequestDto,
  MediaOptimizeRequestDto,
  OtaManifestRequestDto,
} from './media-hub.types';
import { MediaOptimizerService } from './media-optimizer.service';
import { OtaManifestService } from './ota-manifest.service';

@Controller('api/media-hub')
export class MediaHubController {
  constructor(
    private readonly optimizer: MediaOptimizerService,
    private readonly cloudStorage: CloudStorageService,
    private readonly otaManifest: OtaManifestService,
    @Optional() private readonly asyncJob?: AsyncJobService,
    @Optional() private readonly workerPool?: ImageWorkerPoolService,
    @Optional() private readonly sqlite?: SqliteService,
  ) {}

  @Get('status')
  getStatus() {
    return {
      ok: true,
      cloudConfig: this.cloudStorage.getMaskedConfig(),
      workerPool: this.workerPool ? this.workerPool.getPoolStats() : null,
      latestOptimizeJob: this.asyncJob
        ? this.asyncJob.getLatest('media_optimizer')
        : null,
      latestUploadJob: this.asyncJob
        ? this.asyncJob.getLatest('cloud_upload')
        : null,
      databaseTables: this.sqlite ? this.sqlite.getStats().tables : null,
    };
  }

  @Post('optimize')
  optimize(@Body() body: MediaOptimizeRequestDto) {
    return this.optimizer.optimizeFolder(body);
  }

  @Get('cloud-config')
  getCloudConfig() {
    return {
      ok: true,
      config: this.cloudStorage.getMaskedConfig(),
    };
  }

  @Post('cloud-config')
  saveCloudConfig(@Body() body: Partial<CloudStorageConfigDto>) {
    return {
      ok: true,
      config: this.cloudStorage.saveConfig(body),
    };
  }

  @Post('upload-cloud')
  uploadCloud(@Body() body: CloudUploadRequestDto) {
    return this.cloudStorage.uploadFolder(body);
  }

  @Post('generate-manifest')
  generateManifest(@Body() body: OtaManifestRequestDto) {
    return this.otaManifest.generateManifest(body);
  }

  @Post('dual-output')
  async dualOutput(
    @Body()
    body: MediaOptimizeRequestDto & {
      mode: FolderOutputMode;
      includeManifest?: boolean;
      hotelName?: string;
      propertyId?: string;
      publicBaseUrl?: string;
      zipFileName?: string;
    },
    @Res() res: Response,
  ) {
    if (body?.mode === 'zip') {
      return this.optimizer.executeDualOutput(body, res);
    }
    const result = await this.optimizer.executeDualOutput(body);
    return res.json(result);
  }
}
