import {
  DeduplicateScope,
  DuplicateCluster,
  DuplicateClusterItem,
  ImageFingerprint,
  WorkspaceImageFile,
} from '../types';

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

function bytesToHex(bytes: Uint8Array): string {
  let hex = '';
  for (let i = 0; i < bytes.length; i++) {
    hex += bytes[i].toString(16).padStart(2, '0');
  }
  return hex;
}

async function computeSha256Hex(buffer: ArrayBuffer): Promise<string> {
  if (typeof crypto !== 'undefined' && crypto.subtle?.digest) {
    const hashBuf = await crypto.subtle.digest('SHA-256', buffer);
    return bytesToHex(new Uint8Array(hashBuf));
  }
  // Fallback tối giản nếu môi trường không có crypto.subtle
  const view = new Uint8Array(buffer);
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < view.length; i++) {
    h1 ^= view[i];
    h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 ^= view[view.length - 1 - i];
    h2 = Math.imul(h2, 0x85ebca6b) >>> 0;
  }
  return `${view.length.toString(16).padStart(8, '0')}${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}`.padEnd(
    64,
    '0',
  );
}

async function loadImageSource(
  blob: Blob,
): Promise<{
  width: number;
  height: number;
  drawTo: (ctx: CanvasRenderingContext2D, w: number, h: number) => void;
  cleanup: () => void;
}> {
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(blob);
      return {
        width: bitmap.width,
        height: bitmap.height,
        drawTo: (ctx, w, h) => ctx.drawImage(bitmap, 0, 0, w, h),
        cleanup: () => bitmap.close(),
      };
    } catch {
      // Thử fallback thẻ Image bên dưới
    }
  }

  const url = URL.createObjectURL(blob);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Không giải mã được ảnh'));
      el.src = url;
    });
    return {
      width: img.naturalWidth || img.width || 0,
      height: img.naturalHeight || img.height || 0,
      drawTo: (ctx, w, h) => ctx.drawImage(img, 0, 0, w, h),
      cleanup: () => URL.revokeObjectURL(url),
    };
  } catch (err) {
    URL.revokeObjectURL(url);
    throw err;
  }
}

async function decodeImageHashes(blob: Blob): Promise<{
  width: number;
  height: number;
  dHashHex: string;
  rgbGrid: number[];
}> {
  let source: Awaited<ReturnType<typeof loadImageSource>> | null = null;
  try {
    source = await loadImageSource(blob);

    // 1. dHash 256-bit (17x16 grayscale)
    const dCanvas = document.createElement('canvas');
    dCanvas.width = 17;
    dCanvas.height = 16;
    const dCtx = dCanvas.getContext('2d', { willReadFrequently: true });

    let dHashHex = '';
    if (dCtx) {
      dCtx.fillStyle = '#ffffff';
      dCtx.fillRect(0, 0, 17, 16);
      source.drawTo(dCtx, 17, 16);
      const imgData = dCtx.getImageData(0, 0, 17, 16).data;
      const lum = new Float32Array(17 * 16);
      for (let i = 0; i < 17 * 16; i++) {
        const p = i * 4;
        lum[i] =
          0.299 * imgData[p] + 0.587 * imgData[p + 1] + 0.114 * imgData[p + 2];
      }
      const hashBytes = new Uint8Array(32);
      for (let y = 0; y < 16; y++) {
        for (let x = 0; x < 16; x++) {
          if (lum[y * 17 + x] > lum[y * 17 + x + 1]) {
            const bitIdx = y * 16 + x;
            hashBytes[bitIdx >> 3] |= 1 << (7 - (bitIdx & 7));
          }
        }
      }
      dHashHex = bytesToHex(hashBytes);
    }

    // 2. Lưới màu RGB 4x4
    const cCanvas = document.createElement('canvas');
    cCanvas.width = 4;
    cCanvas.height = 4;
    const cCtx = cCanvas.getContext('2d', { willReadFrequently: true });
    const rgbGrid: number[] = [];
    if (cCtx) {
      cCtx.fillStyle = '#ffffff';
      cCtx.fillRect(0, 0, 4, 4);
      source.drawTo(cCtx, 4, 4);
      const cData = cCtx.getImageData(0, 0, 4, 4).data;
      for (let i = 0; i < 16; i++) {
        const p = i * 4;
        rgbGrid.push(cData[p], cData[p + 1], cData[p + 2]);
      }
    }

    return {
      width: source.width,
      height: source.height,
      dHashHex,
      rgbGrid,
    };
  } catch {
    return {
      width: 0,
      height: 0,
      dHashHex: '',
      rgbGrid: [],
    };
  } finally {
    source?.cleanup();
  }
}

