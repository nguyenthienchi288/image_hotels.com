import { Injectable, Logger } from '@nestjs/common';
import * as fs from 'fs';
import * as path from 'path';
import { FlowFallbackRecord } from './google-flow.types';

@Injectable()
export class FlowFallbackStoreService {
  private readonly logger = new Logger(FlowFallbackStoreService.name);
  private readonly downloadsDir: string;
  private readonly jsonFilePath: string;
  private readonly txtFilePath: string;
  private records: FlowFallbackRecord[] = [];

  constructor() {
    const cwd = process.cwd();
    const isBackendCwd = path.basename(cwd).toLowerCase() === 'backend';
    const hasBackendChild = fs.existsSync(path.join(cwd, 'backend'));
    this.downloadsDir = isBackendCwd
      ? path.resolve(cwd, 'downloads')
      : hasBackendChild
        ? path.resolve(cwd, 'backend', 'downloads')
        : path.resolve(cwd, 'downloads');

    fs.mkdirSync(this.downloadsDir, { recursive: true });
    this.jsonFilePath = path.join(this.downloadsDir, 'flow_fallback_files.json');
    this.txtFilePath = path.join(
      this.downloadsDir,
      'danh_sach_anh_fallback.txt',
    );
    this.loadFromDisk();
  }

  private loadFromDisk() {
    try {
      if (fs.existsSync(this.jsonFilePath)) {
        const raw = fs.readFileSync(this.jsonFilePath, 'utf8');
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          this.records = parsed;
          return;
        }
      }

      // Migrate dữ liệu cũ từ flow_1k_only_files.json nếu có
      const legacyJson = path.join(this.downloadsDir, 'flow_1k_only_files.json');
      if (fs.existsSync(legacyJson)) {
        const rawLegacy = fs.readFileSync(legacyJson, 'utf8');
        const parsedLegacy = JSON.parse(rawLegacy);
        if (Array.isArray(parsedLegacy) && parsedLegacy.length > 0) {
          this.records = parsedLegacy.map((r: any) => ({
            id: r.id || `fb_${Date.now()}`,
            imageName: r.imageName || '',
            collectionName: r.collectionName || 'Google Flow',
            editUrl: r.editUrl || '',
            exportedResolution: '1K',
            savedFileName: r.savedFileName || '',
            reason: r.reason || '',
            timestamp: r.timestamp || new Date().toLocaleString('vi-VN'),
            resolvedTo2K: Boolean(r.upgradedTo2K),
          }));
          this.persistToDisk();
        }
      }
    } catch (err) {
      this.logger.warn(
        `Không đọc được flow_fallback_files.json, khởi tạo danh sách trống: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      this.records = [];
    }
  }

  private persistToDisk() {
    try {
      fs.mkdirSync(this.downloadsDir, { recursive: true });
      fs.writeFileSync(
        this.jsonFilePath,
        JSON.stringify(this.records, null, 2),
        'utf8',
      );

      const count1K = this.records.filter(
        (r) => r.exportedResolution === '1K' && !r.resolvedTo2K,
      ).length;
      const count4K = this.records.filter(
        (r) => r.exportedResolution === '4K',
      ).length;

      const lines: string[] = [
        '========================================================================',
        'DANH SÁCH FILE GOOGLE FLOW XUẤT THAY THẾ (1K / 4K) KHI NGHẼN 2K',
        `Cập nhật lần cuối: ${new Date().toLocaleString('vi-VN')}`,
        `Tổng số bản ghi: ${this.records.length} | Chỉ xuất 1K (chờ lên 2K/4K): ${count1K} | Tải 4K thay thế: ${count4K}`,
        '========================================================================',
        '',
      ];

      this.records.forEach((rec, idx) => {
        const tag = rec.resolvedTo2K
          ? '[ĐÃ LÊN 2K]'
          : rec.exportedResolution === '4K'
            ? '[4K THAY THẾ]'
            : '[CHỈ 1K]';
        lines.push(
          `${idx + 1}. ${tag} ${rec.imageName} | Thư mục: ${rec.collectionName}`,
        );
        lines.push(`   - Độ phân giải đã xuất: ${rec.exportedResolution}`);
        lines.push(`   - File đã lưu: ${rec.savedFileName}`);
        lines.push(`   - Thời gian: ${rec.timestamp}`);
        lines.push(`   - Lý do: ${rec.reason}`);
        lines.push(`   - Link Google Flow: ${rec.editUrl}`);
        lines.push('');
      });

      fs.writeFileSync(this.txtFilePath, lines.join('\r\n'), 'utf8');
    } catch (err) {
      this.logger.error(
        `Lỗi lưu danh sách fallback xuống ổ cứng: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }

  getAll(): FlowFallbackRecord[] {
    return this.records.map((r) => ({ ...r }));
  }

  getPending1KForUpgrade(): FlowFallbackRecord[] {
    return this.records
      .filter((r) => r.exportedResolution === '1K' && !r.resolvedTo2K)
      .map((r) => ({ ...r }));
  }

  upsertFallbackRecord(input: {
    imageName: string;
    collectionName: string;
    editUrl: string;
    exportedResolution: '1K' | '4K';
    savedFileName: string;
    reason: string;
  }): FlowFallbackRecord {
    const nowIso = new Date().toLocaleString('vi-VN');
    const normImg = (input.imageName || '').trim().toLowerCase();
    const normCol = (input.collectionName || '').trim().toLowerCase();
    const normUrl = (input.editUrl || '').trim();

    const existingIdx = this.records.findIndex(
      (r) =>
        (normUrl && r.editUrl === normUrl) ||
        (normImg &&
          r.imageName.trim().toLowerCase() === normImg &&
          r.collectionName.trim().toLowerCase() === normCol),
    );

    if (existingIdx >= 0) {
      const updated: FlowFallbackRecord = {
        ...this.records[existingIdx],
        imageName: input.imageName || this.records[existingIdx].imageName,
        collectionName:
          input.collectionName || this.records[existingIdx].collectionName,
        editUrl: normUrl || this.records[existingIdx].editUrl,
        exportedResolution: input.exportedResolution,
        savedFileName:
          input.savedFileName || this.records[existingIdx].savedFileName,
        reason: input.reason || this.records[existingIdx].reason,
        timestamp: nowIso,
        resolvedTo2K: false,
      };
      this.records[existingIdx] = updated;
      this.persistToDisk();
      return { ...updated };
    }

    const created: FlowFallbackRecord = {
      id: `fb_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      imageName: input.imageName,
      collectionName: input.collectionName || 'Google Flow',
      editUrl: normUrl,
      exportedResolution: input.exportedResolution,
      savedFileName: input.savedFileName,
      reason: input.reason,
      timestamp: nowIso,
      resolvedTo2K: false,
    };
    this.records.unshift(created);
    this.persistToDisk();
    return { ...created };
  }

  updateSavedFileName(
    editUrl: string,
    imageName: string,
    savedFileName: string,
  ): boolean {
    const normUrl = (editUrl || '').trim();
    const normImg = (imageName || '').trim().toLowerCase();
    let changed = false;

    this.records = this.records.map((rec) => {
      const matchByUrl = !!normUrl && rec.editUrl === normUrl;
      const matchByName =
        !!normImg && rec.imageName.trim().toLowerCase() === normImg;
      if ((matchByUrl || matchByName) && rec.savedFileName !== savedFileName) {
        changed = true;
        return { ...rec, savedFileName };
      }
      return rec;
    });

    if (changed) {
      this.persistToDisk();
    }
    return changed;
  }

  markResolvedToHigherRes(
    editUrl: string,
    imageName: string,
    upgradedRes: '2K' | '4K',
    savedFileName?: string,
  ): boolean {
    const normUrl = (editUrl || '').trim();
    const normImg = (imageName || '').trim().toLowerCase();
    let changed = false;

    this.records = this.records.map((rec) => {
      const matchByUrl = !!normUrl && rec.editUrl === normUrl;
      const matchByName =
        !!normImg && rec.imageName.trim().toLowerCase() === normImg;
      if (!matchByUrl && !matchByName) return rec;

      if (upgradedRes === '2K' && !rec.resolvedTo2K) {
        changed = true;
        return {
          ...rec,
          resolvedTo2K: true,
          ...(savedFileName ? { savedFileName } : {}),
        };
      }
      if (upgradedRes === '4K' && rec.exportedResolution === '1K') {
        changed = true;
        return {
          ...rec,
          exportedResolution: '4K',
          resolvedTo2K: false,
          timestamp: new Date().toLocaleString('vi-VN'),
          ...(savedFileName ? { savedFileName } : {}),
        };
      }
      return rec;
    });

    if (changed) {
      this.persistToDisk();
    }
    return changed;
  }

  clearAll(): FlowFallbackRecord[] {
    this.records = [];
    this.persistToDisk();
    return [];
  }
}
