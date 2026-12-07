import sharp, { OverlayOptions } from 'sharp';
import { extractJsonFromGeminiText } from '../image-tools/gemini-client.service';
import {
  AGODA_ROOM_TIER_META,
  AGODA_TIER_META,
  AgodaPhotoItem,
  AgodaPhotoTierKey,
  AgodaRoomTierKey,
  AgodaSectionKind,
  DEFAULT_AGODA_ROOM_TIER_ORDER,
  DEFAULT_AGODA_TIER_ORDER,
} from './agoda-sorter.types';

const VALID_TIERS = new Set<AgodaPhotoTierKey>(DEFAULT_AGODA_TIER_ORDER);
const VALID_ROOM_TIERS = new Set<AgodaRoomTierKey>(
  DEFAULT_AGODA_ROOM_TIER_ORDER,
);

/**
 * Normalizes an Agoda CDN image URL into a stable canonical path+filename key
 * ignoring dynamic `pix6`/`pix8` host numbers, protocol, and resize query params.
 */
export function normalizeAgodaImageKey(rawUrl: string): string {
  const clean = (rawUrl || '').trim();
  if (!clean) return '';
  let candidate = clean;
  if (candidate.startsWith('//')) {
    candidate = `https:${candidate}`;
  } else if (
    !/^[a-z][a-z0-9+.-]*:\/\//i.test(candidate) &&
    /^[a-z0-9-]+(?:\.[a-z0-9-]+)+\//i.test(candidate)
  ) {
    candidate = `https://${candidate}`;
  }
  try {
    const parsed = new URL(candidate, 'https://portal.agoda.com');
    const host = parsed.hostname
      .toLowerCase()
      .replace(/^pix\d+\./, 'pix.')
      .replace(/^q-xx\./, 'pix.');
    return `${host}${parsed.pathname}`.toLowerCase();
  } catch {
    return clean
      .replace(/^https?:\/\//i, '')
      .replace(/^\/\/+/, '')
      .split(/[?#]/)[0]
      .replace(/^(?:pix\d+|q-xx)\./i, 'pix.')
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

    if (a.tier === '7_rooms_other' && b.tier === '7_rooms_other') {
      return (a.currentIndex ?? 0) - (b.currentIndex ?? 0);
    }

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
  matchBy?: 'id' | 'url_key';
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

const URL_FIELD_CANDIDATES = [
  'url',
  'imageUrl',
  'photoUrl',
  'thumbUrl',
  'src',
  'path',
  'fileName',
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
 * Validates that a captured Agoda Extranet network request is strictly a safe
 * reorder/sort/sequence payload with ZERO delete/remove/trash/room-reassignment semantics.
 */
export function isSafeReorderApiRequest(url: string, body: unknown): boolean {
  const cleanUrl = String(url || '').trim();
  if (!cleanUrl || !body || typeof body !== 'object') return false;
  if (
    /delete|remove|trash|unassign|unlink|detach|room[-_]?assign|map[-_]?room/i.test(
      cleanUrl,
    )
  ) {
    return false;
  }

  let hasUnsafeField = false;
  const inspectSafety = (node: unknown, depth: number) => {
    if (hasUnsafeField || depth > 2 || !node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      if (node.length > 0 && typeof node[0] === 'object') {
        inspectSafety(node[0], depth + 1);
      }
      return;
    }
    for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
      if (
        /^(isDeleted|deleted|deleteIds|removeIds|trashIds|targetRoomId|newRoomId|unlinkRoom)$/i.test(
          k,
        ) ||
        (/^(action|operation|command|type)$/i.test(k) &&
          typeof v === 'string' &&
          /\b(delete|remove|trash|unassign|unlink|detach|move_to_room|reassign_room)\b/i.test(
            v,
          ))
      ) {
        hasUnsafeField = true;
        return;
      }
      if (
        typeof v === 'string' &&
        v.length < 60 &&
        /\b(delete|remove|trash|unassign|unlink|detach)\b/i.test(v)
      ) {
        hasUnsafeField = true;
        return;
      }
      if (v && typeof v === 'object') {
        inspectSafety(v, depth + 1);
      }
    }
  };
  inspectSafety(body, 0);
  if (hasUnsafeField) return false;

  return /order|sequence|sort|rank|photo|image|media|gallery/i.test(cleanUrl) ||
    typeof body === 'object';
}

/**
 * Analyzes a captured JSON payload from Agoda Extranet to determine whether it
 * represents a full-list reorder request suitable for Tier-2 O(1) API replay.
 * Enforces strict 1-to-1 length and set equality by default (`strictExactSet = true`).
 */
export function analyzeCapturedReorderRequest(
  rawBody: unknown,
  targetPhotoIds: string[],
  opts?: { strictExactSet?: boolean; targetPhotoKeys?: string[] },
): CapturedReorderMatch | null {
  if (!rawBody || typeof rawBody !== 'object') return null;
  const strictExactSet = opts?.strictExactSet ?? true;

  const cleanTargetIds = targetPhotoIds
    .map((s) => String(s || '').trim())
    .filter(Boolean);
  const cleanTargetKeys = (opts?.targetPhotoKeys || [])
    .map((k) => normalizePhotoKey(k))
    .filter(Boolean);

  if (cleanTargetIds.length < 3 && cleanTargetKeys.length < 3) return null;

  const targetIdSet = new Set(cleanTargetIds);
  const targetKeySet = new Set(cleanTargetKeys);
  const minRequiredIdLen = strictExactSet
    ? cleanTargetIds.length
    : Math.max(3, Math.floor(cleanTargetIds.length * 0.85));

  let bestMatch: CapturedReorderMatch | null = null;

  const visit = (node: unknown, pathSegments: string[], depth: number) => {
    if (depth > 5 || !node) return;
    if (Array.isArray(node)) {
      if (node.length < 3) return;

      const firstNonNull = node.find((x) => x !== null && x !== undefined);
      if (firstNonNull === undefined) return;

      if (typeof firstNonNull === 'number' || typeof firstNonNull === 'string') {
        if (cleanTargetIds.length < 3 || node.length < minRequiredIdLen) return;
        if (strictExactSet && node.length !== cleanTargetIds.length) return;

        const payloadSet = new Set<string>();
        let hits = 0;
        for (const el of node) {
          const val = String(el).trim();
          if (!val) continue;
          if (!targetIdSet.has(val)) {
            if (strictExactSet) return;
          } else {
            hits += 1;
            payloadSet.add(val);
          }
        }
        if (strictExactSet && payloadSet.size !== targetIdSet.size) return;

        const ratio = hits / cleanTargetIds.length;
        if ((!strictExactSet && ratio >= 0.85) || (strictExactSet && ratio === 1)) {
          const candidate: CapturedReorderMatch = {
            pathSegments,
            kind:
              typeof firstNonNull === 'number'
                ? 'primitive_number'
                : 'primitive_string',
            matchBy: 'id',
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

        if (cleanTargetIds.length >= 3 && (!strictExactSet || node.length === cleanTargetIds.length)) {
          for (const idField of ID_FIELD_CANDIDATES) {
            if (!(idField in sample)) continue;
            const payloadSet = new Set<string>();
            let hits = 0;
            let mismatch = false;
            for (const el of node) {
              if (!el || typeof el !== 'object') {
                mismatch = true;
                break;
              }
              const val = (el as Record<string, unknown>)[idField];
              const strVal =
                val !== undefined && val !== null ? String(val).trim() : '';
              if (!strVal || !targetIdSet.has(strVal)) {
                if (strictExactSet) {
                  mismatch = true;
                  break;
                }
              } else {
                hits += 1;
                payloadSet.add(strVal);
              }
            }
            if (mismatch) continue;
            if (strictExactSet && payloadSet.size !== targetIdSet.size) continue;

            const ratio = hits / cleanTargetIds.length;
            if ((!strictExactSet && ratio >= 0.85) || (strictExactSet && ratio === 1)) {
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
                matchBy: 'id',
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

        if (
          !bestMatch &&
          cleanTargetKeys.length >= 3 &&
          node.length === cleanTargetKeys.length
        ) {
          for (const urlField of URL_FIELD_CANDIDATES) {
            if (!(urlField in sample)) continue;
            const payloadUrlSet = new Set<string>();
            let mismatch = false;
            for (const el of node) {
              if (!el || typeof el !== 'object') {
                mismatch = true;
                break;
              }
              const rawUrl = (el as Record<string, unknown>)[urlField];
              const k = typeof rawUrl === 'string' ? normalizePhotoKey(rawUrl) : '';
              if (!k || !targetKeySet.has(k)) {
                mismatch = true;
                break;
              }
              payloadUrlSet.add(k);
            }
            if (mismatch || payloadUrlSet.size !== targetKeySet.size) continue;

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
            bestMatch = {
              pathSegments,
              kind: 'object_list',
              idField: urlField,
              matchBy: 'url_key',
              orderField,
              orderBase,
              mainField,
              matchedRatio: 1,
            };
            break;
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

  visit(rawBody, [], 0);
  return bestMatch;
}

export function rebuildReorderPayload(
  rawBody: unknown,
  matchInfo: CapturedReorderMatch,
  targetPhotoIds: string[],
  targetPhotoKeys?: string[],
): unknown {
  const cloned = JSON.parse(JSON.stringify(rawBody)) as unknown;
  const cleanTargetIds = targetPhotoIds
    .map((s) => String(s || '').trim())
    .filter(Boolean);
  const cleanTargetKeys = (targetPhotoKeys || [])
    .map((k) => normalizePhotoKey(k))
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
    const isUrlMode = matchInfo.matchBy === 'url_key';
    const extractItemKey = (obj: Record<string, unknown>): string => {
      const raw = obj[idField];
      if (raw === undefined || raw === null) return '';
      return isUrlMode ? normalizePhotoKey(String(raw)) : String(raw).trim();
    };

    const byKey = new Map<string, Record<string, unknown>>();
    for (const el of arrNode) {
      if (!el || typeof el !== 'object') continue;
      const obj = el as Record<string, unknown>;
      const key = extractItemKey(obj);
      if (key && !byKey.has(key)) {
        byKey.set(key, obj);
      }
    }

    const desiredKeys = isUrlMode ? cleanTargetKeys : cleanTargetIds;
    const used = new Set<string>();
    const orderedObjs: Array<Record<string, unknown>> = [];
    for (const tid of desiredKeys) {
      const hit = byKey.get(tid);
      if (hit && !used.has(tid)) {
        orderedObjs.push(hit);
        used.add(tid);
      }
    }
    for (const el of arrNode) {
      if (!el || typeof el !== 'object') continue;
      const obj = el as Record<string, unknown>;
      const key = extractItemKey(obj);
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

export interface ParsedSectionHeading {
  sectionTitle: string;
  expectedCount: number | null;
  kind: AgodaSectionKind;
  baseName: string;
}

export function parseSectionHeadingText(
  rawText: string,
  domSectionIndex: number,
): ParsedSectionHeading {
  const normalized = String(rawText ?? '')
    .replace(/\s+/g, ' ')
    .trim();

  const countMatch = normalized.match(/^(.*?)\s*\(\s*(\d+)\s*\)\s*$/);
  const baseName = (countMatch?.[1] || normalized || '').trim();
  const expectedCount = countMatch?.[2] ? Number(countMatch[2]) : null;

  const isPropertyMatch =
    /ảnh cơ sở lưu trú|ảnh nơi lưu trú|property photos?|hình ảnh chỗ nghỉ|ảnh khách sạn|hotel photos?|main property|tổng quan/i.test(
      normalized,
    );

  const isRoomMatch =
    /ảnh phòng|room photos?|hạng phòng|phòng ngủ|deluxe|suite|standard|superior|studio|villa|family|twin|double|king|queen/i.test(
      normalized,
    );

  const kind: AgodaSectionKind =
    isRoomMatch && !isPropertyMatch
      ? 'room'
      : isPropertyMatch || (!normalized && domSectionIndex === 0)
        ? 'property'
        : 'room';

  const fallbackTitle =
    kind === 'property'
      ? expectedCount !== null
        ? `Ảnh cơ sở lưu trú (${expectedCount})`
        : 'Ảnh cơ sở lưu trú / Tòa nhà & Dịch vụ'
      : `Hạng phòng #${domSectionIndex + 1}`;

  return {
    sectionTitle: normalized || fallbackTitle,
    expectedCount: Number.isFinite(expectedCount) ? expectedCount : null,
    kind,
    baseName:
      baseName ||
      (kind === 'property'
        ? 'Ảnh cơ sở lưu trú / Tòa nhà & Dịch vụ'
        : `Hạng phòng #${domSectionIndex + 1}`),
  };
}

export function buildSectionId(
  kind: AgodaSectionKind,
  domSectionIndex: number,
  baseName: string,
): string {
  if (kind === 'property' && domSectionIndex === 0) {
    return 'property_main';
  }
  const slug = String(baseName || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 32);
  if (kind === 'property') {
    return `property_${domSectionIndex}_${slug || 'section'}`;
  }
  return `room_${domSectionIndex}_${slug || 'type'}`;
}

export function normalizeRoomTierOrder(
  rawOrder?: AgodaRoomTierKey[],
): AgodaRoomTierKey[] {
  const result: AgodaRoomTierKey[] = [];
  if (Array.isArray(rawOrder)) {
    for (const k of rawOrder) {
      if (VALID_ROOM_TIERS.has(k) && !result.includes(k)) {
        result.push(k);
      }
    }
  }
  for (const def of DEFAULT_AGODA_ROOM_TIER_ORDER) {
    if (!result.includes(def)) {
      result.push(def);
    }
  }
  return result;
}

export function buildAgodaRoomBatchRankingPrompt(
  batchItems: Array<{ batchIndex: number }> | number,
  roomTitle = 'Guest Room',
): string {
  const itemCount =
    typeof batchItems === 'number' ? batchItems : batchItems.length;
  return [
    `Classify all ${itemCount} photos of hotel room "${roomTitle}" indexed [0]..[${itemCount - 1}] into 4 priority tiers for Agoda room gallery ordering (wide main bed shot first, bathroom last).`,
    'Tiers (`t`):',
    '- "room_1_bedroom_wide": Wide-angle full overview of the main bed & bedroom (bright, straight lines, clean minimalist room = lowest `s` 5..25 so it becomes Room Main Photo #1).',
    '- "room_2_living_kitchen": Separate living area, sofa, dining table, kitchenette, or work desk corner inside this room.',
    '- "room_3_view_balcony": Window view, balcony, terrace, city/ocean view photographed from inside the room.',
    '- "room_4_bathroom_other": Bathroom, shower, toilet, vanity sink, bathtub, toiletries, or close-up detail shots (always ranked last).',
    'Output JSON ONLY as a compact array `[{"i":0,"t":"room_1_bedroom_wide","s":10,"n":false,"r":"wide bright bed"}]`:',
    '- `i`: integer index `[i]`',
    '- `t`: one of `"room_1_bedroom_wide" | "room_2_living_kitchen" | "room_3_view_balcony" | "room_4_bathroom_other"` (or 1..4)',
    '- `s`: priority score integer `1..99` WITHIN that tier (SMALLER `s` = placed EARLIER / cleaner wide-angle shot)',
    '- `n`: boolean (`true` only if dark/night dim room lighting, else `false`)',
    '- `r`: very short 3-6 word note',
  ].join('\n');
}

export interface DecodedAgodaRoomAiRow {
  roomTier: AgodaRoomTierKey;
  subScore: number;
  isNightShot: boolean;
  reason: string;
}

function normalizeRoomTierKey(raw: unknown): AgodaRoomTierKey {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    const idx = Math.min(4, Math.max(1, Math.round(raw))) - 1;
    return DEFAULT_AGODA_ROOM_TIER_ORDER[idx];
  }
  const s = String(raw ?? '')
    .trim()
    .toLowerCase();
  if (VALID_ROOM_TIERS.has(s as AgodaRoomTierKey)) {
    return s as AgodaRoomTierKey;
  }
  if (/^1|bedroom|bed|main/.test(s)) return 'room_1_bedroom_wide';
  if (/^2|living|kitchen|sofa|desk|dining/.test(s)) {
    return 'room_2_living_kitchen';
  }
  if (/^3|view|balcony|terrace|window/.test(s)) return 'room_3_view_balcony';
  return 'room_4_bathroom_other';
}

export function decodeCompactAgodaRoomAiRows(
  rawJsonOrText: unknown,
  batchSize: number,
): Map<number, DecodedAgodaRoomAiRow> {
  const result = new Map<number, DecodedAgodaRoomAiRow>();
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

    const roomTier = normalizeRoomTierKey(r.t ?? r.roomTier ?? r.tier);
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

    result.set(idx, { roomTier, subScore, isNightShot, reason });
  }

  return result;
}

export function computeRoomSectionRankedOrder(
  photos: AgodaPhotoItem[],
  roomTierOrder?: AgodaRoomTierKey[],
): AgodaPhotoItem[] {
  const effectiveOrder = normalizeRoomTierOrder(roomTierOrder);
  const rankMap = new Map<AgodaRoomTierKey, number>(
    effectiveOrder.map((k, idx) => [k, idx]),
  );

  const sorted = [...photos].sort((a, b) => {
    const pinA = a.manualPinnedMain ? 0 : 1;
    const pinB = b.manualPinnedMain ? 0 : 1;
    if (pinA !== pinB) return pinA - pinB;

    const rA = rankMap.get(a.roomTier || 'room_4_bathroom_other') ?? 99;
    const rB = rankMap.get(b.roomTier || 'room_4_bathroom_other') ?? 99;
    if (rA !== rB) return rA - rB;

    const roomTierA = a.roomTier || 'room_4_bathroom_other';
    const roomTierB = b.roomTier || 'room_4_bathroom_other';
    if (
      roomTierA === 'room_4_bathroom_other' &&
      roomTierB === 'room_4_bathroom_other'
    ) {
      return (a.currentIndex ?? 0) - (b.currentIndex ?? 0);
    }

    const nightA = a.isNightShot ? 1 : 0;
    const nightB = b.isNightShot ? 1 : 0;
    if (nightA !== nightB) return nightA - nightB;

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

export interface SectionMoveVerification {
  moved: boolean;
  beforeIndex: number;
  afterIndex: number;
  exactMatch: boolean;
}

export function verifySectionMoveSuccess(
  beforeKeys: string[],
  afterKeys: string[],
  movedKey: string,
  targetIdx: number,
): SectionMoveVerification {
  const beforeIndex = beforeKeys.indexOf(movedKey);
  const afterIndex = afterKeys.indexOf(movedKey);
  const exactMatch = afterIndex === targetIdx && afterIndex !== -1;

  if (beforeIndex === -1 || afterIndex === -1) {
    return {
      moved: false,
      beforeIndex,
      afterIndex,
      exactMatch: false,
    };
  }

  const orderChanged = beforeKeys.join('|') !== afterKeys.join('|');
  const closerToTarget =
    Math.abs(afterIndex - targetIdx) < Math.abs(beforeIndex - targetIdx);
  const moved =
    orderChanged &&
    (exactMatch || closerToTarget || beforeIndex !== afterIndex);

  return {
    moved,
    beforeIndex,
    afterIndex,
    exactMatch,
  };
}

/**
 * Rewrites Agoda CDN resize query parameters (`?s=...`) to lightweight `s=320x240`
 * for ultra-fast Contact Sheet AI downloading.
 */
export function optimizeAgodaThumbUrlForAi(rawUrl: string): string {
  const clean = String(rawUrl || '').trim();
  if (!clean) return '';
  try {
    const parsed = new URL(clean);
    const host = parsed.hostname.toLowerCase();
    const isAgodaCdn =
      host.includes('agoda.net') ||
      host.includes('bstatic.com') ||
      /\/hotelimages\//i.test(parsed.pathname);
    if (!isAgodaCdn) return clean;

    if (parsed.searchParams.has('s')) {
      parsed.searchParams.set('s', '320x240');
    } else if (/\/hotelimages\//i.test(parsed.pathname)) {
      parsed.searchParams.set('s', '320x240');
    }
    return parsed.toString();
  } catch {
    return clean;
  }
}

/**
 * Composes up to `cols x rows` (default 5x4 = 20) lightweight thumbnail buffers
 * into a single labeled Contact Sheet JPEG (`1500x900` max) with crisp `#1..#N` badges.
 */
export async function buildContactSheetJpeg(
  tiles: Array<Buffer | null>,
  options?: {
    cols?: number;
    tileWidth?: number;
    tileHeight?: number;
    quality?: number;
  },
): Promise<Buffer> {
  const cols = Math.max(1, options?.cols ?? 5);
  const tileW = Math.max(160, options?.tileWidth ?? 300);
  const tileH = Math.max(120, options?.tileHeight ?? 225);
  const quality = Math.min(90, Math.max(50, options?.quality ?? 70));
  const safeCount = Math.max(1, tiles.length);
  const rows = Math.max(1, Math.ceil(safeCount / cols));
  const sheetW = cols * tileW;
  const sheetH = rows * tileH;

  const placeholderTile = await sharp({
    create: {
      width: tileW,
      height: tileH,
      channels: 3,
      background: { r: 30, g: 41, b: 59 },
    },
  })
    .jpeg({ quality: 60 })
    .toBuffer();

  const composites: OverlayOptions[] = [];

  for (let i = 0; i < tiles.length; i++) {
    const col = i % cols;
    const row = Math.floor(i / cols);
    const left = col * tileW;
    const top = row * tileH;

    let normalizedTile = placeholderTile;
    const rawBuf = tiles[i];
    if (rawBuf && rawBuf.length > 0) {
      try {
        normalizedTile = await sharp(rawBuf)
          .rotate()
          .resize(tileW, tileH, { fit: 'cover', position: 'centre' })
          .jpeg({ quality })
          .toBuffer();
      } catch {
        normalizedTile = placeholderTile;
      }
    }

    composites.push({ input: normalizedTile, left, top });

    const labelNum = i + 1;
    const badgeSvg = Buffer.from(
      `<svg xmlns="http://www.w3.org/2000/svg" width="66" height="30">
        <rect x="0" y="0" width="66" height="30" rx="6" fill="rgba(0,0,0,0.82)" stroke="rgba(255,255,255,0.65)" stroke-width="1.5"/>
        <text x="33" y="21" font-family="Arial,Helvetica,sans-serif" font-size="16" font-weight="bold" fill="#FFFFFF" text-anchor="middle">#${labelNum}</text>
      </svg>`,
    );
    composites.push({ input: badgeSvg, left: left + 6, top: top + 6 });
  }

  return sharp({
    create: {
      width: sheetW,
      height: sheetH,
      channels: 3,
      background: { r: 15, g: 23, b: 42 },
    },
  })
    .composite(composites)
    .jpeg({ quality, mozjpeg: true })
    .toBuffer();
}

export function buildAgodaContactSheetPrompt(
  tileCount: number,
  cols = 5,
): string {
  return [
    `This image is a ${cols}-column Contact Sheet grid containing ${tileCount} numbered hotel/property photos labeled #1 to #${tileCount} in their top-left corners (left-to-right, top-to-bottom).`,
    'Classify EVERY labeled tile `#1`..`#' + tileCount + '` into 7 priority tiers from OUTSIDE to INSIDE for Agoda Extranet main gallery ordering:',
    '- `1` (`1_building_full`): Full exterior view of the entire building from street/outside. Bright clear daytime full building = lowest `s` (5..25). Mark `n: 1` if nighttime.',
    '- `2` (`2_facade_entrance`): Closer street facade, main entrance door, signboard/logo.',
    '- `3` (`3_exterior_scenic`): City skyline, ocean/harbor/bridge view from high floor, neighborhood street.',
    '- `4` (`4_lobby_public`): Reception desk, main waiting lobby, elevator hall, public corridor.',
    '- `5` (`5_onsite_facilities`): Gym/fitness, pool, laundry room, coworking/meeting room, rooftop lounge.',
    '- `6` (`6_dining_services`): Cafe, breakfast area, restaurant, bar, convenience store.',
    '- `7` (`7_rooms_other`): Guest bedrooms, beds, living rooms, kitchens, bathrooms, or close-up detail shots (lowest priority).',
    `Output STRICT JSON array ONLY with ${tileCount} objects: [{"index":1,"tier":1,"s":10,"n":0,"r":"day full building"}, ...]`,
    '- `index`: integer `1..' + tileCount + '` matching the `#index` badge',
    '- `tier`: integer `1..7`',
    '- `s`: priority score `1..99` WITHIN that tier (SMALLER `s` = wider/brighter/cleaner, placed EARLIER)',
    '- `n`: integer `0` or `1` (`1` only if clearly dark/night exterior)',
    '- `r`: 2-5 word note',
  ].join('\n');
}

export function buildAgodaRoomContactSheetPrompt(
  tileCount: number,
  roomTitle = 'Guest Room',
  cols = 5,
): string {
  return [
    `This image is a ${cols}-column Contact Sheet grid containing ${tileCount} numbered photos of room "${roomTitle}", labeled #1 to #${tileCount} in top-left corners.`,
    'Classify EVERY tile `#1`..`#' + tileCount + '` into 4 room priority tiers (wide main bed shot first, bathroom last):',
    '- `1` (`room_1_bedroom_wide`): Wide-angle overview of main bed & bedroom (best candidate for Room Main Photo #1).',
    '- `2` (`room_2_living_kitchen`): Living/sofa seating, dining area, kitchenette, or work desk.',
    '- `3` (`room_3_view_balcony`): Window view, balcony, terrace photographed from inside room.',
    '- `4` (`room_4_bathroom_other`): Bathroom, shower, toilet, vanity sink, bathtub, or tight details.',
    `Output STRICT JSON array ONLY with ${tileCount} objects: [{"index":1,"tier":1,"s":10,"n":0,"r":"wide bright bed"}, ...]`,
    '- `index`: integer `1..' + tileCount + '` matching `#index` badge',
    '- `tier`: integer `1..4`',
    '- `s`: priority score `1..99` WITHIN that tier (SMALLER `s` = cleaner/wider)',
    '- `n`: `0` or `1` (`1` if dim night shot)',
    '- `r`: 2-5 word note',
  ].join('\n');
}

export function decodeContactSheetAgodaAiRows(
  rawJsonOrText: unknown,
  tileCount: number,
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

  const parsedIndices: number[] = [];
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    const r = row as Record<string, unknown>;
    const rawNum = Number(r.index ?? r.num ?? r.tile ?? r.i ?? r.idx);
    if (Number.isInteger(rawNum)) parsedIndices.push(rawNum);
  }
  const isZeroBased = parsedIndices.includes(0) && !parsedIndices.includes(tileCount);

  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    const r = row as Record<string, unknown>;
    const rawNum = Number(r.index ?? r.num ?? r.tile ?? r.i ?? r.idx);
    if (!Number.isInteger(rawNum)) continue;
    const idx = isZeroBased ? rawNum : rawNum - 1;
    if (idx < 0 || idx >= tileCount) continue;

    const tier = normalizeTierKey(r.tier ?? r.t ?? r.category);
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

export function decodeContactSheetAgodaRoomAiRows(
  rawJsonOrText: unknown,
  tileCount: number,
): Map<number, DecodedAgodaRoomAiRow> {
  const result = new Map<number, DecodedAgodaRoomAiRow>();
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

  const parsedIndices: number[] = [];
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    const r = row as Record<string, unknown>;
    const rawNum = Number(r.index ?? r.num ?? r.tile ?? r.i ?? r.idx);
    if (Number.isInteger(rawNum)) parsedIndices.push(rawNum);
  }
  const isZeroBased = parsedIndices.includes(0) && !parsedIndices.includes(tileCount);

  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    const r = row as Record<string, unknown>;
    const rawNum = Number(r.index ?? r.num ?? r.tile ?? r.i ?? r.idx);
    if (!Number.isInteger(rawNum)) continue;
    const idx = isZeroBased ? rawNum : rawNum - 1;
    if (idx < 0 || idx >= tileCount) continue;

    const roomTier = normalizeRoomTierKey(r.tier ?? r.roomTier ?? r.t);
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

    result.set(idx, { roomTier, subScore, isNightShot, reason });
  }

  return result;
}

export interface TailSkipBoundaryResult {
  activeLimit: number;
  skippedTailCount: number;
  tailTierLabel: string;
}

/**
 * Computes how many trailing items belong to the lowest-priority tier (e.g. `7_rooms_other`
 * or `room_4_bathroom_other`) and therefore will naturally settle at the bottom of the
 * section without needing any mouse drag operations.
 */
export function computeTailSkipBoundary<
  T extends {
    tier: AgodaPhotoTierKey;
    roomTier?: AgodaRoomTierKey;
    manualPinnedMain?: boolean;
  },
>(
  orderedItems: T[],
  kind: AgodaSectionKind,
  tierOrder?: AgodaPhotoTierKey[],
  roomTierOrder?: AgodaRoomTierKey[],
): TailSkipBoundaryResult {
  if (!Array.isArray(orderedItems) || orderedItems.length === 0) {
    return {
      activeLimit: 0,
      skippedTailCount: 0,
      tailTierLabel: '',
    };
  }

  if (kind === 'room') {
    const normalizedRoom = normalizeRoomTierOrder(roomTierOrder);
    const lastRoomTier = normalizedRoom[normalizedRoom.length - 1];
    const tailTierLabel =
      AGODA_ROOM_TIER_META[lastRoomTier]?.shortLabelVi || lastRoomTier;

    let activeLimit = orderedItems.length;
    while (activeLimit > 1) {
      const item = orderedItems[activeLimit - 1];
      const rt = item.roomTier || 'room_4_bathroom_other';
      if (item.manualPinnedMain || rt !== lastRoomTier) {
        break;
      }
      activeLimit -= 1;
    }

    return {
      activeLimit,
      skippedTailCount: orderedItems.length - activeLimit,
      tailTierLabel,
    };
  }

  const normalizedProp = normalizeTierOrder(tierOrder);
  const lastPropTier = normalizedProp[normalizedProp.length - 1];
  const tailTierLabel =
    AGODA_TIER_META[lastPropTier]?.shortLabelVi || lastPropTier;

  let activeLimit = orderedItems.length;
  while (activeLimit > 1) {
    const item = orderedItems[activeLimit - 1];
    if (item.manualPinnedMain || item.tier !== lastPropTier) {
      break;
    }
    activeLimit -= 1;
  }

  return {
    activeLimit,
    skippedTailCount: orderedItems.length - activeLimit,
    tailTierLabel,
  };
}

/**
 * Normalizes either a raw image URL string or an item containing `canonicalUrlKey` /
 * `thumbUrl` into a single stable 1-to-1 Agoda key (strips protocol, resize query `?s=...`,
 * hashes, and CDN shard prefix `pix8.` / `q-xx.` -> `pix.`).
 */
export function normalizePhotoKey(
  rawOrItem:
    | string
    | { canonicalUrlKey?: string; thumbUrl?: string }
    | null
    | undefined,
): string {
  if (!rawOrItem) return '';
  if (typeof rawOrItem === 'string') {
    return normalizeAgodaImageKey(rawOrItem);
  }
  const source = rawOrItem.canonicalUrlKey || rawOrItem.thumbUrl || '';
  return normalizeAgodaImageKey(source);
}

export interface StrictTargetVerification {
  exactMatch: boolean;
  actualIndex: number;
  firstBrokenPrefixIdx: number;
}

/**
 * Strictly verifies that `targetPhotoKeys[targetIdx]` sits at `afterKeys[targetIdx]`
 * AND that every previously locked prefix position `0 .. targetIdx - 1` remained intact.
 */
export function verifyStrictTargetMove(
  afterKeys: string[],
  targetPhotoKeys: string[],
  targetIdx: number,
): StrictTargetVerification {
  const desiredKey = targetPhotoKeys[targetIdx] || '';
  const actualIndex = desiredKey ? afterKeys.indexOf(desiredKey) : -1;

  let firstBrokenPrefixIdx = -1;
  for (let k = 0; k < targetIdx; k++) {
    if ((afterKeys[k] || '') !== (targetPhotoKeys[k] || '')) {
      firstBrokenPrefixIdx = k;
      break;
    }
  }

  const exactMatch =
    Boolean(desiredKey) &&
    actualIndex === targetIdx &&
    afterKeys[targetIdx] === desiredKey &&
    firstBrokenPrefixIdx === -1;

  return {
    exactMatch,
    actualIndex,
    firstBrokenPrefixIdx,
  };
}

export interface DirectionalDropPoint {
  startX: number;
  startY: number;
  nudgeX: number;
  nudgeY: number;
  dropX: number;
  dropY: number;
  direction: 'backward' | 'forward';
}

/**
 * Computes native 1:1 viewport drag coordinates avoiding the top-left selection checkbox
 * (`startX = left + 0.55*w, startY = top + 0.60*h`) and picking left-half (`0.28`) when
 * pulling backward (`fromIdx > targetIdx`) or right-half (`0.72`) when pushing forward (`fromIdx < targetIdx`).
 */
export function computeDirectionalDropPoint(
  srcRect: { left: number; top: number; width: number; height: number },
  dstRect: { left: number; top: number; width: number; height: number },
  fromIdx: number,
  targetIdx: number,
  attemptIdx = 0,
  insertSide?: 'before' | 'after',
): DirectionalDropPoint {
  const startX = srcRect.left + srcRect.width * 0.55;
  const startY = srcRect.top + srcRect.height * 0.6;

  const direction: 'backward' | 'forward' =
    insertSide === 'before'
      ? 'backward'
      : insertSide === 'after'
        ? 'forward'
        : fromIdx > targetIdx
          ? 'backward'
          : 'forward';

  const backwardRatios = [0.28, 0.2, 0.36];
  const forwardRatios = [0.72, 0.8, 0.64];
  const ratio =
    direction === 'backward'
      ? backwardRatios[Math.abs(attemptIdx) % backwardRatios.length]
      : forwardRatios[Math.abs(attemptIdx) % forwardRatios.length];

  const dropX = dstRect.left + dstRect.width * ratio;
  const dropY = dstRect.top + dstRect.height * 0.55;

  const dx = dropX - startX;
  const dy = dropY - startY;
  const dist = Math.hypot(dx, dy) || 1;
  const nudgeDist = 10;
  const nudgeX = startX + (dx / dist) * nudgeDist;
  const nudgeY = startY + (dy / dist) * nudgeDist;

  return {
    startX,
    startY,
    nudgeX,
    nudgeY,
    dropX,
    dropY,
    direction,
  };
}

export interface SectionOrderAuditResult {
  exactMatches: number;
  total: number;
  isMainMatched: boolean;
  mismatchedIndices: number[];
}

export function auditSectionOrderMatch(
  finalDomKeys: string[],
  targetPhotoKeys: string[],
): SectionOrderAuditResult {
  const total = targetPhotoKeys.length;
  let exactMatches = 0;
  const mismatchedIndices: number[] = [];

  for (let i = 0; i < total; i++) {
    const domKey = normalizePhotoKey(finalDomKeys[i] || '');
    const expectedKey = normalizePhotoKey(targetPhotoKeys[i] || '');
    if (domKey && expectedKey && domKey === expectedKey) {
      exactMatches += 1;
    } else {
      mismatchedIndices.push(i);
    }
  }

  const isMainMatched =
    total > 0 &&
    Boolean(finalDomKeys[0]) &&
    normalizePhotoKey(finalDomKeys[0]) === normalizePhotoKey(targetPhotoKeys[0]);

  return {
    exactMatches,
    total,
    isMainMatched,
    mismatchedIndices,
  };
}

export interface LisPlanSummary {
  lisKeys: string[];
  lisSet: Set<string>;
  keysToMove: string[];
  totalComparable: number;
}

/**
 * Computes the Longest Increasing Subsequence (O(N log N)) of `liveKeys` ranked
 * by `targetPhotoKeys`. Anchors inside `lisKeys` already sit in correct relative
 * order and stay untouched; only `keysToMove` need to be dragged (`targetPhotoKeys[0]`
 * first if not already anchored).
 */
export function computeLisAnchorPlan(
  liveKeys: string[],
  targetPhotoKeys: string[],
): LisPlanSummary {
  const targetRank = new Map<string, number>();
  const normalizedTarget: string[] = [];
  for (const raw of targetPhotoKeys) {
    const k = normalizePhotoKey(raw);
    if (k && !targetRank.has(k)) {
      targetRank.set(k, normalizedTarget.length);
      normalizedTarget.push(k);
    }
  }

  const seq: Array<{ key: string; rank: number }> = [];
  const seenLive = new Set<string>();
  for (const raw of liveKeys) {
    const k = normalizePhotoKey(raw);
    if (!k || seenLive.has(k)) continue;
    const r = targetRank.get(k);
    if (r === undefined) continue;
    seenLive.add(k);
    seq.push({ key: k, rank: r });
  }

  const m = seq.length;
  const tails: number[] = [];
  const tailIndices: number[] = [];
  const prevIdx = new Array<number>(m).fill(-1);

  for (let i = 0; i < m; i++) {
    const r = seq[i].rank;
    let lo = 0;
    let hi = tails.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (tails[mid] < r) {
        lo = mid + 1;
      } else {
        hi = mid;
      }
    }
    tails[lo] = r;
    tailIndices[lo] = i;
    if (lo > 0) {
      prevIdx[i] = tailIndices[lo - 1];
    }
  }

  const lisKeys: string[] = [];
  if (tailIndices.length > 0) {
    let cur = tailIndices[tailIndices.length - 1];
    while (cur !== -1) {
      lisKeys.push(seq[cur].key);
      cur = prevIdx[cur];
    }
    lisKeys.reverse();
  }

  const lisSet = new Set(lisKeys);
  const keysToMove: string[] = [];
  if (
    normalizedTarget.length > 0 &&
    seenLive.has(normalizedTarget[0]) &&
    !lisSet.has(normalizedTarget[0])
  ) {
    keysToMove.push(normalizedTarget[0]);
  }
  for (let i = 1; i < normalizedTarget.length; i++) {
    const k = normalizedTarget[i];
    if (seenLive.has(k) && !lisSet.has(k)) {
      keysToMove.push(k);
    }
  }

  return {
    lisKeys,
    lisSet,
    keysToMove,
    totalComparable: m,
  };
}

export interface LisMoveInstruction {
  moveKey: string;
  fromIdx: number;
  alreadyOrdered: boolean;
  anchorKey: string;
  anchorIdx: number;
  prevAnchorKey: string | null;
  nextAnchorKey: string | null;
  insertSide: 'before' | 'after';
  direction: 'backward' | 'forward';
}

export function computeNextLisMoveInstruction(
  liveKeys: string[],
  targetPhotoKeys: string[],
  anchorSet: Set<string>,
  moveKey: string,
): LisMoveInstruction | null {
  const targetRank = new Map<string, number>();
  let rankIdx = 0;
  for (const raw of targetPhotoKeys) {
    const k = normalizePhotoKey(raw);
    if (k && !targetRank.has(k)) {
      targetRank.set(k, rankIdx++);
    }
  }

  const normLive = liveKeys.map((k) => normalizePhotoKey(k));
  const moveKeyNorm = normalizePhotoKey(moveKey);
  const fromIdx = normLive.indexOf(moveKeyNorm);
  const moveRank = targetRank.get(moveKeyNorm);
  if (fromIdx === -1 || moveRank === undefined) {
    return null;
  }

  let prevAnchorKey: string | null = null;
  let prevAnchorIdx = -1;
  let bestPrevRank = -1;

  let nextAnchorKey: string | null = null;
  let nextAnchorIdx = -1;
  let bestNextRank = Infinity;

  for (let i = 0; i < normLive.length; i++) {
    const k = normLive[i];
    if (!anchorSet.has(k)) continue;
    const r = targetRank.get(k);
    if (r === undefined) continue;
    if (r < moveRank && r > bestPrevRank) {
      bestPrevRank = r;
      prevAnchorKey = k;
      prevAnchorIdx = i;
    } else if (r > moveRank && r < bestNextRank) {
      bestNextRank = r;
      nextAnchorKey = k;
      nextAnchorIdx = i;
    }
  }

  if (prevAnchorIdx !== -1 && fromIdx < prevAnchorIdx) {
    return {
      moveKey: moveKeyNorm,
      fromIdx,
      alreadyOrdered: false,
      anchorKey: prevAnchorKey!,
      anchorIdx: prevAnchorIdx,
      prevAnchorKey,
      nextAnchorKey,
      insertSide: 'after',
      direction: 'forward',
    };
  }

  if (nextAnchorIdx !== -1 && fromIdx > nextAnchorIdx) {
    return {
      moveKey: moveKeyNorm,
      fromIdx,
      alreadyOrdered: false,
      anchorKey: nextAnchorKey!,
      anchorIdx: nextAnchorIdx,
      prevAnchorKey,
      nextAnchorKey,
      insertSide: 'before',
      direction: 'backward',
    };
  }

  const fallbackAnchorKey = nextAnchorKey || prevAnchorKey || '';
  const fallbackAnchorIdx =
    nextAnchorIdx !== -1 ? nextAnchorIdx : prevAnchorIdx;

  return {
    moveKey: moveKeyNorm,
    fromIdx,
    alreadyOrdered: true,
    anchorKey: fallbackAnchorKey,
    anchorIdx: fallbackAnchorIdx,
    prevAnchorKey,
    nextAnchorKey,
    insertSide: nextAnchorKey ? 'before' : 'after',
    direction: 'backward',
  };
}

export interface LisMoveVerification {
  ok: boolean;
  moved: boolean;
  actualIndex: number;
  anchorsIntact: boolean;
}

export function verifyLisAnchorMove(
  afterKeys: string[],
  targetPhotoKeys: string[],
  anchorSet: Set<string>,
  moveKey: string,
  fromIdx: number,
  prevAnchorKey: string | null,
  nextAnchorKey: string | null,
): LisMoveVerification {
  const targetRank = new Map<string, number>();
  let rankIdx = 0;
  for (const raw of targetPhotoKeys) {
    const k = normalizePhotoKey(raw);
    if (k && !targetRank.has(k)) {
      targetRank.set(k, rankIdx++);
    }
  }

  const normAfter = afterKeys.map((k) => normalizePhotoKey(k));
  const moveKeyNorm = normalizePhotoKey(moveKey);
  const actualIndex = normAfter.indexOf(moveKeyNorm);

  let anchorsIntact = true;
  let lastAnchorRank = -1;
  for (const k of normAfter) {
    if (!anchorSet.has(k)) continue;
    const r = targetRank.get(k);
    if (r === undefined) continue;
    if (r <= lastAnchorRank) {
      anchorsIntact = false;
      break;
    }
    lastAnchorRank = r;
  }

  const prevNorm = prevAnchorKey ? normalizePhotoKey(prevAnchorKey) : null;
  const nextNorm = nextAnchorKey ? normalizePhotoKey(nextAnchorKey) : null;
  const prevIdx = prevNorm ? normAfter.indexOf(prevNorm) : -1;
  const nextIdx = nextNorm ? normAfter.indexOf(nextNorm) : -1;

  const afterPrevOk = !prevNorm || (prevIdx !== -1 && prevIdx < actualIndex);
  const beforeNextOk = !nextNorm || (nextIdx !== -1 && actualIndex < nextIdx);

  const ok =
    actualIndex !== -1 && anchorsIntact && afterPrevOk && beforeNextOk;
  const moved = actualIndex !== -1 && actualIndex !== fromIdx;

  return {
    ok,
    moved,
    actualIndex,
    anchorsIntact,
  };
}

export class AgodaStepTimeoutError extends Error {
  readonly stepLabel: string;
  readonly timeoutMs: number;

  constructor(stepLabel: string, timeoutMs: number) {
    super(
      `Thao tác "${stepLabel}" quá thời gian chờ (${timeoutMs}ms) và đã được ngắt an toàn để chống treo trình duyệt.`,
    );
    this.name = 'AgodaStepTimeoutError';
    this.stepLabel = stepLabel;
    this.timeoutMs = timeoutMs;
  }
}

/**
 * Wraps an async step with a hard watchdog timeout and optional AbortSignal
 * so a stalled CDP or DOM command breaks cleanly instead of hanging forever.
 */
export async function runWithStepWatchdog<T>(
  stepLabel: string,
  timeoutMs: number,
  fn: () => Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  if (signal?.aborted) {
    throw new Error('__STOPPED__');
  }

  let timer: ReturnType<typeof setTimeout> | null = null;
  let onAbort: (() => void) | null = null;

  const taskPromise = Promise.resolve().then(() => fn());
  // Ngăn lỗi UnhandledRejection nếu timeout hoặc abort xảy ra trước khi task hoàn tất
  taskPromise.catch(() => undefined);

  const racePromises: Array<Promise<T>> = [taskPromise];

  if (timeoutMs > 0) {
    racePromises.push(
      new Promise<T>((_resolve, reject) => {
        timer = setTimeout(() => {
          reject(new AgodaStepTimeoutError(stepLabel, timeoutMs));
        }, timeoutMs);
      }),
    );
  }

  if (signal) {
    racePromises.push(
      new Promise<T>((_resolve, reject) => {
        onAbort = () => reject(new Error('__STOPPED__'));
        signal.addEventListener('abort', onAbort, { once: true });
      }),
    );
  }

  try {
    return await Promise.race(racePromises);
  } finally {
    if (timer) clearTimeout(timer);
    if (signal && onAbort) {
      signal.removeEventListener('abort', onAbort);
    }
  }
}
