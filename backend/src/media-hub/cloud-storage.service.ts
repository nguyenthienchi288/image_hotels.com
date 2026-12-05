import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { SqliteService } from '../database/sqlite.service';
import { AsyncJobService } from '../queue/async-job.service';
import {
  CloudStorageConfigDto,
  CloudStorageConfigMasked,
  CloudUploadRequestDto,
  CloudUploadResult,
} from './media-hub.types';
import { resolveMediaTargetDir, walkMediaImages } from './media-optimizer.service';

const CLOUD_CONFIG_KV_KEY = 'media_hub_cloud_config';

function sha256Hex(data: Buffer | string): string {
  return crypto.createHash('sha256').update(data).digest('hex');
}

function hmacSha256(key: Buffer | string, data: string): Buffer {
  return crypto.createHmac('sha256', key).update(data, 'utf8').digest();
}

function encodeRfc3986Path(rawPath: string): string {
  return rawPath
    .split('/')
    .map((seg) => encodeURIComponent(seg))
    .join('/');
}

@Injectable()
export class CloudStorageService {
  private readonly logger = new Logger(CloudStorageService.name);

  constructor(
    private readonly sqlite: SqliteService,
    private readonly asyncJob: AsyncJobService,
  ) {}

  private readRawConfig(): CloudStorageConfigDto | null {
    const stored = this.sqlite.getKv<CloudStorageConfigDto>(
      CLOUD_CONFIG_KV_KEY,
    );
    if (!stored || !stored.endpoint || !stored.bucket || !stored.accessKeyId) {
      return null;
    }
    return stored;
  }

  getMaskedConfig(): CloudStorageConfigMasked {
    const raw = this.readRawConfig();
    if (!raw) {
      return {
        configured: false,
        provider: 'r2',
        endpoint: '',
        region: 'auto',
        bucket: '',
        accessKeyIdMasked: '',
        hasSecretKey: false,
        publicBaseUrl: '',
        prefix: 'hotels-media',
      };
    }
    const ak = raw.accessKeyId || '';
    const maskedAk =
      ak.length > 6 ? `${ak.slice(0, 4)}***${ak.slice(-3)}` : ak ? '***' : '';
    return {
      configured: Boolean(raw.secretAccessKey && raw.endpoint && raw.bucket),
      provider: raw.provider || 'r2',
      endpoint: raw.endpoint,
      region: raw.region || 'auto',
      bucket: raw.bucket,
      accessKeyIdMasked: maskedAk,
      hasSecretKey: Boolean(raw.secretAccessKey),
      publicBaseUrl: raw.publicBaseUrl || '',
      prefix: raw.prefix || 'hotels-media',
    };
  }

  saveConfig(dto: Partial<CloudStorageConfigDto>): CloudStorageConfigMasked {
    const prev = this.readRawConfig();
    const merged: CloudStorageConfigDto = {
      provider: dto.provider || prev?.provider || 'r2',
      endpoint: (dto.endpoint ?? prev?.endpoint ?? '').trim().replace(/\/+$/, ''),
      region: (dto.region ?? prev?.region ?? 'auto').trim() || 'auto',
      bucket: (dto.bucket ?? prev?.bucket ?? '').trim(),
      accessKeyId: (dto.accessKeyId ?? prev?.accessKeyId ?? '').trim(),
      secretAccessKey: (dto.secretAccessKey || prev?.secretAccessKey || '').trim(),
      publicBaseUrl: (dto.publicBaseUrl ?? prev?.publicBaseUrl ?? '')
        .trim()
        .replace(/\/+$/, ''),
      prefix: (dto.prefix ?? prev?.prefix ?? 'hotels-media')
        .trim()
        .replace(/^\/+|\/+$/g, ''),
    };

    if (!merged.endpoint || !merged.bucket || !merged.accessKeyId) {
      throw new BadRequestException(
        'endpoint, bucket, and accessKeyId are required',
      );
    }

    this.sqlite.setKv(CLOUD_CONFIG_KV_KEY, merged);
    this.logger.log(
      `Saved Cloud Storage config (${merged.provider} bucket=${merged.bucket})`,
    );
    return this.getMaskedConfig();
  }

