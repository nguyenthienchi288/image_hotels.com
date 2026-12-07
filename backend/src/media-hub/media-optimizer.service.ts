import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import * as fs from 'fs';
import * as path from 'path';
import { AsyncJobService } from '../queue/async-job.service';
import { resolveWorkspaceOutputDir } from '../common/workspace-paths.util';
import { ImageWorkerPoolService } from '../workers/image-worker-pool.service';
import { MediaOptimizeRequestDto, MediaOptimizeResult } from './media-hub.types';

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
}
