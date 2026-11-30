import {
  BadRequestException,
  Injectable,
  Logger,
  Optional,
} from '@nestjs/common';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import sharp from 'sharp';
import { ActivityLogService } from '../activity-log/activity-log.service';
import { ImageToolsService } from './image-tools.service';

export type DeduplicateScope = 'all' | 'per_folder';

export interface ImageFingerprintDto {
  id: string;
  relativePath: string;
  parentRelDir: string;
  folderName: string;
  fileName: string;
  sizeBytes: number;
  width: number;
  height: number;
  sha256: string;
  pHashHex: string;
  zncc24B64: string;
  hsv60: number[];
  edge32: number[];
  sharpnessScore: number;
  localUrl: string;
}

export interface DuplicateClusterItemDto {
  fingerprintId: string;
  relativePath: string;
  isRecommendedKeep: boolean;
  matchType: 'keep' | 'exact' | 'visual';
  similarity: number;
  pHashSim?: number;
  znccSim?: number;
}

export interface DuplicateClusterDto {
  clusterId: string;
  matchType: 'exact' | 'visual';
  minSimilarity: number;
  avgSimilarity: number;
  maxSimilarity: number;
  items: DuplicateClusterItemDto[];
}

export interface ScanDuplicatesRequest {
  hotelFolder?: string;
  localFolderPath?: string;
  scope?: DeduplicateScope;
  similarityThreshold?: number;
  forceRescan?: boolean;
}

export interface ScanDuplicatesResponse {
  rootFolderName: string;
  localFolderPath: string;
  isInsideDownloads: boolean;
  hotelFolder?: string;
  scope: DeduplicateScope;
  similarityThreshold: number;
  totalScanned: number;
  uniqueCount: number;
  duplicateCount: number;
  savedBytes: number;
  durationMs: number;
  fingerprints: ImageFingerprintDto[];
  clusters: DuplicateClusterDto[];
}

export interface CleanDuplicatesDiskRequest {
  hotelFolder?: string;
  localFolderPath?: string;
  action: 'backup' | 'delete';
  duplicateRelativePaths: string[];
  renumberAiFiles?: boolean;
}

export interface CleanDuplicatesDiskResponse {
  action: 'backup' | 'delete';
  processedCount: number;
  skippedCount: number;
  freedBytes: number;
  backupPath?: string;
  renumberedCount: number;
  outputPath: string;
}

const GENERAL_FOLDER_NAMES = new Set([
  'main photos',
  'exterior',
  'all photos',
  '대표사진',
  '외관',
  'ảnh đại diện',
  'mặt tiền',
]);

function getGeneralFolderRank(folderName: string): number {
  const cleaned = (folderName || '')
    .normalize('NFC')
    .replace(/\s*\(\d+\)\s*$/g, '')
    .trim()
    .toLowerCase();
  return GENERAL_FOLDER_NAMES.has(cleaned) ? 0 : 1;
}

// Bảng cosine dựng sẵn cho DCT 2D 32x32 (chỉ lấy 8 tần số thấp)
const DCT_COS: Float32Array[] = Array.from({ length: 8 }, (_u, u) => {
  const row = new Float32Array(32);
  for (let x = 0; x < 32; x++) {
    row[x] = Math.cos(((2 * x + 1) * u * Math.PI) / 64);
  }
  return row;
});

function rgbToHsv(r: number, g: number, b: number): [number, number, number] {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const d = max - min;
  const v = max;
  const s = max === 0 ? 0 : d / max;
  let h = 0;
  if (d !== 0) {
    if (max === rn) h = ((gn - bn) / d + (gn < bn ? 6 : 0)) / 6;
    else if (max === gn) h = ((bn - rn) / d + 2) / 6;
    else h = ((rn - gn) / d + 4) / 6;
  }
  return [h, s, v];
}

function l2NormalizeQuantize255(vec: Float32Array): number[] {
  let normSq = 0;
  for (let i = 0; i < vec.length; i++) {
    normSq += vec[i] * vec[i];
  }
  const norm = Math.sqrt(normSq);
  const out = new Array<number>(vec.length);
  if (norm < 1e-8) {
    out.fill(0);
    return out;
  }
  for (let i = 0; i < vec.length; i++) {
    out[i] = Math.min(255, Math.max(0, Math.round((vec[i] / norm) * 255)));
  }
  return out;
}

