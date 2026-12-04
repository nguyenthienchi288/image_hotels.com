import { optimizeAgodaThumbUrlForAi } from './agoda-sorter.utils';
import {
  BeddingAuditPhotoItem,
  BeddingAuditStatus,
  BeddingDefectZone,
  BeddingRoomSectionSummary,
} from './bedding-auditor.types';

const ALLOWED_DEFECT_ZONES = new Set<BeddingDefectZone>([
  'sheet',
  'duvet',
  'pillow',
  'edge',
]);

const ROOM_SECTION_KEYWORD_RE =
  /room|suite|deluxe|standard|superior|studio|villa|family|twin|double|king|queen|phòng|ảnh phòng|apartment|condo|loft|dorm|bungalow/i;

/**
 * Extracts an invariant unique photo key from an Agoda/Booking CDN URL based strictly
 * on its full pathname & filename hash (never query params, never CDN shard hostnames,
 * and never collapsing multiple photos onto a parent folder prefix or empty ID).
 *
 * Returns `''` if the URL is non-photo/data/logo or shorter than 20 characters.
 */
export function extractUniquePhotoKey(rawUrl: string): string {
  const clean = String(rawUrl || '').trim();
  if (!clean || clean.startsWith('data:') || clean.startsWith('blob:')) {
    return '';
  }
  if (/(logo|avatar|icon|sprite|flag|placeholder|\.svg($|\?))/i.test(clean)) {
    return '';
  }

  try {
    const parsed = new URL(clean, 'https://portal.agoda.com');
    const host = parsed.hostname.toLowerCase();
    let pathname = parsed.pathname.toLowerCase().replace(/\/+$/, '');

    if (host.includes('bstatic.com')) {
      pathname = pathname.replace(
        /\/(?:max\d+(?:x\d+)?|square\d+)\//i,
        '/img/',
      );
    }

    const segments = pathname.split('/').filter(Boolean);
    const lastSegment = segments[segments.length - 1] || '';

    // Require an explicit file/hash segment (not just a directory like /hotelimages/99832304/)
    const hasExtension = /\.(?:jpe?g|png|webp|avif|bmp|heic)$/i.test(
      lastSegment,
    );
    const hasLongHash = /[a-z0-9_-]{8,}/i.test(lastSegment) && !/^\d+$/.test(lastSegment);
    if (!lastSegment || (!hasExtension && !hasLongHash)) {
      return '';
    }

    if (pathname.length < 20) {
      return '';
    }

    return pathname;
  } catch {
    const noQuery = clean.split(/[?#]/)[0].trim().toLowerCase().replace(/\/+$/, '');
    const lastSeg = noQuery.split('/').filter(Boolean).pop() || '';
    if (!lastSeg || noQuery.length < 20) return '';
    return noQuery;
  }
}

/**
 * Parses an HTML `srcset` attribute and selects the highest-resolution non-data URL.
 */
export function pickBestUrlFromSrcset(srcset: string): string {
  const clean = String(srcset || '').trim();
  if (!clean) return '';

  const candidates = clean
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean)
    .map((entry) => {
      const tokens = entry.split(/\s+/);
      const url = (tokens[0] || '').trim();
      const descriptor = (tokens[1] || '').trim().toLowerCase();
      let weight = 0;
      if (descriptor.endsWith('w')) {
        weight = Number(descriptor.slice(0, -1)) || 0;
      } else if (descriptor.endsWith('x')) {
        weight = (Number(descriptor.slice(0, -1)) || 1) * 1000;
      } else {
        weight = 1;
      }
      return { url, weight };
    })
    .filter((item) => Boolean(item.url) && !item.url.startsWith('data:'));

  if (candidates.length === 0) return '';
  candidates.sort((a, b) => b.weight - a.weight);
  return candidates[0].url;
}

/**
 * Upgrades small Agoda/Booking CDN thumbnail URLs (`s=312x235`, `max300`) to high resolution
 * (`1024x768` by default) so Gemini can inspect fine fabric creases on white bedsheets.
 */
export function upgradeAgodaUrlToHighRes(
  rawUrl: string,
  size = '1024x768',
): string {
  const clean = String(rawUrl || '').trim();
  if (!clean) return '';
  try {
    const parsed = new URL(clean);
    const host = parsed.hostname.toLowerCase();
    const isAgodaOrBstatic =
      host.includes('agoda.net') ||
      host.includes('agoda.com') ||
      host.includes('bstatic.com') ||
      /\/hotelimages\//i.test(parsed.pathname);

    if (!isAgodaOrBstatic) return clean;

    if (host.includes('bstatic.com')) {
      const targetSegment = size === '2048x1536' ? 'max1280x900' : `max${size}`;
      const replaced = parsed.pathname.replace(
        /\/(?:max\d+(?:x\d+)?|square\d+)\//i,
        `/${targetSegment}/`,
      );
      if (replaced !== parsed.pathname) {
        parsed.pathname = replaced;
        return parsed.toString();
      }
    }

    if (parsed.searchParams.has('s') || /\/hotelimages\//i.test(parsed.pathname)) {
      parsed.searchParams.set('s', size);
      return parsed.toString();
    }

    return parsed.toString();
  } catch {
    return clean;
  }
}

export function upgradeAgodaUrlToMaxExportRes(rawUrl: string): string {
  return upgradeAgodaUrlToHighRes(rawUrl, '2048x1536');
}

export function toAgodaLightThumbUrl(rawUrl: string): string {
  return optimizeAgodaThumbUrlForAi(rawUrl);
}

/**
 * Produces a safe Windows/POSIX directory name from a room heading,
 * removing trailing photo counts, Vietnamese accents, and invalid path characters.
 */
export function sanitizeRoomFolderName(rawName: string): string {
  const withoutCount = String(rawName || '')
    .replace(/\(\s*\d+\s*\)\s*$/, '')
    .trim();

  const ascii = withoutCount
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');

  const cleaned = ascii
    .replace(/[<>:"/\\|?*\x00-\x1f\s]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^[_.]+|[_.]+$/g, '')
    .slice(0, 60)
    .replace(/_+$/, '');

  return cleaned || 'Room';
}

/**
 * Excludes the property overview block (`Ảnh cơ sở lưu trú`) and retains only room-type sections.
 */
export function filterRoomSectionsOnly<
  T extends {
    kind: 'property' | 'room';
    domSectionIndex: number;
    baseName: string;
    sectionTitle: string;
  },
>(sections: T[]): T[] {
  if (!Array.isArray(sections) || sections.length === 0) return [];
  const hasExplicitProperty = sections.some((s) => s.kind === 'property');

  return sections.filter((sec, idx) => {
    if (sec.kind === 'property') return false;
    if (
      !hasExplicitProperty &&
      idx === 0 &&
      sections.length >= 2 &&
      !ROOM_SECTION_KEYWORD_RE.test(`${sec.sectionTitle} ${sec.baseName}`)
    ) {
      return false;
    }
    return true;
  });
}

export function buildBeddingAuditPrompt(
  batchMeta: Array<{ idx: number; roomTitle: string; indexInRoom: number }>,
): string {
  const listDesc = batchMeta
    .map(
      (m) =>
        `- idx ${m.idx}: Hạng phòng "${m.roomTitle}" • Ảnh #${m.indexInRoom}`,
    )
    .join('\n');

  return `Bạn là Chuyên gia Kiểm định Chất lượng Hình ảnh Khách sạn / Căn hộ OTA thực tế (Practical Commercial OTA Bedding Inspector).
Tôi gửi kèm ${batchMeta.length} ảnh đánh số tuần tự idx (0..${batchMeta.length - 1}):
${listDesc}

NHIỆM VỤ KIỂM TRA TỪNG ẢNH THEO ĐÚNG 2 BƯỚC:

BƯỚC 1 — PHÂN LOẠI KHÔNG GIAN RÕ RÀNG (hasBed):
- Xác định ảnh có nhìn thấy rõ BỀ MẶT GIƯỜNG NGỦ / nệm / ga trải giường / chăn đắp / gối ngủ hay không.
- MỌI ảnh chụp nhà bếp, kệ bếp, tủ lạnh, máy giặt, bàn ăn, phòng khách/sofa KHÔNG thấy rõ mặt giường, phòng tắm, ban công, hành lang, hồ bơi hoặc view bên ngoài → BẮT BUỘC trả về:
  hasBed = false, status = "not_bedroom", flatnessScore = 100, zones = [], issueVi = "Không thấy giường ngủ (không gian khác)".

BƯỚC 2 — NẾU CÓ GIƯỜNG NGỦ (hasBed = true), CHẤM ĐỘ PHẲNG CHUẨN THƯƠNG MẠI OTA THỰC TẾ:
CẤM TRỪ ĐIỂM CÁC YẾU TỐ HỢP LỆ SAU (TUYỆT ĐỐI KHÔNG BẮT LỖI NHẦM):
1. Ánh sáng vàng ấm, vùng chuyển sáng - tối (lighting/shadow gradients) từ đèn cây đứng cạnh giường, đèn đầu giường, đèn hắt trần hoặc ánh sáng cửa sổ chiếu lên mặt chăn/ga trắng.
2. Độ phồng căng 3D tự nhiên của ruột gối bông êm ái, đường viền may vỏ gối, và nếp gấp vuông góc tiêu chuẩn ở góc nệm (neat hospital corners).
3. Họa tiết sọc dệt vải tự nhiên (satin/jacquard), đường may chần bông hoặc độ nén hạt nhẹ JPEG từ CDN.

CHUẨN PHÂN LOẠI 3 CẤP ĐỘ THỰC TẾ:
1. "pass_flat" (flatnessScore 85..100 — Đạt chuẩn phẳng): Giường đã được dọn gọn gàng, phẳng phiu, sạch đẹp theo tiêu chuẩn đăng bán OTA thực tế. Nếu tổng thể mặt ga/chăn phẳng căng tươm tất → MẶC ĐỊNH CHẤM >= 88 ("pass_flat")!
2. "warn_wavy" (flatnessScore 62..84 — Hơi gợn sóng): Mặt chăn/ga bị chùng võng hoặc lượn nhiều sóng lớn nhìn thấy rõ ràng ngay từ xa (không bắt lỗi gợn nhẹ tự nhiên dưới gối hoặc ánh đèn).
3. "fail_wrinkled" (flatnessScore 0..61 — Nhăn rõ): CHỈ đánh dấu khi mặt ga/chăn hoặc gối bị nhàu nát rõ rệt, có nhiều đường nếp gấp gãy rối mắt như giường chưa dọn sau khi có người nằm/ngồi, hoặc ga xô lệch đùn cục.

TRẢ VỀ JSON HỢP LỆ DUY NHẤT (KHÔNG MARKDOWN, KHÔNG GIẢI THÍCH THÊM):
{
  "results": [
    {
      "idx": 0,
      "hasBed": true,
      "status": "pass_flat",
      "flatnessScore": 94,
      "zones": [],
      "issueVi": "Giường phẳng gọn đạt chuẩn thương mại OTA"
    }
  ]
}
Yêu cầu:
- Trả đủ chính xác ${batchMeta.length} phần tử ứng với idx 0..${batchMeta.length - 1}.
- "zones" chỉ gồm các giá trị trong ["sheet", "duvet", "pillow", "edge"] (để rỗng [] nếu pass_flat hoặc not_bedroom).
- "issueVi" viết Tiếng Việt tối đa 12 từ.`;
}

export function buildSecondPassVerificationPrompt(
  batchMeta: Array<{
    idx: number;
    roomTitle: string;
    indexInRoom: number;
    pass1Status: string;
    pass1Score: number;
    pass1IssueVi: string;
  }>,
): string {
  const listDesc = batchMeta
    .map(
      (m) =>
        `- idx ${m.idx}: Hạng phòng "${m.roomTitle}" • Ảnh #${m.indexInRoom} (Vòng 1 nghi ngờ: ${m.pass1Status}, ${m.pass1Score}/100 — "${m.pass1IssueVi}")`,
    )
    .join('\n');

  return `Bạn là Chuyên gia Thẩm định Độc lập Vòng 2 (Strict False-Positive Reviewer) kiểm tra lại ở độ phân giải 1024px các ảnh vừa bị đánh dấu nghi ngờ:
${listDesc}

HÃY TRẢ LỜI ĐỐI CHỨNG TRỰC DIỆN CHO TỪNG ẢNH:
"Kiểm tra kỹ xem bức ảnh giường khách sạn này có thực sự bị nhăn nhúm/lộn xộn không, HAY đây là một chiếc giường đã được trải phẳng đẹp nhưng vòng trước đã nhận nhầm bóng đổ ánh đèn vàng / độ phồng tự nhiên của gối thành vết nhăn? Nếu giường thực tế đã phẳng gọn, sạch đẹp đạt chuẩn thương mại OTA, hãy trả về ngay \`pass_flat\` với điểm >= 90."

QUY TẮC BỔ SUNG:
- Nếu thật ra ảnh này KHÔNG thấy rõ giường ngủ (chỉ là sofa/phòng khách/bếp/tắm) → trả về \`hasBed: false, status: "not_bedroom", flatnessScore: 100, zones: [], issueVi: "Không thấy giường ngủ"\`.
- Nếu đúng là ga/chăn phẳng tươm tất, chỉ có ánh đèn vàng hắt hoặc gối phồng 3D tự nhiên → trả về \`status: "pass_flat"\` với \`flatnessScore >= 90\`, \`zones: []\`, \`issueVi: "Giường phẳng đẹp (đã loại trừ bóng đèn/độ phồng gối)"\`.
- Chỉ giữ \`warn_wavy\` (62..84) nếu mặt ga/chăn thực sự lượn nhiều sóng lớn nhìn rõ từ xa, hoặc giữ \`fail_wrinkled\` (0..61) nếu ga/gối thực sự nhàu nát rối mắt như giường chưa dọn.

TRẢ VỀ ĐÚNG JSON:
{
  "results": [
    {
      "idx": 0,
      "hasBed": true,
      "status": "pass_flat",
      "flatnessScore": 92,
      "zones": [],
      "issueVi": "Giường phẳng gọn đạt chuẩn thương mại OTA"
    }
  ]
}`;
}

export interface DecodedBeddingAuditRow {
  idx: number;
  hasBed: boolean;
  status: BeddingAuditStatus;
  severityLevel: -1 | 0 | 1 | 2;
  flatnessScore: number;
  zones: BeddingDefectZone[];
  issueVi: string;
}

function normalizeBeddingStatus(
  rawStatus: unknown,
  hasBed: boolean,
  flatnessScore: number,
): BeddingAuditStatus {
  const s = String(rawStatus || '')
    .trim()
    .toLowerCase();
  if (!hasBed || s === 'not_bedroom' || s === 'no_bed' || s === 'other') {
    return 'not_bedroom';
  }
  if (s === 'pass_flat' || s === 'pass' || s === 'flat') return 'pass_flat';
  if (s === 'warn_wavy' || s === 'warn' || s === 'wavy') return 'warn_wavy';
  if (s === 'fail_wrinkled' || s === 'fail' || s === 'wrinkled') {
    return 'fail_wrinkled';
  }
  if (flatnessScore >= 85) return 'pass_flat';
  if (flatnessScore >= 62) return 'warn_wavy';
  return 'fail_wrinkled';
}

export function severityForStatus(
  status: BeddingAuditStatus,
): -1 | 0 | 1 | 2 {
  switch (status) {
    case 'pass_flat':
      return 0;
    case 'warn_wavy':
      return 1;
    case 'fail_wrinkled':
      return 2;
    case 'not_bedroom':
    case 'error':
    default:
      return -1;
  }
}

function clampIssueWords(raw: string, fallback: string): string {
  const clean = String(raw || '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean) return fallback;
  const words = clean.split(' ');
  if (words.length <= 16) return clean;
  return `${words.slice(0, 15).join(' ')}…`;
}

export function decodeBeddingAuditBatchResponse(
  rawJson: unknown,
  batchLen: number,
): Map<number, DecodedBeddingAuditRow> {
  const map = new Map<number, DecodedBeddingAuditRow>();
  if (batchLen <= 0 || !rawJson) return map;

  let rows: unknown[] = [];
  if (Array.isArray(rawJson)) {
    rows = rawJson;
  } else if (typeof rawJson === 'object') {
    const obj = rawJson as Record<string, unknown>;
    if (Array.isArray(obj.results)) rows = obj.results;
    else if (Array.isArray(obj.items)) rows = obj.items;
    else if (Array.isArray(obj.photos)) rows = obj.photos;
  }

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    if (!row || typeof row !== 'object') continue;
    const rec = row as Record<string, unknown>;

    const rawIdx = rec.idx ?? rec.index ?? i;
    const idx = Number(rawIdx);
    if (!Number.isInteger(idx) || idx < 0 || idx >= batchLen) continue;

    const rawHasBed = rec.hasBed;
    const rawStatusStr = String(rec.status || '')
      .trim()
      .toLowerCase();
    const hasBed =
      rawHasBed === false || rawStatusStr === 'not_bedroom' ? false : true;

    const parsedScore = Number(rec.flatnessScore ?? rec.score);
    let score = Number.isFinite(parsedScore)
      ? Math.min(100, Math.max(0, Math.round(parsedScore)))
      : hasBed
        ? 88
        : 100;

    const status = normalizeBeddingStatus(rec.status, hasBed, score);
    if (status === 'not_bedroom') {
      score = 100;
    } else if (status === 'pass_flat' && score < 85) {
      score = Math.max(85, score);
    } else if (status === 'warn_wavy' && (score < 62 || score > 84)) {
      score = Math.min(84, Math.max(62, score));
    } else if (status === 'fail_wrinkled' && score > 61) {
      score = Math.min(61, score);
    }

    const rawZones = Array.isArray(rec.zones) ? rec.zones : [];
    const zones: BeddingDefectZone[] =
      status === 'not_bedroom' || status === 'pass_flat'
        ? []
        : Array.from(
            new Set(
              rawZones
                .map(
                  (z) =>
                    String(z || '').trim().toLowerCase() as BeddingDefectZone,
                )
                .filter((z) => ALLOWED_DEFECT_ZONES.has(z)),
            ),
          );

    const defaultIssue =
      status === 'not_bedroom'
        ? 'Không thấy giường ngủ (không gian khác)'
        : status === 'pass_flat'
          ? 'Giường phẳng gọn đạt chuẩn thương mại OTA'
          : status === 'warn_wavy'
            ? 'Mặt ga chăn hơi gợn sóng nhẹ'
            : 'Ga giường hoặc gối bị nhăn rõ';

    const issueVi = clampIssueWords(
      typeof rec.issueVi === 'string'
        ? rec.issueVi
        : typeof rec.issue === 'string'
          ? rec.issue
          : '',
      defaultIssue,
    );

    map.set(idx, {
      idx,
      hasBed: status !== 'not_bedroom',
      status,
      severityLevel: severityForStatus(status),
      flatnessScore: score,
      zones,
      issueVi,
    });
  }

  return map;
}

export function computeRoomSectionSummaries(
  items: BeddingAuditPhotoItem[],
  expectedCountsBySection?: Map<string, number>,
): BeddingRoomSectionSummary[] {
  const bySection = new Map<string, BeddingRoomSectionSummary>();

  for (const item of items) {
    let summary = bySection.get(item.roomSectionId);
    if (!summary) {
      summary = {
        sectionId: item.roomSectionId,
        sectionTitle: item.roomSectionTitle,
        baseName: item.roomBaseName,
        domSectionIndex: item.domSectionIndex,
        expectedCount: expectedCountsBySection?.get(item.roomSectionId),
        totalPhotos: 0,
        bedroomPhotos: 0,
        failCount: 0,
        warnCount: 0,
        passCount: 0,
        notBedroomCount: 0,
      };
      bySection.set(item.roomSectionId, summary);
    }

    summary.totalPhotos += 1;
    if (item.status === 'fail_wrinkled') {
      summary.bedroomPhotos += 1;
      summary.failCount += 1;
    } else if (item.status === 'warn_wavy') {
      summary.bedroomPhotos += 1;
      summary.warnCount += 1;
    } else if (item.status === 'pass_flat') {
      summary.bedroomPhotos += 1;
      summary.passCount += 1;
    } else if (item.status === 'not_bedroom') {
      summary.notBedroomCount += 1;
    }
  }

  return Array.from(bySection.values()).sort(
    (a, b) => a.domSectionIndex - b.domSectionIndex,
  );
}
