import {
  SCENE_CATEGORIES,
  SCENE_CATEGORY_MAP,
  SceneCategoryKey,
} from '../image-tools/scene-classifier.types';
import {
  BananaSlot,
  StudioAspectRatio,
  StudioLightingPreset,
  StudioOutputResolution,
} from './nano-banana-api.types';

export const PROMPT_PRESET_VERSION = 'v5_nano_banana_3';

export const PRO_CORE_CATEGORIES = new Set<SceneCategoryKey>([
  'exterior',
  'bedroom',
  'bathroom',
  'living_room',
]);

export const ASPECT_RATIO_PROMPT_PHRASES: Record<
  StudioAspectRatio | '21:9',
  { photoDesc: string; frameDesc: string }
> = {
  '16:9': {
    photoDesc: 'horizontal 16:9 widescreen shot',
    frameDesc: '16:9 widescreen frame',
  },
  '21:9': {
    photoDesc: 'ultra-wide 21:9 cinema shot',
    frameDesc: '21:9 ultra-wide frame',
  },
  '4:3': {
    photoDesc: 'horizontal 4:3 photograph',
    frameDesc: '4:3 horizontal frame',
  },
  '3:2': {
    photoDesc: 'horizontal 3:2 photograph',
    frameDesc: '3:2 horizontal frame',
  },
  '1:1': {
    photoDesc: 'square 1:1 photograph',
    frameDesc: '1:1 square frame',
  },
  '9:16': {
    photoDesc: 'vertical 9:16 portrait photograph',
    frameDesc: '9:16 vertical portrait frame',
  },
  '3:4': {
    photoDesc: 'vertical 3:4 portrait photograph',
    frameDesc: '3:4 vertical frame',
  },
  original: {
    photoDesc: 'authentic photograph preserving original proportions',
    frameDesc: 'original aspect ratio frame',
  },
};

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const ALL_PHOTO_DESCS_RE = new RegExp(
  Object.values(ASPECT_RATIO_PROMPT_PHRASES)
    .map((p) => escapeRegExp(p.photoDesc))
    .concat(['horizontal 16:9 photograph', '16:9 widescreen shot'])
    .sort((a, b) => b.length - a.length)
    .join('|'),
  'gi',
);

const ALL_FRAME_DESCS_RE = new RegExp(
  Object.values(ASPECT_RATIO_PROMPT_PHRASES)
    .map((p) => escapeRegExp(p.frameDesc))
    .concat(['Frame the 16:9 widescreen shot'])
    .sort((a, b) => b.length - a.length)
    .join('|'),
  'gi',
);

/**
 * Dynamically synchronizes aspect-ratio phrasing inside any room prompt so the
 * prompt wording and Nano Banana 3 aspect setting never conflict.
 */
export function syncPromptAspectRatio(
  prompt: string,
  aspectRatio: StudioAspectRatio | '21:9',
): string {
  const clean = (prompt || '').trim();
  const target =
    ASPECT_RATIO_PROMPT_PHRASES[aspectRatio] ??
    ASPECT_RATIO_PROMPT_PHRASES['16:9'];
  if (!clean) {
    return `Frame a balanced ${target.photoDesc} with natural edge continuation.`;
  }

  let updated = clean.replace(ALL_PHOTO_DESCS_RE, target.photoDesc);
  updated = updated.replace(ALL_FRAME_DESCS_RE, target.frameDesc);
  if (aspectRatio !== 'original') {
    updated = updated.replace(
      /\b(?:16:9|21:9|4:3|3:2|1:1|9:16|3:4)\s+(?:widescreen|cinema|horizontal|vertical|portrait|square)\s+(?:shot|frame)\b/gi,
      target.photoDesc,
    );
  }
  return updated;
}

