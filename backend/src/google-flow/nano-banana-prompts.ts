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

export const PRO_CORE_CATEGORIES = new Set<SceneCategoryKey>([
  'exterior',
  'bedroom',
  'bathroom',
  'living_room',
]);

export const ASPECT_RATIO_PROMPT_PHRASES: Record<
  StudioAspectRatio,
  { photoDesc: string; frameDesc: string }
> = {
  '16:9': {
    photoDesc: 'horizontal 16:9 photograph',
    frameDesc: '16:9 widescreen shot',
  },
  '4:3': {
    photoDesc: 'horizontal 4:3 photograph',
    frameDesc: 'balanced 4:3 horizontal shot',
  },
  '3:2': {
    photoDesc: 'horizontal 3:2 photograph',
    frameDesc: 'classic 3:2 horizontal shot',
  },
  '1:1': {
    photoDesc: 'square 1:1 photograph',
    frameDesc: 'balanced 1:1 square shot',
  },
  '9:16': {
    photoDesc: 'vertical 9:16 portrait photograph',
    frameDesc: '9:16 vertical portrait shot',
  },
  '3:4': {
    photoDesc: 'vertical 3:4 portrait photograph',
    frameDesc: 'balanced 3:4 vertical shot',
  },
  original: {
    photoDesc: 'authentic photograph preserving the exact original aspect ratio',
    frameDesc: 'well-balanced shot faithful to the original frame proportions',
  },
};

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const ALL_PHOTO_DESCS_RE = new RegExp(
  Object.values(ASPECT_RATIO_PROMPT_PHRASES)
    .map((p) => escapeRegExp(p.photoDesc))
    .sort((a, b) => b.length - a.length)
    .join('|'),
  'gi',
);

const ALL_FRAME_DESCS_RE = new RegExp(
  Object.values(ASPECT_RATIO_PROMPT_PHRASES)
    .map((p) => escapeRegExp(p.frameDesc))
    .sort((a, b) => b.length - a.length)
    .join('|'),
  'gi',
);

/**
 * Dynamically synchronizes aspect-ratio phrasing inside any room prompt so the
 * prompt wording and Gemini API `imageConfig.aspectRatio` never conflict.
 */
export function syncPromptAspectRatio(
  prompt: string,
  aspectRatio: StudioAspectRatio,
): string {
  const target = ASPECT_RATIO_PROMPT_PHRASES[aspectRatio] ?? ASPECT_RATIO_PROMPT_PHRASES['16:9'];
  let updated = (prompt || '').trim();
  let replacedAny = false;

  if (ALL_PHOTO_DESCS_RE.test(updated)) {
    updated = updated.replace(ALL_PHOTO_DESCS_RE, target.photoDesc);
    replacedAny = true;
  }
  ALL_PHOTO_DESCS_RE.lastIndex = 0;

  if (ALL_FRAME_DESCS_RE.test(updated)) {
    updated = updated.replace(ALL_FRAME_DESCS_RE, target.frameDesc);
    replacedAny = true;
  }
  ALL_FRAME_DESCS_RE.lastIndex = 0;

  if (!replacedAny && updated) {
    updated = `${updated} Frame the ${target.frameDesc} cleanly as an ${target.photoDesc}.`;
  }
  return updated;
}

export const LIGHTING_OVERRIDE_TEXT: Record<StudioLightingPreset, string> = {
  default: '',
  morning_sun:
    'Lighting override: Crisp early morning sunlight filtering naturally, clean airy highlights, bright balanced shadows.',
  warm_sunset:
    'Lighting override: Golden late-afternoon warm sunset glow, rich natural highlights, inviting editorial atmosphere.',
  blue_hour:
    'Lighting override: Soft twilight blue-hour sky glow balanced with warm interior architectural fixtures.',
  spa_warm_3200k:
    'Lighting override: Soft 3200K warm spa ambiance from existing ceiling and vanity fixtures, keeping white porcelain and tile grout crisp without orange cast.',
};

const LIGHTING_LINE_RE = /\n*Lighting override:[^\n]*/gi;

