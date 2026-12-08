import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { resolveBackendDataDir } from '../database/sqlite.service';
import {
  InPlaceSnapshotMeta,
  RollbackSnapshotResponse,
  isSystemJunkName,
} from './folder-ops.types';

const MAX_SNAPSHOTS = 5;
const LOCK_RETRY_DELAYS_MS = [80, 160, 320, 560, 880, 1200];
const RETRYABLE_WIN_CODES = new Set([
  'EBUSY',
  'EPERM',
  'EACCES',
  'EMFILE',
  'ENFILE',
]);

@Injectable()
export class InPlaceBackupService {
  private readonly logger = new Logger(InPlaceBackupService.name);

  get backupsRootDir(): string {
    return path.join(resolveBackendDataDir(), 'inplace-backups');
  }

  private async withRetry<T>(fn: () => Promise<T>, label: string): Promise<T> {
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
          `Tam khoa tap tin (${code}) khi ${label}, thu lai sau ${delayMs}ms...`,
        );
        await new Promise((r) => setTimeout(r, delayMs));
      }
    }
    throw lastErr;
  }

  private async linkOrCopyFile(
    srcPath: string,
    dstPath: string,
  ): Promise<'hardlink' | 'copy'> {
    await fs.promises.mkdir(path.dirname(dstPath), { recursive: true });
    if (fs.existsSync(dstPath)) {
      await this.withRetry(
        () => fs.promises.unlink(dstPath),
        `xoa file trung tai ${path.basename(dstPath)}`,
      );
    }
    try {
      await this.withRetry(
        () => fs.promises.link(srcPath, dstPath),
        `tao hardlink ${path.basename(srcPath)}`,
      );
      return 'hardlink';
    } catch (err) {
      const code = (err as { code?: string })?.code || '';
      if (
        code === 'EXDEV' ||
        code === 'EPERM' ||
        code === 'ENOTSUP' ||
        code === 'EMLINK'
      ) {
        await this.withRetry(
          () => fs.promises.copyFile(srcPath, dstPath),
          `sao chep du phong ${path.basename(srcPath)}`,
        );
        return 'copy';
      }
      throw err;
    }
  }

  private async walkTree(
    rootDir: string,
  ): Promise<{ relativeDirs: string[]; relativeFiles: string[] }> {
    const relativeDirs: string[] = [];
    const relativeFiles: string[] = [];

    const visit = async (currentDir: string) => {
      const entries = await fs.promises
        .readdir(currentDir, { withFileTypes: true })
        .catch(() => [] as fs.Dirent[]);
      for (const entry of entries) {
        if (isSystemJunkName(entry.name)) continue;
        const fullPath = path.join(currentDir, entry.name);
        const relPath = path
          .relative(rootDir, fullPath)
          .split(path.sep)
          .join('/');
        if (entry.isDirectory()) {
          relativeDirs.push(relPath);
          await visit(fullPath);
        } else if (entry.isFile()) {
          relativeFiles.push(relPath);
        }
      }
    };

    await visit(rootDir);
    relativeDirs.sort();
    relativeFiles.sort();
    return { relativeDirs, relativeFiles };
  }

  async createSnapshot(
    rootFolderPath: string,
    toolName: string,
  ): Promise<InPlaceSnapshotMeta> {
    const resolvedRoot = path.resolve((rootFolderPath || '').trim());
    if (!resolvedRoot || !fs.existsSync(resolvedRoot)) {
      throw new NotFoundException(
        `Không tìm thấy thư mục gốc để chụp bản khôi phục: ${resolvedRoot}`,
      );
    }
    const stat = await fs.promises.stat(resolvedRoot);
    if (!stat.isDirectory()) {
      throw new BadRequestException(
        `Đường dẫn không phải thư mục hợp lệ: ${resolvedRoot}`,
      );
    }

    await fs.promises.mkdir(this.backupsRootDir, { recursive: true });
    const stamp = Date.now();
    const randHex = crypto.randomBytes(3).toString('hex');
    const snapshotId = `snap_${stamp}_${randHex}`;
    const snapshotDir = path.join(this.backupsRootDir, snapshotId);
    const payloadDir = path.join(snapshotDir, 'payload');

    await fs.promises.mkdir(payloadDir, { recursive: true });

    const { relativeDirs, relativeFiles } = await this.walkTree(resolvedRoot);

    for (const relDir of relativeDirs) {
      await fs.promises.mkdir(path.join(payloadDir, ...relDir.split('/')), {
        recursive: true,
      });
    }

    let totalSizeBytes = 0;
    let hardlinkCount = 0;
    let copyCount = 0;

    for (const relFile of relativeFiles) {
      const parts = relFile.split('/');
      const srcPath = path.join(resolvedRoot, ...parts);
      const dstPath = path.join(payloadDir, ...parts);
      const fst = await fs.promises.stat(srcPath).catch(() => null);
      if (fst?.isFile()) {
        totalSizeBytes += fst.size;
      }
      const mode = await this.linkOrCopyFile(srcPath, dstPath);
      if (mode === 'hardlink') hardlinkCount += 1;
      else copyCount += 1;
    }

    const linkMode: InPlaceSnapshotMeta['linkMode'] =
      copyCount === 0
        ? 'hardlink'
        : hardlinkCount === 0
          ? 'copy'
          : 'mixed';

    const meta: InPlaceSnapshotMeta = {
      snapshotId,
      rootFolderPath: resolvedRoot,
      rootFolderName: path.basename(resolvedRoot),
      toolName: (toolName || 'Thay đổi trực tiếp').trim(),
      createdAt: stamp,
      fileCount: relativeFiles.length,
      totalSizeBytes,
      linkMode,
      relativeDirs,
      relativeFiles,
    };

    await fs.promises.writeFile(
      path.join(snapshotDir, 'meta.json'),
      JSON.stringify(meta, null, 2),
      'utf8',
    );

    await this.pruneOldSnapshots();
    return meta;
  }

  async listSnapshots(): Promise<InPlaceSnapshotMeta[]> {
    if (!fs.existsSync(this.backupsRootDir)) return [];
    const entries = await fs.promises
      .readdir(this.backupsRootDir, { withFileTypes: true })
      .catch(() => [] as fs.Dirent[]);
    const list: InPlaceSnapshotMeta[] = [];

    for (const entry of entries) {
      if (!entry.isDirectory() || !entry.name.startsWith('snap_')) continue;
      const metaPath = path.join(this.backupsRootDir, entry.name, 'meta.json');
      if (!fs.existsSync(metaPath)) continue;
      try {
        const raw = await fs.promises.readFile(metaPath, 'utf8');
        const parsed = JSON.parse(raw) as InPlaceSnapshotMeta;
        if (parsed?.snapshotId && parsed?.rootFolderPath) {
          list.push(parsed);
        }
      } catch {
        // Bỏ qua bản chụp hỏng
      }
    }

    return list.sort((a, b) => b.createdAt - a.createdAt);
  }

  private assertValidSnapshotId(snapshotId: string): string {
    const clean = (snapshotId || '').trim();
    if (!/^snap_[a-zA-Z0-9_-]+$/.test(clean)) {
      throw new BadRequestException('Mã điểm khôi phục không hợp lệ.');
    }
    return clean;
  }

  async rollbackSnapshot(
    snapshotId: string,
  ): Promise<RollbackSnapshotResponse> {
    const safeId = this.assertValidSnapshotId(snapshotId);
    const snapshotDir = path.join(this.backupsRootDir, safeId);
    const metaPath = path.join(snapshotDir, 'meta.json');
    const payloadDir = path.join(snapshotDir, 'payload');

    if (!fs.existsSync(metaPath) || !fs.existsSync(payloadDir)) {
      throw new NotFoundException(
        `Không tìm thấy điểm khôi phục "${safeId}". Có thể điểm này đã bị xoay vòng hoặc xóa.`,
      );
    }

    const meta = JSON.parse(
      await fs.promises.readFile(metaPath, 'utf8'),
    ) as InPlaceSnapshotMeta;
    const rootDir = path.resolve(meta.rootFolderPath);
    await fs.promises.mkdir(rootDir, { recursive: true });

    // 1. Dọn mọi file không thuộc hệ thống trong thư mục gốc hiện tại
    const current = await this.walkTree(rootDir);
    let removedExtraFiles = 0;
    for (const relFile of current.relativeFiles) {
      const target = path.join(rootDir, ...relFile.split('/'));
      await this.withRetry(
        () => fs.promises.unlink(target),
        `xoa file hien tai ${relFile}`,
      ).catch(() => undefined);
      removedExtraFiles += 1;
    }

    // Xóa các thư mục con hiện tại không còn hoặc rỗng (kể cả chứa file rác hệ thống bên trong)
    const expectedDirsLower = new Set(
      meta.relativeDirs.map((d) => d.toLowerCase()),
    );
    const dirsBottomUp = [...current.relativeDirs].sort(
      (a, b) => b.split('/').length - a.split('/').length,
    );
    for (const relDir of dirsBottomUp) {
      if (expectedDirsLower.has(relDir.toLowerCase())) continue;
      const dirAbs = path.join(rootDir, ...relDir.split('/'));
      await this.removeDirIfNoUserFiles(dirAbs);
    }

    // 2. Tạo lại đầy đủ cây thư mục ban đầu và khôi phục từng file từ payload
    for (const relDir of meta.relativeDirs) {
      await fs.promises.mkdir(path.join(rootDir, ...relDir.split('/')), {
        recursive: true,
      });
    }

    let restoredFiles = 0;
    for (const relFile of meta.relativeFiles) {
      const parts = relFile.split('/');
      const srcPath = path.join(payloadDir, ...parts);
      const dstPath = path.join(rootDir, ...parts);
      if (!fs.existsSync(srcPath)) continue;
      await this.linkOrCopyFile(srcPath, dstPath);
      restoredFiles += 1;
    }

    this.logger.log(
      `Đã hoàn tác thành công điểm khôi phục ${safeId}: ${restoredFiles} tệp tại ${rootDir}`,
    );

    return {
      ok: true,
      snapshotId: safeId,
      rootFolderPath: rootDir,
      restoredFiles,
      removedExtraFiles,
      message: `Đã khôi phục nguyên trạng ${restoredFiles} tệp cho thư mục "${meta.rootFolderName}".`,
    };
  }

  private async removeDirIfNoUserFiles(dirAbs: string): Promise<void> {
    if (!fs.existsSync(dirAbs)) return;
    const entries = await fs.promises
      .readdir(dirAbs, { withFileTypes: true })
      .catch(() => [] as fs.Dirent[]);
    for (const entry of entries) {
      const full = path.join(dirAbs, entry.name);
      if (entry.isDirectory()) {
        await this.removeDirIfNoUserFiles(full);
      } else if (entry.isFile() && isSystemJunkName(entry.name)) {
        await this.withRetry(
          () => fs.promises.unlink(full),
          `don file he thong ${entry.name}`,
        ).catch(() => undefined);
      }
    }
    const remaining = await fs.promises
      .readdir(dirAbs)
      .catch(() => ['__keep__']);
    if (remaining.length === 0) {
      await this.withRetry(
        () => fs.promises.rmdir(dirAbs),
        `xoa thu muc rong ${path.basename(dirAbs)}`,
      ).catch(() => undefined);
    }
  }

  private async pruneOldSnapshots(): Promise<void> {
    const all = await this.listSnapshots();
    if (all.length <= MAX_SNAPSHOTS) return;
    const stale = all.slice(MAX_SNAPSHOTS);
    for (const snap of stale) {
      const snapDir = path.join(this.backupsRootDir, snap.snapshotId);
      await this.withRetry(
        () => fs.promises.rm(snapDir, { recursive: true, force: true }),
        `xoay vong snapshot ${snap.snapshotId}`,
      ).catch(() => undefined);
    }
  }
}
