import {
  BadRequestException,
  Injectable,
  Logger,
  Optional,
} from '@nestjs/common';
import axios from 'axios';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { AiHubService } from '../ai-hub/ai-hub.service';
import {
  ActiveKeyDescriptor,
  GeminiModelRouter,
  GeminiProviderType,
  GeminiTaskType,
  MatrixSlotState,
  MODEL_POOL_SPECS,
  resolveBackendDataDir,
} from './gemini-model-router.service';
import {
  GeminiConfigStatus,
  GeminiMatrixTelemetry,
  GeminiPoolKeyHealthResult,
  GeminiPoolStatusResponse,
  GeminiPoolTestResponse,
  GeminiTestResult,
  ManagedGeminiKeyInfo,
} from './scene-classifier.types';

export type { GeminiProviderType } from './gemini-model-router.service';

interface PersistedKeyRecord {
  id: string;
  label: string;
  apiKey: string;
  projectNumber?: string;
  enabled: boolean;
  createdAt: number;
  lastTestedAt?: number;
  lastTestOk?: boolean;
  lastTestLatencyMs?: number;
  lastTestModel?: string;
  lastTestError?: string;
}

interface ApiKeysStoreFile {
  version: number;
  keys: PersistedKeyRecord[];
}

export interface GenerateGeminiJsonOptions {
  apiKey?: string;
  projectNumber?: string;
  taskType?: GeminiTaskType;
  preferTier?: 1 | 2;
  excludeModels?: string[];
  timeoutMs?: number;
  temperature?: number;
  maxOutputTokens?: number;
  disableThinking?: boolean;
  maxAttempts?: number;
  circuitBreakerCooldownMs?: number;
  estimatedTokens?: number;
  signal?: AbortSignal;
  onCongestion?: (info: {
    model: string;
    keyId?: string;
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
  keyId: string;
  keyLabel: string;
  slotId: string;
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
  private readonly keysFilePath = path.join(
    resolveBackendDataDir(),
    'api-keys.json',
  );
  private keyRecords: PersistedKeyRecord[] = [];

  constructor(
    @Optional() router?: GeminiModelRouter,
    @Optional() private readonly aiHub?: AiHubService,
  ) {
    this.modelRouter = router ?? new GeminiModelRouter();
    this.loadOrSeedKeyStore();
  }

  getRouter(): GeminiModelRouter {
    return this.modelRouter;
  }

  private sanitizeKeyRecords(records: PersistedKeyRecord[]): PersistedKeyRecord[] {
    const seenKeys = new Set<string>();
    const out: PersistedKeyRecord[] = [];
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
        createdAt: rec.createdAt || Date.now(),
        lastTestedAt: rec.lastTestedAt,
        lastTestOk: rec.lastTestOk,
        lastTestLatencyMs: rec.lastTestLatencyMs,
        lastTestModel: rec.lastTestModel,
        lastTestError: rec.lastTestError,
      });
    }
    return out;
  }

  private loadOrSeedKeyStore(): void {
    try {
      fs.mkdirSync(path.dirname(this.keysFilePath), { recursive: true });
      if (fs.existsSync(this.keysFilePath)) {
        const raw = fs.readFileSync(this.keysFilePath, 'utf8');
        const parsed = JSON.parse(raw) as Partial<ApiKeysStoreFile>;
        if (Array.isArray(parsed?.keys) && parsed.keys.length > 0) {
          this.keyRecords = this.sanitizeKeyRecords(parsed.keys);
          return;
        }
      }
    } catch (err) {
      this.logger.warn(
        `Could not read api-keys.json, falling back to env seed: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }

    // Seed from environment variables (GEMINI_API_KEYS + GEMINI_API_KEY)
    const rawPool = [
      ...(process.env.GEMINI_API_KEYS || '').split(','),
      process.env.GEMINI_API_KEY || '',
    ]
      .map((s) => s.trim())
      .filter(Boolean);

    const uniqueEnvKeys = Array.from(new Set(rawPool));
    const defaultProj = (process.env.GEMINI_PROJECT_NUMBER || '').trim();

    this.keyRecords = uniqueEnvKeys.map((apiKey, idx) => ({
      id: idx === 0 ? 'key_primary' : `key_env_${idx}`,
      label: idx === 0 ? 'Key mặc định (.env)' : `Key ${idx + 1}`,
      apiKey,
      // Only attach GEMINI_PROJECT_NUMBER automatically if explicitly paired on legacy single-key setup
      projectNumber:
        uniqueEnvKeys.length === 1 && defaultProj ? defaultProj : undefined,
      enabled: true,
      createdAt: Date.now() + idx,
    }));

    if (this.keyRecords.length > 0) {
      this.saveKeyStore();
    }
  }

  private saveKeyStore(): void {
    try {
      fs.mkdirSync(path.dirname(this.keysFilePath), { recursive: true });
      const payload: ApiKeysStoreFile = {
        version: 1,
        keys: this.keyRecords,
      };
      fs.writeFileSync(
        this.keysFilePath,
        JSON.stringify(payload, null, 2),
        'utf8',
      );
    } catch (err) {
      this.logger.warn(
        `Could not persist api-keys.json: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }

  private toDescriptor(rec: PersistedKeyRecord): ActiveKeyDescriptor {
    const detected = this.detectKeyType(rec.apiKey);
    return {
      id: rec.id,
      label: rec.label,
      maskedKey: this.maskKey(rec.apiKey),
      apiKey: rec.apiKey,
      keyType: detected === 'none' ? 'other' : detected,
      projectNumber: rec.projectNumber,
      enabled: rec.enabled,
    };
  }

  getDefaultApiKey(): string {
    if (this.aiHub) return this.aiHub.resolveEffectiveKey();
    const active = this.keyRecords.find((k) => k.enabled) || this.keyRecords[0];
    return active?.apiKey || (process.env.GEMINI_API_KEY || '').trim();
  }

  getDefaultProjectNumber(): string {
    if (this.aiHub) return this.aiHub.getDefaultProjectNumber();
    const withProj = this.keyRecords.find((k) => Boolean(k.projectNumber));
    return (
      withProj?.projectNumber ||
      (process.env.GEMINI_PROJECT_NUMBER || '').trim()
    );
  }

  resolveEffectiveKey(overrideKey?: string): string {
    if (this.aiHub) return this.aiHub.resolveEffectiveKey(overrideKey);
    const custom = (overrideKey || '').trim();
    return custom || this.getDefaultApiKey();
  }

  hasAnyActiveKey(overrideKey?: string): boolean {
    if (this.aiHub) return this.aiHub.hasAnyActiveKey(overrideKey);
    if ((overrideKey || '').trim()) return true;
    return this.keyRecords.some((k) => k.enabled && k.apiKey.trim().length > 0);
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

  getKeyCacheHash(apiKey: string, projectNumber: string): string {
    return crypto
      .createHash('sha256')
      .update(`${apiKey}::${projectNumber}`)
      .digest('hex')
      .slice(0, 16);
  }

  getActiveKeyDescriptors(overrideKey?: string): ActiveKeyDescriptor[] {
    const custom = (overrideKey || '').trim();
    const managedMatch = custom
      ? this.keyRecords.find((r) => r.apiKey === custom)
      : undefined;

    // If no override OR override already belongs to the managed pool -> use full enabled pool
    if (!custom || managedMatch) {
      const enabled = this.keyRecords
        .filter((k) => k.enabled && k.apiKey.trim().length > 0)
        .map((k) => this.toDescriptor(k));
      if (enabled.length > 0) return enabled;
    }

    if (custom) {
      const dt = this.detectKeyType(custom);
      return [
        {
          id: `custom_${this.getKeyCacheHash(custom, '').slice(0, 6)}`,
          label: 'Custom Key',
          maskedKey: this.maskKey(custom),
          apiKey: custom,
          keyType: dt === 'none' ? 'other' : dt,
          enabled: true,
        },
      ];
    }

    return [];
  }

  getAllDescriptors(): ActiveKeyDescriptor[] {
    return this.keyRecords.map((r) => this.toDescriptor(r));
  }

  getMatrixTelemetry(taskType: GeminiTaskType = 'vision'): GeminiMatrixTelemetry {
    if (this.aiHub) {
      const t = this.aiHub.getTelemetry(taskType);
      return {
        dateKey: t.dateKey,
        totalKeys: t.totalKeys,
        enabledKeys: t.enabledKeys,
        totalModels: t.totalModels,
        totalSlots: t.totalSlots,
        healthySlots: t.healthySlots,
        coolingSlots: t.coolingSlots,
        unsupportedSlots: t.unsupportedSlots,
        avgLoadPct: t.avgLoadPct,
        totalDailyRequests: t.totalDailyRequests,
        totalInFlight: t.totalInFlight,
        perKeyStats: t.perKeyStats,
        perModelStats: t.perModelStats.map((m) => ({
          modelId: m.modelId,
          activeModelId: m.activeModelId,
          shortLabel: m.shortLabel,
          tier: m.tier,
          taskType: m.taskType,
          softCapRpm: m.softCapRpm,
          rpmLimit: m.rpmLimit,
          minSpacingMs: m.minSpacingMs,
          dailyRequests: m.dailyRequests,
          inFlight: m.inFlight,
          healthySlots: m.healthySlots,
          coolingSlots: m.coolingSlots,
          unsupportedSlots: m.unsupportedSlots,
          loadPct: m.loadPct,
        })),
        summaryBanner: t.summaryBanner,
      };
    }
    return this.modelRouter.getMatrixTelemetry(
      this.getAllDescriptors(),
      taskType,
    );
  }

  listManagedKeys(): ManagedGeminiKeyInfo[] {
    if (this.aiHub) return this.aiHub.getKeyInfoList();
    const telemetry = this.getMatrixTelemetry('vision');
    const byId = new Map(telemetry.perKeyStats.map((s) => [s.keyId, s]));
    return this.keyRecords.map((rec) => {
      const st = byId.get(rec.id);
      const dt = this.detectKeyType(rec.apiKey);
      return {
        id: rec.id,
        label: rec.label,
        maskedKey: this.maskKey(rec.apiKey),
        keyType: dt === 'none' ? 'other' : dt,
        projectNumber: rec.projectNumber,
        enabled: rec.enabled,
        createdAt: rec.createdAt,
        lastTestedAt: rec.lastTestedAt,
        lastTestOk: rec.lastTestOk,
        lastTestLatencyMs: rec.lastTestLatencyMs,
        lastTestModel: rec.lastTestModel,
        lastTestError: rec.lastTestError,
        dailyRequests: st?.dailyRequests ?? 0,
        activeSlots: st?.healthySlots ?? 0,
        coolingSlots: st?.coolingSlots ?? 0,
        unsupportedSlots: st?.unsupportedSlots ?? 0,
      };
    });
  }

  getPoolStatus(): GeminiPoolStatusResponse {
    return {
      keys: this.listManagedKeys(),
      telemetry: this.getMatrixTelemetry('vision'),
    };
  }

  addManagedKey(input: {
    label?: string;
    apiKey: string;
    projectNumber?: string;
  }): GeminiPoolStatusResponse {
    if (this.aiHub) {
      this.aiHub.addKey(input);
      return this.getPoolStatus();
    }
    const cleanKey = String(input?.apiKey || '').trim();
    if (!cleanKey || cleanKey.length < 16) {
      throw new BadRequestException('API Key không hợp lệ (quá ngắn).');
    }
    const existing = this.keyRecords.find((r) => r.apiKey === cleanKey);
    if (existing) {
      existing.enabled = true;
      if (input.label?.trim()) existing.label = input.label.trim();
      if (input.projectNumber?.trim()) {
        existing.projectNumber = input.projectNumber.trim();
      }
      this.saveKeyStore();
      return this.getPoolStatus();
    }

    const id = `key_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    this.keyRecords.push({
      id,
      label:
        String(input.label || '').trim() || `Key ${this.keyRecords.length + 1}`,
      apiKey: cleanKey,
      projectNumber: String(input.projectNumber || '').trim() || undefined,
      enabled: true,
      createdAt: Date.now(),
    });
    this.keyRecords = this.sanitizeKeyRecords(this.keyRecords);
    this.saveKeyStore();
    return this.getPoolStatus();
  }

  toggleManagedKey(
    id: string,
    updates: { enabled?: boolean; label?: string },
  ): GeminiPoolStatusResponse {
    if (this.aiHub) {
      this.aiHub.toggleKey(id, updates);
      return this.getPoolStatus();
    }
    const rec = this.keyRecords.find((r) => r.id === id);
    if (!rec) {
      throw new BadRequestException(`Không tìm thấy Key "${id}".`);
    }
    if (typeof updates.enabled === 'boolean') {
      rec.enabled = updates.enabled;
    }
    if (typeof updates.label === 'string' && updates.label.trim()) {
      rec.label = updates.label.trim();
    }
    this.saveKeyStore();
    return this.getPoolStatus();
  }

  removeManagedKey(id: string): GeminiPoolStatusResponse {
    if (this.aiHub) {
      this.aiHub.removeKey(id);
      return this.getPoolStatus();
    }
    const idx = this.keyRecords.findIndex((r) => r.id === id);
    if (idx < 0) {
      throw new BadRequestException(`Không tìm thấy Key "${id}".`);
    }
    if (this.keyRecords.length <= 1) {
      throw new BadRequestException(
        'Cần giữ lại ít nhất 1 API Key trong hệ thống.',
      );
    }
    this.keyRecords.splice(idx, 1);
    this.saveKeyStore();
    return this.getPoolStatus();
  }

  getConfigStatus(): GeminiConfigStatus {
    if (this.aiHub) {
      const hubStatus = this.aiHub.getStatus();
      const t = hubStatus.telemetry;
      const firstKey = hubStatus.keys?.[0];
      return {
        hasDefaultKey:
          hubStatus.masterEnabled && hubStatus.keys.some((k) => k.enabled),
        maskedKey: firstKey?.maskedKey || '',
        projectNumber: firstKey?.projectNumber,
        keyType: firstKey?.keyType || 'none',
        totalKeys: t.totalKeys,
        enabledKeys: t.enabledKeys,
        totalModels: t.totalModels,
        totalSlots: t.totalSlots,
        healthySlots: t.healthySlots,
        loadBalanceBanner: hubStatus.masterEnabled
          ? t.summaryBanner
          : 'Cong tac Tong Gemini API Hub dang TAT — dang chay che do Offline',
      };
    }
    const defaultKey = this.getDefaultApiKey();
    const projectNumber = this.getDefaultProjectNumber();
    const telemetry = this.getMatrixTelemetry('vision');
    return {
      hasDefaultKey: this.hasAnyActiveKey(),
      maskedKey: this.maskKey(defaultKey),
      projectNumber,
      keyType: this.detectKeyType(defaultKey),
      totalKeys: telemetry.totalKeys,
      enabledKeys: telemetry.enabledKeys,
      totalModels: telemetry.totalModels,
      totalSlots: telemetry.totalSlots,
      healthySlots: telemetry.healthySlots,
      loadBalanceBanner: telemetry.summaryBanner,
    };
  }

  private buildModelUrl(
    provider: GeminiProviderType,
    model: string,
    key: ActiveKeyDescriptor,
  ): string | null {
    const encodedKey = encodeURIComponent(key.apiKey);
    if (provider === 'vertex-express') {
      return `https://aiplatform.googleapis.com/v1/publishers/google/models/${model}:generateContent?key=${encodedKey}`;
    }
    if (provider === 'vertex-project') {
      // STRICT: Only attach projectNumber if THIS exact key record explicitly owns one!
      if (!key.projectNumber) return null;
      return `https://aiplatform.googleapis.com/v1beta1/projects/${encodeURIComponent(key.projectNumber)}/locations/global/publishers/google/models/${model}:generateContent?key=${encodedKey}`;
    }
    return `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodedKey}`;
  }

  private buildProviderOrder(
    key: ActiveKeyDescriptor,
    slot: MatrixSlotState,
  ): GeminiProviderType[] {
    let base: GeminiProviderType[];
    if (key.keyType === 'vertex_aq') {
      base = key.projectNumber
        ? ['generativelanguage', 'vertex-express', 'vertex-project']
        : ['generativelanguage', 'vertex-express'];
    } else if (key.keyType === 'aiza') {
      base = ['generativelanguage', 'vertex-express'];
    } else {
      base = ['vertex-express', 'generativelanguage'];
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
    opts?: GenerateGeminiJsonOptions,
  ) {
    const generationConfig: Record<string, unknown> = {
      temperature: opts?.temperature ?? 0,
      maxOutputTokens: opts?.maxOutputTokens ?? 600,
    };

    if (slot.spec.supportsJsonMimeType) {
      generationConfig.responseMimeType = 'application/json';
    }

    if (
      slot.spec.supportsThinkingBudget &&
      !slot.disableThinkingConfig &&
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

  private extractTotalTokens(data: unknown): number | undefined {
    const usage = (
      data as { usageMetadata?: { totalTokenCount?: number } }
    )?.usageMetadata;
    const total = usage?.totalTokenCount;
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
   * Executes a JSON Gemini request balanced across the `N Keys × M Models` matrix
   * with per-slot circuit breakers and zero-delay cross-key/cross-model failover.
   */
  async generateJsonContent(
    parts: unknown[],
    options?: GenerateGeminiJsonOptions,
  ): Promise<GenerateGeminiJsonResult> {
    if (this.aiHub) {
      const r = await this.aiHub.generateJsonContent(parts, options);
      return {
        json: r.json,
        rawText: r.rawText,
        provider: r.provider,
        model: r.model,
        shortLabel: r.shortLabel,
        tier: r.tier,
        keyId: r.keyId,
        keyLabel: r.keyLabel,
        slotId: r.slotId,
      };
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
    options?: GenerateGeminiJsonOptions,
  ): Promise<GenerateGeminiJsonResult> {
    if (activeKeys.length === 0) {
      throw new BadRequestException(
        'Chưa có API Key Gemini nào được kích hoạt. Vui lòng bật hoặc thêm Key trong Quản lý Pool API Key.',
      );
    }

    const timeoutMs = options?.timeoutMs ?? 20_000;
    const maxAttempts =
      options?.maxAttempts ?? Math.min(24, Math.max(10, activeKeys.length * 4));
    const taskType: GeminiTaskType = options?.taskType ?? 'vision';
    const triedSlotIds = new Set<string>();
    const errorNotes: string[] = [];

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      if (options?.signal?.aborted) {
        throw new Error('Tiến trình gọi Gemini đã bị hủy.');
      }

      const acquired = await this.modelRouter.acquireBalancedSlot(activeKeys, {
        taskType,
        excludeSlotIds: triedSlotIds,
        preferTier: options?.preferTier,
        estimatedTokens: options?.estimatedTokens,
        signal: options?.signal,
      });
      if (!acquired) break;

      const { slot, key } = acquired;

      try {
        const providers = this.buildProviderOrder(key, slot);
        let handledToNextSlot = false;
        let lastErrForSlot = '';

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
              const json = extractJsonFromGeminiText(rawText);
              this.modelRouter.reportSlotSuccess(
                slot,
                this.extractTotalTokens(data),
              );
              slot.preferredProvider = provider;
              return {
                json,
                rawText,
                provider,
                model: currentModelId,
                shortLabel: slot.spec.shortLabel,
                tier: slot.spec.tier,
                keyId: key.id,
                keyLabel: key.label,
                slotId: slot.slotId,
              };
            } catch (err) {
              if (options?.signal?.aborted) {
                throw new Error('Tiến trình gọi Gemini đã bị hủy.');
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

              if (
                status === 400 &&
                this.modelRouter.reportSlotBadRequestCompat(slot, message)
              ) {
                continue;
              }

              if (status === 404) {
                const res404 = this.modelRouter.reportSlotNotFound(
                  slot,
                  compactMsg,
                );
                if (res404 === 'switched_alias') {
                  continue;
                }
                triedSlotIds.add(slot.slotId);
                handledToNextSlot = true;
                break;
              }

              if (
                status === 409 ||
                status === 500 ||
                status === 503 ||
                isTimeout
              ) {
                this.modelRouter.reportSlotServerErr(slot, compactMsg);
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
                this.modelRouter.reportSlotRateLimit(
                  slot,
                  retryAfterSec,
                  compactMsg,
                );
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

        if (!handledToNextSlot && !slot.unsupported404 && lastErrForSlot) {
          this.modelRouter.reportSlotServerErr(slot, lastErrForSlot);
        }
        triedSlotIds.add(slot.slotId);
      } finally {
        this.modelRouter.releaseSlotInFlight(slot);
      }
    }

    throw new Error(
      errorNotes.length > 0
        ? errorNotes.slice(0, 4).join(' | ')
        : 'Không kết nối được tới bất kỳ ô Key × Model Gemini nào trong Ma trận.',
    );
  }

  /**
   * Tests a single key (or default pool's first key if omitted).
   */
  async testKey(overrideKey?: string): Promise<GeminiTestResult> {
    if (this.aiHub) {
      return this.aiHub.testSingleKey(overrideKey);
    }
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

    const existing = this.keyRecords.find((r) => r.apiKey === apiKey);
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

    const startedAt = Date.now();
    try {
      const res = await this.executeMatrixRequest(
        [{ text: 'Reply ONLY valid JSON: {"ok":true}' }],
        [targetDesc],
        {
          timeoutMs: 18_000,
          maxOutputTokens: 64,
          maxAttempts: Math.min(8, MODEL_POOL_SPECS.length),
        },
      );
      const summary = this.modelRouter.getSingleKeySummary(targetDesc.id);
      return {
        ok: true,
        provider: res.provider,
        model: res.model,
        keyId: res.keyId,
        keyLabel: res.keyLabel,
        maskedKey,
        latencyMs: Date.now() - startedAt,
        activeModels: summary.activeModels,
        activeShortLabels: summary.activeShortLabels,
        poolSummary: summary.poolSummary,
      };
    } catch (err) {
      const { message } = this.extractErrorInfo(err);
      const summary = this.modelRouter.getSingleKeySummary(targetDesc.id);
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

  /**
   * Tests ALL configured keys individually in parallel (without cross-fallback hiding errors),
   * proving `key_personal` and `key2..key5` work cleanly via Global Publisher Endpoint.
   */
  async testKeyPool(): Promise<GeminiPoolTestResponse> {
    if (this.aiHub) {
      const res = await this.aiHub.testKeys();
      return {
        testedAt: res.testedAt,
        totalKeys: res.totalKeys,
        healthyKeys: res.healthyKeys,
        failedKeys: res.failedKeys,
        results: res.results,
        telemetry: this.getMatrixTelemetry('vision'),
      };
    }
    const testedAt = Date.now();
    const results = await Promise.all(
      this.keyRecords.map(async (rec): Promise<GeminiPoolKeyHealthResult> => {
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
              timeoutMs: 18_000,
              maxOutputTokens: 64,
              maxAttempts: MODEL_POOL_SPECS.length,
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
          const latencyMs = Date.now() - started;
          const { message } = this.extractErrorInfo(err);
          rec.lastTestedAt = Date.now();
          rec.lastTestOk = false;
          rec.lastTestLatencyMs = latencyMs;
          rec.lastTestError = message;
          return {
            id: rec.id,
            label: rec.label,
            maskedKey,
            enabled: true,
            ok: false,
            latencyMs,
            error: message,
          };
        }
      }),
    );

    this.saveKeyStore();
    const healthyKeys = results.filter((r) => r.enabled && r.ok).length;
    const enabledTotal = results.filter((r) => r.enabled).length;

    return {
      testedAt,
      totalKeys: results.length,
      healthyKeys,
      failedKeys: Math.max(0, enabledTotal - healthyKeys),
      results,
      telemetry: this.getMatrixTelemetry('vision'),
    };
  }
}