/**
 * Applies a lighting preset to the prompt while optionally protecting Bathroom
 * 3200K warm lighting when a global override is applied.
 */
export function applyLightingPresetToPrompt(
  prompt: string,
  preset: StudioLightingPreset,
  category: SceneCategoryKey,
  keepBathroomWarm3200k: boolean,
  isFromGlobalPreset = false,
  customLightingOverrides?: Partial<Record<StudioLightingPreset, string>>,
): string {
  const base = (prompt || '').replace(LIGHTING_LINE_RE, '').trim();
  let effectivePreset = preset;
  if (isFromGlobalPreset && keepBathroomWarm3200k && category === 'bathroom') {
    effectivePreset = preset === 'default' ? 'default' : 'spa_warm_3200k';
  }
  const rawAddition =
    customLightingOverrides?.[effectivePreset] ??
    LIGHTING_OVERRIDE_TEXT[effectivePreset];
  const trimmed = (rawAddition || '').trim();
  if (!trimmed) return base;
  const normalizedAddition = /^Lighting override:/i.test(trimmed)
    ? trimmed
    : `Lighting override: ${trimmed}`;
  return `${base}\n${normalizedAddition}`;
}

export const PROMPT_PRESET_VERSION = 'v4_flat_bed_editable';

export const CONDITIONAL_FLAT_BEDDING_RULE =
  'If any bed or pillows appear in the frame, render all sheets, duvets, and pillowcases pulled drum-tight and razor-flat with zero wrinkles, zero creases, and zero wavy ripples.';

export const MINIMALIST_DECLUTTER_RULE =
  'Cleanly remove all non-essential decorative items, wall art, and visual clutter from the room—completely eliminate any flowers, floral arrangements, vases, decorative plants, framed paintings, wall pictures, posters, hanging artworks, sculptures, figurines, candles, decorative trays, books, magazines, plush toys, promotional signs/cards, and loose tabletop or countertop knick-knacks. Seamlessly reconstruct clean, bare, unadorned walls and tidy, empty surfaces in their place matching the exact surrounding wall, wood, tile, or stone texture.';

export const ESSENTIAL_ONLY_PRESERVATION_RULE =
  'Strictly preserve 100% of the exact room architecture (walls, floor, ceiling, windows, doors, built-in cabinets, curtains/blinds, permanent light fixtures) and ONLY the essential, core functional furniture, major appliances, and sanitaryware in their exact original positions, proportions, and colors (such as beds, mattresses, plain pillows, nightstands, wardrobes, desks, essential chairs, sofas, TVs; core kitchen counters, stove, sink, refrigerator; core bathroom toilet, sink vanity, plain mirror, shower partition, bathtub, and plain neatly folded towels).';

export const STANDARD_PRESERVATION_RULE =
  'Preserve 100% of the exact original room geometry, furniture placement, wall textures, fixtures, and architectural proportions without adding or removing objects.';

export const INDOOR_DECLUTTER_CATEGORIES = new Set<SceneCategoryKey>([
  'bedroom',
  'living_room',
  'bathroom',
  'kitchen',
  'dining_area',
  'dining_food',
  'recreation',
  'business',
  'family',
  'public_areas',
  'other',
]);

export interface RoomPromptPreset {
  category: SceneCategoryKey;
  labelVi: string;
  defaultSlot: BananaSlot;
  defaultPrompt: string;
}

const INDOOR_CAMERA_PREFIX =
  'Create an authentic, unedited horizontal 16:9 photograph captured on an iPhone 18 Pro Max (24mm main camera, natural optical depth, Smart HDR balance, no CGI look, no plastic AI smoothing). Keep vertical lines razor-straight and level the horizon cleanly.';

const EXTERIOR_CAMERA_PREFIX =
  'Create an authentic, unedited horizontal 16:9 photograph captured on an iPhone 18 Pro Max (24mm main camera, natural optical depth, Smart HDR balance, no CGI look, no plastic AI smoothing). Preserve 100% of the exact real-world architecture and scenery, cleanly removing any distracting text overlays, promo banners, or watermarks if present. Keep vertical lines razor-straight and level the horizon cleanly.';

