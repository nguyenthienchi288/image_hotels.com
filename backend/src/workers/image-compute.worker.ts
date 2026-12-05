import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import sharp from 'sharp';
import { parentPort } from 'worker_threads';
import {
  DogWrinklePayload,
  DogWrinkleResult,
  DualExportPayload,
  DualExportResult,
  FingerprintDedupPayload,
  FingerprintDedupResult,
  GenerateThumbPayload,
  GenerateThumbResult,
  WorkerRequestMessage,
  WorkerResponseMessage,
} from './worker-pool.types';
import {
  computeTruePerceptualSharpness,
  extractVisualSignatureFromRgb64,
} from '../image-tools/visual-signature.util';

sharp.cache({ memory: 32, files: 0, items: 50 });
sharp.concurrency(1);

async function handleFingerprintDedup(
  payload: FingerprintDedupPayload,
): Promise<FingerprintDedupResult> {
  const fileBuffer = await fs.promises.readFile(payload.filePath);
  const sha256 = crypto.createHash('sha256').update(fileBuffer).digest('hex');

  const meta = await sharp(fileBuffer, { failOn: 'none' }).metadata();
  const rawW = meta.width || 0;
  const rawH = meta.height || 0;
  const orient = meta.orientation || 1;
  const displayWidth = orient >= 5 && orient <= 8 ? rawH : rawW;
  const displayHeight = orient >= 5 && orient <= 8 ? rawW : rawH;

  const rgb64Promise = (async () => {
    if (displayWidth > 0 && displayHeight > 0) {
      const aspect = displayWidth / displayHeight;
      if (aspect > 1.55) {
        const cropW = Math.min(
          displayWidth,
          Math.max(1, Math.round(displayHeight * 1.55)),
        );
        const left = Math.max(0, Math.floor((displayWidth - cropW) / 2));
        return sharp(fileBuffer, { failOn: 'none' })
          .rotate()
          .extract({ left, top: 0, width: cropW, height: displayHeight })
          .resize(64, 64, { fit: 'fill' })
          .removeAlpha()
          .raw()
          .toBuffer()
          .catch(() =>
            sharp(fileBuffer, { failOn: 'none' })
              .rotate()
              .resize(64, 64, { fit: 'fill' })
              .removeAlpha()
              .raw()
              .toBuffer(),
          );
      }
      if (aspect < 0.75) {
        const cropH = Math.min(
          displayHeight,
          Math.max(1, Math.round(displayWidth / 0.75)),
        );
        const top = Math.max(0, Math.floor((displayHeight - cropH) / 2));
        return sharp(fileBuffer, { failOn: 'none' })
          .rotate()
          .extract({ left: 0, top, width: displayWidth, height: cropH })
          .resize(64, 64, { fit: 'fill' })
          .removeAlpha()
          .raw()
          .toBuffer()
          .catch(() =>
            sharp(fileBuffer, { failOn: 'none' })
              .rotate()
              .resize(64, 64, { fit: 'fill' })
              .removeAlpha()
              .raw()
              .toBuffer(),
          );
      }
    }
    return sharp(fileBuffer, { failOn: 'none' })
      .rotate()
      .resize(64, 64, { fit: 'fill' })
      .removeAlpha()
      .raw()
      .toBuffer();
  })();

  const luma512Promise = sharp(fileBuffer, { failOn: 'none' })
    .rotate()
    .resize(512, 512, { fit: 'inside', withoutEnlargement: true })
    .grayscale()
    .raw()
    .toBuffer({ resolveWithObject: true });

  const [rgb64, sharpGrayResult] = await Promise.all([
    rgb64Promise,
    luma512Promise,
  ]);

  const sig = extractVisualSignatureFromRgb64(rgb64);
  const finalW = displayWidth || sharpGrayResult.info.width;
  const finalH = displayHeight || sharpGrayResult.info.height;
  const sharpRes = computeTruePerceptualSharpness(
    sharpGrayResult.data,
    sharpGrayResult.info.width,
    sharpGrayResult.info.height,
    finalW,
    finalH,
    fileBuffer.length,
  );

  return {
    sha256,
    fileSizeBytes: fileBuffer.length,
    width: finalW,
    height: finalH,
    isLandscape: finalW >= finalH,
    sharpnessScore:
      sharpRes.effectiveSharpness > 0
        ? sharpRes.effectiveSharpness
        : sig.fallbackSharpness,
    rawSharpness: sharpRes.rawSharpness,
    bpp: sharpRes.bpp,
    pHashHex: sig.pHashHex,
    zncc24B64: sig.zncc24B64,
    hsv60: sig.hsv60,
    hsvGrid: sig.hsvGrid,
    edge32: sig.edge32,
  };
}

