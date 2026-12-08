import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import sharp from 'sharp';
import { ActivityLogService } from '../activity-log/activity-log.service';
import { runInBatches } from '../common/concurrency.util';
import {
  ApplyInPlaceRequestDto,
  ApplyInPlaceResponse,
  FolderInspectResult,
  RenameBatchOperationInput,
  RestructureEntryInput,
  VirtualTreeEntry,
  isSupportedImageExt,
  isSystemJunkName,
} from './folder-ops.types';
import { InPlaceBackupService } from './inplace-backup.service';
import { NativeFolderPickerService } from './native-folder-picker.service';

const LOCK_RETRY_DELAYS_MS = [80, 160, 320, 560, 880, 1200];
const RETRYABLE_WIN_CODES = new Set([
  'EBUSY',
  'EPERM',
  'EACCES',
  'EMFILE',
  'ENFILE',
]);

@Injectable()
export class FolderOpsService {
  private readonly logger = new Logger(FolderOpsService.name);

  constructor(
    private readonly backupService: InPlaceBackupService,
    private readonly pickerService: NativeFolderPickerService,
    @Optional() private readonly activityLog?: ActivityLogService,
  ) {}

  async withWindowsFileLockRetry<T>(
    fn: () => Promise<T>,
    label = 'thao tác tệp',
  ): Promise<T> {
    let lastErr: unknown;
    for (let attempt = 0; attempt <= LOCK_RETRY_DELAYS_MS.length; attempt++) {
      try {
        return await fn();
      } catch (err) {
        lastErr = err;
        const code = (err as { code?: string })?.code || '';
        if (
          !RETRYABLE_WIN_CODES.has(code) ||
          attempt === LOCK_RETRY_DELAYS_MS.length
        ) {
          throw err;
        }
        const delayMs = LOCK_RETRY_DELAYS_MS[attempt];
        this.logger.warn(
          `OneDrive/Windows đang giữ khóa (${code}) khi ${label}, thử lại sau ${delayMs}ms...`,
        );
        await new Promise((r) => setTimeout(r, delayMs));
      }
    }
    throw lastErr;
  }

