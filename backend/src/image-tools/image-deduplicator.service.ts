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
import { AiHubService } from '../ai-hub/ai-hub.service';
import {
  runInBatches,
  runWithConcurrencyPool,
} from '../common/concurrency.util';
import { FolderOpsService } from '../folder-ops/folder-ops.service';
import {
  FolderOutputMode,
  VirtualTreeEntry,
  isSupportedImageExt,
  isSystemJunkName,
} from '../folder-ops/folder-ops.types';
import { ZipStreamerService } from '../folder-ops/zip-streamer.service';
import { OvernightModeService } from '../overnight-mode/overnight-mode.service';
import { AsyncJobService } from '../queue/async-job.service';
import { ImageWorkerPoolService } from '../workers/image-worker-pool.service';
import { FingerprintDedupResult } from '../workers/worker-pool.types';
import { ImageToolsService } from './image-tools.service';
import {
  computeTruePerceptualSharpness,
  extractVisualSignatureFromRgb64,
} from './visual-signature.util';

export type DeduplicateScope = 'all' | 'per_folder';
export type KeeperPriorityMode =
  | 'balanced_sharp_size'
  | 'resolution_first'
  | 'sharpness_first'
  | 'filesize_first';

export interface SimilarityEdgeDto {
  a: string;
  b: string;
  similarity: number;
  pHashSim?: number;
  znccSim?: number;
}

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
  hsvGrid?: number[];
  edge32: number[];
  sharpnessScore: number;
  rawSharpness?: number;
  bpp?: number;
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
  qualityScore?: number;
  keeperBadge?: string;
  diffTags?: string[];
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
  keeperMode?: KeeperPriorityMode;
  forceRescan?: boolean;
}

export interface ScanDuplicatesResponse {
  rootFolderName: string;
  localFolderPath: string;
  isInsideDownloads: boolean;
  hotelFolder?: string;
  scope: DeduplicateScope;
  similarityThreshold: number;
  keeperMode?: KeeperPriorityMode;
  totalScanned: number;
  uniqueCount: number;
  duplicateCount: number;
  savedBytes: number;
  durationMs: number;
  fingerprints: ImageFingerprintDto[];
  clusters: DuplicateClusterDto[];
  edges?: SimilarityEdgeDto[];
}

