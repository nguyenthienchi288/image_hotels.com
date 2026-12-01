import {
  PromptTemplateItem,
  SceneCategoryKey,
  StudioAspectRatio,
} from '../types';

export const PROMPT_PRESET_VERSION = 'v4_flat_bed_editable';

export const PROMPT_LIBRARY_UPDATED_EVENT =
  'image-hotels:prompt-library-updated';

export const PROMPT_LIBRARY_CACHE_KEY =
  'google_flow_prompt_library_cache_v4_flat_bed_editable';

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

const INDOOR_CAMERA_PREFIX =
  'Create an authentic, unedited horizontal 16:9 photograph captured on an iPhone 18 Pro Max (24mm main camera, natural optical depth, Smart HDR balance, no CGI look, no plastic AI smoothing). Keep vertical lines razor-straight and level the horizon cleanly.';

const EXTERIOR_CAMERA_PREFIX =
  'Create an authentic, unedited horizontal 16:9 photograph captured on an iPhone 18 Pro Max (24mm main camera, natural optical depth, Smart HDR balance, no CGI look, no plastic AI smoothing). Preserve 100% of the exact real-world architecture and scenery, cleanly removing any distracting text overlays, promo banners, or watermarks if present. Keep vertical lines razor-straight and level the horizon cleanly.';

const INDOOR_MINIMALIST_BASE = `${INDOOR_CAMERA_PREFIX} ${ESSENTIAL_ONLY_PRESERVATION_RULE} ${MINIMALIST_DECLUTTER_RULE}`;

