import { Injectable, Logger } from '@nestjs/common';
import axios from 'axios';

export type GeminiProviderType =
  | 'vertex-express'
  | 'vertex-project'
  | 'generativelanguage';

export interface GeminiModelSpec {
  id: string;
  shortLabel: string;
  aliases: string[];
  tier: 1 | 2;
  rpmLimit: number;
  safeRpmLimit: number;
  tpmLimit: number;
  supportsThinkingBudget: boolean;
}

export interface ModelRuntimeState {
  spec: GeminiModelSpec;
  activeModelId: string;
  aliasIndex: number;
  unsupported: boolean;
  timestamps: number[];
  inFlight: number;
  cooldownUntil: number;
  circuitBrokenUntil?: number;
  disableThinkingConfig: boolean;
  disableMediaResolution: boolean;
  totalSuccess: number;
  totalErrors: number;
  lastError?: string;
}

export interface KeyPoolState {
  syncedWithModelsList: boolean;
  pendingSync?: Promise<void>;
  knownGenLangModels: Set<string>;
  disabledProviders: Set<GeminiProviderType>;
  preferredProvider?: GeminiProviderType;
  models: ModelRuntimeState[];
}

/** Models with 0/0 free-tier quota or non-vision modalities are strictly excluded. */
export const BLOCKED_MODEL_PATTERN =
  /(gemini-2\.0-flash|gemini-2\.5-pro|gemini-3\.1-pro|tts|live|transcribe|embedding|imagen|lyria|robotics|native-audio|image-gen)/i;

/**
 * Tiered Gemini model pool tuned to real free-tier RPM/TPM quotas.
 */
export const MODEL_POOL_SPECS: GeminiModelSpec[] = [
  // Tầng 1 – Chủ lực siêu nhẹ, ít tốn token, RPM cao
  {
    id: 'gemini-3.5-flash-lite',
    shortLabel: '3.5-lite',
    aliases: ['gemini-3.5-flash-lite'],
    tier: 1,
    rpmLimit: 15,
    safeRpmLimit: 12,
    tpmLimit: 250000,
    supportsThinkingBudget: true,
  },
  {
    id: 'gemini-3.1-flash-lite',
    shortLabel: '3.1-lite',
    aliases: ['gemini-3.1-flash-lite', 'gemini-3.1-flash-lite-preview'],
    tier: 1,
    rpmLimit: 15,
    safeRpmLimit: 12,
    tpmLimit: 250000,
    supportsThinkingBudget: true,
  },
  {
    id: 'gemini-2.5-flash-lite',
    shortLabel: '2.5-lite',
    aliases: ['gemini-2.5-flash-lite'],
    tier: 1,
    rpmLimit: 10,
    safeRpmLimit: 8,
    tpmLimit: 250000,
    supportsThinkingBudget: true,
  },
  // Tầng 2 – Tràn tải & cứu hộ khi Tầng 1 bận hoặc nghỉ cooldown
  {
    id: 'gemini-3.8-flash',
    shortLabel: '3.8-flash',
    aliases: ['gemini-3.8-flash'],
    tier: 2,
    rpmLimit: 5,
    safeRpmLimit: 4,
    tpmLimit: 250000,
    supportsThinkingBudget: true,
  },
  {
    id: 'gemini-3.6-flash',
    shortLabel: '3.6-flash',
    aliases: ['gemini-3.6-flash'],
    tier: 2,
    rpmLimit: 5,
    safeRpmLimit: 4,
    tpmLimit: 250000,
    supportsThinkingBudget: true,
  },
  {
    id: 'gemini-3-flash',
    shortLabel: '3-flash',
    aliases: ['gemini-3-flash', 'gemini-3-flash-preview'],
    tier: 2,
    rpmLimit: 5,
    safeRpmLimit: 4,
    tpmLimit: 250000,
    supportsThinkingBudget: true,
  },
  {
    id: 'gemini-2.5-flash',
    shortLabel: '2.5-flash',
    aliases: ['gemini-2.5-flash'],
    tier: 2,
    rpmLimit: 5,
    safeRpmLimit: 4,
    tpmLimit: 250000,
    supportsThinkingBudget: true,
  },
  {
    id: 'gemini-4-hydrogen',
    shortLabel: '4-hydrogen',
    aliases: ['gemini-4-hydrogen', 'gemini-4-hydrogen-preview'],
    tier: 2,
    rpmLimit: 5,
    safeRpmLimit: 4,
    tpmLimit: 250000,
    supportsThinkingBudget: true,
  },
];

