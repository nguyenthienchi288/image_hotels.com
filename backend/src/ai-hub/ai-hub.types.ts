export type AiWorkflowKey =
  | 'step1_scraper_translate'
  | 'step2_dedup_verify'
  | 'step2_scene_classify'
  | 'step2_folder_translate'
  | 'step3_flow_smart_match'
  | 'tool_naver_pinterest_wide'
  | 'tool_agoda_sorter_audit';

export const ALL_AI_WORKFLOW_KEYS: AiWorkflowKey[] = [
  'step1_scraper_translate',
  'step2_dedup_verify',
  'step2_scene_classify',
  'step2_folder_translate',
  'step3_flow_smart_match',
  'tool_naver_pinterest_wide',
  'tool_agoda_sorter_audit',
];

export type AiTaskProfile = 'text_fast' | 'vision_bulk' | 'vision_precision';

export type AiLoadBalancerStrategy =
  | 'weighted_smooth'
  | 'strict_round_robin'
  | 'eco_lite_first'
  | 'high_accuracy';

export type AiWorkflowLoadPreference =
  | 'auto'
  | 'eco'
  | 'balanced'
  | 'high_accuracy';

export type AiModelGroup = 'vision_lite' | 'vision_standard' | 'text_only';

export type AiProviderType =
  | 'generativelanguage'
  | 'vertex-express'
  | 'vertex-project';

export interface AiModelSpec {
  id: string;
  shortLabel: string;
  aliases: string[];
  group: AiModelGroup;
  tier: 1 | 2;
  taskType: 'vision' | 'text';
  rpmLimit: number;
  baseTpmLimit: number;
  supportsThinkingBudget: boolean;
  supportsJsonMimeType: boolean;
}

export interface AiLoadBalancerConfig {
  strategy: AiLoadBalancerStrategy;
  safetyCapPercent: number;
  globalMaxConcurrency: number;
  pacingScale: 0.5 | 1 | 1.5;
  cooldownOnErrorSec: number;
  dailyCooldownMin: number;
  autoFallbackOffline: boolean;
  disabledModels: string[];
}

export interface AiWorkflowSwitchItem {
  enabled: boolean;
  loadPreference: AiWorkflowLoadPreference;
}

