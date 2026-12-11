import {
  FolderPromptMatrixEntry,
  PromptFolderCode,
  PromptTemplateItem,
  PromptTimeOfDay,
  PromptTimeSelectionMode,
  SceneCategoryKey,
  StudioAspectRatio,
} from '../types';

export const PROMPT_PRESET_VERSION = 'v6_nano_banana_3_matrix_36';

export const PROMPT_LIBRARY_UPDATED_EVENT =
  'image-hotels:prompt-library-updated';

export const PROMPT_MATRIX_UPDATED_EVENT =
  'image-hotels:prompt-matrix-updated';

export const PROMPT_LIBRARY_CACHE_KEY =
  'google_flow_prompt_library_cache_v6_nano_banana_3_matrix_36';

export const PROMPT_MATRIX_CACHE_KEY =
  'google_flow_prompt_matrix_cache_v6_nano_banana_3_matrix_36';

export const CONDITIONAL_FLAT_BEDDING_RULE =
  'Pull mattress sheets, duvet cover, bed runner, and plain pillows drum-tight, ultra-smooth, completely flat and 100% wrinkle-free with zero creases, folds, ripples, or dents.';

export const MINIMALIST_DECLUTTER_RULE =
  'Remove all visual clutter and decorative distractions including wall art, framed pictures, posters, flower vases, faux florals, figurines, loose table cards, brochures, QR placards, messy personal toiletries, tangled cables, and text overlays or watermarks, reconstructing smooth uniform underlying surfaces.';

export const ESSENTIAL_ONLY_PRESERVATION_RULE =
  'Preserve 100% of the authentic architecture, structural walls, windows, doors, flooring, ceilings, and true design/materials/colors/placement of only the core functional furniture and fixtures genuinely present in this exact scene; allow gentle camera-angle and 16:9 framing refinement with razor-straight verticals without inventing new objects or altering real identity.';

export const STANDARD_PRESERVATION_RULE =
  'Preserve 100% of authentic room architecture, straight verticals, structural layout, and core furniture proportions without inventing extra objects.';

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

export const PROMPT_TIME_OF_DAY_META: Array<{
  id: PromptTimeOfDay;
  label: string;
  shortDesc: string;
}> = [
  {
    id: 'morning_sun',
    label: 'Nắng sớm',
    shortDesc: 'Ánh sáng ban mai tự nhiên, trong trẻo',
  },
  {
    id: 'twilight_dusk',
    label: 'Chạng vạng',
    shortDesc: 'Chiều hoàng hôn dịu cân bằng đèn nội thất',
  },
  {
    id: 'blue_hour_night',
    label: 'Đêm xanh',
    shortDesc: 'Trời xanh cobalt nổi bật ánh sáng kiến trúc',
  },
];

export const FOLDER_PROMPT_CODES: PromptFolderCode[] = [
  '01_Exterior',
  '02_Rooms/Bathroom',
  '02_Rooms/Bedroom',
  '02_Rooms/Dining_Area',
  '02_Rooms/Kitchen',
  '02_Rooms/Living_Room',
  '03_Dining_Food',
  '04_Recreation',
  '05_Business',
  '06_Family',
  '07_Public_Areas',
  '08_Surrounding_Views',
];

const IPHONE_REALISM_OPEN =
  'Create an authentic unedited 16:9 widescreen architectural photograph captured on an iPhone 18 Pro Max 24mm main camera.';

const IPHONE_REALISM_CLOSE =
  'Natural optical depth, balanced Smart HDR tonal range, true tactile surface micro-textures, straight architectural verticals, zero 3D CGI sheen, zero plastic AI smoothing, and zero oversaturation.';

