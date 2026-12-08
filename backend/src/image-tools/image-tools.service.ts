import {
  BadRequestException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import * as fs from 'fs';
import * as path from 'path';
import sharp from 'sharp';
import { ActivityLogService } from '../activity-log/activity-log.service';
import {
  runInBatches,
  runWithConcurrencyPool,
} from '../common/concurrency.util';
import { resolveWorkspaceOutputDir } from '../common/workspace-paths.util';
import { FolderOpsService } from '../folder-ops/folder-ops.service';
import { OvernightModeService } from '../overnight-mode/overnight-mode.service';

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

export interface ApplyRenameLocalRequest {
  hotelFolder?: string;
  localFolderPath?: string;
  newRootFolderName?: string;
  cleanupEmptyDirs?: boolean;
  operations: RenameOperationDto[];
}

export interface ApplyRenameLocalResult {
  renamedCount: number;
  skippedCount: number;
  removedEmptyDirs: number;
  outputPath: string;
  newRootFolderName: string;
  isInsideDownloads: boolean;
  snapshotId?: string;
}

@Injectable()
export class ImageToolsService {
  get downloadsRoot(): string {
    return resolveWorkspaceOutputDir(false);
  }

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

  constructor(
    @Optional() private readonly activityLog?: ActivityLogService,
    @Optional() private readonly overnightMode?: OvernightModeService,
    @Optional() private readonly folderOps?: FolderOpsService,
  ) {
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
      const stat = await fs.promises.stat(hotelDir).catch(() => null);
      if (!stat) continue;
      const subEntries = await fs.promises
        .readdir(hotelDir, { withFileTypes: true })
        .catch(() => [] as fs.Dirent[]);

      let tabCount = 0;
      let imageCount = 0;

      for (const sub of subEntries) {
        if (sub.name.startsWith('.') || sub.name === '_Duplicates_Backup') {
          continue;
        }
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
    const imagePaths = allFilePaths.filter((fullPath) =>
      this.imageExtensions.has(path.extname(fullPath).toLowerCase()),
    );

    const files = await runWithConcurrencyPool(
      imagePaths,
      8,
      async (fullPath): Promise<HotelImageFileItem> => {
        const relFromHotel = path
          .relative(hotelDir, fullPath)
          .split(path.sep)
          .join('/');
        const parts = relFromHotel.split('/');
        const fileName = parts[parts.length - 1];
        const subFolder =
          parts.length > 1 ? parts[parts.length - 2] : hotelFolder;
        const stat = await fs.promises.stat(fullPath).catch(() => null);

        const encodedSegments = [hotelFolder, ...parts]
          .map((seg) => encodeURIComponent(seg))
          .join('/');

        return {
          relativePath: `${hotelFolder}/${relFromHotel}`,
          subFolder,
          fileName,
          sizeBytes: stat?.size || 0,
          localUrl: `/downloads/${encodedSegments}`,
        };
      },
    );

    return {
      hotelFolder,
      outputPath: hotelDir,
      files,
    };
  }

  async listLocalFolderFiles(folderPath: string): Promise<{
    rootFolderName: string;
    localFolderPath: string;
    isInsideDownloads: boolean;
    hotelFolder?: string;
    files: HotelImageFileItem[];
  }> {
    const resolvedDir = this.resolveArbitraryFolderDir(folderPath);
    const rootFolderName = path.basename(resolvedDir);
    const isInsideDownloads = this.isDirectlyInsideDownloads(resolvedDir);
    const allFilePaths = await this.walkFiles(resolvedDir);
    const imagePaths = allFilePaths.filter((fullPath) =>
      this.imageExtensions.has(path.extname(fullPath).toLowerCase()),
    );

    const files = await runWithConcurrencyPool(
      imagePaths,
      8,
      async (fullPath): Promise<HotelImageFileItem> => {
        const relFromRoot = path
          .relative(resolvedDir, fullPath)
          .split(path.sep)
          .join('/');
        const parts = relFromRoot.split('/');
        const fileName = parts[parts.length - 1];
        const subFolder =
          parts.length > 1 ? parts[parts.length - 2] : rootFolderName;
        const stat = await fs.promises.stat(fullPath).catch(() => null);

        const localUrl = isInsideDownloads
          ? `/downloads/${[rootFolderName, ...parts]
              .map((seg) => encodeURIComponent(seg))
              .join('/')}`
          : `/api/image-tools/local-preview?filePath=${encodeURIComponent(fullPath)}`;

        return {
          relativePath: `${rootFolderName}/${relFromRoot}`,
          subFolder,
          fileName,
          sizeBytes: stat?.size || 0,
          localUrl,
        };
      },
    );

    return {
      rootFolderName,
      localFolderPath: resolvedDir,
      isInsideDownloads,
      hotelFolder: isInsideDownloads ? rootFolderName : undefined,
      files,
    };
  }

  resolveDownloadsRelativeFile(downloadsUrlPath: string): string {
    const cleanRaw = (downloadsUrlPath || '').trim().split('?')[0];
    if (!cleanRaw) {
      throw new BadRequestException('Thiếu đường dẫn URL ảnh.');
    }
    const withoutPrefix = cleanRaw.replace(/^\/?downloads\//i, '');
    const segments = withoutPrefix
      .split('/')
      .filter(Boolean)
      .map((seg) => {
        try {
          return decodeURIComponent(seg);
        } catch {
          return seg;
        }
      });
    if (segments.length === 0 || segments.some((s) => s === '..' || s.includes('..'))) {
      throw new BadRequestException('Đường dẫn ảnh tải xuống không hợp lệ.');
    }
    const resolved = path.resolve(this.downloadsRoot, ...segments);
    const rootWithSep = this.downloadsRoot + path.sep;
    const insideRoot =
      process.platform === 'win32'
        ? resolved.toLowerCase().startsWith(rootWithSep.toLowerCase())
        : resolved.startsWith(rootWithSep);
    if (!insideRoot) {
      throw new BadRequestException('Đường dẫn ảnh vượt ngoài thư mục downloads.');
    }
    let st: fs.Stats | null = null;
    try {
      st = fs.statSync(resolved);
    } catch {
      st = null;
    }
    if (!st || !st.isFile()) {
      throw new NotFoundException(`Không tìm thấy file ảnh: ${cleanRaw}`);
    }
    const ext = path.extname(resolved).toLowerCase();
    if (!this.imageExtensions.has(ext)) {
      throw new BadRequestException('Chỉ hỗ trợ xem trước tệp hình ảnh.');
    }
    return resolved;
  }

  resolveLocalPreviewFile(filePath: string): string {
    const raw = (filePath || '').trim();
    let decoded = raw;
    if (/%[0-9A-Fa-f]{2}/.test(raw)) {
      try {
        decoded = decodeURIComponent(raw);
      } catch {
        decoded = raw;
      }
    }
    if (!decoded || !path.isAbsolute(decoded)) {
      throw new BadRequestException('Đường dẫn file ảnh không hợp lệ.');
    }
    const resolved = path.resolve(decoded);
    let stat: fs.Stats;
    try {
      stat = fs.statSync(resolved);
    } catch {
      throw new NotFoundException(`Không tìm thấy file ảnh: ${decoded}`);
    }
    if (!stat.isFile()) {
      throw new BadRequestException('Đường dẫn không phải là tệp tin.');
    }
    const ext = path.extname(resolved).toLowerCase();
    if (!this.imageExtensions.has(ext)) {
      throw new BadRequestException('Chỉ hỗ trợ xem trước tệp hình ảnh.');
    }
    return resolved;
  }

  async applyRenameLocal(
    hotelFolderOrReq: string | ApplyRenameLocalRequest,
    legacyOperations?: RenameOperationDto[],
  ): Promise<ApplyRenameLocalResult> {
    const req: ApplyRenameLocalRequest =
      typeof hotelFolderOrReq === 'string'
        ? {
            hotelFolder: hotelFolderOrReq,
            operations: legacyOperations || [],
          }
        : hotelFolderOrReq;

    const baseDir = req.localFolderPath
      ? this.resolveArbitraryFolderDir(req.localFolderPath)
      : this.resolveHotelDir(req.hotelFolder || '');

    if (this.folderOps) {
      const res = await this.folderOps.renameBatchInPlace(
        baseDir,
        req.operations,
        {
          newRootFolderName: req.newRootFolderName,
          cleanupEmptyDirs: req.cleanupEmptyDirs,
          toolName: 'Dịch & Đổi tên _ai.jpg',
        },
      );
      return {
        renamedCount: res.processedCount,
        skippedCount: res.skippedCount,
        removedEmptyDirs: res.removedEmptyDirs,
        outputPath: res.rootFolderPath,
        newRootFolderName: res.newRootFolderName,
        isInsideDownloads: this.isDirectlyInsideDownloads(res.rootFolderPath),
        snapshotId: res.snapshotId,
      };
    }

    const operations = req.operations;
    if (!Array.isArray(operations) || operations.length === 0) {
      throw new BadRequestException('Danh sách thao tác đổi tên trống.');
    }

    const oldRootName = path.basename(baseDir);
    const safeNewRoot = req.newRootFolderName
      ? this.sanitizeFolderBaseName(req.newRootFolderName)
      : '';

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
      const oldRel = this.stripRootPrefixes(op.oldRelativePath, [oldRootName]);
      const newRel = this.stripRootPrefixes(
        op.newRelativePath,
        safeNewRoot ? [safeNewRoot, oldRootName] : [oldRootName],
      );

      const oldPath = this.resolveInside(baseDir, oldRel);
      const newPath = this.resolveInside(baseDir, newRel);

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

    // Pha 1: đổi toàn bộ sang tên tạm theo từng lô 50 ảnh để tránh nghẽn I/O
    const renameConcurrency = this.overnightMode?.isOvernightEnabled() ? 1 : 6;
    const movedToTemp: Array<{
      tmpPath: string;
      newPath: string;
      oldPath: string;
    }> = [];
    try {
      await runInBatches(validOps, 50, renameConcurrency, async (item) => {
        await fs.promises.rename(item.oldPath, item.tmpPath);
        movedToTemp.push(item);
      });

      // Pha 2: đổi từ tên tạm sang tên đích
      await runInBatches(movedToTemp, 50, renameConcurrency, async (item) => {
        await fs.promises.mkdir(path.dirname(item.newPath), {
          recursive: true,
        });
        await fs.promises.rename(item.tmpPath, item.newPath);
      });
    } catch (err) {
      // Khôi phục tên cũ nếu có lỗi giữa chừng
      for (const item of movedToTemp) {
        if (fs.existsSync(item.tmpPath) && !fs.existsSync(item.oldPath)) {
          await fs.promises
            .rename(item.tmpPath, item.oldPath)
            .catch(() => undefined);
        }
      }
      throw err;
    }

    let removedEmptyDirs = 0;
    if (req.cleanupEmptyDirs !== false) {
      removedEmptyDirs = await this.removeEmptySubdirs(baseDir);
    }

    // Đổi tên thư mục gốc nếu có yêu cầu và khác tên cũ
    let finalBaseDir = baseDir;
    if (safeNewRoot && safeNewRoot !== oldRootName) {
      const parentDir = path.dirname(baseDir);
      if (safeNewRoot.toLowerCase() === oldRootName.toLowerCase()) {
        const tmpRoot = path.join(
          parentDir,
          `.__tmp_root_${Date.now()}_${oldRootName}`,
        );
        const targetRoot = path.join(parentDir, safeNewRoot);
        await fs.promises.rename(baseDir, tmpRoot);
        await fs.promises.rename(tmpRoot, targetRoot);
        finalBaseDir = targetRoot;
      } else {
        let candidateName = safeNewRoot;
        let targetRoot = path.join(parentDir, candidateName);
        let counter = 2;
        while (fs.existsSync(targetRoot)) {
          candidateName = `${safeNewRoot}_${counter}`;
          targetRoot = path.join(parentDir, candidateName);
          counter += 1;
        }
        await fs.promises.rename(baseDir, targetRoot);
        finalBaseDir = targetRoot;
      }
    }

    const newRootFolderName = path.basename(finalBaseDir);
    this.activityLog?.record({
      step: 'step2',
      toolName: 'Đổi tên _ai.jpg',
      targetName: newRootFolderName,
      inputSummary: `${validOps.length} ảnh`,
      outputDir: finalBaseDir,
      statsText: `Đổi tên ${validOps.length} ảnh (bỏ qua ${skippedCount})`,
      durationSec: 0,
      status: 'success',
    });

    return {
      renamedCount: validOps.length,
      skippedCount,
      removedEmptyDirs,
      outputPath: finalBaseDir,
      newRootFolderName,
      isInsideDownloads: this.isDirectlyInsideDownloads(finalBaseDir),
    };
  }

  private resolveHotelDir(hotelFolder: string): string {
    const clean = (hotelFolder || '').trim();
    if (
      !clean ||
      clean.includes('/') ||
      clean.includes('\\') ||
      clean.includes('..')
    ) {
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

  private resolveArbitraryFolderDir(folderPath: string): string {
    const raw = (folderPath || '').trim().replace(/^["']|["']$/g, '');
    if (!raw || !path.isAbsolute(raw)) {
      throw new BadRequestException(
        'Vui lòng nhập đường dẫn thư mục tuyệt đối hợp lệ (VD: D:\\ThuMucAnh\\...).',
      );
    }
    const resolved = path.resolve(raw);
    if (!fs.existsSync(resolved)) {
      throw new NotFoundException(`Không tìm thấy thư mục: ${resolved}`);
    }
    const stat = fs.statSync(resolved);
    if (!stat.isDirectory()) {
      throw new BadRequestException('Đường dẫn được chọn không phải thư mục.');
    }
    return resolved;
  }

  public resolveTargetDir(hotelFolder?: string, localFolderPath?: string): string {
    return localFolderPath
      ? this.resolveArbitraryFolderDir(localFolderPath)
      : this.resolveHotelDir(hotelFolder || '');
  }

  public isDirectlyInsideDownloads(resolvedDir: string): boolean {
    const parent = path.dirname(path.resolve(resolvedDir));
    const root = path.resolve(this.downloadsRoot);
    return process.platform === 'win32'
      ? parent.toLowerCase() === root.toLowerCase()
      : parent === root;
  }

  public async walkImageFiles(dir: string): Promise<string[]> {
    const all = await this.walkFiles(dir);
    return all.filter((f) =>
      this.imageExtensions.has(path.extname(f).toLowerCase()),
    );
  }

  private sanitizeFolderBaseName(raw: string): string {
    return (raw || '')
      .normalize('NFC')
      .replace(/[<>:"/\\|?*]+/g, '-')
      .replace(/\s+/g, ' ')
      .trim()
      .replace(/^[.\s-]+|[.\s-]+$/g, '');
  }

  private stripRootPrefixes(relPath: string, rootNames: string[]): string {
    const normalized = (relPath || '').replace(/\\/g, '/').replace(/^\/+/, '');
    for (const rootName of rootNames) {
      if (!rootName) continue;
      const prefix = `${rootName}/`;
      if (normalized.startsWith(prefix)) {
        return normalized.slice(prefix.length);
      }
    }
    return normalized;
  }

  public resolveInside(baseDir: string, relPath: string): string {
    if (!relPath || relPath.includes('..')) {
      throw new BadRequestException(`Đường dẫn không hợp lệ: ${relPath}`);
    }
    const resolved = path.resolve(baseDir, relPath);
    if (!resolved.startsWith(baseDir + path.sep)) {
      throw new BadRequestException(
        `Đường dẫn vượt ngoài thư mục cho phép: ${relPath}`,
      );
    }
    return resolved;
  }

  private async removeEmptySubdirs(dir: string, isRoot = true): Promise<number> {
    let removed = 0;
    const entries = await fs.promises
      .readdir(dir, { withFileTypes: true })
      .catch(() => [] as fs.Dirent[]);
    for (const entry of entries) {
      if (
        !entry.isDirectory() ||
        entry.name.startsWith('.') ||
        entry.name === '_Duplicates_Backup'
      ) {
        continue;
      }
      const subPath = path.join(dir, entry.name);
      removed += await this.removeEmptySubdirs(subPath, false);
    }

    if (!isRoot) {
      const remaining = await fs.promises.readdir(dir).catch(() => ['__keep__']);
      if (remaining.length === 0) {
        await fs.promises.rmdir(dir).catch(() => undefined);
        removed += 1;
      }
    }
    return removed;
  }

  private async walkFiles(dir: string): Promise<string[]> {
    const entries = await fs.promises
      .readdir(dir, { withFileTypes: true })
      .catch(() => [] as fs.Dirent[]);
    const results: string[] = [];
    for (const entry of entries) {
      if (entry.name.startsWith('.') || entry.name === '_Duplicates_Backup') {
        continue;
      }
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