export const LIGHTING_OVERRIDE_TEXT: Record<StudioLightingPreset, string> = {
  default: '',
  morning_sun:
    'Sunlight Override: Clear early-morning natural sunlight pouring softly through windows with fresh daylight balance and gentle highlights.',
  warm_sunset:
    'Sunlight Override: Warm late-afternoon golden-hour sunlight casting soft amber warmth across interior architecture with balanced shadows.',
  blue_hour:
    'Lighting Override: Crisp blue-hour twilight sky outside paired with warm balanced interior architectural lamps without darkness or harsh color cast.',
  spa_warm_3200k:
    'Lighting Override: Uniform warm 3200K luxury hotel lamp illumination with soft ambient glow and strictly zero cool blue or greenish tint.',
};

export function applyLightingPresetToPrompt(
  prompt: string,
  preset: StudioLightingPreset,
  category: SceneCategoryKey,
  keepBathroomWarm3200k = true,
  isInheritedFromGlobal = false,
  customOverrides?: Partial<Record<StudioLightingPreset, string>>,
): string {
  const effectivePreset: StudioLightingPreset =
    category === 'bathroom' && keepBathroomWarm3200k && isInheritedFromGlobal
      ? 'spa_warm_3200k'
      : preset;

  if (effectivePreset === 'default') return prompt;

  const addition = (
    customOverrides?.[effectivePreset]?.trim() ||
    LIGHTING_OVERRIDE_TEXT[effectivePreset] ||
    ''
  ).trim();
  if (!addition) return prompt;
  return `${prompt.trim()} ${addition}`;
}

export const CONDITIONAL_FLAT_BEDDING_RULE =
  'Pull all bedsheets, duvet cover, and pillows razor-flat with zero wrinkles, folds, or creases.';

export const MINIMALIST_DECLUTTER_RULE =
  'Remove all text overlays, watermarks, OTA logos, signage, framed wall art, vases, flowers, candles, loose cables, clutter, and personal items, restoring clean uniform surfaces.';

export const ESSENTIAL_ONLY_PRESERVATION_RULE =
  'Preserve 100% of the exact room architecture, camera angle, materials, windows, and core functional fixtures in their exact positions and scale.';

export const STANDARD_PRESERVATION_RULE =
  'Preserve 100% of exact room architecture, camera angle, structural layout, and core furniture proportions without inventing extra objects.';

export const INDOOR_DECLUTTER_CATEGORIES = new Set<SceneCategoryKey>([
  'bedroom',
  'living_room',
  'bathroom',
  'kitchen',
  'dining_area',
  'public_areas',
  'dining_food',
  'business',
  'family',
  'other',
]);

// ============================================================================
// NANO BANANA 3 — 4-LAYER COMPACT ARCHITECTURE (100 - 135 WORDS / PROMPT)
// ============================================================================

const LAYER1_INDOOR =
  'Preserve 100% of the exact room architecture, camera angle, materials, windows, and core functional fixtures in their exact positions and scale. Frame a balanced horizontal 16:9 widescreen shot, seamlessly extending side walls, floor, and ceiling along perspective without stretching or inventing objects.';

const LAYER1_EXTERIOR =
  'Preserve 100% of the exact building architecture, camera angle, materials, roofline, and surroundings in their exact scale. Frame a balanced horizontal 16:9 widescreen shot, seamlessly extending side edges along true perspective without stretching, cropping structures, or inventing objects.';

const LAYER2_INDOOR =
  'Remove all text overlays, watermarks, OTA logos, signage, framed wall art, vases, flowers, figurines, candles, trays, loose cables, clutter, and personal items, restoring clean uniform wall and furniture surfaces.';

const LAYER2_OUTDOOR =
  'Remove all text overlays, watermarks, OTA logos, temporary signage, tangled overhead cables, stray towels, plastic bottles, debris, and construction barriers, restoring clean natural surfaces.';

const LAYER4_OPTICS =
  'Render as a genuine optical photograph shot on an iPhone 18 Pro Max 24mm main camera with natural Smart HDR, true material micro-texture, straight verticals, zero CGI or plastic smoothing.';