async function handleDogWrinkle(
  payload: DogWrinklePayload,
): Promise<DogWrinkleResult> {
  const jpegBuffer = Buffer.from(payload.jpegBase64, 'base64');
  const { data: gray, info } = await sharp(jpegBuffer, { failOn: 'none' })
    .rotate()
    .resize(320, 320, { fit: 'inside', withoutEnlargement: true })
    .greyscale()
    .raw()
    .toBuffer({ resolveWithObject: true });

  const w = info.width;
  const h = info.height;
  if (w < 60 || h < 60) {
    return { dogEnergy: 0, creaseRatio: 0, brightRatio: 0 };
  }

  const roiLeft = Math.floor(w * 0.1);
  const roiTop = Math.floor(h * 0.34);
  const roiW = Math.max(20, Math.floor(w * 0.8));
  const roiH = Math.max(20, Math.floor(h * 0.6));

  const roiRaw = Buffer.allocUnsafe(roiW * roiH);
  for (let y = 0; y < roiH; y++) {
    const srcOffset = (roiTop + y) * w + roiLeft;
    gray.copy(roiRaw, y * roiW, srcOffset, srcOffset + roiW);
  }

  const [fineBuf, coarseBuf] = await Promise.all([
    sharp(roiRaw, { raw: { width: roiW, height: roiH, channels: 1 } })
      .blur(1.2)
      .raw()
      .toBuffer(),
    sharp(roiRaw, { raw: { width: roiW, height: roiH, channels: 1 } })
      .blur(4.5)
      .raw()
      .toBuffer(),
  ]);

  let brightCount = 0;
  let sumAbsDiff = 0;
  let highCreaseCount = 0;
  const totalPixels = roiW * roiH;

  for (let i = 0; i < totalPixels; i++) {
    const lum = roiRaw[i];
    if (lum < 95) continue;
    brightCount += 1;
    const diff = Math.abs(fineBuf[i] - coarseBuf[i]);
    sumAbsDiff += diff;
    if (diff >= 10) {
      highCreaseCount += 1;
    }
  }

  const safeBright = Math.max(1, brightCount);
  return {
    dogEnergy: Number((sumAbsDiff / safeBright).toFixed(3)),
    creaseRatio: Number((highCreaseCount / safeBright).toFixed(4)),
    brightRatio: Number((brightCount / Math.max(1, totalPixels)).toFixed(4)),
  };
}

async function handleGenerateThumb(
  payload: GenerateThumbPayload,
): Promise<GenerateThumbResult> {
  const buf = await sharp(payload.filePath, { failOn: 'none' })
    .rotate()
    .resize(payload.width, payload.width, {
      fit: 'inside',
      withoutEnlargement: true,
    })
    .jpeg({ quality: payload.quality ?? 72 })
    .toBuffer();

  return {
    jpegBase64: buf.toString('base64'),
    byteLength: buf.length,
  };
}

