import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import * as fs from 'fs';
import * as path from 'path';
import * as readline from 'readline';
import * as zlib from 'node:zlib';
import { resolveWorkspaceRootDir, SqliteService } from './sqlite.service';

export interface HotelDirectoryItem {
  id: number;
  rawLine: string;
  normalizedName: string;
  sourceHint: string;
}

export interface HotelDirectorySearchResult {
  query: string;
  normalizedQuery: string;
  elapsedMs: number;
  totalIndexed: number;
  items: HotelDirectoryItem[];
}

function normalizeSearchText(raw: string): string {
  return (raw || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase()
    .replace(/[^a-z0-9\s/-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

@Injectable()
export class HotelCatalogService implements OnModuleInit {
  private readonly logger = new Logger(HotelCatalogService.name);
  private indexingPromise: Promise<number> | null = null;

  constructor(private readonly sqlite: SqliteService) {}

  async onModuleInit(): Promise<void> {
    await this.ensureIndexed().catch((err) => {
      this.logger.warn(
        `Hotel directory background indexing skipped: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    });
  }

  private resolveHotelsTxtPath(): string | null {
    const root = resolveWorkspaceRootDir();
    const candidates = [
      path.join(root, 'hotels.txt'),
      path.join(root, 'hotels.txt.gz'),
      path.resolve(process.cwd(), 'hotels.txt'),
      path.resolve(process.cwd(), 'hotels.txt.gz'),
      path.resolve(process.cwd(), '..', 'hotels.txt'),
      path.resolve(process.cwd(), '..', 'hotels.txt.gz'),
    ];
    for (const p of candidates) {
      if (fs.existsSync(p)) return p;
    }
    return null;
  }

  async ensureIndexed(): Promise<number> {
    const existingCount = this.sqlite.countTable('hotel_directory');
    if (existingCount > 0) return existingCount;
    if (this.indexingPromise) return this.indexingPromise;

    this.indexingPromise = this.indexHotelsTxtStream().finally(() => {
      this.indexingPromise = null;
    });
    return this.indexingPromise;
  }

  private extractCandidatesFromLine(
    line: string,
  ): Array<{ rawLine: string; sourceHint: string }> {
    const results: Array<{ rawLine: string; sourceHint: string }> = [];
    const trimmed = (line || '').trim();
    if (!trimmed) return results;

    if (!trimmed.includes('<')) {
      results.push({ rawLine: trimmed.slice(0, 320), sourceHint: 'hotels.txt_line' });
      return results;
    }

    const titleMatches = trimmed.matchAll(/<title[^>]*>([^<]{3,240})<\/title>/gi);
    for (const m of titleMatches) {
      const val = m[1].trim();
      if (val) results.push({ rawLine: val, sourceHint: 'html_title' });
    }

    const ogMatches = trimmed.matchAll(
      /property=["']og:title["'][^>]*content=["']([^"']{3,240})["']/gi,
    );
    for (const m of ogMatches) {
      const val = m[1].trim();
      if (val) results.push({ rawLine: val, sourceHint: 'og_title' });
    }

    const hotelUrlMatches = trimmed.matchAll(
      /href=["'](https?:\/\/[^"']*\/ho\d+\/[^"']+)["']/gi,
    );
    for (const m of hotelUrlMatches) {
      const url = m[1].trim();
      const slugMatch = url.match(/\/ho(\d+)\/([^/?#]+)/i);
      if (slugMatch) {
        const readableSlug = decodeURIComponent(slugMatch[2])
          .replace(/-/g, ' ')
          .trim();
        results.push({
          rawLine: `${readableSlug} (ho${slugMatch[1]}) | ${url}`.slice(0, 320),
          sourceHint: 'canonical_url',
        });
      }
    }

    const jsonNameMatches = trimmed.matchAll(
      /"(?:hotelName|propertyName|displayName|name)"\s*:\s*"([^"\\]{3,160})"/gi,
    );
    let countJson = 0;
    for (const m of jsonNameMatches) {
      const val = m[1].trim();
      if (val && !/^https?:/i.test(val)) {
        results.push({ rawLine: val, sourceHint: 'json_name' });
        countJson += 1;
        if (countJson >= 500) break;
      }
    }

    return results;
  }

  private async indexHotelsTxtStream(): Promise<number> {
    const filePath = this.resolveHotelsTxtPath();
    if (!filePath) {
      this.logger.log('hotels.txt not found; hotel_directory remains empty');
      return 0;
    }

    const startedAt = Date.now();
    const seenNormalized = new Set<string>();
    const pendingRows: Array<{
      rawLine: string;
      normalizedName: string;
      sourceHint: string;
    }> = [];

    const rawStream = fs.createReadStream(filePath, {
      highWaterMark: 64 * 1024,
    });
    const inputStream: NodeJS.ReadableStream = filePath
      .toLowerCase()
      .endsWith('.gz')
      ? rawStream.pipe(zlib.createGunzip())
      : rawStream;
    const rl = readline.createInterface({
      input: inputStream,
      crlfDelay: Infinity,
    });

    for await (const line of rl) {
      const candidates = this.extractCandidatesFromLine(line);
      for (const cand of candidates) {
        const normalizedName = normalizeSearchText(cand.rawLine);
        if (!normalizedName || normalizedName.length < 2) continue;
        if (seenNormalized.has(normalizedName)) continue;
        seenNormalized.add(normalizedName);
        pendingRows.push({
          rawLine: cand.rawLine,
          normalizedName,
          sourceHint: cand.sourceHint,
        });
      }
    }

    if (pendingRows.length === 0) {
      pendingRows.push({
        rawLine: 'hotels.txt (indexed snapshot, no hotel title detected)',
        normalizedName: 'hotels txt indexed snapshot',
        sourceHint: 'fallback',
      });
    }

    const db = this.sqlite.getDatabase();
    const insertStmt = db.prepare(
      'INSERT INTO hotel_directory (raw_line, normalized_name, source_hint) VALUES (?, ?, ?)',
    );
    this.sqlite.execTransaction(() => {
      for (const item of pendingRows) {
        insertStmt.run(item.rawLine, item.normalizedName, item.sourceHint);
      }
    });

    const elapsedMs = Date.now() - startedAt;
    this.logger.log(
      `Stream-indexed ${pendingRows.length} unique entries from hotels.txt into SQLite in ${elapsedMs}ms`,
    );
    return pendingRows.length;
  }

  searchHotels(query: string, limit = 20): HotelDirectorySearchResult {
    const startedNs = process.hrtime.bigint();
    const safeLimit = Math.max(1, Math.min(100, Number(limit) || 20));
    const normalizedQuery = normalizeSearchText(query || '');
    const db = this.sqlite.getDatabase();
    const totalIndexed = this.sqlite.countTable('hotel_directory');

    const rows = normalizedQuery
      ? db
          .prepare(
            `SELECT id, raw_line, normalized_name, source_hint
             FROM hotel_directory
             WHERE normalized_name LIKE ?
             ORDER BY id ASC
             LIMIT ?`,
          )
          .all(`%${normalizedQuery}%`, safeLimit)
      : db
          .prepare(
            `SELECT id, raw_line, normalized_name, source_hint
             FROM hotel_directory
             ORDER BY id ASC
             LIMIT ?`,
          )
          .all(safeLimit);

    const elapsedMs = Number(
      (Number(process.hrtime.bigint() - startedNs) / 1e6).toFixed(3),
    );

    return {
      query: query || '',
      normalizedQuery,
      elapsedMs,
      totalIndexed,
      items: rows.map((r) => ({
        id: Number(r.id || 0),
        rawLine: String(r.raw_line || ''),
        normalizedName: String(r.normalized_name || ''),
        sourceHint: String(r.source_hint || ''),
      })),
    };
  }
}
