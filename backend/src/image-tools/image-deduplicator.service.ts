import {
  BadRequestException,
  Injectable,
  Logger,
} from '@nestjs/common';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import sharp from 'sharp';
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
  dHashHex: string;
  rgbGrid: number[];
  localUrl: string;
}

export interface DuplicateClusterItemDto {
  fingerprintId: string;
  relativePath: string;
  isRecommendedKeep: boolean;
  matchType: 'keep' | 'exact' | 'visual';
  similarity: number;
  hammingDistance: number;
  avgRgbDiff: number;
}

export interface DuplicateClusterDto {
  clusterId: string;
  matchType: 'exact' | 'visual';
  maxSimilarity: number;
  items: DuplicateClusterItemDto[];
}

export interface ScanDuplicatesRequest {
  hotelFolder?: string;
  localFolderPath?: string;
  scope?: DeduplicateScope;
  similarityThreshold?: number;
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

function hexToUint32Words(hex: string): Uint32Array {
  const words = new Uint32Array(8);
  for (let i = 0; i < 8; i++) {
    words[i] = parseInt(hex.slice(i * 8, i * 8 + 8), 16) >>> 0;
  }
  return words;
}

function popcount32(x: number): number {
  let v = x >>> 0;
  v = v - ((v >>> 1) & 0x55555555);
  v = (v & 0x33333333) + ((v >>> 2) & 0x33333333);
  return ((((v + (v >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24) & 0xff;
}

function hammingDistanceWords(a: Uint32Array, b: Uint32Array): number {
  let dist = 0;
  for (let i = 0; i < 8; i++) {
    dist += popcount32(a[i] ^ b[i]);
  }
  return dist;
}

function computeRgbDiff(
  a: number[],
  b: number[],
): { avgDiff: number; maxCellDiff: number } {
  if (a.length !== 48 || b.length !== 48) {
    return { avgDiff: 0, maxCellDiff: 0 };
  }
  let totalAbs = 0;
  let maxCellDiff = 0;
  for (let cell = 0; cell < 16; cell++) {
    const idx = cell * 3;
    const dr = Math.abs(a[idx] - b[idx]);
    const dg = Math.abs(a[idx + 1] - b[idx + 1]);
    const db = Math.abs(a[idx + 2] - b[idx + 2]);
    totalAbs += dr + dg + db;
    const cellMean = (dr + dg + db) / 3;
    if (cellMean > maxCellDiff) {
      maxCellDiff = cellMean;
    }
  }
  return {
    avgDiff: totalAbs / 48,
    maxCellDiff,
  };
}

@Injectable()
export class ImageDeduplicatorService {
  private readonly logger = new Logger(ImageDeduplicatorService.name);

  constructor(private readonly imageToolsService: ImageToolsService) {}

  async scanDuplicates(
    req: ScanDuplicatesRequest,
  ): Promise<ScanDuplicatesResponse> {
    const startedAt = Date.now();
    const scope: DeduplicateScope =
      req?.scope === 'per_folder' ? 'per_folder' : 'all';
    const similarityThreshold = Math.min(
      100,
      Math.max(90, Number(req?.similarityThreshold ?? 97) || 97),
    );

    const baseDir = this.imageToolsService.resolveTargetDir(
      req?.hotelFolder,
      req?.localFolderPath,
    );
    const rootFolderName = path.basename(baseDir);
    const isInsideDownloads =
      this.imageToolsService.isDirectlyInsideDownloads(baseDir);

    const allFiles = await this.imageToolsService.walkImageFiles(baseDir);
    const totalFiles = allFiles.length;
    const fingerprints: ImageFingerprintDto[] = new Array(totalFiles);

    const concurrency = Math.min(8, Math.max(2, os.cpus().length));
    let cursor = 0;

    const worker = async () => {
      while (true) {
        const idx = cursor++;
        if (idx >= totalFiles) break;
        const fullPath = allFiles[idx];
        fingerprints[idx] = await this.fingerprintFile(
          fullPath,
          baseDir,
          rootFolderName,
          isInsideDownloads,
          idx,
        );
      }
    };

    await Promise.all(
      Array.from({ length: Math.min(concurrency, Math.max(1, totalFiles)) }, () =>
        worker(),
      ),
    );

    const { clusters, uniqueCount, duplicateCount, savedBytes } =
      this.clusterFingerprints(fingerprints, scope, similarityThreshold);

    const durationMs = Date.now() - startedAt;
    this.logger.log(
      `Quét trùng "${rootFolderName}" (${totalFiles} ảnh, scope=${scope}, threshold=${similarityThreshold}%): ${duplicateCount} ảnh trùng trong ${durationMs}ms`,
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
    let dHashHex = '';
    let rgbGrid: number[] = [];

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

      const [dHashBuf, rgbBuf] = await Promise.all([
        sharp(buf)
          .rotate()
          .resize(17, 16, { fit: 'fill' })
          .greyscale()
          .raw()
          .toBuffer(),
        sharp(buf)
          .rotate()
          .resize(4, 4, { fit: 'fill' })
          .removeAlpha()
          .raw()
          .toBuffer(),
      ]);

      const hashBytes = Buffer.alloc(32);
      for (let y = 0; y < 16; y++) {
        for (let x = 0; x < 16; x++) {
          const left = dHashBuf[y * 17 + x];
          const right = dHashBuf[y * 17 + x + 1];
          if (left > right) {
            const bitIdx = y * 16 + x;
            hashBytes[bitIdx >> 3] |= 1 << (7 - (bitIdx & 7));
          }
        }
      }
      dHashHex = hashBytes.toString('hex');

      const grid: number[] = [];
      const maxLen = Math.min(48, rgbBuf.length);
      for (let i = 0; i < maxLen; i++) {
        grid.push(rgbBuf[i]);
      }
      rgbGrid = grid;
    } catch {
      // File hỏng hoặc SVG đặc biệt không decode được bằng sharp: giữ SHA-256 fallback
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
      dHashHex,
      rgbGrid,
      localUrl,
    };
  }

  private clusterFingerprints(
    fingerprints: ImageFingerprintDto[],
    scope: DeduplicateScope,
    similarityThreshold: number,
  ): {
    clusters: DuplicateClusterDto[];
    uniqueCount: number;
    duplicateCount: number;
    savedBytes: number;
  } {
    // Sắp xếp theo độ ưu tiên giữ lại trước khi gom cụm
    const sorted = [...fingerprints].sort((a, b) => {
      const areaDiff = b.width * b.height - a.width * a.height;
      if (areaDiff !== 0) return areaDiff;

      const sizeDiff = b.sizeBytes - a.sizeBytes;
      if (sizeDiff !== 0) return sizeDiff;

      const genDiff =
        getGeneralFolderRank(a.folderName) - getGeneralFolderRank(b.folderName);
      if (genDiff !== 0) return genDiff;

      const folderCmp = a.folderName.localeCompare(b.folderName, 'en', {
        numeric: true,
        sensitivity: 'base',
      });
      if (folderCmp !== 0) return folderCmp;

      return a.fileName.localeCompare(b.fileName, 'en', {
        numeric: true,
        sensitivity: 'base',
      });
    });

    const maxHamming =
      similarityThreshold >= 100
        ? 0
        : Math.ceil(((100 - similarityThreshold) / 100) * 256);
    const maxAvgRgbDiff =
      similarityThreshold >= 99
        ? 8
        : similarityThreshold >= 97
          ? 14
          : 14 + (97 - similarityThreshold) * 1.8;
    const maxCellRgbDiff =
      similarityThreshold >= 99
        ? 20
        : similarityThreshold >= 97
          ? 32
          : 32 + (97 - similarityThreshold) * 3.0;

    interface InternalCluster {
      rep: ImageFingerprintDto;
      repWords: Uint32Array | null;
      items: DuplicateClusterItemDto[];
    }

    const buckets = new Map<string, ImageFingerprintDto[]>();
    for (const fp of sorted) {
      const key = scope === 'per_folder' ? fp.parentRelDir : '__ALL__';
      const arr = buckets.get(key) || [];
      arr.push(fp);
      buckets.set(key, arr);
    }

    const allClusters: InternalCluster[] = [];

    for (const bucketItems of buckets.values()) {
      const shaMap = new Map<string, InternalCluster>();
      const visualClusters: InternalCluster[] = [];

      for (const fp of bucketItems) {
        const exactMatch = shaMap.get(fp.sha256);
        if (exactMatch) {
          exactMatch.items.push({
            fingerprintId: fp.id,
            relativePath: fp.relativePath,
            isRecommendedKeep: false,
            matchType: 'exact',
            similarity: 100,
            hammingDistance: 0,
            avgRgbDiff: 0,
          });
          continue;
        }

        let bestCluster: InternalCluster | null = null;
        let bestHamming = Number.MAX_SAFE_INTEGER;
        let bestRgbDiff = Number.MAX_SAFE_INTEGER;

        const hasValidHash = fp.dHashHex.length === 64;
        const fpWords = hasValidHash ? hexToUint32Words(fp.dHashHex) : null;
        const fpAspect =
          fp.width > 0 && fp.height > 0 ? fp.width / fp.height : 0;

        if (fpWords && maxHamming > 0) {
          for (const cluster of visualClusters) {
            if (!cluster.repWords) continue;

            const rep = cluster.rep;
            if (fpAspect > 0 && rep.width > 0 && rep.height > 0) {
              const repAspect = rep.width / rep.height;
              const aspectDiff =
                Math.abs(fpAspect - repAspect) / Math.max(fpAspect, repAspect);
              if (aspectDiff >= 0.03) continue;
            }

            const hamming = hammingDistanceWords(fpWords, cluster.repWords);
            if (hamming > maxHamming) continue;

            const rgb = computeRgbDiff(fp.rgbGrid, rep.rgbGrid);
            if (
              fp.rgbGrid.length === 48 &&
              rep.rgbGrid.length === 48 &&
              (rgb.avgDiff > maxAvgRgbDiff || rgb.maxCellDiff > maxCellRgbDiff)
            ) {
              continue;
            }

            if (
              hamming < bestHamming ||
              (hamming === bestHamming && rgb.avgDiff < bestRgbDiff)
            ) {
              bestCluster = cluster;
              bestHamming = hamming;
              bestRgbDiff = rgb.avgDiff;
            }
          }
        }

        if (bestCluster) {
          const similarity =
            Math.round(((256 - bestHamming) / 256) * 1000) / 10;
          bestCluster.items.push({
            fingerprintId: fp.id,
            relativePath: fp.relativePath,
            isRecommendedKeep: false,
            matchType: 'visual',
            similarity,
            hammingDistance: bestHamming,
            avgRgbDiff: Math.round(bestRgbDiff * 10) / 10,
          });
        } else {
          const created: InternalCluster = {
            rep: fp,
            repWords: fpWords,
            items: [
              {
                fingerprintId: fp.id,
                relativePath: fp.relativePath,
                isRecommendedKeep: true,
                matchType: 'keep',
                similarity: 100,
                hammingDistance: 0,
                avgRgbDiff: 0,
              },
            ],
          };
          shaMap.set(fp.sha256, created);
          visualClusters.push(created);
          allClusters.push(created);
        }
      }
    }

    const dupClusters: DuplicateClusterDto[] = [];
    let duplicateCount = 0;
    let savedBytes = 0;
    const fpById = new Map(fingerprints.map((f) => [f.id, f]));

    let clusterSeq = 1;
    for (const c of allClusters) {
      if (c.items.length <= 1) continue;
      let hasExact = false;
      let maxSim = 0;
      for (const item of c.items) {
        if (!item.isRecommendedKeep) {
          duplicateCount += 1;
          savedBytes += fpById.get(item.fingerprintId)?.sizeBytes || 0;
          if (item.matchType === 'exact') hasExact = true;
          if (item.similarity > maxSim) maxSim = item.similarity;
        }
      }
      dupClusters.push({
        clusterId: `cluster_${clusterSeq++}`,
        matchType: hasExact ? 'exact' : 'visual',
        maxSimilarity: maxSim || 100,
        items: c.items,
      });
    }

    return {
      clusters: dupClusters,
      uniqueCount: fingerprints.length - duplicateCount,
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

    return {
      action,
      processedCount,
      skippedCount,
      freedBytes,
      backupPath: action === 'backup' && processedCount > 0 ? backupRoot : undefined,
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
