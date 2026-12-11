import {
  PromptTemplateItem,
  SceneCategoryKey,
  StudioAspectRatio,
} from '../types';

export const PROMPT_PRESET_VERSION = 'v5_nano_banana_3';

export const PROMPT_LIBRARY_UPDATED_EVENT =
  'image-hotels:prompt-library-updated';

export const PROMPT_LIBRARY_CACHE_KEY =
  'google_flow_prompt_library_cache_v5_nano_banana_3';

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
  'dining_food',
  'recreation',
  'business',
  'family',
  'public_areas',
  'other',
]);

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
  return `${layer1} ${layer2} ${layer3} ${LAYER4_OPTICS}`
    .replace(/\s+/g, ' ')
    .trim();
}

export const BEDROOM_RAZOR_FLAT_PROMPT = composeNanoBanana3Prompt(
  LAYER1_INDOOR,
  LAYER2_INDOOR,
  'Keep bed, nightstands, desk, wardrobe, and white linens exact; pull bedsheets, duvet, and pillows razor-flat with zero wrinkles under soft early-morning or late-afternoon sunlight.',
);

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
    prompt: BEDROOM_RAZOR_FLAT_PROMPT,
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
    prompt: composeNanoBanana3Prompt(
      LAYER1_INDOOR,
      LAYER2_INDOOR,
      'Keep toilet, vanity sink, plain mirror, glass shower, tub, faucets, and folded white towels spotless without toiletries or water spots, bathed in warm 3200K lighting.',
    ),
  },
  {
    id: 'living_room',
    labelVi: 'Phòng khách',
    category: 'living_room',
    prompt: composeNanoBanana3Prompt(
      LAYER1_INDOOR,
      LAYER2_INDOOR,
      'Keep sofa, coffee table, TV unit, and curtains exact; smooth sofa cushions crisp and crease-free, clear all tables bare, illuminated by natural window sunlight.',
    ),
  },
  {
    id: 'kitchen',
    labelVi: 'Nhà bếp',
    category: 'kitchen',
    prompt: composeNanoBanana3Prompt(
      LAYER1_INDOOR,
      LAYER2_INDOOR,
      'Keep cabinets, stone counters, sink, cooktop, range hood, and fridge intact; clear dish racks, sponges, bottles, and food clutter under bright natural daylight.',
    ),
  },
  {
    id: 'dining_area',
    labelVi: 'Nhà hàng / Ăn uống',
    category: 'dining_area',
    prompt: composeNanoBanana3Prompt(
      LAYER1_INDOOR,
      LAYER2_INDOOR,
      'Keep dining tables, chairs, and counters in true wood and stone tones; clear table menus, QR cards, condiment jars, and glass posters under warm daylight.',
    ),
  },
  {
    id: 'public_areas',
    labelVi: 'Sảnh lễ tân / Chung',
    category: 'public_areas',
    prompt: composeNanoBanana3Prompt(
      LAYER1_INDOOR,
      LAYER2_INDOOR,
      'Keep reception desk, lounge seating, and lobby lines crisp; clear brochures, standees, and counter clutter under early-morning or warm late-afternoon natural sunlight.',
    ),
  },
  {
    id: 'exterior',
    labelVi: 'Mặt tiền / Tòa nhà',
    category: 'exterior',
    prompt: composeNanoBanana3Prompt(
      LAYER1_EXTERIOR,
      LAYER2_OUTDOOR,
      'Straighten vertical architectural lines strictly across the building facade, roof, and entrance under a clear natural sky with warm early-morning or golden late-afternoon sunlight.',
    ),
  },
  {
    id: 'surrounding_views',
    labelVi: 'Hồ bơi / Ngoại cảnh',
    category: 'surrounding_views',
    prompt: composeNanoBanana3Prompt(
      LAYER1_EXTERIOR,
      LAYER2_OUTDOOR,
      'Keep pool deck, terrace, greenery, sea or city panorama truthful with natural water reflections and crisp foliage under clear early-morning or warm late-afternoon natural sunlight.',
    ),
  },
];

export const FALLBACK_PROMPT_TEMPLATES: PromptTemplateItem[] =
  SINGLE_FLOW_QUICK_PRESETS.map((p) => ({
    id: p.id,
    labelVi: p.labelVi,
    icon: '',
    categoryKey: p.category,
    group: 'room_preset',
    defaultPrompt: p.prompt,
    prompt: p.prompt,
    isBuiltIn: true,
    isQuickPreset: true,
    isModified: false,
    updatedAt: 0,
  }));

export interface PromptQuickSnippet {
  id: string;
  label: string;
  text: string;
}

export const PROMPT_QUICK_INSERT_SNIPPETS: PromptQuickSnippet[] = [
  {
    id: 'flat_bed',
    label: '+ Phẳng ga giường (0 nhăn)',
    text: CONDITIONAL_FLAT_BEDDING_RULE,
  },
  {
    id: 'minimalist_declutter',
    label: '+ Xóa hoa, tranh và rác chi tiết',
    text: MINIMALIST_DECLUTTER_RULE,
  },
  {
    id: 'iphone_16_9',
    label: '+ Quang học iPhone 18 Pro Max 16:9',
    text: `${LAYER4_OPTICS}`,
  },
  {
    id: 'warm_3200k',
    label: '+ Đèn vàng ấm 3200K phòng tắm',
    text: 'Uniform warm 3200K luxury hotel bathroom lighting with zero cool blue or green cast.',
  },
  {
    id: 'expand_16_9',
    label: '+ Mở rộng biên khung ngang 16:9 tự nhiên',
    text: 'Expand side walls, floor, and ceiling seamlessly along true perspective to fill 16:9 widescreen without stretching or inventing objects.',
  },
];