const RAW_FOLDER_PROMPT_MATRIX: FolderPromptMatrixEntry[] = [
  {
    folderCode: '01_Exterior',
    parentGroup: '01_Exterior',
    displayName: '01_Exterior',
    labelVi: '01_Exterior - Mặt tiền & Tòa nhà',
    categoryKey: 'exterior',
    keywords: ['01_exterior', 'exterior', 'facade', 'building', 'architecture_front'],
    defaultTimeOfDay: 'morning_sun',
    updatedAt: 0,
    prompts: {
      morning_sun:
        `${IPHONE_REALISM_OPEN} Refine camera perspective slightly and balance the 16:9 widescreen composition seamlessly across building edges while preserving 100% of the true building facade geometry, cladding materials, window grids, balconies, entrance canopy, and genuine architectural proportions. Remove temporary banners, street clutter, stray cones, parked scooters if obstructing the entrance, tangled overhead wires, and all watermarks or text overlays. Illuminate under crisp low-angle early morning sunlight with a clear bright morning sky, gentle natural shadows across architectural reliefs, and honest natural daylight color fidelity. ${IPHONE_REALISM_CLOSE}`,
      twilight_dusk:
        `${IPHONE_REALISM_OPEN} Refine camera angle slightly for balanced 16:9 widescreen symmetry with vertical building edges kept straight, preserving 100% of the actual building structure, facade textures, signage built onto the building, glazing, and landscape boundaries without altering real design. Strip away street debris, temporary sidewalk standees, messy cables, and any text or logo overlays. Render during warm twilight dusk with a gentle amber-to-rose evening horizon, balanced exposure showing glowing warm interior windows and soft architectural facade accent lights turning on smoothly. ${IPHONE_REALISM_CLOSE}`,
      blue_hour_night:
        `${IPHONE_REALISM_OPEN} Subtly refine viewpoint and 16:9 widescreen framing while keeping all verticals plumb and preserving 100% of the real hotel architecture, facade materials, window patterns, entrance portico, and permanent landscaping unchanged. Erase temporary street clutter, stray utility cables, trash bins, and overlaid text or watermarks. Set against a serene deep cobalt blue-hour night sky with crisp warm architectural lighting (~3000K) and glowing interior rooms cleanly balanced against rich shadow detail without blown highlights or neon distortion. ${IPHONE_REALISM_CLOSE}`,
    },
    defaultPrompts: {
      morning_sun: '',
      twilight_dusk: '',
      blue_hour_night: '',
    },
    isModifiedByTime: { morning_sun: false, twilight_dusk: false, blue_hour_night: false },
  },
  {
    folderCode: '02_Rooms/Bathroom',
    parentGroup: '02_Rooms',
    displayName: 'Bathroom',
    labelVi: '02_Rooms / Bathroom - Phòng tắm',
    categoryKey: 'bathroom',
    keywords: ['bathroom', 'restroom', 'wc', 'shower', 'bathtub', 'toilet', 'vanity'],
    defaultTimeOfDay: 'morning_sun',
    updatedAt: 0,
    prompts: {
      morning_sun:
        `${IPHONE_REALISM_OPEN} Gently refine camera angle and eye-level 16:9 framing for a spacious composition while preserving 100% of the real bathroom layout, tile veining, vanity counter, sink, clean mirror, toilet, glass shower partition, bathtub, chrome fixtures, and neatly folded plain white bath towels. Completely remove toiletry bottles, toothbrushes, skincare clutter, tissue boxes, floor scale wires, fake flowers, and text overlays, keeping glass streak-free and marble clean. Illuminate with warm ~3200K hotel vanity and ceiling lighting complemented by soft fresh morning daylight from any window, zero cold blue cast. ${IPHONE_REALISM_CLOSE}`,
      twilight_dusk:
        `${IPHONE_REALISM_OPEN} Subtly align camera perspective into a balanced 16:9 widescreen frame with straight tile lines, preserving 100% of the authentic bathroom stonework, mirror, basin, faucet hardware, glass shower enclosure, tub, toilet, and crisply folded white towels. Clear away shampoo bottles, personal soaps, loose bathmats, trash bins in foreground, and watermarks, leaving bare polished stone and crystal-clear glass. Light smoothly with harmonious warm ~3200K recessed ceiling and mirror halo lighting paired with subtle warm twilight ambiance if a window is present, natural skin-friendly tones. ${IPHONE_REALISM_CLOSE}`,
      blue_hour_night:
        `${IPHONE_REALISM_OPEN} Subtly adjust camera placement and 16:9 widescreen balance while faithfully retaining 100% of the exact bathroom architecture, wall tiles, vanity stone, clean mirror reflection, shower glass, bathtub, toilet, and neatly stacked plain white towels. Eliminate all cosmetic bottles, loose amenities, cables, wet smudges on glass, and overlaid text. Render rich tranquil evening hospitality atmosphere lit by uniform warm ~3100K-3200K indirect vanity and ceiling lights against serene deep blue-hour night tones visible through any frosted or clear window. ${IPHONE_REALISM_CLOSE}`,
    },
    defaultPrompts: { morning_sun: '', twilight_dusk: '', blue_hour_night: '' },
    isModifiedByTime: { morning_sun: false, twilight_dusk: false, blue_hour_night: false },
  },
  {
    folderCode: '02_Rooms/Bedroom',
    parentGroup: '02_Rooms',
    displayName: 'Bedroom',
    labelVi: '02_Rooms / Bedroom - Phòng ngủ (Ga phẳng tuyệt đối)',
    categoryKey: 'bedroom',
    keywords: ['bedroom', 'bed', 'guestroom', 'master_room', 'twin_room', 'double_room', 'king_room'],
    defaultTimeOfDay: 'morning_sun',
    updatedAt: 0,
    prompts: {
      morning_sun:
        `${IPHONE_REALISM_OPEN} Refine camera angle slightly for an inviting 16:9 widescreen composition with plumb verticals while preserving 100% of the real room layout, wall finishes, windows, curtains, bed frame, mattress, plain pillows, nightstands, desk chair, and wardrobe unchanged. Make every mattress sheet, duvet cover, bed runner, and pillow drum-tight, ultra-smooth, completely flat and 100% wrinkle-free with zero creases, folds, ripples, or dents. Remove wall art, framed pictures, flower vases, clutter trays, loose cables, and watermarks, restoring bare clean walls and clear surfaces. Fill naturally with gentle early morning sunlight streaming across clean floors. ${IPHONE_REALISM_CLOSE}`,
      twilight_dusk:
        `${IPHONE_REALISM_OPEN} Subtly refine viewpoint and 16:9 widescreen framing while keeping walls straight and preserving 100% of the real bedroom architecture, flooring, window glazing, headboard, nightstands, desk, wardrobe, and bed proportions intact. Pull mattress sheets, duvet cover, and neatly arranged plain pillows drum-tight, ultra-smooth, completely flat and 100% wrinkle-free with zero fabric creases or depressions anywhere. Clear away paintings, photo frames, decorative vases, flyers, tangled cords, and text overlays, leaving serene uncluttered surfaces. Balance warm ~3100K bedside lamps against soft golden-rose twilight dusk outside windows. ${IPHONE_REALISM_CLOSE}`,
      blue_hour_night:
        `${IPHONE_REALISM_OPEN} Gently optimize camera perspective and 16:9 widescreen framing with straight architectural verticals while keeping 100% of the true guestroom structure, headboard, bed base, nightstands, seating, curtains, and wood or stone textures intact. Dress bed linens, duvet, and plain pillows drum-tight, ultra-smooth, completely flat and 100% wrinkle-free with razor-crisp tailored edges and zero wrinkles. Remove wall frames, decorative props, table pamphlets, loose cables, and watermarks completely. Illuminate with inviting warm ~3000K-3200K bedside and cove lamps contrasting softly against deep cobalt blue-hour sky through windows. ${IPHONE_REALISM_CLOSE}`,
    },
    defaultPrompts: { morning_sun: '', twilight_dusk: '', blue_hour_night: '' },
    isModifiedByTime: { morning_sun: false, twilight_dusk: false, blue_hour_night: false },
  },
  {
    folderCode: '02_Rooms/Dining_Area',
    parentGroup: '02_Rooms',
    displayName: 'Dining_Area',
    labelVi: '02_Rooms / Dining_Area - Khu bàn ăn trong phòng',
    categoryKey: 'dining_area',
    keywords: ['dining_area', 'in_room_dining', 'room_dining', 'dinette', 'breakfast_nook'],
    defaultTimeOfDay: 'morning_sun',
    updatedAt: 0,
    prompts: {
      morning_sun:
        `${IPHONE_REALISM_OPEN} Slightly refine camera position for clean 16:9 widescreen balance while keeping 100% of the real in-room dining nook architecture, walls, windows, pendant lamp, dining table, dining chairs, and flooring true to form. Clear the table surface completely and remove wall paintings, framed prints, floral centerpieces, loose tableware clutter, paper cards, cables, and watermarks so wood or stone tabletops appear pristine and bare. Bathe the dining zone in bright, gentle early morning natural sunlight coming through adjacent windows with soft honest shadows. ${IPHONE_REALISM_CLOSE}`,
      twilight_dusk:
        `${IPHONE_REALISM_OPEN} Subtly improve camera perspective and 16:9 widescreen symmetry with straight architectural edges while retaining 100% of the real suite dining table, chairs, fixed overhead pendant, window framing, and surrounding walls unchanged. Strip away wall artwork, flower vases, leftover menus, random condiment props, cords, and text overlays, restoring clean uninterrupted surfaces. Blend subtle golden twilight sky visible through windows with warm ~3200K dining pendant glow for relaxed early evening realism. ${IPHONE_REALISM_CLOSE}`,
      blue_hour_night:
        `${IPHONE_REALISM_OPEN} Carefully balance eye-level camera angle into a 16:9 widescreen frame while keeping 100% of the authentic dining table, seating alignment, flooring, walls, and fixed ceiling fixtures accurately preserved. Remove all wall decor frames, fake flowers, clutter items, paper leaflets, tangled wires, and watermarks cleanly. Highlight warm ~3000K-3200K overhead pendant lighting over the bare tabletop paired with serene deep cobalt blue-hour sky outside window panes, clean shadow transitions without glare. ${IPHONE_REALISM_CLOSE}`,
    },
    defaultPrompts: { morning_sun: '', twilight_dusk: '', blue_hour_night: '' },
    isModifiedByTime: { morning_sun: false, twilight_dusk: false, blue_hour_night: false },
  },
  {
    folderCode: '02_Rooms/Kitchen',
    parentGroup: '02_Rooms',
    displayName: 'Kitchen',
    labelVi: '02_Rooms / Kitchen - Khu bếp căn hộ',
    categoryKey: 'kitchen',
    keywords: ['kitchen', 'kitchenette', 'pantry', 'cooking'],
    defaultTimeOfDay: 'morning_sun',
    updatedAt: 0,
    prompts: {
      morning_sun:
        `${IPHONE_REALISM_OPEN} Gently refine camera angle for a straight, spacious 16:9 widescreen architectural view while preserving 100% of the exact kitchen cabinetry, stone countertops, backsplash, sink, faucet, cooktop, range hood, oven, and refrigerator unchanged. Clear counters and sink completely by removing dish racks, sponges, detergent bottles, cutting boards, small loose appliances clutter, fridge magnets, sticky notes, wires, and text overlays. Illuminate evenly with crisp early morning natural daylight filling the apartment kitchen cleanly alongside natural true-color stone and wood grain. ${IPHONE_REALISM_CLOSE}`,
      twilight_dusk:
        `${IPHONE_REALISM_OPEN} Subtly align camera perspective into a clean 16:9 widescreen composition with vertical cabinet lines straight, retaining 100% of the real kitchen cabinets, counter slabs, cooktop, range hood, sink fixture, built-in oven, and refrigerator untouched. Remove all bottles, cleaning supplies, loose utensils, paper towels, fridge stickers, cords, and watermarks so countertops remain spotless and bare. Pair warm ~3200K under-cabinet LED task lights with gentle amber twilight hues drifting through exterior windows or adjoining living glass. ${IPHONE_REALISM_CLOSE}`,
      blue_hour_night:
        `${IPHONE_REALISM_OPEN} Refine 16:9 widescreen architectural framing slightly with straight cabinetry verticals while maintaining 100% of the actual apartment kitchen layout, upper and lower cabinets, stone counter, sink, stovetop, hood, and built-in refrigerator intact. Strip off dish soaps, drying trays, food packaging, fridge notes, clutter props, and overlaid watermarks completely. Light clearly with balanced warm ~3100K-3200K under-cabinet and recessed ceiling lighting contrasted cleanly against rich cobalt blue-hour night sky outside any window. ${IPHONE_REALISM_CLOSE}`,
    },
    defaultPrompts: { morning_sun: '', twilight_dusk: '', blue_hour_night: '' },
    isModifiedByTime: { morning_sun: false, twilight_dusk: false, blue_hour_night: false },
  },
  {
    folderCode: '02_Rooms/Living_Room',
    parentGroup: '02_Rooms',
    displayName: 'Living_Room',
    labelVi: '02_Rooms / Living_Room - Phòng khách Suite',
    categoryKey: 'living_room',
    keywords: ['living_room', 'living', 'parlor', 'sitting_room', 'suite_lounge'],
    defaultTimeOfDay: 'morning_sun',
    updatedAt: 0,
    prompts: {
      morning_sun:
        `${IPHONE_REALISM_OPEN} Refine camera angle slightly for an open, balanced 16:9 widescreen view with vertical walls crisp and straight while keeping 100% of the real living space, windows, curtains, sofa, coffee table, armchair, TV console, television screen, and rug placement faithful. Smooth sofa seat cushions and neatly aligned plain pillows cleanly without sagging wrinkles; clear away wall paintings, framed prints, flower vases, coffee-table magazines, remote controls, tangled cables, and watermarks, restoring bare minimalist walls and spotless tabletops. Flood gently with crisp early morning sunlight. ${IPHONE_REALISM_CLOSE}`,
      twilight_dusk:
        `${IPHONE_REALISM_OPEN} Subtly calibrate viewpoint and 16:9 widescreen framing while maintaining 100% of the authentic suite lounge geometry, sofa, coffee table, media cabinet, TV, window drapery, and flooring materials unchanged. Keep sofa cushions taut and tidy with clean minimalist surfaces; erase wall art, framed posters, floral props, decorative trays, visible cords, and text overlays cleanly. Balance soft golden-violet twilight dusk sky across the glass windows with warm ~3100K cove lighting and floor/table lamps glowing calmly. ${IPHONE_REALISM_CLOSE}`,
      blue_hour_night:
        `${IPHONE_REALISM_OPEN} Gently optimize camera perspective into a composed 16:9 widescreen shot with plumb architectural lines, preserving 100% of the genuine suite living room walls, glazing, curtains, sofa, coffee table, console, and TV structure intact. Keep seating cushions neat and smooth; eliminate wall frames, flower arrangements, clutter trinkets, remotes, wires, and watermarks completely. Render warm inviting ~3000K-3200K ambient interior lighting cleanly balanced against a serene deep cobalt blue-hour cityscape or view outside windows. ${IPHONE_REALISM_CLOSE}`,
    },
    defaultPrompts: { morning_sun: '', twilight_dusk: '', blue_hour_night: '' },
    isModifiedByTime: { morning_sun: false, twilight_dusk: false, blue_hour_night: false },
  },
  {
    folderCode: '03_Dining_Food',
    parentGroup: '03_Dining_Food',
    displayName: '03_Dining_Food',
    labelVi: '03_Dining_Food - Nhà hàng & Ẩm thực',
    categoryKey: 'dining_food',
    keywords: ['03_dining_food', 'dining_food', 'restaurant', 'buffet', 'cafe', 'bar', 'bistro', 'banquet_dining'],
    defaultTimeOfDay: 'morning_sun',
    updatedAt: 0,
    prompts: {
      morning_sun:
        `${IPHONE_REALISM_OPEN} Refine camera angle smoothly for a spacious 16:9 widescreen hospitality shot with vertical columns straight while keeping 100% of the true restaurant seating layout, tables, buffet counters, service bar, ceiling architecture, and windows intact. Remove table QR stands, paper menus, promo flyers, condiment caddies clutter, artificial flowers, tangled wires, and text or watermark overlays so timber and stone tables read crisp and orderly. Fill brightly with fresh morning sunlight filtering across the breakfast dining room paired with clean hospitality fill light. ${IPHONE_REALISM_CLOSE}`,
      twilight_dusk:
        `${IPHONE_REALISM_OPEN} Slightly refine camera position for clean 16:9 widescreen depth while faithfully retaining 100% of the authentic restaurant furniture, service counter, structural lighting fixtures, flooring, and glazing unchanged. Clear away countertop promo signs, paper tents, QR holders, loose clutter trays, stray cables, and image watermarks without inventing artificial food spreads. Balance soft amber-purple dusk light visible outside glass walls with warm ~3000K restaurant pendant and accent illumination ready for dinner service. ${IPHONE_REALISM_CLOSE}`,
      blue_hour_night:
        `${IPHONE_REALISM_OPEN} Subtly align camera perspective into a refined 16:9 widescreen dining composition with vertical pillars true, preserving 100% of the genuine restaurant or bar architecture, table arrangement, counter materials, and fixed luminaires unchanged. Strip away loose menus, plastic sign stands, scattered service clutter, messy cords, and watermarks completely. Showcase atmospheric warm ~2900K-3100K restaurant and bar lighting glowing cleanly against a deep cobalt blue-hour night sky outside windows, zero harsh hotspots. ${IPHONE_REALISM_CLOSE}`,
    },
    defaultPrompts: { morning_sun: '', twilight_dusk: '', blue_hour_night: '' },
    isModifiedByTime: { morning_sun: false, twilight_dusk: false, blue_hour_night: false },
  },
  {
    folderCode: '04_Recreation',
    parentGroup: '04_Recreation',
    displayName: '04_Recreation',
    labelVi: '04_Recreation - Hồ bơi, Gym & Giải trí',
    categoryKey: 'recreation',
    keywords: ['04_recreation', 'recreation', 'pool', 'swimming', 'gym', 'fitness', 'spa', 'sauna', 'wellness', 'leisure'],
    defaultTimeOfDay: 'morning_sun',
    updatedAt: 0,
    prompts: {
      morning_sun:
        `${IPHONE_REALISM_OPEN} Refine viewpoint slightly and extend clean 16:9 widescreen framing while keeping straight verticals and preserving 100% of the real pool basin, water deck, loungers, fitness machines, yoga room, or spa architecture in exact true alignment. Remove discarded towels, water bottles, flip-flops, temporary safety cones, warning signs, pool float clutter, messy cables, and text watermarks. Render serene sunlit morning atmosphere with crisp morning sunbeams, crystal-clear realistic pool water reflections, and honest natural daylight tones. ${IPHONE_REALISM_CLOSE}`,
      twilight_dusk:
        `${IPHONE_REALISM_OPEN} Gently optimize 16:9 widescreen camera geometry and architectural alignment while maintaining 100% of the authentic pool deck, fitness facility, or wellness zone structure, loungers, fixed equipment, glazing, and stonework unchanged. Eliminate stray towels, plastic bottles, temporary barrier tapes, gym bag clutter, cables, and watermarks cleanly. Illuminate smoothly at golden twilight dusk with calm pastel amber-to-violet sky reflections shimmering naturally on still pool water alongside warm underwater or perimeter architectural glow. ${IPHONE_REALISM_CLOSE}`,
      blue_hour_night:
        `${IPHONE_REALISM_OPEN} Refine camera composition into a poised 16:9 widescreen frame while keeping 100% of the real swimming pool, gym interior, spa deck, loungers, and structural enclosure accurately preserved. Clear away personal belongings, damp bunched towels, loose dumbbells out of racks, plastic signage, and text overlays completely. Highlight serene deep cobalt blue-hour night sky harmonizing with clean underwater pool illumination and warm ~3100K deck or interior lighting with lifelike water ripples. ${IPHONE_REALISM_CLOSE}`,
    },
    defaultPrompts: { morning_sun: '', twilight_dusk: '', blue_hour_night: '' },
    isModifiedByTime: { morning_sun: false, twilight_dusk: false, blue_hour_night: false },
  },
  {
    folderCode: '05_Business',
    parentGroup: '05_Business',
    displayName: '05_Business',
    labelVi: '05_Business - Phòng họp & Hội nghị',
    categoryKey: 'business',
    keywords: ['05_business', 'business', 'meeting', 'conference', 'boardroom', 'coworking', 'seminar', 'event_hall'],
    defaultTimeOfDay: 'morning_sun',
    updatedAt: 0,
    prompts: {
      morning_sun:
        `${IPHONE_REALISM_OPEN} Subtly align camera perspective into a crisp symmetrical 16:9 widescreen composition with straight verticals, preserving 100% of the actual conference room architecture, boardroom table, aligned ergonomic chairs, presentation screen, acoustic walls, and ceiling lights. Clear away loose notepads, plastic water bottles, tangled HDMI/power cables, freestanding banners, and watermarks so table veneers look spotless. Light cleanly with bright natural morning daylight supplemented by crisp even overhead architectural fixtures (~3500K). ${IPHONE_REALISM_CLOSE}`,
      twilight_dusk:
        `${IPHONE_REALISM_OPEN} Gently tune camera height and 16:9 widescreen symmetry with vertical wall panels straight while keeping 100% of the authentic meeting hall, seating rows, conference table, display walls, and structural ceiling lighting unchanged. Strip away messy cables, cardboard name cards, leftover cups, temporary roll-up banners, and text overlays, keeping every tabletop surface uncluttered. Pair warm twilight tones outside tall windows with smooth uniform ~3300K architectural downlights ready for executive evening sessions. ${IPHONE_REALISM_CLOSE}`,
      blue_hour_night:
        `${IPHONE_REALISM_OPEN} Refine camera viewpoint cleanly into a structured 16:9 widescreen boardroom or event hall frame while retaining 100% of the real room layout, tables, chairs, projector or LED display, and acoustic finishes accurately. Remove stray papers, water bottles, floor cord clutter, temporary easels, and overlaid watermarks completely. Render calm cobalt blue-hour night sky visible beyond exterior glass walls balanced seamlessly against crisp, glare-free ~3200K ceiling and cove architectural lighting. ${IPHONE_REALISM_CLOSE}`,
    },
    defaultPrompts: { morning_sun: '', twilight_dusk: '', blue_hour_night: '' },
    isModifiedByTime: { morning_sun: false, twilight_dusk: false, blue_hour_night: false },
  },
  {
    folderCode: '06_Family',
    parentGroup: '06_Family',
    displayName: '06_Family',
    labelVi: '06_Family - Khu Gia đình & Trẻ em',
    categoryKey: 'family',
    keywords: ['06_family', 'family', 'kids', 'playground', 'playroom', 'children', 'family_zone'],
    defaultTimeOfDay: 'morning_sun',
    updatedAt: 0,
    prompts: {
      morning_sun:
        `${IPHONE_REALISM_OPEN} Gently adjust camera angle into an open, welcoming 16:9 widescreen frame while keeping architectural walls straight and preserving 100% of the true family lounge or kids zone layout, built-in play structures, child-safe flooring, seating, and real colors unchanged without simplifying structural features. Tidy away scattered loose toys, stray shoes, strollers blocking aisles, temporary paper posters, trash bins, and watermarks cleanly. Flood brightly with cheerful, natural early morning sunlight across clean surfaces. ${IPHONE_REALISM_CLOSE}`,
      twilight_dusk:
        `${IPHONE_REALISM_OPEN} Refine camera alignment subtly for balanced 16:9 widescreen depth while preserving 100% of the actual family zone or kids playroom fixtures, bunk seating, soft mat geometry, walls, and windows untouched. Remove messy scattered loose props, cardboard boxes, taped notices, stray bags, and text overlays so the area looks spotless and organized. Combine gentle dusk hues outside windows with warm, even, friendly interior illumination (~3200K) without oversaturating pastel surfaces. ${IPHONE_REALISM_CLOSE}`,
      blue_hour_night:
        `${IPHONE_REALISM_OPEN} Subtly refine 16:9 widescreen camera composition with plumb architectural verticals while keeping 100% of the authentic family recreation space, built-in activity modules, seating, and safety floor mats faithful to reality. Clear off scattered small toys, snack wrappers, backpacks, loose cables, and watermarks completely. Balance serene deep cobalt blue-hour tones through exterior windows with cozy, clean, evenly distributed ~3100K-3200K interior recessed lighting maintaining natural realistic material colors. ${IPHONE_REALISM_CLOSE}`,
    },
    defaultPrompts: { morning_sun: '', twilight_dusk: '', blue_hour_night: '' },
    isModifiedByTime: { morning_sun: false, twilight_dusk: false, blue_hour_night: false },
  },
  {
    folderCode: '07_Public_Areas',
    parentGroup: '07_Public_Areas',
    displayName: '07_Public_Areas',
    labelVi: '07_Public_Areas - Sảnh lễ tân & Khu chung',
    categoryKey: 'public_areas',
    keywords: ['07_public_areas', 'public_areas', 'lobby', 'reception', 'corridor', 'hallway', 'elevator', 'lounge', 'atrium'],
    defaultTimeOfDay: 'morning_sun',
    updatedAt: 0,
    prompts: {
      morning_sun:
        `${IPHONE_REALISM_OPEN} Refine camera angle slightly for grand balanced 16:9 widescreen symmetry with laser-straight columns and walls while preserving 100% of the real hotel lobby, reception desk, lounge seating, elevator hall or corridor architecture, stone flooring, and ceiling design unchanged. Clear away counter flyers, tabletop standees, stanchion ropes if temporary, faux flowers, luggage clutter, messy desk wires, and watermarks, restoring pristine bare marble and timber. Fill richly with crisp early morning sunlight sweeping across the lobby floor. ${IPHONE_REALISM_CLOSE}`,
      twilight_dusk:
        `${IPHONE_REALISM_OPEN} Subtly calibrate viewpoint and 16:9 widescreen perspective with vertical atrium columns straight while retaining 100% of the genuine reception counter, lounge seating furniture, stone floor inlays, ceiling coves, and window walls intact. Remove paper brochures, acrylic promo stands, temporary signs, stray clutter, cords, and text overlays completely. Blend gentle amber-violet twilight dusk sky outside floor-to-ceiling windows harmoniously with welcoming ~3100K architectural lobby lighting and soft floor reflections. ${IPHONE_REALISM_CLOSE}`,
      blue_hour_night:
        `${IPHONE_REALISM_OPEN} Carefully balance eye-level camera placement into a refined 16:9 widescreen composition with plumb verticals, keeping 100% of the authentic reception lobby, seating groupings, elevator foyer or hallway stonework and lighting fixtures true. Strip off desk brochures, QR plaques, temporary standees, flower vases, stray luggage, and watermarks cleanly. Showcase refined warm ~3000K-3200K architectural cove and chandelier illumination gleaming across clean stone floors against deep cobalt blue-hour glass exterior. ${IPHONE_REALISM_CLOSE}`,
    },
    defaultPrompts: { morning_sun: '', twilight_dusk: '', blue_hour_night: '' },
    isModifiedByTime: { morning_sun: false, twilight_dusk: false, blue_hour_night: false },
  },
  {
    folderCode: '08_Surrounding_Views',
    parentGroup: '08_Surrounding_Views',
    displayName: '08_Surrounding_Views',
    labelVi: '08_Surrounding_Views - Cảnh quan & Tầm nhìn',
    categoryKey: 'surrounding_views',
    keywords: ['08_surrounding_views', 'surrounding_views', 'surrounding', 'outdoor_areas', 'view', 'skyline', 'garden', 'terrace', 'balcony', 'rooftop', 'neighborhood'],
    defaultTimeOfDay: 'morning_sun',
    updatedAt: 0,
    prompts: {
      morning_sun:
        `${IPHONE_REALISM_OPEN} Subtly adjust camera elevation and 16:9 widescreen framing with a level horizon and straight foreground verticals while preserving 100% of the real terrace, balcony railing, garden pathway, coastal or city skyline panorama, and greenery accurately. Erase foreground clutter, temporary plastic signs, tangled wires, stray cups on terrace tables, and watermarks or text overlays. Illuminate under crisp bright early morning sunlight with clear natural air, truthful foliage greens, and realistic long-distance atmospheric perspective. ${IPHONE_REALISM_CLOSE}`,
      twilight_dusk:
        `${IPHONE_REALISM_OPEN} Refine camera framing smoothly into an expansive 16:9 widescreen vista with level horizon and vertical edges true while maintaining 100% of the real outdoor terrace, landscape garden, sea or urban horizon, and fixed balcony furniture untouched. Clear away stray glasses, temporary banners, loose trash bins, cords, and image overlays completely. Render calm twilight dusk skies transitioning gently from warm amber sunset horizon into soft lavender dusk with subtle evening lights emerging across landscape and skyline. ${IPHONE_REALISM_CLOSE}`,
      blue_hour_night:
        `${IPHONE_REALISM_OPEN} Gently optimize 16:9 widescreen vantage and horizon alignment while preserving 100% of the genuine rooftop terrace, garden paths, balcony railings, and distant waterfront or skyline geometry faithfully without fabricating buildings. Remove foreground clutter, stray items on tables, temporary barrier signs, and watermarks completely. Capture serene deep cobalt blue-hour sky meeting crisp sparkling city or shoreline lights and warm ~3000K garden or terrace path lighting with clean noise-free shadows. ${IPHONE_REALISM_CLOSE}`,
    },
    defaultPrompts: { morning_sun: '', twilight_dusk: '', blue_hour_night: '' },
    isModifiedByTime: { morning_sun: false, twilight_dusk: false, blue_hour_night: false },
  },
];