const WINDOW_MS = 60_000;
const CONFLICT_COOLDOWN_MS = 15_000;
const DEFAULT_RATE_LIMIT_COOLDOWN_MS = 35_000;

@Injectable()
export class GeminiModelRouter {
  private readonly logger = new Logger(GeminiModelRouter.name);
  private readonly pools = new Map<string, KeyPoolState>();

  /** Ensures per-key runtime pool state exists for sliding-window tracking. */
  getOrCreatePool(keyHash: string): KeyPoolState {
    let pool = this.pools.get(keyHash);
    if (!pool) {
      pool = {
        syncedWithModelsList: false,
        knownGenLangModels: new Set<string>(),
        disabledProviders: new Set<GeminiProviderType>(),
        models: MODEL_POOL_SPECS.filter(
          (spec) => !BLOCKED_MODEL_PATTERN.test(spec.id),
        ).map((spec) => ({
          spec,
          activeModelId: spec.aliases[0] ?? spec.id,
          aliasIndex: 0,
          unsupported: false,
          timestamps: [],
          inFlight: 0,
          cooldownUntil: 0,
          circuitBrokenUntil: 0,
          disableThinkingConfig: false,
          disableMediaResolution: false,
          totalSuccess: 0,
          totalErrors: 0,
        })),
      };
      this.pools.set(keyHash, pool);
    }
    return pool;
  }

