import { Injectable, Logger } from '@nestjs/common';
import * as fs from 'fs';
import * as path from 'path';
import { resolveAppProfileDir } from '../common/chrome-profile.util';

export type StorageCleanupTarget = 'chrome_cache' | 'temp_files' | 'agoda_cache';

export interface StorageCategoryStat {
  id: string;
  label: string;
  description: string;
  cleanable: boolean;
  targetKey?: StorageCleanupTarget;
  fileCount: number;
  sizeBytes: number;
}

export interface StorageStatsResponse {
  totalCleanableBytes: number;
  totalCleanableFiles: number;
  totalProjectDataBytes: number;
  categories: StorageCategoryStat[];
}

export interface StorageCleanupResult {
  freedBytes: number;
  removedFiles: number;
  skippedLockedFiles: number;
  details: Array<{
    target: StorageCleanupTarget;
    freedBytes: number;
    removedFiles: number;
    skippedLockedFiles: number;
  }>;
}

/**
 * STRICT ALLOWLIST of Chromium cache-only subdirectories.
 * Cookies, Login Data, Local Storage, IndexedDB, Preferences, Web Data are NEVER touched.
 */
const SAFE_CHROME_CACHE_SUBPATHS: readonly string[][] = [
  ['Default', 'Cache'],
  ['Default', 'Code Cache'],
  ['Default', 'GPUCache'],
  ['Default', 'Service Worker', 'CacheStorage'],
  ['Default', 'Service Worker', 'ScriptCache'],
  ['Default', 'DawnWebGPUCache'],
  ['Default', 'DawnGraphiteCache'],
  ['ShaderCache'],
  ['GrShaderCache'],
  ['GraphiteDawnCache'],
  ['BrowserMetrics'],
  ['Crashpad', 'reports'],
];

const PROFILE_FOLDER_NAMES = [
  'google-flow-chrome-profile',
  'google-maps-chrome-profile',
  'chrome-profile',
  'yanolja-chrome-profile',
] as const;

@Injectable()
export class StorageMaintenanceService {
  private readonly logger = new Logger(StorageMaintenanceService.name);

  private resolveBackendRootDir(): string {
    const cwd = process.cwd();
    if (path.basename(cwd).toLowerCase() === 'backend') return cwd;
    const nested = path.join(cwd, 'backend');
    if (fs.existsSync(path.join(nested, 'package.json'))) return nested;
    return path.resolve(__dirname, '..', '..');
  }

  private getChromeProfileDirs(): string[] {
    return Array.from(
      new Set(PROFILE_FOLDER_NAMES.map((name) => resolveAppProfileDir(name))),
    );
  }

  private getDownloadsDir(): string {
    const cands = [
      path.resolve(this.resolveBackendRootDir(), 'downloads'),
      path.resolve(process.cwd(), 'downloads'),
    ];
    return cands.find((c) => fs.existsSync(c)) || cands[0];
  }

  private getDataDir(): string {
    const cands = [
      path.resolve(this.resolveBackendRootDir(), 'data'),
      path.resolve(process.cwd(), 'data'),
    ];
    return cands.find((c) => fs.existsSync(c)) || cands[0];
  }

  private getModelsCacheDir(): string {
    const cands = [
      path.resolve(this.resolveBackendRootDir(), '.models-cache'),
      path.resolve(process.cwd(), '.models-cache'),
      path.resolve(__dirname, '..', '..', '.models-cache'),
    ];
    return cands.find((c) => fs.existsSync(c)) || cands[0];
  }

  private getAgodaCachePaths(): string[] {
    return Array.from(
      new Set([
        path.resolve(this.getDataDir(), 'agoda-sorter-cache.json'),
        path.resolve(__dirname, '..', '..', 'data', 'agoda-sorter-cache.json'),
      ]),
    );
  }