const INDOOR_MINIMALIST_BASE = `${INDOOR_CAMERA_PREFIX} ${ESSENTIAL_ONLY_PRESERVATION_RULE} ${MINIMALIST_DECLUTTER_RULE}`;

/**
 * Applies or strips the Minimalist Declutter & Essential-Only rules dynamically
 * for indoor space categories while keeping exterior/surrounding views untouched.
 */
export function applyMinimalistDeclutterToPrompt(
  prompt: string,
  category: SceneCategoryKey,
  enabled: boolean,
): string {
  let text = (prompt || '').trim();
  if (!text) return text;
  if (!INDOOR_DECLUTTER_CATEGORIES.has(category)) {
    return text;
  }

  const hasMinimalist = text.includes(
    'Cleanly remove all non-essential decorative items',
  );
  const hasEssential = text.includes(
    'Strictly preserve 100% of the exact room architecture',
  );

  if (enabled) {
    text = text.replace(STANDARD_PRESERVATION_RULE, '').replace(/\s{2,}/g, ' ').trim();
    if (!hasEssential && !hasMinimalist) {
      return `${text} ${ESSENTIAL_ONLY_PRESERVATION_RULE} ${MINIMALIST_DECLUTTER_RULE}`.trim();
    }
    if (!hasMinimalist) {
      return `${text} ${MINIMALIST_DECLUTTER_RULE}`.trim();
    }
    if (!hasEssential) {
      return `${text} ${ESSENTIAL_ONLY_PRESERVATION_RULE}`.trim();
    }
    return text;
  }

  text = text
    .replace(MINIMALIST_DECLUTTER_RULE, '')
    .replace(
      /Cleanly remove all non-essential decorative items[^.]*\.\s*(?:Seamlessly reconstruct clean, bare[^.]*\.\s*)?/gi,
      '',
    )
    .replace(ESSENTIAL_ONLY_PRESERVATION_RULE, STANDARD_PRESERVATION_RULE)
    .replace(
      /Strictly preserve 100% of the exact room architecture[^.]*\./gi,
      STANDARD_PRESERVATION_RULE,
    )
    .replace(/\s{2,}/g, ' ')
    .trim();
  return text;
}