  /**
   * Probes `models.list` once per key to align exact preview/stable model IDs.
   * Silently skips if the key/endpoint only supports Vertex AI direct calls.
   */
  async syncModelsList(keyHash: string, apiKey: string): Promise<void> {
    const pool = this.getOrCreatePool(keyHash);
    if (pool.syncedWithModelsList || !apiKey) return;
    if (pool.pendingSync) {
      await pool.pendingSync;
      return;
    }

    const syncTask = (async () => {
      try {
        const res = await axios.get<{
          models?: Array<{ name?: string }>;
        }>(
          `https://generativelanguage.googleapis.com/v1beta/models?pageSize=200&key=${encodeURIComponent(apiKey)}`,
          { timeout: 5000 },
        );
        const rows = res.data?.models;
        if (Array.isArray(rows) && rows.length > 0) {
          for (const row of rows) {
            const rawName = String(row?.name || '')
              .replace(/^models\//, '')
              .trim();
            if (rawName && !BLOCKED_MODEL_PATTERN.test(rawName)) {
              pool.knownGenLangModels.add(rawName);
            }
          }
          if (pool.knownGenLangModels.size > 0) {
            for (const m of pool.models) {
              const matchedIdx = m.spec.aliases.findIndex((alias) =>
                pool.knownGenLangModels.has(alias),
              );
              if (matchedIdx >= 0) {
                m.aliasIndex = matchedIdx;
                m.activeModelId = m.spec.aliases[matchedIdx];
              }
            }
          }
        }
      } catch (err) {
        this.logger.debug(
          `models.list skipped for keyHash=${keyHash}: ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      } finally {
        pool.syncedWithModelsList = true;
        pool.pendingSync = undefined;
      }
    })();

    syncTask.catch(() => undefined);
    pool.pendingSync = syncTask;
    await syncTask;
  }

  private pruneWindow(state: ModelRuntimeState, now: number): void {
    const cutoff = now - WINDOW_MS;
    if (state.timestamps.length > 0 && state.timestamps[0] <= cutoff) {
      state.timestamps = state.timestamps.filter((ts) => ts > cutoff);
    }
  }

  private pickLeastLoadedInTier(
    models: ModelRuntimeState[],
    tier: 1 | 2,
    excludeIds: Set<string> | undefined,
    now: number,
  ): ModelRuntimeState | null {
    let best: ModelRuntimeState | null = null;
    let bestRatio = Infinity;
    let bestLoad = Infinity;

    for (const m of models) {
      if (m.spec.tier !== tier) continue;
      if (m.unsupported) continue;
      if (excludeIds?.has(m.spec.id)) continue;
      if ((m.circuitBrokenUntil ?? 0) > now || m.cooldownUntil > now) continue;

      const currentLoad = m.timestamps.length + m.inFlight;
      if (currentLoad >= m.spec.safeRpmLimit) continue;

      const ratio = currentLoad / m.spec.safeRpmLimit;
      if (
        ratio < bestRatio ||
        (ratio === bestRatio && m.inFlight < (best?.inFlight ?? Infinity)) ||
        (ratio === bestRatio &&
          m.inFlight === (best?.inFlight ?? Infinity) &&
          currentLoad < bestLoad)
      ) {
        best = m;
        bestRatio = ratio;
        bestLoad = currentLoad;
      }
    }
    return best;
  }

  private estimateNextWaitMs(
    models: ModelRuntimeState[],
    excludeIds: Set<string> | undefined,
    now: number,
  ): number {
    let minWait = 2000;
    for (const m of models) {
      if (m.unsupported || excludeIds?.has(m.spec.id)) continue;
      if (m.cooldownUntil > now) {
        minWait = Math.min(minWait, m.cooldownUntil - now);
        continue;
      }
      if (m.timestamps.length > 0) {
        const oldestExpire = m.timestamps[0] + WINDOW_MS - now;
        if (oldestExpire > 0) {
          minWait = Math.min(minWait, oldestExpire);
        }
      }
    }
    return Math.min(2000, Math.max(500, Math.ceil(minWait)));
  }

  /**
   * Acquires the least-loaded healthy model from Tier 1 first, spilling over
   * to Tier 2 when Tier 1 is saturated or cooling down.
   */
  async acquireBestModel(
    keyHash: string,
    opts?: { excludeIds?: Set<string>; signal?: AbortSignal; preferTier?: 1 | 2 },
  ): Promise<ModelRuntimeState | null> {
    const pool = this.getOrCreatePool(keyHash);
    const excludeIds = opts?.excludeIds;

    while (true) {
      if (opts?.signal?.aborted) {
        return null;
      }

      const eligibleCount = pool.models.filter(
        (m) => !m.unsupported && !excludeIds?.has(m.spec.id),
      ).length;
      if (eligibleCount === 0) {
        return null;
      }

      const now = Date.now();
      for (const m of pool.models) {
        this.pruneWindow(m, now);
      }

      const selected =
        opts?.preferTier === 2
          ? this.pickLeastLoadedInTier(pool.models, 2, excludeIds, now) ??
            this.pickLeastLoadedInTier(pool.models, 1, excludeIds, now)
          : this.pickLeastLoadedInTier(pool.models, 1, excludeIds, now) ??
            this.pickLeastLoadedInTier(pool.models, 2, excludeIds, now);

      if (selected) {
        selected.inFlight += 1;
        selected.timestamps.push(now);
        return selected;
      }

      const waitMs = this.estimateNextWaitMs(pool.models, excludeIds, now);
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

  releaseInFlight(state: ModelRuntimeState): void {
    state.inFlight = Math.max(0, state.inFlight - 1);
  }

  reportSuccess(state: ModelRuntimeState): void {
    state.totalSuccess += 1;
    if ((state.circuitBrokenUntil ?? 0) <= Date.now()) {
      state.cooldownUntil = 0;
      state.circuitBrokenUntil = 0;
    }
  }

  /**
   * Immediately trips a long cooldown (default 10 minutes) on first congestion/timeout
   * so all pending and subsequent batches skip directly to healthy models.
   */
  reportCircuitBreak(
    state: ModelRuntimeState,
    reason: string,
    cooldownMs = 10 * 60_000,
  ): void {
    state.totalErrors += 1;
    state.lastError = reason;
    const until = Date.now() + Math.max(15_000, cooldownMs);
    state.cooldownUntil = Math.max(state.cooldownUntil, until);
    state.circuitBrokenUntil = Math.max(state.circuitBrokenUntil ?? 0, until);
  }

  reportConflictOrServerErr(state: ModelRuntimeState, reason: string): void {
    state.totalErrors += 1;
    state.lastError = reason;
    state.cooldownUntil = Math.max(
      state.cooldownUntil,
      Date.now() + CONFLICT_COOLDOWN_MS,
    );
  }

  reportRateLimit(
    state: ModelRuntimeState,
    retryAfterSec: number | undefined,
    reason: string,
  ): void {
    state.totalErrors += 1;
    state.lastError = reason;
    const waitMs =
      retryAfterSec !== undefined && Number.isFinite(retryAfterSec)
        ? Math.min(120, Math.max(5, retryAfterSec)) * 1000
        : DEFAULT_RATE_LIMIT_COOLDOWN_MS;
    state.cooldownUntil = Math.max(state.cooldownUntil, Date.now() + waitMs);
  }

  /**
   * Switches to the next alias (e.g. `-preview`) on 404, or permanently marks
   * the model unsupported for this session once all aliases are exhausted.
   */
  reportNotFound(
    state: ModelRuntimeState,
    reason: string,
  ): 'switched_alias' | 'marked_unsupported' {
    state.lastError = reason;
    if (state.aliasIndex + 1 < state.spec.aliases.length) {
      state.aliasIndex += 1;
      state.activeModelId = state.spec.aliases[state.aliasIndex];
      return 'switched_alias';
    }
    state.unsupported = true;
    return 'marked_unsupported';
  }

  /**
   * Detects payload compatibility rejections (400) for optional parameters so
   * the caller can immediately retry that model with a stripped payload.
   */
  reportBadRequestCompat(state: ModelRuntimeState, message: string): boolean {
    let changed = false;
    if (/media.?resolution/i.test(message) && !state.disableMediaResolution) {
      state.disableMediaResolution = true;
      changed = true;
    }
    if (
      state.spec.supportsThinkingBudget &&
      !state.disableThinkingConfig &&
      /thinking|invalid argument|unknown name|unsupported/i.test(message)
    ) {
      state.disableThinkingConfig = true;
      changed = true;
    }
    return changed;
  }

  getPoolSummary(keyHash: string): {
    activeModels: string[];
    activeShortLabels: string[];
    tier1ShortLabels: string[];
    tier2ShortLabels: string[];
    unsupportedModels: string[];
    poolSummary: string;
  } {
    const pool = this.getOrCreatePool(keyHash);
    const active = pool.models.filter((m) => !m.unsupported);
    const activeModels = active.map((m) => m.activeModelId);
    const activeShortLabels = active.map((m) => m.spec.shortLabel);
    const tier1ShortLabels = active
      .filter((m) => m.spec.tier === 1)
      .map((m) => m.spec.shortLabel);
    const tier2ShortLabels = active
      .filter((m) => m.spec.tier === 2)
      .map((m) => m.spec.shortLabel);
    const unsupportedModels = pool.models
      .filter((m) => m.unsupported)
      .map((m) => m.activeModelId);
    const poolSummary = `T1: ${tier1ShortLabels.join(', ') || 'none'} | T2: ${tier2ShortLabels.join(', ') || 'none'}`;
    return {
      activeModels,
      activeShortLabels,
      tier1ShortLabels,
      tier2ShortLabels,
      unsupportedModels,
      poolSummary,
    };
  }
}
