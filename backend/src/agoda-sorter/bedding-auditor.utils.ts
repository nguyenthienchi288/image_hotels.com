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
  /room|suite|deluxe|standard|superior|studio|villa|family|twin|double|king|queen|phòng|apartment|condo|loft|dorm|bungalow/i;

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

  return `Bạn là Chuyên gia Kiểm định Chất lượng Hình ảnh Khách sạn 5 sao (QA Bedding Flatness Inspector).
Tôi gửi kèm ${batchMeta.length} ảnh phòng khách sạn đánh số tuần tự theo thứ tự idx (0..${batchMeta.length - 1}):
${listDesc}

NHIỆM VỤ KIỂM TRA TỪNG ẢNH (THEO ĐÚNG 2 BƯỚC):

BƯỚC 1 — NHẬN DIỆN GIƯỜNG NGỦ (hasBed):
- Xác định ảnh có nhìn thấy giường ngủ / nệm / ga trải giường / chăn đắp / gối ngủ hay không.
- Nếu đây là ảnh phòng tắm, bồn rửa, nhà bếp, bàn ăn riêng, ban công không thấy giường, hành lang, hồ bơi hoặc view bên ngoài → trả về:
  hasBed = false, status = "not_bedroom", flatnessScore = 100, zones = [], issueVi = "Không thấy giường ngủ".

BƯỚC 2 — NẾU CÓ GIƯỜNG NGỦ (hasBed = true), SOI KỸ ĐỘ PHẲNG TRÊN 3 VÙNG:
  1. Mặt phẳng ga giường & chăn phủ ("sheet", "duvet")
  2. Vỏ gối & form gối ngủ ("pillow")
  3. Mép chăn/ga rủ xuống thành giường & chân giường ("edge")

QUY TẮC CHỐNG BÁO LỖI GIẢ (BẮT BUỘC TUÂN THỦ):
- TUYỆT ĐỐI KHÔNG đánh dấu nhầm các vệt bóng nắng chiếu qua rèm/khung cửa sổ lên mặt giường thành nếp nhăn!
- TUYỆT ĐỐI KHÔNG đánh dấu nhầm họa tiết sọc dệt thẳng tự nhiên của vải satin/jacquard, đường may chần bông thẳng, hoặc bề mặt dệt len của tấm trang trí (bed runner) thành nếp nhăn!
- CHỈ bắt lỗi biến dạng vật lý thật sự của bề mặt vải: vết nhăn gãy, nếp gấp chân chim, mặt chăn bùng nhùng, gợn sóng lồi lõm, phồng khí trũng giữa, hoặc gối bị nhăn nhúm/móp méo.

PHÂN LOẠI ĐÚNG 1 TRONG 3 CẤP ĐỘ:
1. "pass_flat" (flatnessScore 88..100): Ga giường, mặt chăn và gối phẳng căng mịn màng, form gọn sắc nét, không nhăn, không gợn sóng.
2. "warn_wavy" (flatnessScore 65..87): Không có nếp gấp gắt nhưng bề mặt chăn/ga bị phồng lượn sóng nhẹ (undulations/ripples), hơi trũng lún, chưa căng hoàn toàn, hoặc vỏ gối hơi nhăn nhẹ.
3. "fail_wrinkled" (flatnessScore 0..64): Có vết nhăn chân chim, nếp gấp vải rõ (creases/wrinkles), ga bị xô lệch, chăn đùn cục, mép rủ xộc xệch hoặc gối nhăn nhúm méo mó.

TRẢ VỀ JSON HỢP LỆ THEO ĐÚNG CẤU TRÚC SAU (KHÔNG THÊM MARKDOWN HAY GIẢI THÍCH NGOÀI JSON):
{
  "results": [
    {
      "idx": 0,
      "hasBed": true,
      "status": "fail_wrinkled",
      "flatnessScore": 45,
      "zones": ["duvet", "pillow"],
      "issueVi": "Mặt chăn giữa giường gợn sóng, gối trái nhăn mép"
    }
  ]
}
Yêu cầu:
- Trả đủ chính xác ${batchMeta.length} phần tử ứng với idx 0..${batchMeta.length - 1}.
- "zones" chỉ gồm các giá trị hợp lệ trong ["sheet", "duvet", "pillow", "edge"] (rỗng nếu pass_flat hoặc not_bedroom).
- "issueVi" viết Tiếng Việt súc tích tối đa 12 từ mô tả đúng vùng lỗi (hoặc "Ga chăn gối phẳng căng đạt chuẩn" nếu pass_flat).`;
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
  if (flatnessScore >= 88) return 'pass_flat';
  if (flatnessScore >= 65) return 'warn_wavy';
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
      rawHasBed === false || rawStatusStr === 'not_bedroom'
        ? false
        : true;

    const parsedScore = Number(rec.flatnessScore ?? rec.score);
    let score = Number.isFinite(parsedScore)
      ? Math.min(100, Math.max(0, Math.round(parsedScore)))
      : hasBed
        ? 75
        : 100;

    const status = normalizeBeddingStatus(rec.status, hasBed, score);
    if (status === 'not_bedroom') {
      score = 100;
    } else if (status === 'pass_flat' && score < 88) {
      score = Math.max(88, score);
    } else if (status === 'warn_wavy' && (score < 65 || score > 87)) {
      score = Math.min(87, Math.max(65, score));
    } else if (status === 'fail_wrinkled' && score > 64) {
      score = Math.min(64, score);
    }

    const rawZones = Array.isArray(rec.zones) ? rec.zones : [];
    const zones: BeddingDefectZone[] =
      status === 'not_bedroom' || status === 'pass_flat'
        ? []
        : Array.from(
            new Set(
              rawZones
                .map((z) => String(z || '').trim().toLowerCase() as BeddingDefectZone)
                .filter((z) => ALLOWED_DEFECT_ZONES.has(z)),
            ),
          );

    const defaultIssue =
      status === 'not_bedroom'
        ? 'Không thấy giường ngủ'
        : status === 'pass_flat'
          ? 'Ga chăn gối phẳng căng đạt chuẩn'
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
