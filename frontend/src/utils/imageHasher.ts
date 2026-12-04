import {
  DeduplicateScope,
  DuplicateCluster,
  DuplicateClusterItem,
  ImageFingerprint,
  KeeperPriorityMode,
  SimilarityEdge,
  WorkspaceImageFile,
} from '../types';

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

export function computeTruePerceptualSharpness(
  luma: Uint8Array,
  w: number,
  h: number,
  origW: number,
  origH: number,
  sizeBytes: number,
): { rawSharpness: number; effectiveSharpness: number; bpp: number } {
  const safeOrigW = Math.max(1, origW || w);
  const safeOrigH = Math.max(1, origH || h);
  const bpp =
    sizeBytes > 0
      ? Number(((sizeBytes * 8) / (safeOrigW * safeOrigH)).toFixed(3))
      : 0;

  if (w < 6 || h < 6 || luma.length < w * h) {
    return { rawSharpness: 0, effectiveSharpness: 0, bpp };
  }

  const g = new Float32Array(w * h);
  for (let x = 0; x < w; x++) {
    g[x] = luma[x];
    g[(h - 1) * w + x] = luma[(h - 1) * w + x];
  }
  for (let y = 1; y < h - 1; y++) {
    const rowOff = y * w;
    g[rowOff] = luma[rowOff];
    g[rowOff + w - 1] = luma[rowOff + w - 1];
    for (let x = 1; x < w - 1; x++) {
      const i = rowOff + x;
      g[i] =
        (luma[i - w - 1] +
          2 * luma[i - w] +
          luma[i - w + 1] +
          2 * luma[i - 1] +
          4 * luma[i] +
          2 * luma[i + 1] +
          luma[i + w - 1] +
          2 * luma[i + w] +
          luma[i + w + 1]) /
        16;
    }
  }

  let wSum = 0;
  let lapWeightedSum = 0;
  let lapSqWeightedSum = 0;
  let tenWeightedSum = 0;

  for (let y = 2; y < h - 2; y++) {
    const isYBlockBorder = y % 8 === 0 || y % 8 === 7;
    const rowOff = y * w;
    for (let x = 2; x < w - 2; x++) {
      const i = rowOff + x;
      const weight = isYBlockBorder || x % 8 === 0 || x % 8 === 7 ? 0.25 : 1.0;

      const lap = -4 * g[i] + g[i - 1] + g[i + 1] + g[i - w] + g[i + w];
      const gx =
        -g[i - w - 1] +
        g[i - w + 1] -
        2 * g[i - 1] +
        2 * g[i + 1] -
        g[i + w - 1] +
        g[i + w + 1];
      const gy =
        -g[i - w - 1] -
        2 * g[i - w] -
        g[i - w + 1] +
        g[i + w - 1] +
        2 * g[i + w] +
        g[i + w + 1];
      const gradEnergy = (gx * gx + gy * gy) / 16;

      wSum += weight;
      lapWeightedSum += weight * lap;
      lapSqWeightedSum += weight * lap * lap;
      tenWeightedSum += weight * gradEnergy;
    }
  }

  if (wSum <= 0) {
    return { rawSharpness: 0, effectiveSharpness: 0, bpp };
  }

  const lapMean = lapWeightedSum / wSum;
  const lapVar = Math.max(0, lapSqWeightedSum / wSum - lapMean * lapMean);
  const tenengrad = tenWeightedSum / wSum;
  const rawSharpness = Number((0.55 * lapVar + 0.45 * tenengrad).toFixed(2));

  const compressionFactor =
    bpp > 0 && bpp < 1.1 ? Math.min(1, Math.max(0.72, 0.72 + 0.25 * bpp)) : 1.0;
  const effectiveSharpness = Number(
    (rawSharpness * compressionFactor).toFixed(2),
  );

  return { rawSharpness, effectiveSharpness, bpp };
}