export async function computeBrowserFingerprints(
  files: WorkspaceImageFile[],
  rootFolderName: string,
  onProgress?: (done: number, total: number) => void,
  signal?: AbortSignal,
): Promise<ImageFingerprint[]> {
  const activeFiles = files.filter((f) => {
    const norm = (f.relativePath || '').replace(/\\/g, '/');
    return (
      !norm.startsWith('_Duplicates_Backup/') &&
      !norm.includes('/_Duplicates_Backup/')
    );
  });

  const total = activeFiles.length;
  const results: ImageFingerprint[] = new Array(total);
  let cursor = 0;
  let doneCount = 0;
  const concurrency = 4;

  const worker = async () => {
    while (true) {
      if (signal?.aborted) return;
      const idx = cursor++;
      if (idx >= total) break;
      const item = activeFiles[idx];

      let blob: Blob | null = null;
      if (item.file) {
        blob = item.file;
      } else if (item.remoteUrl) {
        const resp = await fetch(item.remoteUrl, { signal });
        if (resp.ok) {
          blob = await resp.blob();
        }
      }

      const normRel = (item.relativePath || item.name).replace(/\\/g, '/');
      const parts = normRel.split('/');
      const parentRelDir =
        parts.length > 1 ? parts.slice(0, -1).join('/') : rootFolderName;
      const folderName =
        parts.length > 1 ? parts[parts.length - 2] : rootFolderName;

      if (!blob) {
        results[idx] = {
          id: item.id,
          relativePath: normRel,
          parentRelDir,
          folderName,
          fileName: item.name,
          sizeBytes: item.size,
          width: 0,
          height: 0,
          sha256: `empty_${item.id}`,
          dHashHex: '',
          rgbGrid: [],
        };
      } else {
        const arrayBuf = await blob.arrayBuffer();
        const [sha256, visual] = await Promise.all([
          computeSha256Hex(arrayBuf),
          decodeImageHashes(blob),
        ]);
        results[idx] = {
          id: item.id,
          relativePath: normRel,
          parentRelDir,
          folderName,
          fileName: item.name,
          sizeBytes: blob.size || item.size,
          width: visual.width,
          height: visual.height,
          sha256,
          dHashHex: visual.dHashHex,
          rgbGrid: visual.rgbGrid,
        };
      }

      doneCount += 1;
      onProgress?.(doneCount, total);
    }
  };

  await Promise.all(
    Array.from({ length: Math.min(concurrency, Math.max(1, total)) }, () =>
      worker(),
    ),
  );

  return results.filter(Boolean);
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

export interface DuplicateClusteringResult {
  clusters: DuplicateCluster[];
  recommendedRemoveIds: Set<string>;
  recommendedRemovePaths: Set<string>;
  uniqueCount: number;
  duplicateCount: number;
  savedBytes: number;
}

export function clusterDuplicateFingerprints(
  fingerprints: ImageFingerprint[],
  options: { scope: DeduplicateScope; similarityThreshold: number },
): DuplicateClusteringResult {
  const scope = options.scope === 'per_folder' ? 'per_folder' : 'all';
  const similarityThreshold = Math.min(
    100,
    Math.max(90, Number(options.similarityThreshold ?? 97) || 97),
  );

  // Sắp xếp ưu tiên: Độ phân giải cao -> Dung lượng lớn -> Thư mục chung -> A-Z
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
    rep: ImageFingerprint;
    repWords: Uint32Array | null;
    items: DuplicateClusterItem[];
  }

  const buckets = new Map<string, ImageFingerprint[]>();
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
        const similarity = Math.round(((256 - bestHamming) / 256) * 1000) / 10;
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

  const dupClusters: DuplicateCluster[] = [];
  const recommendedRemoveIds = new Set<string>();
  const recommendedRemovePaths = new Set<string>();
  const fpById = new Map(fingerprints.map((f) => [f.id, f]));
  let savedBytes = 0;

  let clusterSeq = 1;
  for (const c of allClusters) {
    if (c.items.length <= 1) continue;
    let hasExact = false;
    let maxSim = 0;
    for (const item of c.items) {
      if (!item.isRecommendedKeep) {
        recommendedRemoveIds.add(item.fingerprintId);
        recommendedRemovePaths.add(item.relativePath);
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
    recommendedRemoveIds,
    recommendedRemovePaths,
    uniqueCount: fingerprints.length - recommendedRemoveIds.size,
    duplicateCount: recommendedRemoveIds.size,
    savedBytes,
  };
}
