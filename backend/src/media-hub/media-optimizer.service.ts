import { BadRequestException, Injectable, Logger, Optional } from '@nestjs/common';
import * as crypto from 'crypto';
import { Response } from 'express';
import * as fs from 'fs';
import * as path from 'path';
import sharp from 'sharp';
import { AsyncJobService } from '../queue/async-job.service';
import { resolveWorkspaceOutputDir } from '../common/workspace-paths.util';
import { FolderOpsService } from '../folder-ops/folder-ops.service';
import { FolderOutputMode } from '../folder-ops/folder-ops.types';
import { InPlaceBackupService } from '../folder-ops/inplace-backup.service';
import { ZipStreamerService } from '../folder-ops/zip-streamer.service';
import { ImageWorkerPoolService } from '../workers/image-worker-pool.service';
import { MediaOptimizeRequestDto, MediaOptimizeResult } from './media-hub.types';
import { OtaManifestService } from './ota-manifest.service';

const SUPPORTED_EXTS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.avif']);

export function resolveMediaTargetDir(
  hotelFolder?: string,
  localFolderPath?: string,
): string {
  const customPath = (localFolderPath || '').trim();
  const folder = (hotelFolder || '').trim();
  const downloadsRoot = resolveWorkspaceOutputDir(true);

  if (customPath) {
    const resolved = path.resolve(customPath);
    if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
      throw new BadRequestException(
        `Local folder path does not exist: ${resolved}`,
      );
    }
    return resolved;
  }

  if (folder) {
    const resolved = path.resolve(downloadsRoot, folder);
    if (!resolved.startsWith(downloadsRoot + path.sep) && resolved !== downloadsRoot) {
      throw new BadRequestException('Invalid hotelFolder path');
    }
    if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
      throw new BadRequestException(`Hotel folder not found: ${folder}`);
    }
    return resolved;
  }

  throw new BadRequestException(
    'Please provide either hotelFolder or localFolderPath',
  );
}

export async function walkMediaImages(rootDir: string): Promise<string[]> {
  const files: string[] = [];
  const stack: string[] = [rootDir];
  while (stack.length > 0) {
    const cur = stack.pop()!;
    const entries = await fs.promises
      .readdir(cur, { withFileTypes: true })
      .catch(() => []);
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const ent of entries) {
      if (
        ent.name.startsWith('.') ||
        ent.name === 'web_optimized' ||
        ent.name === 'ota_ready' ||
        ent.name === '_Duplicates_Backup'
      ) {
        continue;
      }
      const full = path.join(cur, ent.name);
      if (ent.isDirectory()) {
        stack.push(full);
      } else if (ent.isFile()) {
        const ext = path.extname(ent.name).toLowerCase();
        if (SUPPORTED_EXTS.has(ext)) {
          files.push(full);
        }
      }
    }
  }
  return files;
}

@Injectable()
export class MediaOptimizerService {
  private readonly logger = new Logger(MediaOptimizerService.name);

  constructor(
    private readonly workerPool: ImageWorkerPoolService,
    private readonly asyncJob: AsyncJobService,
    @Optional() private readonly folderOps?: FolderOpsService,
    @Optional() private readonly backupService?: InPlaceBackupService,
    @Optional() private readonly zipStreamer?: ZipStreamerService,
    @Optional() private readonly otaManifest?: OtaManifestService,
  ) {}

