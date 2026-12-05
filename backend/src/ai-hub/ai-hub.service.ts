import {
  BadRequestException,
  Injectable,
  Logger,
  OnModuleDestroy,
  Optional,
} from '@nestjs/common';
import axios from 'axios';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { SqliteService } from '../database/sqlite.service';
import { OvernightModeService } from '../overnight-mode/overnight-mode.service';
import {
  AiGenerateJsonOptions,
  AiGenerateJsonResult,
  AiHubDisabledError,
  AiHubKeyHealthResult,
  AiHubKeyInfo,
  AiHubKeyTelemetry,
  AiHubModelTelemetry,
  AiHubSettings,
  AiHubStatusResponse,
  AiHubTelemetry,
  AiHubTestKeysResponse,
  AiLoadBalancerConfig,
  AiLoadBalancerStrategy,
  AiModelSpec,
  AiPersistedKeyRecord,
  AiProviderType,
  AiTaskProfile,
  AiWorkflowKey,
  AiWorkflowLoadPreference,
  AiWorkflowSwitchItem,
  ALL_AI_WORKFLOW_KEYS,
  DEFAULT_LOAD_BALANCER_CONFIG,
  DEFAULT_WORKFLOW_SWITCHES,
} from './ai-hub.types';

/**
 * 10 Models grouped across `vision_lite` (3), `vision_standard` (5), and `text_only` (2).
 */
export const AI_HUB_MODEL_SPECS: AiModelSpec[] = [
  // Group 1: vision_lite (high RPM, low token cost)
  {
    id: 'gemini-3.5-flash-lite',
    shortLabel: '3.5-lite',
    aliases: ['gemini-3.5-flash-lite'],
    group: 'vision_lite',
    tier: 1,
    taskType: 'vision',
    rpmLimit: 15,
    baseTpmLimit: 250000,
    supportsThinkingBudget: true,
    supportsJsonMimeType: true,
  },
  {
    id: 'gemini-3.1-flash-lite',
    shortLabel: '3.1-lite',
    aliases: ['gemini-3.1-flash-lite-preview', 'gemini-3.1-flash-lite'],
    group: 'vision_lite',
    tier: 1,
    taskType: 'vision',
    rpmLimit: 15,
    baseTpmLimit: 250000,
    supportsThinkingBudget: true,
    supportsJsonMimeType: true,
  },
  {
    id: 'gemini-2.5-flash-lite',
    shortLabel: 'flash-lite',
    aliases: ['gemini-flash-lite-latest', 'gemini-2.5-flash-lite'],
    group: 'vision_lite',
    tier: 1,
    taskType: 'vision',
    rpmLimit: 10,
    baseTpmLimit: 250000,
    supportsThinkingBudget: true,
    supportsJsonMimeType: true,
  },
  // Group 2: vision_standard (high detail accuracy)
  {
    id: 'gemini-3.8-flash',
    shortLabel: '3.8-flash',
    aliases: ['gemini-3.8-flash', 'gemini-3.7-flash'],
    group: 'vision_standard',
    tier: 2,
    taskType: 'vision',
    rpmLimit: 5,
    baseTpmLimit: 250000,
    supportsThinkingBudget: true,
    supportsJsonMimeType: true,
  },
  {
    id: 'gemini-3.6-flash',
    shortLabel: '3.6-flash',
    aliases: ['gemini-3.6-flash'],
    group: 'vision_standard',
    tier: 2,
    taskType: 'vision',
    rpmLimit: 5,
    baseTpmLimit: 250000,
    supportsThinkingBudget: true,
    supportsJsonMimeType: true,
  },
  {
    id: 'gemini-3-flash',
    shortLabel: '3-flash',
    aliases: ['gemini-3-flash-preview', 'gemini-3-flash'],
    group: 'vision_standard',
    tier: 2,
    taskType: 'vision',
    rpmLimit: 5,
    baseTpmLimit: 250000,
    supportsThinkingBudget: true,
    supportsJsonMimeType: true,
  },
  {
    id: 'gemini-2.5-flash',
    shortLabel: '3.5-flash',
    aliases: ['gemini-3.5-flash', 'gemini-2.5-flash', 'gemini-flash-latest'],
    group: 'vision_standard',
    tier: 2,
    taskType: 'vision',
    rpmLimit: 5,
    baseTpmLimit: 250000,
    supportsThinkingBudget: true,
    supportsJsonMimeType: true,
  },
  {
    id: 'gemini-4-hydrogen',
    shortLabel: '4-hydrogen',
    aliases: ['gemini-4-hydrogen', 'gemini-3.7-flash'],
    group: 'vision_standard',
    tier: 2,
    taskType: 'vision',
    rpmLimit: 5,
    baseTpmLimit: 250000,
    supportsThinkingBudget: true,
    supportsJsonMimeType: true,
  },
  // Group 3: text_only (Gemma 4 30 RPM / 16K TPM for translation/text tasks)
  {
    id: 'gemma-4-26b-it',
    shortLabel: 'gemma4-26b',
    aliases: ['gemma-4-26b-a4b-it', 'gemma-4-26b-it'],
    group: 'text_only',
    tier: 1,
    taskType: 'text',
    rpmLimit: 30,
    baseTpmLimit: 16000,
    supportsThinkingBudget: false,
    supportsJsonMimeType: false,
  },
  {
    id: 'gemma-4-31b-it',
    shortLabel: 'gemma4-31b',
    aliases: ['gemma-4-31b-it'],
    group: 'text_only',
    tier: 1,
    taskType: 'text',
    rpmLimit: 30,
    baseTpmLimit: 16000,
    supportsThinkingBudget: false,
    supportsJsonMimeType: false,
  },
];

interface MatrixSlotState {
  slotId: string;
  keyId: string;
  modelId: string;
  spec: AiModelSpec;
  activeModelId: string;
  aliasIndex: number;
  unsupported404: boolean;
  timestamps60s: number[];
  tokens60s: Array<{ ts: number; tokens: number }>;
  inFlight: number;
  lastUsedAt: number;
  cooldownUntil: number;
  cooldownReason?: string;
  dailyRequests: number;
  dailyTokens: number;
  disableThinkingConfig: boolean;
  totalSuccess: number;
  totalErrors: number;
  lastError?: string;
  preferredProvider?: AiProviderType;
  disabledProviders: Set<AiProviderType>;
}

interface QuotaLedgerFile {
  dateKey: string;
  slots: Record<
    string,
    {
      dailyRequests: number;
      dailyTokens: number;
      totalSuccess: number;
      totalErrors: number;
    }
  >;
}

interface ActiveKeyDescriptor {
  id: string;
  label: string;
  maskedKey: string;
  apiKey: string;
  keyType: 'vertex_aq' | 'aiza' | 'other';
  projectNumber?: string;
  enabled: boolean;
}

const WINDOW_MS = 60_000;

export function resolveAiHubDataDir(): string {
  const cwd = process.cwd();
  const rootBackendData = path.resolve(cwd, 'backend', 'data');
  if (
    fs.existsSync(path.resolve(cwd, 'backend', 'package.json')) ||
    fs.existsSync(rootBackendData)
  ) {
    return rootBackendData;
  }
  return path.resolve(cwd, 'data');
}

export function extractJsonFromAiText(raw: string): unknown {
  const cleaned = (raw || '')
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  if (!cleaned) return null;
  try {
    return JSON.parse(cleaned);
  } catch {
    const arrStart = cleaned.indexOf('[');
    const arrEnd = cleaned.lastIndexOf(']');
    if (arrStart >= 0 && arrEnd > arrStart) {
      return JSON.parse(cleaned.slice(arrStart, arrEnd + 1));
    }
    const objStart = cleaned.indexOf('{');
    const objEnd = cleaned.lastIndexOf('}');
    if (objStart >= 0 && objEnd > objStart) {
      return JSON.parse(cleaned.slice(objStart, objEnd + 1));
    }
    throw new Error('Phản hồi từ Gemini không phải JSON hợp lệ.');
  }
}

@Injectable()
export class AiHubService implements OnModuleDestroy {
  private readonly logger = new Logger(AiHubService.name);
  private readonly dataDir = resolveAiHubDataDir();
  private readonly settingsFilePath = path.join(
    this.dataDir,
    'ai-hub-settings.json',
  );
  private readonly legacyKeysFilePath = path.join(this.dataDir, 'api-keys.json');
  private readonly ledgerFilePath = path.join(this.dataDir, 'quota-ledger.json');

  private settings: AiHubSettings;
  private ledgerDateKey: string = this.getLocalDateKey();
  private readonly slots = new Map<string, MatrixSlotState>();
  private readonly modelCongestedUntil = new Map<string, number>();
  private persistLedgerTimer: NodeJS.Timeout | null = null;
  private roundRobinCursor = 0;

  // Global concurrency gate
  private globalInFlight = 0;
  private globalWaiters: Array<() => void> = [];

  constructor(
    @Optional() private readonly overnightMode?: OvernightModeService,
    @Optional() private readonly sqlite?: SqliteService,
  ) {
    this.settings = this.loadOrSeedSettings();
    this.loadLedger();
    this.syncKeyRecordsToLegacyStore();
  }