async function handleDualExport(
  payload: DualExportPayload,
): Promise<DualExportResult> {
  const sourceStat = await fs.promises.stat(payload.sourcePath);
  const srcMeta = await sharp(payload.sourcePath, { failOn: 'none' }).metadata();
  const minW = payload.minTargetWidth ?? 2560;
  const minH = payload.minTargetHeight ?? 1440;
  const otaQuality = payload.otaQuality ?? 92;
  const webpQuality = payload.webpQuality ?? 86;

  const orient = srcMeta.orientation || 1;
  const srcW =
    orient >= 5 && orient <= 8 ? srcMeta.height || minW : srcMeta.width || minW;
  const srcH =
    orient >= 5 && orient <= 8 ? srcMeta.width || minH : srcMeta.height || minH;

  const targetW = Math.max(minW, srcW);
  const targetH = Math.round((targetW * 9) / 16);

  await fs.promises.mkdir(path.dirname(payload.otaOutPath), { recursive: true });
  await fs.promises.mkdir(path.dirname(payload.webpOutPath), {
    recursive: true,
  });

  const otaInfo = await sharp(payload.sourcePath, { failOn: 'none' })
    .rotate()
    .resize(targetW, targetH, {
      fit: 'cover',
      position: 'attention',
      kernel: 'lanczos3',
      withoutEnlargement: srcW >= targetW && srcH >= targetH,
    })
    .sharpen({ sigma: 0.75, m1: 0.5, m2: 1.5 })
    .jpeg({
      quality: otaQuality,
      mozjpeg: true,
      chromaSubsampling: '4:4:4',
    })
    .toFile(payload.otaOutPath);

  const webpInfo = await sharp(payload.otaOutPath, { failOn: 'none' })
    .webp({ quality: webpQuality, effort: 4 })
    .toFile(payload.webpOutPath);

  if (payload.webp1280Path) {
    await fs.promises.mkdir(path.dirname(payload.webp1280Path), {
      recursive: true,
    });
    await sharp(payload.otaOutPath, { failOn: 'none' })
      .resize(1280, 720, { fit: 'inside', withoutEnlargement: true })
      .webp({ quality: Math.max(76, webpQuality - 4), effort: 4 })
      .toFile(payload.webp1280Path);
  }

  if (payload.webp640Path) {
    await fs.promises.mkdir(path.dirname(payload.webp640Path), {
      recursive: true,
    });
    await sharp(payload.otaOutPath, { failOn: 'none' })
      .resize(640, 360, { fit: 'inside', withoutEnlargement: true })
      .webp({ quality: Math.max(72, webpQuality - 6), effort: 4 })
      .toFile(payload.webp640Path);
  }

  let avifBytes: number | undefined;
  if (payload.avifOutPath) {
    await fs.promises.mkdir(path.dirname(payload.avifOutPath), {
      recursive: true,
    });
    const avifInfo = await sharp(payload.otaOutPath, { failOn: 'none' })
      .avif({ quality: Math.max(58, webpQuality - 20), effort: 3 })
      .toFile(payload.avifOutPath);
    avifBytes = avifInfo.size;
  }

  return {
    otaPath: payload.otaOutPath,
    otaWidth: otaInfo.width,
    otaHeight: otaInfo.height,
    otaBytes: otaInfo.size,
    webpPath: payload.webpOutPath,
    webpBytes: webpInfo.size,
    avifPath: payload.avifOutPath,
    avifBytes,
    sourceBytes: sourceStat.size,
  };
}

if (parentPort) {
  parentPort.on('message', async (msg: WorkerRequestMessage) => {
    const port = parentPort;
    if (!port) return;
    try {
      let result: unknown;
      switch (msg.type) {
        case 'fingerprint_dedup':
          result = await handleFingerprintDedup(
            msg.payload as FingerprintDedupPayload,
          );
          break;
        case 'dog_wrinkle':
          result = await handleDogWrinkle(msg.payload as DogWrinklePayload);
          break;
        case 'generate_thumb':
          result = await handleGenerateThumb(
            msg.payload as GenerateThumbPayload,
          );
          break;
        case 'dual_export':
          result = await handleDualExport(msg.payload as DualExportPayload);
          break;
        default:
          throw new Error(`Unsupported worker task type: ${String(msg.type)}`);
      }
      const res: WorkerResponseMessage = {
        taskId: msg.taskId,
        ok: true,
        result,
      };
      port.postMessage(res);
    } catch (err) {
      const res: WorkerResponseMessage = {
        taskId: msg.taskId,
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      };
      port.postMessage(res);
    }
  });
}
