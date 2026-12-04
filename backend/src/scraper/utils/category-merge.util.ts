import * as fs from 'fs';
import * as path from 'path';
import { AiWorkflowKey } from '../../ai-hub/ai-hub.types';
import { FolderTranslatorService } from '../../image-tools/folder-translator.service';

export type StayLinkSource = 'hotels' | 'yanolja';

export interface ExtractedStayLink {
  url: string;
  source: StayLinkSource;
}

const WINDOWS_RESERVED_NAME_RE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

/**
 * Trích xuất danh sách URL Hotels.com & NOL Yanolja từ văn bản thô đa dòng,
 * bỏ qua tiền tố rác (VD: "LINK 1:", "1.", "-") và khử trùng lặp URL.
 */
export function extractStayUrlsFromText(rawText: string): {
  links: ExtractedStayLink[];
  duplicateCount: number;
  unsupportedUrls: string[];
} {
  const matches = (rawText || '').match(/(https?:\/\/[^\s]+)/gi) || [];
  const seen = new Set<string>();
  const links: ExtractedStayLink[] = [];
  const unsupportedUrls: string[] = [];
  let duplicateCount = 0;

  for (const rawMatch of matches) {
    const cleaned = rawMatch.replace(/[,;)\]"'>]+$/g, '').trim();
    if (!cleaned) continue;

    let parsed: URL;
    try {
      parsed = new URL(cleaned);
    } catch {
      continue;
    }

    if (!['http:', 'https:'].includes(parsed.protocol)) continue;
    const normalized = parsed.toString();

    if (seen.has(normalized)) {
      duplicateCount += 1;
      continue;
    }
    seen.add(normalized);

    const host = parsed.hostname.toLowerCase();
    if (host.includes('hotels.com')) {
      links.push({ url: normalized, source: 'hotels' });
    } else if (host.includes('yanolja.com')) {
      links.push({ url: normalized, source: 'yanolja' });
    } else {
      unsupportedUrls.push(normalized);
    }
  }

  return { links, duplicateCount, unsupportedUrls };
}

/**
 * Làm sạch tên thư mục gốc hợp nhất do người dùng nhập.
 */