function composeNanoBanana3Prompt(
  layer1: string,
  layer2: string,
  layer3: string,
): string {
  return `${layer1} ${layer2} ${layer3} ${LAYER4_OPTICS}`.replace(/\s+/g, ' ').trim();
}

export const BEDDING_FLAT_PROMPT = composeNanoBanana3Prompt(
  LAYER1_INDOOR,
  LAYER2_INDOOR,
  'Keep bedroom layout exact; tension all bedsheets, duvet cover, bed runner, and pillowcases razor-flat with zero wrinkles or creases and symmetrical pillows under gentle daylight.',
);

export const SINGLE_FLOW_DEFAULT_MINIMALIST_PROMPT = composeNanoBanana3Prompt(
  LAYER1_INDOOR,
  LAYER2_INDOOR,
  'Keep only core functional furniture spotlessly neat on bare surfaces, lit evenly by gentle natural early-morning or late-afternoon window daylight.',
);

export interface RoomPromptPreset {
  category: SceneCategoryKey;
  labelVi: string;
  recommendedSlot: BananaSlot;
  defaultPrompt: string;
}

export function applyMinimalistDeclutterToPrompt(
  prompt: string,
  category: SceneCategoryKey,
  enabled: boolean,
): string {
  const clean = (prompt || '').trim();
  if (!enabled || !INDOOR_DECLUTTER_CATEGORIES.has(category)) {
    return clean;
  }
  if (/Remove all text overlays|framed wall art/i.test(clean)) {
    return clean;
  }
  return `${clean} ${MINIMALIST_DECLUTTER_RULE}`.trim();
}

