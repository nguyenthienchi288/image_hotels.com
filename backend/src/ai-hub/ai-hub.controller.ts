import {
  Body,
  Controller,
  Delete,
  Get,
  Optional,
  Param,
  Patch,
  Post,
} from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import sharp from 'sharp';
import {
  findChromeExecutableSafe,
  resolveAppProfileDir,
  verifyRealVisibleChrome9222,
} from '../common/chrome-profile.util';
import { PromptLibraryService } from '../google-flow/prompt-library.service';
import { StorageMaintenanceService } from '../image-tools/storage-maintenance.service';
import { KeepAwakeJigglerService } from '../overnight-mode/keep-awake-jiggler.service';
import { OvernightModeService } from '../overnight-mode/overnight-mode.service';
import { AiHubService } from './ai-hub.service';
import {
  AiLoadBalancerConfig,
  AiWorkflowKey,
  AiWorkflowSwitchItem,
} from './ai-hub.types';

@Controller('api/ai-hub')
export class AiHubController {
  constructor(
    private readonly aiHubService: AiHubService,
    @Optional() private readonly moduleRef?: ModuleRef,
  ) {}

  @Get('system-diagnostics')
  async getSystemDiagnostics() {
    const storageSvc = this.moduleRef?.get(StorageMaintenanceService, {
      strict: false,
    });
    const promptLibSvc = this.moduleRef?.get(PromptLibraryService, {
      strict: false,
    });
    const overnightSvc = this.moduleRef?.get(OvernightModeService, {
      strict: false,
    });
    const jigglerSvc = this.moduleRef?.get(KeepAwakeJigglerService, {
      strict: false,
    });

    let storageCheck: Record<string, unknown>;
    try {
      const stats = storageSvc ? await storageSvc.getStorageStats() : null;
      storageCheck = stats
        ? {
            ok: true,
            totalProjectDataBytes: stats.totalProjectDataBytes,
            totalCleanableBytes: stats.totalCleanableBytes,
            totalCleanableFiles: stats.totalCleanableFiles,
            categoriesCount: stats.categories.length,
          }
        : { ok: false, error: 'StorageMaintenanceService unavailable' };
    } catch (err) {
      storageCheck = {
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      };
    }

    let promptCheck: Record<string, unknown>;
    try {
      const lib = promptLibSvc ? promptLibSvc.listTemplates() : null;
      const bedroom = lib?.templates?.find((t) => t.id === 'bedroom');
      promptCheck = lib
        ? {
            ok: true,
            totalTemplates: lib.templates.length,
            bedroomFlatnessRulePresent: /ZERO wrinkles|CRITICAL BEDDING RULE/i.test(
              bedroom?.prompt || '',
            ),
          }
        : { ok: false, error: 'PromptLibraryService unavailable' };
    } catch (err) {
      promptCheck = {
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      };
    }

    const aiStatus = this.aiHubService.getStatus();
    const gemmaModels = aiStatus.telemetry.perModelStats.filter((m) =>
      m.modelId.startsWith('gemma-4'),
    );
    const visionLiteModels = aiStatus.telemetry.perModelStats.filter(
      (m) => m.group === 'vision_lite',
    );

    const chromeExe = findChromeExecutableSafe();
    const profileDir = resolveAppProfileDir('google-flow-chrome-profile');
    const port9222 = await verifyRealVisibleChrome9222(
      'http://127.0.0.1:9222',
      profileDir,
    ).catch((err) => ({
      alive: false,
      visible: false,
      isHeadless: false,
      cdpUrl: 'http://127.0.0.1:9222',
      port: 9222,
      listeningPid: null,
      visibleHwnd: null,
      mainWindowHandle: null,
      allTabsCount: 0,
      pages: [],
      reason: 'not_running' as const,
      errorDetail: err instanceof Error ? err.message : String(err),
    }));

    const overnightEnabled = overnightSvc
      ? overnightSvc.isOvernightEnabled()
      : false;
    const jigglerStatus = jigglerSvc ? jigglerSvc.getStatus() : null;

    return {
      ok: Boolean(storageCheck.ok && promptCheck.ok && chromeExe),
      checkedAt: Date.now(),
      platform: process.platform,
      nodeVersion: process.version,
      storage: storageCheck,
      promptLibrary: promptCheck,
      aiHub: {
        masterEnabled: aiStatus.masterEnabled,
        totalKeys: aiStatus.keys.length,
        enabledKeys: aiStatus.keys.filter((k) => k.enabled).length,
        healthySlots: aiStatus.telemetry.healthySlots,
        totalSlots: aiStatus.telemetry.totalSlots,
        gemma4HealthySlots: gemmaModels.reduce((s, m) => s + m.healthySlots, 0),
        gemma4UnsupportedSlots: gemmaModels.reduce(
          (s, m) => s + m.unsupportedSlots,
          0,
        ),
        visionLiteHealthySlots: visionLiteModels.reduce(
          (s, m) => s + m.healthySlots,
          0,
        ),
      },
      chrome: {
        executablePath: chromeExe,
        executableFound: Boolean(chromeExe),
        profileDir,
        port9222,
      },
      overnightMode: {
        enabled: overnightEnabled,
        jigglerWorkerRunning: jigglerStatus?.workerRunning ?? false,
        jigglerWorkerPid: jigglerStatus?.workerPid ?? null,
        executionStateFlagsApplied:
          jigglerStatus?.executionStateFlagsApplied ?? false,
      },
      sharpEngine: {
        versions: sharp.versions,
        cache: sharp.cache(),
        concurrency: sharp.concurrency(),
      },
    };
  }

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
