import * as fs from 'fs';
import * as path from 'path';
import { resolveBackendDataDir } from '../database/sqlite.service';

export interface WorkspaceOutputDirInfo {
  workspaceOutputDir: string;
  defaultDownloadsDir: string;
  isExternal: boolean;
}

interface WorkspacePathsConfigFile {
  workspaceOutputDir?: string;
}

export function resolveBackendRootDir(): string {
  const cwd = process.cwd();
  if (path.basename(cwd).toLowerCase() === 'backend') {
    return cwd;
  }
  const nested = path.join(cwd, 'backend');
  if (fs.existsSync(path.join(nested, 'package.json'))) {
    return nested;
  }
  return path.resolve(__dirname, '..', '..');
}

export function getDefaultDownloadsDir(): string {
  return path.resolve(resolveBackendRootDir(), 'downloads');
}

function getWorkspacePathsConfigFile(): string {
  return path.join(resolveBackendDataDir(), 'workspace-paths.json');
}

function readPersistedWorkspaceOutputDir(): string {
  const configPath = getWorkspacePathsConfigFile();
  if (!fs.existsSync(configPath)) return '';
  try {
    const raw = fs.readFileSync(configPath, 'utf8');
    const parsed = JSON.parse(raw) as WorkspacePathsConfigFile;
    const val = (parsed?.workspaceOutputDir || '').trim();
    if (!val || !path.isAbsolute(val)) return '';
    return path.resolve(val);
  } catch {
    return '';
  }
}

export function resolveWorkspaceOutputDir(ensureExists = false): string {
  const persisted = readPersistedWorkspaceOutputDir();
  const envConfigured = (process.env.WORKSPACE_OUTPUT_DIR || '').trim();
  const resolved =
    persisted ||
    (envConfigured && path.isAbsolute(envConfigured)
      ? path.resolve(envConfigured)
      : getDefaultDownloadsDir());

  if (ensureExists) {
    fs.mkdirSync(resolved, { recursive: true });
  }
  return resolved;
}

export function getWorkspaceOutputDirInfo(): WorkspaceOutputDirInfo {
  const defaultDownloadsDir = getDefaultDownloadsDir();
  const workspaceOutputDir = resolveWorkspaceOutputDir(false);
  return {
    workspaceOutputDir,
    defaultDownloadsDir,
    isExternal:
      path.resolve(workspaceOutputDir).toLowerCase() !==
      path.resolve(defaultDownloadsDir).toLowerCase(),
  };
}

export function setWorkspaceOutputDir(
  rawDir: string | null,
): WorkspaceOutputDirInfo {
  const defaultDownloadsDir = getDefaultDownloadsDir();
  const trimmed = (rawDir || '').trim();
  const configPath = getWorkspacePathsConfigFile();

  if (!trimmed) {
    try {
      if (fs.existsSync(configPath)) {
        fs.unlinkSync(configPath);
      }
    } catch {
      // Bỏ qua nếu không thể xóa file cấu hình cũ
    }
    delete process.env.WORKSPACE_OUTPUT_DIR;
    fs.mkdirSync(defaultDownloadsDir, { recursive: true });
    return {
      workspaceOutputDir: defaultDownloadsDir,
      defaultDownloadsDir,
      isExternal: false,
    };
  }

  if (!path.isAbsolute(trimmed)) {
    throw new Error(
      'Đường dẫn WORKSPACE_OUTPUT_DIR phải là đường dẫn tuyệt đối (ví dụ C:\\HotelsSuite_Downloads).',
    );
  }

  const resolved = path.resolve(trimmed);
  fs.mkdirSync(resolved, { recursive: true });
  fs.mkdirSync(path.dirname(configPath), { recursive: true });
  fs.writeFileSync(
    configPath,
    JSON.stringify({ workspaceOutputDir: resolved }, null, 2),
    'utf8',
  );
  process.env.WORKSPACE_OUTPUT_DIR = resolved;

  return {
    workspaceOutputDir: resolved,
    defaultDownloadsDir,
    isExternal:
      resolved.toLowerCase() !==
      path.resolve(defaultDownloadsDir).toLowerCase(),
  };
}