export const ROOM_PROMPT_PRESETS: Record<SceneCategoryKey, RoomPromptPreset> = {
  bedroom: {
    category: 'bedroom',
    labelVi: SCENE_CATEGORY_MAP.bedroom.labelVi,
    recommendedSlot: 'banana_3',
    defaultPrompt: composeNanoBanana3Prompt(
      LAYER1_INDOOR,
      LAYER2_INDOOR,
      'Keep bed, nightstands, desk, wardrobe, and white linens exact; pull bedsheets, duvet, and pillows razor-flat with zero wrinkles under soft early-morning or late-afternoon sunlight.',
    ),
  },
  living_room: {
    category: 'living_room',
    labelVi: SCENE_CATEGORY_MAP.living_room.labelVi,
    recommendedSlot: 'banana_3',
    defaultPrompt: composeNanoBanana3Prompt(
      LAYER1_INDOOR,
      LAYER2_INDOOR,
      'Keep sofa, coffee table, TV unit, and curtains exact; smooth sofa cushions crisp and crease-free, clear all tables bare, illuminated by natural window sunlight.',
    ),
  },
  bathroom: {
    category: 'bathroom',
    labelVi: SCENE_CATEGORY_MAP.bathroom.labelVi,
    recommendedSlot: 'banana_3',
    defaultPrompt: composeNanoBanana3Prompt(
      LAYER1_INDOOR,
      LAYER2_INDOOR,
      'Keep toilet, vanity sink, plain mirror, glass shower, tub, faucets, and folded white towels spotless without toiletries or water spots, bathed in warm 3200K lighting.',
    ),
  },
  kitchen: {
    category: 'kitchen',
    labelVi: SCENE_CATEGORY_MAP.kitchen.labelVi,
    recommendedSlot: 'banana_2_1',
    defaultPrompt: composeNanoBanana3Prompt(
      LAYER1_INDOOR,
      LAYER2_INDOOR,
      'Keep cabinets, stone counters, sink, cooktop, range hood, and fridge intact; clear dish racks, sponges, bottles, and food clutter under bright natural daylight.',
    ),
  },
  dining_area: {
    category: 'dining_area',
    labelVi: SCENE_CATEGORY_MAP.dining_area.labelVi,
    recommendedSlot: 'banana_2_1',
    defaultPrompt: composeNanoBanana3Prompt(
      LAYER1_INDOOR,
      LAYER2_INDOOR,
      'Keep dining tables, chairs, and counters in true wood and stone tones; clear table menus, QR cards, condiment jars, and glass posters under warm daylight.',
    ),
  },
  public_areas: {
    category: 'public_areas',
    labelVi: SCENE_CATEGORY_MAP.public_areas.labelVi,
    recommendedSlot: 'banana_2_1',
    defaultPrompt: composeNanoBanana3Prompt(
      LAYER1_INDOOR,
      LAYER2_INDOOR,
      'Keep reception desk, lounge seating, and lobby lines crisp; clear brochures, standees, and counter clutter under early-morning or warm late-afternoon natural sunlight.',
    ),
  },
  exterior: {
    category: 'exterior',
    labelVi: SCENE_CATEGORY_MAP.exterior.labelVi,
    recommendedSlot: 'banana_3',
    defaultPrompt: composeNanoBanana3Prompt(
      LAYER1_EXTERIOR,
      LAYER2_OUTDOOR,
      'Straighten vertical architectural lines strictly across the building facade, roof, and entrance under a clear natural sky with warm early-morning or golden late-afternoon sunlight.',
    ),
  },
  surrounding_views: {
    category: 'surrounding_views',
    labelVi: SCENE_CATEGORY_MAP.surrounding_views.labelVi,
    recommendedSlot: 'banana_2_1',
    defaultPrompt: composeNanoBanana3Prompt(
      LAYER1_EXTERIOR,
      LAYER2_OUTDOOR,
      'Keep pool deck, terrace, greenery, sea or city panorama truthful with natural water reflections and crisp foliage under clear early-morning or warm late-afternoon natural sunlight.',
    ),
  },
  dining_food: {
    category: 'dining_food',
    labelVi: SCENE_CATEGORY_MAP.dining_food.labelVi,
    recommendedSlot: 'banana_2_1',
    defaultPrompt: composeNanoBanana3Prompt(
      LAYER1_INDOOR,
      LAYER2_INDOOR,
      'Keep restaurant seating, cafe counter, and true architectural wood and stone tones; clear menus, QR stands, condiment clutter, and window posters under warm daylight.',
    ),
  },
  recreation: {
    category: 'recreation',
    labelVi: SCENE_CATEGORY_MAP.recreation.labelVi,
    recommendedSlot: 'banana_2_1',
    defaultPrompt: composeNanoBanana3Prompt(
      LAYER1_EXTERIOR,
      LAYER2_OUTDOOR,
      'Keep pool deck, fitness machines, spa loungers, and facility layout exact; clear bottles, bags, and stray towels under crisp water reflections and balanced daylight.',
    ),
  },
  business: {
    category: 'business',
    labelVi: SCENE_CATEGORY_MAP.business.labelVi,
    recommendedSlot: 'banana_2_1',
    defaultPrompt: composeNanoBanana3Prompt(
      LAYER1_INDOOR,
      LAYER2_INDOOR,
      'Keep conference table, ergonomic chairs, display, and acoustic walls with crisp straight lines; clear notebooks, name cards, and bottles under even natural daylight.',
    ),
  },
  family: {
    category: 'family',
    labelVi: SCENE_CATEGORY_MAP.family.labelVi,
    recommendedSlot: 'banana_3',
    defaultPrompt: composeNanoBanana3Prompt(
      LAYER1_INDOOR,
      LAYER2_INDOOR,
      'Keep main beds, sofa, and table exact; pull all bedsheets and pillows razor-flat with zero wrinkles, clearing toys and bags under soft natural sunlight.',
    ),
  },
  other: {
    category: 'other',
    labelVi: SCENE_CATEGORY_MAP.other.labelVi,
    recommendedSlot: 'banana_2_1',
    defaultPrompt: SINGLE_FLOW_DEFAULT_MINIMALIST_PROMPT,
  },
};

