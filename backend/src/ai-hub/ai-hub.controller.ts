import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
} from '@nestjs/common';
import { AiHubService } from './ai-hub.service';
import {
  AiLoadBalancerConfig,
  AiWorkflowKey,
  AiWorkflowSwitchItem,
} from './ai-hub.types';

@Controller('api/ai-hub')
export class AiHubController {
  constructor(private readonly aiHubService: AiHubService) {}

  @Get('status')
  getStatus() {
    return this.aiHubService.getStatus();
  }

  @Patch('settings')
  updateSettings(
    @Body()
    body: {
      masterEnabled?: boolean;
      loadBalancer?: Partial<AiLoadBalancerConfig>;
      workflowSwitches?: Partial<
        Record<AiWorkflowKey, Partial<AiWorkflowSwitchItem>>
      >;
    },
  ) {
    return this.aiHubService.updateSettings(body);
  }

  @Post('settings/reset')
  resetLoadBalancer() {
    return this.aiHubService.resetLoadBalancerSettings();
  }

  @Patch('workflows/:workflowKey')
  updateWorkflowSwitch(
    @Param('workflowKey') workflowKey: AiWorkflowKey,
    @Body() body: Partial<AiWorkflowSwitchItem>,
  ) {
    return this.aiHubService.updateWorkflowSwitch(workflowKey, body);
  }

  @Post('keys')
  addKey(
    @Body()
    body: {
      label?: string;
      apiKey: string;
      projectNumber?: string;
    },
  ) {
    return this.aiHubService.addKey(body);
  }

  @Patch('keys/:id')
  toggleKey(
    @Param('id') id: string,
    @Body() body: { enabled?: boolean; label?: string },
  ) {
    return this.aiHubService.toggleKey(id, body);
  }

  @Delete('keys/:id')
  removeKey(@Param('id') id: string) {
    return this.aiHubService.removeKey(id);
  }

  @Post('test-keys')
  testKeys() {
    return this.aiHubService.testKeys();
  }
}
