import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import archiver from 'archiver';
import { Response } from 'express';
import * as fs from 'fs';
import * as path from 'path';
import sharp from 'sharp';
import { resolveBackendDataDir } from '../database/sqlite.service';
import {
  PRECOMPRESSED_IMAGE_EXTENSIONS,
  VirtualTreeEntry,
  isSystemJunkName,
} from './folder-ops.types';

@Injectable()
export class ZipStreamerService {
  private readonly logger = new Logger(ZipStreamerService.name);

  get tempZipsDir(): string {
    return path.join(resolveBackendDataDir(), 'temp-zips');
  }

  sanitizeZipFileName(rawName: string, fallback = 'export.zip'): string {
    const clean = (rawName || fallback)
      .normalize('NFC')
      .replace(/[<>:"/\\|?*]+/g, '_')
      .trim();
    const withExt = clean.toLowerCase().endsWith('.zip')
      ? clean
      : `${clean}.zip`;
    return withExt || fallback;
  }

  setZipHeaders(res: Response, zipFileName: string): void {
    const finalName = this.sanitizeZipFileName(zipFileName);
    const asciiFallback = finalName.replace(/[^\x20-\x7E]/g, '_');
    const encodedUtf8 = encodeURIComponent(finalName);

    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encodedUtf8}`,
    );
  }

  private shouldStoreUncompressed(fileName: string): boolean {
    const ext = path.extname(fileName || '').toLowerCase();
    return PRECOMPRESSED_IMAGE_EXTENSIONS.has(ext);
  }

  private createArchive(): archiver.Archiver {
    return archiver('zip', {
      store: true,
    });
  }

  async streamDirectoryToResponse(
    res: Response,
    rootDir: string,
    options?: {
      zipFileName?: string;
      zipInnerPrefix?: string;
      excludeRelativePaths?: string[];
      extraMemoryEntries?: Array<{ archiveRelativePath: string; content: Buffer | string }>;
    },
  ): Promise<void> {
    const resolvedRoot = path.resolve(rootDir);
    if (!fs.existsSync(resolvedRoot) || !fs.statSync(resolvedRoot).isDirectory()) {
      throw new NotFoundException(`Thư mục cần nén không tồn tại: ${resolvedRoot}`);
    }

    const prefix = (options?.zipInnerPrefix ?? path.basename(resolvedRoot)).replace(
      /^\/+|\/+$/g,
      '',
    );
    const excludeSet = new Set(
      (options?.excludeRelativePaths || []).map((p) =>
        p.replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase(),
      ),
    );

    const filesToPack: Array<{ absPath: string; archivePath: string }> = [];
    const walk = async (dir: string) => {
      const entries = await fs.promises
        .readdir(dir, { withFileTypes: true })
        .catch(() => [] as fs.Dirent[]);
      entries.sort((a, b) => a.name.localeCompare(b.name));
      for (const entry of entries) {
        if (isSystemJunkName(entry.name)) continue;
        const abs = path.join(dir, entry.name);
        const rel = path
          .relative(resolvedRoot, abs)
          .split(path.sep)
          .join('/');
        if (excludeSet.has(rel.toLowerCase())) continue;
        if (entry.isDirectory()) {
          await walk(abs);
        } else if (entry.isFile()) {
          const archivePath = prefix ? `${prefix}/${rel}` : rel;
          filesToPack.push({ absPath: abs, archivePath });
        }
      }
    };

    await walk(resolvedRoot);

    const entries: VirtualTreeEntry[] = filesToPack.map((f) => ({
      archiveRelativePath: f.archivePath,
      sourcePath: f.absPath,
      transform: 'none',
    }));

    if (options?.extraMemoryEntries) {
      for (const extra of options.extraMemoryEntries) {
        const cleanExtra = extra.archiveRelativePath
          .replace(/\\/g, '/')
          .replace(/^\/+/, '');
        entries.push({
          archiveRelativePath: prefix ? `${prefix}/${cleanExtra}` : cleanExtra,
          buffer:
            typeof extra.content === 'string'
              ? Buffer.from(extra.content, 'utf8')
              : extra.content,
          transform: 'none',
        });
      }
    }

    await this.streamVirtualEntriesToResponse(
      res,
      entries,
      options?.zipFileName || `${path.basename(resolvedRoot)}.zip`,
    );
  }

  async streamVirtualEntriesToResponse(
    res: Response,
    entries: VirtualTreeEntry[],
    zipFileName: string,
  ): Promise<void> {
    if (!Array.isArray(entries) || entries.length === 0) {
      throw new BadRequestException(
        'Không có tệp nào hợp lệ để đóng gói file .ZIP.',
      );
    }

    this.setZipHeaders(res, zipFileName);
    const archive = this.createArchive();

    const finishedPromise = new Promise<void>((resolve, reject) => {
      res.on('close', () => resolve());
      res.on('finish', () => resolve());
      archive.on('error', (err) => {
        this.logger.error(`Lỗi luồng nén ZIP: ${err.message}`);
        reject(err);
      });
    });

    archive.pipe(res);

    const usedPaths = new Set<string>();
    for (const item of entries) {
      const normalizedRel = (item.archiveRelativePath || '')
        .replace(/\\/g, '/')
        .replace(/^\/+/, '');
      if (!normalizedRel || normalizedRel.includes('..')) continue;
      const baseName = normalizedRel.split('/').pop() || '';
      if (isSystemJunkName(baseName)) continue;

      let finalRel = normalizedRel;
      if (usedPaths.has(finalRel.toLowerCase())) {
        const ext = path.posix.extname(finalRel);
        const stem = ext
          ? finalRel.slice(0, -ext.length)
          : finalRel;
        let idx = 2;
        while (usedPaths.has(`${stem}_${idx}${ext}`.toLowerCase())) {
          idx += 1;
        }
        finalRel = `${stem}_${idx}${ext}`;
      }
      usedPaths.add(finalRel.toLowerCase());

      if (item.buffer) {
        archive.append(item.buffer, {
          name: finalRel,
        });
        continue;
      }

      if (!item.sourcePath || !fs.existsSync(item.sourcePath)) {
        continue;
      }

      if (item.transform === 'to_jpg') {
        const rawBuf = await fs.promises.readFile(item.sourcePath);
        const safeQ = Math.min(100, Math.max(10, Math.round(item.quality || 92)));
        const jpgBuf = await sharp(rawBuf, { failOn: 'none' })
          .rotate()
          .toColorspace('srgb')
          .flatten({ background: '#ffffff' })
          .removeAlpha()
          .jpeg({ quality: safeQ, mozjpeg: true })
          .toBuffer();
        archive.append(jpgBuf, {
          name: finalRel,
        });
      } else {
        archive.file(item.sourcePath, {
          name: finalRel,
        });
      }
    }

    await archive.finalize();
    await finishedPromise;
  }
}
