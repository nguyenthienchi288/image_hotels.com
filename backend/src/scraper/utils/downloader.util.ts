import axios from 'axios';
import * as fs from 'fs';
import * as path from 'path';
import sharp from 'sharp';
import { pipeline } from 'stream/promises';
import { runWithConcurrencyPool } from '../../common/concurrency.util';

export async function runWithConcurrency<T, R>(
  items: T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  return runWithConcurrencyPool(items, limit, worker);
}

function createCombinedTimeoutSignal(
  timeoutMs: number,
  outerSignal?: AbortSignal,
): { signal: AbortSignal; cleanup: () => void } {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error('ETIMEDOUT')), timeoutMs);
  const onOuterAbort = () => controller.abort(outerSignal?.reason);

  if (outerSignal) {
    if (outerSignal.aborted) {
      controller.abort(outerSignal.reason);
    } else {
      outerSignal.addEventListener('abort', onOuterAbort, { once: true });
    }
  }

  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timer);
      if (outerSignal) {
        outerSignal.removeEventListener('abort', onOuterAbort);
      }
    },
  };
}

export function normalizeImageUrl(rawUrl: string): string {
  const trimmed = (rawUrl || '').trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('//')) return `https:${trimmed}`;
  return trimmed;
}

export function resolveImageExt(contentType?: string, url?: string): string {
  const ct = (contentType || '').toLowerCase();
  if (ct.includes('png')) return '.png';
  if (ct.includes('webp')) return '.webp';
  if (ct.includes('avif')) return '.avif';
  if (ct.includes('jpeg') || ct.includes('jpg')) return '.jpg';

  if (url) {
    const clean = url.split('?')[0].toLowerCase();
    if (clean.endsWith('.png')) return '.png';
    if (clean.endsWith('.webp')) return '.webp';
    if (clean.endsWith('.jpeg') || clean.endsWith('.jpg')) return '.jpg';
  }
  return '.jpg';
}

export interface DownloadImageOptions {
  convertToJpg?: boolean;
  jpegQuality?: number;
  verifyWithSharp?: boolean;
  minWidthPx?: number;
  backoffMaxMs?: number;
  onNetworkRecoveryWait?: (err: unknown) => Promise<boolean>;
}

export async function downloadImageFile(
  rawUrl: string,
  destPath: string,
  signal?: AbortSignal,
  maxRetries = 2,
  options?: DownloadImageOptions,
): Promise<{ sizeBytes: number; ext: string }> {
  const url = normalizeImageUrl(rawUrl);
  if (!url || url.startsWith('data:')) {
    throw new Error('URL ảnh không hợp lệ hoặc là data URI');
  }

  await fs.promises.mkdir(path.dirname(destPath), { recursive: true });
  const convertToJpg = options?.convertToJpg ?? false;
  const jpegQuality = options?.jpegQuality ?? 92;
  const verifyWithSharp = options?.verifyWithSharp ?? false;
  const minWidthPx = options?.minWidthPx ?? 300;
  const backoffMaxMs = options?.backoffMaxMs ?? 5000;

  let lastError: unknown;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    if (signal?.aborted) {
      throw new Error('Đã hủy tiến trình tải');
    }

    const reqTimeout = createCombinedTimeoutSignal(25000, signal);
    try {
      const headers = {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        Accept: convertToJpg
          ? 'image/jpeg,image/png,image/webp,image/avif,image/*,*/*;q=0.8'
          : 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
        Referer: 'https://vi.hotels.com/',
      };

      if (convertToJpg) {
        const response = await axios.get<ArrayBuffer>(url, {
          responseType: 'arraybuffer',
          timeout: 25000,
          signal: reqTimeout.signal,
          headers,
          maxRedirects: 5,
        });

        const contentType = String(response.headers['content-type'] || '');
        if (contentType && !contentType.toLowerCase().startsWith('image/')) {
          throw new Error(`Phản hồi không phải ảnh (${contentType})`);
        }

        const rawBuffer = Buffer.from(response.data);
        if (rawBuffer.length < 1024) {
          throw new Error(`File ảnh quá nhỏ (${rawBuffer.length} bytes)`);
        }

        const metadata = await sharp(rawBuffer).metadata();
        const finalBuffer =
          metadata.format === 'jpeg'
            ? rawBuffer
            : await sharp(rawBuffer)
                .rotate()
                .flatten({ background: '#ffffff' })
                .jpeg({ quality: jpegQuality, mozjpeg: true })
                .toBuffer();

        if (verifyWithSharp) {
          const vMeta = await sharp(finalBuffer, { failOn: 'error' }).metadata();
          if ((vMeta.width || 0) < minWidthPx) {
            throw new Error(
              `Ảnh có chiều rộng quá nhỏ (${vMeta.width || 0}px < ${minWidthPx}px)`,
            );
          }
          await sharp(finalBuffer, { failOn: 'error' }).stats();
        }

        await fs.promises.writeFile(destPath, finalBuffer);
        return { sizeBytes: finalBuffer.length, ext: '.jpg' };
      }

      const response = await axios.get(url, {
        responseType: 'stream',
        timeout: 25000,
        signal: reqTimeout.signal,
        headers,
        maxRedirects: 5,
      });

      const contentType = String(response.headers['content-type'] || '');
      if (contentType && !contentType.toLowerCase().startsWith('image/')) {
        if (typeof response.data?.destroy === 'function') {
          response.data.destroy();
        }
        throw new Error(`Phản hồi không phải ảnh (${contentType})`);
      }

      const ext = resolveImageExt(contentType, url);
      await pipeline(response.data, fs.createWriteStream(destPath));

      const stat = await fs.promises.stat(destPath);
      if (stat.size < 1024) {
        await fs.promises.unlink(destPath).catch(() => undefined);
        throw new Error(`File ảnh quá nhỏ (${stat.size} bytes)`);
      }

      if (verifyWithSharp) {
        try {
          const vMeta = await sharp(destPath, { failOn: 'error' }).metadata();
          if ((vMeta.width || 0) < minWidthPx) {
            throw new Error(
              `Ảnh có chiều rộng quá nhỏ (${vMeta.width || 0}px < ${minWidthPx}px)`,
            );
          }
          await sharp(destPath, { failOn: 'error' }).stats();
        } catch (vErr) {
          await fs.promises.unlink(destPath).catch(() => undefined);
          throw vErr;
        }
      }

      return { sizeBytes: stat.size, ext };
    } catch (err) {
      lastError = err;
      await fs.promises.unlink(destPath).catch(() => undefined);
      if (attempt < maxRetries && !signal?.aborted) {
        if (options?.onNetworkRecoveryWait) {
          const recovered = await options.onNetworkRecoveryWait(err);
          if (recovered) continue;
        }
        const delayMs = Math.min(backoffMaxMs, 1000 * Math.pow(2, attempt));
        await new Promise((r) => setTimeout(r, delayMs));
      }
    } finally {
      reqTimeout.cleanup();
    }
  }

  throw lastError instanceof Error
    ? lastError
    : new Error('Tải ảnh thất bại sau nhiều lần thử');
}