  resolveExistingDir(folderPath: string): string {
    const raw = (folderPath || '').trim().replace(/^["']|["']$/g, '');
    if (!raw || !path.isAbsolute(raw)) {
      throw new BadRequestException(
        'Vui lòng chọn hoặc nhập đường dẫn thư mục gốc tuyệt đối hợp lệ.',
      );
    }
    const resolved = path.resolve(raw);
    if (!fs.existsSync(resolved)) {
      throw new NotFoundException(`Không tìm thấy thư mục: ${resolved}`);
    }
    const stat = fs.statSync(resolved);
    if (!stat.isDirectory()) {
      throw new BadRequestException(`Đường dẫn không phải thư mục: ${resolved}`);
    }
    return resolved;
  }

  resolveInside(baseDir: string, relPath: string): string {
    const cleanRel = (relPath || '')
      .replace(/\\/g, '/')
      .replace(/^\/+/, '');
    if (!cleanRel || cleanRel.split('/').some((seg) => seg === '..')) {
      throw new BadRequestException(`Đường dẫn tương đối không hợp lệ: ${relPath}`);
    }
    const resolved = path.resolve(baseDir, ...cleanRel.split('/'));
    const baseWithSep = baseDir.endsWith(path.sep) ? baseDir : baseDir + path.sep;
    const isInside =
      process.platform === 'win32'
        ? resolved.toLowerCase().startsWith(baseWithSep.toLowerCase())
        : resolved.startsWith(baseWithSep);
    if (!isInside) {
      throw new BadRequestException(
        `Đường dẫn vượt ngoài thư mục gốc cho phép: ${relPath}`,
      );
    }
    return resolved;
  }

  stripRootPrefixes(relPath: string, rootNames: string[]): string {
    const normalized = (relPath || '').replace(/\\/g, '/').replace(/^\/+/, '');
    for (const rootName of rootNames) {
      if (!rootName) continue;
      const prefix = `${rootName}/`;
      if (
        process.platform === 'win32'
          ? normalized.toLowerCase().startsWith(prefix.toLowerCase())
          : normalized.startsWith(prefix)
      ) {
        return normalized.slice(prefix.length);
      }
    }
    return normalized;
  }

  async readBufferForSharp(filePath: string): Promise<Buffer> {
    return this.withWindowsFileLockRetry(
      () => fs.promises.readFile(filePath),
      `đọc ảnh ${path.basename(filePath)}`,
    );
  }

  async writeFileAtomic(targetPath: string, data: Buffer): Promise<void> {
    if (!data || data.length === 0) {
      throw new BadRequestException('Dữ liệu tệp ghi ra trống.');
    }
    const dir = path.dirname(targetPath);
    await fs.promises.mkdir(dir, { recursive: true });
    const tmpName = `.hotels_tmp_${Date.now()}_${crypto.randomBytes(3).toString('hex')}${path.extname(targetPath) || '.tmp'}`;
    const tmpPath = path.join(dir, tmpName);

    try {
      await this.withWindowsFileLockRetry(
        () => fs.promises.writeFile(tmpPath, data),
        `ghi tệp tạm ${tmpName}`,
      );
      const st = await fs.promises.stat(tmpPath).catch(() => null);
      if (!st || st.size <= 0) {
        throw new Error(`Tệp tạm sau khi ghi có kích thước 0 byte: ${tmpName}`);
      }
      if (fs.existsSync(targetPath)) {
        await this.withWindowsFileLockRetry(
          () => fs.promises.unlink(targetPath),
          `xóa tệp đích cũ ${path.basename(targetPath)}`,
        );
      }
      await this.withWindowsFileLockRetry(
        () => fs.promises.rename(tmpPath, targetPath),
        `tráo tệp đích ${path.basename(targetPath)}`,
      );
    } catch (err) {
      if (fs.existsSync(tmpPath)) {
        await fs.promises.unlink(tmpPath).catch(() => undefined);
      }
      throw err;
    }
  }

  async convertBufferToValidatedJpg(
    inputBuffer: Buffer,
    quality = 92,
  ): Promise<{ buffer: Buffer; width: number; height: number }> {
    if (!inputBuffer || inputBuffer.length === 0) {
      throw new BadRequestException('Dữ liệu ảnh đầu vào trống.');
    }
    const safeQ = Math.min(100, Math.max(10, Math.round(quality || 92)));
    const { data, info } = await sharp(inputBuffer, { failOn: 'none' })
      .rotate()
      .toColorspace('srgb')
      .flatten({ background: '#ffffff' })
      .removeAlpha()
      .jpeg({ quality: safeQ, mozjpeg: true })
      .toBuffer({ resolveWithObject: true });

    if (!data || data.length === 0 || !info.width || !info.height) {
      throw new Error('Ảnh .JPG sau chuyển đổi không hợp lệ.');
    }
    return { buffer: data, width: info.width, height: info.height };
  }

  async removeEmptySubdirs(
    dir: string,
    isRoot = true,
    skipDirNames: Set<string> = new Set(),
  ): Promise<number> {
    if (!fs.existsSync(dir)) return 0;
    let removed = 0;
    const entries = await fs.promises
      .readdir(dir, { withFileTypes: true })
      .catch(() => [] as fs.Dirent[]);

    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      if (skipDirNames.has(entry.name) || entry.name.startsWith('.__tmp_')) {
        continue;
      }
      if (isSystemJunkName(entry.name)) continue;
      const subPath = path.join(dir, entry.name);
      removed += await this.removeEmptySubdirs(subPath, false, skipDirNames);
    }

    if (!isRoot) {
      const remaining = await fs.promises
        .readdir(dir, { withFileTypes: true })
        .catch(() => [] as fs.Dirent[]);
      const hasRealEntries = remaining.some(
        (ent) => ent.isDirectory() || (ent.isFile() && !isSystemJunkName(ent.name)),
      );
      if (!hasRealEntries) {
        for (const junk of remaining) {
          if (junk.isFile() && isSystemJunkName(junk.name)) {
            await this.withWindowsFileLockRetry(
              () => fs.promises.unlink(path.join(dir, junk.name)),
              `xóa tệp hệ thống ${junk.name}`,
            ).catch(() => undefined);
          }
        }
        await this.withWindowsFileLockRetry(
          () => fs.promises.rmdir(dir),
          `xóa thư mục rỗng ${path.basename(dir)}`,
        ).catch(() => undefined);
        if (!fs.existsSync(dir)) {
          removed += 1;
        }
      }
    }

    return removed;
  }

  private async walkAllFiles(rootDir: string): Promise<string[]> {
    const out: string[] = [];
    const visit = async (dir: string) => {
      const entries = await fs.promises
        .readdir(dir, { withFileTypes: true })
        .catch(() => [] as fs.Dirent[]);
      entries.sort((a, b) => a.name.localeCompare(b.name));
      for (const entry of entries) {
        if (isSystemJunkName(entry.name)) continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          await visit(full);
        } else if (entry.isFile()) {
          out.push(full);
        }
      }
    };
    await visit(rootDir);
    return out;
  }

  async inspectFolder(folderPath: string): Promise<FolderInspectResult> {
    const resolved = this.resolveExistingDir(folderPath);
    return this.pickerService.inspectDirectory(resolved);
  }