export interface AiPersistedKeyRecord {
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

export interface AiHubSettings {
  version: number;
  masterEnabled: boolean;
  loadBalancer: AiLoadBalancerConfig;
  workflowSwitches: Record<AiWorkflowKey, AiWorkflowSwitchItem>;
  keys: AiPersistedKeyRecord[];
}

export interface AiHubKeyInfo {
  id: string;
  label: string;
  maskedKey: string;
  keyType: 'vertex_aq' | 'aiza' | 'other';
  projectNumber?: string;
  enabled: boolean;
  createdAt: number;
  lastTestedAt?: number;
  lastTestOk?: boolean;
  lastTestLatencyMs?: number;
  lastTestModel?: string;
  lastTestError?: string;
  dailyRequests: number;
  activeSlots: number;
  coolingSlots: number;
  unsupportedSlots: number;
}

export interface AiHubKeyTelemetry {
  keyId: string;
  label: string;
  maskedKey: string;
  enabled: boolean;
  keyType: 'vertex_aq' | 'aiza' | 'other';
  projectNumber?: string;
  dailyRequests: number;
  inFlight: number;
  healthySlots: number;
  coolingSlots: number;
  unsupportedSlots: number;
  loadPct: number;
}

export interface AiHubModelTelemetry {
  modelId: string;
  activeModelId: string;
  shortLabel: string;
  group: AiModelGroup;
  tier: 1 | 2;
  taskType: 'vision' | 'text';
  enabled: boolean;
  softCapRpm: number;
  rpmLimit: number;
  minSpacingMs: number;
  dailyRequests: number;
  inFlight: number;
  healthySlots: number;
  coolingSlots: number;
  unsupportedSlots: number;
  loadPct: number;
}

export interface AiHubTelemetry {
  dateKey: string;
  masterEnabled: boolean;
  totalKeys: number;
  enabledKeys: number;
  totalModels: number;
  enabledModels: number;
  totalSlots: number;
  healthySlots: number;
  coolingSlots: number;
  unsupportedSlots: number;
  avgLoadPct: number;
  totalDailyRequests: number;
  totalInFlight: number;
  globalInFlight: number;
  globalMaxConcurrency: number;
  perKeyStats: AiHubKeyTelemetry[];
  perModelStats: AiHubModelTelemetry[];
  summaryBanner: string;
}

export interface AiHubStatusResponse {
  masterEnabled: boolean;
  loadBalancer: AiLoadBalancerConfig;
  workflowSwitches: Record<AiWorkflowKey, AiWorkflowSwitchItem>;
  keys: AiHubKeyInfo[];
  telemetry: AiHubTelemetry;
}

export interface AiHubKeyHealthResult {
  id: string;
  label: string;
  maskedKey: string;
  enabled: boolean;
  ok: boolean;
  provider?: string;
  model?: string;
  latencyMs: number;
  error?: string;
}

export interface AiHubTestKeysResponse {
  testedAt: number;
  totalKeys: number;
  healthyKeys: number;
  failedKeys: number;
  results: AiHubKeyHealthResult[];
  telemetry: AiHubTelemetry;
}

export interface AiGenerateJsonOptions {
  apiKey?: string;
  projectNumber?: string;
  workflow?: AiWorkflowKey;
  profile?: AiTaskProfile;
  taskType?: 'vision' | 'text';
  preferTier?: 1 | 2;
  excludeModels?: string[];
  timeoutMs?: number;
  temperature?: number;
  maxOutputTokens?: number;
  disableThinking?: boolean;
  maxAttempts?: number;
  estimatedTokens?: number;
  bypassMasterSwitch?: boolean;
  signal?: AbortSignal;
  onCongestion?: (info: {
    model: string;
    keyId?: string;
    status?: number;
    reason: string;
  }) => void;
}

export interface AiGenerateJsonResult {
  json: unknown;
  rawText: string;
  provider: AiProviderType;
  model: string;
  shortLabel: string;
  group: AiModelGroup;
  tier: 1 | 2;
  keyId: string;
  keyLabel: string;
  slotId: string;
}

export class AiHubDisabledError extends Error {
  readonly code = 'AI_HUB_DISABLED';
  readonly workflow?: AiWorkflowKey;
  readonly fallbackOffline: boolean;

  constructor(
    message: string,
    workflow?: AiWorkflowKey,
    fallbackOffline = true,
  ) {
    super(message);
    this.name = 'AiHubDisabledError';
    this.workflow = workflow;
    this.fallbackOffline = fallbackOffline;
  }
}

export const DEFAULT_LOAD_BALANCER_CONFIG: AiLoadBalancerConfig = {
  strategy: 'weighted_smooth',
  safetyCapPercent: 65,
  globalMaxConcurrency: 3,
  pacingScale: 1,
  cooldownOnErrorSec: 30,
  dailyCooldownMin: 45,
  autoFallbackOffline: true,
  disabledModels: [],
};

export const DEFAULT_WORKFLOW_SWITCHES: Record<
  AiWorkflowKey,
  AiWorkflowSwitchItem
> = {
  step1_scraper_translate: { enabled: true, loadPreference: 'auto' },
  step2_dedup_verify: { enabled: false, loadPreference: 'auto' },
  step2_scene_classify: { enabled: true, loadPreference: 'auto' },
  step2_folder_translate: { enabled: true, loadPreference: 'auto' },
  step3_flow_smart_match: { enabled: true, loadPreference: 'auto' },
  tool_naver_pinterest_wide: { enabled: true, loadPreference: 'auto' },
  tool_agoda_sorter_audit: { enabled: true, loadPreference: 'auto' },
};