  private async measureDirRecursive(
    dirPath: string,
  ): Promise<{ fileCount: number; sizeBytes: number }> {
    try {
      const rootStat = await fs.promises.lstat(dirPath).catch(() => null);
      if (!rootStat || !rootStat.isDirectory()) return { fileCount: 0, sizeBytes: 0 };
    } catch {
      return { fileCount: 0, sizeBytes: 0 };
    }
    let fileCount = 0;
    let sizeBytes = 0;
    const stack: string[] = [dirPath];

    while (stack.length > 0) {
      const current = stack.pop()!;
      let entries: fs.Dirent[];
      try {
        entries = await fs.promises.readdir(current, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const entry of entries) {
        const full = path.join(current, entry.name);
        try {
          if (entry.isSymbolicLink()) continue;
          if (entry.isDirectory()) {
            stack.push(full);
          } else if (entry.isFile()) {
            const st = await fs.promises.lstat(full).catch(() => null);
            if (st?.isFile()) {
              fileCount += 1;
              sizeBytes += st.size;
            }
          }
        } catch {
          // ignore locked/inaccessible entry (EBUSY/EPERM/EACCES/ENOENT)
        }
      }
    }
    return { fileCount, sizeBytes };
  }

  private async listSafeTempEntries(): Promise<
    Array<{ fullPath: string; isDir: boolean; sizeBytes: number; fileCount: number }>
  > {
    const roots = [this.getDownloadsDir(), this.getDataDir()];
    const results: Array<{
      fullPath: string;
      isDir: boolean;
      sizeBytes: number;
      fileCount: number;
    }> = [];

    for (const root of roots) {
      if (!fs.existsSync(root)) continue;
      const stack: string[] = [root];
      while (stack.length > 0) {
        const current = stack.pop()!;
        let entries: fs.Dirent[];
        try {
          entries = await fs.promises.readdir(current, { withFileTypes: true });
        } catch {
          continue;
        }
        for (const entry of entries) {
          const full = path.join(current, entry.name);
          try {
            if (entry.isSymbolicLink()) continue;
            const isTempName =
              entry.name.startsWith('.__tmp_') || /\.tmp$/i.test(entry.name);
            if (isTempName) {
              if (entry.isDirectory()) {
                const m = await this.measureDirRecursive(full);
                results.push({
                  fullPath: full,
                  isDir: true,
                  sizeBytes: m.sizeBytes,
                  fileCount: m.fileCount,
                });
              } else if (entry.isFile()) {
                const st = await fs.promises.lstat(full).catch(() => null);
                results.push({
                  fullPath: full,
                  isDir: false,
                  sizeBytes: st?.size || 0,
                  fileCount: 1,
                });
              }
            } else if (entry.isDirectory()) {
              stack.push(full);
            }
          } catch {
            // ignore inaccessible entry
          }
        }
      }
    }
    return results;
  }

  public async measureChromeCacheDirs(
    profileDirs: string[],
  ): Promise<{ fileCount: number; sizeBytes: number }> {
    let fileCount = 0;
    let sizeBytes = 0;
    for (const profDir of profileDirs) {
      for (const subParts of SAFE_CHROME_CACHE_SUBPATHS) {
        const target = path.join(profDir, ...subParts);
        const m = await this.measureDirRecursive(target);
        fileCount += m.fileCount;
        sizeBytes += m.sizeBytes;
      }
    }
    return { fileCount, sizeBytes };
  }

  public async cleanChromeCacheDirs(
    profileDirs: string[],
  ): Promise<{ freedBytes: number; removedFiles: number; skippedLockedFiles: number }> {
    let freedBytes = 0;
    let removedFiles = 0;
    let skippedLockedFiles = 0;

    for (const profDir of profileDirs) {
      for (const subParts of SAFE_CHROME_CACHE_SUBPATHS) {
        const targetDir = path.join(profDir, ...subParts);
        if (!fs.existsSync(targetDir)) continue;

        const filesToRemove: Array<{ fullPath: string; size: number }> = [];
        const dirsBottomUp: string[] = [];
        const walkStack = [targetDir];

        while (walkStack.length > 0) {
          const cur = walkStack.pop()!;
          dirsBottomUp.push(cur);
          let entries: fs.Dirent[];
          try {
            entries = await fs.promises.readdir(cur, { withFileTypes: true });
          } catch {
            continue;
          }
          for (const entry of entries) {
            const full = path.join(cur, entry.name);
            if (entry.isDirectory()) {
              walkStack.push(full);
            } else if (entry.isFile()) {
              const st = await fs.promises.stat(full).catch(() => null);
              filesToRemove.push({ fullPath: full, size: st?.size || 0 });
            }
          }
        }

        for (const item of filesToRemove) {
          try {
            await fs.promises.rm(item.fullPath, { force: true });
            removedFiles += 1;
            freedBytes += item.size;
          } catch {
            skippedLockedFiles += 1;
          }
        }

        for (let i = dirsBottomUp.length - 1; i >= 1; i--) {
          await fs.promises.rmdir(dirsBottomUp[i]).catch(() => undefined);
        }
      }
    }

    return { freedBytes, removedFiles, skippedLockedFiles };
  }

  async getStorageStats(): Promise<StorageStatsResponse> {
    const [chromeStat, tempEntries, downloadsStat, modelsStat] =
      await Promise.all([
        this.measureChromeCacheDirs(this.getChromeProfileDirs()),
        this.listSafeTempEntries(),
        this.measureDirRecursive(this.getDownloadsDir()),
        this.measureDirRecursive(this.getModelsCacheDir()),
      ]);

    const tempBytes = tempEntries.reduce((s, e) => s + e.sizeBytes, 0);
    const tempFiles = tempEntries.reduce((s, e) => s + e.fileCount, 0);

    let agodaBytes = 0;
    let agodaFiles = 0;
    for (const p of this.getAgodaCachePaths()) {
      const st = await fs.promises.lstat(p).catch(() => null);
      if (st?.isFile()) {
        agodaBytes += st.size;
        agodaFiles += 1;
      }
    }

    const categories: StorageCategoryStat[] = [
      {
        id: 'chrome_cache',
        targetKey: 'chrome_cache',
        label: 'Cache trình duyệt Chrome (An toàn đăng nhập)',
        description:
          'Chỉ xóa Cache, Code Cache, GPUCache, ShaderCache & Crashpad — giữ nguyên 100% Cookie & phiên đăng nhập Google/Agoda/Naver.',
        cleanable: true,
        fileCount: chromeStat.fileCount,
        sizeBytes: chromeStat.sizeBytes,
      },
      {
        id: 'temp_files',
        targetKey: 'temp_files',
        label: 'File tạm hệ thống (.__tmp_* / *.tmp)',
        description:
          'Các tệp trung gian còn sót lại sau khi đổi tên hoặc tải xuống trong downloads/ & backend/data/.',
        cleanable: true,
        fileCount: tempFiles,
        sizeBytes: tempBytes,
      },
      {
        id: 'agoda_cache',
        targetKey: 'agoda_cache',
        label: 'Cache phân loại AI Agoda (agoda-sorter-cache.json)',
        description:
          'Dữ liệu cache phân loại ảnh Agoda (tùy chọn xóa nếu muốn AI phân tích lại từ đầu).',
        cleanable: true,
        fileCount: agodaFiles,
        sizeBytes: agodaBytes,
      },
      {
        id: 'downloads',
        label: 'Thư mục ảnh đã tải (downloads/) — Chỉ xem',
        description:
          'Dữ liệu ảnh làm việc của bạn (không tự động xóa bởi công cụ Dọn rác).',
        cleanable: false,
        fileCount: downloadsStat.fileCount,
        sizeBytes: downloadsStat.sizeBytes,
      },
      {
        id: 'models_cache',
        label: 'Model AI Local (.models-cache/) — Chỉ xem',
        description:
          'Trọng số SigLIP/CLIP offline phục vụ Phân loại AI Bước 2 (giữ nguyên để không phải tải lại).',
        cleanable: false,
        fileCount: modelsStat.fileCount,
        sizeBytes: modelsStat.sizeBytes,
      },
    ];

    const totalCleanableBytes =
      chromeStat.sizeBytes + tempBytes + agodaBytes;
    const totalCleanableFiles =
      chromeStat.fileCount + tempFiles + agodaFiles;
    const totalProjectDataBytes =
      totalCleanableBytes + downloadsStat.sizeBytes + modelsStat.sizeBytes;

    return {
      totalCleanableBytes,
      totalCleanableFiles,
      totalProjectDataBytes,
      categories,
    };
  }

  async cleanupStorage(
    targets?: StorageCleanupTarget[],
  ): Promise<StorageCleanupResult> {
    const selected: StorageCleanupTarget[] =
      Array.isArray(targets) && targets.length > 0
        ? targets
        : ['chrome_cache', 'temp_files'];

    const details: StorageCleanupResult['details'] = [];
    let freedBytes = 0;
    let removedFiles = 0;
    let skippedLockedFiles = 0;

    if (selected.includes('chrome_cache')) {
      const res = await this.cleanChromeCacheDirs(this.getChromeProfileDirs());
      details.push({ target: 'chrome_cache', ...res });
      freedBytes += res.freedBytes;
      removedFiles += res.removedFiles;
      skippedLockedFiles += res.skippedLockedFiles;
    }

    if (selected.includes('temp_files')) {
      const tempEntries = await this.listSafeTempEntries();
      let tFreed = 0;
      let tRemoved = 0;
      let tLocked = 0;
      for (const entry of tempEntries) {
        try {
          if (entry.isDir) {
            await fs.promises.rm(entry.fullPath, {
              recursive: true,
              force: true,
            });
          } else {
            await fs.promises.unlink(entry.fullPath);
          }
          tFreed += entry.sizeBytes;
          tRemoved += entry.fileCount;
        } catch {
          tLocked += entry.fileCount;
        }
      }
      details.push({
        target: 'temp_files',
        freedBytes: tFreed,
        removedFiles: tRemoved,
        skippedLockedFiles: tLocked,
      });
      freedBytes += tFreed;
      removedFiles += tRemoved;
      skippedLockedFiles += tLocked;
    }

    if (selected.includes('agoda_cache')) {
      let aFreed = 0;
      let aRemoved = 0;
      let aLocked = 0;
      for (const p of this.getAgodaCachePaths()) {
        const st = await fs.promises.lstat(p).catch(() => null);
        if (!st?.isFile()) continue;
        try {
          await fs.promises.rm(p, { force: true });
          aFreed += st.size || 0;
          aRemoved += 1;
        } catch {
          aLocked += 1;
        }
      }
      details.push({
        target: 'agoda_cache',
        freedBytes: aFreed,
        removedFiles: aRemoved,
        skippedLockedFiles: aLocked,
      });
      freedBytes += aFreed;
      removedFiles += aRemoved;
      skippedLockedFiles += aLocked;
    }

    this.logger.log(
      `[StorageCleanup] Freed ${(freedBytes / (1024 * 1024)).toFixed(2)} MB (${removedFiles} files, skipped ${skippedLockedFiles} locked)`,
    );

    return {
      freedBytes,
      removedFiles,
      skippedLockedFiles,
      details,
    };
  }
}