  private async signAndPutObject(
    cfg: CloudStorageConfigDto,
    objectKey: string,
    body: Buffer,
    contentType: string,
    payloadHashHex: string,
  ): Promise<{ ok: boolean; status: number; error?: string }> {
    const parsedEndpoint = new URL(cfg.endpoint);
    const host = parsedEndpoint.host;
    const basePath =
      parsedEndpoint.pathname && parsedEndpoint.pathname !== '/'
        ? parsedEndpoint.pathname.replace(/\/+$/, '')
        : '';
    const canonicalUri = encodeRfc3986Path(
      `${basePath}/${cfg.bucket}/${objectKey}`.replace(/\/+/g, '/'),
    );
    const targetUrl = `${parsedEndpoint.protocol}//${host}${canonicalUri}`;

    const now = new Date();
    const amzDate = now
      .toISOString()
      .replace(/[:-]|\.\d{3}/g, '');
    const dateStamp = amzDate.slice(0, 8);
    const region = cfg.region || 'auto';
    const service = 's3';

    const canonicalHeaders =
      `host:${host}\n` +
      `x-amz-content-sha256:${payloadHashHex}\n` +
      `x-amz-date:${amzDate}\n`;
    const signedHeaders = 'host;x-amz-content-sha256;x-amz-date';

    const canonicalRequest = [
      'PUT',
      canonicalUri,
      '',
      canonicalHeaders,
      signedHeaders,
      payloadHashHex,
    ].join('\n');

    const credentialScope = `${dateStamp}/${region}/${service}/aws4_request`;
    const stringToSign = [
      'AWS4-HMAC-SHA256',
      amzDate,
      credentialScope,
      sha256Hex(canonicalRequest),
    ].join('\n');

    const kDate = hmacSha256(`AWS4${cfg.secretAccessKey}`, dateStamp);
    const kRegion = hmacSha256(kDate, region);
    const kService = hmacSha256(kRegion, service);
    const kSigning = hmacSha256(kService, 'aws4_request');
    const signature = crypto
      .createHmac('sha256', kSigning)
      .update(stringToSign, 'utf8')
      .digest('hex');

    const authorization =
      `AWS4-HMAC-SHA256 Credential=${cfg.accessKeyId}/${credentialScope}, ` +
      `SignedHeaders=${signedHeaders}, Signature=${signature}`;

    const resp = await fetch(targetUrl, {
      method: 'PUT',
      headers: {
        Host: host,
        'Content-Type': contentType,
        'x-amz-date': amzDate,
        'x-amz-content-sha256': payloadHashHex,
        Authorization: authorization,
      },
      body: new Uint8Array(body),
    });

    if (!resp.ok) {
      const errText = await resp.text().catch(() => '');
      return {
        ok: false,
        status: resp.status,
        error: `HTTP ${resp.status}: ${errText.slice(0, 200)}`,
      };
    }
    return { ok: true, status: resp.status };
  }

  private detectMimeType(filePath: string): string {
    const ext = path.extname(filePath).toLowerCase();
    if (ext === '.webp') return 'image/webp';
    if (ext === '.avif') return 'image/avif';
    if (ext === '.png') return 'image/png';
    return 'image/jpeg';
  }