  async optimizeFolder(
    dto: MediaOptimizeRequestDto,
  ): Promise<MediaOptimizeResult> {
    const startedAt = Date.now();
    const rootFolder = resolveMediaTargetDir(
      dto.hotelFolder,
      dto.localFolderPath,
    );
    const images = await walkMediaImages(rootFolder);
    if (images.length === 0) {
      throw new BadRequestException(
        'No supported images (.jpg, .jpeg, .png, .webp) found in folder',
      );
    }

    const otaOutDir = path.join(rootFolder, 'ota_ready');
    const webOutDir = path.join(rootFolder, 'web_optimized');
    fs.mkdirSync(otaOutDir, { recursive: true });
    fs.mkdirSync(webOutDir, { recursive: true });

    const generateWebp = dto.generateWebp ?? true;
    const generateAvif = Boolean(dto.generateAvif);
    const generateResponsive = Boolean(dto.generateResponsiveWidths);

    this.asyncJob.startJob('media_optimizer', images.length, {
      rootFolder,
      generateWebp,
      generateAvif,
    });

    const resultItems: MediaOptimizeResult['items'] = [];
    let failedCount = 0;
    let totalSourceBytes = 0;
    let totalOtaBytes = 0;
    let totalWebpBytes = 0;
    let finishedEarly = false;

    try {
      for (let i = 0; i < images.length; i++) {
        if (
          this.asyncJob.isFinishEarlyRequested('media_optimizer') ||
          this.asyncJob.isCancelRequested('media_optimizer')
        ) {
          finishedEarly = true;
          break;
        }

        const srcPath = images[i];
        const rel = path.relative(rootFolder, srcPath);
        const relNoExt = rel.replace(/\.[^/.]+$/, '');
        const otaOutPath = path.join(otaOutDir, `${relNoExt}.jpg`);
        const webpOutPath = generateWebp
          ? path.join(webOutDir, `${relNoExt}.webp`)
          : path.join(webOutDir, `${relNoExt}_tmp.webp`);
        const avifOutPath = generateAvif
          ? path.join(webOutDir, `${relNoExt}.avif`)
          : undefined;
        const webp1280Path = generateResponsive
          ? path.join(webOutDir, `${relNoExt}_1280w.webp`)
          : undefined;
        const webp640Path = generateResponsive
          ? path.join(webOutDir, `${relNoExt}_640w.webp`)
          : undefined;

        fs.mkdirSync(path.dirname(otaOutPath), { recursive: true });
        fs.mkdirSync(path.dirname(webpOutPath), { recursive: true });

        try {
          const exported = await this.workerPool.dualExportImage({
            sourcePath: srcPath,
            otaOutPath,
            webpOutPath,
            avifOutPath,
            webp1280Path,
            webp640Path,
            minTargetWidth: dto.minTargetWidth ?? 1600,
            minTargetHeight: dto.minTargetHeight ?? 1000,
            otaQuality: dto.otaQuality ?? 92,
            webpQuality: dto.webpQuality ?? 84,
          });
          if (!generateWebp && fs.existsSync(webpOutPath)) {
            fs.promises.unlink(webpOutPath).catch(() => undefined);
          }
          totalSourceBytes += exported.sourceBytes;
          totalOtaBytes += exported.otaBytes;
          totalWebpBytes += generateWebp ? exported.webpBytes : 0;

          resultItems.push({
            fileName: path.basename(srcPath),
            otaPath: exported.otaPath,
            webpPath: generateWebp ? exported.webpPath : '',
            avifPath: exported.avifPath,
            otaWidth: exported.otaWidth,
            otaHeight: exported.otaHeight,
            otaBytes: exported.otaBytes,
            webpBytes: generateWebp ? exported.webpBytes : 0,
            sourceBytes: exported.sourceBytes,
          });
        } catch (err) {
          failedCount += 1;
          this.logger.warn(
            `Dual-format export failed for ${path.basename(srcPath)}: ${
              err instanceof Error ? err.message : String(err)
            }`,
          );
        }

        if ((i + 1) % 5 === 0 || i + 1 === images.length) {
          this.asyncJob.updateCheckpoint('media_optimizer', i + 1, {
            processedCount: resultItems.length,
            failedCount,
            totalCount: images.length,
          });
        }
      }

      const finalResult: MediaOptimizeResult = {
        ok: true,
        rootFolder,
        otaOutDir,
        webOutDir,
        processedCount: resultItems.length,
        skippedCount: images.length - resultItems.length - failedCount,
        failedCount,
        finishedEarly,
        totalSourceBytes,
        totalOtaBytes,
        totalWebpBytes,
        durationMs: Date.now() - startedAt,
        items: resultItems,
      };
      this.asyncJob.completeJob(
        'media_optimizer',
        {
          ...finalResult,
          items: resultItems.slice(0, 50),
        },
        resultItems.length,
        finishedEarly ? 'finished_early' : 'completed',
      );
      return finalResult;
    } catch (err) {
      this.asyncJob.failJob(
        'media_optimizer',
        err instanceof Error ? err.message : String(err),
      );
      throw err;
    }
  }

