import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import * as fs from 'fs';
import * as path from 'path';
import {
  AgodaPhotoTierKey,
  AgodaRoomTierKey,
  AgodaSectionKind,
} from './agoda-sorter.types';

export const AGODA_SORTER_CACHE_FILE_PATH = 'AGODA_SORTER_CACHE_FILE_PATH';

export interface CachedAgodaPhotoClassification {
  photoKey: string;
  photoId?: string;
  canonicalUrlKey: string;
  sectionKind: AgodaSectionKind;
  tier: AgodaPhotoTierKey;
  roomTier?: AgodaRoomTierKey;
  subScore: number;
  isNightShot: boolean;
  aiReason: string;
  modelUsed?: string;
  cachedAt: number;
}

interface HotelCacheBucket {
  updatedAt: number;
  photos: Record<string, CachedAgodaPhotoClassification>;
}

interface AgodaCacheFileSchema {
  version: number;
  hotels: Record<string, HotelCacheBucket>;
}

@Injectable()
export class AgodaSorterCacheService {
  private readonly logger = new Logger(AgodaSorterCacheService.name);
  private readonly cacheFilePath: string;
  private loaded = false;
  private data: AgodaCacheFileSchema = { version: 1, hotels: {} };

  constructor(
    @Optional()
    @Inject(AGODA_SORTER_CACHE_FILE_PATH)
    customFilePath?: string,
  ) {
    if (customFilePath) {
      this.cacheFilePath = path.resolve(customFilePath);
    } else {
      this.cacheFilePath = path.resolve(
        __dirname,
        '..',
        '..',
        'data',
        'agoda-sorter-cache.json',
      );
    }
  }

  private ensureLoaded(): void {
    if (this.loaded) return;
    this.loaded = true;
    try {
      if (fs.existsSync(this.cacheFilePath)) {
        const raw = fs.readFileSync(this.cacheFilePath, 'utf8');
        const parsed = JSON.parse(raw) as Partial<AgodaCacheFileSchema>;
        if (parsed && typeof parsed === 'object' && parsed.hotels) {
          this.data = {
            version: 1,
            hotels: parsed.hotels,
          };
        }
      }
    } catch (err) {
      this.logger.warn(
        `Không đọc được file cache Agoda Sorter (${this.cacheFilePath}), khởi tạo rỗng: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      this.data = { version: 1, hotels: {} };
    }
  }

  private persist(): void {
    try {
      const dir = path.dirname(this.cacheFilePath);
      fs.mkdirSync(dir, { recursive: true });
      const tmpPath = `${this.cacheFilePath}.${process.pid}.tmp`;
      fs.writeFileSync(tmpPath, JSON.stringify(this.data, null, 2), 'utf8');
      fs.renameSync(tmpPath, this.cacheFilePath);
    } catch (err) {
      this.logger.warn(
        `Không lưu được file cache Agoda Sorter: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }

  buildStablePhotoKey(photoId: string, canonicalUrlKey: string): string {
    const cleanId = String(photoId || '').trim();
    if (cleanId) return `pid:${cleanId}`;
    const cleanUrl = String(canonicalUrlKey || '').trim().toLowerCase();
    return cleanUrl ? `url:${cleanUrl}` : '';
  }

  private normalizeHotelKey(propertyId: string): string {
    const clean = String(propertyId || '').trim();
    return clean || 'default_hotel';
  }

  getCachedEntry(
    propertyId: string,
    photoId: string,
    canonicalUrlKey: string,
    sectionKind: AgodaSectionKind,
  ): CachedAgodaPhotoClassification | null {
    this.ensureLoaded();
    const bucket = this.data.hotels[this.normalizeHotelKey(propertyId)];
    if (!bucket || !bucket.photos) return null;

    const cleanId = String(photoId || '').trim();
    const cleanUrl = String(canonicalUrlKey || '').trim().toLowerCase();

    if (cleanId) {
      const hitById = bucket.photos[`pid:${cleanId}`];
      if (hitById && hitById.sectionKind === sectionKind) {
        return hitById;
      }
    }

    if (cleanUrl) {
      const hitByUrl = bucket.photos[`url:${cleanUrl}`];
      if (hitByUrl && hitByUrl.sectionKind === sectionKind) {
        return hitByUrl;
      }
    }

    return null;
  }

  upsertEntries(
    propertyId: string,
    entries: CachedAgodaPhotoClassification[],
  ): void {
    if (!entries || entries.length === 0) return;
    this.ensureLoaded();
    const hotelKey = this.normalizeHotelKey(propertyId);
    if (!this.data.hotels[hotelKey]) {
      this.data.hotels[hotelKey] = { updatedAt: Date.now(), photos: {} };
    }
    const bucket = this.data.hotels[hotelKey];

    for (const entry of entries) {
      const cleanId = String(entry.photoId || '').trim();
      const cleanUrl = String(entry.canonicalUrlKey || '').trim().toLowerCase();
      if (cleanId) {
        bucket.photos[`pid:${cleanId}`] = { ...entry, photoKey: `pid:${cleanId}` };
      }
      if (cleanUrl) {
        bucket.photos[`url:${cleanUrl}`] = {
          ...entry,
          canonicalUrlKey: cleanUrl,
          photoKey: `url:${cleanUrl}`,
        };
      }
    }

    bucket.updatedAt = Date.now();
    this.persist();
  }

  getHotelCacheCount(propertyId: string): number {
    this.ensureLoaded();
    const bucket = this.data.hotels[this.normalizeHotelKey(propertyId)];
    if (!bucket || !bucket.photos) return 0;
    const uniquePhotos = new Set<string>();
    for (const item of Object.values(bucket.photos)) {
      uniquePhotos.add(
        item.photoId ? `pid:${item.photoId}` : `url:${item.canonicalUrlKey}`,
      );
    }
    return uniquePhotos.size;
  }

  clearHotelCache(propertyId?: string): number {
    this.ensureLoaded();
    const cleanProp = String(propertyId || '').trim();
    if (cleanProp) {
      const count = this.getHotelCacheCount(cleanProp);
      delete this.data.hotels[this.normalizeHotelKey(cleanProp)];
      this.persist();
      return count;
    }

    let total = 0;
    for (const key of Object.keys(this.data.hotels)) {
      total += this.getHotelCacheCount(key);
    }
    this.data.hotels = {};
    this.persist();
    return total;
  }
}