export function sanitizeUnifiedRootFolderName(raw?: string): string {
  let clean = (raw || '')
    .normalize('NFC')
    .trim()
    .replace(/\.\.+/g, '_')
    .replace(/[<>:"/\\|?*\x00-\x1F]+/g, '_')
    .replace(/\s+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^[._]+|[._]+$/g, '')
    .slice(0, 80)
    .replace(/^[._]+|[._]+$/g, '');

  if (!clean) return '';
  if (WINDOWS_RESERVED_NAME_RE.test(clean)) {
    clean = `${clean}_Stay`;
  }
  return clean;
}

export function buildDefaultMergedFolderName(now = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  const y = now.getFullYear();
  const m = pad(now.getMonth() + 1);
  const d = pad(now.getDate());
  const hh = pad(now.getHours());
  const mm = pad(now.getMinutes());
  return `Merged_Stay_${y}${m}${d}_${hh}${mm}`;
}

export function toUnifiedUnderscoreFolderName(
  input: string,
  fallback = 'Other',
): string {
  let clean = (input || '')
    .normalize('NFC')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[<>:"/\\|?*\x00-\x1F]+/g, '_')
    .replace(/[\s-]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^[._]+|[._]+$/g, '')
    .slice(0, 80)
    .replace(/^[._]+|[._]+$/g, '');

  if (!clean) clean = fallback;
  if (WINDOWS_RESERVED_NAME_RE.test(clean)) {
    clean = `${clean}_Dir`;
  }
  return clean;
}

const CATEGORY_ID_CANONICAL_MAP: Record<string, string> = {
  all: 'All_Photos',
  exterior: 'Exterior',
  lobby: 'Lobby_Interior',
  interior: 'Lobby_Interior',
  view: 'Views',
  views: 'Views',
  'common-areas': 'Common_Areas_Facilities',
  amenities: 'Common_Areas_Facilities',
  dining: 'Dining',
  pool: 'Pool',
  fitness: 'Fitness',
  spa: 'Spa',
  bathroom: 'Bathroom',
  kitchen: 'Kitchen',
  'living-area': 'Living_Area',
  rooms: 'Bedroom',
  guestrooms: 'Bedroom',
  bedroom: 'Bedroom',
  other: 'Other',
};

const GENERAL_CATEGORY_KEYWORD_RULES: Array<[string, string[]]> = [
  [
    'Exterior',
    [
      '외관',
      '건물외관',
      '건물 외관',
      '외부',
      '건물',
      'exterior',
      'building',
      'facade',
      'property exterior',
      'mặt tiền',
      'mặt tiền/ngoại thất',
      'mặt tiền - ngoại thất',
      'ngoại thất',
    ],
  ],
  [
    'Lobby_Interior',
    [
      '로비',
      '인테리어',
      '내부',
      '프론트',
      '리셉션',
      '로비/인테리어',
      'lobby',
      'interior',
      'lobby & interior',
      'lobby/interior',
      'lobby_interior',
      'reception',
      'front desk',
      'sảnh',
      'khu sảnh',
      'nội thất',
    ],
  ],
  [
    'Views',
    [
      '전망',
      '뷰',
      '전망/뷰',
      '야경',
      '경관',
      'view',
      'views',
      'quang cảnh',
      'tầm nhìn',
    ],
  ],
  [
    'Common_Areas_Facilities',
    [
      '부대시설',
      '공용시설',
      '공용공간',
      '시설',
      '편의시설',
      '라운지',
      'common areas',
      'common-areas',
      'common areas & facilities',
      'common_areas_facilities',
      'facilities',
      'amenities',
      'lounge',
      'khu vực chung',
      'tiện nghi',
      'tiện nghi, dịch vụ',
    ],
  ],
  ['Main_Photos', ['대표사진', 'main photos', 'main_photos', 'featured', 'ảnh đại diện']],
  [
    'Dining',
    [
      '레스토랑',
      '조식',
      '다이닝',
      '식당',
      '카페',
      '바',
      'dining',
      'restaurant',
      'breakfast',
      'food & drink',
      'ẩm thực',
      'ăn uống',
    ],
  ],
  ['Pool', ['수영장', '인피니티풀', 'pool', 'swimming pool', 'hồ bơi']],
  ['Fitness', ['피트니스', '헬스장', 'fitness', 'gym', 'thể dục', 'khu thể thao']],
  ['Spa', ['스파', '사우나', 'spa', 'sauna']],
  ['Bathroom', ['욕실', '화장실', 'bathroom', 'phòng tắm']],
  ['Kitchen', ['주방', 'kitchen', 'bếp']],
  ['Living_Area', ['거실', 'living area', 'living_area', 'living room', 'khu phòng khách']],
  ['Bedroom', ['객실', 'bedroom', 'rooms', 'guestrooms', 'phòng ngủ', 'phòng']],
  ['Parking', ['주차장', '주차', 'parking']],
  ['All_Photos', ['all photos', 'all_photos', 'all images', 'tất cả ảnh', '전체 사진']],
  ['Other', ['기타', 'other', 'khác']],
];

/**
 * Ánh xạ các hạng mục chung giữa Yanolja và Hotels.com về cùng 1 tên thư mục chuẩn tiếng Anh.
 * Trả về `null` nếu đây là tên loại phòng riêng biệt cần dịch chi tiết (VD: "디럭스 더블룸").
 */
export function mapCanonicalGeneralCategory(
  rawName: string,
  categoryId?: string,
): string | null {
  const rawId = (categoryId || '').trim().toLowerCase();
  if (rawId) {
    if (rawId === 'all' || rawId.endsWith(':all')) {
      return 'All_Photos';
    }
    const suffix = rawId.includes(':')
      ? rawId.slice(rawId.lastIndexOf(':') + 1)
      : rawId;
    if (CATEGORY_ID_CANONICAL_MAP[suffix]) {
      return CATEGORY_ID_CANONICAL_MAP[suffix];
    }
  }

  const stripped = (rawName || '')
    .normalize('NFC')
    .replace(/\s*\(\d+\)\s*$/g, '')
    .replace(/\s+\d+\s*$/g, (m, offset, full) =>
      /^대표사진\s+\d+$/.test(full) ? '' : m,
    )
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();

  if (!stripped) return 'Other';

  for (const [canonical, keywords] of GENERAL_CATEGORY_KEYWORD_RULES) {
    if (keywords.includes(stripped)) {
      return canonical;
    }
  }

  // Trường hợp tên nhóm ghép nhiều từ chung (VD: "로비 및 인테리어", "외관 및 시설")
  for (const [canonical, keywords] of GENERAL_CATEGORY_KEYWORD_RULES) {
    if (canonical === 'Bedroom' || canonical === 'All_Photos') continue;
    for (const kw of keywords) {
      if (kw.length >= 2 && stripped.includes(kw) && stripped.length <= 28) {
        // Tránh ghép nhầm tên phòng có chữ "뷰" như "디럭스 오션뷰"
        if (
          (canonical === 'Views' || canonical === 'Living_Area') &&
          /(더블|트윈|스위트|디럭스|슈페리어|스탠다드|프리미어|패밀리|패키지|deluxe|suite|twin|double|room|studio)/i.test(
            stripped,
          )
        ) {
          continue;
        }
        return canonical;
      }
    }
  }

  return null;
}

/**
 * Chuẩn hóa tên thư mục phân loại (cả hạng mục chung và tên loại phòng) sang tiếng Anh thống nhất,
 * đồng thời khớp với thư mục con đã tồn tại trong `outputPath` để tự động đổ chung đúng chỗ.
 */
export async function resolveUnifiedCategoryFolder(params: {
  rawName: string;
  categoryId?: string;
  translator?: FolderTranslatorService;
  outputPath?: string;
  workflowKey?: AiWorkflowKey;
}): Promise<string> {
  const canonical = mapCanonicalGeneralCategory(
    params.rawName,
    params.categoryId,
  );

  let folderCandidate = canonical;
  if (!folderCandidate) {
    const stripped = (params.rawName || '')
      .normalize('NFC')
      .replace(/\s*\(\d+\)\s*$/g, '')
      .trim();

    let englishText = stripped;
    if (/[^\x00-\x7F]/.test(stripped) && params.translator) {
      try {
        const res = await params.translator.translateFolders(
          [stripped],
          true,
          params.workflowKey || 'step1_scraper_translate',
        );
        englishText = res.translations[stripped] || stripped;
      } catch {
        englishText = stripped;
      }
    }
    folderCandidate = toUnifiedUnderscoreFolderName(englishText, 'Other');
  }

  if (params.outputPath && fs.existsSync(params.outputPath)) {
    try {
      const targetKey = folderCandidate.toLowerCase().replace(/[^a-z0-9]+/g, '');
      const entries = fs.readdirSync(params.outputPath, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
        const existingKey = entry.name.toLowerCase().replace(/[^a-z0-9]+/g, '');
        if (existingKey && existingKey === targetKey) {
          return entry.name;
        }
      }
    } catch {
      // Bỏ qua nếu chưa đọc được thư mục
    }
  }

  return folderCandidate;
}

/**
 * Đọc thư mục đích và trả về số thứ tự kế tiếp (max + 1) để nối tiếp số file mà không bao giờ ghi đè.
 */
export function getNextSequenceStartInDir(dirPath: string): number {
  if (!fs.existsSync(dirPath)) return 1;
  try {
    const entries = fs.readdirSync(dirPath, { withFileTypes: true });
    let maxSeq = 0;
    let fileCount = 0;

    for (const entry of entries) {
      if (!entry.isFile() || entry.name.startsWith('.')) continue;
      fileCount += 1;
      const leadMatch = entry.name.match(/^(\d{1,6})(?:[_\-.]|$)/);
      if (leadMatch) {
        const n = Number(leadMatch[1]);
        if (Number.isFinite(n) && n > maxSeq) maxSeq = n;
        continue;
      }
      const tailMatch = entry.name.match(/(\d+)(?:_ai)?\.[a-z0-9]{2,5}$/i);
      if (tailMatch) {
        const n = Number(tailMatch[1]);
        if (Number.isFinite(n) && n > maxSeq) maxSeq = n;
      }
    }

    return Math.max(maxSeq, fileCount) + 1;
  } catch {
    return 1;
  }
}

/**
 * Cấp phát tên file duy nhất trong thư mục đích (đồng bộ an toàn cho tải đa luồng).
 */
export function reserveUniqueFileName(
  dirPath: string,
  desiredFileName: string,
  reservedInDir: Set<string>,
): string {
  const ext = path.extname(desiredFileName);
  const base = ext
    ? desiredFileName.slice(0, desiredFileName.length - ext.length)
    : desiredFileName;

  let candidate = desiredFileName;
  let suffix = 2;

  while (
    reservedInDir.has(candidate.toLowerCase()) ||
    fs.existsSync(path.join(dirPath, candidate))
  ) {
    candidate = `${base}_${suffix}${ext}`;
    suffix += 1;
  }

  reservedInDir.add(candidate.toLowerCase());
  return candidate;
}
