import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import axios from 'axios';
import * as crypto from 'crypto';
import {
  GeminiConfigStatus,
  GeminiTestResult,
} from './scene-classifier.types';

export type GeminiProviderType =
  | 'vertex-express'
  | 'vertex-project'
  | 'generativelanguage';

interface CandidateEndpoint {
  provider: GeminiProviderType;
  model: string;
  url: string;
}

interface CachedRoute {
  provider: GeminiProviderType;
  model: string;
  url: string;
}

const FLASH_MODEL_CHAIN = [
  'gemini-3.5-flash-lite',
  'gemini-3.8-flash',
  'gemini-2.5-flash',
  'gemini-2.5-flash-lite',
  'gemini-2.0-flash',
];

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
  private routeCache = new Map<string, CachedRoute>();
  private pendingRouteDiscovery = new Map<string, Promise<CachedRoute>>();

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

  private getKeyCacheHash(apiKey: string, projectNumber: string): string {
    return crypto
      .createHash('sha256')
      .update(`${apiKey}::${projectNumber}`)
      .digest('hex')
      .slice(0, 16);
  }

  buildCandidateEndpoints(
    apiKey: string,
    projectNumber: string,
  ): CandidateEndpoint[] {
    const encodedKey = encodeURIComponent(apiKey);
    const isAq = apiKey.startsWith('AQ.');
    const endpoints: CandidateEndpoint[] = [];

    const makeProviderUrl = (
      provider: GeminiProviderType,
      model: string,
    ): string | null => {
      if (provider === 'vertex-express') {
        return `https://aiplatform.googleapis.com/v1/publishers/google/models/${model}:generateContent?key=${encodedKey}`;
      }
      if (provider === 'vertex-project') {
        if (!projectNumber) return null;
        return `https://aiplatform.googleapis.com/v1beta1/projects/${encodeURIComponent(projectNumber)}/locations/global/publishers/google/models/${model}:generateContent?key=${encodedKey}`;
      }
      return `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodedKey}`;
    };

    const providerOrder: GeminiProviderType[] = isAq
      ? ['vertex-express', 'vertex-project', 'generativelanguage']
      : ['generativelanguage', 'vertex-express'];

    for (const provider of providerOrder) {
      for (const model of FLASH_MODEL_CHAIN) {
        const url = makeProviderUrl(provider, model);
        if (url) {
          endpoints.push({ provider, model, url });
        }
      }
    }

    return endpoints;
  }

  private buildPayload(parts: unknown[], temperature = 0.1) {
    return {
      contents: [
        {
          role: 'user',
          parts,
        },
      ],
      generationConfig: {
        temperature,
        responseMimeType: 'application/json',
      },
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

  private extractErrorMessage(err: unknown): {
    status?: number;
    message: string;
  } {
    const axErr = err as {
      response?: {
        status?: number;
        data?: { error?: { message?: string }; message?: string };
      };
      message?: string;
    };
    const status = axErr?.response?.status;
    const apiMsg =
      axErr?.response?.data?.error?.message ||
      axErr?.response?.data?.message ||
      axErr?.message ||
      String(err);
    return { status, message: apiMsg };
  }

  private async postWithRetry(
    url: string,
    payload: unknown,
    timeoutMs: number,
    maxRateLimitRetries = 3,
  ): Promise<unknown> {
    let attempt = 0;
    while (true) {
      try {
        const res = await axios.post(url, payload, {
          timeout: timeoutMs,
          headers: { 'Content-Type': 'application/json' },
        });
        return res.data;
      } catch (err) {
        const { status } = this.extractErrorMessage(err);
        if ((status === 429 || status === 503) && attempt < maxRateLimitRetries) {
          const backoffMs =
            1200 * Math.pow(2, attempt) + Math.floor(Math.random() * 450);
          attempt += 1;
          await new Promise((r) => setTimeout(r, backoffMs));
          continue;
        }
        throw err;
      }
    }
  }

  private async discoverWorkingRoute(
    apiKey: string,
    projectNumber: string,
    parts: unknown[],
    timeoutMs: number,
  ): Promise<{ route: CachedRoute; data: unknown }> {
    const candidates = this.buildCandidateEndpoints(apiKey, projectNumber);
    const payload = this.buildPayload(parts, 0.1);
    const disabledProviders = new Set<GeminiProviderType>();
    let lastErrMsg = 'Không kết nối được tới Gemini API.';

    for (const candidate of candidates) {
      if (disabledProviders.has(candidate.provider)) {
        continue;
      }
      try {
        const data = await this.postWithRetry(
          candidate.url,
          payload,
          timeoutMs,
          1,
        );
        const text = this.extractTextFromResponse(data);
        if (text) {
          const route: CachedRoute = {
            provider: candidate.provider,
            model: candidate.model,
            url: candidate.url,
          };
          this.logger.log(
            `Gemini route ready: ${route.provider} (${route.model}) [${this.maskKey(apiKey)}]`,
          );
          return { route, data };
        }
      } catch (err) {
        const { status, message } = this.extractErrorMessage(err);
        lastErrMsg = `${candidate.provider}/${candidate.model}${status ? ` (${status})` : ''}: ${message}`;
        if (
          status === 403 &&
          /not been used|disabled|service_blocked/i.test(message)
        ) {
          disabledProviders.add(candidate.provider);
        }
      }
    }

    throw new Error(lastErrMsg);
  }

  async generateJsonContent(
    parts: unknown[],
    options?: {
      apiKey?: string;
      projectNumber?: string;
      timeoutMs?: number;
      forceRediscover?: boolean;
    },
  ): Promise<{
    json: unknown;
    rawText: string;
    provider: GeminiProviderType;
    model: string;
  }> {
    const apiKey = this.resolveEffectiveKey(options?.apiKey);
    if (!apiKey) {
      throw new BadRequestException(
        'Chưa cấu hình GEMINI_API_KEY trên máy chủ và chưa nhập Key tùy chỉnh.',
      );
    }
    const projectNumber =
      (options?.projectNumber || '').trim() || this.getDefaultProjectNumber();
    const timeoutMs = options?.timeoutMs ?? 45000;
    const cacheHash = this.getKeyCacheHash(apiKey, projectNumber);

    if (!options?.forceRediscover) {
      const cached = this.routeCache.get(cacheHash);
      if (cached) {
        try {
          const data = await this.postWithRetry(
            cached.url,
            this.buildPayload(parts, 0.1),
            timeoutMs,
            3,
          );
          const rawText = this.extractTextFromResponse(data);
          const json = extractJsonFromGeminiText(rawText);
          return {
            json,
            rawText,
            provider: cached.provider,
            model: cached.model,
          };
        } catch (err) {
          const { status } = this.extractErrorMessage(err);
          // Nếu lỗi quyền/endpoint cũ không còn hợp lệ -> xóa cache để dò lại
          if (status && status !== 429 && status !== 503) {
            this.routeCache.delete(cacheHash);
          } else {
            throw err;
          }
        }
      }
    }

    // Gộp chung discovery nếu nhiều worker gọi song song lần đầu
    let pending = this.pendingRouteDiscovery.get(cacheHash);
    if (!pending) {
      const discoveryPromise = this.discoverWorkingRoute(
        apiKey,
        projectNumber,
        parts,
        timeoutMs,
      ).then(({ route, data }) => {
        this.routeCache.set(cacheHash, route);
        return { route, data };
      });

      pending = discoveryPromise.then((r) => r.route);
      pending.catch(() => undefined);
      this.pendingRouteDiscovery.set(cacheHash, pending);

      try {
        const { route, data } = await discoveryPromise;
        const rawText = this.extractTextFromResponse(data);
        const json = extractJsonFromGeminiText(rawText);
        return {
          json,
          rawText,
          provider: route.provider,
          model: route.model,
        };
      } finally {
        this.pendingRouteDiscovery.delete(cacheHash);
      }
    }

    const discoveredRoute = await pending;
    const data = await this.postWithRetry(
      discoveredRoute.url,
      this.buildPayload(parts, 0.1),
      timeoutMs,
      3,
    );
    const rawText = this.extractTextFromResponse(data);
    const json = extractJsonFromGeminiText(rawText);
    return {
      json,
      rawText,
      provider: discoveredRoute.provider,
      model: discoveredRoute.model,
    };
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

    const startedAt = Date.now();
    try {
      const res = await this.generateJsonContent(
        [{ text: 'Reply ONLY valid JSON: {"ok":true}' }],
        {
          apiKey,
          timeoutMs: 15000,
          forceRediscover: true,
        },
      );
      return {
        ok: true,
        provider: res.provider,
        model: res.model,
        maskedKey,
        latencyMs: Date.now() - startedAt,
      };
    } catch (err) {
      const { message } = this.extractErrorMessage(err);
      return {
        ok: false,
        maskedKey,
        latencyMs: Date.now() - startedAt,
        error: message,
      };
    }
  }
}
