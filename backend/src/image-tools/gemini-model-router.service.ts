import { Injectable, Logger } from '@nestjs/common';
import * as fs from 'fs';
import * as path from 'path';
import {
  GeminiMatrixTelemetry,
  GeminiPerKeyTelemetry,
  GeminiPerModelTelemetry,
} from './scene-classifier.types';

export type GeminiProviderType =
  | 'vertex-express'
  | 'vertex-project'
  | 'generativelanguage';

export type GeminiTaskType = 'vision' | 'text';

export interface GeminiModelSpec {
  id: string;
  shortLabel: string;
  aliases: string[];
  tier: 1 | 2;
  taskType: GeminiTaskType;
  rpmLimit: number;
  softCapRpm: number;
  minSpacingMs: number;
  tpmLimit: number;
  supportsThinkingBudget: boolean;
  supportsJsonMimeType: boolean;
}

export interface ActiveKeyDescriptor {
  id: string;
  label: string;
  maskedKey: string;
  apiKey: string;
  keyType: 'vertex_aq' | 'aiza' | 'other';
  projectNumber?: string;
  enabled: boolean;
}

export interface MatrixSlotState {
  slotId: string;
  keyId: string;
  modelId: string;
  spec: GeminiModelSpec;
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
  disableMediaResolution: boolean;
  totalSuccess: number;
  totalErrors: number;
  lastError?: string;
  preferredProvider?: GeminiProviderType;
  disabledProviders: Set<GeminiProviderType>;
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

/** Models with 0/0 free-tier quota or non-vision modalities are strictly excluded. */
export const BLOCKED_MODEL_PATTERN =
  /(gemini-2\.0-flash|gemini-2\.5-pro|gemini-3\.1-pro|tts|live|transcribe|embedding|imagen|lyria|robotics|native-audio|image-gen)/i;

/**
 * 8 Vision/Multimodal models in the 6x8 = 48 weighted matrix, soft-capped at ~60-65% real RPM.
 */
export const MODEL_POOL_SPECS: GeminiModelSpec[] = [
  // Tier 1 - High-RPM Flash Lite models
  {
    id: 'gemini-3.5-flash-lite',
    shortLabel: '3.5-lite',
    aliases: ['gemini-3.5-flash-lite'],
    tier: 1,
    taskType: 'vision',
    rpmLimit: 15,
    softCapRpm: 9,
    minSpacingMs: 6500,
    tpmLimit: 250000,
    supportsThinkingBudget: true,
    supportsJsonMimeType: true,
  },
  {
    id: 'gemini-3.1-flash-lite',
    shortLabel: '3.1-lite',
    aliases: ['gemini-3.1-flash-lite-preview', 'gemini-3.1-flash-lite'],
    tier: 1,
    taskType: 'vision',
    rpmLimit: 15,
    softCapRpm: 9,
    minSpacingMs: 6500,
    tpmLimit: 250000,
    supportsThinkingBudget: true,
    supportsJsonMimeType: true,
  },
  {
    id: 'gemini-2.5-flash-lite',
    shortLabel: 'flash-lite',
    aliases: ['gemini-flash-lite-latest', 'gemini-2.5-flash-lite'],
    tier: 1,
    taskType: 'vision',
    rpmLimit: 10,
    softCapRpm: 6,
    minSpacingMs: 9500,
    tpmLimit: 250000,
    supportsThinkingBudget: true,
    supportsJsonMimeType: true,
  },
  // Tier 2 - Full Flash & Hydrogen models
  {
    id: 'gemini-3.8-flash',
    shortLabel: '3.8-flash',
    aliases: ['gemini-3.8-flash', 'gemini-3.7-flash'],
    tier: 2,
    taskType: 'vision',
    rpmLimit: 5,
    softCapRpm: 3,
    minSpacingMs: 20000,
    tpmLimit: 250000,
    supportsThinkingBudget: true,
    supportsJsonMimeType: true,
  },
  {
    id: 'gemini-3.6-flash',
    shortLabel: '3.6-flash',
    aliases: ['gemini-3.6-flash'],
    tier: 2,
    taskType: 'vision',
    rpmLimit: 5,
    softCapRpm: 3,
    minSpacingMs: 20000,
    tpmLimit: 250000,
    supportsThinkingBudget: true,
    supportsJsonMimeType: true,
  },
  {
    id: 'gemini-3-flash',
    shortLabel: '3-flash',
    aliases: ['gemini-3-flash-preview', 'gemini-3-flash'],
    tier: 2,
    taskType: 'vision',
    rpmLimit: 5,
    softCapRpm: 3,
    minSpacingMs: 20000,
    tpmLimit: 250000,
    supportsThinkingBudget: true,
    supportsJsonMimeType: true,
  },
  {
    id: 'gemini-2.5-flash',
    shortLabel: '3.5-flash',
    aliases: ['gemini-3.5-flash', 'gemini-2.5-flash', 'gemini-flash-latest'],
    tier: 2,
    taskType: 'vision',
    rpmLimit: 5,
    softCapRpm: 3,
    minSpacingMs: 20000,
    tpmLimit: 250000,
    supportsThinkingBudget: true,
    supportsJsonMimeType: true,
  },
  {
    id: 'gemini-4-hydrogen',
    shortLabel: '4-hydrogen',
    aliases: ['gemini-4-hydrogen', 'gemini-3.7-flash'],
    tier: 2,
    taskType: 'vision',
    rpmLimit: 5,
    softCapRpm: 3,
    minSpacingMs: 20000,
    tpmLimit: 250000,
    supportsThinkingBudget: true,
    supportsJsonMimeType: true,
  },
];

/**
 * 2 high-RPM text-only Gemma 4 models dedicated to pure text tasks (folder translation)
 * so translation never consumes Vision model quota.
 */
export const TEXT_MODEL_POOL_SPECS: GeminiModelSpec[] = [
  {
    id: 'gemma-4-26b-it',
    shortLabel: 'gemma4-26b',
    aliases: ['gemma-4-26b-a4b-it', 'gemma-4-26b-it'],
    tier: 1,
    taskType: 'text',
    rpmLimit: 30,
    softCapRpm: 18,
    minSpacingMs: 3200,
    tpmLimit: 250000,
    supportsThinkingBudget: false,
    supportsJsonMimeType: false,
  },
  {
    id: 'gemma-4-31b-it',
    shortLabel: 'gemma4-31b',
    aliases: ['gemma-4-31b-it'],
    tier: 1,
    taskType: 'text',
    rpmLimit: 30,
    softCapRpm: 18,
    minSpacingMs: 3200,
    tpmLimit: 250000,
    supportsThinkingBudget: false,
    supportsJsonMimeType: false,
  },
  {
    id: 'gemini-3.5-flash-lite',
    shortLabel: '3.5-lite',
    aliases: ['gemini-3.5-flash-lite'],
    tier: 2,
    taskType: 'text',
    rpmLimit: 15,
    softCapRpm: 10,
    minSpacingMs: 3500,
    tpmLimit: 250000,
    supportsThinkingBudget: false,
    supportsJsonMimeType: true,
  },
  {
    id: 'gemini-3.1-flash-lite',
    shortLabel: '3.1-lite',
    aliases: ['gemini-3.1-flash-lite-preview', 'gemini-3.1-flash-lite'],
    tier: 2,
    taskType: 'text',
    rpmLimit: 15,
    softCapRpm: 10,
    minSpacingMs: 3500,
    tpmLimit: 250000,
    supportsThinkingBudget: false,
    supportsJsonMimeType: true,
  },
  {
    id: 'gemini-2.5-flash-lite',
    shortLabel: '2.5-lite',
    aliases: ['gemini-flash-lite-latest', 'gemini-2.5-flash-lite'],
    tier: 2,
    taskType: 'text',
    rpmLimit: 15,
    softCapRpm: 10,
    minSpacingMs: 3500,
    tpmLimit: 250000,
    supportsThinkingBudget: true,
    supportsJsonMimeType: true,
  },
];

const WINDOW_MS = 60_000;
const SERVER_ERR_COOLDOWN_MS = 25_000;
const RPM_RATE_LIMIT_COOLDOWN_MS = 35_000;
const DAILY_RATE_LIMIT_COOLDOWN_MS = 45 * 60_000;

export function resolveBackendDataDir(): string {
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

function getLocalDateKey(): string {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

@Injectable()
export class GeminiModelRouter {
  private readonly logger = new Logger(GeminiModelRouter.name);
  private readonly ledgerPath = path.join(
    resolveBackendDataDir(),
    'quota-ledger.json',
  );
  private readonly slots = new Map<string, MatrixSlotState>();
  private currentDateKey = getLocalDateKey();
  private persistedLedger: QuotaLedgerFile['slots'] = {};
  private persistTimer: NodeJS.Timeout | null = null;

  constructor() {
    this.loadLedgerFromDisk();
  }

  private loadLedgerFromDisk(): void {
    try {
      fs.mkdirSync(path.dirname(this.ledgerPath), { recursive: true });
      if (!fs.existsSync(this.ledgerPath)) {
        return;
      }
      const raw = fs.readFileSync(this.ledgerPath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<QuotaLedgerFile>;
      if (parsed && parsed.dateKey === this.currentDateKey && parsed.slots) {
        this.persistedLedger = parsed.slots;
      } else {
        this.persistedLedger = {};
      }
    } catch {
      this.persistedLedger = {};
    }
  }

  private schedulePersistLedger(): void {
    if (this.persistTimer) return;
    this.persistTimer = setTimeout(() => {
      this.persistTimer = null;
      this.flushLedgerToDisk();
    }, 1500);
    if (typeof this.persistTimer.unref === 'function') {
      this.persistTimer.unref();
    }
  }

  private flushLedgerToDisk(): void {
    try {
      const payload: QuotaLedgerFile = {
        dateKey: this.currentDateKey,
        slots: { ...this.persistedLedger },
      };
      for (const [slotId, slot] of this.slots.entries()) {
        payload.slots[slotId] = {
          dailyRequests: slot.dailyRequests,
          dailyTokens: slot.dailyTokens,
          totalSuccess: slot.totalSuccess,
          totalErrors: slot.totalErrors,
        };
      }
      this.persistedLedger = payload.slots;
      fs.mkdirSync(path.dirname(this.ledgerPath), { recursive: true });
      fs.writeFileSync(
        this.ledgerPath,
        JSON.stringify(payload, null, 2),
        'utf8',
      );
    } catch (err) {
      this.logger.debug(
        `Could not persist quota ledger: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }

  private rolloverDateIfNeeded(): void {
    const today = getLocalDateKey();
    if (today === this.currentDateKey) return;
    this.currentDateKey = today;
    this.persistedLedger = {};
    for (const slot of this.slots.values()) {
      slot.dailyRequests = 0;
      slot.dailyTokens = 0;
      if (slot.cooldownUntil > Date.now() + RPM_RATE_LIMIT_COOLDOWN_MS) {
        slot.cooldownUntil = 0;
        slot.cooldownReason = undefined;
      }
    }
    this.schedulePersistLedger();
  }

  private getSpecsForTask(taskType: GeminiTaskType): GeminiModelSpec[] {
    const base =
      taskType === 'text' ? TEXT_MODEL_POOL_SPECS : MODEL_POOL_SPECS;
    return base.filter((spec) => !BLOCKED_MODEL_PATTERN.test(spec.id));
  }

  getOrCreateSlot(keyId: string, spec: GeminiModelSpec): MatrixSlotState {
    this.rolloverDateIfNeeded();
    const slotId = `${keyId}::${spec.id}`;
    let slot = this.slots.get(slotId);
    if (!slot) {
      const saved = this.persistedLedger[slotId];
      slot = {
        slotId,
        keyId,
        modelId: spec.id,
        spec,
        activeModelId: spec.aliases[0] ?? spec.id,
        aliasIndex: 0,
        unsupported404: false,
        timestamps60s: [],
        tokens60s: [],
        inFlight: 0,
        lastUsedAt: 0,
        cooldownUntil: 0,
        dailyRequests: saved?.dailyRequests ?? 0,
        dailyTokens: saved?.dailyTokens ?? 0,
        disableThinkingConfig: false,
        disableMediaResolution: false,
        totalSuccess: saved?.totalSuccess ?? 0,
        totalErrors: saved?.totalErrors ?? 0,
        disabledProviders: new Set<GeminiProviderType>(),
      };
      this.slots.set(slotId, slot);
    }
    return slot;
  }

  private pruneWindow(slot: MatrixSlotState, now: number): void {
    const cutoff = now - WINDOW_MS;
    if (slot.timestamps60s.length > 0 && slot.timestamps60s[0] <= cutoff) {
      slot.timestamps60s = slot.timestamps60s.filter((ts) => ts > cutoff);
    }
    if (slot.tokens60s.length > 0 && slot.tokens60s[0].ts <= cutoff) {
      slot.tokens60s = slot.tokens60s.filter((entry) => entry.ts > cutoff);
    }
  }

  private sumTokens60s(slot: MatrixSlotState): number {
    let total = 0;
    for (const e of slot.tokens60s) total += e.tokens;
    return total;
  }

  /**
   * 2D Weighted Matrix Load Balancer (`Keys × Models`):
   * Balances RPM load, TPM load, RPD daily share, concurrent key spread, and min-spacing.
   */
  async acquireBalancedSlot(
    activeKeys: ActiveKeyDescriptor[],
    opts?: {
      taskType?: GeminiTaskType;
      excludeSlotIds?: Set<string>;
      preferTier?: 1 | 2;
      estimatedTokens?: number;
      signal?: AbortSignal;
    },
  ): Promise<{ slot: MatrixSlotState; key: ActiveKeyDescriptor } | null> {
    const enabledKeys = activeKeys.filter(
      (k) => k.enabled && k.apiKey.trim().length > 0,
    );
    if (enabledKeys.length === 0) return null;

    const taskType: GeminiTaskType = opts?.taskType ?? 'vision';
    const specs = this.getSpecsForTask(taskType);
    const keyMap = new Map<string, ActiveKeyDescriptor>();
    for (const k of enabledKeys) keyMap.set(k.id, k);

    const excludeSlotIds = opts?.excludeSlotIds;
    const estTokens = Math.max(256, opts?.estimatedTokens ?? 1200);

    while (true) {
      if (opts?.signal?.aborted) return null;
      this.rolloverDateIfNeeded();

      const now = Date.now();
      const allSlots: MatrixSlotState[] = [];
      for (const k of enabledKeys) {
        for (const spec of specs) {
          const slot = this.getOrCreateSlot(k.id, spec);
          this.pruneWindow(slot, now);
          allSlots.push(slot);
        }
      }

      const candidateSlots = allSlots.filter(
        (s) => !s.unsupported404 && !excludeSlotIds?.has(s.slotId),
      );
      if (candidateSlots.length === 0) {
        return null;
      }

      // Compute per-key and per-model recent activity + daily count to force smooth 2D spread
      const inFlightByKey = new Map<string, number>();
      const dailyByKey = new Map<string, number>();
      const recent60ByKey = new Map<string, number>();
      const recent60ByModel = new Map<string, number>();
      for (const s of allSlots) {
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

      let readyBest: { slot: MatrixSlotState; score: number } | null = null;
      let earliestWaitMs = Infinity;

      for (const s of candidateSlots) {
        if (s.cooldownUntil > now) {
          earliestWaitMs = Math.min(earliestWaitMs, s.cooldownUntil - now);
          continue;
        }

        const reqs60 = s.timestamps60s.length + s.inFlight;
        if (reqs60 >= s.spec.softCapRpm) {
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

        const tokens60 = this.sumTokens60s(s);
        if (tokens60 + estTokens > s.spec.tpmLimit * 0.85 && tokens60 > 0) {
          if (s.tokens60s.length > 0) {
            earliestWaitMs = Math.min(
              earliestWaitMs,
              Math.max(250, s.tokens60s[0].ts + WINDOW_MS - now),
            );
          }
          continue;
        }

        const spacingRemain =
          s.lastUsedAt > 0 ? s.lastUsedAt + s.spec.minSpacingMs - now : 0;
        if (spacingRemain > 0) {
          earliestWaitMs = Math.min(earliestWaitMs, spacingRemain);
          continue;
        }

        const rpmLoad = reqs60 / s.spec.softCapRpm;
        const tpmLoad = tokens60 / (s.spec.tpmLimit * 0.65);
        const dailyTargetShare = Math.max(20, s.spec.softCapRpm * 25);
        const rpdLoad = s.dailyRequests / dailyTargetShare;
        const keyRecentSpread = (recent60ByKey.get(s.keyId) || 0) * 0.04;
        const modelRecentSpread =
          ((recent60ByModel.get(s.spec.id) || 0) /
            Math.max(1, s.spec.softCapRpm)) *
          0.35;
        const keyDailySpread = (dailyByKey.get(s.keyId) || 0) * 0.015;
        const keyBusyPenalty = (inFlightByKey.get(s.keyId) || 0) * 0.08;
        const tierBias = opts?.preferTier === 2 && s.spec.tier === 1 ? 0.22 : 0;

        const score =
          0.45 * rpmLoad +
          0.2 * tpmLoad +
          0.25 * rpdLoad +
          keyBusyPenalty +
          keyRecentSpread +
          modelRecentSpread +
          keyDailySpread +
          tierBias +
          Math.random() * 0.005;

        if (!readyBest || score < readyBest.score) {
          readyBest = { slot: s, score };
        }
      }

      if (readyBest) {
        const chosen = readyBest.slot;
        const key = keyMap.get(chosen.keyId);
        if (!key) return null;

        chosen.inFlight += 1;
        chosen.lastUsedAt = now;
        chosen.timestamps60s.push(now);
        chosen.tokens60s.push({ ts: now, tokens: estTokens });

        return { slot: chosen, key };
      }

      const waitMs = Number.isFinite(earliestWaitMs)
        ? Math.min(2500, Math.max(180, Math.ceil(earliestWaitMs)))
        : 1000;
      await this.sleepAbortable(waitMs, opts?.signal);
    }
  }

  private sleepAbortable(ms: number, signal?: AbortSignal): Promise<void> {
    if (!signal) {
      return new Promise((resolve) => setTimeout(resolve, ms));
    }
    if (signal.aborted) {
      return Promise.resolve();
    }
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

  releaseSlotInFlight(slot: MatrixSlotState): void {
    slot.inFlight = Math.max(0, slot.inFlight - 1);
  }

  reportSlotSuccess(slot: MatrixSlotState, actualTokens?: number): void {
    slot.totalSuccess += 1;
    slot.dailyRequests += 1;
    slot.cooldownUntil = 0;
    slot.cooldownReason = undefined;
    if (actualTokens && Number.isFinite(actualTokens) && actualTokens > 0) {
      slot.dailyTokens += Math.round(actualTokens);
    } else {
      slot.dailyTokens += 1200;
    }
    this.schedulePersistLedger();
  }

  /**
   * 409 / 500 / 503 / 20s Timeout -> short 25s circuit break on ONLY this `(K, M)` slot.
   */
  reportSlotServerErr(slot: MatrixSlotState, reason: string): void {
    slot.totalErrors += 1;
    slot.lastError = reason;
    slot.cooldownReason = reason;
    slot.cooldownUntil = Math.max(
      slot.cooldownUntil,
      Date.now() + SERVER_ERR_COOLDOWN_MS,
    );
    this.schedulePersistLedger();
  }

  /**
   * 429 Rate Limit -> 45 min lock for daily exhaustion on this `(K, M)` slot,
   * or 35s cooldown for per-minute RPM/TPM limit.
   */
  reportSlotRateLimit(
    slot: MatrixSlotState,
    retryAfterSec: number | undefined,
    reason: string,
  ): void {
    slot.totalErrors += 1;
    slot.lastError = reason;
    slot.cooldownReason = reason;

    const isDaily = /per.?day|daily|rpd|limit:\s*0|quota.?exceeded.*day/i.test(
      reason,
    );
    const waitMs = isDaily
      ? DAILY_RATE_LIMIT_COOLDOWN_MS
      : retryAfterSec !== undefined && Number.isFinite(retryAfterSec)
        ? Math.min(60, Math.max(15, retryAfterSec)) * 1000
        : RPM_RATE_LIMIT_COOLDOWN_MS;

    slot.cooldownUntil = Math.max(slot.cooldownUntil, Date.now() + waitMs);
    this.schedulePersistLedger();
  }

  /**
   * Cycles aliases (`-preview`) on 404 or marks ONLY this `(K, M)` slot unsupported404.
   */
  reportSlotNotFound(
    slot: MatrixSlotState,
    reason: string,
  ): 'switched_alias' | 'marked_unsupported' {
    slot.lastError = reason;
    if (slot.aliasIndex + 1 < slot.spec.aliases.length) {
      slot.aliasIndex += 1;
      slot.activeModelId = slot.spec.aliases[slot.aliasIndex];
      return 'switched_alias';
    }
    slot.unsupported404 = true;
    return 'marked_unsupported';
  }

  reportSlotBadRequestCompat(slot: MatrixSlotState, message: string): boolean {
    let changed = false;
    if (/media.?resolution/i.test(message) && !slot.disableMediaResolution) {
      slot.disableMediaResolution = true;
      changed = true;
    }
    if (
      slot.spec.supportsThinkingBudget &&
      !slot.disableThinkingConfig &&
      /thinking|invalid argument|unknown name|unsupported/i.test(message)
    ) {
      slot.disableThinkingConfig = true;
      changed = true;
    }
    return changed;
  }

  getMatrixTelemetry(
    allKeys: ActiveKeyDescriptor[],
    taskType: GeminiTaskType = 'vision',
  ): GeminiMatrixTelemetry {
    this.rolloverDateIfNeeded();
    const now = Date.now();
    const specs = this.getSpecsForTask(taskType);

    const perKeyStats: GeminiPerKeyTelemetry[] = [];
    const modelBuckets = new Map<
      string,
      {
        spec: GeminiModelSpec;
        activeModelId: string;
        dailyRequests: number;
        inFlight: number;
        healthySlots: number;
        coolingSlots: number;
        unsupportedSlots: number;
        loadRatioSum: number;
        enabledSlotsCount: number;
      }
    >();

    for (const spec of specs) {
      modelBuckets.set(spec.id, {
        spec,
        activeModelId: spec.aliases[0] ?? spec.id,
        dailyRequests: 0,
        inFlight: 0,
        healthySlots: 0,
        coolingSlots: 0,
        unsupportedSlots: 0,
        loadRatioSum: 0,
        enabledSlotsCount: 0,
      });
    }

    let totalSlots = 0;
    let healthySlots = 0;
    let coolingSlots = 0;
    let unsupportedSlots = 0;
    let totalDailyRequests = 0;
    let totalInFlight = 0;
    let loadPctAccumulator = 0;
    let enabledSlotsCount = 0;

    for (const k of allKeys) {
      let keyDaily = 0;
      let keyInFlight = 0;
      let keyHealthy = 0;
      let keyCooling = 0;
      let keyUnsupported = 0;
      let keyLoadSum = 0;

      for (const spec of specs) {
        const s = this.getOrCreateSlot(k.id, spec);
        this.pruneWindow(s, now);
        const mBucket = modelBuckets.get(spec.id)!;
        mBucket.activeModelId = s.activeModelId;
        mBucket.dailyRequests += s.dailyRequests;

        keyDaily += s.dailyRequests;
        totalDailyRequests += s.dailyRequests;

        if (!k.enabled) continue;

        totalSlots += 1;
        enabledSlotsCount += 1;
        mBucket.enabledSlotsCount += 1;

        keyInFlight += s.inFlight;
        totalInFlight += s.inFlight;
        mBucket.inFlight += s.inFlight;

        const ratio = Math.min(
          1,
          (s.timestamps60s.length + s.inFlight) / s.spec.softCapRpm,
        );
        keyLoadSum += ratio;
        loadPctAccumulator += ratio;
        mBucket.loadRatioSum += ratio;

        if (s.unsupported404) {
          keyUnsupported += 1;
          unsupportedSlots += 1;
          mBucket.unsupportedSlots += 1;
        } else if (s.cooldownUntil > now) {
          keyCooling += 1;
          coolingSlots += 1;
          mBucket.coolingSlots += 1;
        } else {
          keyHealthy += 1;
          healthySlots += 1;
          mBucket.healthySlots += 1;
        }
      }

      const denom = Math.max(1, specs.length);
      perKeyStats.push({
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
        loadPct: k.enabled ? Math.round((keyLoadSum / denom) * 100) : 0,
      });
    }

    const perModelStats: GeminiPerModelTelemetry[] = Array.from(
      modelBuckets.values(),
    ).map((m) => ({
      modelId: m.spec.id,
      activeModelId: m.activeModelId,
      shortLabel: m.spec.shortLabel,
      tier: m.spec.tier,
      taskType: m.spec.taskType,
      softCapRpm: m.spec.softCapRpm,
      rpmLimit: m.spec.rpmLimit,
      minSpacingMs: m.spec.minSpacingMs,
      dailyRequests: m.dailyRequests,
      inFlight: m.inFlight,
      healthySlots: m.healthySlots,
      coolingSlots: m.coolingSlots,
      unsupportedSlots: m.unsupportedSlots,
      loadPct:
        m.enabledSlotsCount > 0
          ? Math.round((m.loadRatioSum / m.enabledSlotsCount) * 100)
          : 0,
    }));

    const enabledKeysCount = allKeys.filter((k) => k.enabled).length;
    const avgLoadPct =
      enabledSlotsCount > 0
        ? Math.round((loadPctAccumulator / enabledSlotsCount) * 100)
        : 0;

    const summaryBanner = `⚖️ Cân bằng tải: ${enabledKeysCount} Keys × ${specs.length} Models (${totalSlots} ngăn • Tải TB: ${avgLoadPct}% • ${coolingSlots} nghẽn)`;

    return {
      dateKey: this.currentDateKey,
      totalKeys: allKeys.length,
      enabledKeys: enabledKeysCount,
      totalModels: specs.length,
      totalSlots,
      healthySlots,
      coolingSlots,
      unsupportedSlots,
      avgLoadPct,
      totalDailyRequests,
      totalInFlight,
      perKeyStats,
      perModelStats,
      summaryBanner,
    };
  }

  getSingleKeySummary(keyId: string): {
    activeModels: string[];
    activeShortLabels: string[];
    poolSummary: string;
  } {
    const specs = this.getSpecsForTask('vision');
    const active: MatrixSlotState[] = [];
    for (const spec of specs) {
      const s = this.getOrCreateSlot(keyId, spec);
      if (!s.unsupported404) active.push(s);
    }
    return {
      activeModels: active.map((s) => s.activeModelId),
      activeShortLabels: active.map((s) => s.spec.shortLabel),
      poolSummary: `Healthy ${active.length}/${specs.length}`,
    };
  }
}
