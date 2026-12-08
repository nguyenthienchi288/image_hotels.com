import { Injectable } from '@nestjs/common';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import sharp from 'sharp';
import {
  OtaChannelKey,
  OtaManifestChannelEntry,
  OtaManifestRequestDto,
  OtaManifestResult,
} from './media-hub.types';
import { resolveMediaTargetDir, walkMediaImages } from './media-optimizer.service';

const ALL_OTA_CHANNELS: OtaChannelKey[] = [
  'agoda',
  'booking',
  'expedia',
  'airbnb',
  'direct_web',
];

function inferRoomCategory(relPath: string): string {
  const parts = relPath.split(/[\\/]/).filter(Boolean);
  if (parts.length > 1) return parts[0];
  const base = path.basename(relPath, path.extname(relPath));
  return base.replace(/[_-]\d+(_ai)?$/i, '') || 'general';
}

function escapeCsvCell(val: string | number): string {
  const s = String(val ?? '');
  if (/[",\r\n]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

@Injectable()
export class OtaManifestService {
  async buildManifestBuffers(
    targetDir: string,
    dto: Partial<OtaManifestRequestDto> = {},
  ): Promise<{
    jsonBuffer: Buffer;
    csvBuffer: Buffer;
    totalImages: number;
    channels: OtaChannelKey[];
    previewEntries: OtaManifestChannelEntry[];
    hotelName: string;
    propertyId: string;
  }> {
    const images = await walkMediaImages(targetDir);
    const hotelName = (dto.hotelName || path.basename(targetDir)).trim();
    const propertyId = (dto.propertyId || '').trim();
    const baseUrl = (dto.publicBaseUrl || '').trim().replace(/\/+$/, '');
    const webDir = path.join(targetDir, 'web_optimized');

    const baseAssets: Array<{
      relPath: string;
      otaFileName: string;
      webpFileName: string | null;
      category: string;
      width: number;
      height: number;
      sizeBytes: number;
      sha256: string;
      publicUrl: string;
      webpUrl: string | null;
    }> = [];

    for (const fullPath of images) {
      const rel = path.relative(targetDir, fullPath).split(path.sep).join('/');
      const buf = await fs.promises.readFile(fullPath);
      const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
      const meta = await sharp(buf, { failOn: 'none' })
        .metadata()
        .catch(() => ({ width: 0, height: 0 }));

      const relNoExt = rel.replace(/\.[^/.]+$/, '');
      const candidateWebp = path.join(webDir, `${relNoExt}.webp`);
      const hasWebp = fs.existsSync(candidateWebp);
      const webpRel = hasWebp ? `web_optimized/${relNoExt}.webp` : null;

      const publicUrl = baseUrl
        ? `${baseUrl}/${encodeURI(rel)}`
        : `/downloads/${encodeURI(`${path.basename(targetDir)}/${rel}`)}`;
      const webpUrl = webpRel
        ? baseUrl
          ? `${baseUrl}/${encodeURI(webpRel)}`
          : `/downloads/${encodeURI(`${path.basename(targetDir)}/${webpRel}`)}`
        : null;

      baseAssets.push({
        relPath: rel,
        otaFileName: path.basename(fullPath),
        webpFileName: webpRel,
        category: inferRoomCategory(rel),
        width: meta.width || 0,
        height: meta.height || 0,
        sizeBytes: buf.length,
        sha256,
        publicUrl,
        webpUrl,
      });
    }

    const channelEntries: Record<OtaChannelKey, OtaManifestChannelEntry[]> = {
      agoda: [],
      booking: [],
      expedia: [],
      airbnb: [],
      direct_web: [],
    };

    const allRows: OtaManifestChannelEntry[] = [];
    for (const channel of ALL_OTA_CHANNELS) {
      baseAssets.forEach((asset, idx) => {
        const entry: OtaManifestChannelEntry = {
          channel,
          recommendedOrder: idx + 1,
          category: asset.category,
          otaFileName: asset.relPath,
          webpFileName: asset.webpFileName,
          width: asset.width,
          height: asset.height,
          sizeBytes: asset.sizeBytes,
          sha256: asset.sha256,
          publicUrl: asset.publicUrl,
          webpUrl: asset.webpUrl,
        };
        channelEntries[channel].push(entry);
        allRows.push(entry);
      });
    }

    const manifestPayload = {
      schemaVersion: '1.0',
      generatedAt: new Date().toISOString(),
      hotelName,
      propertyId,
      targetDir,
      totalImages: baseAssets.length,
      channels: channelEntries,
    };

    const csvHeader = [
      'channel',
      'recommendedOrder',
      'category',
      'otaFileName',
      'webpFileName',
      'width',
      'height',
      'sizeBytes',
      'sha256',
      'publicUrl',
      'webpUrl',
    ].join(',');
    const csvLines = allRows.map((r) =>
      [
        escapeCsvCell(r.channel),
        escapeCsvCell(r.recommendedOrder),
        escapeCsvCell(r.category),
        escapeCsvCell(r.otaFileName),
        escapeCsvCell(r.webpFileName || ''),
        escapeCsvCell(r.width),
        escapeCsvCell(r.height),
        escapeCsvCell(r.sizeBytes),
        escapeCsvCell(r.sha256),
        escapeCsvCell(r.publicUrl),
        escapeCsvCell(r.webpUrl || ''),
      ].join(','),
    );

    return {
      jsonBuffer: Buffer.from(JSON.stringify(manifestPayload, null, 2), 'utf8'),
      csvBuffer: Buffer.from([csvHeader, ...csvLines].join('\n'), 'utf8'),
      totalImages: baseAssets.length,
      channels: ALL_OTA_CHANNELS,
      previewEntries: allRows.slice(0, 25),
      hotelName,
      propertyId,
    };
  }

  async generateManifest(
    dto: OtaManifestRequestDto,
  ): Promise<OtaManifestResult> {
    const targetDir = resolveMediaTargetDir(
      dto.hotelFolder,
      dto.localFolderPath,
    );
    const built = await this.buildManifestBuffers(targetDir, dto);
    const outputJsonPath = path.join(targetDir, 'ota-manifest.json');
    const outputCsvPath = path.join(targetDir, 'ota-manifest.csv');

    await fs.promises.writeFile(outputJsonPath, built.jsonBuffer);
    await fs.promises.writeFile(outputCsvPath, built.csvBuffer);

    return {
      ok: true,
      hotelName: built.hotelName,
      propertyId: built.propertyId,
      targetDir,
      outputJsonPath,
      outputCsvPath,
      totalImages: built.totalImages,
      channels: built.channels,
      previewEntries: built.previewEntries,
    };
  }
}
