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

function uint8ToBase64(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin);
}

function base64ToInt8(b64: string): Int8Array {
  const bin = atob(b64);
  const out = new Int8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    const code = bin.charCodeAt(i);
    out[i] = code > 127 ? code - 256 : code;
  }
  return out;
}

async function computeSha256Hex(buffer: ArrayBuffer): Promise<string> {
  if (typeof crypto !== 'undefined' && crypto.subtle?.digest) {
    const hashBuf = await crypto.subtle.digest('SHA-256', buffer);
    return bytesToHex(new Uint8Array(hashBuf));
  }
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
  const out = new Array<number>(vec.length).fill(0);
  if (norm < 1e-8) return out;
  for (let i = 0; i < vec.length; i++) {
    out[i] = Math.min(255, Math.max(0, Math.round((vec[i] / norm) * 255)));
  }
  return out;
}

function extractVisualSignatureFromRgba64(rgba64: Uint8ClampedArray): {
  pHashHex: string;
  zncc24B64: string;
  hsv60: number[];
  edge32: number[];
  sharpnessScore: number;
} {
  const gray64 = new Float32Array(64 * 64);
  for (let i = 0; i < 64 * 64; i++) {
    const p = i * 4;
    gray64[i] =
      0.299 * rgba64[p] + 0.587 * rgba64[p + 1] + 0.114 * rgba64[p + 2];
  }

  // Tầng 1: DCT pHash 64-bit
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
  const pHashBytes = new Uint8Array(8);
  for (let i = 1; i < 64; i++) {
    if (dctCoeffs[i] >= median) {
      pHashBytes[i >> 3] |= 1 << (7 - (i & 7));
    }
  }
  const pHashHex = bytesToHex(pHashBytes);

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
  const zncc24B64 = uint8ToBase64(
    new Uint8Array(quant24.buffer, quant24.byteOffset, quant24.byteLength),
  );

  // Tầng 3: 3-Zone Spatial HSV Histogram (60 bins)
  const hsvVec = new Float32Array(60);
  for (let y = 0; y < 64; y++) {
    const zone = y <= 20 ? 0 : y <= 42 ? 1 : 2;
    const zoneOff = zone * 20;
    for (let x = 0; x < 64; x++) {
      const p = (y * 64 + x) * 4;
      const [h, s, v] = rgbToHsv(rgba64[p], rgba64[p + 1], rgba64[p + 2]);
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

async function loadImageSource(blob: Blob): Promise<{
  width: number;
  height: number;
  drawCropTo: (
    ctx: CanvasRenderingContext2D,
    sx: number,
    sy: number,
    sw: number,
    sh: number,
    dw: number,
    dh: number,
  ) => void;
  cleanup: () => void;
}> {
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(blob);
      return {
        width: bitmap.width,
        height: bitmap.height,
        drawCropTo: (ctx, sx, sy, sw, sh, dw, dh) =>
          ctx.drawImage(bitmap, sx, sy, sw, sh, 0, 0, dw, dh),
        cleanup: () => bitmap.close(),
      };
    } catch {
      // Fallback sang thẻ Image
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
      drawCropTo: (ctx, sx, sy, sw, sh, dw, dh) =>
        ctx.drawImage(img, sx, sy, sw, sh, 0, 0, dw, dh),
      cleanup: () => URL.revokeObjectURL(url),
    };
  } catch (err) {
    URL.revokeObjectURL(url);
    throw err;
  }
}

async function decodeImageVisualSignature(blob: Blob): Promise<{
  width: number;
  height: number;
  pHashHex: string;
  zncc24B64: string;
  hsv60: number[];
  edge32: number[];
  sharpnessScore: number;
}> {
  let source: Awaited<ReturnType<typeof loadImageSource>> | null = null;
  try {
    source = await loadImageSource(blob);
    const w = source.width;
    const h = source.height;
    let sx = 0;
    let sy = 0;
    let sw = w;
    let sh = h;

    if (w > 0 && h > 0) {
      const aspect = w / h;
      if (aspect > 1.55) {
        sw = Math.min(w, Math.max(1, Math.round(h * 1.55)));
        sx = Math.max(0, Math.floor((w - sw) / 2));
      } else if (aspect < 0.75) {
        sh = Math.min(h, Math.max(1, Math.round(w / 0.75)));
        sy = Math.max(0, Math.floor((h - sh) / 2));
      }
    }

    const canvas = document.createElement('canvas');
    canvas.width = 64;
    canvas.height = 64;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx || sw <= 0 || sh <= 0) {
      return {
        width: w,
        height: h,
        pHashHex: '',
        zncc24B64: '',
        hsv60: [],
        edge32: [],
        sharpnessScore: 0,
      };
    }

    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, 64, 64);
    source.drawCropTo(ctx, sx, sy, sw, sh, 64, 64);
    const imgData = ctx.getImageData(0, 0, 64, 64).data;
    const sig = extractVisualSignatureFromRgba64(imgData);

    return {
      width: w,
      height: h,
      ...sig,
    };
  } catch {
    return {
      width: 0,
      height: 0,
      pHashHex: '',
      zncc24B64: '',
      hsv60: [],
      edge32: [],
      sharpnessScore: 0,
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
          pHashHex: '',
          zncc24B64: '',
          hsv60: [],
          edge32: [],
          sharpnessScore: 0,
        };
      } else {
        const arrayBuf = await blob.arrayBuffer();
        const [sha256, visual] = await Promise.all([
          computeSha256Hex(arrayBuf),
          decodeImageVisualSignature(blob),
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
          pHashHex: visual.pHashHex,
          zncc24B64: visual.zncc24B64,
          hsv60: visual.hsv60,
          edge32: visual.edge32,
          sharpnessScore: visual.sharpnessScore,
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

interface PreparedFp {
  fp: ImageFingerprint;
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

const preparedFpCache = new WeakMap<ImageFingerprint, PreparedFp>();
const pairScoreCacheByArray = new WeakMap<
  ImageFingerprint[],
  Map<string, number>
>();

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

function getPreparedFp(fp: ImageFingerprint): PreparedFp {
  const existing = preparedFpCache.get(fp);
  if (existing) return existing;

  const hasPHash = fp.pHashHex?.length === 16;
  const pHashHi = hasPHash ? parseInt(fp.pHashHex.slice(0, 8), 16) >>> 0 : 0;
  const pHashLo = hasPHash ? parseInt(fp.pHashHex.slice(8, 16), 16) >>> 0 : 0;

  const zncc24 = new Float32Array(576);
  const center18 = new Float32Array(324);
  const intSum = new Float32Array(25 * 25);
  const intSumSq = new Float32Array(25 * 25);
  let center18Norm = 0;

  if (fp.zncc24B64) {
    const raw = base64ToInt8(fp.zncc24B64);
    const len = Math.min(576, raw.length);
    for (let i = 0; i < len; i++) {
      zncc24[i] = raw[i] / 40;
    }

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

  const prep: PreparedFp = {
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
  preparedFpCache.set(fp, prep);
  return prep;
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

function getPairSimilarity(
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

export interface DuplicateClusteringResult {
  clusters: DuplicateCluster[];
  recommendedRemoveIds: Set<string>;
  recommendedRemovePaths: Set<string>;
  uniqueCount: number;
  duplicateCount: number;
  savedBytes: number;
  durationMs: number;
}

export function clusterDuplicateFingerprints(
  fingerprints: ImageFingerprint[],
  options: { scope: DeduplicateScope; similarityThreshold: number },
): DuplicateClusteringResult {
  const t0 = performance.now();
  const scope = options.scope === 'per_folder' ? 'per_folder' : 'all';
  const similarityThreshold = Math.min(
    100,
    Math.max(55, Number(options.similarityThreshold ?? 82) || 82),
  );

  let pairCache = pairScoreCacheByArray.get(fingerprints);
  if (!pairCache) {
    pairCache = new Map<string, number>();
    pairScoreCacheByArray.set(fingerprints, pairCache);
  }

  const preparedList = fingerprints.map((fp) => getPreparedFp(fp));

  // Sắp xếp ưu tiên: Độ phân giải -> Độ nét Laplacian -> Dung lượng -> Thư mục chung -> A-Z
  const sorted = [...preparedList].sort((a, b) => {
    const areaDiff = b.fp.width * b.fp.height - a.fp.width * a.fp.height;
    if (areaDiff !== 0) return areaDiff;

    const sharpDiff = (b.fp.sharpnessScore || 0) - (a.fp.sharpnessScore || 0);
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
    items: DuplicateClusterItem[];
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
          const { similarity: leaderSim, pHashSim } = getPairSimilarity(
            cand,
            cluster.leader,
            pairCache,
            similarityThreshold,
          );
          if (leaderSim < similarityThreshold) continue;

          // Anti-chaining: kiểm tra trung bình với mọi thành viên hiện tại >= threshold - 5%
          let avgSim = leaderSim;
          if (cluster.members.length > 1) {
            let sumSim = leaderSim;
            for (let m = 1; m < cluster.members.length; m++) {
              const { similarity: mSim } = getPairSimilarity(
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

  const dupClusters: DuplicateCluster[] = [];
  const recommendedRemoveIds = new Set<string>();
  const recommendedRemovePaths = new Set<string>();
  const fpById = new Map(fingerprints.map((f) => [f.id, f]));
  let savedBytes = 0;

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
        recommendedRemoveIds.add(item.fingerprintId);
        recommendedRemovePaths.add(item.relativePath);
        savedBytes += fpById.get(item.fingerprintId)?.sizeBytes || 0;
        dupInCluster += 1;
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
    recommendedRemoveIds,
    recommendedRemovePaths,
    uniqueCount: fingerprints.length - recommendedRemoveIds.size,
    duplicateCount: recommendedRemoveIds.size,
    savedBytes,
    durationMs: Math.max(1, Math.round(performance.now() - t0)),
  };
}