  async buildConvertedToJpgVirtualEntries(
    rootFolderPath: string,
    options?: {
      quality?: number;
      keepExistingJpg?: boolean;
      keepNonImageFiles?: boolean;
      zipInnerPrefix?: string;
    },
  ): Promise<VirtualTreeEntry[]> {
    const resolvedRoot = this.resolveExistingDir(rootFolderPath);
    const rootName = options?.zipInnerPrefix ?? path.basename(resolvedRoot);
    const quality = options?.quality ?? 92;
    const keepExistingJpg = options?.keepExistingJpg ?? true;
    const keepNonImageFiles = options?.keepNonImageFiles ?? false;

    const allFiles = await this.walkAllFiles(resolvedRoot);
    const entries: VirtualTreeEntry[] = [];

    for (const absPath of allFiles) {
      const rel = path
        .relative(resolvedRoot, absPath)
        .split(path.sep)
        .join('/');
      const rawExt = path.extname(absPath);
      const lowerExt = rawExt.toLowerCase();

      if (lowerExt === '.jpg') {
        if (!keepExistingJpg) continue;
        entries.push({
          archiveRelativePath: rootName ? `${rootName}/${rel}` : rel,
          sourcePath: absPath,
          transform: 'none',
        });
      } else if (isSupportedImageExt(lowerExt)) {
        const relNoExt = rawExt ? rel.slice(0, -rawExt.length) : rel;
        const targetRel = `${relNoExt}.jpg`;
        entries.push({
          archiveRelativePath: rootName ? `${rootName}/${targetRel}` : targetRel,
          sourcePath: absPath,
          transform: 'to_jpg',
          quality,
        });
      } else if (keepNonImageFiles) {
        entries.push({
          archiveRelativePath: rootName ? `${rootName}/${rel}` : rel,
          sourcePath: absPath,
          transform: 'none',
        });
      }
    }

    return entries;
  }

  async convertFolderToJpgInPlace(
    rootFolderPath: string,
    options?: {
      quality?: number;
      keepNonImageFiles?: boolean;
      toolName?: string;
    },
  ): Promise<ApplyInPlaceResponse> {
    const resolvedRoot = this.resolveExistingDir(rootFolderPath);
    const quality = Math.min(100, Math.max(10, Math.round(options?.quality ?? 92)));
    const keepNonImageFiles = options?.keepNonImageFiles ?? true;

    const snapshot = await this.backupService.createSnapshot(
      resolvedRoot,
      options?.toolName || 'Chuyển đổi .JPG trực tiếp',
    );

    let convertedCount = 0;
    let skippedCount = 0;
    let deletedCount = 0;

    try {
      const allFiles = await this.walkAllFiles(resolvedRoot);

      for (const srcPath of allFiles) {
        if (!fs.existsSync(srcPath)) continue;
        const rawExt = path.extname(srcPath);
        const lowerExt = rawExt.toLowerCase();

        if (rawExt === '.jpg') {
          skippedCount += 1;
          continue;
        }

        if (lowerExt === '.jpg' && rawExt !== '.jpg') {
          // Trường hợp đuôi .JPG viết hoa trên Windows: đổi 2 pha sang .jpg
          const dir = path.dirname(srcPath);
          const stem = path.basename(srcPath, rawExt);
          const tmpPath = path.join(dir, `.__tmp_case_${Date.now()}_${stem}.jpg`);
          const targetPath = path.join(dir, `${stem}.jpg`);
          await this.withWindowsFileLockRetry(
            () => fs.promises.rename(srcPath, tmpPath),
            `đổi tên tạm ${path.basename(srcPath)}`,
          );
          await this.withWindowsFileLockRetry(
            () => fs.promises.rename(tmpPath, targetPath),
            `chuẩn hóa đuôi .jpg cho ${stem}`,
          );
          convertedCount += 1;
          continue;
        }

        if (isSupportedImageExt(lowerExt)) {
          const dir = path.dirname(srcPath);
          const stem = rawExt
            ? path.basename(srcPath).slice(0, -rawExt.length)
            : path.basename(srcPath);
          let targetPath = path.join(dir, `${stem}.jpg`);

          if (
            fs.existsSync(targetPath) &&
            path.resolve(targetPath).toLowerCase() !== path.resolve(srcPath).toLowerCase()
          ) {
            let idx = 2;
            targetPath = path.join(dir, `${stem}_converted.jpg`);
            while (fs.existsSync(targetPath)) {
              targetPath = path.join(dir, `${stem}_converted_${idx++}.jpg`);
            }
          }

          const inputBuf = await this.readBufferForSharp(srcPath);
          const validated = await this.convertBufferToValidatedJpg(
            inputBuf,
            quality,
          );
          await this.writeFileAtomic(targetPath, validated.buffer);

          const targetStat = await fs.promises.stat(targetPath).catch(() => null);
          if (!targetStat || targetStat.size <= 0) {
            throw new Error(`Không xác minh được tệp .jpg mới: ${targetPath}`);
          }

          if (path.resolve(targetPath).toLowerCase() !== path.resolve(srcPath).toLowerCase()) {
            await this.withWindowsFileLockRetry(
              () => fs.promises.unlink(srcPath),
              `xóa tệp gốc cũ ${path.basename(srcPath)}`,
            );
            deletedCount += 1;
          }
          convertedCount += 1;
        } else if (!keepNonImageFiles) {
          await this.withWindowsFileLockRetry(
            () => fs.promises.unlink(srcPath),
            `xóa tệp không phải ảnh ${path.basename(srcPath)}`,
          );
          deletedCount += 1;
        } else {
          skippedCount += 1;
        }
      }

      const removedEmptyDirs = await this.removeEmptySubdirs(resolvedRoot);

      this.activityLog?.record({
        step: 'step2',
        toolName: 'Chuyển .JPG trực tiếp thư mục gốc',
        targetName: path.basename(resolvedRoot),
        inputSummary: `Quality ${quality}%`,
        outputDir: resolvedRoot,
        statsText: `Đã chuyển ${convertedCount} ảnh sang .JPG, giữ nguyên ${skippedCount} ảnh, snapshot ${snapshot.snapshotId}`,
        durationSec: 0,
        status: 'success',
      });

      return {
        ok: true,
        action: 'convert_to_jpg',
        rootFolderPath: resolvedRoot,
        snapshotId: snapshot.snapshotId,
        processedCount: convertedCount,
        deletedCount,
        skippedCount,
        removedEmptyDirs,
        message: `Đã chuẩn hóa ${convertedCount} ảnh sang .JPG trực tiếp trong thư mục gốc (${skippedCount} ảnh đã đạt chuẩn).`,
      };
    } catch (err) {
      await this.backupService
        .rollbackSnapshot(snapshot.snapshotId)
        .catch(() => undefined);
      throw err;
    }
  }