  onModuleDestroy(): void {
    if (this.persistLedgerTimer) {
      clearTimeout(this.persistLedgerTimer);
      this.persistLedgerTimer = null;
    }
    this.writeLedgerSync();
  }

  private getLocalDateKey(now = new Date()): string {
    const y = now.getFullYear();
    const m = String(now.getMonth() + 1).padStart(2, '0');
    const d = String(now.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  detectKeyType(key?: string): 'vertex_aq' | 'aiza' | 'other' | 'none' {
    const clean = (key || '').trim();
    if (!clean) return 'none';
    if (clean.startsWith('AQ.')) return 'vertex_aq';
    if (clean.startsWith('AIza')) return 'aiza';
    return 'other';
  }

  maskKey(key?: string): string {
    const clean = (key || '').trim();
    if (!clean) return '';
    if (clean.length <= 12) return `${clean.slice(0, 4)}***`;
    return `${clean.slice(0, 8)}...${clean.slice(-5)}`;
  }

  getDefaultProjectNumber(): string {
    const k1 = this.settings.keys.find((r) => r.projectNumber);
    if (k1?.projectNumber) return k1.projectNumber;
    return (process.env.GEMINI_PROJECT_NUMBER || '').trim();
  }

  getKeyCacheHash(apiKey: string, projectNumber?: string): string {
    const cleanProj = (projectNumber || '').trim();
    return crypto
      .createHash('sha256')
      .update(`${apiKey.trim()}::${cleanProj}`)
      .digest('hex')
      .slice(0, 16);
  }

  // ==================== SETTINGS & KEY STORE PERSISTENCE ====================

  private clampLoadBalancer(
    raw?: Partial<AiLoadBalancerConfig>,
  ): AiLoadBalancerConfig {
    const base = DEFAULT_LOAD_BALANCER_CONFIG;
    const validStrategies: AiLoadBalancerStrategy[] = [
      'weighted_smooth',
      'strict_round_robin',
      'eco_lite_first',
      'high_accuracy',
    ];
    const strategy = validStrategies.includes(
      raw?.strategy as AiLoadBalancerStrategy,
    )
      ? (raw!.strategy as AiLoadBalancerStrategy)
      : base.strategy;

    const safetyCapPercent = Math.min(
      90,
      Math.max(
        35,
        Math.round(Number(raw?.safetyCapPercent ?? base.safetyCapPercent) || 65),
      ),
    );
    const globalMaxConcurrency = Math.min(
      8,
      Math.max(
        1,
        Math.round(
          Number(raw?.globalMaxConcurrency ?? base.globalMaxConcurrency) || 3,
        ),
      ),
    );
    const rawPacing = Number(raw?.pacingScale ?? base.pacingScale);
    const pacingScale: 0.5 | 1 | 1.5 =
      rawPacing <= 0.7 ? 0.5 : rawPacing >= 1.25 ? 1.5 : 1;

    const cooldownOnErrorSec = Math.min(
      120,
      Math.max(
        10,
        Math.round(
          Number(raw?.cooldownOnErrorSec ?? base.cooldownOnErrorSec) || 30,
        ),
      ),
    );
    const dailyCooldownMin = Math.min(
      180,
      Math.max(
        5,
        Math.round(Number(raw?.dailyCooldownMin ?? base.dailyCooldownMin) || 45),
      ),
    );

    const validModelIds = new Set(AI_HUB_MODEL_SPECS.map((m) => m.id));
    const disabledModels = Array.isArray(raw?.disabledModels)
      ? Array.from(
          new Set(
            raw!.disabledModels
              .map((s) => String(s || '').trim())
              .filter((s) => validModelIds.has(s)),
          ),
        )
      : [];

    return {
      strategy,
      safetyCapPercent,
      globalMaxConcurrency,
      pacingScale,
      cooldownOnErrorSec,
      dailyCooldownMin,
      autoFallbackOffline:
        typeof raw?.autoFallbackOffline === 'boolean'
          ? raw.autoFallbackOffline
          : base.autoFallbackOffline,
      disabledModels,
    };
  }

  private normalizeWorkflowSwitches(
    raw?: Partial<Record<AiWorkflowKey, Partial<AiWorkflowSwitchItem>>>,
  ): Record<AiWorkflowKey, AiWorkflowSwitchItem> {
    const out = {} as Record<AiWorkflowKey, AiWorkflowSwitchItem>;
    const validPrefs: AiWorkflowLoadPreference[] = [
      'auto',
      'eco',
      'balanced',
      'high_accuracy',
    ];
    for (const wk of ALL_AI_WORKFLOW_KEYS) {
      const def = DEFAULT_WORKFLOW_SWITCHES[wk];
      const inc = raw?.[wk];
      out[wk] = {
        enabled:
          typeof inc?.enabled === 'boolean' ? inc.enabled : def.enabled,
        loadPreference: validPrefs.includes(
          inc?.loadPreference as AiWorkflowLoadPreference,
        )
          ? (inc!.loadPreference as AiWorkflowLoadPreference)
          : def.loadPreference,
      };
    }
    return out;
  }

  private sanitizeKeyRecords(
    records: AiPersistedKeyRecord[],
  ): AiPersistedKeyRecord[] {
    const seenKeys = new Set<string>();
    const out: AiPersistedKeyRecord[] = [];
    for (const rec of records) {
      const cleanApiKey = String(rec.apiKey || '').trim();
      if (!cleanApiKey || seenKeys.has(cleanApiKey)) continue;
      seenKeys.add(cleanApiKey);
      const cleanProj = String(rec.projectNumber || '').trim() || undefined;
      out.push({
        id:
          String(rec.id || '').trim() ||
          `key_${crypto.createHash('sha1').update(cleanApiKey).digest('hex').slice(0, 8)}`,
        label: String(rec.label || '').trim() || 'API Key',
        apiKey: cleanApiKey,
        projectNumber: cleanProj,
        enabled: rec.enabled !== false,
        createdAt: Number(rec.createdAt) || Date.now(),
        lastTestedAt: rec.lastTestedAt,
        lastTestOk: rec.lastTestOk,
        lastTestLatencyMs: rec.lastTestLatencyMs,
        lastTestModel: rec.lastTestModel,
        lastTestError: rec.lastTestError,
      });
    }
    return out;
  }

  private collectEnvAndLegacyKeys(): AiPersistedKeyRecord[] {
    const collected: AiPersistedKeyRecord[] = [];

    // 1. Seed from legacy api-keys.json if present (preserves labels & stats)
    try {
      if (fs.existsSync(this.legacyKeysFilePath)) {
        const parsed = JSON.parse(
          fs.readFileSync(this.legacyKeysFilePath, 'utf8'),
        ) as { keys?: AiPersistedKeyRecord[] };
        if (Array.isArray(parsed?.keys)) {
          collected.push(...parsed.keys);
        }
      }
    } catch {
      // ignore corrupted legacy store
    }

    // 2. Seed from env vars
    const defaultProj = (process.env.GEMINI_PROJECT_NUMBER || '').trim();
    const envPairs: Array<{ id: string; label: string; raw?: string; proj?: string }> =
      [
        {
          id: 'key_personal',
          label: 'Key Cá nhân',
          raw: process.env.GEMINI_API_KEY_PERSONAL,
        },
        {
          id: 'key1',
          label: defaultProj
            ? `Key 1 - Project ${defaultProj}`
            : 'Key 1',
          raw: process.env.GEMINI_API_KEY,
          proj: defaultProj || undefined,
        },
        { id: 'key2', label: 'Key 2', raw: process.env.GEMINI_API_KEY_2 },
        { id: 'key3', label: 'Key 3', raw: process.env.GEMINI_API_KEY_3 },
        { id: 'key4', label: 'Key 4', raw: process.env.GEMINI_API_KEY_4 },
        { id: 'key5', label: 'Key 5', raw: process.env.GEMINI_API_KEY_5 },
      ];

    for (const item of envPairs) {
      const k = (item.raw || '').trim();
      if (!k) continue;
      collected.push({
        id: item.id,
        label: item.label,
        apiKey: k,
        projectNumber: item.proj,
        enabled: true,
        createdAt: Date.now(),
      });
    }

    const csvRaw = (process.env.GEMINI_API_KEYS || '').trim();
    if (csvRaw) {
      const parts = csvRaw
        .split(/[\s,;]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      parts.forEach((k, idx) => {
        const defaultKey = (process.env.GEMINI_API_KEY || '').trim();
        const attachProj = k === defaultKey && defaultProj ? defaultProj : undefined;
        collected.push({
          id: idx === 0 ? 'key_personal' : `key_pool_${idx}`,
          label: idx === 0 ? 'Key Cá nhân' : `Key Pool #${idx + 1}`,
          apiKey: k,
          projectNumber: attachProj,
          enabled: true,
          createdAt: Date.now(),
        });
      });
    }

    return this.sanitizeKeyRecords(collected);
  }

  private loadOrSeedSettings(): AiHubSettings {
    let loaded: Partial<AiHubSettings> | null = null;
    try {
      fs.mkdirSync(this.dataDir, { recursive: true });
      if (fs.existsSync(this.settingsFilePath)) {
        loaded = JSON.parse(
          fs.readFileSync(this.settingsFilePath, 'utf8'),
        ) as Partial<AiHubSettings>;
      }
    } catch {
      loaded = null;
    }

    const mergedKeys = this.sanitizeKeyRecords([
      ...(Array.isArray(loaded?.keys) ? loaded!.keys : []),
      ...this.collectEnvAndLegacyKeys(),
    ]);

    const normalized: AiHubSettings = {
      version: 1,
      masterEnabled:
        typeof loaded?.masterEnabled === 'boolean'
          ? loaded.masterEnabled
          : true,
      loadBalancer: this.clampLoadBalancer(loaded?.loadBalancer),
      workflowSwitches: this.normalizeWorkflowSwitches(
        loaded?.workflowSwitches,
      ),
      keys: mergedKeys,
    };

    this.saveSettingsSync(normalized);
    return normalized;
  }

  private saveSettingsSync(target: AiHubSettings = this.settings): void {
    try {
      fs.mkdirSync(this.dataDir, { recursive: true });
      fs.writeFileSync(
        this.settingsFilePath,
        JSON.stringify(target, null, 2),
        'utf8',
      );
      this.sqlite?.setKv('ai_hub_settings', target);
    } catch (err) {
      this.logger.warn(
        `Không thể lưu ai-hub-settings.json: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }

  private syncKeyRecordsToLegacyStore(): void {
    try {
      fs.mkdirSync(this.dataDir, { recursive: true });
      const payload = { version: 2, keys: this.settings.keys };
      fs.writeFileSync(
        this.legacyKeysFilePath,
        JSON.stringify(payload, null, 2),
        'utf8',
      );
      this.sqlite?.setKv('api_keys', payload);
    } catch {
      // ignore
    }
  }

  private ensureCurrentDayLedger(): void {
    const today = this.getLocalDateKey();
    if (today !== this.ledgerDateKey) {
      this.ledgerDateKey = today;
      for (const s of this.slots.values()) {
        s.dailyRequests = 0;
        s.dailyTokens = 0;
        s.totalSuccess = 0;
        s.totalErrors = 0;
        if (s.cooldownReason === 'daily_quota') {
          s.cooldownUntil = 0;
          s.cooldownReason = undefined;
        }
      }
      this.writeLedgerSync();
    }
  }

  private loadLedger(): void {
    const today = this.getLocalDateKey();
    this.ledgerDateKey = today;
    try {
      if (!fs.existsSync(this.ledgerFilePath)) return;
      const parsed = JSON.parse(
        fs.readFileSync(this.ledgerFilePath, 'utf8'),
      ) as QuotaLedgerFile;
      if (!parsed || parsed.dateKey !== today || !parsed.slots) return;

      const bySlotId = parsed.slots;
      for (const [slotId, saved] of Object.entries(bySlotId)) {
        const sepIdx = slotId.indexOf('::');
        if (sepIdx <= 0) continue;
        const keyId = slotId.slice(0, sepIdx);
        const modelId = slotId.slice(sepIdx + 2);
        const spec = AI_HUB_MODEL_SPECS.find((m) => m.id === modelId);
        if (!spec) continue;
        const slot = this.getOrCreateSlot(keyId, spec);
        slot.dailyRequests = Number(saved.dailyRequests) || 0;
        slot.dailyTokens = Number(saved.dailyTokens) || 0;
        slot.totalSuccess = Number(saved.totalSuccess) || 0;
        slot.totalErrors = Number(saved.totalErrors) || 0;
      }
    } catch {
      // fresh ledger
    }
  }

  private schedulePersistLedger(): void {
    if (this.persistLedgerTimer) return;
    this.persistLedgerTimer = setTimeout(() => {
      this.persistLedgerTimer = null;
      this.writeLedgerSync();
    }, 1000);
    if (typeof this.persistLedgerTimer.unref === 'function') {
      this.persistLedgerTimer.unref();
    }
  }

  private writeLedgerSync(): void {
    try {
      fs.mkdirSync(this.dataDir, { recursive: true });
      const data: QuotaLedgerFile = {
        dateKey: this.ledgerDateKey,
        slots: {},
      };
      for (const s of this.slots.values()) {
        if (
          s.dailyRequests > 0 ||
          s.dailyTokens > 0 ||
          s.totalSuccess > 0 ||
          s.totalErrors > 0
        ) {
          data.slots[s.slotId] = {
            dailyRequests: s.dailyRequests,
            dailyTokens: s.dailyTokens,
            totalSuccess: s.totalSuccess,
            totalErrors: s.totalErrors,
          };
        }
      }
      fs.writeFileSync(
        this.ledgerFilePath,
        JSON.stringify(data, null, 2),
        'utf8',
      );
      if (this.sqlite) {
        for (const s of this.slots.values()) {
          if (
            s.dailyRequests > 0 ||
            s.dailyTokens > 0 ||
            s.totalSuccess > 0 ||
            s.totalErrors > 0 ||
            s.cooldownUntil > 0
          ) {
            this.sqlite.upsertQuotaSlot({
              slotId: s.slotId,
              dayKey: this.ledgerDateKey,
              requestCount: s.dailyRequests,
              tokenCount: s.dailyTokens,
              cooldownUntil: s.cooldownUntil,
            });
          }
        }
      }
    } catch {
      // ignore disk failure
    }
  }

  // ==================== SWITCHES & WORKFLOW ORCHESTRATION CHECK ====================

  private toDescriptor(rec: AiPersistedKeyRecord): ActiveKeyDescriptor {
    const t = this.detectKeyType(rec.apiKey);
    return {
      id: rec.id,
      label: rec.label,
      maskedKey: this.maskKey(rec.apiKey),
      apiKey: rec.apiKey,
      keyType: t === 'none' ? 'other' : t,
      projectNumber: rec.projectNumber,
      enabled: rec.enabled,
    };
  }

  resolveEffectiveKey(overrideKey?: string): string {
    const manual = (overrideKey || '').trim();
    if (manual) return manual;
    const enabled = this.settings.keys.find((r) => r.enabled);
    return enabled?.apiKey || this.settings.keys[0]?.apiKey || '';
  }

  getActiveKeyDescriptors(overrideKey?: string): ActiveKeyDescriptor[] {
    const manual = (overrideKey || '').trim();
    const enabledRecords = this.settings.keys.filter((r) => r.enabled);
    if (manual) {
      const matched = this.settings.keys.find((r) => r.apiKey === manual);
      if (matched && enabledRecords.some((r) => r.id === matched.id)) {
        return enabledRecords.map((r) => this.toDescriptor(r));
      }
      if (matched) {
        return [this.toDescriptor({ ...matched, enabled: true })];
      }
      const keyType = this.detectKeyType(manual);
      return [
        {
          id: `custom_${this.getKeyCacheHash(manual)}`,
          label: 'Key tùy chỉnh',
          maskedKey: this.maskKey(manual),
          apiKey: manual,
          keyType: keyType === 'none' ? 'other' : keyType,
          enabled: true,
        },
      ];
    }
    return enabledRecords.map((r) => this.toDescriptor(r));
  }

  hasAnyActiveKey(overrideKey?: string): boolean {
    if ((overrideKey || '').trim()) return true;
    return this.settings.keys.some((r) => r.enabled);
  }

  isWorkflowEnabled(workflow: AiWorkflowKey, overrideKey?: string): boolean {
    if (!this.settings.masterEnabled) return false;
    const sw = this.settings.workflowSwitches[workflow];
    if (!sw?.enabled) return false;
    return this.hasAnyActiveKey(overrideKey);
  }

  // ==================== TUNABLE MATRIX SLOT SCHEDULER ====================

  private getDynamicSoftCapRpm(spec: AiModelSpec): number {
    const pct = this.settings.loadBalancer.safetyCapPercent / 100;
    return Math.max(1, Math.min(spec.rpmLimit, Math.floor(spec.rpmLimit * pct)));
  }

  private getDynamicTpmLimit(spec: AiModelSpec): number {
    const pct = this.settings.loadBalancer.safetyCapPercent / 100;
    return Math.max(2000, Math.floor(spec.baseTpmLimit * Math.max(pct, 0.5)));
  }

  private getDynamicSpacingMs(spec: AiModelSpec): number {
    const softCap = this.getDynamicSoftCapRpm(spec);
    const baseSpacing = Math.round(60_000 / Math.max(1, softCap));
    const overnightMultiplier = this.overnightMode?.isOvernightEnabled()
      ? 2.0
      : 1;
    return Math.max(
      400,
      Math.round(
        baseSpacing * this.settings.loadBalancer.pacingScale * overnightMultiplier,
      ),
    );
  }

  private getOrCreateSlot(keyId: string, spec: AiModelSpec): MatrixSlotState {
    const slotId = `${keyId}::${spec.id}`;
    let slot = this.slots.get(slotId);
    if (!slot) {
      slot = {
        slotId,
        keyId,
        modelId: spec.id,
        spec,
        activeModelId: spec.aliases[0] || spec.id,
        aliasIndex: 0,
        unsupported404: false,
        timestamps60s: [],
        tokens60s: [],
        inFlight: 0,
        lastUsedAt: 0,
        cooldownUntil: 0,
        dailyRequests: 0,
        dailyTokens: 0,
        disableThinkingConfig: !spec.supportsThinkingBudget,
        totalSuccess: 0,
        totalErrors: 0,
        disabledProviders: new Set<AiProviderType>(),
      };
      this.slots.set(slotId, slot);
    }
    return slot;
  }

  private pruneWindow(slot: MatrixSlotState, now: number): void {
    const cutoff = now - WINDOW_MS;
    if (
      slot.timestamps60s.length > 0 &&
      slot.timestamps60s[0] <= cutoff
    ) {
      slot.timestamps60s = slot.timestamps60s.filter((t) => t > cutoff);
    }
    if (slot.tokens60s.length > 0 && slot.tokens60s[0].ts <= cutoff) {
      slot.tokens60s = slot.tokens60s.filter((e) => e.ts > cutoff);
    }
  }

  private sumTokens60s(slot: MatrixSlotState): number {
    let total = 0;
    for (const item of slot.tokens60s) total += item.tokens;
    return total;
  }

  private getSpecsForRequest(options?: AiGenerateJsonOptions): AiModelSpec[] {
    const disabled = new Set(this.settings.loadBalancer.disabledModels || []);
    const excluded = new Set(options?.excludeModels || []);
    const profile: AiTaskProfile =
      options?.profile ||
      (options?.taskType === 'text' ? 'text_fast' : 'vision_bulk');

    const baseMatching = AI_HUB_MODEL_SPECS.filter((m) => {
      if (disabled.has(m.id)) return false;
      if (profile === 'text_fast' || options?.taskType === 'text') {
        return m.group === 'text_only' || m.group === 'vision_lite';
      }
      return m.taskType === 'vision';
    });

    const nonExcluded =
      excluded.size > 0
        ? baseMatching.filter((m) => !excluded.has(m.id))
        : baseMatching;
    const candidateSpecs = nonExcluded.length > 0 ? nonExcluded : baseMatching;

    // If user disabled all specs for the requested subset, fall back to enabled specs
    if (candidateSpecs.length === 0) {
      return AI_HUB_MODEL_SPECS.filter((m) => !disabled.has(m.id));
    }
    return candidateSpecs;
  }

  private resolveEffectiveStrategy(
    options?: AiGenerateJsonOptions,
  ): AiLoadBalancerStrategy {
    if (options?.workflow) {
      const pref =
        this.settings.workflowSwitches[options.workflow]?.loadPreference;
      if (pref === 'eco') return 'eco_lite_first';
      if (pref === 'high_accuracy') return 'high_accuracy';
      if (pref === 'balanced') return 'weighted_smooth';
    }
    if (options?.preferTier === 2) return 'high_accuracy';
    if (options?.profile === 'vision_precision') {
      return this.settings.loadBalancer.strategy === 'eco_lite_first'
        ? 'eco_lite_first'
        : 'high_accuracy';
    }
    return this.settings.loadBalancer.strategy;
  }

  private getEffectiveConcurrencyCap(): number {
    if (this.overnightMode?.isOvernightEnabled()) {
      return 1;
    }
    return Math.max(
      1,
      Math.min(8, this.settings.loadBalancer.globalMaxConcurrency),
    );
  }

  private async acquireGlobalConcurrency(signal?: AbortSignal): Promise<void> {
    while (this.globalInFlight >= this.getEffectiveConcurrencyCap()) {
      if (signal?.aborted) {
        throw new Error('Tiến trình gọi Gemini đã bị hủy.');
      }
      await new Promise<void>((resolve) => {
        const onWake = () => {
          if (signal && onAbort) {
            signal.removeEventListener('abort', onAbort);
          }
          resolve();
        };
        const onAbort = () => {
          this.globalWaiters = this.globalWaiters.filter((w) => w !== onWake);
          resolve();
        };
        this.globalWaiters.push(onWake);
        if (signal) {
          signal.addEventListener('abort', onAbort, { once: true });
        }
      });
    }
    this.globalInFlight += 1;
  }

  private releaseGlobalConcurrency(): void {
    this.globalInFlight = Math.max(0, this.globalInFlight - 1);
    const cap = this.getEffectiveConcurrencyCap();
    while (this.globalWaiters.length > 0 && this.globalInFlight < cap) {
      const next = this.globalWaiters.shift();
      next?.();
    }
  }

  private async acquireBalancedSlot(
    activeKeys: ActiveKeyDescriptor[],
    specs: AiModelSpec[],
    excludeSlotIds: Set<string>,
    strategy: AiLoadBalancerStrategy,
    options?: AiGenerateJsonOptions & { preferVisionLite?: boolean },
  ): Promise<{ slot: MatrixSlotState; key: ActiveKeyDescriptor } | null> {
    if (activeKeys.length === 0 || specs.length === 0) return null;

    const keyMap = new Map<string, ActiveKeyDescriptor>(
      activeKeys.map((k) => [k.id, k]),
    );
    const estTokens = options?.estimatedTokens ?? 1200;
    const isTextTask =
      options?.profile === 'text_fast' || options?.taskType === 'text';

    const isOvernight = Boolean(this.overnightMode?.isOvernightEnabled());
    const maxWaitRounds = isOvernight ? 24 : 8;

    for (let waitRound = 0; waitRound < maxWaitRounds; waitRound++) {
      if (options?.signal?.aborted) return null;
      this.ensureCurrentDayLedger();

      const now = Date.now();
      const orderedSlots: MatrixSlotState[] = [];
      for (const spec of specs) {
        for (const key of activeKeys) {
          const s = this.getOrCreateSlot(key.id, spec);
          this.pruneWindow(s, now);
          orderedSlots.push(s);
        }
      }

      const candidateSlots = orderedSlots.filter(
        (s) => !s.unsupported404 && !excludeSlotIds.has(s.slotId),
      );
      if (candidateSlots.length === 0) return null;

      const inFlightByKey = new Map<string, number>();
      const dailyByKey = new Map<string, number>();
      const recent60ByKey = new Map<string, number>();
      const recent60ByModel = new Map<string, number>();

      for (const s of orderedSlots) {
        const recent = s.timestamps60s.length + s.inFlight;
        inFlightByKey.set(s.keyId, (inFlightByKey.get(s.keyId) || 0) + s.inFlight);
        dailyByKey.set(
          s.keyId,
          (dailyByKey.get(s.keyId) || 0) + s.dailyRequests + s.inFlight,
        );
        recent60ByKey.set(
          s.keyId,
          (recent60ByKey.get(s.keyId) || 0) + recent,
        );
        recent60ByModel.set(
          s.spec.id,
          (recent60ByModel.get(s.spec.id) || 0) + recent,
        );
      }

      let earliestWaitMs = Infinity;
      const readySlots: Array<{ slot: MatrixSlotState; score: number }> = [];

      const count = candidateSlots.length;
      const startCursor = this.roundRobinCursor % Math.max(1, count);

      for (let i = 0; i < count; i++) {
        const rrIdx = (startCursor + i) % count;
        const s = candidateSlots[rrIdx];

        if (s.cooldownUntil > now) {
          earliestWaitMs = Math.min(earliestWaitMs, s.cooldownUntil - now);
          continue;
        }

        const softCap = this.getDynamicSoftCapRpm(s.spec);
        const reqs60 = s.timestamps60s.length + s.inFlight;
        if (reqs60 >= softCap) {
          if (s.timestamps60s.length > 0) {
            earliestWaitMs = Math.min(
              earliestWaitMs,
              Math.max(250, s.timestamps60s[0] + WINDOW_MS - now),
            );
          } else {
            earliestWaitMs = Math.min(earliestWaitMs, 1000);
          }
          continue;
        }

        const tpmCap = this.getDynamicTpmLimit(s.spec);
        const tokens60 = this.sumTokens60s(s);
        if (tokens60 + estTokens > tpmCap && tokens60 > 0) {
          if (s.tokens60s.length > 0) {
            earliestWaitMs = Math.min(
              earliestWaitMs,
              Math.max(250, s.tokens60s[0].ts + WINDOW_MS - now),
            );
          }
          continue;
        }

        const minSpacing = this.getDynamicSpacingMs(s.spec);
        const spacingRemain =
          s.lastUsedAt > 0 ? s.lastUsedAt + minSpacing - now : 0;
        if (spacingRemain > 0) {
          earliestWaitMs = Math.min(earliestWaitMs, spacingRemain);
          continue;
        }

        const rpmRatio = reqs60 / softCap;
        const tpmRatio = tokens60 / tpmCap;
        const dailyTargetShare = Math.max(20, softCap * 25);
        const rpdRatio = s.dailyRequests / dailyTargetShare;
        const keyInFlightPenalty = (inFlightByKey.get(s.keyId) || 0) * 0.08;
        const keyRecentSpread = (recent60ByKey.get(s.keyId) || 0) * 0.04;
        const modelRecentSpread =
          ((recent60ByModel.get(s.spec.id) || 0) / softCap) * 0.32;
        const keyDailySpread = (dailyByKey.get(s.keyId) || 0) * 0.015;

        let groupBias = 0;
        if (isTextTask) {
          if (options?.preferVisionLite) {
            groupBias = s.spec.group === 'vision_lite' ? -1.8 : 0.8;
          } else {
            // Strongly prefer Gemma 4 text-only models first, fallback to vision_lite
            groupBias = s.spec.group === 'text_only' ? -0.38 : 0.12;
          }
        } else if (strategy === 'eco_lite_first') {
          groupBias = s.spec.group === 'vision_lite' ? -0.35 : 0.4;
        } else if (strategy === 'high_accuracy') {
          groupBias = s.spec.group === 'vision_standard' ? -0.3 : 0.25;
        }
        const modelCongestedPenalty =
          (this.modelCongestedUntil.get(s.spec.id) || 0) > now ? 0.95 : 0;

        let score: number;
        if (strategy === 'strict_round_robin') {
          score =
            i * 0.001 +
            (isTextTask && s.spec.group !== 'text_only' ? 1 : 0) +
            modelCongestedPenalty;
        } else {
          score =
            0.45 * rpmRatio +
            0.2 * tpmRatio +
            0.25 * rpdRatio +
            keyInFlightPenalty +
            keyRecentSpread +
            modelRecentSpread +
            keyDailySpread +
            groupBias +
            modelCongestedPenalty +
            Math.random() * 0.005;
        }

        readySlots.push({ slot: s, score });
      }

      if (readySlots.length > 0) {
        readySlots.sort((a, b) => a.score - b.score);
        const chosen = readySlots[0].slot;
        const key = keyMap.get(chosen.keyId);
        if (!key) return null;

        this.roundRobinCursor = (this.roundRobinCursor + 1) % Math.max(1, count);
        chosen.inFlight += 1;
        chosen.lastUsedAt = now;
        chosen.timestamps60s.push(now);
        chosen.tokens60s.push({ ts: now, tokens: estTokens });
        return { slot: chosen, key };
      }

      let waitMs = Number.isFinite(earliestWaitMs)
        ? Math.min(2500, Math.max(180, Math.ceil(earliestWaitMs)))
        : 1000;
      if (isOvernight && earliestWaitMs >= 5000 && waitRound >= 1) {
        waitMs = Math.min(120_000, Math.max(65_000, Math.ceil(earliestWaitMs)));
        this.overnightMode?.recordQuotaWait();
        this.logger.warn(
          `[Overnight AI Hub] Tất cả Keys/Models tạm chạm giới hạn phút — ngủ chờ ${Math.round(waitMs / 1000)}s để hồi hạn mức...`,
        );
      }
      await this.sleepAbortable(waitMs, options?.signal);
    }

    return null;
  }

  private sleepAbortable(ms: number, signal?: AbortSignal): Promise<void> {
    if (!signal) {
      return new Promise((resolve) => setTimeout(resolve, ms));
    }
    if (signal.aborted) return Promise.resolve();
    return new Promise((resolve) => {
      const onAbort = () => {
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(() => {
        signal.removeEventListener('abort', onAbort);
        resolve();
      }, ms);
      signal.addEventListener('abort', onAbort, { once: true });
    });
  }

  // ==================== PROVIDER & PAYLOAD EXECUTION ====================

  private buildModelUrl(
    provider: AiProviderType,
    model: string,
    key: ActiveKeyDescriptor,
  ): string | null {
    const encodedKey = encodeURIComponent(key.apiKey);
    if (provider === 'generativelanguage') {
      return `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodedKey}`;
    }
    if (provider === 'vertex-express') {
      return `https://aiplatform.googleapis.com/v1/publishers/google/models/${model}:generateContent?key=${encodedKey}`;
    }
    if (!key.projectNumber) return null;
    return `https://aiplatform.googleapis.com/v1beta1/projects/${encodeURIComponent(key.projectNumber)}/locations/global/publishers/google/models/${model}:generateContent?key=${encodedKey}`;
  }

  private buildProviderOrder(
    key: ActiveKeyDescriptor,
    slot: MatrixSlotState,
  ): AiProviderType[] {
    let base: AiProviderType[];
    if (key.keyType === 'vertex_aq') {
      base = key.projectNumber
        ? ['generativelanguage', 'vertex-express', 'vertex-project']
        : ['generativelanguage', 'vertex-express'];
    } else if (key.keyType === 'aiza') {
      base = ['generativelanguage', 'vertex-express'];
    } else {
      base = ['generativelanguage', 'vertex-express'];
    }

    const filtered = base.filter((p) => !slot.disabledProviders.has(p));
    const ordered = filtered.length > 0 ? filtered : base;
    if (
      slot.preferredProvider &&
      !slot.disabledProviders.has(slot.preferredProvider) &&
      ordered.includes(slot.preferredProvider)
    ) {
      return [
        slot.preferredProvider,
        ...ordered.filter((p) => p !== slot.preferredProvider),
      ];
    }
    return ordered;
  }

  private buildPayload(
    parts: unknown[],
    slot: MatrixSlotState,
    options?: AiGenerateJsonOptions,
  ) {
    const generationConfig: Record<string, unknown> = {
      temperature: options?.temperature ?? 0,
      maxOutputTokens: options?.maxOutputTokens ?? 600,
    };
    if (slot.spec.supportsJsonMimeType) {
      generationConfig.responseMimeType = 'application/json';
    }
    if (
      slot.spec.supportsThinkingBudget &&
      !slot.disableThinkingConfig &&
      options?.disableThinking !== false
    ) {
      generationConfig.thinkingConfig = { thinkingBudget: 0 };
    }
    return {
      contents: [{ role: 'user', parts }],
      generationConfig,
    };
  }

  private extractTextFromResponse(data: unknown): string {
    const candidates = (
      data as {
        candidates?: Array<{
          content?: { parts?: Array<{ text?: string }> };
        }>;
      }
    )?.candidates;
    if (!Array.isArray(candidates) || candidates.length === 0) return '';
    const parts = candidates[0]?.content?.parts;
    if (!Array.isArray(parts)) return '';
    return parts
      .map((p) => (typeof p?.text === 'string' ? p.text : ''))
      .join('')
      .trim();
  }

  private extractTotalTokens(data: unknown): number | undefined {
    const total = (
      data as { usageMetadata?: { totalTokenCount?: number } }
    )?.usageMetadata?.totalTokenCount;
    return typeof total === 'number' && Number.isFinite(total)
      ? total
      : undefined;
  }

  private extractErrorInfo(err: unknown): {
    status?: number;
    message: string;
    retryAfterSec?: number;
    isTimeout: boolean;
  } {
    const axErr = err as {
      code?: string;
      name?: string;
      response?: {
        status?: number;
        headers?: Record<string, unknown>;
        data?: { error?: { message?: string }; message?: string };
      };
      message?: string;
    };
    const status = axErr?.response?.status;
    const apiMsg =
      axErr?.response?.data?.error?.message ||
      axErr?.response?.data?.message ||
      axErr?.message ||
      'Lỗi gọi API Gemini';
    const rawRetryAfter = axErr?.response?.headers?.['retry-after'];
    const retryAfterSec =
      typeof rawRetryAfter === 'string' && /^\d+$/.test(rawRetryAfter.trim())
        ? Number(rawRetryAfter.trim())
        : undefined;
    const isTimeout =
      axErr?.code === 'ECONNABORTED' ||
      axErr?.name === 'AbortError' ||
      /timeout|aborted/i.test(apiMsg);
    return { status, message: apiMsg, retryAfterSec, isTimeout };
  }

  private async postOnce(
    url: string,
    payload: unknown,
    timeoutMs: number,
    outerSignal?: AbortSignal,
  ): Promise<unknown> {
    const controller = new AbortController();
    const onOuterAbort = () => controller.abort();
    if (outerSignal) {
      if (outerSignal.aborted) {
        controller.abort();
      } else {
        outerSignal.addEventListener('abort', onOuterAbort, { once: true });
      }
    }
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await axios.post(url, payload, {
        timeout: timeoutMs,
        signal: controller.signal,
        headers: { 'Content-Type': 'application/json' },
      });
      return res.data;
    } finally {
      clearTimeout(timer);
      if (outerSignal) {
        outerSignal.removeEventListener('abort', onOuterAbort);
      }
    }
  }

  private reportSlotSuccess(slot: MatrixSlotState, actualTokens?: number): void {
    this.modelCongestedUntil.delete(slot.spec.id);
    slot.totalSuccess += 1;
    slot.dailyRequests += 1;
    slot.cooldownUntil = 0;
    slot.cooldownReason = undefined;
    slot.dailyTokens +=
      actualTokens && Number.isFinite(actualTokens) && actualTokens > 0
        ? Math.round(actualTokens)
        : 1200;
    this.schedulePersistLedger();
  }

  private reportSlotServerErr(slot: MatrixSlotState, reason: string): void {
    slot.totalErrors += 1;
    slot.lastError = reason;
    slot.cooldownReason = reason;
    const cooldownMs = this.settings.loadBalancer.cooldownOnErrorSec * 1000;
    const until = Date.now() + cooldownMs;
    slot.cooldownUntil = Math.max(slot.cooldownUntil, until);
    this.modelCongestedUntil.set(
      slot.spec.id,
      Math.max(this.modelCongestedUntil.get(slot.spec.id) || 0, until),
    );
    this.schedulePersistLedger();
  }

  private reportSlotRateLimit(
    slot: MatrixSlotState,
    retryAfterSec?: number,
    reason = '429 rate limit',
  ): void {
    slot.totalErrors += 1;
    slot.lastError = reason;
    const looksDailyQuota =
      /per.?day|daily|rpd|requests_per_day|exhausted|quota.*day/i.test(reason);
    const minCoolMs = Math.max(
      35_000,
      this.settings.loadBalancer.cooldownOnErrorSec * 1000,
    );
    const waitMs = looksDailyQuota
      ? this.settings.loadBalancer.dailyCooldownMin * 60_000
      : Math.max(minCoolMs, (retryAfterSec ?? 35) * 1000);
    slot.cooldownReason = looksDailyQuota ? 'daily_quota' : reason;
    slot.cooldownUntil = Math.max(slot.cooldownUntil, Date.now() + waitMs);
    this.schedulePersistLedger();
  }

  private reportSlotNotFound(
    slot: MatrixSlotState,
    reason: string,
  ): 'switched_alias' | 'disabled' {
    slot.totalErrors += 1;
    slot.lastError = reason;
    if (slot.aliasIndex + 1 < slot.spec.aliases.length) {
      slot.aliasIndex += 1;
      slot.activeModelId = slot.spec.aliases[slot.aliasIndex];
      return 'switched_alias';
    }
    slot.unsupported404 = true;
    slot.cooldownReason = 'not_found_404';
    return 'disabled';
  }

  private reportSlotBadRequestCompat(
    slot: MatrixSlotState,
    reason: string,
  ): boolean {
    if (
      /thinking|thinkingBudget/i.test(reason) &&
      !slot.disableThinkingConfig
    ) {
      slot.disableThinkingConfig = true;
      return true;
    }
    return false;
  }

  // ==================== PUBLIC ORCHESTRATION API ====================

  async generateJsonForWorkflow(
    workflow: AiWorkflowKey,
    parts: unknown[],
    options?: AiGenerateJsonOptions,
  ): Promise<AiGenerateJsonResult> {
    if (!options?.bypassMasterSwitch) {
      if (!this.settings.masterEnabled) {
        throw new AiHubDisabledError(
          'Công tắc Tổng Gemini API đang TẮT.',
          workflow,
          this.settings.loadBalancer.autoFallbackOffline,
        );
      }
      const sw = this.settings.workflowSwitches[workflow];
      if (!sw?.enabled) {
        throw new AiHubDisabledError(
          `Công tắc Gemini API cho "${workflow}" đang TẮT.`,
          workflow,
          this.settings.loadBalancer.autoFallbackOffline,
        );
      }
    }

    return this.executeMatrixRequest(
      parts,
      this.getActiveKeyDescriptors(options?.apiKey),
      { ...options, workflow },
    );
  }

  async generateJsonContent(
    parts: unknown[],
    options?: AiGenerateJsonOptions,
  ): Promise<AiGenerateJsonResult> {
    if (options?.workflow) {
      return this.generateJsonForWorkflow(options.workflow, parts, options);
    }
    if (!options?.bypassMasterSwitch && !this.settings.masterEnabled) {
      throw new AiHubDisabledError(
        'Công tắc Tổng Gemini API đang TẮT.',
        undefined,
        this.settings.loadBalancer.autoFallbackOffline,
      );
    }
    return this.executeMatrixRequest(
      parts,
      this.getActiveKeyDescriptors(options?.apiKey),
      options,
    );
  }

  private async executeMatrixRequest(
    parts: unknown[],
    activeKeys: ActiveKeyDescriptor[],
    options?: AiGenerateJsonOptions,
  ): Promise<AiGenerateJsonResult> {
    if (activeKeys.length === 0) {
      throw new BadRequestException(
        'Chưa có API Key Gemini nào được kích hoạt. Vui lòng bật hoặc thêm Key trong Trung tâm API & Cân bằng tải.',
      );
    }

    const specs = this.getSpecsForRequest(options);
    if (specs.length === 0) {
      throw new BadRequestException(
        'Tất cả Model phù hợp đang bị tắt trong Bộ Cân Bằng Tải.',
      );
    }

    const strategy = this.resolveEffectiveStrategy(options);
    const timeoutMs =
      options?.timeoutMs ??
      (options?.profile === 'text_fast' ? 10_000 : 20_000);
    const maxAttempts =
      options?.maxAttempts ?? Math.min(24, Math.max(10, activeKeys.length * 4));
    const triedSlotIds = new Set<string>();
    const errorNotes: string[] = [];
    let incompatBypassCount = 0;
    let textOnlyIncompatCount = 0;

    await this.acquireGlobalConcurrency(options?.signal);
    try {
      for (let attempt = 0; attempt < maxAttempts; attempt++) {
        if (options?.signal?.aborted) {
          throw new Error('Tiến trình gọi Gemini đã bị hủy.');
        }

        const acquired = await this.acquireBalancedSlot(
          activeKeys,
          specs,
          triedSlotIds,
          strategy,
          {
            ...options,
            preferVisionLite: textOnlyIncompatCount >= 2,
          },
        );
        if (!acquired) break;

        const { slot, key } = acquired;
        let slotBecameIncompat = false;
        try {
          const providers = this.buildProviderOrder(key, slot);
          let handledToNextSlot = false;
          let lastErrForSlot = '';
          let sawNonTransient400Or404 = false;

          for (const provider of providers) {
            if (slot.disabledProviders.has(provider)) continue;

            for (let subTry = 0; subTry < 2; subTry++) {
              const currentModelId = slot.activeModelId;
              const url = this.buildModelUrl(provider, currentModelId, key);
              if (!url) break;

              try {
                const payload = this.buildPayload(parts, slot, options);
                const data = await this.postOnce(
                  url,
                  payload,
                  timeoutMs,
                  options?.signal,
                );
                const rawText = this.extractTextFromResponse(data);
                const json = extractJsonFromAiText(rawText);
                this.reportSlotSuccess(slot, this.extractTotalTokens(data));
                slot.preferredProvider = provider;
                return {
                  json,
                  rawText,
                  provider,
                  model: currentModelId,
                  shortLabel: slot.spec.shortLabel,
                  group: slot.spec.group,
                  tier: slot.spec.tier,
                  keyId: key.id,
                  keyLabel: key.label,
                  slotId: slot.slotId,
                };
              } catch (err) {
                if (options?.signal?.aborted) {
                  throw new Error('Tiến trình gọi Gemini đã bị hủy.');
                }
                if (
                  this.overnightMode?.isOvernightEnabled() &&
                  this.overnightMode.isNetworkError(err)
                ) {
                  const recovered =
                    await this.overnightMode.waitForNetworkRecovery(
                      'Gemini API Hub',
                      options?.signal,
                    );
                  if (recovered) {
                    subTry = Math.max(-1, subTry - 1);
                    continue;
                  }
                }
                const { status, message, retryAfterSec, isTimeout } =
                  this.extractErrorInfo(err);
                const compactMsg = message
                  .replace(/\s+/g, ' ')
                  .trim()
                  .slice(0, 160);
                lastErrForSlot = compactMsg;
                const note = `${key.id}/${currentModelId}${status ? ` (HTTP ${status})` : ''}: ${compactMsg}`;
                if (!errorNotes.includes(note)) errorNotes.push(note);

                if (
                  status === 403 &&
                  /not been used|disabled|service_blocked|permission/i.test(
                    message,
                  )
                ) {
                  slot.disabledProviders.add(provider);
                  break;
                }

                if (status === 400) {
                  if (this.reportSlotBadRequestCompat(slot, message)) {
                    continue;
                  }
                  sawNonTransient400Or404 = true;
                  slot.disabledProviders.add(provider);
                  break;
                }

                if (status === 404) {
                  sawNonTransient400Or404 = true;
                  if (slot.aliasIndex + 1 < slot.spec.aliases.length) {
                    slot.aliasIndex += 1;
                    slot.activeModelId = slot.spec.aliases[slot.aliasIndex];
                    continue;
                  }
                  slot.disabledProviders.add(provider);
                  slot.aliasIndex = 0;
                  slot.activeModelId = slot.spec.aliases[0] || slot.spec.id;
                  break;
                }

                if (
                  status === 409 ||
                  status === 500 ||
                  status === 503 ||
                  isTimeout
                ) {
                  this.reportSlotServerErr(slot, compactMsg);
                  options?.onCongestion?.({
                    model: currentModelId,
                    keyId: key.id,
                    status,
                    reason: compactMsg,
                  });
                  triedSlotIds.add(slot.slotId);
                  handledToNextSlot = true;
                  break;
                }

                if (status === 429) {
                  this.reportSlotRateLimit(slot, retryAfterSec, compactMsg);
                  options?.onCongestion?.({
                    model: currentModelId,
                    keyId: key.id,
                    status: 429,
                    reason: compactMsg,
                  });
                  triedSlotIds.add(slot.slotId);
                  handledToNextSlot = true;
                  break;
                }

                break;
              }
            }

            if (handledToNextSlot) break;
          }

          const remainingProviders = providers.filter(
            (p) => !slot.disabledProviders.has(p),
          );
          if (
            !handledToNextSlot &&
            sawNonTransient400Or404 &&
            remainingProviders.length === 0
          ) {
            slot.unsupported404 = true;
            slot.cooldownReason = 'incompatible_400_404';
            slot.lastError = lastErrForSlot || 'Incompatible endpoint 400/404';
            slotBecameIncompat = true;
          } else if (
            !handledToNextSlot &&
            !slot.unsupported404 &&
            lastErrForSlot
          ) {
            this.reportSlotServerErr(slot, lastErrForSlot);
          }
          triedSlotIds.add(slot.slotId);
        } finally {
          slot.inFlight = Math.max(0, slot.inFlight - 1);
        }

        if (slotBecameIncompat) {
          if (slot.spec.group === 'text_only') {
            textOnlyIncompatCount += 1;
          }
          if (incompatBypassCount < 18) {
            incompatBypassCount += 1;
            attempt -= 1;
          }
        }
      }
    } finally {
      this.releaseGlobalConcurrency();
    }

    throw new Error(
      errorNotes.length > 0
        ? errorNotes.slice(0, 4).join(' | ')
        : 'Không kết nối được tới bất kỳ ngăn Key × Model Gemini nào trong Ma trận.',
    );
  }

  // ==================== SETTINGS / KEY / TELEMETRY MANAGEMENT ====================

  getTelemetry(taskScope: 'all' | 'vision' | 'text' = 'all'): AiHubTelemetry {
    this.ensureCurrentDayLedger();
    const now = Date.now();
    const descriptors = this.settings.keys.map((r) => this.toDescriptor(r));
    const enabledKeys = descriptors.filter((k) => k.enabled);
    const disabledModels = new Set(
      this.settings.loadBalancer.disabledModels || [],
    );

    const specs = AI_HUB_MODEL_SPECS.filter((m) =>
      taskScope === 'all' ? true : m.taskType === taskScope,
    );
    const enabledSpecs = specs.filter((m) => !disabledModels.has(m.id));

    let healthySlots = 0;
    let coolingSlots = 0;
    let unsupportedSlots = 0;
    let totalDailyRequests = 0;
    let totalInFlight = 0;

    const perKeyStats: AiHubKeyTelemetry[] = descriptors.map((k) => {
      let keyDaily = 0;
      let keyInFlight = 0;
      let keyHealthy = 0;
      let keyCooling = 0;
      let keyUnsupported = 0;
      let loadSum = 0;
      let slotCount = 0;

      for (const spec of enabledSpecs) {
        const slot = this.getOrCreateSlot(k.id, spec);
        this.pruneWindow(slot, now);
        keyDaily += slot.dailyRequests;
        keyInFlight += slot.inFlight;
        if (!k.enabled) continue;

        slotCount += 1;
        if (slot.unsupported404) {
          keyUnsupported += 1;
        } else if (slot.cooldownUntil > now) {
          keyCooling += 1;
        } else {
          keyHealthy += 1;
        }
        const softCap = this.getDynamicSoftCapRpm(spec);
        const dailyShare = Math.max(20, softCap * 25);
        loadSum += Math.min(1, slot.dailyRequests / dailyShare);
      }

      if (k.enabled) {
        healthySlots += keyHealthy;
        coolingSlots += keyCooling;
        unsupportedSlots += keyUnsupported;
        totalDailyRequests += keyDaily;
        totalInFlight += keyInFlight;
      }

      return {
        keyId: k.id,
        label: k.label,
        maskedKey: k.maskedKey,
        enabled: k.enabled,
        keyType: k.keyType,
        projectNumber: k.projectNumber,
        dailyRequests: keyDaily,
        inFlight: keyInFlight,
        healthySlots: keyHealthy,
        coolingSlots: keyCooling,
        unsupportedSlots: keyUnsupported,
        loadPct:
          slotCount > 0 ? Math.min(100, Math.round((loadSum / slotCount) * 100)) : 0,
      };
    });

    const perModelStats: AiHubModelTelemetry[] = specs.map((spec) => {
      let mDaily = 0;
      let mInFlight = 0;
      let mHealthy = 0;
      let mCooling = 0;
      let mUnsupported = 0;
      let activeModelId = spec.aliases[0] || spec.id;
      const softCap = this.getDynamicSoftCapRpm(spec);
      const isModelEnabled = !disabledModels.has(spec.id);

      for (const k of enabledKeys) {
        const slot = this.getOrCreateSlot(k.id, spec);
        this.pruneWindow(slot, now);
        mDaily += slot.dailyRequests;
        mInFlight += slot.inFlight;
        activeModelId = slot.activeModelId;
        if (slot.unsupported404) mUnsupported += 1;
        else if (slot.cooldownUntil > now) mCooling += 1;
        else mHealthy += 1;
      }

      const modelDailyCap = Math.max(
        20,
        softCap * 25 * Math.max(1, enabledKeys.length),
      );
      return {
        modelId: spec.id,
        activeModelId,
        shortLabel: spec.shortLabel,
        group: spec.group,
        tier: spec.tier,
        taskType: spec.taskType,
        enabled: isModelEnabled,
        softCapRpm: softCap,
        rpmLimit: spec.rpmLimit,
        minSpacingMs: this.getDynamicSpacingMs(spec),
        dailyRequests: mDaily,
        inFlight: mInFlight,
        healthySlots: isModelEnabled ? mHealthy : 0,
        coolingSlots: isModelEnabled ? mCooling : 0,
        unsupportedSlots: isModelEnabled ? mUnsupported : 0,
        loadPct: isModelEnabled
          ? Math.min(100, Math.round((mDaily / modelDailyCap) * 100))
          : 0,
      };
    });

    const totalSlots = enabledKeys.length * enabledSpecs.length;
    const avgLoadPct =
      perKeyStats.filter((k) => k.enabled).length > 0
        ? Math.round(
            perKeyStats
              .filter((k) => k.enabled)
              .reduce((a, b) => a + b.loadPct, 0) /
              perKeyStats.filter((k) => k.enabled).length,
          )
        : 0;

    const summaryBanner = !this.settings.masterEnabled
      ? '📴 API Hub: ĐANG TẮT (100% Offline)'
      : `⚖️ Cân bằng tải: ${enabledKeys.length} Keys × ${enabledSpecs.length} Models (${totalSlots} ngăn • Tải TB: ${avgLoadPct}% • ${coolingSlots} nghẽn)`;

    return {
      dateKey: this.ledgerDateKey,
      masterEnabled: this.settings.masterEnabled,
      totalKeys: descriptors.length,
      enabledKeys: enabledKeys.length,
      totalModels: specs.length,
      enabledModels: enabledSpecs.length,
      totalSlots,
      healthySlots,
      coolingSlots,
      unsupportedSlots,
      avgLoadPct,
      totalDailyRequests,
      totalInFlight,
      globalInFlight: this.globalInFlight,
      globalMaxConcurrency: this.settings.loadBalancer.globalMaxConcurrency,
      perKeyStats,
      perModelStats,
      summaryBanner,
    };
  }

  getKeyInfoList(): AiHubKeyInfo[] {
    const telemetry = this.getTelemetry('all');
    const statMap = new Map(telemetry.perKeyStats.map((s) => [s.keyId, s]));
    return this.settings.keys.map((rec) => {
      const s = statMap.get(rec.id);
      const t = this.detectKeyType(rec.apiKey);
      return {
        id: rec.id,
        label: rec.label,
        maskedKey: this.maskKey(rec.apiKey),
        keyType: t === 'none' ? 'other' : t,
        projectNumber: rec.projectNumber,
        enabled: rec.enabled,
        createdAt: rec.createdAt,
        lastTestedAt: rec.lastTestedAt,
        lastTestOk: rec.lastTestOk,
        lastTestLatencyMs: rec.lastTestLatencyMs,
        lastTestModel: rec.lastTestModel,
        lastTestError: rec.lastTestError,
        dailyRequests: s?.dailyRequests ?? 0,
        activeSlots: s?.healthySlots ?? 0,
        coolingSlots: s?.coolingSlots ?? 0,
        unsupportedSlots: s?.unsupportedSlots ?? 0,
      };
    });
  }

  getStatus(): AiHubStatusResponse {
    return {
      masterEnabled: this.settings.masterEnabled,
      loadBalancer: {
        ...this.settings.loadBalancer,
        disabledModels: [...this.settings.loadBalancer.disabledModels],
      },
      workflowSwitches: this.normalizeWorkflowSwitches(
        this.settings.workflowSwitches,
      ),
      keys: this.getKeyInfoList(),
      telemetry: this.getTelemetry('all'),
    };
  }

  updateSettings(patch: {
    masterEnabled?: boolean;
    loadBalancer?: Partial<AiLoadBalancerConfig>;
    workflowSwitches?: Partial<
      Record<AiWorkflowKey, Partial<AiWorkflowSwitchItem>>
    >;
  }): AiHubStatusResponse {
    if (typeof patch?.masterEnabled === 'boolean') {
      this.settings.masterEnabled = patch.masterEnabled;
    }
    if (patch?.loadBalancer) {
      this.settings.loadBalancer = this.clampLoadBalancer({
        ...this.settings.loadBalancer,
        ...patch.loadBalancer,
      });
    }
    if (patch?.workflowSwitches) {
      const merged: Partial<
        Record<AiWorkflowKey, Partial<AiWorkflowSwitchItem>>
      > = { ...this.settings.workflowSwitches };
      for (const wk of ALL_AI_WORKFLOW_KEYS) {
        if (patch.workflowSwitches[wk]) {
          merged[wk] = {
            ...this.settings.workflowSwitches[wk],
            ...patch.workflowSwitches[wk],
          };
        }
      }
      this.settings.workflowSwitches = this.normalizeWorkflowSwitches(merged);
    }
    this.saveSettingsSync();
    return this.getStatus();
  }

  resetLoadBalancerSettings(): AiHubStatusResponse {
    this.settings.loadBalancer = this.clampLoadBalancer(
      DEFAULT_LOAD_BALANCER_CONFIG,
    );
    this.saveSettingsSync();
    return this.getStatus();
  }

  updateWorkflowSwitch(
    workflowKey: AiWorkflowKey,
    patch: Partial<AiWorkflowSwitchItem>,
  ): AiHubStatusResponse {
    if (!ALL_AI_WORKFLOW_KEYS.includes(workflowKey)) {
      throw new BadRequestException(
        `Không nhận diện được công việc "${workflowKey}".`,
      );
    }
    const curr = this.settings.workflowSwitches[workflowKey];
    const nextMerged = {
      ...this.settings.workflowSwitches,
      [workflowKey]: {
        ...curr,
        ...patch,
      },
    };
    this.settings.workflowSwitches = this.normalizeWorkflowSwitches(nextMerged);
    this.saveSettingsSync();
    return this.getStatus();
  }

  addKey(input: {
    label?: string;
    apiKey: string;
    projectNumber?: string;
  }): AiHubStatusResponse {
    const cleanKey = String(input?.apiKey || '').trim();
    if (!cleanKey || cleanKey.length < 16) {
      throw new BadRequestException(
        'API Key không hợp lệ (cần độ dài tối thiểu 16 ký tự).',
      );
    }
    if (this.settings.keys.some((r) => r.apiKey === cleanKey)) {
      throw new BadRequestException(
        'API Key này đã tồn tại trong danh sách Pool.',
      );
    }
    const newId = `key_${crypto.createHash('sha1').update(cleanKey).digest('hex').slice(0, 8)}`;
    this.settings.keys = this.sanitizeKeyRecords([
      ...this.settings.keys,
      {
        id: newId,
        label:
          String(input.label || '').trim() ||
          `Key ${this.settings.keys.length + 1}`,
        apiKey: cleanKey,
        projectNumber: String(input.projectNumber || '').trim() || undefined,
        enabled: true,
        createdAt: Date.now(),
      },
    ]);
    this.saveSettingsSync();
    this.syncKeyRecordsToLegacyStore();
    return this.getStatus();
  }

  toggleKey(
    id: string,
    updates: { enabled?: boolean; label?: string },
  ): AiHubStatusResponse {
    const rec = this.settings.keys.find((r) => r.id === id);
    if (!rec) {
      throw new BadRequestException(`Không tìm thấy API Key "${id}".`);
    }
    if (typeof updates?.enabled === 'boolean') {
      rec.enabled = updates.enabled;
    }
    if (typeof updates?.label === 'string' && updates.label.trim()) {
      rec.label = updates.label.trim();
    }
    this.saveSettingsSync();
    this.syncKeyRecordsToLegacyStore();
    return this.getStatus();
  }

  removeKey(id: string): AiHubStatusResponse {
    const idx = this.settings.keys.findIndex((r) => r.id === id);
    if (idx < 0) {
      throw new BadRequestException(`Không tìm thấy API Key "${id}".`);
    }
    if (this.settings.keys.length <= 1) {
      throw new BadRequestException(
        'Cần giữ lại ít nhất 1 API Key trong hệ thống.',
      );
    }
    this.settings.keys.splice(idx, 1);
    this.saveSettingsSync();
    this.syncKeyRecordsToLegacyStore();
    return this.getStatus();
  }

  async testKeys(): Promise<AiHubTestKeysResponse> {
    const testedAt = Date.now();
    const results = await Promise.all(
      this.settings.keys.map(async (rec): Promise<AiHubKeyHealthResult> => {
        const maskedKey = this.maskKey(rec.apiKey);
        if (!rec.enabled) {
          return {
            id: rec.id,
            label: rec.label,
            maskedKey,
            enabled: false,
            ok: false,
            latencyMs: 0,
            error: 'Key đang tắt',
          };
        }

        const desc = this.toDescriptor(rec);
        const started = Date.now();
        try {
          const res = await this.executeMatrixRequest(
            [{ text: 'Reply ONLY valid JSON: {"ok":true}' }],
            [desc],
            {
              profile: 'vision_bulk',
              bypassMasterSwitch: true,
              timeoutMs: 18_000,
              maxOutputTokens: 48,
              maxAttempts: 8,
            },
          );
          const latencyMs = Date.now() - started;
          rec.lastTestedAt = Date.now();
          rec.lastTestOk = true;
          rec.lastTestLatencyMs = latencyMs;
          rec.lastTestModel = res.model;
          rec.lastTestError = undefined;
          return {
            id: rec.id,
            label: rec.label,
            maskedKey,
            enabled: true,
            ok: true,
            provider: res.provider,
            model: res.model,
            latencyMs,
          };
        } catch (err) {
          const { message } = this.extractErrorInfo(err);
          const latencyMs = Date.now() - started;
          rec.lastTestedAt = Date.now();
          rec.lastTestOk = false;
          rec.lastTestLatencyMs = latencyMs;
          rec.lastTestError = message.slice(0, 140);
          return {
            id: rec.id,
            label: rec.label,
            maskedKey,
            enabled: true,
            ok: false,
            latencyMs,
            error: message.slice(0, 180),
          };
        }
      }),
    );

    this.saveSettingsSync();
    this.syncKeyRecordsToLegacyStore();

    return {
      testedAt,
      totalKeys: results.length,
      healthyKeys: results.filter((r) => r.ok).length,
      failedKeys: results.filter((r) => r.enabled && !r.ok).length,
      results,
      telemetry: this.getTelemetry('all'),
    };
  }

  async testSingleKey(overrideKey?: string): Promise<{
    ok: boolean;
    provider?: string;
    model?: string;
    keyId?: string;
    keyLabel?: string;
    maskedKey: string;
    latencyMs: number;
    error?: string;
    activeModels?: string[];
    activeShortLabels?: string[];
    poolSummary?: string;
  }> {
    const apiKey = this.resolveEffectiveKey(overrideKey);
    const maskedKey = this.maskKey(apiKey);
    if (!apiKey) {
      return {
        ok: false,
        maskedKey: '',
        latencyMs: 0,
        error: 'Chưa có Gemini API Key để kiểm tra.',
      };
    }

    const existing = this.settings.keys.find((r) => r.apiKey === apiKey);
    const targetDesc: ActiveKeyDescriptor = existing
      ? this.toDescriptor({ ...existing, enabled: true })
      : {
          id: 'custom_test',
          label: 'Custom Key',
          maskedKey,
          apiKey,
          keyType: this.detectKeyType(apiKey) === 'aiza' ? 'aiza' : 'vertex_aq',
          enabled: true,
        };

    const telemetry = this.getTelemetry('vision');
    const started = Date.now();
    try {
      const res = await this.executeMatrixRequest(
        [{ text: 'Reply ONLY valid JSON: {"ok":true}' }],
        [targetDesc],
        {
          profile: 'vision_bulk',
          bypassMasterSwitch: true,
          timeoutMs: 18_000,
          maxOutputTokens: 48,
          maxAttempts: 8,
        },
      );
      return {
        ok: true,
        provider: res.provider,
        model: res.model,
        keyId: res.keyId,
        keyLabel: res.keyLabel,
        maskedKey,
        latencyMs: Date.now() - started,
        activeModels: telemetry.perModelStats.map((m) => m.modelId),
        activeShortLabels: telemetry.perModelStats.map((m) => m.shortLabel),
        poolSummary: telemetry.summaryBanner,
      };
    } catch (err) {
      const { message } = this.extractErrorInfo(err);
      return {
        ok: false,
        maskedKey,
        latencyMs: Date.now() - started,
        error: message,
        activeModels: telemetry.perModelStats.map((m) => m.modelId),
        activeShortLabels: telemetry.perModelStats.map((m) => m.shortLabel),
        poolSummary: telemetry.summaryBanner,
      };
    }
  }
}