function extractVisualSignatureFromRgb64(rgb64: Buffer | Uint8Array): {
  pHashHex: string;
  zncc24B64: string;
  hsv60: number[];
  edge32: number[];
  sharpnessScore: number;
} {
  const gray64 = new Float32Array(64 * 64);
  for (let i = 0; i < 64 * 64; i++) {
    const p = i * 3;
    gray64[i] =
      0.299 * rgb64[p] + 0.587 * rgb64[p + 1] + 0.114 * rgb64[p + 2];
  }

  // Tầng 1: DCT pHash 64-bit từ 32x32
  const gray32 = new Float32Array(32 * 32);
  for (let y = 0; y < 32; y++) {
    const y2 = y * 2;
    for (let x = 0; x < 32; x++) {
      const x2 = x * 2;
      gray32[y * 32 + x] =
        (gray64[y2 * 64 + x2] +
          gray64[y2 * 64 + x2 + 1] +
          gray64[(y2 + 1) * 64 + x2] +
          gray64[(y2 + 1) * 64 + x2 + 1]) *
        0.25;
    }
  }

  const tmpDct = new Float32Array(32 * 8);
  for (let y = 0; y < 32; y++) {
    const rowOff = y * 32;
    for (let v = 0; v < 8; v++) {
      const cosV = DCT_COS[v];
      let sum = 0;
      for (let x = 0; x < 32; x++) {
        sum += gray32[rowOff + x] * cosV[x];
      }
      tmpDct[y * 8 + v] = sum;
    }
  }

  const dctCoeffs = new Float32Array(64);
  const acCoeffs: number[] = [];
  for (let u = 0; u < 8; u++) {
    const cosU = DCT_COS[u];
    for (let v = 0; v < 8; v++) {
      let sum = 0;
      for (let y = 0; y < 32; y++) {
        sum += tmpDct[y * 8 + v] * cosU[y];
      }
      dctCoeffs[u * 8 + v] = sum;
      if (u !== 0 || v !== 0) {
        acCoeffs.push(sum);
      }
    }
  }
  const sortedAc = [...acCoeffs].sort((a, b) => a - b);
  const median = sortedAc[Math.floor(sortedAc.length / 2)];
  const pHashBytes = Buffer.alloc(8);
  for (let i = 1; i < 64; i++) {
    if (dctCoeffs[i] >= median) {
      pHashBytes[i >> 3] |= 1 << (7 - (i & 7));
    }
  }
  const pHashHex = pHashBytes.toString('hex');

  // Tầng 2: 24x24 Zero-Mean Normalized Luma cho ZNCC
  const luma24 = new Float32Array(24 * 24);
  let sum24 = 0;
  for (let by = 0; by < 24; by++) {
    const sy0 = Math.floor((by * 64) / 24);
    const sy1 = Math.max(sy0 + 1, Math.floor(((by + 1) * 64) / 24));
    for (let bx = 0; bx < 24; bx++) {
      const sx0 = Math.floor((bx * 64) / 24);
      const sx1 = Math.max(sx0 + 1, Math.floor(((bx + 1) * 64) / 24));
      let acc = 0;
      let cnt = 0;
      for (let sy = sy0; sy < sy1; sy++) {
        for (let sx = sx0; sx < sx1; sx++) {
          acc += gray64[sy * 64 + sx];
          cnt += 1;
        }
      }
      const val = acc / cnt;
      luma24[by * 24 + bx] = val;
      sum24 += val;
    }
  }
  const mean24 = sum24 / 576;
  let var24 = 0;
  for (let i = 0; i < 576; i++) {
    const d = luma24[i] - mean24;
    var24 += d * d;
  }
  const std24 = Math.sqrt(var24 / 576);
  const quant24 = new Int8Array(576);
  if (std24 >= 1e-4) {
    for (let i = 0; i < 576; i++) {
      const norm = Math.max(-3.15, Math.min(3.15, (luma24[i] - mean24) / std24));
      quant24[i] = Math.max(-126, Math.min(126, Math.round(norm * 40)));
    }
  }
  const zncc24B64 = Buffer.from(
    quant24.buffer,
    quant24.byteOffset,
    quant24.byteLength,
  ).toString('base64');

  // Tầng 3: 3-Zone Spatial HSV Histogram (60 bins)
  const hsvVec = new Float32Array(60);
  for (let y = 0; y < 64; y++) {
    const zone = y <= 20 ? 0 : y <= 42 ? 1 : 2;
    const zoneOff = zone * 20;
    for (let x = 0; x < 64; x++) {
      const p = (y * 64 + x) * 3;
      const [h, s, v] = rgbToHsv(rgb64[p], rgb64[p + 1], rgb64[p + 2]);
      const hBin = Math.min(7, Math.max(0, Math.floor(h * 8)));
      const sBin = s >= 0.25 ? 1 : 0;
      const vBin = Math.min(3, Math.max(0, Math.floor(v * 4)));
      hsvVec[zoneOff + hBin * 2 + sBin] += 1;
      hsvVec[zoneOff + 16 + vBin] += 1;
    }
  }
  const hsv60 = l2NormalizeQuantize255(hsvVec);

  // Tầng 4: 2x2 Quadrant Sobel Edge Histogram (32 bins) + Độ nét Laplacian
  const edgeVec = new Float32Array(32);
  let lapSum = 0;
  let lapSqSum = 0;
  const lapCount = 62 * 62;

  for (let y = 1; y < 63; y++) {
    const qy = y >= 32 ? 2 : 0;
    for (let x = 1; x < 63; x++) {
      const idx = y * 64 + x;
      const tl = gray64[idx - 65];
      const tc = gray64[idx - 64];
      const tr = gray64[idx - 63];
      const ml = gray64[idx - 1];
      const mc = gray64[idx];
      const mr = gray64[idx + 1];
      const bl = gray64[idx + 63];
      const bc = gray64[idx + 64];
      const br = gray64[idx + 65];

      const gx = -tl + tr - 2 * ml + 2 * mr - bl + br;
      const gy = -tl - 2 * tc - tr + bl + 2 * bc + br;
      const mag = Math.hypot(gx, gy);
      if (mag >= 8) {
        let angle = Math.atan2(gy, gx);
        if (angle < 0) angle += Math.PI;
        if (angle >= Math.PI) angle -= Math.PI;
        const dirBin = Math.min(7, Math.floor((angle / Math.PI) * 8));
        const quad = qy + (x >= 32 ? 1 : 0);
        edgeVec[quad * 8 + dirBin] += mag;
      }

      const lap = -4 * mc + tc + bc + ml + mr;
      lapSum += lap;
      lapSqSum += lap * lap;
    }
  }

  const edge32 = l2NormalizeQuantize255(edgeVec);
  const lapMean = lapSum / lapCount;
  const sharpnessScore = Math.max(
    0,
    Math.round((lapSqSum / lapCount - lapMean * lapMean) * 10) / 10,
  );

  return { pHashHex, zncc24B64, hsv60, edge32, sharpnessScore };
}

