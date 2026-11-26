import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import * as fs from 'fs';
import * as path from 'path';
import sharp from 'sharp';

export interface DownloadedHotelSummary {
  hotelFolder: string;
  outputPath: string;
  tabCount: number;
  imageCount: number;
  updatedAt: number;
}

export interface HotelImageFileItem {
  relativePath: string;
  subFolder: string;
  fileName: string;
  sizeBytes: number;
  localUrl: string;
}

export interface RenameOperationDto {
  oldRelativePath: string;
  newRelativePath: string;
}

@Injectable()
export class ImageToolsService {
  readonly downloadsRoot = path.resolve(process.cwd(), 'downloads');

  private readonly imageExtensions = new Set([
    '.jpg',
    '.jpeg',
    '.png',
    '.webp',
    '.avif',
    '.jfif',
    '.bmp',
    '.gif',
    '.svg',
    '.ico',
    '.tif',
    '.tiff',
    '.heic',
    '.heif',
  ]);

  constructor() {
    fs.mkdirSync(this.downloadsRoot, { recursive: true });
  }

  async convertBufferToJpg(buffer: Buffer, quality = 90): Promise<Buffer> {
    if (!buffer || buffer.length === 0) {
      throw new BadRequestException('File ảnh trống.');
    }
    const safeQuality = Math.min(100, Math.max(10, Math.round(quality || 90)));
    try {
      return await sharp(buffer)
        .rotate()
        .flatten({ background: '#ffffff' })
        .jpeg({ quality: safeQuality, mozjpeg: true })
        .toBuffer();
    } catch (err) {
      throw new BadRequestException(
        `Không thể giải mã/chuyển đổi ảnh: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }

  async listDownloadedHotels(): Promise<DownloadedHotelSummary[]> {
    await fs.promises.mkdir(this.downloadsRoot, { recursive: true });
    const entries = await fs.promises.readdir(this.downloadsRoot, {
      withFileTypes: true,
    });

    const summaries: DownloadedHotelSummary[] = [];
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
      const hotelDir = path.join(this.downloadsRoot, entry.name);
      const stat = await fs.promises.stat(hotelDir);
      const subEntries = await fs.promises.readdir(hotelDir, {
        withFileTypes: true,
      });

      let tabCount = 0;
      let imageCount = 0;

      for (const sub of subEntries) {
        if (sub.name.startsWith('.')) continue;
        const subPath = path.join(hotelDir, sub.name);
        if (sub.isDirectory()) {
          tabCount += 1;
          const files = await this.walkFiles(subPath);
          imageCount += files.filter((f) =>
            this.imageExtensions.has(path.extname(f).toLowerCase()),
          ).length;
        } else if (
          sub.isFile() &&
          this.imageExtensions.has(path.extname(sub.name).toLowerCase())
        ) {
          imageCount += 1;
        }
      }

      summaries.push({
        hotelFolder: entry.name,
        outputPath: hotelDir,
        tabCount,
        imageCount,
        updatedAt: stat.mtimeMs,
      });
    }

    return summaries.sort((a, b) => b.updatedAt - a.updatedAt);
  }

  async listHotelFiles(hotelFolder: string): Promise<{
    hotelFolder: string;
    outputPath: string;
    files: HotelImageFileItem[];
  }> {
    const hotelDir = this.resolveHotelDir(hotelFolder);
    const allFilePaths = await this.walkFiles(hotelDir);

    const files: HotelImageFileItem[] = [];
    for (const fullPath of allFilePaths) {
      const ext = path.extname(fullPath).toLowerCase();
      if (!this.imageExtensions.has(ext)) continue;

      const relFromHotel = path
        .relative(hotelDir, fullPath)
        .split(path.sep)
        .join('/');
      const parts = relFromHotel.split('/');
      const fileName = parts[parts.length - 1];
      const subFolder =
        parts.length > 1 ? parts[parts.length - 2] : hotelFolder;
      const stat = await fs.promises.stat(fullPath);

      const encodedSegments = [hotelFolder, ...parts]
        .map((seg) => encodeURIComponent(seg))
        .join('/');

      files.push({
        relativePath: `${hotelFolder}/${relFromHotel}`,
        subFolder,
        fileName,
        sizeBytes: stat.size,
        localUrl: `/downloads/${encodedSegments}`,
      });
    }

    return {
      hotelFolder,
      outputPath: hotelDir,
      files,
    };
  }

  async applyRenameLocal(
    hotelFolder: string,
    operations: RenameOperationDto[],
  ): Promise<{ renamedCount: number; skippedCount: number; outputPath: string }> {
    const hotelDir = this.resolveHotelDir(hotelFolder);
    if (!Array.isArray(operations) || operations.length === 0) {
      throw new BadRequestException('Danh sách thao tác đổi tên trống.');
    }

    const validOps: Array<{
      oldPath: string;
      newPath: string;
      tmpPath: string;
    }> = [];
    let skippedCount = 0;
    const seenTargets = new Set<string>();
    const stamp = Date.now();

    for (let i = 0; i < operations.length; i++) {
      const op = operations[i];
      const oldRel = this.stripHotelPrefix(op.oldRelativePath, hotelFolder);
      const newRel = this.stripHotelPrefix(op.newRelativePath, hotelFolder);

      const oldPath = this.resolveInside(hotelDir, oldRel);
      const newPath = this.resolveInside(hotelDir, newRel);

      if (!fs.existsSync(oldPath)) {
        throw new NotFoundException(`Không tìm thấy file nguồn: ${oldRel}`);
      }

      const targetKey = newPath.toLowerCase();
      if (seenTargets.has(targetKey)) {
        throw new BadRequestException(
          `Tên đích bị trùng lặp trong cùng thao tác: ${newRel}`,
        );
      }
      seenTargets.add(targetKey);

      if (path.resolve(oldPath) === path.resolve(newPath)) {
        skippedCount += 1;
        continue;
      }

      const tmpName = `.__tmp_rename_${stamp}_${i}_${path.basename(oldPath)}`;
      const tmpPath = path.join(path.dirname(oldPath), tmpName);
      validOps.push({ oldPath, newPath, tmpPath });
    }

    // Pha 1: đổi toàn bộ sang tên tạm để tránh ghi đè chéo
    const movedToTemp: Array<{ tmpPath: string; newPath: string; oldPath: string }> =
      [];
    try {
      for (const item of validOps) {
        await fs.promises.rename(item.oldPath, item.tmpPath);
        movedToTemp.push(item);
      }

      // Pha 2: đổi từ tên tạm sang tên đích
      for (const item of movedToTemp) {
        await fs.promises.mkdir(path.dirname(item.newPath), { recursive: true });
        await fs.promises.rename(item.tmpPath, item.newPath);
      }
    } catch (err) {
      // Khôi phục tên cũ nếu có lỗi giữa chừng
      for (const item of movedToTemp) {
        if (fs.existsSync(item.tmpPath) && !fs.existsSync(item.oldPath)) {
          await fs.promises.rename(item.tmpPath, item.oldPath).catch(() => undefined);
        }
      }
      throw err;
    }

    return {
      renamedCount: validOps.length,
      skippedCount,
      outputPath: hotelDir,
    };
  }

  private resolveHotelDir(hotelFolder: string): string {
    const clean = (hotelFolder || '').trim();
    if (!clean || clean.includes('/') || clean.includes('\\') || clean.includes('..')) {
      throw new BadRequestException('Tên thư mục khách sạn không hợp lệ.');
    }
    const resolved = path.resolve(this.downloadsRoot, clean);
    if (!resolved.startsWith(this.downloadsRoot + path.sep)) {
      throw new BadRequestException('Đường dẫn thư mục không hợp lệ.');
    }
    if (!fs.existsSync(resolved)) {
      throw new NotFoundException(`Không tìm thấy thư mục: ${clean}`);
    }
    return resolved;
  }

  private stripHotelPrefix(relPath: string, hotelFolder: string): string {
    const normalized = (relPath || '').replace(/\\/g, '/').replace(/^\/+/, '');
    const prefix = `${hotelFolder}/`;
    return normalized.startsWith(prefix)
      ? normalized.slice(prefix.length)
      : normalized;
  }

  private resolveInside(baseDir: string, relPath: string): string {
    if (!relPath || relPath.includes('..')) {
      throw new BadRequestException(`Đường dẫn không hợp lệ: ${relPath}`);
    }
    const resolved = path.resolve(baseDir, relPath);
    if (!resolved.startsWith(baseDir + path.sep)) {
      throw new BadRequestException(`Đường dẫn vượt ngoài thư mục cho phép: ${relPath}`);
    }
    return resolved;
  }

  private async walkFiles(dir: string): Promise<string[]> {
    const entries = await fs.promises.readdir(dir, { withFileTypes: true });
    const results: string[] = [];
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue;
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        const nested = await this.walkFiles(fullPath);
        results.push(...nested);
      } else if (entry.isFile()) {
        results.push(fullPath);
      }
    }
    return results;
  }
}