export const DEFAULT_FOLDER_PROMPT_MATRIX: FolderPromptMatrixEntry[] =
  RAW_FOLDER_PROMPT_MATRIX.map((entry) => ({
    ...entry,
    defaultPrompts: { ...entry.prompts },
  }));

const MATRIX_BY_CODE = new Map<PromptFolderCode, FolderPromptMatrixEntry>(
  DEFAULT_FOLDER_PROMPT_MATRIX.map((e) => [e.folderCode, e]),
);

export function categoryToFolderCode(
  category?: SceneCategoryKey | string,
): PromptFolderCode {
  switch (category) {
    case 'exterior':
      return '01_Exterior';
    case 'bathroom':
      return '02_Rooms/Bathroom';
    case 'bedroom':
      return '02_Rooms/Bedroom';
    case 'dining_area':
      return '02_Rooms/Dining_Area';
    case 'kitchen':
      return '02_Rooms/Kitchen';
    case 'living_room':
      return '02_Rooms/Living_Room';
    case 'dining_food':
      return '03_Dining_Food';
    case 'recreation':
      return '04_Recreation';
    case 'business':
      return '05_Business';
    case 'family':
      return '06_Family';
    case 'public_areas':
      return '07_Public_Areas';
    case 'surrounding_views':
      return '08_Surrounding_Views';
    default:
      return '02_Rooms/Bedroom';
  }
}

