import { Injectable, Logger } from '@nestjs/common';
import { spawn } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { resolveWorkspaceOutputDir } from '../common/workspace-paths.util';
import {
  FolderInspectResult,
  FolderSubfolderSummary,
  NativeFolderPickResponse,
  ResolveDroppedFolderDto,
  ResolveDroppedFolderResult,
  isSupportedImageExt,
  isSystemJunkName,
} from './folder-ops.types';

@Injectable()
export class NativeFolderPickerService {
  private readonly logger = new Logger(NativeFolderPickerService.name);

  async inspectDirectory(folderPath: string): Promise<FolderInspectResult> {
    const resolved = path.resolve(folderPath);
    const folderName = path.basename(resolved);
    const downloadsRoot = path.resolve(resolveWorkspaceOutputDir(false));
    const isInsideDownloads =
      process.platform === 'win32'
        ? path.dirname(resolved).toLowerCase() === downloadsRoot.toLowerCase()
        : path.dirname(resolved) === downloadsRoot;

    const entries = await fs.promises
      .readdir(resolved, { withFileTypes: true })
      .catch(() => [] as fs.Dirent[]);

    let imageCount = 0;
    let nonJpgImageCount = 0;
    let totalSizeBytes = 0;
    const subfolders: FolderSubfolderSummary[] = [];

    const walkImages = async (
      dir: string,
    ): Promise<{ count: number; nonJpg: number; bytes: number }> => {
      let count = 0;
      let nonJpg = 0;
      let bytes = 0;
      const children = await fs.promises
        .readdir(dir, { withFileTypes: true })
        .catch(() => [] as fs.Dirent[]);
      for (const child of children) {
        if (isSystemJunkName(child.name)) continue;
        const full = path.join(dir, child.name);
        if (child.isDirectory()) {
          const nested = await walkImages(full);
          count += nested.count;
          nonJpg += nested.nonJpg;
          bytes += nested.bytes;
        } else if (child.isFile()) {
          const ext = path.extname(child.name).toLowerCase();
          if (isSupportedImageExt(ext)) {
            count += 1;
            if (ext !== '.jpg') nonJpg += 1;
            const st = await fs.promises.stat(full).catch(() => null);
            if (st) bytes += st.size;
          }
        }
      }
      return { count, nonJpg, bytes };
    };

    for (const entry of entries) {
      if (isSystemJunkName(entry.name)) continue;
      const full = path.join(resolved, entry.name);
      if (entry.isDirectory()) {
        const stats = await walkImages(full);
        imageCount += stats.count;
        nonJpgImageCount += stats.nonJpg;
        totalSizeBytes += stats.bytes;
        subfolders.push({
          name: entry.name,
          relativePath: entry.name,
          imageCount: stats.count,
        });
      } else if (entry.isFile()) {
        const ext = path.extname(entry.name).toLowerCase();
        if (isSupportedImageExt(ext)) {
          imageCount += 1;
          if (ext !== '.jpg') nonJpgImageCount += 1;
          const st = await fs.promises.stat(full).catch(() => null);
          if (st) totalSizeBytes += st.size;
        }
      }
    }

    subfolders.sort((a, b) => a.name.localeCompare(b.name, 'vi', { numeric: true }));

    return {
      path: resolved,
      name: folderName,
      subfolderCount: subfolders.length,
      imageCount,
      nonJpgImageCount,
      totalSizeBytes,
      subfolders,
      isInsideDownloads,
    };
  }

  async pickNativeFolder(initialDir?: string): Promise<NativeFolderPickResponse> {
    if (process.platform !== 'win32') {
      return {
        cancelled: true,
        path: '',
        name: '',
        message: 'Hộp thoại chọn thư mục hệ thống chỉ khả dụng trên Windows.',
      };
    }

    const defaultInitial =
      initialDir && fs.existsSync(initialDir)
        ? path.resolve(initialDir)
        : path.join(os.homedir(), 'Downloads');
    const escapedInit = defaultInitial.replace(/'/g, "''");

    const psScript = [
      "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8",
      "Add-Type -AssemblyName System.Windows.Forms",
      "$owner = New-Object System.Windows.Forms.Form",
      "$owner.TopMost = $true",
      "$owner.StartPosition = 'Manual'",
      "$owner.Location = New-Object System.Drawing.Point(-32000, -32000)",
      "$owner.Size = New-Object System.Drawing.Size(1, 1)",
      "$owner.ShowInTaskbar = $false",
      "$owner.Show()",
      "$owner.Activate()",
      "$dialog = New-Object System.Windows.Forms.FolderBrowserDialog",
      "$dialog.Description = 'Chọn thư mục gốc chứa bộ ảnh khách sạn'",
      "$dialog.UseDescriptionForTitle = $true",
      "$dialog.ShowNewFolderButton = $true",
      `if (Test-Path -LiteralPath '${escapedInit}') { $dialog.SelectedPath = '${escapedInit}' }`,
      "$result = $dialog.ShowDialog($owner)",
      "$owner.Close()",
      "$owner.Dispose()",
      "if ($result -eq [System.Windows.Forms.DialogResult]::OK -and $dialog.SelectedPath) { Write-Output $dialog.SelectedPath }",
    ].join('\n');

    const encoded = Buffer.from(psScript, 'utf16le').toString('base64');

    const selectedPath = await new Promise<string>((resolve, reject) => {
      const child = spawn(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-STA', '-EncodedCommand', encoded],
        { windowsHide: true },
      );

      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (chunk: Buffer) => {
        stdout += chunk.toString('utf8');
      });
      child.stderr.on('data', (chunk: Buffer) => {
        stderr += chunk.toString('utf8');
      });
      child.on('error', (err) => reject(err));
      child.on('close', (code) => {
        if (code !== 0 && stderr.trim()) {
          this.logger.warn(`FolderBrowserDialog cảnh báo: ${stderr.trim()}`);
        }
        resolve(stdout.trim());
      });
    });

    if (!selectedPath || !fs.existsSync(selectedPath)) {
      return {
        cancelled: true,
        path: '',
        name: '',
        message: 'Người dùng đã hủy chọn thư mục.',
      };
    }

    const inspect = await this.inspectDirectory(selectedPath);
    return {
      cancelled: false,
      path: inspect.path,
      name: inspect.name,
      inspect,
    };
  }