interface PreparedFp {
  fp: ImageFingerprintDto;
  pHashHi: number;
  pHashLo: number;
  hasVisual: boolean;
  center18: Float32Array;
  center18Norm: number;
  zncc24: Float32Array;
  intSum: Float32Array;
  intSumSq: Float32Array;
  hsvUnit: Float32Array;
  edgeUnit: Float32Array;
}

function toUnitFloatArray(ints: number[]): Float32Array {
  const out = new Float32Array(ints.length);
  let normSq = 0;
  for (let i = 0; i < ints.length; i++) {
    normSq += ints[i] * ints[i];
  }
  const norm = Math.sqrt(normSq);
  if (norm < 1e-8) return out;
  for (let i = 0; i < ints.length; i++) {
    out[i] = ints[i] / norm;
  }
  return out;
}

function prepareFingerprint(fp: ImageFingerprintDto): PreparedFp {
  const hasPHash = fp.pHashHex.length === 16;
  const pHashHi = hasPHash ? parseInt(fp.pHashHex.slice(0, 8), 16) >>> 0 : 0;
  const pHashLo = hasPHash ? parseInt(fp.pHashHex.slice(8, 16), 16) >>> 0 : 0;

  const zncc24 = new Float32Array(576);
  const center18 = new Float32Array(324);
  const intSum = new Float32Array(25 * 25);
  const intSumSq = new Float32Array(25 * 25);
  let center18Norm = 0;

  if (fp.zncc24B64) {
    const raw = Buffer.from(fp.zncc24B64, 'base64');
    const len = Math.min(576, raw.length);
    for (let i = 0; i < len; i++) {
      // Đọc signed int8
      const val = (raw[i] << 24) >> 24;
      zncc24[i] = val / 40;
    }

    // Integral image 25x25 để tính mean & energy của mọi cửa sổ trượt 18x18 trong O(1)
    for (let y = 0; y < 24; y++) {
      let rowS = 0;
      let rowSq = 0;
      for (let x = 0; x < 24; x++) {
        const v = zncc24[y * 24 + x];
        rowS += v;
        rowSq += v * v;
        const dst = (y + 1) * 25 + (x + 1);
        intSum[dst] = intSum[y * 25 + (x + 1)] + rowS;
        intSumSq[dst] = intSumSq[y * 25 + (x + 1)] + rowSq;
      }
    }

    // Cửa sổ trung tâm 18x18 chuẩn hóa zero-mean
    let cSum = 0;
    let cIdx = 0;
    for (let y = 3; y < 21; y++) {
      for (let x = 3; x < 21; x++) {
        const v = zncc24[y * 24 + x];
        center18[cIdx++] = v;
        cSum += v;
      }
    }
    const cMean = cSum / 324;
    let cSq = 0;
    for (let i = 0; i < 324; i++) {
      center18[i] -= cMean;
      cSq += center18[i] * center18[i];
    }
    center18Norm = Math.sqrt(cSq);
  }

  return {
    fp,
    pHashHi,
    pHashLo,
    hasVisual: hasPHash && center18Norm > 1e-4,
    center18,
    center18Norm,
    zncc24,
    intSum,
    intSumSq,
    hsvUnit: toUnitFloatArray(fp.hsv60 || []),
    edgeUnit: toUnitFloatArray(fp.edge32 || []),
  };
}