  async deleteFilesInPlace(
    rootFolderPath: string,
    relativePaths: string[],
    options?: {
      renumberAiFiles?: boolean;
      cleanupEmptyDirs?: boolean;
      toolName?: string;
    },
  ): Promise<ApplyInPlaceResponse> {
    const resolvedRoot = this.resolveExistingDir(rootFolderPath);
    const rootName = path.basename(resolvedRoot);
    const list = Array.isArray(relativePaths)
      ? Array.from(new Set(relativePaths.filter(Boolean)))
      : [];

    if (list.length === 0 && !options?.renumberAiFiles) {
      throw new BadRequestException('Danh sách tệp cần xóa đang trống.');
    }

    const snapshot = await this.backupService.createSnapshot(
      resolvedRoot,
      options?.toolName || 'Xóa tệp trực tiếp thư mục gốc',
    );

    let deletedCount = 0;
    let skippedCount = 0;
    let freedBytes = 0;

    try {
      for (const rawRel of list) {
        const stripped = this.stripRootPrefixes(rawRel, [rootName]);
        const targetAbs = this.resolveInside(resolvedRoot, stripped);
        if (!fs.existsSync(targetAbs)) {
          skippedCount += 1;
          continue;
        }
        const st = await fs.promises.stat(targetAbs).catch(() => null);
        if (!st || !st.isFile()) {
          skippedCount += 1;
          continue;
        }
        await this.withWindowsFileLockRetry(
          () => fs.promises.unlink(targetAbs),
          `xóa tệp ${stripped}`,
        );
        deletedCount += 1;
        freedBytes += st.size;
      }

      let renumberedCount = 0;
      if (options?.renumberAiFiles) {
        renumberedCount = await this.renumberRemainingAiFiles(resolvedRoot);
      }

      const removedEmptyDirs =
        options?.cleanupEmptyDirs !== false
          ? await this.removeEmptySubdirs(resolvedRoot)
          : 0;

      return {
        ok: true,
        action: 'delete_files',
        rootFolderPath: resolvedRoot,
        snapshotId: snapshot.snapshotId,
        processedCount: deletedCount + renumberedCount,
        deletedCount,
        skippedCount,
        removedEmptyDirs,
        message: `Đã xóa ${deletedCount} tệp trùng trực tiếp trong thư mục gốc${renumberedCount > 0 ? ` và đánh số lại ${renumberedCount} tệp` : ''}.`,
        details: {
          freedBytes,
          renumberedCount,
        },
      };
    } catch (err) {
      await this.backupService
        .rollbackSnapshot(snapshot.snapshotId)
        .catch(() => undefined);
      throw err;
    }
  }