export const ROOM_PROMPT_PRESETS: Record<SceneCategoryKey, RoomPromptPreset> = {
  exterior: {
    category: 'exterior',
    labelVi: SCENE_CATEGORY_MAP.exterior.labelVi,
    defaultSlot: 'banana_pro',
    defaultPrompt: `${EXTERIOR_CAMERA_PREFIX} Architectural hotel exterior facade captured cleanly from street/entrance angle with deep sharp focus across the entire building structure. Keep all authentic building signage, structure, trees, pavement, and entrance geometry in their exact original places. Render clear crisp natural daylight sky, realistic stone/glass/metal facade textures, and Frame the 16:9 widescreen shot with perfectly plumb vertical edges.`,
  },
  bedroom: {
    category: 'bedroom',
    labelVi: SCENE_CATEGORY_MAP.bedroom.labelVi,
    defaultSlot: 'banana_pro',
    defaultPrompt:
      'Create an authentic, unedited horizontal 16:9 photograph captured on an iPhone 18 Pro Max (24mm main camera, natural optical depth, Smart HDR window balance, straight vertical architectural lines, level horizon, zero CGI look). CRITICAL BEDDING RULE: Every bed in the frame—including all bed sheets, fitted sheets, flat sheets, duvet covers, comforters, blankets, bed runners, and pillows/pillowcases—MUST be freshly ironed razor-flat and pulled drum-tight with crisp, tailored 5-star hotel corners. Render the entire top and side surfaces of the mattress, bedding, and pillows 100% planar, taut, and ultra-smooth with ABSOLUTELY ZERO wrinkles, ZERO creases, ZERO ripples, ZERO waves, ZERO surface undulations, ZERO sags, ZERO dents, and ZERO fabric bunching or wavy shadows anywhere, while strictly keeping their exact original colors and bedding design. Strictly preserve 100% of the exact room architecture (walls, floor, ceiling, windows, doors, built-in cabinets, curtains/blinds, permanent light fixtures) and ONLY the essential core functional furniture and appliances in their exact original positions, proportions, and colors (beds, plain pillows, nightstands, wardrobes, desks, essential chairs, sofas, TVs). Cleanly remove all non-essential decorative items, wall art, and visual clutter—completely eliminate any flowers, vases, decorative plants, framed paintings, wall pictures, posters, sculptures, candles, trays, books, signs, and loose tabletop knick-knacks, seamlessly reconstructing clean, bare walls and tidy empty surfaces matching the surrounding material. Render realistic wood, wall, and glass reflections with crisp taut hotel linen finish and subtle natural camera sensor grain.',
  },
  living_room: {
    category: 'living_room',
    labelVi: SCENE_CATEGORY_MAP.living_room.labelVi,
    defaultSlot: 'banana_pro',
    defaultPrompt: `${INDOOR_MINIMALIST_BASE} Balanced wide-angle minimalist hotel living room & suite lounge photograph free of edge distortion. Smooth sofa upholstery cushions neatly while keeping the exact sofa, TV, and essential seating untouched. ${CONDITIONAL_FLAT_BEDDING_RULE} Clear the coffee table, side tables, and shelves so surfaces are completely empty, and leave walls bare without paintings, posters, flowers, or plants. Maintain clean window daylight balanced against warm indoor ambient lights, and Frame the 16:9 widescreen shot naturally.`,
  },
  bathroom: {
    category: 'bathroom',
    labelVi: SCENE_CATEGORY_MAP.bathroom.labelVi,
    defaultSlot: 'banana_pro',
    defaultPrompt: `${INDOOR_MINIMALIST_BASE} Clean minimalist boutique spa bathroom interior illuminated by soft 3200K warm ceiling and vanity mirror lighting from existing fixtures only. Keep white ceramic porcelain toilets/sinks, plain mirror, glass shower partition, bathtub, marble/stone surfaces, and neatly folded plain towels crisp and spotless, while clearing away shampoo bottles, toothbrush cups, soap dispensers, flowers, candles, and signage from vanity counters. Keep vertical tile grout lines razor-straight without orange cast, physically accurate mirror reflections with zero camera or person reflection, and Frame the 16:9 widescreen shot.`,
  },
  kitchen: {
    category: 'kitchen',
    labelVi: SCENE_CATEGORY_MAP.kitchen.labelVi,
    defaultSlot: 'banana_2_1',
    defaultPrompt: `${INDOOR_MINIMALIST_BASE} Clean minimalist suite kitchen & kitchenette photograph highlighting spotless empty stone/laminate countertops, built-in cabinets, induction cooktop, sink faucet, microwave, and refrigerator. Remove all loose cookware, dishes, cups, utensils, condiment bottles, flowers, and countertop clutter so surfaces look crisp and uncluttered. Deliver natural metallic and stone specular reflections without artificial glare, balanced lighting, and Frame the 16:9 widescreen shot squarely.`,
  },
  dining_area: {
    category: 'dining_area',
    labelVi: SCENE_CATEGORY_MAP.dining_area.labelVi,
    defaultSlot: 'banana_2_1',
    defaultPrompt: `${INDOOR_MINIMALIST_BASE} Inviting symmetrical minimalist in-room dining area photograph showcasing the essential dining table, chairs, and surrounding floor/wall architecture with completely clear, empty tabletops and bare unadorned walls (zero floral centerpieces, zero tableware clutter, zero wall pictures). Balance soft indoor warmth and clean window light cleanly, and Frame the 16:9 widescreen shot with crisp focus.`,
  },
  dining_food: {
    category: 'dining_food',
    labelVi: SCENE_CATEGORY_MAP.dining_food.labelVi,
    defaultSlot: 'banana_2_1',
    defaultPrompt: `${INDOOR_MINIMALIST_BASE} Clean architectural hotel restaurant, cafe lounge, or dining hall interior photograph showcasing spacious seating layout, dining tables, chairs, and warm hospitality lighting with uncluttered tables and clean bare walls free of promotional posters, signs, flower vases, or knick-knacks. Keep natural timber/stone textures true-to-life, zero oversaturation, and Frame the 16:9 widescreen shot cleanly.`,
  },
  recreation: {
    category: 'recreation',
    labelVi: SCENE_CATEGORY_MAP.recreation.labelVi,
    defaultSlot: 'banana_2_1',
    defaultPrompt: `${INDOOR_MINIMALIST_BASE} Clean minimalist resort recreation facility photograph (swimming pool, gym fitness center, or spa wellness zone) with crystal-clear realistic water reflections, orderly core exercise equipment or lounge chairs, bare clean walls without promotional banners or decorative clutter, natural airy highlights, straight architectural lines, and Frame the 16:9 widescreen shot effortlessly.`,
  },
  business: {
    category: 'business',
    labelVi: SCENE_CATEGORY_MAP.business.labelVi,
    defaultSlot: 'banana_2_1',
    defaultPrompt: `${INDOOR_MINIMALIST_BASE} Crisp minimalist hotel business center, meeting boardroom, or workspace photograph featuring clean neutral white-balanced ceiling lighting, neat conference chairs and completely cleared desk surfaces (zero loose papers, pens, flowers, or tabletop clutter), unadorned walls, razor-straight architecture, and Frame the 16:9 widescreen shot professionally.`,
  },
  family: {
    category: 'family',
    labelVi: SCENE_CATEGORY_MAP.family.labelVi,
    defaultSlot: 'banana_2_1',
    defaultPrompt: `${INDOOR_MINIMALIST_BASE} Clean tidy minimalist family room interior photograph with true natural colors, neatly arranged core furniture and beds. ${CONDITIONAL_FLAT_BEDDING_RULE} Keep walls bare and surfaces uncluttered free of plush toys, loose knick-knacks, wall posters, or decorative flowers, bright gentle non-glare indoor lighting, and Frame the 16:9 widescreen shot warmly.`,
  },
  public_areas: {
    category: 'public_areas',
    labelVi: SCENE_CATEGORY_MAP.public_areas.labelVi,
    defaultSlot: 'banana_2_1',
    defaultPrompt: `${INDOOR_MINIMALIST_BASE} Polished minimalist hotel lobby, reception desk, elevator foyer, or corridor interior photograph showcasing clean polished stone/wood flooring reflections, balanced architectural downlights, tidy core seating, completely clear reception counters and bare walls free of flower arrangements, signage stands, posters, or decorative clutter, straight vertical door frames, and Frame the 16:9 widescreen shot cleanly.`,
  },
  surrounding_views: {
    category: 'surrounding_views',
    labelVi: SCENE_CATEGORY_MAP.surrounding_views.labelVi,
    defaultSlot: 'banana_2_1',
    defaultPrompt: `${EXTERIOR_CAMERA_PREFIX} Crisp panoramic outdoor ocean, beach, harbor, bridge, or city skyline view captured with deep edge-to-edge sharpness all the way to the natural horizon. Maintain clear realistic atmosphere and faithful sea/sky colors. STRICTLY keep the pure outdoor scenery — do NOT invent, draw, or overlay any window frame, balcony railing, glass reflection, or curtains over the exterior scene. Frame the 16:9 widescreen shot with a level horizon.`,
  },
  other: {
    category: 'other',
    labelVi: SCENE_CATEGORY_MAP.other.labelVi,
    defaultSlot: 'banana_2_1',
    defaultPrompt: `${INDOOR_MINIMALIST_BASE} Clean minimalist editorial hotel interior photograph preserving exact original architectural structure and essential functional furnishings while removing all flowers, wall artworks, and decorative clutter, with clean natural lighting, zero hallucinated items, and Frame the 16:9 widescreen shot cleanly.`,
  },
};

