import { Body, Controller, Delete, Get, Param, Post } from '@nestjs/common';
import { ActivityLogService } from './activity-log.service';
import { CreateActivityLogDto } from './activity-log.types';

@Controller('api/activity-log')
export class ActivityLogController {
  constructor(private readonly activityLogService: ActivityLogService) {}

  @Get()
  list() {
    return this.activityLogService.list();
  }

  @Post()
  record(@Body() body: CreateActivityLogDto) {
    return this.activityLogService.record(body || { step: 'step2', toolName: 'Tool' });
  }

  @Delete(':id')
  removeOne(@Param('id') id: string) {
    return this.activityLogService.removeById(id);
  }

  @Delete()
  clearAll() {
    return this.activityLogService.clearAll();
  }
}