export const BEDROOM_RAZOR_FLAT_PROMPT =
  'Create an authentic, unedited horizontal 16:9 photograph captured on an iPhone 18 Pro Max (24mm main camera, natural optical depth, Smart HDR window balance, straight vertical architectural lines, level horizon, zero CGI look). CRITICAL BEDDING RULE: Every bed in the frame—including all bed sheets, fitted sheets, flat sheets, duvet covers, comforters, blankets, bed runners, and pillows/pillowcases—MUST be freshly ironed razor-flat and pulled drum-tight with crisp, tailored 5-star hotel corners. Render the entire top and side surfaces of the mattress, bedding, and pillows 100% planar, taut, and ultra-smooth with ABSOLUTELY ZERO wrinkles, ZERO creases, ZERO ripples, ZERO waves, ZERO surface undulations, ZERO sags, ZERO dents, and ZERO fabric bunching or wavy shadows anywhere, while strictly keeping their exact original colors and bedding design. Strictly preserve 100% of the exact room architecture (walls, floor, ceiling, windows, doors, built-in cabinets, curtains/blinds, permanent light fixtures) and ONLY the essential core functional furniture and appliances in their exact original positions, proportions, and colors (beds, plain pillows, nightstands, wardrobes, desks, essential chairs, sofas, TVs). Cleanly remove all non-essential decorative items, wall art, and visual clutter—completely eliminate any flowers, vases, decorative plants, framed paintings, wall pictures, posters, sculptures, candles, trays, books, signs, and loose tabletop knick-knacks, seamlessly reconstructing clean, bare walls and tidy empty surfaces matching the surrounding material. Render realistic wood, wall, and glass reflections with crisp taut hotel linen finish and subtle natural camera sensor grain.';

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
    prompt: BEDROOM_RAZOR_FLAT_PROMPT,
  },
  {
    id: 'living_room',
    labelVi: '🛋️ Phòng khách',
    category: 'living_room',
    prompt: `${INDOOR_MINIMALIST_BASE} Balanced wide-angle minimalist hotel living room & suite lounge photograph free of edge distortion. Smooth sofa upholstery cushions neatly while keeping the exact sofa, TV, and essential seating untouched. ${CONDITIONAL_FLAT_BEDDING_RULE} Clear the coffee table, side tables, and shelves so surfaces are completely empty, and leave walls bare without paintings, posters, flowers, or plants. Maintain clean window daylight balanced against warm indoor ambient lights, and Frame the 16:9 widescreen shot naturally.`,
  },
  {
    id: 'bathroom',
    labelVi: '🛁 Phòng tắm (3200K)',
    category: 'bathroom',
    prompt: `${INDOOR_MINIMALIST_BASE} Clean minimalist boutique spa bathroom interior illuminated by soft 3200K warm ceiling and vanity mirror lighting from existing fixtures only. Keep white ceramic porcelain toilets/sinks, plain mirror, glass shower partition, bathtub, marble/stone surfaces, and neatly folded plain towels crisp and spotless, while clearing away shampoo bottles, toothbrush cups, soap dispensers, flowers, candles, and signage from vanity counters. Keep vertical tile grout lines razor-straight without orange cast, physically accurate mirror reflections with zero camera or person reflection, and Frame the 16:9 widescreen shot.`,
  },
  {
    id: 'kitchen',
    labelVi: '🍳 Nhà bếp',
    category: 'kitchen',
    prompt: `${INDOOR_MINIMALIST_BASE} Clean minimalist suite kitchen & kitchenette photograph highlighting spotless empty stone/laminate countertops, built-in cabinets, induction cooktop, sink faucet, microwave, and refrigerator. Remove all loose cookware, dishes, cups, utensils, condiment bottles, flowers, and countertop clutter so surfaces look crisp and uncluttered. Deliver natural metallic and stone specular reflections without artificial glare, balanced lighting, and Frame the 16:9 widescreen shot squarely.`,
  },
  {
    id: 'dining_area',
    labelVi: '🍽️ Nhà ăn',
    category: 'dining_area',
    prompt: `${INDOOR_MINIMALIST_BASE} Inviting symmetrical minimalist in-room dining area photograph showcasing the essential dining table, chairs, and surrounding floor/wall architecture with completely clear, empty tabletops and bare unadorned walls (zero floral centerpieces, zero tableware clutter, zero wall pictures). Balance soft indoor warmth and clean window light cleanly, and Frame the 16:9 widescreen shot with crisp focus.`,
  },
  {
    id: 'public_areas',
    labelVi: '🏛️ Sảnh / Chung',
    category: 'public_areas',
    prompt: `${INDOOR_MINIMALIST_BASE} Polished minimalist hotel lobby, reception desk, elevator foyer, or corridor interior photograph showcasing clean polished stone/wood flooring reflections, balanced architectural downlights, tidy core seating, completely clear reception counters and bare walls free of flower arrangements, signage stands, posters, or decorative clutter, straight vertical door frames, and Frame the 16:9 widescreen shot cleanly.`,
  },
  {
    id: 'exterior',
    labelVi: '🏢 Ngoại thất',
    category: 'exterior',
    prompt: `${EXTERIOR_CAMERA_PREFIX} Architectural hotel exterior facade captured cleanly from street/entrance angle with deep sharp focus across the entire building structure. Keep all authentic building signage, structure, trees, pavement, and entrance geometry in their exact original places. Render clear crisp natural daylight sky, realistic stone/glass/metal facade textures, and Frame the 16:9 widescreen shot with perfectly plumb vertical edges.`,
  },
  {
    id: 'surrounding_views',
    labelVi: '🌊 View ngoài trời',
    category: 'surrounding_views',
    prompt: `${EXTERIOR_CAMERA_PREFIX} Crisp panoramic outdoor ocean, beach, harbor, bridge, or city skyline view captured with deep edge-to-edge sharpness all the way to the natural horizon. Maintain clear realistic atmosphere and faithful sea/sky colors. STRICTLY keep the pure outdoor scenery — do NOT invent, draw, or overlay any window frame, balcony railing, glass reflection, or curtains over the exterior scene. Frame the 16:9 widescreen shot with a level horizon.`,
  },
];