  async executeDualOutput(
    dto: MediaOptimizeRequestDto & {
      mode: FolderOutputMode;
      includeManifest?: boolean;
      hotelName?: string;
      propertyId?: string;
      publicBaseUrl?: string;
      zipFileName?: string;
    },
    res?: Response,
  ) {
    const startedAt = Date.now();
    const rootFolder = resolveMediaTargetDir(
      dto.hotelFolder,
      dto.localFolderPath,
    );
    const images = await walkMediaImages(rootFolder);
    if (images.length === 0) {
      throw new BadRequestException(
        'Không tìm thấy ảnh hợp lệ (.jpg, .png, .webp) trong thư mục.',
      );
    }

    const minW = dto.minTargetWidth ?? 1600;
    const minH = dto.minTargetHeight ?? 1000;
    const otaQuality = Math.min(100, Math.max(50, Math.round(dto.otaQuality ?? 92)));
    const webpQuality = Math.min(100, Math.max(40, Math.round(dto.webpQuality ?? 84)));
    const generateWebp = dto.generateWebp ?? true;
    const generateAvif = Boolean(dto.generateAvif);
    const generateResponsive = Boolean(dto.generateResponsiveWidths);

    if (dto.mode === 'zip') {
      if (!this.zipStreamer || !res) {
        throw new BadRequestException('Dịch vụ xuất .ZIP chưa sẵn sàng.');
      }

      const stagingDir = path.join(
        this.zipStreamer.tempZipsDir,
        `media_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
      );
      const otaOutDir = path.join(stagingDir, 'ota_ready');
      const webOutDir = path.join(stagingDir, 'web_optimized');
      await fs.promises.mkdir(otaOutDir, { recursive: true });
      if (generateWebp || generateAvif || generateResponsive) {
        await fs.promises.mkdir(webOutDir, { recursive: true });
      }

      try {
        for (const srcPath of images) {
          const rel = path.relative(rootFolder, srcPath);
          const relNoExt = rel.replace(/\.[^/.]+$/, '');
          const otaOutPath = path.join(otaOutDir, `${relNoExt}.jpg`);
          const webpOutPath = generateWebp
            ? path.join(webOutDir, `${relNoExt}.webp`)
            : path.join(webOutDir, `${relNoExt}_tmp.webp`);

          await fs.promises.mkdir(path.dirname(otaOutPath), { recursive: true });
          await fs.promises.mkdir(path.dirname(webpOutPath), { recursive: true });

          await this.workerPool.dualExportImage({
            sourcePath: srcPath,
            otaOutPath,
            webpOutPath,
            avifOutPath: generateAvif
              ? path.join(webOutDir, `${relNoExt}.avif`)
              : undefined,
            webp1280Path: generateResponsive
              ? path.join(webOutDir, `${relNoExt}_1280w.webp`)
              : undefined,
            webp640Path: generateResponsive
              ? path.join(webOutDir, `${relNoExt}_640w.webp`)
              : undefined,
            minTargetWidth: minW,
            minTargetHeight: minH,
            otaQuality,
            webpQuality,
          });
          if (!generateWebp && fs.existsSync(webpOutPath)) {
            await fs.promises.unlink(webpOutPath).catch(() => undefined);
          }
        }

        const extraMemoryEntries: Array<{
          archiveRelativePath: string;
          content: Buffer;
        }> = [];
        if (dto.includeManifest !== false && this.otaManifest) {
          const built = await this.otaManifest.buildManifestBuffers(rootFolder, {
            hotelName: dto.hotelName,
            propertyId: dto.propertyId,
            publicBaseUrl: dto.publicBaseUrl,
          });
          extraMemoryEntries.push(
            { archiveRelativePath: 'ota-manifest.json', content: built.jsonBuffer },
            { archiveRelativePath: 'ota-manifest.csv', content: built.csvBuffer },
          );
        }

        const folderBase = path.basename(rootFolder);
        await this.zipStreamer.streamDirectoryToResponse(res, stagingDir, {
          zipFileName: dto.zipFileName || `${folderBase}_OTA_Media.zip`,
          zipInnerPrefix: folderBase,
          extraMemoryEntries,
        });
        return;
      } finally {
        await fs.promises
          .rm(stagingDir, { recursive: true, force: true })
          .catch(() => undefined);
      }
    }

    if (!this.folderOps || !this.backupService) {
      throw new BadRequestException('Dịch vụ thao tác thư mục gốc chưa sẵn sàng.');
    }

    const snapshot = await this.backupService.createSnapshot(
      rootFolder,
      'Chuẩn hóa .JPG nét cao Kho Media',
    );

    let processedCount = 0;
    let totalSourceBytes = 0;
    let totalOtaBytes = 0;

    try {
      for (const srcPath of images) {
        const srcBuf = await this.folderOps.readBufferForSharp(srcPath);
        totalSourceBytes += srcBuf.length;

        const meta = await sharp(srcBuf, { failOn: 'none' }).metadata();
        const orient = meta.orientation || 1;
        const srcW =
          orient >= 5 && orient <= 8 ? meta.height || minW : meta.width || minW;
        const srcH =
          orient >= 5 && orient <= 8 ? meta.width || minH : meta.height || minH;
        const targetW = Math.max(minW, srcW);
        const targetH = Math.round((targetW * 9) / 16);

        const otaBuf = await sharp(srcBuf, { failOn: 'none' })
          .rotate()
          .toColorspace('srgb')
          .flatten({ background: '#ffffff' })
          .removeAlpha()
          .resize(targetW, targetH, {
            fit: 'cover',
            position: 'attention',
            kernel: 'lanczos3',
            withoutEnlargement: srcW >= targetW && srcH >= targetH,
          })
          .sharpen({ sigma: 0.75, m1: 0.5, m2: 1.5 })
          .jpeg({
            quality: otaQuality,
            mozjpeg: true,
            chromaSubsampling: '4:4:4',
          })
          .toBuffer();

        const rawExt = path.extname(srcPath);
        const stem = rawExt
          ? path.basename(srcPath).slice(0, -rawExt.length)
          : path.basename(srcPath);
        const targetJpgPath = path.join(path.dirname(srcPath), `${stem}.jpg`);

        await this.folderOps.writeFileAtomic(targetJpgPath, otaBuf);
        if (
          path.resolve(targetJpgPath).toLowerCase() !==
          path.resolve(srcPath).toLowerCase()
        ) {
          await this.folderOps.withWindowsFileLockRetry(
            () => fs.promises.unlink(srcPath),
            `xóa ảnh nguồn cũ ${path.basename(srcPath)}`,
          );
        }

        totalOtaBytes += otaBuf.length;
        processedCount += 1;
      }

      if (dto.includeManifest && this.otaManifest) {
        await this.otaManifest.generateManifest({
          localFolderPath: rootFolder,
          hotelName: dto.hotelName,
          propertyId: dto.propertyId,
          publicBaseUrl: dto.publicBaseUrl,
        });
      }

      return {
        ok: true,
        mode: 'inplace' as const,
        snapshotId: snapshot.snapshotId,
        rootFolder,
        processedCount,
        totalSourceBytes,
        totalOtaBytes,
        durationMs: Date.now() - startedAt,
        message: `Đã chuẩn hóa .JPG nét cao cho ${processedCount} ảnh trực tiếp trong thư mục gốc.`,
      };
    } catch (err) {
      await this.backupService
        .rollbackSnapshot(snapshot.snapshotId)
        .catch(() => undefined);
      throw err;
    }
  }
}
