import { Injectable, Logger, Optional } from '@nestjs/common';
import axios from 'axios';
import sharp from 'sharp';
import { OvernightModeService } from '../../overnight-mode/overnight-mode.service';
import { NAVER_CHROME_UA } from './naver-subservice.types';

@Injectable()
export class VenueWideFilterSubservice {
  private readonly logger = new Logger(VenueWideFilterSubservice.name);

  constructor(
    @Optional() private readonly overnightMode?: OvernightModeService,
  ) {}

  async downloadImageBufferWithFallback(
    originalUrl: string,
    rawUrl: string,
  ): Promise<{ buffer: Buffer; resolvedUrl: string } | null> {
    const reqHeaders = {
      Referer: 'https://pcmap.place.naver.com/',
      'User-Agent': NAVER_CHROME_UA,
      Accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
    };

    const candidates = [
      originalUrl,
      `https://search.pstatic.net/common/?autoRotate=true&quality=95&type=w1500&src=${encodeURIComponent(originalUrl)}`,
    ];
    if (rawUrl && rawUrl !== originalUrl) {
      candidates.push(rawUrl);
    }

    const maxDlRetries = Boolean(this.overnightMode?.isOvernightEnabled()) ? 6 : 3;
    for (const targetUrl of candidates) {
      for (let retry = 0; retry < maxDlRetries; retry++) {
        try {
          const resp = await axios.get<ArrayBuffer>(targetUrl, {
            responseType: 'arraybuffer',
            timeout: 25000,
            signal: AbortSignal.timeout(25000),
            headers: reqHeaders,
            maxRedirects: 5,
          });
          const contentType = String(
            resp.headers['content-type'] || '',
          ).toLowerCase();
          if (
            contentType &&
            !contentType.includes('image') &&
            !contentType.includes('octet-stream')
          ) {
            break;
          }
          const buf = Buffer.from(resp.data);
          if (buf.length < 4096) break;
          if (Boolean(this.overnightMode?.isOvernightEnabled())) {
            const vRes = await this.overnightMode.verifyImageWithSharp(buf, {
              minWidth: 300,
              minHeight: 200,
            });
            if (!vRes.ok) continue;
          }
          return { buffer: buf, resolvedUrl: targetUrl };
        } catch (err) {
          if (
            Boolean(this.overnightMode?.isOvernightEnabled()) &&
            this.overnightMode.isNetworkError(err)
          ) {
            await this.overnightMode.waitForNetworkRecovery('Naver Map Image');
          }
          if (retry + 1 < maxDlRetries) {
            const backoff = Boolean(this.overnightMode?.isOvernightEnabled())
              ? Math.min(60_000, 1000 * Math.pow(2, retry))
              : 1000;
            await new Promise((r) => setTimeout(r, backoff));
          }
        }
      }
    }
    return null;
  }

  async computeDHash(buffer: Buffer): Promise<bigint> {
    const { data } = await sharp(buffer)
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

  hammingDistance64(a: bigint, b: bigint): number {
    let x = a ^ b;
    let count = 0;
    while (x > 0n) {
      x &= x - 1n;
      count += 1;
    }
    return count;
  }

  isVisualDuplicate(hash: bigint, existingHashes: bigint[]): boolean {
    for (const other of existingHashes) {
      if (this.hammingDistance64(hash, other) <= 6) {
        return true;
      }
    }
    return false;
  }

  containsHangul(text: string): boolean {
    return /[\uAC00-\uD7AF\u1100-\u11FF\u3130-\u318F]/.test(text || '');
  }

  isAsciiOnly(text: string): boolean {
    return !/[^\x00-\x7F]/.test(text || '');
  }

  extractGoogleTranslateChunks(data: unknown): string {
    if (!Array.isArray(data) || !Array.isArray(data[0])) return '';
    return data[0]
      .map((seg: unknown) =>
        Array.isArray(seg) && typeof seg[0] === 'string' ? seg[0] : '',
      )
      .join('')
      .trim();
  }

  detectSourceLangForMyMemory(text: string): string {
    if (this.containsHangul(text)) return 'ko';
    if (
      /[àáảãạăằắẳẵặâầấẩẫậèéẻẽẹêềếểễệìíỉĩịòóỏõọôồốổỗộơờớởỡợùúủũụưừứửữựỳýỷỹỵđ]/i.test(
        text,
      )
    ) {
      return 'vi';
    }
    return 'en';
  }
}
