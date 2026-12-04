export type FlowCanonicalModelId =
  | 'nano_banana_pro'
  | 'nano_banana_2_lite'
  | 'nano_banana_2_1'
  | 'imagen_4'
  | 'unknown';

export interface FlowAspectRatioMeta {
  labelVi: string;
  secondaryKeywords: string[];
}

export const ASPECT_RATIO_META: Record<string, FlowAspectRatioMeta> = {
  Gốc: {
    labelVi: 'Gốc',
    secondaryKeywords: ['gốc', 'original'],
  },
  '8:1': {
    labelVi: '8:1 Biểu ngữ rộng',
    secondaryKeywords: ['biểu ngữ rộng', 'wide banner'],
  },
  '4:1': {
    labelVi: '4:1 Toàn cảnh',
    secondaryKeywords: ['toàn cảnh', 'panorama'],
  },
  '21:9': {
    labelVi: '21:9 Điện ảnh',
    secondaryKeywords: ['điện ảnh', 'cinematic'],
  },
  '16:9': {
    labelVi: '16:9 Màn hình rộng',
    secondaryKeywords: ['màn hình rộng', 'widescreen', 'khung ngang', 'landscape'],
  },
  '3:2': {
    labelVi: '3:2 Ảnh',
    secondaryKeywords: ['ảnh', 'photo'],
  },
  '4:3': {
    labelVi: '4:3 TV',
    secondaryKeywords: ['tv'],
  },
  '5:4': {
    labelVi: '5:4 In',
    secondaryKeywords: ['in', 'print'],
  },
  '1:8': {
    labelVi: '1:8 Hình chữ nhật đứng',
    secondaryKeywords: ['hình chữ nhật đứng', 'vertical'],
  },
  '1:4': {
    labelVi: '1:4 Biểu ngữ dọc',
    secondaryKeywords: ['biểu ngữ dọc', 'tall banner'],
  },
  '9:16': {
    labelVi: '9:16 Tin bài',
    secondaryKeywords: ['tin bài', 'story', 'stories'],
  },
  '2:3': {
    labelVi: '2:3 Áp phích',
    secondaryKeywords: ['áp phích', 'poster'],
  },
  '3:4': {
    labelVi: '3:4 Chân dung',
    secondaryKeywords: ['chân dung', 'portrait'],
  },
  '4:5': {
    labelVi: '4:5 Bài đăng mạng xã hội',
    secondaryKeywords: ['bài đăng mạng xã hội', 'social'],
  },
  '1:1': {
    labelVi: '1:1 Ảnh đại diện',
    secondaryKeywords: ['ảnh đại diện', 'avatar', 'vuông', 'square'],
  },
};

const UNAMBIGUOUS_SECONDARY_KEYWORDS: Record<string, string[]> = {
  '8:1': ['biểu ngữ rộng', 'wide banner'],
  '4:1': ['toàn cảnh', 'panorama'],
  '21:9': ['điện ảnh', 'cinematic'],
  '16:9': ['màn hình rộng', 'widescreen', 'khung ngang', 'landscape'],
  '1:8': ['hình chữ nhật đứng'],
  '1:4': ['biểu ngữ dọc', 'tall banner'],
  '9:16': ['tin bài', 'stories'],
  '2:3': ['áp phích', 'poster'],
  '3:4': ['chân dung', 'portrait'],
  '4:5': ['bài đăng mạng xã hội'],
  '1:1': ['ảnh đại diện', 'vuông', 'square'],
};

/**
 * Strips emojis, Material icon ligand tokens, and dropdown caret symbols
 * from Google Flow popover/button text for reliable comparisons.
 */
export function normalizePopoverText(raw: string): string {
  return String(raw || '')
    .replace(/[\u{1F300}-\u{1FAFF}\u2600-\u27BF]/gu, ' ')
    .replace(
      /\b(keyboard_arrow_down|arrow_drop_down|arrow_drop_up|expand_more|expand_less|check|crop|aspect_ratio|photo_size_select_large|crop_landscape|crop_portrait|crop_square)\b/gi,
      ' ',
    )
    .replace(/[▼▾▲▴✓✔]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function detectFlowModelId(rawText: string): FlowCanonicalModelId {
  const clean = normalizePopoverText(rawText).toLowerCase();
  if (!clean) return 'unknown';
  if (/\bnano\s*banana\s*2\s*lite\b/i.test(clean)) {
    return 'nano_banana_2_lite';
  }
  if (/\bnano\s*banana\s*2\.1\b/i.test(clean)) {
    return 'nano_banana_2_1';
  }
  if (/\bnano\s*banana\s*pro\b/i.test(clean)) {
    return 'nano_banana_pro';
  }
  if (/\bimagen\s*4\b/i.test(clean)) {
    return 'imagen_4';
  }
  return 'unknown';
}

export function matchesTargetModel(
  rawText: string,
  targetModel: string,
): boolean {
  const expected = detectFlowModelId(targetModel);
  const actual = detectFlowModelId(rawText);
  if (expected !== 'unknown') {
    return actual === expected;
  }
  const cleanTarget = normalizePopoverText(targetModel).toLowerCase();
  const cleanActual = normalizePopoverText(rawText).toLowerCase();
  if (!cleanTarget || !cleanActual) return false;
  return cleanActual.includes(cleanTarget);
}

export function isOriginalAspectTarget(targetRatio: string): boolean {
  const clean = normalizePopoverText(targetRatio).toLowerCase();
  return !clean || clean === 'gốc' || clean === 'original';
}

export function extractRatioTokens(rawText: string): string[] {
  const normalized = normalizePopoverText(rawText);
  const matches: string[] = [];
  const re = /(?:^|[^\d:])(\d{1,2}:\d{1,2})(?=[^\d:]|$)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(normalized)) !== null) {
    matches.push(m[1]);
  }
  return matches;
}

export function matchesTargetAspectRatio(
  rawText: string,
  targetRatio: string,
): boolean {
  if (/nano\s*banana|imagen|tín dụng|credits?/i.test(rawText || '')) {
    return false;
  }
  const cleanTarget = normalizePopoverText(targetRatio);
  const cleanActual = normalizePopoverText(rawText);
  if (!cleanActual) return false;

  if (isOriginalAspectTarget(cleanTarget)) {
    if (extractRatioTokens(cleanActual).length > 0) return false;
    return /(?:^|[\s(])(gốc|original)(?:[\s)]|$)/i.test(cleanActual);
  }

  const tokens = extractRatioTokens(cleanActual);
  if (tokens.length > 1) {
    // Reject parent grid/container elements containing multiple ratio cells
    return false;
  }
  if (tokens.length === 1) {
    return tokens[0] === cleanTarget;
  }

  const lowerActual = cleanActual.toLowerCase();
  const secondary = UNAMBIGUOUS_SECONDARY_KEYWORDS[cleanTarget] || [];
  return secondary.some((kw) => lowerActual.includes(kw));
}

export function formatAspectRatioDisplayLabel(targetRatio: string): string {
  const clean = normalizePopoverText(targetRatio);
  if (isOriginalAspectTarget(clean)) return 'Gốc';
  return ASPECT_RATIO_META[clean]?.labelVi || clean;
}
