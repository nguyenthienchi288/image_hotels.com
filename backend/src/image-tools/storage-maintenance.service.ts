import { Injectable, Logger, OnModuleInit, Optional } from '@nestjs/common';
import * as fs from 'fs';
import * as path from 'path';
import { resolveAppProfileDir } from '../common/chrome-profile.util';
import {
  getDefaultDownloadsDir,
  getWorkspaceOutputDirInfo,
  resolveBackendRootDir,
  resolveWorkspaceOutputDir,
  setWorkspaceOutputDir,
  WorkspaceOutputDirInfo,
} from '../common/workspace-paths.util';
import { resolveBackendDataDir, SqliteService } from '../database/sqlite.service';
import { SceneClassifierService } from './scene-classifier.service';

export type StorageCleanupTarget =
  | 'chrome_cache'
  | 'temp_files'
  | 'agoda_cache'
  | 'models_cache'
  | 'backups'
  | 'sqlite_vacuum';

export interface StorageCategoryStat {
  id: string;
  label: string;
  description: string;
  cleanable: boolean;
  targetKey?: StorageCleanupTarget;
  fileCount: number;
  sizeBytes: number;
}

export interface DownloadsSubfolderStat {
  name: string;
  fileCount: number;
  sizeBytes: number;
}

export interface WorkspaceOutputStatus extends WorkspaceOutputDirInfo {
  downloadsSubfolders: DownloadsSubfolderStat[];
}

export interface StorageStatsResponse {
  totalCleanableBytes: number;
  totalCleanableFiles: number;
  totalProjectDataBytes: number;
  categories: StorageCategoryStat[];
  workspaceOutput: WorkspaceOutputStatus;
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
 * STRICT ALLOWLIST of Chromium cache/telemetry/component subpaths.
 * Cookies, Login Data, Local Storage, IndexedDB, Preferences, Web Data, Extensions,
 * Sessions, and Local State are NEVER touched.
 */
const SAFE_CHROME_CACHE_SUBPATHS: readonly string[][] = [
  ['Default', 'Cache'],
  ['Default', 'Code Cache'],
  ['Default', 'GPUCache'],
  ['Default', 'DawnCache'],
  ['Default', 'DawnWebGPUCache'],
  ['Default', 'DawnGraphiteCache'],
  ['Default', 'Service Worker', 'CacheStorage'],
  ['Default', 'Service Worker', 'ScriptCache'],
  ['Default', 'blob_storage'],
  ['Cache'],
  ['Code Cache'],
  ['GPUCache'],
  ['GPUPersistentCache'],
  ['DawnCache'],
  ['DawnWebGPUCache'],
  ['GrShaderCache'],
  ['ShaderCache'],
  ['GraphiteDawnCache'],
  ['BrowserMetrics'],
  ['BrowserMetrics-spare.pma'],
  ['Crashpad'],
  ['Safe Browsing'],
  ['OptimizationGuidePredictionModels'],
  ['optimization_guide_model_store'],
  ['optimization_guide_prediction_model_downloads'],
  ['OptimizationHints'],
  ['OptimizationGuideModelsManifest'],
  ['component_crx_cache'],
  ['extensions_crx_cache'],
  ['SwReporter'],
  ['Subresource Filter'],
  ['WasmTtsEngine'],
  ['OnDeviceHeadSuggestModel'],
  ['segmentation_platform'],
  ['CertificateRevocation'],
  ['ActorSafetyLists'],
  ['hyphen-data'],
  ['ZxcvbnData'],
  ['blob_storage'],
];

const AUXILIARY_LIGHT_CACHE_SUBPATHS: readonly string[][] = [
  ['Default', 'Code Cache'],
  ['Default', 'GPUCache'],
  ['Default', 'DawnCache'],
  ['Default', 'DawnWebGPUCache'],
  ['Code Cache'],
  ['GPUCache'],
  ['GPUPersistentCache'],
  ['DawnCache'],
  ['DawnWebGPUCache'],
  ['GrShaderCache'],
  ['ShaderCache'],
  ['GraphiteDawnCache'],
  ['OptimizationGuidePredictionModels'],
  ['optimization_guide_model_store'],
  ['optimization_guide_prediction_model_downloads'],
  ['component_crx_cache'],
  ['BrowserMetrics'],
  ['BrowserMetrics-spare.pma'],
];

const PRIMARY_PROFILE_FOLDER = 'google-flow-chrome-profile';

const AUXILIARY_PROFILE_FOLDERS = [
  'google-maps-chrome-profile',
  'chrome-profile',
  'yanolja-chrome-profile',
  'naver-chrome-profile',
] as const;

const PROFILE_FOLDER_NAMES = [
  PRIMARY_PROFILE_FOLDER,
  ...AUXILIARY_PROFILE_FOLDERS,
] as const;

@Injectable()
export class StorageMaintenanceService implements OnModuleInit {
  private readonly logger = new Logger(StorageMaintenanceService.name);