export interface CleanDuplicatesDiskRequest {
  hotelFolder?: string;
  localFolderPath?: string;
  action: 'backup' | 'delete';
  duplicateRelativePaths: string[];
  renumberAiFiles?: boolean;
  similarityThreshold?: number;
  totalScanned?: number;
  keeperMode?: KeeperPriorityMode;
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

const GENERIC_FOLDER_NAMES = new Set([
  'main photos',
  'main_photos',
  'exterior',
  'all photos',
  'all_photos',
  '대표사진',
  '외관',
  'ảnh đại diện',
  'mặt tiền',
  'overview',
  'other',
  'khac',
  'khác',
]);

/**
 * Thư mục phòng/không gian cụ thể (Bedroom, Living_Room...) trả về 1,
 * thư mục chung (All_Photos, Main_Photos, Exterior...) trả về 0 để ưu tiên giữ ảnh phòng cụ thể khi hòa điểm.
 */
export function getSpecificFolderRank(folderName: string): number {
  const cleaned = (folderName || '')
    .normalize('NFC')
    .replace(/\s*\(\d+\)\s*$/g, '')
    .replace(/[_-]+/g, ' ')
    .trim()
    .toLowerCase();
  if (!cleaned) return 0;
  return GENERIC_FOLDER_NAMES.has(cleaned) ? 0 : 1;
}

export { computeTruePerceptualSharpness };

function computeHsvGridSimilarity(a?: number[], b?: number[]): number {
  if (!a || !b || a.length !== 108 || b.length !== 108) return -1;
  let weightedSum = 0;
  for (let cell = 0; cell < 9; cell++) {
    const base = cell * 12;
    let inter = 0;
    for (let k = 0; k < 12; k++) {
      const va = a[base + k];
      const vb = b[base + k];
      inter += va < vb ? va : vb;
    }
    const w = cell === 4 ? 1.6 : 1.0;
    weightedSum += inter * w;
  }
  // Tổng trọng số = 8 * 1.0 + 1.6 = 9.6
  return Math.max(0, Math.min(1, weightedSum / 9.6));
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

export function getKeeperWeights(mode: KeeperPriorityMode): {
  res: number;
  sharp: number;
  size: number;
} {
  switch (mode) {
    case 'resolution_first':
      return { res: 0.62, sharp: 0.28, size: 0.1 };
    case 'sharpness_first':
      return { res: 0.26, sharp: 0.62, size: 0.12 };
    case 'filesize_first':
      return { res: 0.22, sharp: 0.2, size: 0.58 };
    case 'balanced_sharp_size':
    default:
      return { res: 0.44, sharp: 0.42, size: 0.14 };
  }
}

export function getKeeperBadgeLabel(mode: KeeperPriorityMode): string {
  switch (mode) {
    case 'resolution_first':
      return 'Khung hình lớn nhất';
    case 'sharpness_first':
      return 'Độ nét thực cao nhất';
    case 'filesize_first':
      return 'Dung lượng gốc lớn nhất';
    case 'balanced_sharp_size':
    default:
      return 'Nét & Khung lớn nhất';
  }
}

function formatKbShort(bytes: number): string {
  const kb = bytes / 1024;
  return kb >= 1024
    ? `${(kb / 1024).toFixed(2)} MB`
    : `${kb.toFixed(1)} KB`;
}

export function computeDiffTagsAgainstKeeper(
  cand: ImageFingerprintDto,
  keeper: ImageFingerprintDto,
): string[] {
  const tags: string[] = [];
  const candArea = cand.width * cand.height;
  const keepArea = keeper.width * keeper.height;
  if (candArea > 0 && keepArea > 0 && candArea < keepArea * 0.96) {
    tags.push(`Nhỏ hơn: ${cand.width}×${cand.height}`);
  }
  if (keeper.sizeBytes > 0 && cand.sizeBytes < keeper.sizeBytes * 0.8) {
    tags.push(`Nén thấp: ${formatKbShort(cand.sizeBytes)}`);
  }
  if (
    keeper.sharpnessScore > 0 &&
    cand.sharpnessScore < keeper.sharpnessScore * 0.85
  ) {
    tags.push('Kém nét hơn');
  }
  return tags;
}

export interface ElectedKeeperResult {
  keeper: ImageFingerprintDto;
  keeperBadge: string;
  scoresById: Map<string, number>;
  ranked: ImageFingerprintDto[];
}

export function electClusterKeeper(
  members: ImageFingerprintDto[],
  keeperMode: KeeperPriorityMode = 'balanced_sharp_size',
): ElectedKeeperResult {
  const weights = getKeeperWeights(keeperMode);
  let maxArea = 1;
  let maxSharp = 0.01;
  let maxLogKB = 0.01;
  let maxBytes = 1;
  let minAr = Infinity;
  let maxAr = 0;

  for (const m of members) {
    const area = m.width * m.height;
    if (area > maxArea) maxArea = area;
    if ((m.sharpnessScore || 0) > maxSharp) maxSharp = m.sharpnessScore || 0;
    const logKb = Math.log1p(Math.max(0, m.sizeBytes) / 1024);
    if (logKb > maxLogKB) maxLogKB = logKb;
    if (m.sizeBytes > maxBytes) maxBytes = m.sizeBytes;
    if (m.width > 0 && m.height > 0) {
      const ar = m.width / m.height;
      if (ar < minAr) minAr = ar;
      if (ar > maxAr) maxAr = ar;
    }
  }

  const arSpan = Number.isFinite(minAr) && maxAr > minAr ? maxAr - minAr : 0;
  const scoresById = new Map<string, number>();

  for (const m of members) {
    const area = m.width * m.height;
    let arBonus = 0;
    if (arSpan >= 0.04 && m.width > 0 && m.height > 0) {
      const ar = m.width / m.height;
      arBonus = 0.03 * ((ar - minAr) / arSpan);
    }
    const rawResScore = Math.min(1, area / maxArea + arBonus);
    const sharpScore = Math.min(
      1,
      Math.max(0, (m.sharpnessScore || 0) / maxSharp),
    );
    // Rào chắn chống ảnh phóng to bị mờ thắng ảnh gốc sắc nét
    const resScore = sharpScore < 0.45 ? rawResScore * 0.5 : rawResScore;
    const sizeScore =
      keeperMode === 'filesize_first'
        ? Math.max(0, m.sizeBytes) / maxBytes
        : Math.log1p(Math.max(0, m.sizeBytes) / 1024) / maxLogKB;

    const q = Number(
      (
        100 *
        (weights.res * resScore +
          weights.sharp * sharpScore +
          weights.size * sizeScore)
      ).toFixed(1),
    );
    scoresById.set(m.id, q);
  }

  const ranked = [...members].sort((a, b) => {
    const qa = scoresById.get(a.id) ?? 0;
    const qb = scoresById.get(b.id) ?? 0;
    const isNearTie = Math.abs(qb - qa) < 0.3 || a.sha256 === b.sha256;

    if (!isNearTie) {
      return qb - qa;
    }

    const areaDiff = b.width * b.height - a.width * a.height;
    if (areaDiff !== 0) return areaDiff;

    const sharpDiff = (b.sharpnessScore || 0) - (a.sharpnessScore || 0);
    if (Math.abs(sharpDiff) > 0.05) return sharpDiff;

    const sizeDiff = b.sizeBytes - a.sizeBytes;
    if (sizeDiff !== 0) return sizeDiff;

    const folderRankDiff =
      getSpecificFolderRank(b.folderName) - getSpecificFolderRank(a.folderName);
    if (folderRankDiff !== 0) return folderRankDiff;

    const folderCmp = a.folderName.localeCompare(b.folderName, 'en', {
      numeric: true,
      sensitivity: 'base',
    });
    if (folderCmp !== 0) return folderCmp;

    const fileCmp = a.fileName.localeCompare(b.fileName, 'en', {
      numeric: true,
      sensitivity: 'base',
    });
    if (fileCmp !== 0) return fileCmp;

    return a.relativePath.localeCompare(b.relativePath, 'en', {
      numeric: true,
      sensitivity: 'base',
    });
  });

  return {
    keeper: ranked[0],
    keeperBadge: getKeeperBadgeLabel(keeperMode),
    scoresById,
    ranked,
  };
}

export function clusterFromSparseGraph(
  fingerprints: ImageFingerprintDto[],
  edges: SimilarityEdgeDto[],
  options: {
    scope: DeduplicateScope;
    similarityThreshold: number;
    keeperMode?: KeeperPriorityMode;
  },
): {
  clusters: DuplicateClusterDto[];
  uniqueCount: number;
  duplicateCount: number;
  savedBytes: number;
} {
  const scope: DeduplicateScope =
    options.scope === 'per_folder' ? 'per_folder' : 'all';
  const threshold = Math.min(
    100,
    Math.max(55, Number(options.similarityThreshold ?? 82) || 82),
  );
  const keeperMode: KeeperPriorityMode =
    options.keeperMode || 'balanced_sharp_size';
  const completeLinkFloor = Math.max(55, threshold - 3.5);

  const fpById = new Map<string, ImageFingerprintDto>();
  for (const fp of fingerprints) {
    fpById.set(fp.id, fp);
  }

  // Bước 1: Tính điểm chất lượng toàn cục làm hạt giống (Quality-Seeded)
  const globalElect = electClusterKeeper(fingerprints, keeperMode);
  const seedSorted = globalElect.ranked;
  const seedRankById = new Map<string, number>();
  seedSorted.forEach((fp, idx) => seedRankById.set(fp.id, idx));

  // Bước 2: Xây dựng danh sách kề từ đồ thị cạnh thưa (>= completeLinkFloor)
  const adj = new Map<string, Map<string, SimilarityEdgeDto>>();
  const ensureAdj = (id: string) => {
    let m = adj.get(id);
    if (!m) {
      m = new Map<string, SimilarityEdgeDto>();
      adj.set(id, m);
    }
    return m;
  };

  for (const edge of edges) {
    if (edge.similarity < completeLinkFloor) continue;
    const fpA = fpById.get(edge.a);
    const fpB = fpById.get(edge.b);
    if (!fpA || !fpB) continue;
    if (scope === 'per_folder' && fpA.parentRelDir !== fpB.parentRelDir) {
      continue;
    }
    ensureAdj(edge.a).set(edge.b, edge);
    ensureAdj(edge.b).set(edge.a, {
      a: edge.b,
      b: edge.a,
      similarity: edge.similarity,
      pHashSim: edge.pHashSim,
      znccSim: edge.znccSim,
    });
  }

  // Hỗ trợ thêm nhóm trùng tuyệt đối SHA-256 kể cả khi danh sách cạnh không chứa hoặc ngưỡng = 100
  const byShaScope = new Map<string, ImageFingerprintDto[]>();
  for (const fp of seedSorted) {
    const shaKey =
      scope === 'per_folder' ? `${fp.parentRelDir}::${fp.sha256}` : fp.sha256;
    const arr = byShaScope.get(shaKey) || [];
    arr.push(fp);
    byShaScope.set(shaKey, arr);
  }

  const visited = new Set<string>();
  const rawClusters: ImageFingerprintDto[][] = [];

  for (const anchor of seedSorted) {
    if (visited.has(anchor.id)) continue;

    const shaKey =
      scope === 'per_folder'
        ? `${anchor.parentRelDir}::${anchor.sha256}`
        : anchor.sha256;
    const exactPeers = (byShaScope.get(shaKey) || []).filter(
      (p) => p.id !== anchor.id && !visited.has(p.id),
    );

    const candidateMap = new Map<
      string,
      { fp: ImageFingerprintDto; sim: number }
    >();
    for (const ep of exactPeers) {
      candidateMap.set(ep.id, { fp: ep, sim: 100 });
    }

    if (threshold < 100) {
      const neighbors = adj.get(anchor.id);
      if (neighbors) {
        for (const [peerId, edge] of neighbors.entries()) {
          if (visited.has(peerId)) continue;
          if (edge.similarity < threshold) continue;
          const peerFp = fpById.get(peerId);
          if (!peerFp) continue;
          const existing = candidateMap.get(peerId);
          if (!existing || edge.similarity > existing.sim) {
            candidateMap.set(peerId, { fp: peerFp, sim: edge.similarity });
          }
        }
      }
    }

    if (candidateMap.size === 0) continue;

    const candidates = Array.from(candidateMap.values()).sort((x, y) => {
      if (y.sim !== x.sim) return y.sim - x.sim;
      return (seedRankById.get(x.fp.id) ?? 0) - (seedRankById.get(y.fp.id) ?? 0);
    });

    const members: ImageFingerprintDto[] = [anchor];

    for (const cand of candidates) {
      if (visited.has(cand.fp.id)) continue;
      if (threshold === 100 && cand.fp.sha256 !== anchor.sha256) continue;

      let passesCompleteLink = true;
      for (const existing of members) {
        if (cand.fp.sha256 === existing.sha256) continue;
        const pairSim = adj.get(cand.fp.id)?.get(existing.id)?.similarity ?? 0;
        if (pairSim < completeLinkFloor) {
          passesCompleteLink = false;
          break;
        }
      }
      if (passesCompleteLink) {
        members.push(cand.fp);
      }
    }

    if (members.length >= 2) {
      for (const m of members) visited.add(m.id);
      rawClusters.push(members);
    }
  }

  // Bước 3: Bầu chọn ảnh ✅ GIỮ LẠI tốt nhất trong từng cụm & sắp xếp thẻ
  const dupClusters: DuplicateClusterDto[] = [];
  let duplicateCount = 0;
  let savedBytes = 0;
  let clusterSeq = 1;

  for (const members of rawClusters) {
    const elected = electClusterKeeper(members, keeperMode);
    const keeper = elected.keeper;
    const keeperQuality = elected.scoresById.get(keeper.id) ?? 100;

    const keeperItem: DuplicateClusterItemDto = {
      fingerprintId: keeper.id,
      relativePath: keeper.relativePath,
      isRecommendedKeep: true,
      matchType: 'keep',
      similarity: 100,
      pHashSim: 1,
      znccSim: 1,
      qualityScore: keeperQuality,
      keeperBadge: elected.keeperBadge,
      diffTags: [],
    };

    const dupItems: DuplicateClusterItemDto[] = [];
    for (const member of members) {
      if (member.id === keeper.id) continue;
      const isExact = member.sha256 === keeper.sha256;
      const edge = adj.get(keeper.id)?.get(member.id);
      const similarity = isExact ? 100 : (edge?.similarity ?? threshold);
      const pHashSim = isExact ? 1 : edge?.pHashSim;
      const znccSim = isExact ? 1 : edge?.znccSim;

      dupItems.push({
        fingerprintId: member.id,
        relativePath: member.relativePath,
        isRecommendedKeep: false,
        matchType: isExact ? 'exact' : 'visual',
        similarity,
        pHashSim,
        znccSim,
        qualityScore: elected.scoresById.get(member.id) ?? 0,
        diffTags: computeDiffTagsAgainstKeeper(member, keeper),
      });
    }

    dupItems.sort((a, b) => {
      if (b.similarity !== a.similarity) return b.similarity - a.similarity;
      return (b.qualityScore ?? 0) - (a.qualityScore ?? 0);
    });

    const items = [keeperItem, ...dupItems];

    let hasExact = false;
    let minSim = 100;
    let maxSim = 0;
    let sumSim = 0;
    for (const item of dupItems) {
      duplicateCount += 1;
      savedBytes += fpById.get(item.fingerprintId)?.sizeBytes || 0;
      if (item.matchType === 'exact') hasExact = true;
      if (item.similarity < minSim) minSim = item.similarity;
      if (item.similarity > maxSim) maxSim = item.similarity;
      sumSim += item.similarity;
    }

    dupClusters.push({
      clusterId: `cluster_${clusterSeq++}`,
      matchType: hasExact && minSim === 100 ? 'exact' : 'visual',
      minSimilarity: minSim,
      avgSimilarity:
        dupItems.length > 0
          ? Math.round((sumSim / dupItems.length) * 10) / 10
          : 100,
      maxSimilarity: maxSim || 100,
      items,
    });
  }

  return {
    clusters: dupClusters,
    uniqueCount: fingerprints.length - duplicateCount,
    duplicateCount,
    savedBytes,
  };
}

interface SessionCacheEntry {
  signatureKey: string;
  fingerprints: ImageFingerprintDto[];
  prepared: PreparedFp[];
  edges: SimilarityEdgeDto[];
  touchedAt: number;
}

@Injectable()
export class ImageDeduplicatorService {
  private readonly logger = new Logger(ImageDeduplicatorService.name);
  private readonly sessionCache = new Map<string, SessionCacheEntry>();

  constructor(
    private readonly imageToolsService: ImageToolsService,
    @Optional() private readonly activityLog?: ActivityLogService,
    @Optional() private readonly aiHub?: AiHubService,
    @Optional() private readonly overnightMode?: OvernightModeService,
    @Optional() private readonly workerPool?: ImageWorkerPoolService,
    @Optional() private readonly asyncJob?: AsyncJobService,
    @Optional() private readonly folderOps?: FolderOpsService,
    @Optional() private readonly zipStreamer?: ZipStreamerService,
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
    const keeperMode: KeeperPriorityMode =
      req?.keeperMode || 'balanced_sharp_size';

    const baseDir = this.imageToolsService.resolveTargetDir(
      req?.hotelFolder,
      req?.localFolderPath,
    );
    const rootFolderName = path.basename(baseDir);
    const isInsideDownloads =
      this.imageToolsService.isDirectlyInsideDownloads(baseDir);

    const allFiles = await this.imageToolsService.walkImageFiles(baseDir);
    const stats = await runWithConcurrencyPool(allFiles, 8, (f) =>
      fs.promises.stat(f).catch(() => null),
    );
    let totalSize = 0;
    for (const s of stats) {
      if (s) totalSize += s.size;
    }
    const signatureKey = `${allFiles.length}:${totalSize}:${allFiles.slice(0, 10).join('|')}`;

    let fingerprints: ImageFingerprintDto[];
    let edges: SimilarityEdgeDto[];

    const isOvernight = Boolean(this.overnightMode?.isOvernightEnabled());
    const deepProfile = this.overnightMode?.getDeepProfile();
    this.overnightMode?.registerActiveJob('dedupe_scanner', `Lọc trùng: ${rootFolderName}`);
    this.asyncJob?.startJob('duplicate_finder', allFiles.length, {
      rootFolderName,
      scope,
      similarityThreshold,
      keeperMode,
    });
    let finishedEarly = false;
    try {
    const cached = !req?.forceRescan ? this.sessionCache.get(baseDir) : undefined;
    if (cached && cached.signatureKey === signatureKey && !isOvernight) {
      cached.touchedAt = Date.now();
      fingerprints = cached.fingerprints;
      edges = cached.edges;
    } else {
      const concurrency = isOvernight
        ? deepProfile?.dedupeConcurrency || 1
        : Math.min(6, Math.max(2, os.cpus().length));
      const batchSz = isOvernight ? 25 : 50;
      const collected: ImageFingerprintDto[] = [];
      let processedCount = 0;

      await runInBatches(
        allFiles,
        batchSz,
        concurrency,
        async (filePath, idx) => {
          if (
            this.asyncJob?.isFinishEarlyRequested('duplicate_finder') ||
            this.asyncJob?.isCancelRequested('duplicate_finder')
          ) {
            finishedEarly = true;
            return null;
          }
          const fp = await this.fingerprintFile(
            filePath,
            baseDir,
            rootFolderName,
            isInsideDownloads,
            idx,
          );
          collected.push(fp);
          processedCount += 1;
          if (processedCount % 20 === 0 || processedCount === allFiles.length) {
            this.asyncJob?.updateCheckpoint('duplicate_finder', processedCount, {
              processed: processedCount,
              total: allFiles.length,
              rootFolderName,
            });
          }
          await this.overnightMode?.maybeFlushMemory(idx + 1);
          return fp;
        },
      );
      fingerprints = collected;

      const prepared = fingerprints.map((fp) => prepareFingerprint(fp));
      edges = this.buildSparseSimilarityEdges(prepared, Boolean(deepProfile?.dedupeFullComparison));

      if (!finishedEarly && fingerprints.length === allFiles.length) {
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
          edges,
          touchedAt: Date.now(),
        });
      }
    }

    let { clusters, uniqueCount, duplicateCount, savedBytes } =
      clusterFromSparseGraph(fingerprints, edges, {
        scope,
        similarityThreshold,
        keeperMode,
      });

    // Tùy chọn kiểm chứng cụm trùng biên bằng AI (khi Công tắc step2_dedup_verify = BẬT)
    if (
      clusters.some((c) => c.matchType === 'visual' && c.minSimilarity < 92) &&
      this.aiHub?.isWorkflowEnabled('step2_dedup_verify')
    ) {
      clusters = await this.verifyBorderlineClustersWithAi(
        clusters,
        baseDir,
      );
      const fpSizeMap = new Map(fingerprints.map((f) => [f.id, f.sizeBytes]));
      duplicateCount = 0;
      savedBytes = 0;
      for (const cl of clusters) {
        for (const it of cl.items) {
          if (!it.isRecommendedKeep) {
            duplicateCount += 1;
            savedBytes += fpSizeMap.get(it.fingerprintId) || 0;
          }
        }
      }
      uniqueCount = fingerprints.length - duplicateCount;
    }

    const durationMs = Date.now() - startedAt;
    this.logger.log(
      `Quét 4 tầng "${rootFolderName}" (${fingerprints.length} ảnh, ${edges.length} cạnh >=55%, scope=${scope}, threshold=${similarityThreshold}%, mode=${keeperMode}): ${duplicateCount} ảnh trùng/na ná trong ${durationMs}ms`,
    );

    const scanResult: ScanDuplicatesResponse = {
      rootFolderName,
      localFolderPath: baseDir,
      isInsideDownloads,
      hotelFolder: isInsideDownloads ? rootFolderName : undefined,
      scope,
      similarityThreshold,
      keeperMode,
      totalScanned: fingerprints.length,
      uniqueCount,
      duplicateCount,
      savedBytes,
      durationMs,
      fingerprints,
      clusters,
      edges,
    };

    this.asyncJob?.completeJob(
      'duplicate_finder',
      {
        rootFolderName,
        totalScanned: fingerprints.length,
        uniqueCount,
        duplicateCount,
        savedBytes,
        clusterCount: clusters.length,
        durationMs,
        finishedEarly,
      },
      fingerprints.length,
      finishedEarly ? 'finished_early' : 'completed',
    );

    return scanResult;
    } catch (err) {
      this.asyncJob?.failJob(
        'duplicate_finder',
        err instanceof Error ? err.message : String(err),
      );
      throw err;
    } finally {
      this.overnightMode?.unregisterActiveJob('dedupe_scanner');
    }
  }

