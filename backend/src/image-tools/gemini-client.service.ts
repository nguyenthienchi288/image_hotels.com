import { BadRequestException, Injectable, Logger, Optional } from '@nestjs/common';
import axios from 'axios';
import * as crypto from 'crypto';
import {
  GeminiModelRouter,
  GeminiProviderType,
  KeyPoolState,
  MODEL_POOL_SPECS,
  ModelRuntimeState,
} from './gemini-model-router.service';
import {
  GeminiConfigStatus,
  GeminiTestResult,
} from './scene-classifier.types';

export type { GeminiProviderType } from './gemini-model-router.service';

interface CandidateEndpoint {
  provider: GeminiProviderType;
  model: string;
  url: string;
}

export interface GenerateGeminiJsonOptions {
  apiKey?: string;
  projectNumber?: string;
  timeoutMs?: number;
  temperature?: number;
  maxOutputTokens?: number;
  disableThinking?: boolean;
  preferTier?: 1 | 2;
  maxAttempts?: number;
  circuitBreakerCooldownMs?: number;
  signal?: AbortSignal;
  onCongestion?: (info: {
    model: string;
    status?: number;
    reason: string;
  }) => void;
}

export interface GenerateGeminiJsonResult {
  json: unknown;
  rawText: string;
  provider: GeminiProviderType;
  model: string;
  shortLabel: string;
  tier: 1 | 2;
}