export const SINGLE_FLOW_DEFAULT_MINIMALIST_PROMPT = `${INDOOR_MINIMALIST_BASE} Clean minimalist editorial hotel room photograph. ${CONDITIONAL_FLAT_BEDDING_RULE} Smooth any sofa cushions cleanly, keep walls bare and all tables/counters empty and spotless, balance natural window daylight with warm indoor lighting, and Frame the 16:9 widescreen shot cleanly.`;

export interface SingleFlowQuickPreset {
  id: string;
  labelVi: string;
  category: SceneCategoryKey;
  prompt: string;
}

export const SINGLE_FLOW_QUICK_PRESETS: SingleFlowQuickPreset[] = [
  {
    id: 'general_indoor',
    labelVi: '🏠 Phòng tổng quát (Tối giản)',
    category: 'other',
    prompt: SINGLE_FLOW_DEFAULT_MINIMALIST_PROMPT,
  },
  {
    id: 'bedroom',
    labelVi: '🛏️ Phòng ngủ',
    category: 'bedroom',
    prompt: ROOM_PROMPT_PRESETS.bedroom.defaultPrompt,
  },
  {
    id: 'living_room',
    labelVi: '🛋️ Phòng khách',
    category: 'living_room',
    prompt: ROOM_PROMPT_PRESETS.living_room.defaultPrompt,
  },
  {
    id: 'bathroom',
    labelVi: '🛁 Phòng tắm (3200K)',
    category: 'bathroom',
    prompt: ROOM_PROMPT_PRESETS.bathroom.defaultPrompt,
  },
  {
    id: 'kitchen',
    labelVi: '🍳 Nhà bếp',
    category: 'kitchen',
    prompt: ROOM_PROMPT_PRESETS.kitchen.defaultPrompt,
  },
  {
    id: 'dining_area',
    labelVi: '🍽️ Nhà ăn',
    category: 'dining_area',
    prompt: ROOM_PROMPT_PRESETS.dining_area.defaultPrompt,
  },
  {
    id: 'public_areas',
    labelVi: '🏛️ Sảnh / Chung',
    category: 'public_areas',
    prompt: ROOM_PROMPT_PRESETS.public_areas.defaultPrompt,
  },
  {
    id: 'exterior',
    labelVi: '🏢 Ngoại thất',
    category: 'exterior',
    prompt: ROOM_PROMPT_PRESETS.exterior.defaultPrompt,
  },
  {
    id: 'surrounding_views',
    labelVi: '🌊 View ngoài trời',
    category: 'surrounding_views',
    prompt: ROOM_PROMPT_PRESETS.surrounding_views.defaultPrompt,
  },
];

