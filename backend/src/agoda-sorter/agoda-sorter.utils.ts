import { extractJsonFromGeminiText } from '../image-tools/gemini-client.service';
import {
  AgodaPhotoItem,
  AgodaPhotoTierKey,
  DEFAULT_AGODA_TIER_ORDER,
} from './agoda-sorter.types';

const VALID_TIERS = new Set<AgodaPhotoTierKey>(DEFAULT_AGODA_TIER_ORDER);

/**
 * Normalizes an Agoda CDN image URL into a stable canonical path+filename key
 * ignoring dynamic `pix6`/`pix8` host numbers, protocol, and resize query params.
 */
export function normalizeAgodaImageKey(rawUrl: string): string {
  const clean = (rawUrl || '').trim();
  if (!clean) return '';
  try {
    const parsed = new URL(clean, 'https://portal.agoda.com');
    const host = parsed.hostname
      .toLowerCase()
      .replace(/^pix\d+\./, 'pix.')
      .replace(/^q-xx\./, 'pix.');
    return `${host}${parsed.pathname}`.toLowerCase();
  } catch {
    return clean
      .replace(/^https?:\/\//i, '')
      .split(/[?#]/)[0]
      .replace(/^pix\d+\./i, 'pix.')
      .toLowerCase();
  }
}

export function extractAgodaPhotoIdFromUrl(rawUrl: string): string {
  const clean = (rawUrl || '').trim();
  if (!clean) return '';
  // e.g. /hotelImages/99795917/0/abcd.jpg or /hotelImages/99795917/123456789/xyz.jpg
  const multiNum = clean.match(/\/hotelImages\/\d+\/(\d{4,})\//i);
  if (multiNum?.[1]) return multiNum[1];

  const photoQuery = clean.match(/[?&](?:photoId|imageId|id)=(\d{3,})/i);
  if (photoQuery?.[1]) return photoQuery[1];

  const fileNum = clean.match(/\/(\d{5,})(?:_[a-z0-9]+)?\.(?:jpe?g|png|webp|avif)/i);
  if (fileNum?.[1]) return fileNum[1];

  return '';
}

export function extractAgodaPropertyId(rawUrl: string): string {
  const clean = (rawUrl || '').trim();
  if (!clean) return '';
  const m =
    clean.match(/\/photos\/(\d+)/i) ||
    clean.match(/[?&](?:hotelId|propertyId)=(\d+)/i);
  return m?.[1] || '';
}

export function normalizeTierOrder(
  rawOrder?: AgodaPhotoTierKey[],
): AgodaPhotoTierKey[] {
  const result: AgodaPhotoTierKey[] = [];
  if (Array.isArray(rawOrder)) {
    for (const k of rawOrder) {
      if (VALID_TIERS.has(k) && !result.includes(k)) {
        result.push(k);
      }
    }
  }
  for (const def of DEFAULT_AGODA_TIER_ORDER) {
    if (!result.includes(def)) {
      result.push(def);
    }
  }
  return result;
}

/**
 * Computes the target order of Agoda photos strictly following:
 * 1) manualPinnedMain first (#0)
 * 2) user/default 7-tier priority order
 * 3) inside `1_building_full`: daytime shots precede nighttime shots
 * 4) aesthetic/wide-angle `subScore` ascending (1..99)
 * 5) original `currentIndex` tie-breaker
 */
export function computeRankedOrder(
  photos: AgodaPhotoItem[],
  tierOrder?: AgodaPhotoTierKey[],
): AgodaPhotoItem[] {
  const effectiveOrder = normalizeTierOrder(tierOrder);
  const rankMap = new Map<AgodaPhotoTierKey, number>(
    effectiveOrder.map((k, idx) => [k, idx]),
  );

  const sorted = [...photos].sort((a, b) => {
    const pinA = a.manualPinnedMain ? 0 : 1;
    const pinB = b.manualPinnedMain ? 0 : 1;
    if (pinA !== pinB) return pinA - pinB;

    const rA = rankMap.get(a.tier) ?? 99;
    const rB = rankMap.get(b.tier) ?? 99;
    if (rA !== rB) return rA - rB;

    if (a.tier === '1_building_full' && b.tier === '1_building_full') {
      const nightA = a.isNightShot ? 1 : 0;
      const nightB = b.isNightShot ? 1 : 0;
      if (nightA !== nightB) return nightA - nightB;
    }

    const sA = Number.isFinite(a.subScore) ? a.subScore : 50;
    const sB = Number.isFinite(b.subScore) ? b.subScore : 50;
    if (sA !== sB) return sA - sB;

    return (a.currentIndex ?? 0) - (b.currentIndex ?? 0);
  });

  return sorted.map((item, idx) => ({
    ...item,
    targetIndex: idx,
  }));
}

export interface DecodedAgodaAiRow {
  tier: AgodaPhotoTierKey;
  subScore: number;
  isNightShot: boolean;
  reason: string;
}

function normalizeTierKey(raw: unknown): AgodaPhotoTierKey {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    const idx = Math.min(7, Math.max(1, Math.round(raw))) - 1;
    return DEFAULT_AGODA_TIER_ORDER[idx];
  }
  const s = String(raw ?? '')
    .trim()
    .toLowerCase();
  if (VALID_TIERS.has(s as AgodaPhotoTierKey)) {
    return s as AgodaPhotoTierKey;
  }
  if (/^1|building_full|full_building|overall/.test(s)) return '1_building_full';
  if (/^2|facade|entrance|sign/.test(s)) return '2_facade_entrance';
  if (/^3|scenic|exterior|view|city|ocean|street/.test(s)) {
    return '3_exterior_scenic';
  }
  if (/^4|lobby|reception|corridor|elevator|hall|public/.test(s)) {
    return '4_lobby_public';
  }
  if (/^5|facilit|gym|pool|fitness|laundry|meeting|wellness/.test(s)) {
    return '5_onsite_facilities';
  }
  if (/^6|dining|cafe|coffee|restaurant|breakfast|shop|store|commercial/.test(s)) {
    return '6_dining_services';
  }
  return '7_rooms_other';
}

export function decodeCompactAgodaAiRows(
  rawJsonOrText: unknown,
  batchSize: number,
): Map<number, DecodedAgodaAiRow> {
  const result = new Map<number, DecodedAgodaAiRow>();
  let parsed: unknown = rawJsonOrText;
  if (typeof parsed === 'string') {
    try {
      parsed = extractJsonFromGeminiText(parsed);
    } catch {
      return result;
    }
  }

  let rows: unknown[] = [];
  if (Array.isArray(parsed)) {
    rows = parsed;
  } else if (parsed && typeof parsed === 'object') {
    const obj = parsed as Record<string, unknown>;
    if (Array.isArray(obj.items)) rows = obj.items;
    else if (Array.isArray(obj.photos)) rows = obj.photos;
    else if (Array.isArray(obj.results)) rows = obj.results;
  }

  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    const r = row as Record<string, unknown>;
    const idx = Number(r.i ?? r.idx ?? r.index);
    if (!Number.isInteger(idx) || idx < 0 || idx >= batchSize) continue;

    const tier = normalizeTierKey(r.t ?? r.tier ?? r.category);
    const rawScore = Number(r.s ?? r.subScore ?? r.score ?? 50);
    const subScore = Number.isFinite(rawScore)
      ? Math.min(99, Math.max(1, Math.round(rawScore)))
      : 50;
    const isNightShot = Boolean(
      r.n === true || r.n === 1 || r.isNightShot === true || r.night === true,
    );
    const reason = String(r.r ?? r.reason ?? '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 80);

    result.set(idx, { tier, subScore, isNightShot, reason });
  }

  return result;
}

export function buildAgodaBatchRankingPrompt(itemCount: number): string {
  return [
    `Classify all ${itemCount} hotel/property images indexed [0]..[${itemCount - 1}] into 7 priority tiers from OUTSIDE to INSIDE for Agoda Extranet main gallery ordering.`,
    'Tiers (`t`):',
    '- "1_building_full": Full exterior view of the entire building structure from street/outside. Wide, bright, crisp daytime architectural full-building shots should get the lowest `s` (e.g. 5-25); full building at night gets `n: true`.',
    '- "2_facade_entrance": Closer street-level building facade, main entrance door, hotel signboard/logo.',
    '- "3_exterior_scenic": Surrounding scenic outdoor views (city skyline, ocean/harbor/bridge from high floor, neighborhood street view).',
    '- "4_lobby_public": Reception front desk, main waiting lobby, elevator hall, public corridor.',
    '- "5_onsite_facilities": Shared on-site facilities (gym/fitness, swimming pool, laundry room, coworking/meeting room, rooftop lounge).',
    '- "6_dining_services": Cafe, breakfast area, restaurant, bar, convenience store or ground-floor commercial services.',
    '- "7_rooms_other": Guest bedrooms, living rooms, kitchens, bathrooms, or tight closeup detail shots (lowest priority, placed last).',
    'Output JSON ONLY as a compact array of objects `[{"i":0,"t":"1_building_full","s":8,"n":false,"r":"day full building"}]`:',
    '- `i`: integer index matching `[i]`',
    '- `t`: one of the exact 7 tier strings above',
    '- `s`: priority score integer `1..99` WITHIN that tier (SMALLER `s` = placed EARLIER / prettier wide-angle composition; bright straight full-building daytime photo = smallest `s`)',
    '- `n`: boolean (`true` only if clearly a night/evening exterior shot, else `false`)',
    '- `r`: very short 3-6 word note',
  ].join('\n');
}

export interface CapturedReorderMatch {
  pathSegments: string[];
  kind: 'primitive_number' | 'primitive_string' | 'object_list';
  idField?: string;
  orderField?: string;
  orderBase: 0 | 1;
  mainField?: string;
  matchedRatio: number;
}

const ID_FIELD_CANDIDATES = [
  'photoId',
  'imageId',
  'mediaId',
  'hotelPhotoId',
  'id',
  'key',
  'uid',
];

const ORDER_FIELD_CANDIDATES = [
  'displayOrder',
  'sortOrder',
  'order',
  'sequence',
  'position',
  'index',
  'rank',
];

const MAIN_FIELD_CANDIDATES = [
  'isMain',
  'isMainPhoto',
  'isPrimary',
  'main',
  'primary',
];

/**
 * Analyzes a captured JSON payload from Agoda Extranet to determine whether it
 * represents a full-list reorder request suitable for Tier-A API replay.
 * Returns `null` for single-move delta requests so Tier-B Drag&Drop runs instead.
 */
export function analyzeCapturedReorderRequest(
  rawBody: unknown,
  targetPhotoIds: string[],
): CapturedReorderMatch | null {
  if (!rawBody || typeof rawBody !== 'object') return null;
  const cleanTargetIds = targetPhotoIds
    .map((s) => String(s || '').trim())
    .filter(Boolean);
  if (cleanTargetIds.length < 3) return null;

  const targetSet = new Set(cleanTargetIds);
  const minRequiredLen = Math.max(3, Math.floor(cleanTargetIds.length * 0.85));

  let bestMatch: CapturedReorderMatch | null = null;

  const visit = (node: unknown, pathSegments: string[], depth: number) => {
    if (depth > 5 || !node) return;
    if (Array.isArray(node)) {
      if (node.length < minRequiredLen) return;

      const firstNonNull = node.find((x) => x !== null && x !== undefined);
      if (firstNonNull === undefined) return;

      if (typeof firstNonNull === 'number' || typeof firstNonNull === 'string') {
        let hits = 0;
        for (const el of node) {
          if (targetSet.has(String(el).trim())) hits += 1;
        }
        const ratio = hits / cleanTargetIds.length;
        if (ratio >= 0.85) {
          const candidate: CapturedReorderMatch = {
            pathSegments,
            kind:
              typeof firstNonNull === 'number'
                ? 'primitive_number'
                : 'primitive_string',
            orderBase: 0,
            matchedRatio: ratio,
          };
          if (!bestMatch || ratio > bestMatch.matchedRatio) {
            bestMatch = candidate;
          }
        }
        return;
      }

      if (typeof firstNonNull === 'object') {
        const sample = firstNonNull as Record<string, unknown>;
        for (const idField of ID_FIELD_CANDIDATES) {
          if (!(idField in sample)) continue;
          let hits = 0;
          for (const el of node) {
            if (!el || typeof el !== 'object') continue;
            const val = (el as Record<string, unknown>)[idField];
            if (val !== undefined && val !== null && targetSet.has(String(val).trim())) {
              hits += 1;
            }
          }
          const ratio = hits / cleanTargetIds.length;
          if (ratio >= 0.85) {
            const orderField = ORDER_FIELD_CANDIDATES.find((f) => f in sample);
            const mainField = MAIN_FIELD_CANDIDATES.find((f) => f in sample);
            let orderBase: 0 | 1 = 0;
            if (orderField) {
              const orderVals = node
                .map((el) => Number((el as Record<string, unknown>)?.[orderField]))
                .filter((n) => Number.isFinite(n));
              if (orderVals.length > 0 && Math.min(...orderVals) >= 1) {
                orderBase = 1;
              }
            }
            const candidate: CapturedReorderMatch = {
              pathSegments,
              kind: 'object_list',
              idField,
              orderField,
              orderBase,
              mainField,
              matchedRatio: ratio,
            };
            if (!bestMatch || ratio > bestMatch.matchedRatio) {
              bestMatch = candidate;
            }
          }
        }
      }
      return;
    }

    if (typeof node === 'object') {
      for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
        visit(v, [...pathSegments, k], depth + 1);
      }
    }
  };

  if (Array.isArray(rawBody)) {
    visit(rawBody, [], 0);
  } else {
    visit(rawBody, [], 0);
  }

  return bestMatch;
}

export function rebuildReorderPayload(
  rawBody: unknown,
  matchInfo: CapturedReorderMatch,
  targetPhotoIds: string[],
): unknown {
  const cloned = JSON.parse(JSON.stringify(rawBody)) as unknown;
  const cleanTargetIds = targetPhotoIds
    .map((s) => String(s || '').trim())
    .filter(Boolean);

  let parent: unknown = null;
  let lastKey = '';
  let arrNode: unknown = cloned;
  for (const seg of matchInfo.pathSegments) {
    parent = arrNode;
    lastKey = seg;
    arrNode = (arrNode as Record<string, unknown>)[seg];
  }
  if (!Array.isArray(arrNode)) return cloned;

  let rebuilt: unknown[];
  if (
    matchInfo.kind === 'primitive_number' ||
    matchInfo.kind === 'primitive_string'
  ) {
    const existingByStr = new Map<string, number | string>();
    for (const el of arrNode) {
      const k = String(el).trim();
      if (!existingByStr.has(k)) {
        existingByStr.set(k, el as number | string);
      }
    }
    const used = new Set<string>();
    rebuilt = [];
    for (const tid of cleanTargetIds) {
      if (existingByStr.has(tid) && !used.has(tid)) {
        rebuilt.push(existingByStr.get(tid)!);
        used.add(tid);
      } else {
        rebuilt.push(
          matchInfo.kind === 'primitive_number' && /^\d+$/.test(tid)
            ? Number(tid)
            : tid,
        );
      }
    }
    for (const el of arrNode) {
      const k = String(el).trim();
      if (!used.has(k)) {
        rebuilt.push(el);
        used.add(k);
      }
    }
  } else {
    const idField = matchInfo.idField || 'id';
    const byId = new Map<string, Record<string, unknown>>();
    for (const el of arrNode) {
      if (!el || typeof el !== 'object') continue;
      const obj = el as Record<string, unknown>;
      const key = String(obj[idField] ?? '').trim();
      if (key && !byId.has(key)) {
        byId.set(key, obj);
      }
    }

    const used = new Set<string>();
    const orderedObjs: Array<Record<string, unknown>> = [];
    for (const tid of cleanTargetIds) {
      const hit = byId.get(tid);
      if (hit && !used.has(tid)) {
        orderedObjs.push(hit);
        used.add(tid);
      }
    }
    for (const el of arrNode) {
      if (!el || typeof el !== 'object') continue;
      const obj = el as Record<string, unknown>;
      const key = String(obj[idField] ?? '').trim();
      if (!used.has(key)) {
        orderedObjs.push(obj);
        if (key) used.add(key);
      }
    }

    rebuilt = orderedObjs.map((obj, idx) => {
      const next = { ...obj };
      if (matchInfo.orderField) {
        next[matchInfo.orderField] = idx + matchInfo.orderBase;
      }
      if (matchInfo.mainField && typeof next[matchInfo.mainField] === 'boolean') {
        next[matchInfo.mainField] = idx === 0;
      }
      return next;
    });
  }

  if (matchInfo.pathSegments.length === 0) {
    return rebuilt;
  }
  (parent as Record<string, unknown>)[lastKey] = rebuilt;
  return cloned;
}
