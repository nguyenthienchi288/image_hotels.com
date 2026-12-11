import { SceneCategoryKey } from '../image-tools/scene-classifier.types';
import { StudioLightingPreset } from './nano-banana-api.types';

export type PromptTemplateGroup = 'room_preset' | 'lighting' | 'custom';

export interface PromptTemplateItem {
  id: string;
  labelVi: string;
  icon: string;
  categoryKey: SceneCategoryKey;
  lightingPresetKey?: Exclude<StudioLightingPreset, 'default'>;
  group: PromptTemplateGroup;
  defaultPrompt: string;
  customPrompt?: string;
  prompt: string;
  isBuiltIn: boolean;
  isQuickPreset: boolean;
  isModified: boolean;
  updatedAt: number;
}

export interface UpdatePromptTemplateDto {
  prompt: string;
  labelVi?: string;
  icon?: string;
  categoryKey?: SceneCategoryKey;
  isQuickPreset?: boolean;
}

export interface CreatePromptTemplateDto {
  labelVi: string;
  icon?: string;
  categoryKey?: SceneCategoryKey;
  prompt: string;
  isQuickPreset?: boolean;
}

export interface StoredPromptOverride {
  labelVi?: string;
  icon?: string;
  categoryKey?: SceneCategoryKey;
  prompt: string;
  updatedAt: number;
}

export interface StoredCustomPromptTemplate {
  id: string;
  labelVi: string;
  icon: string;
  categoryKey: SceneCategoryKey;
  prompt: string;
  isQuickPreset: boolean;
  updatedAt: number;
}

export interface StoredPromptLibraryFile {
  version: number;
  presetVersion?: string;
  updatedAt: number;
  overrides: Record<string, StoredPromptOverride>;
  customTemplates: StoredCustomPromptTemplate[];
}

export interface ImportPromptLibraryDto {
  overrides?: Record<string, StoredPromptOverride>;
  customTemplates?: Array<Partial<StoredCustomPromptTemplate>>;
  templates?: Array<Partial<PromptTemplateItem>>;
  replaceCustomTemplates?: boolean;
}

export interface PromptLibraryListResponse {
  version: string;
  updatedAt: number;
  templates: PromptTemplateItem[];
}