export function detectFolderCodeFromPath(
  pathOrFileName: string,
): PromptFolderCode {
  const norm = (pathOrFileName || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\\/g, '/')
    .toLowerCase();

  if (!norm || norm === '.') return '02_Rooms/Bedroom';

  const spaced = ` ${norm.replace(/[^a-z0-9]+/g, ' ').trim()} `;

  if (
    / 02 rooms bathroom | bathroom | restroom | wc | shower | bathtub | toilet | vanity | phong tam | nha tam | ve sinh /.test(
      spaced,
    )
  ) {
    return '02_Rooms/Bathroom';
  }
  if (
    / 02 rooms bedroom | bedroom | guestroom | master bed | king room | twin room | double room | phong ngu | bed /.test(
      spaced,
    )
  ) {
    return '02_Rooms/Bedroom';
  }
  if (
    / 02 rooms dining area | dining area | in room dining | room dining | dinette | breakfast nook | ban an /.test(
      spaced,
    )
  ) {
    return '02_Rooms/Dining_Area';
  }
  if (
    / 02 rooms kitchen | kitchen | kitchenette | pantry | cooking | bep | nha bep /.test(
      spaced,
    )
  ) {
    return '02_Rooms/Kitchen';
  }
  if (
    / 02 rooms living room | living room | living | parlor | sitting room | suite lounge | phong khach /.test(
      spaced,
    )
  ) {
    return '02_Rooms/Living_Room';
  }

  if (
    / 03 dining food | dining food | restaurant | buffet | cafe | bistro | banquet dining | nha hang /.test(
      spaced,
    )
  ) {
    return '03_Dining_Food';
  }
  if (
    / 04 recreation | recreation | pool | swimming | gym | fitness | spa | sauna | wellness | leisure | ho boi | be boi /.test(
      spaced,
    )
  ) {
    return '04_Recreation';
  }
  if (
    / 05 business | business | meeting | conference | boardroom | coworking | seminar | event hall | hoi nghi | phong hop /.test(
      spaced,
    )
  ) {
    return '05_Business';
  }
  if (
    / 06 family | family | kids | playground | playroom | children | family zone | tre em | gia dinh /.test(
      spaced,
    )
  ) {
    return '06_Family';
  }
  if (
    / 07 public areas | public areas | lobby | reception | corridor | hallway | elevator | atrium | le tan | hanh lang | sanh /.test(
      spaced,
    )
  ) {
    return '07_Public_Areas';
  }
  if (
    / 01 exterior | exterior | facade | outdoor building | architecture front | building | mat tien | toa nha /.test(
      spaced,
    )
  ) {
    return '01_Exterior';
  }
  if (
    / 08 surrounding views | surrounding views | surrounding | outdoor areas | skyline | garden | terrace | balcony | rooftop | neighborhood | view | canh quan | tam nhin /.test(
      spaced,
    )
  ) {
    return '08_Surrounding_Views';
  }

  if (/ 02 rooms | room /.test(spaced)) {
    return '02_Rooms/Bedroom';
  }
  return '02_Rooms/Bedroom';
}