  private async renumberRemainingAiFiles(baseDir: string): Promise<number> {
    const dirs: string[] = [baseDir];
    const collect = async (dir: string) => {
      const entries = await fs.promises
        .readdir(dir, { withFileTypes: true })
        .catch(() => [] as fs.Dirent[]);
      for (const entry of entries) {
        if (!entry.isDirectory() || isSystemJunkName(entry.name)) continue;
        const sub = path.join(dir, entry.name);
        dirs.push(sub);
        await collect(sub);
      }
    };
    await collect(baseDir);

    let totalRenamed = 0;
    const stamp = Date.now();

    for (const dir of dirs) {
      const entries = await fs.promises
        .readdir(dir, { withFileTypes: true })
        .catch(() => [] as fs.Dirent[]);
      const groups = new Map<
        string,
        {
          prefix: string;
          suffix: string;
          padWidth: number;
          items: Array<{ fileName: string; num: number }>;
        }
      >();

      for (const entry of entries) {
        if (!entry.isFile() || isSystemJunkName(entry.name)) continue;
        const match = entry.name.match(/^(.*?)(\d+)(_ai\.jpe?g)$/i);
        if (!match) continue;
        const [, prefix, numStr, suffix] = match;
        const groupKey = `${prefix.toLowerCase()}::${suffix.toLowerCase()}`;
        const existing = groups.get(groupKey) || {
          prefix,
          suffix,
          padWidth: 1,
          items: [],
        };
        if (numStr.length > 1 && numStr.startsWith('0')) {
          existing.padWidth = Math.max(existing.padWidth, numStr.length);
        }
        existing.items.push({ fileName: entry.name, num: Number(numStr) });
        groups.set(groupKey, existing);
      }

      const ops: Array<{ oldPath: string; tmpPath: string; newPath: string }> =
        [];
      let opIdx = 0;

      for (const group of groups.values()) {
        group.items.sort((a, b) => a.num - b.num);
        group.items.forEach((item, idx) => {
          const nextNum = idx + 1;
          const nextNumStr =
            group.padWidth > 1
              ? String(nextNum).padStart(group.padWidth, '0')
              : String(nextNum);
          const nextName = `${group.prefix}${nextNumStr}${group.suffix}`;
          if (nextName !== item.fileName) {
            ops.push({
              oldPath: path.join(dir, item.fileName),
              tmpPath: path.join(
                dir,
                `.__tmp_renum_${stamp}_${opIdx++}_${item.fileName}`,
              ),
              newPath: path.join(dir, nextName),
            });
          }
        });
      }

      if (ops.length === 0) continue;

      for (const op of ops) {
        await this.withWindowsFileLockRetry(
          () => fs.promises.rename(op.oldPath, op.tmpPath),
          `đổi tên tạm ${path.basename(op.oldPath)}`,
        );
      }
      for (const op of ops) {
        await this.withWindowsFileLockRetry(
          () => fs.promises.rename(op.tmpPath, op.newPath),
          `đánh số lại ${path.basename(op.newPath)}`,
        );
      }
      totalRenamed += ops.length;
    }

    return totalRenamed;
  }

