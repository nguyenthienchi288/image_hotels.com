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

/**
 * Computes perceptual sharpness on normalized luminance (max 512px) using
 * 3x3 Gaussian smoothing + Laplacian variance + Sobel Tenengrad energy,
 * attenuating 8x8 JPEG macroblock borders and low-BPP compression.
 */
export function computeTruePerceptualSharpness(
  luma: Buffer | Uint8Array,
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

export function extractVisualSignatureFromRgb64(rgb64: Buffer | Uint8Array): {
  pHashHex: string;
  zncc24B64: string;
  hsv60: number[];
  hsvGrid: number[];
  edge32: number[];
  fallbackSharpness: number;
} {
  const gray64 = new Float32Array(64 * 64);
  for (let i = 0; i < 64 * 64; i++) {
    const p = i * 3;
    gray64[i] =
      0.299 * rgb64[p] + 0.587 * rgb64[p + 1] + 0.114 * rgb64[p + 2];
  }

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

  const hsvVec = new Float32Array(60);
  const hsvGridRaw = new Float32Array(9 * 12);
  const cellCounts = new Float32Array(9);

  for (let y = 0; y < 64; y++) {
    const zone = y <= 20 ? 0 : y <= 42 ? 1 : 2;
    const zoneOff = zone * 20;
    const gridRow = Math.min(2, Math.floor((y * 3) / 64));
    for (let x = 0; x < 64; x++) {
      const p = (y * 64 + x) * 3;
      const [h, s, v] = rgbToHsv(rgb64[p], rgb64[p + 1], rgb64[p + 2]);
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
      hsvGrid[base + k] = Math.round((hsvGridRaw[base + k] / cnt) * 10000) / 10000;
    }
  }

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