  constructor(
    private readonly sqlite: SqliteService,
    @Optional() private readonly sceneClassifier?: SceneClassifierService,
  ) {}

  onModuleInit(): void {
    setImmediate(() => {
      void this.cleanAuxiliaryScrapingProfilesStartup().catch((err) => {
        this.logger.debug(
          `[StorageMaintenance] Bo qua don nhe profile phu luc khoi dong: ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      });
    });
  }

  private getChromeProfileDirs(): string[] {
    return Array.from(
      new Set(PROFILE_FOLDER_NAMES.map((name) => resolveAppProfileDir(name))),
    );
  }

  private getAuxiliaryProfileDirs(): string[] {
    return Array.from(
      new Set(AUXILIARY_PROFILE_FOLDERS.map((name) => resolveAppProfileDir(name))),
    );
  }

  private getDownloadsDir(): string {
    return resolveWorkspaceOutputDir(false);
  }

  private getDataDir(): string {
    return resolveBackendDataDir();
  }

  private getModelsCacheDir(): string {
    const cands = [
      path.resolve(resolveBackendRootDir(), '.models-cache'),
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

  private async measureEntryRecursive(
    targetPath: string,
  ): Promise<{ fileCount: number; sizeBytes: number }> {
    const st = await fs.promises.lstat(targetPath).catch(() => null);
    if (!st || st.isSymbolicLink()) return { fileCount: 0, sizeBytes: 0 };
    if (st.isFile()) return { fileCount: 1, sizeBytes: st.size };
    if (!st.isDirectory()) return { fileCount: 0, sizeBytes: 0 };

    let fileCount = 0;
    let sizeBytes = 0;
    const stack: string[] = [targetPath];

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
            const fst = await fs.promises.lstat(full).catch(() => null);
            if (fst?.isFile()) {
              fileCount += 1;
              sizeBytes += fst.size;
            }
          }
        } catch {
          // ignore locked/inaccessible entry
        }
      }
    }
    return { fileCount, sizeBytes };
  }

  private async removeEntryRecursive(
    targetPath: string,
  ): Promise<{ freedBytes: number; removedFiles: number; skippedLockedFiles: number }> {
    const st = await fs.promises.lstat(targetPath).catch(() => null);
    if (!st || st.isSymbolicLink()) {
      return { freedBytes: 0, removedFiles: 0, skippedLockedFiles: 0 };
    }
    if (st.isFile()) {
      try {
        await fs.promises.rm(targetPath, { force: true });
        return { freedBytes: st.size || 0, removedFiles: 1, skippedLockedFiles: 0 };
      } catch {
        return { freedBytes: 0, removedFiles: 0, skippedLockedFiles: 1 };
      }
    }
    if (!st.isDirectory()) {
      return { freedBytes: 0, removedFiles: 0, skippedLockedFiles: 0 };
    }

    let freedBytes = 0;
    let removedFiles = 0;
    let skippedLockedFiles = 0;
    const filesToRemove: Array<{ fullPath: string; size: number }> = [];
    const dirsBottomUp: string[] = [];
    const walkStack = [targetPath];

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
          const fst = await fs.promises.stat(full).catch(() => null);
          filesToRemove.push({ fullPath: full, size: fst?.size || 0 });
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

    for (let i = dirsBottomUp.length - 1; i >= 0; i--) {
      await fs.promises.rmdir(dirsBottomUp[i]).catch(() => undefined);
    }

    return { freedBytes, removedFiles, skippedLockedFiles };
  }

  private async listSafeTempEntries(): Promise<
    Array<{ fullPath: string; isDir: boolean; sizeBytes: number; fileCount: number }>
  > {
    const roots = Array.from(
      new Set([this.getDownloadsDir(), getDefaultDownloadsDir(), this.getDataDir()]),
    );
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
              entry.name.startsWith('.__tmp_') ||
              entry.name.startsWith('.hotels_tmp_') ||
              /\.tmp$/i.test(entry.name);
            if (isTempName) {
              const m = await this.measureEntryRecursive(full);
              results.push({
                fullPath: full,
                isDir: entry.isDirectory(),
                sizeBytes: m.sizeBytes,
                fileCount: m.fileCount,
              });
            } else if (entry.isDirectory()) {
              stack.push(full);
            }
          } catch {
            // ignore inaccessible entry
          }
        }
      }
    }

    const tempZipsDir = path.join(this.getDataDir(), 'temp-zips');
    if (fs.existsSync(tempZipsDir)) {
      const tzEntries = await fs.promises
        .readdir(tempZipsDir, { withFileTypes: true })
        .catch(() => [] as fs.Dirent[]);
      for (const entry of tzEntries) {
        const full = path.join(tempZipsDir, entry.name);
        const m = await this.measureEntryRecursive(full);
        results.push({
          fullPath: full,
          isDir: entry.isDirectory(),
          sizeBytes: m.sizeBytes,
          fileCount: m.fileCount,
        });
      }
    }

    return results;
  }

  private async listBackupDirectories(): Promise<
    Array<{ fullPath: string; sizeBytes: number; fileCount: number }>
  > {
    const dataDir = this.getDataDir();
    if (!fs.existsSync(dataDir)) return [];
    const results: Array<{ fullPath: string; sizeBytes: number; fileCount: number }> = [];
    const entries = await fs.promises.readdir(dataDir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (entry.isDirectory() && entry.name.startsWith('backup_')) {
        const fullPath = path.join(dataDir, entry.name);
        const m = await this.measureEntryRecursive(fullPath);
        results.push({ fullPath, sizeBytes: m.sizeBytes, fileCount: m.fileCount });
      }
    }
    const inplaceBackupsDir = path.join(dataDir, 'inplace-backups');
    if (fs.existsSync(inplaceBackupsDir)) {
      const snapEntries = await fs.promises
        .readdir(inplaceBackupsDir, { withFileTypes: true })
        .catch(() => [] as fs.Dirent[]);
      for (const snap of snapEntries) {
        if (snap.isDirectory() && snap.name.startsWith('snap_')) {
          const fullPath = path.join(inplaceBackupsDir, snap.name);
          const m = await this.measureEntryRecursive(fullPath);
          results.push({ fullPath, sizeBytes: m.sizeBytes, fileCount: m.fileCount });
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
        const m = await this.measureEntryRecursive(target);
        fileCount += m.fileCount;
        sizeBytes += m.sizeBytes;
      }
    }
    return { fileCount, sizeBytes };
  }

  public async cleanChromeCacheDirs(
    profileDirs: string[],
    subpaths: readonly string[][] = SAFE_CHROME_CACHE_SUBPATHS,
  ): Promise<{ freedBytes: number; removedFiles: number; skippedLockedFiles: number }> {
    let freedBytes = 0;
    let removedFiles = 0;
    let skippedLockedFiles = 0;

    for (const profDir of profileDirs) {
      for (const subParts of subpaths) {
        const target = path.join(profDir, ...subParts);
        if (!fs.existsSync(target)) continue;
        const res = await this.removeEntryRecursive(target);
        freedBytes += res.freedBytes;
        removedFiles += res.removedFiles;
        skippedLockedFiles += res.skippedLockedFiles;
      }
    }

    return { freedBytes, removedFiles, skippedLockedFiles };
  }

  async cleanAuxiliaryScrapingProfilesStartup(): Promise<{
    freedBytes: number;
    removedFiles: number;
  }> {
    const res = await this.cleanChromeCacheDirs(
      this.getAuxiliaryProfileDirs(),
      AUXILIARY_LIGHT_CACHE_SUBPATHS,
    );
    if (res.removedFiles > 0) {
      this.logger.log(
        `[StorageMaintenance] Da don nhe ${(res.freedBytes / (1024 * 1024)).toFixed(2)} MB (${res.removedFiles} file) cache profile cao phu luc khoi dong.`,
      );
    }
    return { freedBytes: res.freedBytes, removedFiles: res.removedFiles };
  }

  private async listDownloadsSubfolders(
    dirPath: string,
  ): Promise<DownloadsSubfolderStat[]> {
    if (!fs.existsSync(dirPath)) return [];
    const entries = await fs.promises
      .readdir(dirPath, { withFileTypes: true })
      .catch(() => []);
    const stats: DownloadsSubfolderStat[] = [];
    for (const entry of entries) {
      const full = path.join(dirPath, entry.name);
      const m = await this.measureEntryRecursive(full);
      stats.push({
        name: entry.isDirectory() ? `${entry.name}/` : entry.name,
        fileCount: m.fileCount,
        sizeBytes: m.sizeBytes,
      });
    }
    return stats.sort((a, b) => b.sizeBytes - a.sizeBytes);
  }

  async getWorkspaceOutputStatus(): Promise<WorkspaceOutputStatus> {
    const info = getWorkspaceOutputDirInfo();
    const downloadsSubfolders = await this.listDownloadsSubfolders(
      info.workspaceOutputDir,
    );
    return {
      ...info,
      downloadsSubfolders,
    };
  }

  updateWorkspaceOutputDir(targetDir: string | null): WorkspaceOutputDirInfo {
    return setWorkspaceOutputDir(targetDir);
  }

  async migrateDownloadsToExternalDir(explicitTargetDir?: string): Promise<{
    sourceDir: string;
    targetDir: string;
    movedFiles: number;
    movedBytes: number;
  }> {
    const sourceDir = getDefaultDownloadsDir();
    const info = explicitTargetDir?.trim()
      ? setWorkspaceOutputDir(explicitTargetDir)
      : getWorkspaceOutputDirInfo();

    const targetDir = info.workspaceOutputDir;
    if (
      path.resolve(sourceDir).toLowerCase() ===
      path.resolve(targetDir).toLowerCase()
    ) {
      throw new Error(
        'Vui long cau hinh WORKSPACE_OUTPUT_DIR ra mot thu muc ben ngoai du an truoc khi di chuyen anh.',
      );
    }

    if (!fs.existsSync(sourceDir)) {
      return { sourceDir, targetDir, movedFiles: 0, movedBytes: 0 };
    }

    await fs.promises.mkdir(targetDir, { recursive: true });
    let movedFiles = 0;
    let movedBytes = 0;

    const entries = await fs.promises.readdir(sourceDir, { withFileTypes: true });
    for (const entry of entries) {
      const srcPath = path.join(sourceDir, entry.name);
      const dstPath = path.join(targetDir, entry.name);
      const measured = await this.measureEntryRecursive(srcPath);
      if (measured.fileCount === 0 && !entry.isFile()) {
        await fs.promises.rm(srcPath, { recursive: true, force: true }).catch(() => undefined);
        continue;
      }

      if (entry.isDirectory()) {
        await fs.promises.cp(srcPath, dstPath, { recursive: true, force: true });
        await fs.promises.rm(srcPath, { recursive: true, force: true });
      } else if (entry.isFile()) {
        await fs.promises.copyFile(srcPath, dstPath);
        await fs.promises.unlink(srcPath);
      }
      movedFiles += measured.fileCount;
      movedBytes += measured.sizeBytes;
    }

    this.logger.log(
      `[StorageMaintenance] Da di chuyen ${movedFiles} tep (${(movedBytes / (1024 * 1024)).toFixed(2)} MB) tu ${sourceDir} sang ${targetDir}.`,
    );
    return { sourceDir, targetDir, movedFiles, movedBytes };
  }

  async cleanDownloadsFolderExplicit(): Promise<{
    freedBytes: number;
    removedFiles: number;
    skippedLockedFiles: number;
    targetDir: string;
  }> {
    const targetDir = this.getDownloadsDir();
    if (!fs.existsSync(targetDir)) {
      return { freedBytes: 0, removedFiles: 0, skippedLockedFiles: 0, targetDir };
    }
    let freedBytes = 0;
    let removedFiles = 0;
    let skippedLockedFiles = 0;
    const entries = await fs.promises.readdir(targetDir, { withFileTypes: true });
    for (const entry of entries) {
      const res = await this.removeEntryRecursive(path.join(targetDir, entry.name));
      freedBytes += res.freedBytes;
      removedFiles += res.removedFiles;
      skippedLockedFiles += res.skippedLockedFiles;
    }
    return { freedBytes, removedFiles, skippedLockedFiles, targetDir };
  }

  private async measureSqliteGroup(): Promise<{
    fileCount: number;
    sizeBytes: number;
  }> {
    let fileCount = 0;
    let sizeBytes = 0;
    for (const p of [
      this.sqlite.dbPath,
      `${this.sqlite.dbPath}-wal`,
      `${this.sqlite.dbPath}-shm`,
    ]) {
      const st = await fs.promises.lstat(p).catch(() => null);
      if (st?.isFile()) {
        fileCount += 1;
        sizeBytes += st.size;
      }
    }
    return { fileCount, sizeBytes };
  }

  async getStorageStats(): Promise<StorageStatsResponse> {
    const [
      chromeStat,
      tempEntries,
      downloadsStat,
      modelsStat,
      backupDirs,
      sqliteStat,
      workspaceOutput,
    ] = await Promise.all([
      this.measureChromeCacheDirs(this.getChromeProfileDirs()),
      this.listSafeTempEntries(),
      this.measureEntryRecursive(this.getDownloadsDir()),
      this.measureEntryRecursive(this.getModelsCacheDir()),
      this.listBackupDirectories(),
      this.measureSqliteGroup(),
      this.getWorkspaceOutputStatus(),
    ]);

    const tempBytes = tempEntries.reduce((s, e) => s + e.sizeBytes, 0);
    const tempFiles = tempEntries.reduce((s, e) => s + e.fileCount, 0);

    const backupBytes = backupDirs.reduce((s, d) => s + d.sizeBytes, 0);
    const backupFiles = backupDirs.reduce((s, d) => s + d.fileCount, 0);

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
          'Chỉ xóa Cache, Code Cache, GPUCache, ShaderCache, OptimizationGuide và Crashpad. Giữ nguyên 100% Cookie và phiên đăng nhập.',
        cleanable: true,
        fileCount: chromeStat.fileCount,
        sizeBytes: chromeStat.sizeBytes,
      },
      {
        id: 'models_cache',
        targetKey: 'models_cache',
        label: 'Model AI Offline (.models-cache)',
        description:
          'Trọng số ONNX SigLIP/CLIP dùng cho chế độ Offline. Có thể xóa để giải phóng hàng trăm MB và hệ thống sẽ tải lại theo yêu cầu khi tắt Gemini API.',
        cleanable: true,
        fileCount: modelsStat.fileCount,
        sizeBytes: modelsStat.sizeBytes,
      },
      {
        id: 'backups',
        targetKey: 'backups',
        label: 'Thư mục sao lưu cũ (backup_* / inplace-backups) và Trace thừa',
        description:
          'Xóa các thư mục backup_*, điểm khôi phục inplace-backups trong backend/data/ và giữ tối đa 10 bản ghi traces gần nhất.',
        cleanable: true,
        fileCount: backupFiles,
        sizeBytes: backupBytes,
      },
      {
        id: 'temp_files',
        targetKey: 'temp_files',
        label: 'File tạm hệ thống (.__tmp_* / temp-zips / *.tmp)',
        description:
          'Các tệp trung gian và tệp nén tạm (temp-zips) còn sót lại trong downloads/ và backend/data/.',
        cleanable: true,
        fileCount: tempFiles,
        sizeBytes: tempBytes,
      },
      {
        id: 'sqlite_vacuum',
        targetKey: 'sqlite_vacuum',
        label: 'Nén SQLite WAL và thu hồi ô trống (VACUUM)',
        description:
          'Chạy PRAGMA wal_checkpoint(TRUNCATE) và VACUUM trên hotels-suite.sqlite để giảm dung lượng WAL mà không mất dữ liệu.',
        cleanable: true,
        fileCount: sqliteStat.fileCount,
        sizeBytes: sqliteStat.sizeBytes,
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
        label: `Thư mục ảnh đã tải (${workspaceOutput.isExternal ? 'Thư mục ngoài' : 'backend/downloads'}) - Bảo vệ`,
        description:
          'Dữ liệu ảnh khách sạn của bạn (không tự động xóa bởi Chế độ Siêu Nhẹ). Có thể di chuyển hoặc dọn riêng ở phần bên dưới.',
        cleanable: false,
        fileCount: downloadsStat.fileCount,
        sizeBytes: downloadsStat.sizeBytes,
      },
    ];

    const totalCleanableBytes =
      chromeStat.sizeBytes +
      modelsStat.sizeBytes +
      backupBytes +
      tempBytes +
      agodaBytes;
    const totalCleanableFiles =
      chromeStat.fileCount +
      modelsStat.fileCount +
      backupFiles +
      tempFiles +
      agodaFiles;
    const totalProjectDataBytes =
      totalCleanableBytes + downloadsStat.sizeBytes + sqliteStat.sizeBytes;

    return {
      totalCleanableBytes,
      totalCleanableFiles,
      totalProjectDataBytes,
      categories,
      workspaceOutput,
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

    if (selected.includes('models_cache')) {
      const modelsDir = this.getModelsCacheDir();
      const res = fs.existsSync(modelsDir)
        ? await this.removeEntryRecursive(modelsDir)
        : { freedBytes: 0, removedFiles: 0, skippedLockedFiles: 0 };
      this.sceneClassifier?.resetLoadedModelCache();
      details.push({ target: 'models_cache', ...res });
      freedBytes += res.freedBytes;
      removedFiles += res.removedFiles;
      skippedLockedFiles += res.skippedLockedFiles;
    }

    if (selected.includes('backups')) {
      const dirs = await this.listBackupDirectories();
      let bFreed = 0;
      let bRemoved = 0;
      let bLocked = 0;
      for (const dir of dirs) {
        const res = await this.removeEntryRecursive(dir.fullPath);
        bFreed += res.freedBytes;
        bRemoved += res.removedFiles;
        bLocked += res.skippedLockedFiles;
      }
      const staleTraces = this.sqlite.pruneOldTraces(10);
      for (const tr of staleTraces) {
        for (const p of [tr.screenshotPath, tr.domSnapshotPath]) {
          if (p && fs.existsSync(p)) {
            const trRes = await this.removeEntryRecursive(p);
            bFreed += trRes.freedBytes;
            bRemoved += trRes.removedFiles;
            bLocked += trRes.skippedLockedFiles;
          }
        }
      }
      details.push({
        target: 'backups',
        freedBytes: bFreed,
        removedFiles: bRemoved,
        skippedLockedFiles: bLocked,
      });
      freedBytes += bFreed;
      removedFiles += bRemoved;
      skippedLockedFiles += bLocked;
    }

    if (selected.includes('temp_files')) {
      const tempEntries = await this.listSafeTempEntries();
      let tFreed = 0;
      let tRemoved = 0;
      let tLocked = 0;
      for (const entry of tempEntries) {
        const res = await this.removeEntryRecursive(entry.fullPath);
        tFreed += res.freedBytes;
        tRemoved += res.removedFiles;
        tLocked += res.skippedLockedFiles;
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

    if (selected.includes('sqlite_vacuum')) {
      const compactRes = this.sqlite.compactDatabase();
      details.push({
        target: 'sqlite_vacuum',
        freedBytes: compactRes.freedBytes,
        removedFiles: 0,
        skippedLockedFiles: 0,
      });
      freedBytes += compactRes.freedBytes;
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

  async runUltraSlimCleanup(): Promise<StorageCleanupResult> {
    const baseResult = await this.cleanupStorage([
      'chrome_cache',
      'temp_files',
      'models_cache',
      'backups',
      'sqlite_vacuum',
    ]);

    let auxFreed = 0;
    let auxRemoved = 0;
    let auxLocked = 0;
    for (const auxDir of this.getAuxiliaryProfileDirs()) {
      if (!fs.existsSync(auxDir)) continue;
      const entries = await fs.promises.readdir(auxDir, { withFileTypes: true }).catch(() => []);
      for (const entry of entries) {
        const res = await this.removeEntryRecursive(path.join(auxDir, entry.name));
        auxFreed += res.freedBytes;
        auxRemoved += res.removedFiles;
        auxLocked += res.skippedLockedFiles;
      }
    }

    const chromeDetail = baseResult.details.find((d) => d.target === 'chrome_cache');
    if (chromeDetail) {
      chromeDetail.freedBytes += auxFreed;
      chromeDetail.removedFiles += auxRemoved;
      chromeDetail.skippedLockedFiles += auxLocked;
    }

    return {
      freedBytes: baseResult.freedBytes + auxFreed,
      removedFiles: baseResult.removedFiles + auxRemoved,
      skippedLockedFiles: baseResult.skippedLockedFiles + auxLocked,
      details: baseResult.details,
    };
  }
}
