import { Controller, Get, Param, Post, Query } from '@nestjs/common';
import { AsyncJobService } from './async-job.service';

@Controller('api/async-jobs')
export class AsyncJobController {
  constructor(private readonly asyncJobService: AsyncJobService) {}

  @Get()
  listLatest(@Query('limit') limitRaw?: string) {
    const limit = limitRaw ? Number(limitRaw) : 20;
    return {
      ok: true,
      jobs: this.asyncJobService.listLatestJobs(limit),
    };
  }

  @Get(':jobType/latest')
  getLatestByType(@Param('jobType') jobType: string) {
    const job = this.asyncJobService.getLatest(jobType);
    return {
      ok: true,
      found: Boolean(job),
      job,
    };
  }

  @Post(':jobType/finish-early')
  finishEarly(@Param('jobType') jobType: string) {
    const job = this.asyncJobService.requestFinishEarly(jobType);
    return {
      ok: true,
      job,
      message: 'Finish-early flag activated; current batch results preserved.',
    };
  }

  @Post(':jobType/cancel')
  cancel(@Param('jobType') jobType: string) {
    const job = this.asyncJobService.requestCancel(jobType);
    return {
      ok: true,
      job,
      message: 'Cancel flag activated.',
    };
  }
}
