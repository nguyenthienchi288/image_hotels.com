import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import * as fs from 'fs';
import * as path from 'path';
import { SqliteService } from './sqlite.service';

@Injectable()
export class MigrationService implements OnModuleInit {
  private readonly logger = new Logger(MigrationService.name);

  constructor(private readonly sqlite: SqliteService) {}

  onModuleInit(): void {
    this.migrateJsonStores();
  }

  migrateJsonStores(): {
    migratedKeys: string[];
    quotaSlotsMigrated: number;
    activityLogsMigrated: number;
  } {
    const migratedKeys: string[] = [];
    let quotaSlotsMigrated = 0;
    let activityLogsMigrated = 0;
    const dataDir = this.sqlite.dataDir;

    const kvMappings: Array<{ file: string; key: string }> = [
      { file: 'ai-hub-settings.json', key: 'ai_hub_settings' },
      { file: 'api-keys.json', key: 'api_keys' },
      { file: 'overnight-settings.json', key: 'overnight_settings' },
      { file: 'custom-prompts.json', key: 'custom_prompts' },
      { file: 'morning-reports.json', key: 'morning_reports' },
    ];

    for (const mapping of kvMappings) {
      const filePath = path.join(dataDir, mapping.file);
      if (!fs.existsSync(filePath)) continue;
      try {
        const raw = fs.readFileSync(filePath, 'utf8');
        const parsed = JSON.parse(raw);
        if (parsed !== null && parsed !== undefined) {
          this.sqlite.setKv(mapping.key, parsed);
          migratedKeys.push(mapping.key);
        }
      } catch (err) {
        this.logger.warn(
          `Skipped KV migration for ${mapping.file}: ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      }
    }

    const quotaPath = path.join(dataDir, 'quota-ledger.json');
    if (fs.existsSync(quotaPath)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(quotaPath, 'utf8')) as {
          dateKey?: string;
          slots?: Record<
            string,
            {
              dailyRequests?: number;
              dailyTokens?: number;
              cooldownUntil?: number;
            }
          >;
        };
        const dayKey =
          parsed?.dateKey || new Date().toISOString().slice(0, 10);
        const slots = parsed?.slots || {};
        this.sqlite.execTransaction(() => {
          for (const [slotId, slotVal] of Object.entries(slots)) {
            this.sqlite.upsertQuotaSlot({
              slotId,
              dayKey,
              requestCount: Number(slotVal?.dailyRequests || 0),
              tokenCount: Number(slotVal?.dailyTokens || 0),
              cooldownUntil: Number(slotVal?.cooldownUntil || 0),
            });
            quotaSlotsMigrated += 1;
          }
        });
      } catch (err) {
        this.logger.warn(
          `Skipped quota-ledger migration: ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      }
    }

    const activityCandidates = ['activity-history.json', 'activity-log.json'];
    for (const filename of activityCandidates) {
      const actPath = path.join(dataDir, filename);
      if (!fs.existsSync(actPath)) continue;
      try {
        const parsed = JSON.parse(fs.readFileSync(actPath, 'utf8'));
        if (!Array.isArray(parsed)) continue;
        this.sqlite.execTransaction(() => {
          for (const entry of parsed) {
            if (!entry || typeof entry !== 'object') continue;
            const rec = entry as Record<string, unknown>;
            const id = String(
              rec.id ||
                `act_mig_${rec.createdAt || Date.now()}_${activityLogsMigrated}`,
            );
            this.sqlite.upsertActivityLog({
              id,
              category: String(rec.step || rec.category || 'general'),
              title: String(rec.targetName || rec.toolName || 'Task'),
              summary: String(rec.statsText || rec.inputSummary || ''),
              metadataJson: JSON.stringify(rec),
              createdAt: Number(rec.createdAt || Date.now()),
            });
            activityLogsMigrated += 1;
          }
        });
      } catch (err) {
        this.logger.warn(
          `Skipped activity log migration for ${filename}: ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      }
    }

    this.logger.log(
      `Migration completed: kv=${migratedKeys.length}, quotaSlots=${quotaSlotsMigrated}, activityLogs=${activityLogsMigrated}`,
    );
    return { migratedKeys, quotaSlotsMigrated, activityLogsMigrated };
  }
}