  async restructureTreeInPlace(
    rootFolderPath: string,
    entries: RestructureEntryInput[],
    options?: {
      deleteUnlistedFiles?: boolean;
      toolName?: string;
    },
  ): Promise<ApplyInPlaceResponse> {
    const resolvedRoot = this.resolveExistingDir(rootFolderPath);
    if (!Array.isArray(entries) || entries.length === 0) {
      throw new BadRequestException(
        'Danh sách tệp mục tiêu để tái cấu trúc thư mục gốc đang trống.',
      );
    }

    const rootName = path.basename(resolvedRoot);
    const snapshot = await this.backupService.createSnapshot(
      resolvedRoot,
      options?.toolName || 'Phân loại & tái cấu trúc trực tiếp',
    );

    const stagingDirName = `.__tmp_stage_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
    const stagingDir = path.join(resolvedRoot, stagingDirName);

    try {
      await fs.promises.mkdir(stagingDir, { recursive: true });

      const seenTargets = new Set<string>();
      const usedSourcePaths = new Set<string>();
      const stagedItems: Array<{ stagedPath: string; targetAbs: string }> = [];
      let skippedCount = 0;

      for (let i = 0; i < entries.length; i++) {
        const entry = entries[i];
        let srcAbs = '';
        if (entry.sourceAbsolutePath) {
          srcAbs = path.resolve(entry.sourceAbsolutePath);
        } else if (entry.sourceRelativePath) {
          const strippedSrc = this.stripRootPrefixes(entry.sourceRelativePath, [
            rootName,
          ]);
          srcAbs = this.resolveInside(resolvedRoot, strippedSrc);
        }

        if (!srcAbs || !fs.existsSync(srcAbs)) {
          skippedCount += 1;
          continue;
        }

        const strippedTarget = this.stripRootPrefixes(entry.targetRelativePath, [
          rootName,
        ]);
        let targetAbs = this.resolveInside(resolvedRoot, strippedTarget);
        if (seenTargets.has(targetAbs.toLowerCase())) {
          const ext = path.extname(targetAbs);
          const stem = targetAbs.slice(0, -ext.length);
          let idx = 2;
          while (seenTargets.has(`${stem}_${idx}${ext}`.toLowerCase())) {
            idx += 1;
          }
          targetAbs = `${stem}_${idx}${ext}`;
        }
        seenTargets.add(targetAbs.toLowerCase());

        const stagedName = `item_${i}_${crypto.randomBytes(2).toString('hex')}${path.extname(srcAbs)}`;
        const stagedPath = path.join(stagingDir, stagedName);

        const srcLower = srcAbs.toLowerCase();
        if (!usedSourcePaths.has(srcLower)) {
          usedSourcePaths.add(srcLower);
          try {
            await this.withWindowsFileLockRetry(
              () => fs.promises.rename(srcAbs, stagedPath),
              `đưa vào vùng đệm ${path.basename(srcAbs)}`,
            );
          } catch (err) {
            const code = (err as { code?: string })?.code || '';
            if (code === 'EXDEV') {
              await this.withWindowsFileLockRetry(
                () => fs.promises.copyFile(srcAbs, stagedPath),
                `sao chép vào vùng đệm ${path.basename(srcAbs)}`,
              );
              await this.withWindowsFileLockRetry(
                () => fs.promises.unlink(srcAbs),
                `xóa bản nguồn ${path.basename(srcAbs)}`,
              );
            } else {
              throw err;
            }
          }
        } else {
          await this.withWindowsFileLockRetry(
            () => fs.promises.copyFile(srcAbs, stagedPath),
            `sao chép bản phụ ${path.basename(srcAbs)}`,
          );
        }

        stagedItems.push({ stagedPath, targetAbs });
      }

      if (stagedItems.length === 0) {
        throw new BadRequestException(
          'Không có tệp nguồn hợp lệ nào để tái cấu trúc thư mục gốc.',
        );
      }

      // Pha 1.5: Xóa các tệp rác/tệp không giữ lại và thư mục con rỗng cũ
      let deletedCount = 0;
      if (options?.deleteUnlistedFiles !== false) {
        const leftoverFiles = await this.walkAllFilesExcluding(
          resolvedRoot,
          stagingDirName,
        );
        for (const leftover of leftoverFiles) {
          await this.withWindowsFileLockRetry(
            () => fs.promises.unlink(leftover),
            `xóa ảnh bị loại bỏ ${path.basename(leftover)}`,
          );
          deletedCount += 1;
        }
      }

      const removedEmptyDirs = await this.removeEmptySubdirs(
        resolvedRoot,
        true,
        new Set([stagingDirName]),
      );

      // Pha 2: Đưa toàn bộ tệp sạch từ staging về đúng đường dẫn mới trong thư mục gốc
      for (const item of stagedItems) {
        await fs.promises.mkdir(path.dirname(item.targetAbs), {
          recursive: true,
        });
        if (fs.existsSync(item.targetAbs)) {
          await this.withWindowsFileLockRetry(
            () => fs.promises.unlink(item.targetAbs),
            `xóa tệp đè ${path.basename(item.targetAbs)}`,
          );
        }
        await this.withWindowsFileLockRetry(
          () => fs.promises.rename(item.stagedPath, item.targetAbs),
          `đặt tệp vào đích ${path.basename(item.targetAbs)}`,
        );
      }

      await this.withWindowsFileLockRetry(
        () => fs.promises.rm(stagingDir, { recursive: true, force: true }),
        'dọn thư mục đệm tạm',
      );

      return {
        ok: true,
        action: 'restructure_tree',
        rootFolderPath: resolvedRoot,
        snapshotId: snapshot.snapshotId,
        processedCount: stagedItems.length,
        deletedCount,
        skippedCount,
        removedEmptyDirs,
        message: `Đã phân loại & tái cấu trúc ${stagedItems.length} ảnh ngay trong thư mục gốc (đã xóa ${deletedCount} tệp loại bỏ, dọn ${removedEmptyDirs} thư mục rỗng).`,
      };
    } catch (err) {
      await fs.promises
        .rm(stagingDir, { recursive: true, force: true })
        .catch(() => undefined);
      await this.backupService
        .rollbackSnapshot(snapshot.snapshotId)
        .catch(() => undefined);
      throw err;
    }
  }

  private async walkAllFilesExcluding(
    rootDir: string,
    excludeDirName: string,
  ): Promise<string[]> {
    const out: string[] = [];
    const visit = async (dir: string) => {
      const entries = await fs.promises
        .readdir(dir, { withFileTypes: true })
        .catch(() => [] as fs.Dirent[]);
      for (const entry of entries) {
        if (entry.name === excludeDirName || isSystemJunkName(entry.name)) {
          continue;
        }
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          await visit(full);
        } else if (entry.isFile()) {
          out.push(full);
        }
      }
    };
    await visit(rootDir);
    return out;
  }

  async renameBatchInPlace(
    rootFolderPath: string,
    operations: RenameBatchOperationInput[],
    options?: {
      newRootFolderName?: string;
      cleanupEmptyDirs?: boolean;
      toolName?: string;
    },
  ): Promise<ApplyInPlaceResponse & { newRootFolderName: string }> {
    const baseDir = this.resolveExistingDir(rootFolderPath);
    if (!Array.isArray(operations) || operations.length === 0) {
      throw new BadRequestException('Danh sách thao tác đổi tên trống.');
    }

    const oldRootName = path.basename(baseDir);
    const safeNewRoot = options?.newRootFolderName
      ? this.sanitizeFolderBaseName(options.newRootFolderName)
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
        throw new NotFoundException(`Không tìm thấy tệp nguồn: ${oldRel}`);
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

      const tmpName = `.__tmp_ren_${stamp}_${i}_${crypto.randomBytes(2).toString('hex')}${path.extname(oldPath)}`;
      const tmpPath = path.join(baseDir, tmpName);
      validOps.push({ oldPath, newPath, tmpPath });
    }

    const snapshot = await this.backupService.createSnapshot(
      baseDir,
      options?.toolName || 'Dịch & Đổi tên trực tiếp thư mục gốc',
    );

    try {
      // Pha 1: Đưa toàn bộ file cần đổi tên ra tệp tạm ở gốc để giải phóng thư mục con cũ (kể cả đổi hoa-thường trên Windows)
      await runInBatches(validOps, 50, 4, async (item) => {
        await this.withWindowsFileLockRetry(
          () => fs.promises.rename(item.oldPath, item.tmpPath),
          `đổi tên tạm ${path.basename(item.oldPath)}`,
        );
      });

      // Dọn thư mục rỗng trung gian trước Pha 2 để tránh đụng tên thư mục chỉ khác hoa-thường
      let removedEmptyDirs = await this.removeEmptySubdirs(baseDir);

      // Pha 2: Đưa từ tệp tạm vào đúng đường dẫn đích
      await runInBatches(validOps, 50, 4, async (item) => {
        await fs.promises.mkdir(path.dirname(item.newPath), {
          recursive: true,
        });
        await this.withWindowsFileLockRetry(
          () => fs.promises.rename(item.tmpPath, item.newPath),
          `đổi tên đích ${path.basename(item.newPath)}`,
        );
      });

      if (options?.cleanupEmptyDirs !== false) {
        removedEmptyDirs += await this.removeEmptySubdirs(baseDir);
      }

      let finalBaseDir = baseDir;
      if (safeNewRoot && safeNewRoot !== oldRootName) {
        const parentDir = path.dirname(baseDir);
        if (safeNewRoot.toLowerCase() === oldRootName.toLowerCase()) {
          const tmpRoot = path.join(
            parentDir,
            `.__tmp_root_${Date.now()}_${oldRootName}`,
          );
          const targetRoot = path.join(parentDir, safeNewRoot);
          await this.withWindowsFileLockRetry(
            () => fs.promises.rename(baseDir, tmpRoot),
            'đổi tên tạm thư mục gốc',
          );
          await this.withWindowsFileLockRetry(
            () => fs.promises.rename(tmpRoot, targetRoot),
            'đổi tên đích thư mục gốc',
          );
          finalBaseDir = targetRoot;
        } else {
          let candidateName = safeNewRoot;
          let targetRoot = path.join(parentDir, candidateName);
          let counter = 2;
          while (fs.existsSync(targetRoot)) {
            candidateName = `${safeNewRoot}_${counter++}`;
            targetRoot = path.join(parentDir, candidateName);
          }
          await this.withWindowsFileLockRetry(
            () => fs.promises.rename(baseDir, targetRoot),
            'đổi tên thư mục gốc',
          );
          finalBaseDir = targetRoot;
        }
      }

      const newRootFolderName = path.basename(finalBaseDir);

      this.activityLog?.record({
        step: 'step2',
        toolName: 'Đổi tên trực tiếp thư mục gốc',
        targetName: newRootFolderName,
        inputSummary: `${validOps.length} ảnh`,
        outputDir: finalBaseDir,
        statsText: `Đổi tên ${validOps.length} ảnh (giữ nguyên ${skippedCount})`,
        durationSec: 0,
        status: 'success',
      });

      return {
        ok: true,
        action: 'rename_batch',
        rootFolderPath: finalBaseDir,
        snapshotId: snapshot.snapshotId,
        processedCount: validOps.length,
        deletedCount: 0,
        skippedCount,
        removedEmptyDirs,
        newRootFolderName,
        message: `Đã đổi tên ${validOps.length} ảnh trực tiếp trong thư mục gốc.`,
      };
    } catch (err) {
      await this.backupService
        .rollbackSnapshot(snapshot.snapshotId)
        .catch(() => undefined);
      throw err;
    }
  }

  async mergeSourceDirIntoRootInPlace(
    sourceDir: string,
    targetRootFolderPath: string,
    options?: {
      targetSubfolder?: string;
      overwriteExisting?: boolean;
      convertSourceToJpg?: boolean;
      quality?: number;
      verifyMinWidth?: number;
      requireHorizontal16x9?: boolean;
      toolName?: string;
    },
  ): Promise<ApplyInPlaceResponse> {
    const resolvedSource = this.resolveExistingDir(sourceDir);
    const resolvedRoot = this.resolveExistingDir(targetRootFolderPath);
    const destBase = options?.targetSubfolder
      ? this.resolveInside(resolvedRoot, options.targetSubfolder)
      : resolvedRoot;

    const sourceFiles = await this.walkAllFiles(resolvedSource);
    if (sourceFiles.length === 0) {
      throw new BadRequestException(
        `Thư mục nguồn không có tệp nào để ghi vào thư mục gốc: ${resolvedSource}`,
      );
    }

    const snapshot = await this.backupService.createSnapshot(
      resolvedRoot,
      options?.toolName || 'Cập nhật trực tiếp vào thư mục gốc',
    );

    let processedCount = 0;
    let skippedCount = 0;

    try {
      await fs.promises.mkdir(destBase, { recursive: true });

      for (const srcFile of sourceFiles) {
        const rel = path
          .relative(resolvedSource, srcFile)
          .split(path.sep)
          .join('/');
        const rawExt = path.extname(srcFile);
        const lowerExt = rawExt.toLowerCase();

        let buf = await this.readBufferForSharp(srcFile);

        if (isSupportedImageExt(lowerExt) && (options?.verifyMinWidth || options?.requireHorizontal16x9)) {
          const meta = await sharp(buf, { failOn: 'none' }).metadata();
          const orient = meta.orientation || 1;
          const w = orient >= 5 && orient <= 8 ? meta.height || 0 : meta.width || 0;
          const h = orient >= 5 && orient <= 8 ? meta.width || 0 : meta.height || 0;
          if (options?.verifyMinWidth && w < options.verifyMinWidth) {
            skippedCount += 1;
            continue;
          }
          if (options?.requireHorizontal16x9 && h > 0) {
            const ratio = w / h;
            if (Math.abs(ratio - 16 / 9) > 0.08) {
              skippedCount += 1;
              continue;
            }
          }
        }

        let targetRel = rel;
        if (options?.convertSourceToJpg && isSupportedImageExt(lowerExt) && lowerExt !== '.jpg') {
          const converted = await this.convertBufferToValidatedJpg(
            buf,
            options?.quality ?? 92,
          );
          buf = converted.buffer;
          const relNoExt = rawExt ? rel.slice(0, -rawExt.length) : rel;
          targetRel = `${relNoExt}.jpg`;
        }

        let targetAbs = this.resolveInside(destBase, targetRel);
        if (fs.existsSync(targetAbs) && options?.overwriteExisting === false) {
          const ext = path.extname(targetAbs);
          const stem = targetAbs.slice(0, -ext.length);
          let idx = 2;
          while (fs.existsSync(`${stem}_${idx}${ext}`)) {
            idx += 1;
          }
          targetAbs = `${stem}_${idx}${ext}`;
        }

        await this.writeFileAtomic(targetAbs, buf);
        processedCount += 1;
      }

      return {
        ok: true,
        action: 'merge_from_source',
        rootFolderPath: resolvedRoot,
        snapshotId: snapshot.snapshotId,
        processedCount,
        deletedCount: 0,
        skippedCount,
        removedEmptyDirs: 0,
        message: `Đã ghi cập nhật ${processedCount} tệp vào thư mục gốc (${skippedCount} tệp bỏ qua).`,
      };
    } catch (err) {
      await this.backupService
        .rollbackSnapshot(snapshot.snapshotId)
        .catch(() => undefined);
      throw err;
    }
  }

  async applyInPlace(dto: ApplyInPlaceRequestDto): Promise<ApplyInPlaceResponse> {
    if (!dto?.rootFolderPath) {
      throw new BadRequestException('Thiếu đường dẫn thư mục gốc.');
    }

    switch (dto.action) {
      case 'convert_to_jpg':
        return this.convertFolderToJpgInPlace(dto.rootFolderPath, {
          quality: dto.quality,
          keepNonImageFiles: dto.keepNonImageFiles,
          toolName: dto.toolName,
        });
      case 'delete_files':
        return this.deleteFilesInPlace(
          dto.rootFolderPath,
          dto.deleteRelativePaths || [],
          {
            renumberAiFiles: dto.renumberAiFiles,
            cleanupEmptyDirs: dto.cleanupEmptyDirs,
            toolName: dto.toolName,
          },
        );
      case 'restructure_tree':
        return this.restructureTreeInPlace(
          dto.rootFolderPath,
          dto.restructureEntries || [],
          {
            deleteUnlistedFiles: true,
            toolName: dto.toolName,
          },
        );
      case 'rename_batch':
        return this.renameBatchInPlace(
          dto.rootFolderPath,
          dto.renameOperations || [],
          {
            newRootFolderName: dto.newRootFolderName,
            cleanupEmptyDirs: dto.cleanupEmptyDirs,
            toolName: dto.toolName,
          },
        );
      case 'merge_from_source':
        if (!dto.sourceDir) {
          throw new BadRequestException('Thiếu đường dẫn thư mục nguồn.');
        }
        return this.mergeSourceDirIntoRootInPlace(
          dto.sourceDir,
          dto.rootFolderPath,
          {
            targetSubfolder: dto.targetSubfolder,
            overwriteExisting: dto.overwriteExisting,
            convertSourceToJpg: dto.convertSourceToJpg,
            quality: dto.quality,
            verifyMinWidth: dto.verifyMinWidth,
            toolName: dto.toolName,
          },
        );
      default:
        throw new BadRequestException(
          `Không hỗ trợ loại thao tác In-Place: ${String(dto.action)}`,
        );
    }
  }

  private sanitizeFolderBaseName(raw: string): string {
    return (raw || '')
      .normalize('NFC')
      .replace(/[<>:"/\\|?*]+/g, '-')
      .replace(/\s+/g, ' ')
      .trim()
      .replace(/^[.\s-]+|[.\s-]+$/g, '');
  }
}