function popcount32(x: number): number {
  let v = x >>> 0;
  v = v - ((v >>> 1) & 0x55555555);
  v = (v & 0x33333333) + ((v >>> 2) & 0x33333333);
  return ((((v + (v >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24) & 0xff;
}

function dotFloat(a: Float32Array, b: Float32Array): number {
  if (a.length !== b.length || a.length === 0) return 0;
  let sum = 0;
  for (let i = 0; i < a.length; i++) {
    sum += a[i] * b[i];
  }
  return Math.max(0, Math.min(1, sum));
}

function znccAtOffset(
  center18: Float32Array,
  center18Norm: number,
  target: PreparedFp,
  dx: number,
  dy: number,
): number {
  const x0 = 3 + dx;
  const y0 = 3 + dy;
  const x1 = x0 + 18;
  const y1 = y0 + 18;

  const sB =
    target.intSum[y1 * 25 + x1] -
    target.intSum[y0 * 25 + x1] -
    target.intSum[y1 * 25 + x0] +
    target.intSum[y0 * 25 + x0];
  const sqB =
    target.intSumSq[y1 * 25 + x1] -
    target.intSumSq[y0 * 25 + x1] -
    target.intSumSq[y1 * 25 + x0] +
    target.intSumSq[y0 * 25 + x0];

  const varB = Math.max(0, sqB - (sB * sB) / 324);
  const normB = Math.sqrt(varB);
  if (normB < 1e-4) return 0;

  let cross = 0;
  let cIdx = 0;
  for (let row = 0; row < 18; row++) {
    const bOff = (y0 + row) * 24 + x0;
    for (let col = 0; col < 18; col++) {
      // Do sum(center18) == 0 nên dot(center18, b - meanB) === dot(center18, b)
      cross += center18[cIdx++] * target.zncc24[bOff + col];
    }
  }
  return Math.max(0, Math.min(1, cross / (center18Norm * normB)));
}

const COARSE_OFFSETS: Array<[number, number]> = [
  [0, 0],
  [-2, 0],
  [2, 0],
  [0, -2],
  [0, 2],
  [-2, -2],
  [2, -2],
  [-2, 2],
  [2, 2],
];

function computeMaxShiftedZncc(a: PreparedFp, b: PreparedFp): number {
  if (a.center18Norm < 1e-4 || b.center18Norm < 1e-4) return 0;

  let bestScore = -1;
  let bestDx = 0;
  let bestDy = 0;
  for (const [dx, dy] of COARSE_OFFSETS) {
    const s = znccAtOffset(a.center18, a.center18Norm, b, dx, dy);
    if (s > bestScore) {
      bestScore = s;
      bestDx = dx;
      bestDy = dy;
    }
  }

  // Tinh chỉnh cục bộ ±1 quanh vị trí tốt nhất trong phạm vi [-3..+3]
  for (let oy = -1; oy <= 1; oy++) {
    for (let ox = -1; ox <= 1; ox++) {
      if (ox === 0 && oy === 0) continue;
      const dx = bestDx + ox;
      const dy = bestDy + oy;
      if (dx < -3 || dx > 3 || dy < -3 || dy > 3) continue;
      const s = znccAtOffset(a.center18, a.center18Norm, b, dx, dy);
      if (s > bestScore) bestScore = s;
    }
  }

  return Math.max(0, Math.min(1, bestScore));
}

interface SessionCacheEntry {
  signatureKey: string;
  fingerprints: ImageFingerprintDto[];
  prepared: PreparedFp[];
  pairCache: Map<string, number>;
  touchedAt: number;
}

@Injectable()
export class ImageDeduplicatorService {
  private readonly logger = new Logger(ImageDeduplicatorService.name);
  private readonly sessionCache = new Map<string, SessionCacheEntry>();

  constructor(
    private readonly imageToolsService: ImageToolsService,
    @Optional() private readonly activityLog?: ActivityLogService,
  ) {}

  async scanDuplicates(
    req: ScanDuplicatesRequest,
  ): Promise<ScanDuplicatesResponse> {
    const startedAt = Date.now();
    const scope: DeduplicateScope =
      req?.scope === 'per_folder' ? 'per_folder' : 'all';
    const similarityThreshold = Math.min(
      100,
      Math.max(55, Number(req?.similarityThreshold ?? 82) || 82),
    );

    const baseDir = this.imageToolsService.resolveTargetDir(
      req?.hotelFolder,
      req?.localFolderPath,
    );
    const rootFolderName = path.basename(baseDir);
    const isInsideDownloads =
      this.imageToolsService.isDirectlyInsideDownloads(baseDir);

    const allFiles = await this.imageToolsService.walkImageFiles(baseDir);
    const stats = await Promise.all(
      allFiles.map((f) => fs.promises.stat(f).catch(() => null)),
    );
    let totalSize = 0;
    for (const s of stats) {
      if (s) totalSize += s.size;
    }
    const signatureKey = `${allFiles.length}:${totalSize}:${allFiles.slice(0, 10).join('|')}`;

    let fingerprints: ImageFingerprintDto[];
    let prepared: PreparedFp[];
    let pairCache: Map<string, number>;

    const cached = !req?.forceRescan ? this.sessionCache.get(baseDir) : undefined;
    if (cached && cached.signatureKey === signatureKey) {
      cached.touchedAt = Date.now();
      fingerprints = cached.fingerprints;
      prepared = cached.prepared;
      pairCache = cached.pairCache;
    } else {
      const totalFiles = allFiles.length;
      fingerprints = new Array(totalFiles);

      const concurrency = Math.min(8, Math.max(2, os.cpus().length));
      let cursor = 0;

      const worker = async () => {
        while (true) {
          const idx = cursor++;
          if (idx >= totalFiles) break;
          fingerprints[idx] = await this.fingerprintFile(
            allFiles[idx],
            baseDir,
            rootFolderName,
            isInsideDownloads,
            idx,
          );
        }
      };

      await Promise.all(
        Array.from(
          { length: Math.min(concurrency, Math.max(1, totalFiles)) },
          () => worker(),
        ),
      );

      prepared = fingerprints.map((fp) => prepareFingerprint(fp));
      pairCache = new Map<string, number>();

      if (this.sessionCache.size >= 10) {
        let oldestKey = '';
        let oldestTime = Infinity;
        for (const [k, v] of this.sessionCache.entries()) {
          if (v.touchedAt < oldestTime) {
            oldestTime = v.touchedAt;
            oldestKey = k;
          }
        }
        if (oldestKey) this.sessionCache.delete(oldestKey);
      }
      this.sessionCache.set(baseDir, {
        signatureKey,
        fingerprints,
        prepared,
        pairCache,
        touchedAt: Date.now(),
      });
    }

    const { clusters, uniqueCount, duplicateCount, savedBytes } =
      this.clusterFingerprints(prepared, pairCache, scope, similarityThreshold);

    const durationMs = Date.now() - startedAt;
    this.logger.log(
      `Quét 4 tầng "${rootFolderName}" (${fingerprints.length} ảnh, scope=${scope}, threshold=${similarityThreshold}%): ${duplicateCount} ảnh trùng/na ná trong ${durationMs}ms`,
    );

    return {
      rootFolderName,
      localFolderPath: baseDir,
      isInsideDownloads,
      hotelFolder: isInsideDownloads ? rootFolderName : undefined,
      scope,
      similarityThreshold,
      totalScanned: fingerprints.length,
      uniqueCount,
      duplicateCount,
      savedBytes,
      durationMs,
      fingerprints,
      clusters,
    };
  }

  private async fingerprintFile(
    fullPath: string,
    baseDir: string,
    rootFolderName: string,
    isInsideDownloads: boolean,
    idx: number,
  ): Promise<ImageFingerprintDto> {
    const relInside = path
      .relative(baseDir, fullPath)
      .split(path.sep)
      .join('/');
    const parts = relInside.split('/');
    const fileName = parts[parts.length - 1];
    const parentRelDir =
      parts.length > 1
        ? `${rootFolderName}/${parts.slice(0, -1).join('/')}`
        : rootFolderName;
    const folderName =
      parts.length > 1 ? parts[parts.length - 2] : rootFolderName;

    const localUrl = isInsideDownloads
      ? `/downloads/${[rootFolderName, ...parts]
          .map((seg) => encodeURIComponent(seg))
          .join('/')}`
      : `/api/image-tools/local-preview?filePath=${encodeURIComponent(fullPath)}`;

    const buf = await fs.promises.readFile(fullPath);
    const sha256 = crypto.createHash('sha256').update(buf).digest('hex');

    let width = 0;
    let height = 0;
    let pHashHex = '';
    let zncc24B64 = '';
    let hsv60: number[] = [];
    let edge32: number[] = [];
    let sharpnessScore = 0;

    try {
      const meta = await sharp(buf).metadata();
      const rawW = meta.width || 0;
      const rawH = meta.height || 0;
      const orientation = meta.orientation || 1;
      if (orientation >= 5 && orientation <= 8) {
        width = rawH;
        height = rawW;
      } else {
        width = rawW;
        height = rawH;
      }

      let rgb64: Buffer;
      if (width > 0 && height > 0) {
        const aspect = width / height;
        if (aspect > 1.55) {
          const cropW = Math.min(width, Math.max(1, Math.round(height * 1.55)));
          const left = Math.max(0, Math.floor((width - cropW) / 2));
          rgb64 = await sharp(buf)
            .rotate()
            .extract({ left, top: 0, width: cropW, height })
            .resize(64, 64, { fit: 'fill' })
            .removeAlpha()
            .raw()
            .toBuffer()
            .catch(() =>
              sharp(buf)
                .rotate()
                .resize(64, 64, { fit: 'fill' })
                .removeAlpha()
                .raw()
                .toBuffer(),
            );
        } else if (aspect < 0.75) {
          const cropH = Math.min(height, Math.max(1, Math.round(width / 0.75)));
          const top = Math.max(0, Math.floor((height - cropH) / 2));
          rgb64 = await sharp(buf)
            .rotate()
            .extract({ left: 0, top, width, height: cropH })
            .resize(64, 64, { fit: 'fill' })
            .removeAlpha()
            .raw()
            .toBuffer()
            .catch(() =>
              sharp(buf)
                .rotate()
                .resize(64, 64, { fit: 'fill' })
                .removeAlpha()
                .raw()
                .toBuffer(),
            );
        } else {
          rgb64 = await sharp(buf)
            .rotate()
            .resize(64, 64, { fit: 'fill' })
            .removeAlpha()
            .raw()
            .toBuffer();
        }
      } else {
        rgb64 = await sharp(buf)
          .rotate()
          .resize(64, 64, { fit: 'fill' })
          .removeAlpha()
          .raw()
          .toBuffer();
      }

      const sig = extractVisualSignatureFromRgb64(rgb64);
      pHashHex = sig.pHashHex;
      zncc24B64 = sig.zncc24B64;
      hsv60 = sig.hsv60;
      edge32 = sig.edge32;
      sharpnessScore = sig.sharpnessScore;
    } catch {
      // Giữ SHA-256 fallback nếu file không giải mã được
    }

    return {
      id: `fp_${idx}_${sha256.slice(0, 10)}`,
      relativePath: `${rootFolderName}/${relInside}`,
      parentRelDir,
      folderName,
      fileName,
      sizeBytes: buf.length,
      width,
      height,
      sha256,
      pHashHex,
      zncc24B64,
      hsv60,
      edge32,
      sharpnessScore,
      localUrl,
    };
  }

  private getPairSimilarity(
    a: PreparedFp,
    b: PreparedFp,
    pairCache: Map<string, number>,
    minRequiredPct: number,
  ): { similarity: number; pHashSim: number } {
    if (a.fp.sha256 === b.fp.sha256) {
      return { similarity: 100, pHashSim: 1 };
    }
    if (!a.hasVisual || !b.hasVisual) {
      return { similarity: 0, pHashSim: 0 };
    }

    if (
      a.fp.width > 0 &&
      a.fp.height > 0 &&
      b.fp.width > 0 &&
      b.fp.height > 0
    ) {
      const arA = a.fp.width / a.fp.height;
      const arB = b.fp.width / b.fp.height;
      const arDiff = Math.abs(arA - arB) / Math.max(arA, arB);
      if (arDiff > 0.35) {
        return { similarity: 0, pHashSim: 0 };
      }
    }

    const hamming =
      popcount32(a.pHashHi ^ b.pHashHi) + popcount32(a.pHashLo ^ b.pHashLo);
    const pHashSim = (64 - hamming) / 64;

    const key =
      a.fp.id < b.fp.id ? `${a.fp.id}|${b.fp.id}` : `${b.fp.id}|${a.fp.id}`;
    const cached = pairCache.get(key);
    if (cached !== undefined) {
      return { similarity: cached, pHashSim };
    }

    const spatialHsvSim = dotFloat(a.hsvUnit, b.hsvUnit);
    const edgeHistSim = dotFloat(a.edgeUnit, b.edgeUnit);

    // Chặn trên toán học (zncc <= 1): cắt tỉa cặp chắc chắn dưới ngưỡng mà không sai số
    const maxPossible =
      (0.3 * pHashSim + 0.35 + 0.2 * spatialHsvSim + 0.15 * edgeHistSim) * 100;
    if (maxPossible < minRequiredPct) {
      return { similarity: 0, pHashSim };
    }

    const maxShiftedZNCC = computeMaxShiftedZncc(a, b);
    const sim =
      Math.round(
        (0.3 * pHashSim +
          0.35 * maxShiftedZNCC +
          0.2 * spatialHsvSim +
          0.15 * edgeHistSim) *
          1000,
      ) / 10;

    pairCache.set(key, sim);
    return { similarity: sim, pHashSim };
  }

  private clusterFingerprints(
    preparedList: PreparedFp[],
    pairCache: Map<string, number>,
    scope: DeduplicateScope,
    similarityThreshold: number,
  ): {
    clusters: DuplicateClusterDto[];
    uniqueCount: number;
    duplicateCount: number;
    savedBytes: number;
  } {
    // Ưu tiên chất lượng: Độ phân giải -> Độ nét Laplacian -> Dung lượng -> Thư mục chung -> A-Z
    const sorted = [...preparedList].sort((a, b) => {
      const areaDiff =
        b.fp.width * b.fp.height - a.fp.width * a.fp.height;
      if (areaDiff !== 0) return areaDiff;

      const sharpDiff = b.fp.sharpnessScore - a.fp.sharpnessScore;
      if (Math.abs(sharpDiff) > 5) return sharpDiff;

      const sizeDiff = b.fp.sizeBytes - a.fp.sizeBytes;
      if (sizeDiff !== 0) return sizeDiff;

      const genDiff =
        getGeneralFolderRank(a.fp.folderName) -
        getGeneralFolderRank(b.fp.folderName);
      if (genDiff !== 0) return genDiff;

      const folderCmp = a.fp.folderName.localeCompare(b.fp.folderName, 'en', {
        numeric: true,
        sensitivity: 'base',
      });
      if (folderCmp !== 0) return folderCmp;

      return a.fp.fileName.localeCompare(b.fp.fileName, 'en', {
        numeric: true,
        sensitivity: 'base',
      });
    });

    interface MedoidCluster {
      leader: PreparedFp;
      members: PreparedFp[];
      items: DuplicateClusterItemDto[];
    }

    const buckets = new Map<string, PreparedFp[]>();
    for (const p of sorted) {
      const key = scope === 'per_folder' ? p.fp.parentRelDir : '__ALL__';
      const arr = buckets.get(key) || [];
      arr.push(p);
      buckets.set(key, arr);
    }

    const allClusters: MedoidCluster[] = [];
    const avgFloor = Math.max(0, similarityThreshold - 5);

    for (const bucketItems of buckets.values()) {
      const shaMap = new Map<string, MedoidCluster>();
      const visualClusters: MedoidCluster[] = [];

      for (const cand of bucketItems) {
        const exactCluster = shaMap.get(cand.fp.sha256);
        if (exactCluster) {
          exactCluster.members.push(cand);
          exactCluster.items.push({
            fingerprintId: cand.fp.id,
            relativePath: cand.fp.relativePath,
            isRecommendedKeep: false,
            matchType: 'exact',
            similarity: 100,
            pHashSim: 1,
            znccSim: 1,
          });
          continue;
        }

        let bestCluster: MedoidCluster | null = null;
        let bestLeaderSim = -1;
        let bestAvgSim = -1;
        let bestPHashSim = 0;

        if (similarityThreshold < 100 && cand.hasVisual) {
          for (const cluster of visualClusters) {
            const { similarity: leaderSim, pHashSim } = this.getPairSimilarity(
              cand,
              cluster.leader,
              pairCache,
              similarityThreshold,
            );
            if (leaderSim < similarityThreshold) continue;

            // Chống gom dây chuyền: kiểm tra điểm trung bình với các thành viên hiện tại >= threshold - 5%
            let avgSim = leaderSim;
            if (cluster.members.length > 1) {
              let sumSim = leaderSim;
              for (let m = 1; m < cluster.members.length; m++) {
                const { similarity: mSim } = this.getPairSimilarity(
                  cand,
                  cluster.members[m],
                  pairCache,
                  0,
                );
                sumSim += mSim;
              }
              avgSim = sumSim / cluster.members.length;
              if (avgSim < avgFloor) continue;
            }

            if (
              leaderSim > bestLeaderSim ||
              (leaderSim === bestLeaderSim && avgSim > bestAvgSim)
            ) {
              bestCluster = cluster;
              bestLeaderSim = leaderSim;
              bestAvgSim = avgSim;
              bestPHashSim = pHashSim;
            }
          }
        }

        if (bestCluster) {
          bestCluster.members.push(cand);
          bestCluster.items.push({
            fingerprintId: cand.fp.id,
            relativePath: cand.fp.relativePath,
            isRecommendedKeep: false,
            matchType: 'visual',
            similarity: bestLeaderSim,
            pHashSim: Math.round(bestPHashSim * 1000) / 1000,
          });
        } else {
          const created: MedoidCluster = {
            leader: cand,
            members: [cand],
            items: [
              {
                fingerprintId: cand.fp.id,
                relativePath: cand.fp.relativePath,
                isRecommendedKeep: true,
                matchType: 'keep',
                similarity: 100,
              },
            ],
          };
          shaMap.set(cand.fp.sha256, created);
          visualClusters.push(created);
          allClusters.push(created);
        }
      }
    }

    const dupClusters: DuplicateClusterDto[] = [];
    let duplicateCount = 0;
    let savedBytes = 0;
    const fpById = new Map(preparedList.map((p) => [p.fp.id, p.fp]));

    let clusterSeq = 1;
    for (const c of allClusters) {
      if (c.items.length <= 1) continue;
      let hasExact = false;
      let minSim = 100;
      let maxSim = 0;
      let sumSim = 0;
      let dupInCluster = 0;

      for (const item of c.items) {
        if (!item.isRecommendedKeep) {
          duplicateCount += 1;
          dupInCluster += 1;
          savedBytes += fpById.get(item.fingerprintId)?.sizeBytes || 0;
          if (item.matchType === 'exact') hasExact = true;
          if (item.similarity < minSim) minSim = item.similarity;
          if (item.similarity > maxSim) maxSim = item.similarity;
          sumSim += item.similarity;
        }
      }

      dupClusters.push({
        clusterId: `cluster_${clusterSeq++}`,
        matchType: hasExact && minSim === 100 ? 'exact' : 'visual',
        minSimilarity: minSim,
        avgSimilarity:
          dupInCluster > 0 ? Math.round((sumSim / dupInCluster) * 10) / 10 : 100,
        maxSimilarity: maxSim || 100,
        items: c.items,
      });
    }

    return {
      clusters: dupClusters,
      uniqueCount: preparedList.length - duplicateCount,
      duplicateCount,
      savedBytes,
    };
  }

  async cleanDuplicatesOnDisk(
    req: CleanDuplicatesDiskRequest,
  ): Promise<CleanDuplicatesDiskResponse> {
    const action: 'backup' | 'delete' =
      req?.action === 'delete' ? 'delete' : 'backup';
    const baseDir = this.imageToolsService.resolveTargetDir(
      req?.hotelFolder,
      req?.localFolderPath,
    );
    const rootName = path.basename(baseDir);

    const relList = Array.isArray(req?.duplicateRelativePaths)
      ? Array.from(new Set(req.duplicateRelativePaths.filter(Boolean)))
      : [];
    if (relList.length === 0 && !req?.renumberAiFiles) {
      throw new BadRequestException('Danh sách ảnh trùng cần xử lý đang trống.');
    }

    const backupRoot = path.join(baseDir, '_Duplicates_Backup');
    let processedCount = 0;
    let skippedCount = 0;
    let freedBytes = 0;

    for (const rawRel of relList) {
      const normalized = rawRel.replace(/\\/g, '/').replace(/^\/+/, '');
      const stripped = normalized.startsWith(`${rootName}/`)
        ? normalized.slice(rootName.length + 1)
        : normalized;

      const srcPath = this.imageToolsService.resolveInside(baseDir, stripped);
      if (!fs.existsSync(srcPath)) {
        skippedCount += 1;
        continue;
      }

      const stat = await fs.promises.stat(srcPath);
      if (!stat.isFile()) {
        skippedCount += 1;
        continue;
      }

      if (action === 'backup') {
        const targetInitial = this.imageToolsService.resolveInside(
          backupRoot,
          stripped,
        );
        await fs.promises.mkdir(path.dirname(targetInitial), {
          recursive: true,
        });
        const finalBackupPath = this.findUniquePath(targetInitial);
        await this.moveFileSafe(srcPath, finalBackupPath);
      } else {
        await fs.promises.unlink(srcPath);
      }

      processedCount += 1;
      freedBytes += stat.size;
    }

    let renumberedCount = 0;
    if (req?.renumberAiFiles) {
      renumberedCount = await this.renumberRemainingAiFiles(baseDir);
    }

    this.sessionCache.delete(baseDir);

    this.activityLog?.record({
      step: 'step2',
      toolName: 'Lọc ảnh trùng',
      targetName: path.basename(baseDir),
      inputSummary: action === 'backup' ? 'Chuyển sang _Duplicates_Backup' : 'Xóa trực tiếp',
      outputDir: baseDir,
      statsText: `Đã xử lý ${processedCount} ảnh trùng${renumberedCount > 0 ? ` • đánh số lại ${renumberedCount}` : ''}`,
      durationSec: 0,
      status: 'success',
    });

    return {
      action,
      processedCount,
      skippedCount,
      freedBytes,
      backupPath:
        action === 'backup' && processedCount > 0 ? backupRoot : undefined,
      renumberedCount,
      outputPath: baseDir,
    };
  }

  private findUniquePath(targetPath: string): string {
    if (!fs.existsSync(targetPath)) return targetPath;
    const dir = path.dirname(targetPath);
    const ext = path.extname(targetPath);
    const base = path.basename(targetPath, ext);
    let idx = 2;
    let candidate = path.join(dir, `${base}_dup${idx}${ext}`);
    while (fs.existsSync(candidate)) {
      idx += 1;
      candidate = path.join(dir, `${base}_dup${idx}${ext}`);
    }
    return candidate;
  }

  private async moveFileSafe(src: string, dest: string): Promise<void> {
    try {
      await fs.promises.rename(src, dest);
    } catch (err: unknown) {
      const code = (err as { code?: string })?.code;
      if (code === 'EXDEV') {
        await fs.promises.copyFile(src, dest);
        await fs.promises.unlink(src);
      } else {
        throw err;
      }
    }
  }

  private async renumberRemainingAiFiles(baseDir: string): Promise<number> {
    const dirs = await this.collectDirectories(baseDir);
    let totalRenamed = 0;
    const stamp = Date.now();

    for (const dir of dirs) {
      const entries = await fs.promises.readdir(dir, { withFileTypes: true });
      const groups = new Map<
        string,
        {
          prefix: string;
          suffix: string;
          padWidth: number;
          items: Array<{ fileName: string; num: number }>;
        }
      >();

      for (const entry of entries) {
        if (!entry.isFile()) continue;
        const match = entry.name.match(/^(.*?)(\d+)(_ai\.jpe?g)$/i);
        if (!match) continue;
        const [, prefix, numStr, suffix] = match;
        const groupKey = `${prefix.toLowerCase()}::${suffix.toLowerCase()}`;
        const existing = groups.get(groupKey) || {
          prefix,
          suffix,
          padWidth: 1,
          items: [],
        };
        if (numStr.length > 1 && numStr.startsWith('0')) {
          existing.padWidth = Math.max(existing.padWidth, numStr.length);
        }
        existing.items.push({
          fileName: entry.name,
          num: Number(numStr),
        });
        groups.set(groupKey, existing);
      }

      const ops: Array<{ oldPath: string; tmpPath: string; newPath: string }> =
        [];
      let opIdx = 0;

      for (const group of groups.values()) {
        group.items.sort((a, b) => a.num - b.num);
        group.items.forEach((item, idx) => {
          const nextNum = idx + 1;
          const nextNumStr =
            group.padWidth > 1
              ? String(nextNum).padStart(group.padWidth, '0')
              : String(nextNum);
          const nextName = `${group.prefix}${nextNumStr}${group.suffix}`;
          if (nextName !== item.fileName) {
            const oldPath = path.join(dir, item.fileName);
            const newPath = path.join(dir, nextName);
            const tmpPath = path.join(
              dir,
              `.__tmp_renum_${stamp}_${opIdx++}_${item.fileName}`,
            );
            ops.push({ oldPath, tmpPath, newPath });
          }
        });
      }

      if (ops.length === 0) continue;

      const moved: typeof ops = [];
      try {
        for (const op of ops) {
          await fs.promises.rename(op.oldPath, op.tmpPath);
          moved.push(op);
        }
        for (const op of moved) {
          await fs.promises.rename(op.tmpPath, op.newPath);
        }
        totalRenamed += ops.length;
      } catch (err) {
        for (const op of moved) {
          if (fs.existsSync(op.tmpPath) && !fs.existsSync(op.oldPath)) {
            await fs.promises
              .rename(op.tmpPath, op.oldPath)
              .catch(() => undefined);
          }
        }
        throw err;
      }
    }

    return totalRenamed;
  }

  private async collectDirectories(dir: string): Promise<string[]> {
    const result: string[] = [dir];
    const entries = await fs.promises.readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (
        !entry.isDirectory() ||
        entry.name.startsWith('.') ||
        entry.name === '_Duplicates_Backup'
      ) {
        continue;
      }
      const sub = await this.collectDirectories(path.join(dir, entry.name));
      result.push(...sub);
    }
    return result;
  }
}