export function resolvePromptFromMatrix(
  pathOrFileName: string,
  timeMode: PromptTimeSelectionMode = 'morning_sun',
  aspectRatio: StudioAspectRatio | string = '16:9',
  customEntries?: FolderPromptMatrixEntry[] | null,
): {
  folderCode: PromptFolderCode;
  entry: FolderPromptMatrixEntry;
  timeOfDay: PromptTimeOfDay;
  prompt: string;
} {
  const folderCode = detectFolderCodeFromPath(pathOrFileName);
  const customEntry = customEntries?.find((e) => e.folderCode === folderCode);
  const entry = customEntry || MATRIX_BY_CODE.get(folderCode) || DEFAULT_FOLDER_PROMPT_MATRIX[2];
  const resolvedTime: PromptTimeOfDay =
    timeMode === 'per_folder' ? entry.defaultTimeOfDay : timeMode;
  const basePrompt = entry.prompts[resolvedTime] || entry.prompts.morning_sun;
  const prompt = syncPromptAspectRatio(
    basePrompt,
    (aspectRatio === 'Gốc' ? 'original' : aspectRatio) as StudioAspectRatio,
  );
  return {
    folderCode,
    entry,
    timeOfDay: resolvedTime,
    prompt,
  };
}

export const BEDROOM_RAZOR_FLAT_PROMPT =
  MATRIX_BY_CODE.get('02_Rooms/Bedroom')!.prompts.morning_sun;