function extractVisualSignatureFromRgba64(rgba64: Uint8ClampedArray): {
  pHashHex: string;
  zncc24B64: string;
  hsv60: number[];
  hsvGrid: number[];
  edge32: number[];
  fallbackSharpness: number;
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

  // Tầng 3: 3-Zone Spatial HSV Histogram (60 bins) + 3x3 Spatial Grid HSV (108 bins)
  const hsvVec = new Float32Array(60);
  const hsvGridRaw = new Float32Array(9 * 12);
  const cellCounts = new Float32Array(9);

  for (let y = 0; y < 64; y++) {
    const zone = y <= 20 ? 0 : y <= 42 ? 1 : 2;
    const zoneOff = zone * 20;
    const gridRow = Math.min(2, Math.floor((y * 3) / 64));
    for (let x = 0; x < 64; x++) {
      const p = (y * 64 + x) * 4;
      const [h, s, v] = rgbToHsv(rgba64[p], rgba64[p + 1], rgba64[p + 2]);
      const hBin = Math.min(7, Math.max(0, Math.floor(h * 8)));
      const sBin = s >= 0.25 ? 1 : 0;
      const vBin = Math.min(3, Math.max(0, Math.floor(v * 4)));
      hsvVec[zoneOff + hBin * 2 + sBin] += 1;
      hsvVec[zoneOff + 16 + vBin] += 1;

      const gridCol = Math.min(2, Math.floor((x * 3) / 64));
      const cell = gridRow * 3 + gridCol;
      cellCounts[cell] += 1;
      if (s >= 0.14 && v >= 0.1) {
        hsvGridRaw[cell * 12 + hBin] += 1;
      } else {
        hsvGridRaw[cell * 12 + 8 + vBin] += 1;
      }
    }
  }
  const hsv60 = l2NormalizeQuantize255(hsvVec);
  const hsvGrid = new Array<number>(108);
  for (let cell = 0; cell < 9; cell++) {
    const cnt = Math.max(1, cellCounts[cell]);
    const base = cell * 12;
    for (let k = 0; k < 12; k++) {
      hsvGrid[base + k] =
        Math.round((hsvGridRaw[base + k] / cnt) * 10000) / 10000;
    }
  }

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
  const fallbackSharpness = Math.max(
    0,
    Math.round((lapSqSum / lapCount - lapMean * lapMean) * 10) / 10,
  );

  return { pHashHex, zncc24B64, hsv60, hsvGrid, edge32, fallbackSharpness };
}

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
  return Math.max(0, Math.min(1, weightedSum / 9.6));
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

