import * as path from 'path';

/**
 * Chromium CLI flags that cap browser disk & media cache sizes (~150 MB max total)
 * while keeping cookies, logins, and IndexedDB session data 100% intact.
 */
export const CHROME_CACHE_CAP_ARGS: readonly string[] = [
  '--disk-cache-size=104857600',
  '--media-cache-size=52428800',
  '--disable-gpu-shader-disk-cache',
];

/**
 * Resolves persistent Chrome profile directory. Uses `APP_DATA_DIR` if explicitly
 * configured, otherwise defaults to workspace-local folder so existing login sessions
 * stay preserved.
 */
export function resolveAppProfileDir(folderName: string): string {
  const customRoot = (process.env.APP_DATA_DIR || '').trim();
  if (customRoot) {
    return path.resolve(customRoot, folderName);
  }
  return path.resolve(process.cwd(), folderName);
}
