import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import * as fs from 'fs';
import * as path from 'path';
import {
  AGODA_EXTRANET_DEFAULT_SELECTORS,
  AgodaExtranetSelectorMap,
} from './agoda-extranet.selectors';
import {
  GOOGLE_FLOW_DEFAULT_SELECTORS,
  GoogleFlowSelectorMap,
} from './google-flow.selectors';
import {
  MAPS_AND_OTA_DEFAULT_SELECTORS,
  MapsAndOtaSelectorMap,
} from './maps-and-ota.selectors';

export type SelectorDomain = 'googleFlow' | 'agodaExtranet' | 'mapsAndOta';

export interface SelectorBundle {
  googleFlow: GoogleFlowSelectorMap;
  agodaExtranet: AgodaExtranetSelectorMap;
  mapsAndOta: MapsAndOtaSelectorMap;
}

@Injectable()
export class SelectorRegistryService implements OnModuleInit {
  private readonly logger = new Logger(SelectorRegistryService.name);
  private readonly overridePath = path.resolve(
    process.cwd(),
    'data',
    'selectors-override.json',
  );
  private lastMtimeMs = -1;
  private cachedOverrides: Partial<SelectorBundle> = {};

  onModuleInit(): void {
    this.reloadIfChanged();
  }

  private reloadIfChanged(): void {
    try {
      if (!fs.existsSync(this.overridePath)) {
        if (this.lastMtimeMs !== 0) {
          this.lastMtimeMs = 0;
          this.cachedOverrides = {};
        }
        return;
      }
      const stat = fs.statSync(this.overridePath);
      if (stat.mtimeMs === this.lastMtimeMs) return;
      const raw = fs.readFileSync(this.overridePath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<SelectorBundle>;
      if (parsed && typeof parsed === 'object') {
        this.cachedOverrides = parsed;
        this.lastMtimeMs = stat.mtimeMs;
        this.logger.log(
          `Hot-reloaded selectors override from ${this.overridePath}`,
        );
      }
    } catch (err) {
      this.logger.warn(
        `Failed to parse selectors-override.json: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }

  getAllSelectors(): SelectorBundle {
    this.reloadIfChanged();
    return {
      googleFlow: {
        ...GOOGLE_FLOW_DEFAULT_SELECTORS,
        ...(this.cachedOverrides.googleFlow || {}),
      },
      agodaExtranet: {
        ...AGODA_EXTRANET_DEFAULT_SELECTORS,
        ...(this.cachedOverrides.agodaExtranet || {}),
      },
      mapsAndOta: {
        ...MAPS_AND_OTA_DEFAULT_SELECTORS,
        ...(this.cachedOverrides.mapsAndOta || {}),
      },
    };
  }

  getGoogleFlow(): GoogleFlowSelectorMap {
    return this.getAllSelectors().googleFlow;
  }

  getAgodaExtranet(): AgodaExtranetSelectorMap {
    return this.getAllSelectors().agodaExtranet;
  }

  getMapsAndOta(): MapsAndOtaSelectorMap {
    return this.getAllSelectors().mapsAndOta;
  }

  saveOverrides(overrides: Partial<SelectorBundle>): SelectorBundle {
    const dir = path.dirname(this.overridePath);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      this.overridePath,
      JSON.stringify(overrides || {}, null, 2),
      'utf8',
    );
    this.lastMtimeMs = -1;
    this.reloadIfChanged();
    return this.getAllSelectors();
  }
}
