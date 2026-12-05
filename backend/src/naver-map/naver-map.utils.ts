import sharp from 'sharp';

export interface ParsedNaverInput {
  rawInput: string;
  isUrl: boolean;
  keyword: string;
  placeId?: string;
  normalizedUrl?: string;
  zoomLevel?: number;
}

const ORIGIN_SHIFT = 20037508.342789244;

export function parseNaverInput(rawInput: string): ParsedNaverInput {
  const trimmed = (rawInput || '').trim();
  if (!trimmed) {
    return { rawInput: '', isUrl: false, keyword: '' };
  }

  const looksLikeUrl = /^https?:\/\/(m\.)?map\.naver\.com/i.test(trimmed);
  if (!looksLikeUrl) {
    return {
      rawInput: trimmed,
      isUrl: false,
      keyword: trimmed,
    };
  }

  try {
    const parsed = new URL(trimmed);
    const pathname = parsed.pathname || '';

    const placeMatch = pathname.match(/\/place\/(\d+)/i);
    const placeId = placeMatch?.[1];

    let keyword = '';
    const searchMatch = pathname.match(/\/(?:p|v5)\/search\/([^/?#]+)/i);
    if (searchMatch?.[1]) {
      try {
        keyword = decodeURIComponent(searchMatch[1]).replace(/\+/g, ' ').trim();
      } catch {
        keyword = searchMatch[1].trim();
      }
    }

    if (!keyword && parsed.searchParams.has('query')) {
      keyword = (parsed.searchParams.get('query') || '').trim();
    }

    const zoomLevel = extractZoomFromNaverUrl(trimmed);

    return {
      rawInput: trimmed,
      isUrl: true,
      keyword,
      placeId,
      normalizedUrl: parsed.toString(),
      zoomLevel,
    };
  } catch {
    return {
      rawInput: trimmed,
      isUrl: false,
      keyword: trimmed,
    };
  }
}

export function extractZoomFromNaverUrl(url: string): number | undefined {
  try {
    const parsed = new URL(url);
    const cParam = parsed.searchParams.get('c');
    if (!cParam) return undefined;
    const firstPart = Number(cParam.split(',')[0]);
    if (Number.isFinite(firstPart) && firstPart > 0) {
      return firstPart;
    }
    return undefined;
  } catch {
    return undefined;
  }
}

export function parseCoordValue(val: unknown): number | undefined {
  if (typeof val === 'number') {
    return Number.isFinite(val) && val !== 0 ? val : undefined;
  }
  if (typeof val === 'string') {
    const n = Number(val.trim());
    return Number.isFinite(n) && n !== 0 ? n : undefined;
  }
  return undefined;
}

export function isValidKoreaWgs84(lng: number, lat: number): boolean {
  return lng > 124 && lng < 132 && lat > 33 && lat < 39;
}

export function mercatorToWgs84(
  x: number,
  y: number,
): { lng: number; lat: number } {
  const lng = (x / ORIGIN_SHIFT) * 180.0;
  let lat = (y / ORIGIN_SHIFT) * 180.0;
  lat =
    (180.0 / Math.PI) *
    (2 * Math.atan(Math.exp((lat * Math.PI) / 180.0)) - Math.PI / 2.0);
  return { lng, lat };
}

export function wgs84ToMercator(
  lng: number,
  lat: number,
): { x: string; y: string } {
  const x = (lng * ORIGIN_SHIFT) / 180.0;
  const y =
    (Math.log(Math.tan(((90 + lat) * Math.PI) / 360.0)) / (Math.PI / 180.0)) *
    (ORIGIN_SHIFT / 180.0);
  return { x: x.toFixed(7), y: y.toFixed(7) };
}

/**
 * Chuẩn hóa tọa độ (x/lng, y/lat) về WGS84 hợp lệ tại Hàn Quốc (124<lng<132, 33<lat<39),
 * tự động quy đổi từ Web Mercator EPSG:3857 nếu x/y > 1,000,000.
 */
export function normalizeKoreaCoords(
  rawX: unknown,
  rawY: unknown,
): { lat: number; lng: number } | null {
  const nx = parseCoordValue(rawX);
  const ny = parseCoordValue(rawY);
  if (nx === undefined || ny === undefined) return null;

  if (Math.abs(nx) > 1000000 || Math.abs(ny) > 1000000) {
    const converted = mercatorToWgs84(nx, ny);
    if (isValidKoreaWgs84(converted.lng, converted.lat)) {
      return { lat: converted.lat, lng: converted.lng };
    }
    return null;
  }

  if (isValidKoreaWgs84(nx, ny)) {
    return { lat: ny, lng: nx };
  }

  // Trường hợp bị truyền ngược (lat, lng)
  if (isValidKoreaWgs84(ny, nx)) {
    return { lat: nx, lng: ny };
  }

  return null;
}

export function calculateDistanceMeters(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number,
): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const R = 6371000;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) *
      Math.cos(toRad(lat2)) *
      Math.sin(dLng / 2) *
      Math.sin(dLng / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return Math.round(R * c);
}

export function computeDistanceMetrics(
  origin: { lat: number; lng: number },
  target: { lat: number; lng: number },
): {
  distanceMeters: number;
  distanceKm: number;
  walkingDistanceKm: number;
  walkingMinutes: number;
} {
  const distanceMeters = calculateDistanceMeters(
    origin.lat,
    origin.lng,
    target.lat,
    target.lng,
  );
  const distanceKm = Number((distanceMeters / 1000).toFixed(2));
  const walkingMeters = distanceMeters * 1.28;
  const walkingDistanceKm = Number((walkingMeters / 1000).toFixed(2));
  const walkingMinutes = Math.max(1, Math.round(walkingMeters / 75));
  return {
    distanceMeters,
    distanceKm,
    walkingDistanceKm,
    walkingMinutes,
  };
}

export function buildNaverPlaceUrl(placeId: string): string {
  if (/^\d+$/.test(placeId)) {
    return `https://map.naver.com/p/entry/place/${placeId}?c=17.50,0,0,0,dh`;
  }
  return `https://map.naver.com/p/search/${encodeURIComponent(placeId)}?c=17.50,0,0,0,dh`;
}

export function buildNaverWalkDirectionsUrl(
  origin: {
    nameKo: string;
    placeId?: string;
    lat: number;
    lng: number;
  },
  place: {
    nameKo: string;
    placeId: string;
    lat: number;
    lng: number;
  },
): string {
  const startM = wgs84ToMercator(origin.lng, origin.lat);
  const endM = wgs84ToMercator(place.lng, place.lat);
  const startPoiId = origin.placeId || '';
  const startPoiType = origin.placeId ? 'PLACE_POI' : '';
  return `https://map.naver.com/p/directions/${startM.x},${startM.y},${encodeURIComponent(origin.nameKo)},${startPoiId},${startPoiType}/${endM.x},${endM.y},${encodeURIComponent(place.nameKo)},${place.placeId},PLACE_POI/-/walk`;
}

export function unwrapNaverImageUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    if (
      parsed.hostname.includes('search.pstatic.net') &&
      parsed.searchParams.has('src')
    ) {
      const inner = parsed.searchParams.get('src') || '';
      if (inner && /^https?:\/\//i.test(inner)) {
        return inner;
      }
    }
    return rawUrl;
  } catch {
    return rawUrl;
  }
}

