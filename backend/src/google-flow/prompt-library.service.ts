import {
  BadRequestException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import * as fs from 'fs';
import * as path from 'path';
import {
  SCENE_CATEGORY_MAP,
  SceneCategoryKey,
} from '../image-tools/scene-classifier.types';
import { SqliteService } from '../database/sqlite.service';
import { StudioLightingPreset } from './nano-banana-api.types';
import {
  BEDDING_FLAT_PROMPT,
  FOLDER_PROMPT_CODES,
  FOLDER_PROMPT_MATRIX,
  LIGHTING_OVERRIDE_TEXT,
  PROMPT_PRESET_VERSION,
  PROMPT_TIME_OF_DAY_KEYS,
  ROOM_PROMPT_PRESETS,
  RoomPromptPreset,
  SINGLE_FLOW_DEFAULT_MINIMALIST_PROMPT,
  SingleFlowQuickPreset,
  categoryToFolderCode,
  detectFolderCodeFromPath,
  syncPromptAspectRatio,
} from './nano-banana-prompts';
import { StudioAspectRatio } from './nano-banana-api.types';
import {
  CreatePromptTemplateDto,
  FolderPromptMatrixEntry,
  ImportPromptLibraryDto,
  PromptFolderCode,
  PromptLibraryListResponse,
  PromptMatrixResponse,
  PromptTemplateGroup,
  PromptTemplateItem,
  PromptTimeOfDay,
  PromptTimeSelectionMode,
  StoredCustomPromptTemplate,
  StoredPromptLibraryFile,
  StoredPromptOverride,
  UpdateFolderDefaultTimeDto,
  UpdateMatrixPromptDto,
  UpdatePromptTemplateDto,
} from './prompt-library.types';

export const PROMPT_LIBRARY_FILE_PATH = 'PROMPT_LIBRARY_FILE_PATH';

interface BuiltInPromptSeed {
  id: string;
  labelVi: string;
  icon: string;
  categoryKey: SceneCategoryKey;
  lightingPresetKey?: Exclude<StudioLightingPreset, 'default'>;
  group: PromptTemplateGroup;
  defaultPrompt: string;
  isQuickPreset: boolean;
}

const VALID_CATEGORIES = new Set<SceneCategoryKey>(
  Object.keys(SCENE_CATEGORY_MAP) as SceneCategoryKey[],
);

const LEGACY_BOILERPLATE_RE =
  /Strictly preserve 100% of the exact room architecture|CRITICAL BEDDING RULE|Create an authentic, unedited horizontal 16:9 photograph|Architectural Authenticity & Strict Perspective|CRITICAL EXTERIOR RULE|Preserve 100% of exact room architecture and camera angle/i;

const BUILT_IN_SEEDS: BuiltInPromptSeed[] = [
  // Cac nut Preset toi gian nhanh (hien thi ngay tren thanh Cong viec 1)
  {
    id: 'general_indoor',
    labelVi: 'Tổng quát (Tối giản)',
    icon: '',
    categoryKey: 'other',
    group: 'room_preset',
    defaultPrompt: SINGLE_FLOW_DEFAULT_MINIMALIST_PROMPT,
    isQuickPreset: true,
  },
  {
    id: 'bedroom',
    labelVi: 'Phòng ngủ',
    icon: '',
    categoryKey: 'bedroom',
    group: 'room_preset',
    defaultPrompt: ROOM_PROMPT_PRESETS.bedroom.defaultPrompt,
    isQuickPreset: true,
  },
  {
    id: 'bedding_flat',
    labelVi: 'Phẳng ga giường',
    icon: '',
    categoryKey: 'bedroom',
    group: 'room_preset',
    defaultPrompt: BEDDING_FLAT_PROMPT,
    isQuickPreset: true,
  },
  {
    id: 'bathroom',
    labelVi: 'Phòng tắm (3200K)',
    icon: '',
    categoryKey: 'bathroom',
    group: 'room_preset',
    defaultPrompt: ROOM_PROMPT_PRESETS.bathroom.defaultPrompt,
    isQuickPreset: true,
  },
  {
    id: 'living_room',
    labelVi: 'Phòng khách',
    icon: '',
    categoryKey: 'living_room',
    group: 'room_preset',
    defaultPrompt: ROOM_PROMPT_PRESETS.living_room.defaultPrompt,
    isQuickPreset: true,
  },
  {
    id: 'kitchen',
    labelVi: 'Nhà bếp',
    icon: '',
    categoryKey: 'kitchen',
    group: 'room_preset',
    defaultPrompt: ROOM_PROMPT_PRESETS.kitchen.defaultPrompt,
    isQuickPreset: true,
  },
  {
    id: 'dining_area',
    labelVi: 'Nhà hàng / Ăn uống',
    icon: '',
    categoryKey: 'dining_area',
    group: 'room_preset',
    defaultPrompt: ROOM_PROMPT_PRESETS.dining_area.defaultPrompt,
    isQuickPreset: true,
  },
  {
    id: 'public_areas',
    labelVi: 'Sảnh lễ tân / Chung',
    icon: '',
    categoryKey: 'public_areas',
    group: 'room_preset',
    defaultPrompt: ROOM_PROMPT_PRESETS.public_areas.defaultPrompt,
    isQuickPreset: true,
  },
  {
    id: 'exterior',
    labelVi: 'Mặt tiền / Tòa nhà',
    icon: '',
    categoryKey: 'exterior',
    group: 'room_preset',
    defaultPrompt: ROOM_PROMPT_PRESETS.exterior.defaultPrompt,
    isQuickPreset: true,
  },
  {
    id: 'surrounding_views',
    labelVi: 'Hồ bơi / Ngoại cảnh',
    icon: '',
    categoryKey: 'surrounding_views',
    group: 'room_preset',
    defaultPrompt: ROOM_PROMPT_PRESETS.surrounding_views.defaultPrompt,
    isQuickPreset: true,
  },
  // 5 danh muc OTA bo sung
  {
    id: 'dining_food',
    labelVi: 'Nhà hàng / Cafe (03_Dining_Food)',
    icon: '',
    categoryKey: 'dining_food',
    group: 'room_preset',
    defaultPrompt: ROOM_PROMPT_PRESETS.dining_food.defaultPrompt,
    isQuickPreset: false,
  },
  {
    id: 'recreation',
    labelVi: 'Giải trí / Hồ bơi / Gym (04_Recreation)',
    icon: '',
    categoryKey: 'recreation',
    group: 'room_preset',
    defaultPrompt: ROOM_PROMPT_PRESETS.recreation.defaultPrompt,
    isQuickPreset: false,
  },
  {
    id: 'business',
    labelVi: 'Công việc / Phòng họp (05_Business)',
    icon: '',
    categoryKey: 'business',
    group: 'room_preset',
    defaultPrompt: ROOM_PROMPT_PRESETS.business.defaultPrompt,
    isQuickPreset: false,
  },
  {
    id: 'family',
    labelVi: 'Gia đình (06_Family)',
    icon: '',
    categoryKey: 'family',
    group: 'room_preset',
    defaultPrompt: ROOM_PROMPT_PRESETS.family.defaultPrompt,
    isQuickPreset: false,
  },
  {
    id: 'other',
    labelVi: 'Không gian khác (09_Other)',
    icon: '',
    categoryKey: 'other',
    group: 'room_preset',
    defaultPrompt: ROOM_PROMPT_PRESETS.other.defaultPrompt,
    isQuickPreset: false,
  },
  // 4 bien the khung gio anh sang
  {
    id: 'lighting_morning_sun',
    labelVi: 'Ánh sáng: Nắng sáng sớm',
    icon: '',
    categoryKey: 'other',
    lightingPresetKey: 'morning_sun',
    group: 'lighting',
    defaultPrompt: LIGHTING_OVERRIDE_TEXT.morning_sun,
    isQuickPreset: false,
  },
  {
    id: 'lighting_warm_sunset',
    labelVi: 'Ánh sáng: Hoàng hôn ấm',
    icon: '',
    categoryKey: 'other',
    lightingPresetKey: 'warm_sunset',
    group: 'lighting',
    defaultPrompt: LIGHTING_OVERRIDE_TEXT.warm_sunset,
    isQuickPreset: false,
  },
  {
    id: 'lighting_blue_hour',
    labelVi: 'Ánh sáng: Buổi tối Giờ xanh',
    icon: '',
    categoryKey: 'other',
    lightingPresetKey: 'blue_hour',
    group: 'lighting',
    defaultPrompt: LIGHTING_OVERRIDE_TEXT.blue_hour,
    isQuickPreset: false,
  },
  {
    id: 'lighting_spa_warm_3200k',
    labelVi: 'Ánh sáng: Đèn vàng Spa 3200K',
    icon: '',
    categoryKey: 'bathroom',
    lightingPresetKey: 'spa_warm_3200k',
    group: 'lighting',
    defaultPrompt: LIGHTING_OVERRIDE_TEXT.spa_warm_3200k,
    isQuickPreset: false,
  },
];

const BUILT_IN_MAP = new Map<string, BuiltInPromptSeed>(
  BUILT_IN_SEEDS.map((seed) => [seed.id, seed]),
);

@Injectable()
export class PromptLibraryService {
  private readonly logger = new Logger(PromptLibraryService.name);
  private readonly storageFilePath: string;
  private loaded = false;
  private store: StoredPromptLibraryFile = {
    version: 1,
    presetVersion: PROMPT_PRESET_VERSION,
    updatedAt: 0,
    overrides: {},
    customTemplates: [],
    matrixOverrides: {},
    folderDefaultTimes: {},
  };

  constructor(
    @Optional()
    @Inject(PROMPT_LIBRARY_FILE_PATH)
    customFilePath?: string,
    @Optional()
    private readonly sqlite?: SqliteService,
  ) {
    if (customFilePath) {
      this.storageFilePath = path.resolve(customFilePath);
    } else {
      const dataDir = path.resolve(__dirname, '..', '..', 'data');
      const promptLibraryPath = path.join(dataDir, 'prompt-library.json');
      const customPromptsPath = path.join(dataDir, 'custom-prompts.json');
      this.storageFilePath = fs.existsSync(promptLibraryPath)
        ? promptLibraryPath
        : customPromptsPath;
    }
  }

  private normalizeCategory(raw: unknown): SceneCategoryKey {
    if (typeof raw === 'string' && VALID_CATEGORIES.has(raw as SceneCategoryKey)) {
      return raw as SceneCategoryKey;
    }
    return 'other';
  }

  private normalizeText(raw: unknown, maxLen = 4000): string {
    return String(raw ?? '').trim().slice(0, maxLen);
  }

  private normalizeLabel(raw: unknown, maxLen = 80): string {
    return String(raw ?? '').replace(/\s+/g, ' ').trim().slice(0, maxLen);
  }

  private normalizeIcon(raw: unknown, fallback = ''): string {
    const clean = String(raw ?? '')
      .replace(/[\p{Extended_Pictographic}\u{FE0F}\u{2190}-\u{21FF}\u{2600}-\u{27BF}]/gu, '')
      .trim()
      .slice(0, 8);
    return clean || fallback;
  }

  private ensureLoaded(): void {
    if (this.loaded) return;
    this.loaded = true;
    try {
      let parsed: Partial<StoredPromptLibraryFile> | null = null;
      if (fs.existsSync(this.storageFilePath)) {
        const raw = fs.readFileSync(this.storageFilePath, 'utf-8');
        parsed = JSON.parse(raw) as Partial<StoredPromptLibraryFile>;
      } else {
        const kvVal = this.sqlite?.getKv<Partial<StoredPromptLibraryFile>>('custom_prompts');
        if (kvVal && typeof kvVal === 'object') {
          parsed = kvVal;
        }
      }
      if (!parsed) {
        return;
      }

      const needsPresetUpgrade = parsed?.presetVersion !== PROMPT_PRESET_VERSION;
      const overrides: Record<string, StoredPromptOverride> = {};

      if (parsed?.overrides && typeof parsed.overrides === 'object') {
        for (const [id, ov] of Object.entries(parsed.overrides)) {
          if (!BUILT_IN_MAP.has(id) || !ov || typeof ov !== 'object') continue;
          const prompt = this.normalizeText(ov.prompt);
          if (!prompt) continue;
          if (needsPresetUpgrade && LEGACY_BOILERPLATE_RE.test(prompt)) {
            continue;
          }
          overrides[id] = {
            prompt,
            labelVi: ov.labelVi ? this.normalizeLabel(ov.labelVi) : undefined,
            icon: '',
            categoryKey: ov.categoryKey
              ? this.normalizeCategory(ov.categoryKey)
              : undefined,
            updatedAt: Number(ov.updatedAt) || Date.now(),
          };
        }
      }

      const customTemplates: StoredCustomPromptTemplate[] = [];
      if (Array.isArray(parsed?.customTemplates)) {
        for (const item of parsed.customTemplates) {
          if (!item || typeof item !== 'object') continue;
          const prompt = this.normalizeText(item.prompt);
          const labelVi = this.normalizeLabel(item.labelVi);
          if (!prompt || !labelVi) continue;
          const id =
            this.normalizeLabel(item.id, 60) ||
            `custom_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
          customTemplates.push({
            id,
            labelVi,
            icon: this.normalizeIcon(item.icon, ''),
            categoryKey: this.normalizeCategory(item.categoryKey),
            prompt,
            isQuickPreset: item.isQuickPreset ?? true,
            updatedAt: Number(item.updatedAt) || Date.now(),
          });
        }
      }

      const matrixOverrides: StoredPromptLibraryFile['matrixOverrides'] = {};
      if (parsed?.matrixOverrides && typeof parsed.matrixOverrides === 'object') {
        for (const [folderCodeRaw, byTime] of Object.entries(parsed.matrixOverrides)) {
          if (!FOLDER_PROMPT_CODES.includes(folderCodeRaw as PromptFolderCode)) continue;
          if (!byTime || typeof byTime !== 'object') continue;
          const folderCode = folderCodeRaw as PromptFolderCode;
          const slotMap: Partial<Record<PromptTimeOfDay, string>> = {};
          for (const t of PROMPT_TIME_OF_DAY_KEYS) {
            const p = this.normalizeText((byTime as Record<string, unknown>)[t]);
            if (!p) continue;
            if (needsPresetUpgrade && LEGACY_BOILERPLATE_RE.test(p)) continue;
            slotMap[t] = p;
          }
          if (Object.keys(slotMap).length > 0) {
            matrixOverrides[folderCode] = slotMap;
          }
        }
      }

      const folderDefaultTimes: StoredPromptLibraryFile['folderDefaultTimes'] = {};
      if (parsed?.folderDefaultTimes && typeof parsed.folderDefaultTimes === 'object') {
        for (const [folderCodeRaw, tRaw] of Object.entries(parsed.folderDefaultTimes)) {
          if (!FOLDER_PROMPT_CODES.includes(folderCodeRaw as PromptFolderCode)) continue;
          if (PROMPT_TIME_OF_DAY_KEYS.includes(tRaw as PromptTimeOfDay)) {
            folderDefaultTimes[folderCodeRaw as PromptFolderCode] =
              tRaw as PromptTimeOfDay;
          }
        }
      }

      this.store = {
        version: Number(parsed?.version) || 1,
        presetVersion: PROMPT_PRESET_VERSION,
        updatedAt: Number(parsed?.updatedAt) || Date.now(),
        overrides,
        customTemplates,
        matrixOverrides,
        folderDefaultTimes,
      };
      if (needsPresetUpgrade) {
        this.persist();
      }
    } catch (err) {
      this.logger.warn(
        `Không đọc được file thư viện Prompt, dùng mặc định: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }

  private persist(): void {
    try {
      this.store.updatedAt = Date.now();
      this.store.presetVersion = PROMPT_PRESET_VERSION;
      const dir = path.dirname(this.storageFilePath);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
      fs.writeFileSync(
        this.storageFilePath,
        JSON.stringify(this.store, null, 2),
        'utf-8',
      );
      try {
        this.sqlite?.setKv('custom_prompts', this.store);
      } catch {
        // Bỏ qua nếu SqliteService chưa sẵn sàng trong môi trường test độc lập
      }
    } catch (err) {
      this.logger.warn(
        `Không ghi được file custom-prompts.json: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }

  private buildTemplatesList(): PromptTemplateItem[] {
    this.ensureLoaded();
    const builtIns: PromptTemplateItem[] = BUILT_IN_SEEDS.map((seed) => {
      const ov = this.store.overrides[seed.id];
      const effectiveLabel = ov?.labelVi?.trim() || seed.labelVi;
      const effectiveIcon = ov?.icon?.trim() || seed.icon;
      const effectiveCategory = ov?.categoryKey || seed.categoryKey;
      const effectivePrompt = ov?.prompt?.trim() || seed.defaultPrompt;

      const isModified =
        Boolean(ov) &&
        (effectivePrompt !== seed.defaultPrompt ||
          effectiveLabel !== seed.labelVi ||
          effectiveIcon !== seed.icon ||
          effectiveCategory !== seed.categoryKey);

      return {
        id: seed.id,
        labelVi: effectiveLabel,
        icon: effectiveIcon,
        categoryKey: effectiveCategory,
        lightingPresetKey: seed.lightingPresetKey,
        group: seed.group,
        defaultPrompt: seed.defaultPrompt,
        customPrompt: isModified ? effectivePrompt : undefined,
        prompt: effectivePrompt,
        isBuiltIn: true,
        isQuickPreset: seed.isQuickPreset,
        isModified,
        updatedAt: ov?.updatedAt || 0,
      };
    });

    const customs: PromptTemplateItem[] = this.store.customTemplates.map(
      (item) => ({
        id: item.id,
        labelVi: item.labelVi,
        icon: item.icon,
        categoryKey: item.categoryKey,
        group: 'custom',
        defaultPrompt: item.prompt,
        customPrompt: item.prompt,
        prompt: item.prompt,
        isBuiltIn: false,
        isQuickPreset: item.isQuickPreset,
        isModified: true,
        updatedAt: item.updatedAt,
      }),
    );

    return [...builtIns, ...customs];
  }

  private buildMatrixEntries(): FolderPromptMatrixEntry[] {
    this.ensureLoaded();
    return FOLDER_PROMPT_CODES.map((folderCode) => {
      const def = FOLDER_PROMPT_MATRIX[folderCode];
      const ovByTime = this.store.matrixOverrides?.[folderCode] || {};
      const defaultTimeOfDay =
        this.store.folderDefaultTimes?.[folderCode] || def.defaultTimeOfDay;
      const prompts: Record<PromptTimeOfDay, string> = {
        morning_sun: ovByTime.morning_sun?.trim() || def.prompts.morning_sun,
        twilight_dusk:
          ovByTime.twilight_dusk?.trim() || def.prompts.twilight_dusk,
        blue_hour_night:
          ovByTime.blue_hour_night?.trim() || def.prompts.blue_hour_night,
      };
      const isModifiedByTime: Record<PromptTimeOfDay, boolean> = {
        morning_sun: prompts.morning_sun !== def.prompts.morning_sun,
        twilight_dusk: prompts.twilight_dusk !== def.prompts.twilight_dusk,
        blue_hour_night: prompts.blue_hour_night !== def.prompts.blue_hour_night,
      };
      return {
        folderCode,
        parentGroup: def.parentGroup,
        displayName: def.displayName,
        labelVi: def.labelVi,
        categoryKey: def.categoryKey,
        keywords: def.keywords,
        defaultTimeOfDay,
        prompts,
        defaultPrompts: { ...def.prompts },
        isModifiedByTime,
        updatedAt: this.store.updatedAt,
      };
    });
  }

  listMatrix(): PromptMatrixResponse {
    const entries = this.buildMatrixEntries();
    return {
      version: PROMPT_PRESET_VERSION,
      updatedAt: this.store.updatedAt,
      entries,
    };
  }

  updateMatrixPrompt(dto: UpdateMatrixPromptDto): {
    entry: FolderPromptMatrixEntry;
    entries: FolderPromptMatrixEntry[];
  } {
    this.ensureLoaded();
    if (!FOLDER_PROMPT_CODES.includes(dto?.folderCode)) {
      throw new BadRequestException(`Mã thư mục không hợp lệ: ${dto?.folderCode}`);
    }
    if (!PROMPT_TIME_OF_DAY_KEYS.includes(dto?.timeOfDay)) {
      throw new BadRequestException(`Khung giờ không hợp lệ: ${dto?.timeOfDay}`);
    }
    const prompt = this.normalizeText(dto?.prompt);
    if (!prompt) {
      throw new BadRequestException('Nội dung Prompt không được để trống.');
    }

    const def = FOLDER_PROMPT_MATRIX[dto.folderCode];
    if (!this.store.matrixOverrides) this.store.matrixOverrides = {};
    const existing = { ...(this.store.matrixOverrides[dto.folderCode] || {}) };
    if (prompt === def.prompts[dto.timeOfDay]) {
      delete existing[dto.timeOfDay];
    } else {
      existing[dto.timeOfDay] = prompt;
    }
    if (Object.keys(existing).length === 0) {
      delete this.store.matrixOverrides[dto.folderCode];
    } else {
      this.store.matrixOverrides[dto.folderCode] = existing;
    }
    this.persist();
    const entries = this.buildMatrixEntries();
    const entry = entries.find((e) => e.folderCode === dto.folderCode)!;
    return { entry, entries };
  }

  updateFolderDefaultTime(dto: UpdateFolderDefaultTimeDto): {
    entry: FolderPromptMatrixEntry;
    entries: FolderPromptMatrixEntry[];
  } {
    this.ensureLoaded();
    if (!FOLDER_PROMPT_CODES.includes(dto?.folderCode)) {
      throw new BadRequestException(`Mã thư mục không hợp lệ: ${dto?.folderCode}`);
    }
    if (!PROMPT_TIME_OF_DAY_KEYS.includes(dto?.defaultTimeOfDay)) {
      throw new BadRequestException(
        `Khung giờ mặc định không hợp lệ: ${dto?.defaultTimeOfDay}`,
      );
    }
    const def = FOLDER_PROMPT_MATRIX[dto.folderCode];
    if (!this.store.folderDefaultTimes) this.store.folderDefaultTimes = {};
    if (dto.defaultTimeOfDay === def.defaultTimeOfDay) {
      delete this.store.folderDefaultTimes[dto.folderCode];
    } else {
      this.store.folderDefaultTimes[dto.folderCode] = dto.defaultTimeOfDay;
    }
    this.persist();
    const entries = this.buildMatrixEntries();
    const entry = entries.find((e) => e.folderCode === dto.folderCode)!;
    return { entry, entries };
  }

  resetFolderMatrix(folderCode?: PromptFolderCode): {
    resetCount: number;
    entries: FolderPromptMatrixEntry[];
  } {
    this.ensureLoaded();
    let resetCount = 0;
    if (folderCode) {
      if (!FOLDER_PROMPT_CODES.includes(folderCode)) {
        throw new BadRequestException(`Mã thư mục không hợp lệ: ${folderCode}`);
      }
      if (this.store.matrixOverrides?.[folderCode]) {
        resetCount += Object.keys(this.store.matrixOverrides[folderCode]!).length;
        delete this.store.matrixOverrides[folderCode];
      }
      if (this.store.folderDefaultTimes?.[folderCode]) {
        delete this.store.folderDefaultTimes[folderCode];
      }
    } else {
      for (const map of Object.values(this.store.matrixOverrides || {})) {
        resetCount += Object.keys(map || {}).length;
      }
      this.store.matrixOverrides = {};
      this.store.folderDefaultTimes = {};
    }
    this.persist();
    return { resetCount, entries: this.buildMatrixEntries() };
  }

  resolveEffectivePromptForPath(
    pathOrFileName: string,
    timeMode: PromptTimeSelectionMode = 'morning_sun',
    aspectRatio: StudioAspectRatio | '21:9' | string = '16:9',
  ): {
    folderCode: PromptFolderCode;
    categoryKey: SceneCategoryKey;
    timeOfDay: PromptTimeOfDay;
    prompt: string;
    isModified: boolean;
  } {
    this.ensureLoaded();
    const folderCode = detectFolderCodeFromPath(pathOrFileName);
    const def = FOLDER_PROMPT_MATRIX[folderCode];
    const folderDefault =
      this.store.folderDefaultTimes?.[folderCode] || def.defaultTimeOfDay;
    const resolvedTime: PromptTimeOfDay =
      timeMode === 'per_folder' ? folderDefault : timeMode;
    const matrixOv =
      this.store.matrixOverrides?.[folderCode]?.[resolvedTime]?.trim();
    const legacyOv =
      resolvedTime === 'morning_sun'
        ? this.store.overrides[def.categoryKey]?.prompt?.trim()
        : undefined;
    const rawPrompt =
      matrixOv ||
      legacyOv ||
      def.prompts[resolvedTime] ||
      def.prompts.morning_sun;
    const prompt = syncPromptAspectRatio(rawPrompt, aspectRatio);
    return {
      folderCode,
      categoryKey: def.categoryKey,
      timeOfDay: resolvedTime,
      prompt,
      isModified: Boolean(matrixOv || legacyOv),
    };
  }

  listTemplates(): PromptLibraryListResponse {
    const templates = this.buildTemplatesList();
    return {
      version: PROMPT_PRESET_VERSION,
      updatedAt: this.store.updatedAt,
      templates,
      matrix: this.buildMatrixEntries(),
    };
  }

  getTemplateById(id: string): PromptTemplateItem | undefined {
    return this.buildTemplatesList().find((t) => t.id === id);
  }

  getEffectivePromptByCategory(
    category: SceneCategoryKey,
    timeMode: PromptTimeSelectionMode = 'morning_sun',
  ): string {
    this.ensureLoaded();
    const folderCode = categoryToFolderCode(category);
    const def = FOLDER_PROMPT_MATRIX[folderCode];
    const resolvedTime: PromptTimeOfDay =
      timeMode === 'per_folder'
        ? this.store.folderDefaultTimes?.[folderCode] || def.defaultTimeOfDay
        : timeMode;
    const matrixOv =
      this.store.matrixOverrides?.[folderCode]?.[resolvedTime]?.trim();
    if (matrixOv) return matrixOv;
    if (resolvedTime === 'morning_sun') {
      const ov = this.store.overrides[category];
      if (ov?.prompt?.trim()) {
        return ov.prompt.trim();
      }
      return ROOM_PROMPT_PRESETS[category].defaultPrompt;
    }
    return def.prompts[resolvedTime];
  }

  getEffectiveRoomPresetsMap(): Record<SceneCategoryKey, RoomPromptPreset> {
    this.ensureLoaded();
    const result = {} as Record<SceneCategoryKey, RoomPromptPreset>;
    for (const [catKey, preset] of Object.entries(ROOM_PROMPT_PRESETS) as Array<
      [SceneCategoryKey, RoomPromptPreset]
    >) {
      const ov = this.store.overrides[catKey];
      result[catKey] = {
        ...preset,
        labelVi: ov?.labelVi?.trim() || preset.labelVi,
        defaultPrompt: ov?.prompt?.trim() || preset.defaultPrompt,
      };
    }
    return result;
  }

  getEffectiveSingleFlowPresets(): SingleFlowQuickPreset[] {
    return this.buildTemplatesList()
      .filter((t) => t.group !== 'lighting' && (t.isQuickPreset || !t.isBuiltIn))
      .map((t) => ({
        id: t.id,
        labelVi: t.labelVi.trim(),
        category: t.categoryKey,
        prompt: t.prompt,
      }));
  }

  getEffectiveLightingOverrides(): Partial<Record<StudioLightingPreset, string>> {
    this.ensureLoaded();
    const map: Partial<Record<StudioLightingPreset, string>> = {};
    for (const seed of BUILT_IN_SEEDS) {
      if (seed.group === 'lighting' && seed.lightingPresetKey) {
        const ov = this.store.overrides[seed.id];
        map[seed.lightingPresetKey] = ov?.prompt?.trim() || seed.defaultPrompt;
      }
    }
    return map;
  }

  updateTemplate(
    id: string,
    dto: UpdatePromptTemplateDto,
  ): { template: PromptTemplateItem; templates: PromptTemplateItem[] } {
    this.ensureLoaded();
    const trimmedPrompt = this.normalizeText(dto?.prompt);
    if (!trimmedPrompt) {
      throw new BadRequestException('Nội dung Prompt không được để trống.');
    }

    const builtInSeed = BUILT_IN_MAP.get(id);
    if (builtInSeed) {
      const nextLabel = dto.labelVi
        ? this.normalizeLabel(dto.labelVi)
        : builtInSeed.labelVi;
      const nextIcon = dto.icon
        ? this.normalizeIcon(dto.icon, builtInSeed.icon)
        : builtInSeed.icon;
      const nextCategory = dto.categoryKey
        ? this.normalizeCategory(dto.categoryKey)
        : builtInSeed.categoryKey;

      const matchesFactory =
        trimmedPrompt === builtInSeed.defaultPrompt &&
        nextLabel === builtInSeed.labelVi &&
        nextIcon === builtInSeed.icon &&
        nextCategory === builtInSeed.categoryKey;

      if (matchesFactory) {
        delete this.store.overrides[id];
      } else {
        this.store.overrides[id] = {
          prompt: trimmedPrompt,
          labelVi: nextLabel !== builtInSeed.labelVi ? nextLabel : undefined,
          icon: nextIcon !== builtInSeed.icon ? nextIcon : undefined,
          categoryKey:
            nextCategory !== builtInSeed.categoryKey ? nextCategory : undefined,
          updatedAt: Date.now(),
        };
      }

      this.persist();
      const templates = this.buildTemplatesList();
      const updated = templates.find((t) => t.id === id)!;
      return { template: updated, templates };
    }

    const customIdx = this.store.customTemplates.findIndex((t) => t.id === id);
    if (customIdx < 0) {
      throw new NotFoundException(`Không tìm thấy mẫu Prompt với mã "${id}".`);
    }

    const existing = this.store.customTemplates[customIdx];
    const nextLabel = dto.labelVi
      ? this.normalizeLabel(dto.labelVi)
      : existing.labelVi;
    if (!nextLabel) {
      throw new BadRequestException('Tên mẫu Prompt không được để trống.');
    }

    this.store.customTemplates[customIdx] = {
      ...existing,
      labelVi: nextLabel,
      icon: dto.icon ? this.normalizeIcon(dto.icon, existing.icon) : existing.icon,
      categoryKey: dto.categoryKey
        ? this.normalizeCategory(dto.categoryKey)
        : existing.categoryKey,
      prompt: trimmedPrompt,
      isQuickPreset:
        dto.isQuickPreset !== undefined
          ? Boolean(dto.isQuickPreset)
          : existing.isQuickPreset,
      updatedAt: Date.now(),
    };

    this.persist();
    const templates = this.buildTemplatesList();
    const updated = templates.find((t) => t.id === id)!;
    return { template: updated, templates };
  }

  private buildUniqueCustomId(labelVi: string): string {
    const ascii = labelVi
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 28);
    const base = `custom_${ascii || 'preset'}`;
    const existingIds = new Set([
      ...BUILT_IN_SEEDS.map((s) => s.id),
      ...this.store.customTemplates.map((c) => c.id),
    ]);
    if (!existingIds.has(base)) return base;
    let candidate = `${base}_${Math.random().toString(36).slice(2, 6)}`;
    while (existingIds.has(candidate)) {
      candidate = `${base}_${Math.random().toString(36).slice(2, 6)}`;
    }
    return candidate;
  }

  createTemplate(
    dto: CreatePromptTemplateDto,
  ): { template: PromptTemplateItem; templates: PromptTemplateItem[] } {
    this.ensureLoaded();
    const labelVi = this.normalizeLabel(dto?.labelVi);
    const prompt = this.normalizeText(dto?.prompt);
    if (!labelVi) {
      throw new BadRequestException('Vui lòng nhập tên cho loại Prompt mới.');
    }
    if (!prompt) {
      throw new BadRequestException('Nội dung Prompt không được để trống.');
    }

    const id = this.buildUniqueCustomId(labelVi);
    const item: StoredCustomPromptTemplate = {
      id,
      labelVi,
      icon: this.normalizeIcon(dto.icon, ''),
      categoryKey: this.normalizeCategory(dto.categoryKey),
      prompt,
      isQuickPreset: dto.isQuickPreset ?? true,
      updatedAt: Date.now(),
    };

    this.store.customTemplates.push(item);
    this.persist();

    const templates = this.buildTemplatesList();
    const created = templates.find((t) => t.id === id)!;
    return { template: created, templates };
  }

  deleteOrResetTemplate(id: string): {
    action: 'reset' | 'deleted';
    template?: PromptTemplateItem;
    deletedId?: string;
    templates: PromptTemplateItem[];
  } {
    this.ensureLoaded();
    if (BUILT_IN_MAP.has(id)) {
      delete this.store.overrides[id];
      this.persist();
      const templates = this.buildTemplatesList();
      const template = templates.find((t) => t.id === id);
      return {
        action: 'reset',
        template,
        templates,
      };
    }

    const beforeLen = this.store.customTemplates.length;
    this.store.customTemplates = this.store.customTemplates.filter(
      (t) => t.id !== id,
    );
    if (this.store.customTemplates.length === beforeLen) {
      throw new NotFoundException(`Không tìm thấy mẫu Prompt với mã "${id}".`);
    }

    this.persist();
    return {
      action: 'deleted',
      deletedId: id,
      templates: this.buildTemplatesList(),
    };
  }

  resetAllDefaults(keepCustomTemplates = true): {
    resetCount: number;
    templates: PromptTemplateItem[];
    matrix: FolderPromptMatrixEntry[];
  } {
    this.ensureLoaded();
    let resetCount = Object.keys(this.store.overrides).length;
    for (const map of Object.values(this.store.matrixOverrides || {})) {
      resetCount += Object.keys(map || {}).length;
    }
    this.store.overrides = {};
    this.store.matrixOverrides = {};
    this.store.folderDefaultTimes = {};
    if (!keepCustomTemplates) {
      this.store.customTemplates = [];
    }
    this.persist();
    return {
      resetCount,
      templates: this.buildTemplatesList(),
      matrix: this.buildMatrixEntries(),
    };
  }

  importLibrary(dto: ImportPromptLibraryDto): {
    importedOverrides: number;
    importedCustom: number;
    templates: PromptTemplateItem[];
  } {
    this.ensureLoaded();
    let importedOverrides = 0;
    let importedCustom = 0;

    if (dto.replaceCustomTemplates) {
      this.store.customTemplates = [];
    }

    // Format A: exported `{ templates: PromptTemplateItem[] }`
    if (Array.isArray(dto?.templates)) {
      for (const raw of dto.templates) {
        if (!raw || typeof raw !== 'object') continue;
        const prompt = this.normalizeText(raw.prompt);
        if (!prompt) continue;

        if (raw.id && BUILT_IN_MAP.has(raw.id)) {
          const seed = BUILT_IN_MAP.get(raw.id)!;
          const labelVi = raw.labelVi
            ? this.normalizeLabel(raw.labelVi)
            : seed.labelVi;
          const icon = raw.icon
            ? this.normalizeIcon(raw.icon, seed.icon)
            : seed.icon;
          const categoryKey = raw.categoryKey
            ? this.normalizeCategory(raw.categoryKey)
            : seed.categoryKey;
          const matchesFactory =
            prompt === seed.defaultPrompt &&
            labelVi === seed.labelVi &&
            icon === seed.icon &&
            categoryKey === seed.categoryKey;
          if (!matchesFactory) {
            this.store.overrides[seed.id] = {
              prompt,
              labelVi: labelVi !== seed.labelVi ? labelVi : undefined,
              icon: icon !== seed.icon ? icon : undefined,
              categoryKey:
                categoryKey !== seed.categoryKey ? categoryKey : undefined,
              updatedAt: Date.now(),
            };
            importedOverrides += 1;
          }
        } else if (raw.isBuiltIn === false || raw.group === 'custom') {
          const labelVi = this.normalizeLabel(raw.labelVi);
          if (!labelVi) continue;
          const existingIdx = raw.id
            ? this.store.customTemplates.findIndex((c) => c.id === raw.id)
            : -1;
          const nextEntry: StoredCustomPromptTemplate = {
            id:
              existingIdx >= 0
                ? this.store.customTemplates[existingIdx].id
                : raw.id && !BUILT_IN_MAP.has(raw.id)
                  ? this.normalizeLabel(raw.id, 60)
                  : this.buildUniqueCustomId(labelVi),
            labelVi,
            icon: this.normalizeIcon(raw.icon, ''),
            categoryKey: this.normalizeCategory(raw.categoryKey),
            prompt,
            isQuickPreset: raw.isQuickPreset ?? true,
            updatedAt: Date.now(),
          };
          if (existingIdx >= 0) {
            this.store.customTemplates[existingIdx] = nextEntry;
          } else {
            this.store.customTemplates.push(nextEntry);
          }
          importedCustom += 1;
        }
      }
    }

    // Format B: raw `{ overrides, customTemplates }`
    if (dto?.overrides && typeof dto.overrides === 'object') {
      for (const [id, ov] of Object.entries(dto.overrides)) {
        if (!BUILT_IN_MAP.has(id) || !ov || typeof ov !== 'object') continue;
        const prompt = this.normalizeText(ov.prompt);
        if (!prompt) continue;
        this.store.overrides[id] = {
          prompt,
          labelVi: ov.labelVi ? this.normalizeLabel(ov.labelVi) : undefined,
          icon: ov.icon ? this.normalizeIcon(ov.icon) : undefined,
          categoryKey: ov.categoryKey
            ? this.normalizeCategory(ov.categoryKey)
            : undefined,
          updatedAt: Date.now(),
        };
        importedOverrides += 1;
      }
    }

    if (Array.isArray(dto?.customTemplates)) {
      for (const item of dto.customTemplates) {
        if (!item || typeof item !== 'object') continue;
        const prompt = this.normalizeText(item.prompt);
        const labelVi = this.normalizeLabel(item.labelVi);
        if (!prompt || !labelVi) continue;
        const existingIdx = item.id
          ? this.store.customTemplates.findIndex((c) => c.id === item.id)
          : -1;
        const entry: StoredCustomPromptTemplate = {
          id:
            existingIdx >= 0
              ? this.store.customTemplates[existingIdx].id
              : this.buildUniqueCustomId(labelVi),
          labelVi,
          icon: this.normalizeIcon(item.icon, ''),
          categoryKey: this.normalizeCategory(item.categoryKey),
          prompt,
          isQuickPreset: item.isQuickPreset ?? true,
          updatedAt: Date.now(),
        };
        if (existingIdx >= 0) {
          this.store.customTemplates[existingIdx] = entry;
        } else {
          this.store.customTemplates.push(entry);
        }
        importedCustom += 1;
      }
    }

    this.persist();
    return {
      importedOverrides,
      importedCustom,
      templates: this.buildTemplatesList(),
    };
  }
}
