import { SceneCategoryKey } from '../image-tools/scene-classifier.types';
import { StudioLightingPreset } from './nano-banana-api.types';

export type PromptTemplateGroup = 'room_preset' | 'lighting' | 'custom';

export type PromptTimeOfDay =
  | 'morning_sun'
  | 'twilight_dusk'
  | 'blue_hour_night';

export type PromptTimeSelectionMode = PromptTimeOfDay | 'per_folder';

export type PromptFolderCode =
  | '01_Exterior'
  | '02_Rooms/Bathroom'
  | '02_Rooms/Bedroom'
  | '02_Rooms/Dining_Area'
  | '02_Rooms/Kitchen'
  | '02_Rooms/Living_Room'
  | '03_Dining_Food'
  | '04_Recreation'
  | '05_Business'
  | '06_Family'
  | '07_Public_Areas'
  | '08_Surrounding_Views';

export interface FolderPromptMatrixEntry {
  folderCode: PromptFolderCode;
  parentGroup: '01_Exterior' | '02_Rooms' | '03_Dining_Food' | '04_Recreation' | '05_Business' | '06_Family' | '07_Public_Areas' | '08_Surrounding_Views';
  displayName: string;
  labelVi: string;
  categoryKey: SceneCategoryKey;
  keywords: string[];
  defaultTimeOfDay: PromptTimeOfDay;
  prompts: Record<PromptTimeOfDay, string>;
  defaultPrompts: Record<PromptTimeOfDay, string>;
  isModifiedByTime: Record<PromptTimeOfDay, boolean>;
  updatedAt: number;
}

export interface UpdateMatrixPromptDto {
  folderCode: PromptFolderCode;
  timeOfDay: PromptTimeOfDay;
  prompt: string;
}

export interface UpdateFolderDefaultTimeDto {
  folderCode: PromptFolderCode;
  defaultTimeOfDay: PromptTimeOfDay;
}

export interface ResetFolderMatrixDto {
  folderCode?: PromptFolderCode;
}

export interface PromptMatrixResponse {
  version: string;
  updatedAt: number;
  entries: FolderPromptMatrixEntry[];
}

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
  matrixOverrides?: Partial<Record<PromptFolderCode, Partial<Record<PromptTimeOfDay, string>>>>;
  folderDefaultTimes?: Partial<Record<PromptFolderCode, PromptTimeOfDay>>;
}

export interface ImportPromptLibraryDto {
  overrides?: Record<string, StoredPromptOverride>;
  customTemplates?: Array<Partial<StoredCustomPromptTemplate>>;
  templates?: Array<Partial<PromptTemplateItem>>;
  replaceCustomTemplates?: boolean;
  matrixOverrides?: Partial<Record<PromptFolderCode, Partial<Record<PromptTimeOfDay, string>>>>;
  folderDefaultTimes?: Partial<Record<PromptFolderCode, PromptTimeOfDay>>;
}

export interface PromptLibraryListResponse {
  version: string;
  updatedAt: number;
  templates: PromptTemplateItem[];
  matrix?: FolderPromptMatrixEntry[];
}