/** Extracts and parses JSON (object or array) from raw Gemini model text. */
export function extractJsonFromGeminiText(raw: string): unknown {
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
export class GeminiClientService {
  private readonly logger = new Logger(GeminiClientService.name);
  private readonly modelRouter: GeminiModelRouter;

  constructor(@Optional() router?: GeminiModelRouter) {
    this.modelRouter = router ?? new GeminiModelRouter();
  }

  getRouter(): GeminiModelRouter {
    return this.modelRouter;
  }

  getDefaultApiKey(): string {
    return (process.env.GEMINI_API_KEY || '').trim();
  }

  getDefaultProjectNumber(): string {
    return (process.env.GEMINI_PROJECT_NUMBER || '').trim();
  }

  resolveEffectiveKey(overrideKey?: string): string {
    const custom = (overrideKey || '').trim();
    return custom || this.getDefaultApiKey();
  }

  detectKeyType(apiKey: string): 'vertex_aq' | 'aiza' | 'other' | 'none' {
    const clean = (apiKey || '').trim();
    if (!clean) return 'none';
    if (clean.startsWith('AQ.')) return 'vertex_aq';
    if (clean.startsWith('AIza')) return 'aiza';
    return 'other';
  }

  maskKey(apiKey: string): string {
    const clean = (apiKey || '').trim();
    if (!clean) return '';
    if (clean.length <= 12) return `${clean.slice(0, 4)}***`;
    return `${clean.slice(0, 8)}...${clean.slice(-5)}`;
  }

  getConfigStatus(): GeminiConfigStatus {
    const defaultKey = this.getDefaultApiKey();
    const projectNumber = this.getDefaultProjectNumber();
    return {
      hasDefaultKey: Boolean(defaultKey),
      maskedKey: this.maskKey(defaultKey),
      projectNumber,
      keyType: this.detectKeyType(defaultKey),
    };
  }

  getKeyCacheHash(apiKey: string, projectNumber: string): string {
    return crypto
      .createHash('sha256')
      .update(`${apiKey}::${projectNumber}`)
      .digest('hex')
      .slice(0, 16);
  }

  private buildModelUrl(
    provider: GeminiProviderType,
    model: string,
    apiKey: string,
    projectNumber: string,
  ): string | null {
    const encodedKey = encodeURIComponent(apiKey);
    if (provider === 'vertex-express') {
      return `https://aiplatform.googleapis.com/v1/publishers/google/models/${model}:generateContent?key=${encodedKey}`;
    }
    if (provider === 'vertex-project') {
      if (!projectNumber) return null;
      return `https://aiplatform.googleapis.com/v1beta1/projects/${encodeURIComponent(projectNumber)}/locations/global/publishers/google/models/${model}:generateContent?key=${encodedKey}`;
    }
    return `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodedKey}`;
  }

  private buildProviderOrder(
    apiKey: string,
    pool?: KeyPoolState,
  ): GeminiProviderType[] {
    const base: GeminiProviderType[] = apiKey.startsWith('AQ.')
      ? ['vertex-express', 'vertex-project', 'generativelanguage']
      : ['generativelanguage', 'vertex-express'];

    const filtered = pool
      ? base.filter((p) => !pool.disabledProviders.has(p))
      : base;
    const ordered = filtered.length > 0 ? filtered : base;

    if (
      pool?.preferredProvider &&
      !pool.disabledProviders.has(pool.preferredProvider)
    ) {
      return [
        pool.preferredProvider,
        ...ordered.filter((p) => p !== pool.preferredProvider),
      ];
    }
    return ordered;
  }

  buildCandidateEndpoints(
    apiKey: string,
    projectNumber: string,
  ): CandidateEndpoint[] {
    const endpoints: CandidateEndpoint[] = [];
    const providers = this.buildProviderOrder(apiKey);
    for (const provider of providers) {
      for (const spec of MODEL_POOL_SPECS) {
        const url = this.buildModelUrl(provider, spec.id, apiKey, projectNumber);
        if (url) {
          endpoints.push({ provider, model: spec.id, url });
        }
      }
    }
    return endpoints;
  }

  private buildPayload(
    parts: unknown[],
    state: ModelRuntimeState,
    opts?: GenerateGeminiJsonOptions,
  ) {
    const generationConfig: Record<string, unknown> = {
      temperature: opts?.temperature ?? 0,
      maxOutputTokens: opts?.maxOutputTokens ?? 600,
      responseMimeType: 'application/json',
    };

    if (
      state.spec.supportsThinkingBudget &&
      !state.disableThinkingConfig &&
      opts?.disableThinking !== false
    ) {
      generationConfig.thinkingConfig = { thinkingBudget: 0 };
    }

    return {
      contents: [
        {
          role: 'user',
          parts,
        },
      ],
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
    const rawRetry = axErr?.response?.headers?.['retry-after'];
    const parsedRetry =
      rawRetry !== undefined ? Number(String(rawRetry).trim()) : NaN;
    const retryAfterSec = Number.isFinite(parsedRetry)
      ? parsedRetry
      : undefined;

    const apiMsg =
      axErr?.response?.data?.error?.message ||
      axErr?.response?.data?.message ||
      axErr?.message ||
      String(err);
    const isTimeout =
      axErr?.code === 'ECONNABORTED' ||
      axErr?.code === 'ERR_CANCELED' ||
      axErr?.code === 'ETIMEDOUT' ||
      axErr?.name === 'AbortError' ||
      /timeout|aborted|canceled/i.test(apiMsg);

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

  /**
   * Executes a JSON Gemini request using `GeminiModelRouter` with sliding-window
   * balancing across Tier 1/Tier 2 models and instant failover on 404/409/429/500/503/timeout.
   */
  async generateJsonContent(
    parts: unknown[],
    options?: GenerateGeminiJsonOptions,
  ): Promise<GenerateGeminiJsonResult> {
    const apiKey = this.resolveEffectiveKey(options?.apiKey);
    if (!apiKey) {
      throw new BadRequestException(
        'Chưa cấu hình GEMINI_API_KEY trên máy chủ và chưa nhập Key tùy chỉnh.',
      );
    }
    const projectNumber =
      (options?.projectNumber || '').trim() || this.getDefaultProjectNumber();
    const timeoutMs = options?.timeoutMs ?? 18_000;
    const maxAttempts = options?.maxAttempts ?? 8;
    const cacheHash = this.getKeyCacheHash(apiKey, projectNumber);
    const pool = this.modelRouter.getOrCreatePool(cacheHash);

    await this.modelRouter.syncModelsList(cacheHash, apiKey);

    const triedModelIds = new Set<string>();
    const errorNotes: string[] = [];

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      if (options?.signal?.aborted) {
        throw new Error('Tiến trình gọi Gemini đã bị hủy.');
      }

      const state = await this.modelRouter.acquireBestModel(cacheHash, {
        excludeIds: triedModelIds,
        signal: options?.signal,
        preferTier: options?.preferTier,
      });
      if (!state) {
        break;
      }

      try {
        const providers = this.buildProviderOrder(apiKey, pool);
        let handledToNextModel = false;
        let lastErrForModel = '';

        for (const provider of providers) {
          if (pool.disabledProviders.has(provider)) continue;

          // Cho phép thử tối đa 2 lần trên cùng provider nếu cần đổi alias 404 hoặc bỏ thinkingConfig 400
          for (let subTry = 0; subTry < 2; subTry++) {
            const currentModelId = state.activeModelId;
            const url = this.buildModelUrl(
              provider,
              currentModelId,
              apiKey,
              projectNumber,
            );
            if (!url) break;

            try {
              const payload = this.buildPayload(parts, state, options);
              const data = await this.postOnce(
                url,
                payload,
                timeoutMs,
                options?.signal,
              );
              const rawText = this.extractTextFromResponse(data);
              const json = extractJsonFromGeminiText(rawText);
              this.modelRouter.reportSuccess(state);
              pool.preferredProvider = provider;
              return {
                json,
                rawText,
                provider,
                model: currentModelId,
                shortLabel: state.spec.shortLabel,
                tier: state.spec.tier,
              };
            } catch (err) {
              if (options?.signal?.aborted) {
                throw new Error('Tiến trình gọi Gemini đã bị hủy.');
              }
              const { status, message, retryAfterSec, isTimeout } =
                this.extractErrorInfo(err);
              const compactMsg = message.replace(/\s+/g, ' ').trim().slice(0, 160);
              lastErrForModel = compactMsg;
              const note = `${provider}/${currentModelId}${status ? ` (HTTP ${status})` : ''}: ${compactMsg}`;
              if (!errorNotes.includes(note)) {
                errorNotes.push(note);
              }

              // 403 API disabled trên provider (vd Vertex chưa bật API) -> bỏ qua provider, giữ nguyên model
              if (
                status === 403 &&
                /not been used|disabled|service_blocked/i.test(message)
              ) {
                pool.disabledProviders.add(provider);
                break;
              }

              // 400 do thinkingConfig / mediaResolution -> tắt cờ tương ứng và thử lại ngay
              if (
                status === 400 &&
                this.modelRouter.reportBadRequestCompat(state, message)
              ) {
                continue;
              }

              // 404 model không tồn tại trên provider này: thử alias -preview nếu cùng provider ưa thích, hoặc sang provider kế
              if (status === 404) {
                const remainingProviders = providers.filter(
                  (p) => p !== provider && !pool.disabledProviders.has(p),
                );
                if (remainingProviders.length === 0 || provider === pool.preferredProvider) {
                  const res404 = this.modelRouter.reportNotFound(state, compactMsg);
                  if (res404 === 'switched_alias') {
                    continue;
                  }
                  triedModelIds.add(state.spec.id);
                  handledToNextModel = true;
                }
                break;
              }

              // 409 Conflict / 500 / 503 / Timeout -> nghỉ 15s (hoặc Circuit Breaker) & failover tức thì sang model khác
              if (
                status === 409 ||
                status === 500 ||
                status === 503 ||
                isTimeout
              ) {
                if (
                  options?.circuitBreakerCooldownMs &&
                  options.circuitBreakerCooldownMs > 0
                ) {
                  this.modelRouter.reportCircuitBreak(
                    state,
                    compactMsg,
                    options.circuitBreakerCooldownMs,
                  );
                } else {
                  this.modelRouter.reportConflictOrServerErr(state, compactMsg);
                }
                options?.onCongestion?.({
                  model: currentModelId,
                  status,
                  reason: compactMsg,
                });
                triedModelIds.add(state.spec.id);
                handledToNextModel = true;
                break;
              }

              // 429 Rate Limit -> đọc Retry-After (hoặc Circuit Breaker) & failover tức thì
              if (status === 429) {
                if (
                  options?.circuitBreakerCooldownMs &&
                  options.circuitBreakerCooldownMs > 0
                ) {
                  this.modelRouter.reportCircuitBreak(
                    state,
                    compactMsg,
                    options.circuitBreakerCooldownMs,
                  );
                } else {
                  this.modelRouter.reportRateLimit(
                    state,
                    retryAfterSec,
                    compactMsg,
                  );
                }
                options?.onCongestion?.({
                  model: currentModelId,
                  status: 429,
                  reason: compactMsg,
                });
                triedModelIds.add(state.spec.id);
                handledToNextModel = true;
                break;
              }

              // Lỗi khác (vd 401/403 key sai) -> thử provider tiếp theo, rồi chuyển model
              break;
            }
          }

          if (handledToNextModel) {
            break;
          }
        }

        if (!handledToNextModel && !state.unsupported && lastErrForModel) {
          this.modelRouter.reportConflictOrServerErr(state, lastErrForModel);
        }
        triedModelIds.add(state.spec.id);
      } finally {
        this.modelRouter.releaseInFlight(state);
      }
    }

    throw new Error(
      errorNotes.length > 0
        ? errorNotes.slice(0, 4).join(' | ')
        : 'Không kết nối được tới bất kỳ model Gemini nào trong Router Pool.',
    );
  }

  async testKey(overrideKey?: string): Promise<GeminiTestResult> {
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

    const projectNumber = this.getDefaultProjectNumber();
    const cacheHash = this.getKeyCacheHash(apiKey, projectNumber);
    const startedAt = Date.now();
    try {
      const res = await this.generateJsonContent(
        [{ text: 'Reply ONLY valid JSON: {"ok":true}' }],
        {
          apiKey,
          timeoutMs: 18_000,
          maxOutputTokens: 64,
        },
      );
      const summary = this.modelRouter.getPoolSummary(cacheHash);
      return {
        ok: true,
        provider: res.provider,
        model: res.model,
        maskedKey,
        latencyMs: Date.now() - startedAt,
        activeModels: summary.activeModels,
        activeShortLabels: summary.activeShortLabels,
        poolSummary: summary.poolSummary,
      };
    } catch (err) {
      const { message } = this.extractErrorInfo(err);
      const summary = this.modelRouter.getPoolSummary(cacheHash);
      return {
        ok: false,
        maskedKey,
        latencyMs: Date.now() - startedAt,
        error: message,
        activeModels: summary.activeModels,
        activeShortLabels: summary.activeShortLabels,
        poolSummary: summary.poolSummary,
      };
    }
  }
}