async function decodeImageVisualSignature(
  blob: Blob,
  sizeBytes: number,
): Promise<{
  width: number;
  height: number;
  pHashHex: string;
  zncc24B64: string;
  hsv60: number[];
  hsvGrid: number[];
  edge32: number[];
  sharpnessScore: number;
  rawSharpness: number;
  bpp: number;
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
        hsvGrid: [],
        edge32: [],
        sharpnessScore: 0,
        rawSharpness: 0,
        bpp: 0,
      };
    }

    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, 64, 64);
    source.drawCropTo(ctx, sx, sy, sw, sh, 64, 64);
    const imgData = ctx.getImageData(0, 0, 64, 64).data;
    const sig = extractVisualSignatureFromRgba64(imgData);

    // Mặt phẳng độ sáng tối đa 512px (không phóng to) cho True Perceptual Sharpness
    let rawSharpness = sig.fallbackSharpness;
    let effectiveSharpness = sig.fallbackSharpness;
    let bpp = 0;

    if (w > 0 && h > 0) {
      const scale = Math.min(1, 512 / Math.max(w, h));
      const sw512 = Math.max(1, Math.round(w * scale));
      const sh512 = Math.max(1, Math.round(h * scale));
      const sharpCanvas = document.createElement('canvas');
      sharpCanvas.width = sw512;
      sharpCanvas.height = sh512;
      const sCtx = sharpCanvas.getContext('2d', { willReadFrequently: true });
      if (sCtx) {
        source.drawCropTo(sCtx, 0, 0, w, h, sw512, sh512);
        const rgba512 = sCtx.getImageData(0, 0, sw512, sh512).data;
        const luma512 = new Uint8Array(sw512 * sh512);
        for (let i = 0; i < sw512 * sh512; i++) {
          const p = i * 4;
          luma512[i] = Math.round(
            0.299 * rgba512[p] + 0.587 * rgba512[p + 1] + 0.114 * rgba512[p + 2],
          );
        }
        const sharpRes = computeTruePerceptualSharpness(
          luma512,
          sw512,
          sh512,
          w,
          h,
          sizeBytes,
        );
        rawSharpness = sharpRes.rawSharpness;
        effectiveSharpness =
          sharpRes.effectiveSharpness > 0
            ? sharpRes.effectiveSharpness
            : sig.fallbackSharpness;
        bpp = sharpRes.bpp;
      }
    }

    return {
      width: w,
      height: h,
      pHashHex: sig.pHashHex,
      zncc24B64: sig.zncc24B64,
      hsv60: sig.hsv60,
      hsvGrid: sig.hsvGrid,
      edge32: sig.edge32,
      sharpnessScore: effectiveSharpness,
      rawSharpness,
      bpp,
    };
  } catch {
    return {
      width: 0,
      height: 0,
      pHashHex: '',
      zncc24B64: '',
      hsv60: [],
      hsvGrid: [],
      edge32: [],
      sharpnessScore: 0,
      rawSharpness: 0,
      bpp: 0,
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
        const byteSize = blob.size || item.size;
        const [sha256, visual] = await Promise.all([
          computeSha256Hex(arrayBuf),
          decodeImageVisualSignature(blob, byteSize),
        ]);
        results[idx] = {
          id: item.id,
          relativePath: normRel,
          parentRelDir,
          folderName,
          fileName: item.name,
          sizeBytes: byteSize,
          width: visual.width,
          height: visual.height,
          sha256,
          pHashHex: visual.pHashHex,
          zncc24B64: visual.zncc24B64,
          hsv60: visual.hsv60,
          hsvGrid: visual.hsvGrid,
          edge32: visual.edge32,
          sharpnessScore: visual.sharpnessScore,
          rawSharpness: visual.rawSharpness,
          bpp: visual.bpp,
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
const sparseEdgesCacheByArray = new WeakMap<
  ImageFingerprint[],
  SimilarityEdge[]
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

function computePairSimilarityDetail(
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
  // Khi N > 300 ảnh: lọc phễu bitwise pHash Hamming ngay trước khi tính HSV / Sobel / ZNCC
  if (isLargeScale && hamming > 22) {
    return { similarity: 0, pHashSim: (64 - hamming) / 64, znccSim: 0 };
  }
  const pHashSim = (64 - hamming) / 64;

  const gridSim = computeHsvGridSimilarity(a.fp.hsvGrid, b.fp.hsvGrid);
  const spatialHsvSim = gridSim >= 0 ? gridSim : dotFloat(a.hsvUnit, b.hsvUnit);
  const edgeHistSim = dotFloat(a.edgeUnit, b.edgeUnit);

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

export function buildSparseSimilarityEdges(
  fingerprints: ImageFingerprint[],
): SimilarityEdge[] {
  const existing = sparseEdgesCacheByArray.get(fingerprints);
  if (existing) return existing;

  const prepared = fingerprints.map((fp) => getPreparedFp(fp));
  const n = prepared.length;
  const isLargeScale = n > 300;
  const MAX_EDGES_PER_NODE = 25;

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
      const res = computePairSimilarityDetail(a, b, 55, isLargeScale);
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
  const edges: SimilarityEdge[] = [];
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

  sparseEdgesCacheByArray.set(fingerprints, edges);
  return edges;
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
  cand: ImageFingerprint,
  keeper: ImageFingerprint,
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
  keeper: ImageFingerprint;
  keeperBadge: string;
  scoresById: Map<string, number>;
  ranked: ImageFingerprint[];
}

export function electClusterKeeper(
  members: ImageFingerprint[],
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

export interface DuplicateClusteringResult {
  clusters: DuplicateCluster[];
  recommendedRemoveIds: Set<string>;
  recommendedRemovePaths: Set<string>;
  uniqueCount: number;
  duplicateCount: number;
  savedBytes: number;
  durationMs: number;
  edges: SimilarityEdge[];
}

export function clusterDuplicateFingerprints(
  fingerprints: ImageFingerprint[],
  options: {
    scope: DeduplicateScope;
    similarityThreshold: number;
    keeperMode?: KeeperPriorityMode;
    edges?: SimilarityEdge[];
  },
): DuplicateClusteringResult {
  const t0 = performance.now();
  const scope = options.scope === 'per_folder' ? 'per_folder' : 'all';
  const threshold = Math.min(
    100,
    Math.max(55, Number(options.similarityThreshold ?? 82) || 82),
  );
  const keeperMode: KeeperPriorityMode =
    options.keeperMode || 'balanced_sharp_size';
  const completeLinkFloor = Math.max(55, threshold - 3.5);

  const edges =
    options.edges !== undefined
      ? options.edges
      : buildSparseSimilarityEdges(fingerprints);

  const fpById = new Map<string, ImageFingerprint>();
  for (const fp of fingerprints) {
    fpById.set(fp.id, fp);
  }

  // Bước 1: Tính điểm chất lượng toàn cục làm hạt giống (Quality-Seeded)
  const globalElect = electClusterKeeper(fingerprints, keeperMode);
  const seedSorted = globalElect.ranked;
  const seedRankById = new Map<string, number>();
  seedSorted.forEach((fp, idx) => seedRankById.set(fp.id, idx));

  // Bước 2: Danh sách kề trên đồ thị cạnh thưa (>= completeLinkFloor)
  const adj = new Map<string, Map<string, SimilarityEdge>>();
  const ensureAdj = (id: string) => {
    let m = adj.get(id);
    if (!m) {
      m = new Map<string, SimilarityEdge>();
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

  const byShaScope = new Map<string, ImageFingerprint[]>();
  for (const fp of seedSorted) {
    const shaKey =
      scope === 'per_folder' ? `${fp.parentRelDir}::${fp.sha256}` : fp.sha256;
    const arr = byShaScope.get(shaKey) || [];
    arr.push(fp);
    byShaScope.set(shaKey, arr);
  }

  const visited = new Set<string>();
  const rawClusters: ImageFingerprint[][] = [];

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
      { fp: ImageFingerprint; sim: number }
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

    const members: ImageFingerprint[] = [anchor];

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

  // Bước 3: Bầu chọn ảnh ✅ GIỮ LẠI tốt nhất & sắp xếp thẻ trong cụm
  const dupClusters: DuplicateCluster[] = [];
  const recommendedRemoveIds = new Set<string>();
  const recommendedRemovePaths = new Set<string>();
  let savedBytes = 0;
  let clusterSeq = 1;

  for (const members of rawClusters) {
    const elected = electClusterKeeper(members, keeperMode);
    const keeper = elected.keeper;
    const keeperQuality = elected.scoresById.get(keeper.id) ?? 100;

    const keeperItem: DuplicateClusterItem = {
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

    const dupItems: DuplicateClusterItem[] = [];
    for (const member of members) {
      if (member.id === keeper.id) continue;
      const isExact = member.sha256 === keeper.sha256;
      const edge = adj.get(keeper.id)?.get(member.id);
      const similarity = isExact ? 100 : (edge?.similarity ?? threshold);
      const pHashSim = isExact ? 1 : edge?.pHashSim;
      const znccSim = isExact ? 1 : edge?.znccSim;

      recommendedRemoveIds.add(member.id);
      recommendedRemovePaths.add(member.relativePath);
      savedBytes += member.sizeBytes || 0;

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
    recommendedRemoveIds,
    recommendedRemovePaths,
    uniqueCount: fingerprints.length - recommendedRemoveIds.size,
    duplicateCount: recommendedRemoveIds.size,
    savedBytes,
    durationMs: Math.max(1, Math.round(performance.now() - t0)),
    edges,
  };
}