  /**
   * Uses AiHubService (`step2_dedup_verify`, precision vision profile) to double-check
   * borderline visual duplicate clusters (< 92% similarity) so distinct angles are not
   * mistakenly flagged as duplicates. Fails closed to keeping the offline clusters untouched.
   */
  private async verifyBorderlineClustersWithAi(
    clusters: DuplicateClusterDto[],
    baseDir: string,
  ): Promise<DuplicateClusterDto[]> {
    if (!this.aiHub?.isWorkflowEnabled('step2_dedup_verify')) {
      return clusters;
    }

    const isOvernight = Boolean(this.overnightMode?.isOvernightEnabled());
    const deepProfile = this.overnightMode?.getDeepProfile();
    const borderlineCandidates = clusters.filter((c) => {
      if (c.matchType !== 'visual') return false;
      if (isOvernight) {
        return c.minSimilarity >= 74 && c.minSimilarity < 92;
      }
      return c.minSimilarity < 92;
    });
    const borderline = isOvernight
      ? borderlineCandidates
      : borderlineCandidates.slice(0, 8);
    if (borderline.length === 0) return clusters;

    const aiResizePx = deepProfile?.enabled ? deepProfile.dedupeAiResizePx : 640;
    const aiQuality = deepProfile?.enabled ? 85 : 78;

    const updated = clusters.map((c) => ({ ...c, items: [...c.items] }));
    const byId = new Map(updated.map((c) => [c.clusterId, c]));

    for (const cl of borderline) {
      const keeper = cl.items.find((i) => i.isRecommendedKeep) || cl.items[0];
      const candidates = cl.items.filter(
        (i) => !i.isRecommendedKeep && i.similarity < 92,
      );
      if (!keeper || candidates.length === 0) continue;

      try {
        const keeperPath = path.resolve(baseDir, keeper.relativePath);
        const keeperRaw = await fs.promises.readFile(keeperPath);
        const keeperBuf = await sharp(keeperRaw, { failOn: 'none' })
          .rotate()
          .resize(aiResizePx, aiResizePx, { fit: 'inside', withoutEnlargement: true })
          .jpeg({ quality: aiQuality })
          .toBuffer();

        const sliceCands = candidates.slice(0, 4);
        const parts: unknown[] = [
          {
            text:
              `Compare reference hotel photo [REF] against candidates [0..${sliceCands.length - 1}]. ` +
              `Mark same=1 ONLY if both photos depict essentially the SAME camera angle & scene (true duplicate/near-duplicate). ` +
              `Mark same=0 if different room angle, different furniture layout, or different room. ` +
              `Reply ONLY JSON array: [{"i":0,"same":1}].`,
          },
          { text: '[REF]' },
          {
            inlineData: {
              mimeType: 'image/jpeg',
              data: keeperBuf.toString('base64'),
            },
          },
        ];

        for (let i = 0; i < sliceCands.length; i++) {
          const candPath = path.resolve(baseDir, sliceCands[i].relativePath);
          const candRaw = await fs.promises.readFile(candPath);
          const candBuf = await sharp(candRaw, { failOn: 'none' })
            .rotate()
            .resize(aiResizePx, aiResizePx, { fit: 'inside', withoutEnlargement: true })
            .jpeg({ quality: aiQuality })
            .toBuffer();
          parts.push({ text: `[${i}]` });
          parts.push({
            inlineData: {
              mimeType: 'image/jpeg',
              data: candBuf.toString('base64'),
            },
          });
        }

        const resp = await this.aiHub.generateJsonForWorkflow(
          'step2_dedup_verify',
          parts,
          {
            profile: 'vision_precision',
            timeoutMs: 20_000,
            maxOutputTokens: 200,
            disableThinking: true,
          },
        );

        if (Array.isArray(resp.json)) {
          const distinctIds = new Set<string>();
          for (const row of resp.json) {
            const rec = row as Record<string, unknown>;
            const idx = Number(rec?.i);
            if (
              Number.isInteger(idx) &&
              idx >= 0 &&
              idx < sliceCands.length &&
              (rec?.same === 0 || rec?.same === false)
            ) {
              distinctIds.add(sliceCands[idx].fingerprintId);
            }
          }
          if (distinctIds.size > 0) {
            const target = byId.get(cl.clusterId);
            if (target) {
              target.items = target.items.filter(
                (it) => !distinctIds.has(it.fingerprintId),
              );
            }
          }
        }
      } catch (err) {
        this.logger.debug(
          `AI borderline dedup check skipped for ${cl.clusterId}: ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      }
    }

    return updated.filter((c) => c.items.length >= 2);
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

    const cachedFp = this.asyncJob?.getCachedFileResult<FingerprintDedupResult>(
      'dedup_fingerprint_v1',
      fullPath,
    );
    if (cachedFp && cachedFp.sha256) {
      return {
        id: `fp_${idx}_${cachedFp.sha256.slice(0, 10)}`,
        relativePath: `${rootFolderName}/${relInside}`,
        parentRelDir,
        folderName,
        fileName,
        sizeBytes: cachedFp.fileSizeBytes,
        width: cachedFp.width,
        height: cachedFp.height,
        sha256: cachedFp.sha256,
        pHashHex: cachedFp.pHashHex,
        zncc24B64: cachedFp.zncc24B64,
        hsv60: cachedFp.hsv60,
        hsvGrid: cachedFp.hsvGrid,
        edge32: cachedFp.edge32,
        sharpnessScore: cachedFp.sharpnessScore,
        rawSharpness: cachedFp.rawSharpness,
        bpp: cachedFp.bpp,
        localUrl,
      };
    }

    if (this.workerPool) {
      try {
        const wRes = await this.workerPool.fingerprintDedup({
          filePath: fullPath,
        });
        this.asyncJob?.setCachedFileResult(
          'dedup_fingerprint_v1',
          fullPath,
          wRes,
        );
        return {
          id: `fp_${idx}_${wRes.sha256.slice(0, 10)}`,
          relativePath: `${rootFolderName}/${relInside}`,
          parentRelDir,
          folderName,
          fileName,
          sizeBytes: wRes.fileSizeBytes,
          width: wRes.width,
          height: wRes.height,
          sha256: wRes.sha256,
          pHashHex: wRes.pHashHex,
          zncc24B64: wRes.zncc24B64,
          hsv60: wRes.hsv60,
          hsvGrid: wRes.hsvGrid,
          edge32: wRes.edge32,
          sharpnessScore: wRes.sharpnessScore,
          rawSharpness: wRes.rawSharpness,
          bpp: wRes.bpp,
          localUrl,
        };
      } catch {
        // Fallback to local sharp execution if worker fails
      }
    }

    let buf: Buffer | null = null;
    try {
      buf = await fs.promises.readFile(fullPath);
    } catch {
      buf = null;
    }
    const sha256 = buf
      ? crypto.createHash('sha256').update(buf).digest('hex')
      : crypto.createHash('sha256').update(`unreadable_${relInside}`).digest('hex');

    let width = 0;
    let height = 0;
    let pHashHex = '';
    let zncc24B64 = '';
    let hsv60: number[] = [];
    let hsvGrid: number[] = [];
    let edge32: number[] = [];
    let sharpnessScore = 0;
    let rawSharpness = 0;
    let bpp = 0;

    if (buf) {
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

      const rgb64Promise = (async () => {
        if (width > 0 && height > 0) {
          const aspect = width / height;
          if (aspect > 1.55) {
            const cropW = Math.min(
              width,
              Math.max(1, Math.round(height * 1.55)),
            );
            const left = Math.max(0, Math.floor((width - cropW) / 2));
            return sharp(buf)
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
          }
          if (aspect < 0.75) {
            const cropH = Math.min(
              height,
              Math.max(1, Math.round(width / 0.75)),
            );
            const top = Math.max(0, Math.floor((height - cropH) / 2));
            return sharp(buf)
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
          }
        }
        return sharp(buf)
          .rotate()
          .resize(64, 64, { fit: 'fill' })
          .removeAlpha()
          .raw()
          .toBuffer();
      })();

      const luma512Promise = sharp(buf)
        .rotate()
        .resize(512, 512, { fit: 'inside', withoutEnlargement: true })
        .grayscale()
        .raw()
        .toBuffer({ resolveWithObject: true });

      const [rgb64, lumaObj] = await Promise.all([rgb64Promise, luma512Promise]);

      const sig = extractVisualSignatureFromRgb64(rgb64);
      pHashHex = sig.pHashHex;
      zncc24B64 = sig.zncc24B64;
      hsv60 = sig.hsv60;
      hsvGrid = sig.hsvGrid;
      edge32 = sig.edge32;

      const sharpRes = computeTruePerceptualSharpness(
        lumaObj.data,
        lumaObj.info.width,
        lumaObj.info.height,
        width || lumaObj.info.width,
        height || lumaObj.info.height,
        buf.length,
      );
      rawSharpness = sharpRes.rawSharpness;
      sharpnessScore =
        sharpRes.effectiveSharpness > 0
          ? sharpRes.effectiveSharpness
          : sig.fallbackSharpness;
      bpp = sharpRes.bpp;
      } catch {
        // Giữ SHA-256 fallback nếu file không giải mã được
      }
    }

    const dto: ImageFingerprintDto = {
      id: `fp_${idx}_${sha256.slice(0, 10)}`,
      relativePath: `${rootFolderName}/${relInside}`,
      parentRelDir,
      folderName,
      fileName,
      sizeBytes: buf?.length ?? 0,
      width,
      height,
      sha256,
      pHashHex,
      zncc24B64,
      hsv60,
      hsvGrid,
      edge32,
      sharpnessScore,
      rawSharpness,
      bpp,
      localUrl,
    };

    if (buf) {
      this.asyncJob?.setCachedFileResult('dedup_fingerprint_v1', fullPath, {
        sha256,
        fileSizeBytes: buf.length,
        width,
        height,
        isLandscape: width >= height,
        sharpnessScore,
        rawSharpness,
        bpp,
        pHashHex,
        zncc24B64,
        hsv60,
        hsvGrid,
        edge32,
      } satisfies FingerprintDedupResult);
    }

    return dto;
  }

  private computePairSimilarityDetail(
    a: PreparedFp,
    b: PreparedFp,
    minRequiredPct: number,
    isLargeScale = false,
  ): { similarity: number; pHashSim: number; znccSim: number } {
    if (a.fp.sha256 === b.fp.sha256) {
      return { similarity: 100, pHashSim: 1, znccSim: 1 };
    }
    if (!a.hasVisual || !b.hasVisual) {
      return { similarity: 0, pHashSim: 0, znccSim: 0 };
    }

    if (
      a.fp.width > 0 &&
      a.fp.height > 0 &&
      b.fp.width > 0 &&
      b.fp.height > 0
    ) {
      const arA = a.fp.width / a.fp.height;
      const arB = b.fp.width / b.fp.height;
      // Rào chắn hướng ảnh đối lập (ngang vs dọc)
      if ((arA > 1.08 && arB < 0.92) || (arA < 0.92 && arB > 1.08)) {
        return { similarity: 0, pHashSim: 0, znccSim: 0 };
      }
      const arDiff = Math.abs(arA - arB) / Math.max(arA, arB);
      if (arDiff > 0.35) {
        return { similarity: 0, pHashSim: 0, znccSim: 0 };
      }
    }

    const hamming =
      popcount32(a.pHashHi ^ b.pHashHi) + popcount32(a.pHashLo ^ b.pHashLo);
    // Khi N > 300 ảnh: lọc phễu bitwise pHash Hamming trước khi tính HSV / Sobel / ZNCC
    if (isLargeScale && hamming > 22) {
      return { similarity: 0, pHashSim: (64 - hamming) / 64, znccSim: 0 };
    }
    const pHashSim = (64 - hamming) / 64;

    const gridSim = computeHsvGridSimilarity(a.fp.hsvGrid, b.fp.hsvGrid);
    const spatialHsvSim = gridSim >= 0 ? gridSim : dotFloat(a.hsvUnit, b.hsvUnit);
    const edgeHistSim = dotFloat(a.edgeUnit, b.edgeUnit);

    // Chặn trên toán học (zncc <= 1): cắt tỉa cặp chắc chắn dưới ngưỡng mà không sai số
    const maxPossible =
      (0.3 * pHashSim + 0.35 + 0.2 * spatialHsvSim + 0.15 * edgeHistSim) * 100;
    if (maxPossible < minRequiredPct) {
      return { similarity: 0, pHashSim, znccSim: 0 };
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

    return {
      similarity: sim,
      pHashSim: Math.round(pHashSim * 1000) / 1000,
      znccSim: Math.round(maxShiftedZNCC * 1000) / 1000,
    };
  }

  private buildSparseSimilarityEdges(
    prepared: PreparedFp[],
    fullComparison = false,
  ): SimilarityEdgeDto[] {
    const n = prepared.length;
    const isLargeScale = fullComparison ? false : n > 300;
    const MAX_EDGES_PER_NODE = fullComparison ? Math.max(25, n) : 25;

    const topByNode: Array<
      Array<{ otherIdx: number; similarity: number; pHashSim: number; znccSim: number }>
    > = Array.from({ length: n }, () => []);

    const pushTop = (
      nodeIdx: number,
      entry: { otherIdx: number; similarity: number; pHashSim: number; znccSim: number },
    ) => {
      const arr = topByNode[nodeIdx];
      if (arr.length < MAX_EDGES_PER_NODE) {
        arr.push(entry);
        return;
      }
      let minPos = 0;
      for (let k = 1; k < arr.length; k++) {
        if (arr[k].similarity < arr[minPos].similarity) minPos = k;
      }
      if (entry.similarity > arr[minPos].similarity) {
        arr[minPos] = entry;
      }
    };

    for (let i = 0; i < n; i++) {
      const a = prepared[i];
      for (let j = i + 1; j < n; j++) {
        const b = prepared[j];
        const res = this.computePairSimilarityDetail(a, b, 55, isLargeScale);
        if (res.similarity >= 55) {
          pushTop(i, {
            otherIdx: j,
            similarity: res.similarity,
            pHashSim: res.pHashSim,
            znccSim: res.znccSim,
          });
          pushTop(j, {
            otherIdx: i,
            similarity: res.similarity,
            pHashSim: res.pHashSim,
            znccSim: res.znccSim,
          });
        }
      }
    }

    const seenPairs = new Set<string>();
    const edges: SimilarityEdgeDto[] = [];
    for (let i = 0; i < n; i++) {
      for (const item of topByNode[i]) {
        const lo = i < item.otherIdx ? i : item.otherIdx;
        const hi = i < item.otherIdx ? item.otherIdx : i;
        const pairKey = `${lo}:${hi}`;
        if (seenPairs.has(pairKey)) continue;
        seenPairs.add(pairKey);
        edges.push({
          a: prepared[lo].fp.id,
          b: prepared[hi].fp.id,
          similarity: item.similarity,
          pHashSim: item.pHashSim,
          znccSim: item.znccSim,
        });
      }
    }
    return edges;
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

    if (action === 'delete' && this.folderOps) {
      const res = await this.folderOps.deleteFilesInPlace(baseDir, relList, {
        renumberAiFiles: req?.renumberAiFiles,
        cleanupEmptyDirs: true,
        toolName: 'Lọc ảnh trùng (Xóa trực tiếp)',
      });
      this.sessionCache.delete(baseDir);
      const freedBytesVal = Number(res.details?.freedBytes || 0);
      const renumberedVal = Number(res.details?.renumberedCount || 0);
      const freedMb = (freedBytesVal / (1024 * 1024)).toFixed(2);
      const thresholdText =
        typeof req?.similarityThreshold === 'number'
          ? `Ngưỡng ${req.similarityThreshold}% • `
          : '';
      const keptText =
        typeof req?.totalScanned === 'number'
          ? `Giữ ${Math.max(0, req.totalScanned - res.deletedCount)} ảnh • `
          : '';

      this.activityLog?.record({
        step: 'step2',
        toolName: 'Lọc ảnh trùng',
        targetName: path.basename(baseDir),
        inputSummary: 'Xóa trực tiếp (có điểm khôi phục)',
        outputDir: baseDir,
        statsText: `${thresholdText}${keptText}Đã xử lý ${res.deletedCount} ảnh trùng (${freedMb} MB)${renumberedVal > 0 ? ` • đánh số lại ${renumberedVal}` : ''}`,
        durationSec: 0,
        status: 'success',
      });

      return {
        action,
        processedCount: res.deletedCount,
        skippedCount: res.skippedCount,
        freedBytes: freedBytesVal,
        renumberedCount: renumberedVal,
        outputPath: baseDir,
      };
    }

    const backupRoot = path.join(baseDir, '_Duplicates_Backup');
    let processedCount = 0;
    let skippedCount = 0;
    let freedBytes = 0;

    await runInBatches(relList, 50, 6, async (rawRel) => {
      const normalized = rawRel.replace(/\\/g, '/').replace(/^\/+/, '');
      const stripped = normalized.startsWith(`${rootName}/`)
        ? normalized.slice(rootName.length + 1)
        : normalized;

      const srcPath = this.imageToolsService.resolveInside(baseDir, stripped);
      if (!fs.existsSync(srcPath)) {
        skippedCount += 1;
        return;
      }

      const stat = await fs.promises.stat(srcPath).catch(() => null);
      if (!stat || !stat.isFile()) {
        skippedCount += 1;
        return;
      }

      try {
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
      } catch {
        skippedCount += 1;
      }
    });

    let renumberedCount = 0;
    if (req?.renumberAiFiles) {
      renumberedCount = await this.renumberRemainingAiFiles(baseDir);
    }

    this.sessionCache.delete(baseDir);

    const thresholdText =
      typeof req?.similarityThreshold === 'number'
        ? `Ngưỡng ${req.similarityThreshold}% • `
        : '';
    const keptText =
      typeof req?.totalScanned === 'number'
        ? `Giữ ${Math.max(0, req.totalScanned - processedCount)} ảnh • `
        : '';
    const freedMb = (freedBytes / (1024 * 1024)).toFixed(2);

    this.activityLog?.record({
      step: 'step2',
      toolName: 'Lọc ảnh trùng',
      targetName: path.basename(baseDir),
      inputSummary:
        action === 'backup' ? 'Chuyển sang _Duplicates_Backup' : 'Xóa trực tiếp',
      outputDir: baseDir,
      statsText: `${thresholdText}${keptText}Đã xử lý ${processedCount} ảnh trùng (${freedMb} MB)${renumberedCount > 0 ? ` • đánh số lại ${renumberedCount}` : ''}`,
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
      } catch {
        for (const op of moved) {
          if (fs.existsSync(op.tmpPath) && !fs.existsSync(op.oldPath)) {
            await fs.promises
              .rename(op.tmpPath, op.oldPath)
              .catch(() => undefined);
          }
        }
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

  async executeDedupDual(
    req: {
      hotelFolder?: string;
      localFolderPath?: string;
      mode: FolderOutputMode;
      duplicateRelativePaths: string[];
      renumberAiFiles?: boolean;
      similarityThreshold?: number;
      totalScanned?: number;
      zipFileName?: string;
    },
    res?: import('express').Response,
  ) {
    const baseDir = this.imageToolsService.resolveTargetDir(
      req?.hotelFolder,
      req?.localFolderPath,
    );
    const rootName = path.basename(baseDir);
    const dupRelList = Array.isArray(req?.duplicateRelativePaths)
      ? Array.from(new Set(req.duplicateRelativePaths.filter(Boolean)))
      : [];

    if (req.mode === 'zip') {
      if (!this.zipStreamer || !res) {
        throw new BadRequestException('Dịch vụ xuất .ZIP chưa sẵn sàng.');
      }

      const excludeSet = new Set(
        dupRelList.map((raw) => {
          const norm = raw.replace(/\\/g, '/').replace(/^\/+/, '');
          const stripped = norm.toLowerCase().startsWith(`${rootName.toLowerCase()}/`)
            ? norm.slice(rootName.length + 1)
            : norm;
          return stripped.toLowerCase();
        }),
      );

      const allEntries: Array<{ rel: string; abs: string }> = [];
      const walk = async (dir: string) => {
        const items = await fs.promises
          .readdir(dir, { withFileTypes: true })
          .catch(() => [] as fs.Dirent[]);
        items.sort((a, b) =>
          a.name.localeCompare(b.name, 'vi', { numeric: true, sensitivity: 'base' }),
        );
        for (const item of items) {
          if (isSystemJunkName(item.name)) continue;
          const full = path.join(dir, item.name);
          if (item.isDirectory()) {
            await walk(full);
          } else if (
            item.isFile() &&
            isSupportedImageExt(path.extname(item.name).toLowerCase())
          ) {
            const rel = path
              .relative(baseDir, full)
              .split(path.sep)
              .join('/');
            if (!excludeSet.has(rel.toLowerCase())) {
              allEntries.push({ rel, abs: full });
            }
          }
        }
      };
      await walk(baseDir);

      if (allEntries.length === 0) {
        throw new BadRequestException(
          'Không còn ảnh nào được giữ lại để xuất file .ZIP.',
        );
      }

      const virtualEntries: VirtualTreeEntry[] = [];
      if (req.renumberAiFiles) {
        const byDir = new Map<string, Array<{ rel: string; abs: string }>>();
        for (const item of allEntries) {
          const dirKey = path.posix.dirname(item.rel);
          const arr = byDir.get(dirKey) || [];
          arr.push(item);
          byDir.set(dirKey, arr);
        }

        for (const [dirKey, dirItems] of byDir.entries()) {
          const groups = new Map<
            string,
            {
              prefix: string;
              suffix: string;
              padWidth: number;
              items: Array<{ rel: string; abs: string; fileName: string; num: number }>;
            }
          >();
          const nonAi: Array<{ rel: string; abs: string }> = [];

          for (const item of dirItems) {
            const base = path.posix.basename(item.rel);
            const match = base.match(/^(.*?)(\d+)(_ai\.jpe?g)$/i);
            if (!match) {
              nonAi.push(item);
              continue;
            }
            const [, prefix, numStr, suffix] = match;
            const gKey = `${prefix.toLowerCase()}::${suffix.toLowerCase()}`;
            const g = groups.get(gKey) || {
              prefix,
              suffix,
              padWidth: 1,
              items: [],
            };
            if (numStr.length > 1 && numStr.startsWith('0')) {
              g.padWidth = Math.max(g.padWidth, numStr.length);
            }
            g.items.push({ ...item, fileName: base, num: Number(numStr) });
            groups.set(gKey, g);
          }

          for (const item of nonAi) {
            virtualEntries.push({
              archiveRelativePath: `${rootName}/${item.rel}`,
              sourcePath: item.abs,
            });
          }

          for (const g of groups.values()) {
            g.items.sort((a, b) => a.num - b.num);
            g.items.forEach((it, idx) => {
              const nextNum = idx + 1;
              const numStr =
                g.padWidth > 1
                  ? String(nextNum).padStart(g.padWidth, '0')
                  : String(nextNum);
              const nextName = `${g.prefix}${numStr}${g.suffix}`;
              const nextRel =
                dirKey && dirKey !== '.' ? `${dirKey}/${nextName}` : nextName;
              virtualEntries.push({
                archiveRelativePath: `${rootName}/${nextRel}`,
                sourcePath: it.abs,
              });
            });
          }
        }
      } else {
        for (const item of allEntries) {
          virtualEntries.push({
            archiveRelativePath: `${rootName}/${item.rel}`,
            sourcePath: item.abs,
          });
        }
      }

      const zipName = req.zipFileName || `${rootName}_deduped.zip`;
      return this.zipStreamer.streamVirtualEntriesToResponse(
        res,
        virtualEntries,
        zipName,
      );
    }

    if (!this.folderOps) {
      throw new BadRequestException('Dịch vụ thao tác thư mục gốc chưa sẵn sàng.');
    }

    const inPlaceRes = await this.folderOps.deleteFilesInPlace(baseDir, dupRelList, {
      renumberAiFiles: req.renumberAiFiles,
      cleanupEmptyDirs: true,
      toolName: 'Lọc ảnh trùng trực tiếp',
    });
    this.sessionCache.delete(baseDir);

    const freedBytes = Number(inPlaceRes.details?.freedBytes || 0);
    const renumberedCount = Number(inPlaceRes.details?.renumberedCount || 0);

    this.activityLog?.record({
      step: 'step2',
      toolName: 'Lọc ảnh trùng trực tiếp',
      targetName: rootName,
      inputSummary: `Xóa ${inPlaceRes.deletedCount} ảnh trùng`,
      outputDir: baseDir,
      statsText: `Đã xóa ${inPlaceRes.deletedCount} ảnh trùng (${(freedBytes / (1024 * 1024)).toFixed(2)} MB), snapshot ${inPlaceRes.snapshotId}`,
      durationSec: 0,
      status: 'success',
    });

    return {
      ok: true,
      mode: 'inplace' as const,
      snapshotId: inPlaceRes.snapshotId,
      processedCount: inPlaceRes.deletedCount,
      deletedCount: inPlaceRes.deletedCount,
      skippedCount: inPlaceRes.skippedCount,
      removedEmptyDirs: inPlaceRes.removedEmptyDirs,
      freedBytes,
      renumberedCount,
      outputPath: baseDir,
      message: inPlaceRes.message,
    };
  }
}