export interface SingleFlowQuickPreset {
  id: string;
  labelVi: string;
  category: SceneCategoryKey;
  prompt: string;
}

export const SINGLE_FLOW_QUICK_PRESETS: SingleFlowQuickPreset[] = [
  {
    id: 'general_indoor',
    labelVi: 'Tổng quát (Tối giản)',
    category: 'other',
    prompt: SINGLE_FLOW_DEFAULT_MINIMALIST_PROMPT,
  },
  {
    id: 'bedroom',
    labelVi: 'Phòng ngủ',
    category: 'bedroom',
    prompt: ROOM_PROMPT_PRESETS.bedroom.defaultPrompt,
  },
  {
    id: 'bedding_flat',
    labelVi: 'Phẳng ga giường',
    category: 'bedroom',
    prompt: BEDDING_FLAT_PROMPT,
  },
  {
    id: 'bathroom',
    labelVi: 'Phòng tắm (3200K)',
    category: 'bathroom',
    prompt: ROOM_PROMPT_PRESETS.bathroom.defaultPrompt,
  },
  {
    id: 'living_room',
    labelVi: 'Phòng khách',
    category: 'living_room',
    prompt: ROOM_PROMPT_PRESETS.living_room.defaultPrompt,
  },
  {
    id: 'kitchen',
    labelVi: 'Nhà bếp',
    category: 'kitchen',
    prompt: ROOM_PROMPT_PRESETS.kitchen.defaultPrompt,
  },
  {
    id: 'dining_area',
    labelVi: 'Nhà hàng / Ăn uống',
    category: 'dining_area',
    prompt: ROOM_PROMPT_PRESETS.dining_area.defaultPrompt,
  },
  {
    id: 'public_areas',
    labelVi: 'Sảnh lễ tân / Chung',
    category: 'public_areas',
    prompt: ROOM_PROMPT_PRESETS.public_areas.defaultPrompt,
  },
  {
    id: 'exterior',
    labelVi: 'Mặt tiền / Tòa nhà',
    category: 'exterior',
    prompt: ROOM_PROMPT_PRESETS.exterior.defaultPrompt,
  },
  {
    id: 'surrounding_views',
    labelVi: 'Hồ bơi / Ngoại cảnh',
    category: 'surrounding_views',
    prompt: ROOM_PROMPT_PRESETS.surrounding_views.defaultPrompt,
  },
];