/**
 * Infers one of the 13 standard OTA space categories from a relative folder path.
 */
export function detectCategoryFromFolderPath(
  relativeFolderPath: string,
): SceneCategoryKey {
  const norm = (relativeFolderPath || '')
    .toLowerCase()
    .replace(/\\/g, '/')
    .replace(/[^a-z0-9/_-]+/g, '_');

  if (!norm || norm === '.') return 'other';
  if (/exterior|facade|ngoai.?that|building/.test(norm)) return 'exterior';
  if (/bedroom|ngu|bed_room|master_bed|sleeping/.test(norm)) return 'bedroom';
  if (/living.?room|lounge|phong.?khach|sitting/.test(norm)) return 'living_room';
  if (/bathroom|washroom|bath|phong.?tam|restroom|toilet/.test(norm)) {
    return 'bathroom';
  }
  if (/kitchen|kitchenette|nha.?bep|cook/.test(norm)) return 'kitchen';
  if (/dining.?area|nha.?an|dining_nook/.test(norm)) return 'dining_area';
  if (/dining.?food|restaurant|buffet|cafe|coffee|bar|an.?uong|food/.test(norm)) {
    return 'dining_food';
  }
  if (/recreation|pool|swim|gym|fitness|spa|sauna|giai.?tri/.test(norm)) {
    return 'recreation';
  }
  if (/business|meeting|conference|seminar|office|cong.?viec/.test(norm)) {
    return 'business';
  }
  if (/family|kids|child|playroom|gia.?dinh/.test(norm)) return 'family';
  if (/public.?areas|lobby|reception|corridor|hallway|laundry|cong.?cong/.test(norm)) {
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