export const OTA_CATEGORY_OPTIONS: Array<{
  key: SceneCategoryKey;
  label: string;
}> = [
  { key: 'exterior', label: '01_Exterior (Ngoại thất)' },
  { key: 'bedroom', label: '02_Rooms/Bedroom (Phòng ngủ)' },
  { key: 'living_room', label: '02_Rooms/Living_Room (Phòng khách)' },
  { key: 'bathroom', label: '02_Rooms/Bathroom (Phòng tắm)' },
  { key: 'kitchen', label: '02_Rooms/Kitchen (Nhà bếp)' },
  { key: 'dining_area', label: '02_Rooms/Dining_Area (Nhà ăn)' },
  { key: 'dining_food', label: '03_Dining_Food (Nhà hàng / Cafe)' },
  { key: 'recreation', label: '04_Recreation (Giải trí / Hồ bơi / Gym)' },
  { key: 'business', label: '05_Business (Công việc / Hội nghị)' },
  { key: 'family', label: '06_Family (Gia đình)' },
  { key: 'public_areas', label: '07_Public_Areas (Sảnh / Công cộng)' },
  { key: 'surrounding_views', label: '08_Surrounding_Views (View ngoài trời)' },
  { key: 'other', label: '09_Other (Không gian tổng quát / Khác)' },
];

export function readCachedPromptTemplates(): PromptTemplateItem[] | null {
  try {
    const raw = localStorage.getItem(PROMPT_LIBRARY_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) && parsed.length > 0
      ? (parsed as PromptTemplateItem[])
      : null;
  } catch {
    return null;
  }
}

export function saveCachedPromptTemplates(templates: PromptTemplateItem[]): void {
  try {
    localStorage.setItem(PROMPT_LIBRARY_CACHE_KEY, JSON.stringify(templates));
  } catch {
    // ignore quota errors
  }
}

export function dispatchPromptLibraryUpdated(
  templates: PromptTemplateItem[],
): void {
  saveCachedPromptTemplates(templates);
  if (typeof window !== 'undefined') {
    window.dispatchEvent(
      new CustomEvent<PromptTemplateItem[]>(PROMPT_LIBRARY_UPDATED_EVENT, {
        detail: templates,
      }),
    );
  }
}

const ASPECT_PHRASES: Record<
  StudioAspectRatio,
  { photoDesc: string; frameDesc: string }
> = {
  '16:9': { photoDesc: 'horizontal 16:9 widescreen shot', frameDesc: '16:9 widescreen frame' },
  '4:3': { photoDesc: 'horizontal 4:3 photograph', frameDesc: '4:3 horizontal frame' },
  '3:2': { photoDesc: 'horizontal 3:2 photograph', frameDesc: '3:2 horizontal frame' },
  '1:1': { photoDesc: 'square 1:1 photograph', frameDesc: '1:1 square frame' },
  '9:16': { photoDesc: 'vertical 9:16 portrait photograph', frameDesc: '9:16 vertical portrait frame' },
  '3:4': { photoDesc: 'vertical 3:4 portrait photograph', frameDesc: '3:4 vertical frame' },
  original: {
    photoDesc: 'authentic photograph preserving original proportions',
    frameDesc: 'original aspect ratio frame',
  },
};

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const PHOTO_PHRASE_RE = new RegExp(
  Object.values(ASPECT_PHRASES)
    .map((p) => escapeRegExp(p.photoDesc))
    .concat(['horizontal 16:9 photograph', '16:9 widescreen shot'])
    .sort((a, b) => b.length - a.length)
    .join('|'),
  'gi',
);

const FRAME_PHRASE_RE = new RegExp(
  Object.values(ASPECT_PHRASES)
    .map((p) => escapeRegExp(p.frameDesc))
    .sort((a, b) => b.length - a.length)
    .join('|'),
  'gi',
);

export function syncPromptAspectRatio(
  prompt: string,
  ratio: StudioAspectRatio,
): string {
  const target = ASPECT_PHRASES[ratio] ?? ASPECT_PHRASES['16:9'];
  let updated = (prompt || '').trim();
  let replaced = false;

  if (PHOTO_PHRASE_RE.test(updated)) {
    updated = updated.replace(PHOTO_PHRASE_RE, target.photoDesc);
    replaced = true;
  }
  PHOTO_PHRASE_RE.lastIndex = 0;

  if (FRAME_PHRASE_RE.test(updated)) {
    updated = updated.replace(FRAME_PHRASE_RE, target.frameDesc);
    replaced = true;
  }
  FRAME_PHRASE_RE.lastIndex = 0;

  if (!replaced && updated) {
    updated = `${updated} Frame the ${target.frameDesc} cleanly as an ${target.photoDesc}.`;
  }
  return updated;
}

export function applyMinimalistDeclutterToPrompt(
  prompt: string,
  category: SceneCategoryKey,
  enabled: boolean,
): string {
  const clean = (prompt || '').trim();
  if (!clean) return clean;
  if (!INDOOR_DECLUTTER_CATEGORIES.has(category)) {
    return clean;
  }

  if (enabled) {
    if (/Remove all text overlays|framed wall art/i.test(clean)) {
      return clean;
    }
    return `${clean} ${MINIMALIST_DECLUTTER_RULE}`.trim();
  }

  return clean
    .replace(MINIMALIST_DECLUTTER_RULE, '')
    .replace(
      /Remove all text overlays[^.]*personal items,\s*restoring clean uniform[^.]*\./gi,
      '',
    )
    .replace(/\s{2,}/g, ' ')
    .trim();
}