export function detectCategoryFromFolderPath(
  relativePath: string,
): SceneCategoryKey {
  const norm = (relativePath || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();

  if (!norm || norm === '.') return 'other';

  if (
    /exterior|facade|outdoor_building|01_exterior|mat.?tien|ngoai.?that|toa.?nha/.test(
      norm,
    )
  ) {
    return 'exterior';
  }
  if (/bedroom|phong.?ngu|master.?bed|king.?room|twin.?room/.test(norm)) {
    return 'bedroom';
  }
  if (/bathroom|bath|toilet|wc|restroom|phong.?tam|nha.?tam|ve.?sinh/.test(norm)) {
    return 'bathroom';
  }
  if (/living|lounge|phong.?khach|tiep.?khach/.test(norm)) {
    return 'living_room';
  }
  if (/kitchen|pantry|bep|nha.?bep/.test(norm)) {
    return 'kitchen';
  }
  if (/dining_area|khu.?an|phong.?an|ban.?an/.test(norm)) {
    return 'dining_area';
  }
  if (/03_dining|dining_food|restaurant|nha.?hang|cafe|breakfast|bar|buffet/.test(norm)) {
    return 'dining_food';
  }
  if (/04_recreation|pool|gym|fitness|spa|sauna|ho.?boi|be.?boi/.test(norm)) {
    return 'recreation';
  }
  if (/05_business|meeting|conference|workspace|hop|hoi.?nghi|van.?phong/.test(norm)) {
    return 'business';
  }
  if (/06_family|family|kids|tre.?em|gia.?dinh/.test(norm)) {
    return 'family';
  }
  if (/lobby|public|hallway|corridor|elevator|sanh|le.?tan|hanh.?lang/.test(norm)) {
    return 'public_areas';
  }
  if (/surrounding|view|ocean|sea|skyline|panorama|xung.?quanh/.test(norm)) {
    return 'surrounding_views';
  }

  for (const cat of SCENE_CATEGORIES) {
    if (norm.includes(cat.key)) return cat.key;
  }
  return 'other';
}

const TARGET_DIMENSIONS_TABLE: Record<
  StudioOutputResolution,
  Record<Exclude<StudioAspectRatio, 'original'>, { width: number; height: number }>
> = {
  '1K': {
    '16:9': { width: 1920, height: 1080 },
    '4:3': { width: 1440, height: 1080 },
    '3:2': { width: 1620, height: 1080 },
    '1:1': { width: 1080, height: 1080 },
    '9:16': { width: 1080, height: 1920 },
    '3:4': { width: 1080, height: 1440 },
  },
  '2K': {
    '16:9': { width: 2560, height: 1440 },
    '4:3': { width: 2560, height: 1920 },
    '3:2': { width: 2560, height: 1707 },
    '1:1': { width: 2048, height: 2048 },
    '9:16': { width: 1440, height: 2560 },
    '3:4': { width: 1920, height: 2560 },
  },
  '4K': {
    '16:9': { width: 3840, height: 2160 },
    '4:3': { width: 3840, height: 2880 },
    '3:2': { width: 3840, height: 2560 },
    '1:1': { width: 3072, height: 3072 },
    '9:16': { width: 2160, height: 3840 },
    '3:4': { width: 2880, height: 3840 },
  },
};

const API_ASPECT_RATIOS: Array<{ label: string; value: number }> = [
  { label: '16:9', value: 16 / 9 },
  { label: '4:3', value: 4 / 3 },
  { label: '3:2', value: 3 / 2 },
  { label: '1:1', value: 1 },
  { label: '3:4', value: 3 / 4 },
  { label: '9:16', value: 9 / 16 },
];

/**
 * Resolves exact output pixel dimensions and API `aspectRatio` string for any
 * `(resolution, aspectRatio)` pair including `'original'`.
 */
export function resolveTargetDimensions(
  resolution: StudioOutputResolution,
  aspectRatio: StudioAspectRatio,
  origWidth: number,
  origHeight: number,
): { width: number; height: number; apiAspectRatio?: string } {
  if (aspectRatio !== 'original') {
    const dim = TARGET_DIMENSIONS_TABLE[resolution][aspectRatio];
    return {
      width: dim.width,
      height: dim.height,
      apiAspectRatio: aspectRatio,
    };
  }

  const longTarget = resolution === '4K' ? 3840 : resolution === '2K' ? 2560 : 1920;
  const safeW = origWidth > 0 ? origWidth : 16;
  const safeH = origHeight > 0 ? origHeight : 9;

  let width: number;
  let height: number;
  if (safeW >= safeH) {
    width = longTarget;
    height = Math.max(64, Math.round((longTarget * safeH) / safeW));
  } else {
    height = longTarget;
    width = Math.max(64, Math.round((longTarget * safeW) / safeH));
  }

  const ratio = safeW / safeH;
  let nearest = API_ASPECT_RATIOS[0].label;
  let bestDiff = Infinity;
  for (const item of API_ASPECT_RATIOS) {
    const diff = Math.abs(ratio - item.value);
    if (diff < bestDiff) {
      bestDiff = diff;
      nearest = item.label;
    }
  }

  return { width, height, apiAspectRatio: nearest };
}