export const FALLBACK_PROMPT_TEMPLATES: PromptTemplateItem[] =
  SINGLE_FLOW_QUICK_PRESETS.map((p) => {
    const firstSpace = p.labelVi.indexOf(' ');
    const icon = firstSpace > 0 ? p.labelVi.slice(0, firstSpace) : '✨';
    const label = firstSpace > 0 ? p.labelVi.slice(firstSpace + 1) : p.labelVi;
    return {
      id: p.id,
      labelVi: label,
      icon,
      categoryKey: p.category,
      group: 'room_preset',
      defaultPrompt: p.prompt,
      prompt: p.prompt,
      isBuiltIn: true,
      isQuickPreset: true,
      isModified: false,
      updatedAt: 0,
    };
  });

export interface PromptQuickSnippet {
  id: string;
  label: string;
  text: string;
}

export const PROMPT_QUICK_INSERT_SNIPPETS: PromptQuickSnippet[] = [
  {
    id: 'flat_bed',
    label: '+ Phẳng ga giường tuyệt đối (0 nhăn, 0 gợn sóng)',
    text: 'CRITICAL BEDDING RULE: Every bed in the frame—including all bed sheets, fitted sheets, flat sheets, duvet covers, comforters, blankets, bed runners, and pillows/pillowcases—MUST be freshly ironed razor-flat and pulled drum-tight with crisp, tailored 5-star hotel corners, 100% planar and ultra-smooth with ABSOLUTELY ZERO wrinkles, ZERO creases, ZERO ripples, ZERO waves, ZERO surface undulations, ZERO sags, and ZERO wavy shadows anywhere.',
  },
  {
    id: 'minimalist_declutter',
    label: '+ Xóa hoa/tranh/đồ trang trí',
    text: MINIMALIST_DECLUTTER_RULE,
  },
  {
    id: 'iphone_16_9',
    label: '+ Khung ngang 16:9 iPhone 18 Pro Max',
    text: 'Create an authentic, unedited horizontal 16:9 photograph captured on an iPhone 18 Pro Max (24mm main camera, natural optical depth, Smart HDR window balance, straight vertical architectural lines, level horizon, zero CGI look).',
  },
  {
    id: 'warm_3200k',
    label: '+ Đèn vàng nhẹ 3200K',
    text: 'Illuminated by soft 3200K warm ceiling and vanity mirror lighting from existing fixtures only, keeping white porcelain and tile grout crisp without orange cast.',
  },
  {
    id: 'exterior_deep_focus',
    label: '+ Ngoại cảnh lấy nét sâu',
    text: 'Captured with deep edge-to-edge sharpness to the horizon, keeping pure real-world scenery without inventing any window frame, balcony railing, glass reflection, or curtains.',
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
  '16:9': { photoDesc: 'horizontal 16:9 photograph', frameDesc: '16:9 widescreen shot' },
  '4:3': { photoDesc: 'horizontal 4:3 photograph', frameDesc: 'balanced 4:3 horizontal shot' },
  '3:2': { photoDesc: 'horizontal 3:2 photograph', frameDesc: 'classic 3:2 horizontal shot' },
  '1:1': { photoDesc: 'square 1:1 photograph', frameDesc: 'balanced 1:1 square shot' },
  '9:16': { photoDesc: 'vertical 9:16 portrait photograph', frameDesc: '9:16 vertical portrait shot' },
  '3:4': { photoDesc: 'vertical 3:4 portrait photograph', frameDesc: 'balanced 3:4 vertical shot' },
  original: {
    photoDesc: 'authentic photograph preserving the exact original aspect ratio',
    frameDesc: 'well-balanced shot faithful to the original frame proportions',
  },
};

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const PHOTO_PHRASE_RE = new RegExp(
  Object.values(ASPECT_PHRASES)
    .map((p) => escapeRegExp(p.photoDesc))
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
    text = text
      .replace(STANDARD_PRESERVATION_RULE, '')
      .replace(/\s{2,}/g, ' ')
      .trim();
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

  return text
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
}