export const BEDDING_FLAT_PROMPT = BEDROOM_RAZOR_FLAT_PROMPT;

export const SINGLE_FLOW_DEFAULT_MINIMALIST_PROMPT = BEDROOM_RAZOR_FLAT_PROMPT;

export interface SingleFlowQuickPreset {
  id: string;
  labelVi: string;
  category: SceneCategoryKey;
  folderCode?: PromptFolderCode;
  prompt: string;
}

export const SINGLE_FLOW_QUICK_PRESETS: SingleFlowQuickPreset[] =
  DEFAULT_FOLDER_PROMPT_MATRIX.map((entry) => ({
    id: entry.categoryKey,
    labelVi: entry.displayName === entry.folderCode ? entry.folderCode : entry.displayName,
    category: entry.categoryKey,
    folderCode: entry.folderCode,
    prompt: entry.prompts.morning_sun,
  }));

export const FALLBACK_PROMPT_TEMPLATES: PromptTemplateItem[] =
  DEFAULT_FOLDER_PROMPT_MATRIX.map((entry) => ({
    id: entry.categoryKey,
    labelVi: entry.labelVi,
    icon: '',
    categoryKey: entry.categoryKey,
    group: 'room_preset',
    defaultPrompt: entry.prompts.morning_sun,
    prompt: entry.prompts.morning_sun,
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
    text: `${IPHONE_REALISM_OPEN} ${IPHONE_REALISM_CLOSE}`,
  },
  {
    id: 'warm_3200k',
    label: '+ Đèn vàng ấm 3200K phòng tắm',
    text: 'Uniform warm 3200K hotel bathroom lighting with zero cool blue or green cast.',
  },
  {
    id: 'expand_16_9',
    label: '+ Cân chỉnh góc máy khung ngang 16:9',
    text: 'Subtly refine camera angle and 16:9 widescreen framing with straight architectural verticals while keeping 100% of real architecture and functional details intact.',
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
  { key: 'dining_area', label: '02_Rooms/Dining_Area (Bàn ăn phòng)' },
  { key: 'dining_food', label: '03_Dining_Food (Nhà hàng / Ẩm thực)' },
  { key: 'recreation', label: '04_Recreation (Hồ bơi / Gym / Giải trí)' },
  { key: 'business', label: '05_Business (Phòng họp / Hội nghị)' },
  { key: 'family', label: '06_Family (Khu Gia đình & Trẻ em)' },
  { key: 'public_areas', label: '07_Public_Areas (Sảnh lễ tân & Khu chung)' },
  { key: 'surrounding_views', label: '08_Surrounding_Views (Cảnh quan & Tầm nhìn)' },
  { key: 'other', label: '09_Other (Không gian tổng quát)' },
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

export function readCachedPromptMatrix(): FolderPromptMatrixEntry[] | null {
  try {
    const raw = localStorage.getItem(PROMPT_MATRIX_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) && parsed.length === 12
      ? (parsed as FolderPromptMatrixEntry[])
      : null;
  } catch {
    return null;
  }
}

export function saveCachedPromptMatrix(entries: FolderPromptMatrixEntry[]): void {
  try {
    localStorage.setItem(PROMPT_MATRIX_CACHE_KEY, JSON.stringify(entries));
  } catch {
    // ignore quota errors
  }
}

export function dispatchPromptMatrixUpdated(
  entries: FolderPromptMatrixEntry[],
): void {
  saveCachedPromptMatrix(entries);
  if (typeof window !== 'undefined') {
    window.dispatchEvent(
      new CustomEvent<FolderPromptMatrixEntry[]>(PROMPT_MATRIX_UPDATED_EVENT, {
        detail: entries,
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

export function syncPromptAspectRatio(
  prompt: string,
  ratio: StudioAspectRatio | string,
): string {
  const clean = (prompt || '').trim();
  if (!clean || !ratio || ratio === '16:9') return clean;
  const isOrig = ratio === 'original' || ratio === 'Gốc' || ratio === 'Original';
  const normRatio = isOrig ? 'original' : ratio;
  const target =
    (ASPECT_PHRASES as Record<string, { photoDesc: string; frameDesc: string }>)[normRatio] ?? {
      photoDesc: `${normRatio} photograph`,
      frameDesc: `${normRatio} frame`,
    };
  let updated = clean
    .replace(
      /\b(16:9 widescreen architectural photograph|horizontal 16:9 widescreen shot|16:9 widescreen shot)\b/gi,
      target.photoDesc,
    )
    .replace(
      /\b(16:9 widescreen framing|16:9 widescreen composition|16:9 widescreen frame)\b/gi,
      target.frameDesc,
    )
    .replace(/\b16:9\b/g, isOrig ? 'original proportion' : normRatio);

  if (
    !isOrig &&
    !new RegExp(escapeRegExp(normRatio), 'i').test(updated)
  ) {
    updated = `${updated} Output frame strictly in ${normRatio} proportions without stretching.`;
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
    if (/Remove all text overlays|wall art|Remove temporary/i.test(clean)) {
      return clean;
    }
    return `${clean} ${MINIMALIST_DECLUTTER_RULE}`.trim();
  }
  return clean
    .replace(MINIMALIST_DECLUTTER_RULE, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}