  async uploadFolder(dto: CloudUploadRequestDto): Promise<CloudUploadResult> {
    const startedAt = Date.now();
    const dryRun = Boolean(dto.dryRun);
    const cfg = this.readRawConfig();
    if (!dryRun && (!cfg || !cfg.secretAccessKey)) {
      throw new BadRequestException(
        'Cloud Storage (S3/R2) is not configured yet. Save endpoint, bucket, accessKeyId, and secretAccessKey first.',
      );
    }

    const rootDir = resolveMediaTargetDir(
      dto.hotelFolder,
      dto.localFolderPath,
    );
    const files = await walkMediaImages(rootDir);
    if (dto.includeWebpSubdir) {
      const webDir = path.join(rootDir, 'web_optimized');
      if (fs.existsSync(webDir)) {
        const extra = await walkMediaImages(webDir);
        files.push(...extra);
      }
    }

    this.asyncJob.startJob('cloud_upload', files.length, {
      rootDir,
      dryRun,
    });

    const items: CloudUploadResult['items'] = [];
    let uploadedCount = 0;
    let skippedCachedCount = 0;
    let failedCount = 0;
    let finishedEarly = false;

    const folderSlug = path.basename(rootDir);
    const prefix = (cfg?.prefix || 'hotels-media').replace(/^\/+|\/+$/g, '');

    try {
      for (let i = 0; i < files.length; i++) {
        if (
          this.asyncJob.isFinishEarlyRequested('cloud_upload') ||
          this.asyncJob.isCancelRequested('cloud_upload')
        ) {
          finishedEarly = true;
          break;
        }

        const filePath = files[i];
        const rel = path.relative(rootDir, filePath).split(path.sep).join('/');
        const objectKey = `${prefix}/${folderSlug}/${rel}`.replace(/\/+/g, '/');
        const publicUrl = cfg?.publicBaseUrl
          ? `${cfg.publicBaseUrl}/${objectKey}`
          : undefined;

        const buf = await fs.promises.readFile(filePath);
        const sha = sha256Hex(buf);
        const cacheKey = `${cfg?.bucket || 'dryrun'}:${objectKey}`;
        const cached = this.sqlite.getFileCache<{ sha256: string; uploadedAt: number }>(
          'cloud_upload_sha256_v1',
          cacheKey,
        );

        if (cached && cached.sha256 === sha) {
          skippedCachedCount += 1;
          items.push({
            fileName: path.basename(filePath),
            objectKey,
            sha256: sha,
            status: 'skipped_cached',
            publicUrl,
          });
          continue;
        }

        if (dryRun || !cfg) {
          items.push({
            fileName: path.basename(filePath),
            objectKey,
            sha256: sha,
            status: 'dry_run',
            publicUrl,
          });
          continue;
        }

        try {
          const putRes = await this.signAndPutObject(
            cfg,
            objectKey,
            buf,
            this.detectMimeType(filePath),
            sha,
          );
          if (putRes.ok) {
            uploadedCount += 1;
            this.sqlite.setFileCache('cloud_upload_sha256_v1', cacheKey, {
              sha256: sha,
              uploadedAt: Date.now(),
            });
            items.push({
              fileName: path.basename(filePath),
              objectKey,
              sha256: sha,
              status: 'uploaded',
              publicUrl,
            });
          } else {
            failedCount += 1;
            items.push({
              fileName: path.basename(filePath),
              objectKey,
              sha256: sha,
              status: 'failed',
              error: putRes.error,
            });
          }
        } catch (err) {
          failedCount += 1;
          items.push({
            fileName: path.basename(filePath),
            objectKey,
            sha256: sha,
            status: 'failed',
            error: err instanceof Error ? err.message : String(err),
          });
        }

        if ((i + 1) % 5 === 0 || i + 1 === files.length) {
          this.asyncJob.updateCheckpoint('cloud_upload', i + 1, {
            uploadedCount,
            skippedCachedCount,
            failedCount,
            totalCount: files.length,
          });
        }
      }

      const result: CloudUploadResult = {
        ok: true,
        dryRun,
        uploadedCount,
        skippedCachedCount,
        failedCount,
        finishedEarly,
        durationMs: Date.now() - startedAt,
        items,
      };
      this.asyncJob.completeJob(
        'cloud_upload',
        {
          ...result,
          items: items.slice(0, 50),
        },
        items.length,
        finishedEarly ? 'finished_early' : 'completed',
      );
      return result;
    } catch (err) {
      this.asyncJob.failJob(
        'cloud_upload',
        err instanceof Error ? err.message : String(err),
      );
      throw err;
    }
  }
}