  async resolveDroppedFolderPath(
    dto: ResolveDroppedFolderDto,
  ): Promise<ResolveDroppedFolderResult> {
    const rootFolderName = (dto?.rootFolderName || '').trim();
    const samples = Array.isArray(dto?.sampleFiles)
      ? dto.sampleFiles.filter(
          (s) => s && typeof s.relativePath === 'string' && typeof s.sizeBytes === 'number',
        )
      : [];

    if (!rootFolderName || samples.length === 0) {
      return {
        resolved: false,
        message:
          'Không đủ thông tin chữ ký tệp để tự nhận diện đường dẫn thư mục thật.',
      };
    }

    const home = os.homedir();
    const searchRoots = Array.from(
      new Set(
        [
          resolveWorkspaceOutputDir(false),
          path.join(home, 'Downloads'),
          path.join(home, 'Desktop'),
          path.join(home, 'OneDrive', 'Downloads'),
          path.join(home, 'OneDrive', 'Desktop'),
          'C:\\Downloads',
        ].map((p) => path.resolve(p)),
      ),
    ).filter((p) => fs.existsSync(p));

    const candidates: string[] = [];
    const targetLower = rootFolderName.toLowerCase();

    for (const root of searchRoots) {
      const level1 = await fs.promises
        .readdir(root, { withFileTypes: true })
        .catch(() => [] as fs.Dirent[]);
      for (const d1 of level1) {
        if (!d1.isDirectory() || isSystemJunkName(d1.name)) continue;
        const p1 = path.join(root, d1.name);
        if (
          process.platform === 'win32'
            ? d1.name.toLowerCase() === targetLower
            : d1.name === rootFolderName
        ) {
          candidates.push(p1);
        }
        const level2 = await fs.promises
          .readdir(p1, { withFileTypes: true })
          .catch(() => [] as fs.Dirent[]);
        for (const d2 of level2) {
          if (!d2.isDirectory() || isSystemJunkName(d2.name)) continue;
          if (
            process.platform === 'win32'
              ? d2.name.toLowerCase() === targetLower
              : d2.name === rootFolderName
          ) {
            candidates.push(path.join(p1, d2.name));
          }
        }
      }
    }

    const normalizedSamples = samples.slice(0, 5).map((s) => {
      let rel = s.relativePath.replace(/\\/g, '/').replace(/^\/+/, '');
      const prefix = `${rootFolderName}/`;
      if (rel.toLowerCase().startsWith(prefix.toLowerCase())) {
        rel = rel.slice(prefix.length);
      }
      return { rel, sizeBytes: s.sizeBytes };
    });

    for (const candidate of candidates) {
      let allMatched = true;
      for (const sample of normalizedSamples) {
        const fileAbs = path.join(candidate, ...sample.rel.split('/'));
        const st = await fs.promises.stat(fileAbs).catch(() => null);
        if (!st || !st.isFile() || st.size !== sample.sizeBytes) {
          allMatched = false;
          break;
        }
      }
      if (allMatched) {
        const inspect = await this.inspectDirectory(candidate);
        return {
          resolved: true,
          path: inspect.path,
          name: inspect.name,
          inspect,
          matchedBy: 'exact_signature',
          message: `Đã tự động nhận diện đường dẫn thật trên ổ đĩa: ${inspect.path}`,
        };
      }
    }

    return {
      resolved: false,
      message:
        'Chưa khớp được thư mục kéo thả với đường dẫn sẵn có trong Downloads/Desktop. Vui lòng dùng nút Chọn thư mục trên máy.',
    };
  }
}