export function toSafeAsciiName(input: string, fallback: string): string {
  const clean = (input || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .replace(/[^a-zA-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .replace(/_+/g, '_')
    .slice(0, 60);
  return clean || fallback;
}

const WINDOWS_RESERVED_NAME_RE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

/**
 * Làm sạch tên thư mục đích để xuất ảnh tổng hợp trên hệ điều hành Windows/macOS/Linux.
 */
export function sanitizeExportFolderName(
  raw?: string,
  fallback = 'final_selected_images',
): string {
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

  if (!clean) {
    clean = fallback;
  }
  if (WINDOWS_RESERVED_NAME_RE.test(clean)) {
    clean = `${clean}_dir`;
  }
  return clean;
}

/**
 * Làm sạch tên Tiếng Anh của địa điểm thành tên file an toàn, giữ nguyên khoảng trắng đã chuyển thành '_' và loại bỏ ký tự cấm của OS.
 */
export function sanitizeExportFileBaseName(
  rawNameEn: string,
  fallbackId: string,
): string {
  let clean = (rawNameEn || '')
    .normalize('NFC')
    .trim()
    .replace(/[<>:"/\\|?*\x00-\x1F]+/g, '_')
    .replace(/\s+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^[._]+|[._]+$/g, '')
    .slice(0, 80)
    .replace(/^[._]+|[._]+$/g, '');

  if (!clean) {
    clean = `Place_${fallbackId}`;
  }
  if (WINDOWS_RESERVED_NAME_RE.test(clean)) {
    clean = `${clean}_place`;
  }
  return clean;
}

export async function computeDHash64(buffer: Buffer): Promise<bigint> {
  const { data } = await sharp(buffer, { failOn: 'none' })
    .rotate()
    .greyscale()
    .resize(9, 8, { fit: 'fill' })
    .raw()
    .toBuffer({ resolveWithObject: true });

  let hash = 0n;
  let bitIndex = 0n;
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 8; x++) {
      const left = data[y * 9 + x];
      const right = data[y * 9 + x + 1];
      if (left > right) {
        hash |= 1n << bitIndex;
      }
      bitIndex += 1n;
    }
  }
  return hash;
}

export function hammingDistance64(a: bigint, b: bigint): number {
  let x = a ^ b;
  let count = 0;
  while (x > 0n) {
    x &= x - 1n;
    count += 1;
  }
  return count;
}

export function isVisualDHashDuplicate(
  hash: bigint,
  existingHashes: bigint[],
  threshold = 6,
): boolean {
  for (const other of existingHashes) {
    if (hammingDistance64(hash, other) <= threshold) {
      return true;
    }
  }
  return false;
}
