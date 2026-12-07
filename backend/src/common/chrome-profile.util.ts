import { BadRequestException } from '@nestjs/common';
import * as fs from 'fs';
import * as path from 'path';

/**
 * Chromium CLI flags that permanently cap browser disk & media cache sizes (10 MB disk / 5 MB media)
 * and disable background component/model downloads while keeping cookies, logins, and IndexedDB 100% intact.
 */
export const CHROME_CACHE_CAP_ARGS: readonly string[] = [
  '--disk-cache-size=10485760',
  '--media-cache-size=5242880',
  '--disable-gpu-shader-disk-cache',
  '--disable-component-update',
  '--disable-domain-reliability',
  '--disable-breakpad',
  '--disable-client-side-phishing-detection',
  '--disable-sync',
  '--metrics-recording-only',
  '--no-pings',
];

/**
 * Chromium CLI flags that prevent Windows 11 EcoQoS / Efficiency Mode and occlusion
 * throttling from freezing background DevTools sessions during 24/7 operation.
 */
export const CHROME_ANTI_THROTTLE_ARGS: readonly string[] = [
  '--remote-debugging-address=127.0.0.1',
  '--remote-allow-origins=*',
  '--disable-background-timer-throttling',
  '--disable-backgrounding-occluded-windows',
  '--disable-renderer-backgrounding',
  '--disable-ipc-flooding-protection',
  '--disable-features=CalculateNativeWinOcclusion,IntensiveWakeUpThrottling,UseEcoQoSForBackgroundProcess',
];

export type Chrome9222Reason =
  | 'ready'
  | 'not_running'
  | 'hidden_or_headless_process';

export interface Chrome9222TabSummary {
  id: string;
  title: string;
  url: string;
  type: string;
}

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
  const cwd = process.cwd();
  const baseName = path.basename(cwd).toLowerCase();
  if (
    baseName !== 'backend' &&
    fs.existsSync(path.join(cwd, 'backend', 'package.json'))
  ) {
    return path.resolve(cwd, 'backend', folderName);
  }
  return path.resolve(cwd, folderName);
}

export function normalizeCdpUrl(raw?: string): string {
  const clean = (raw || 'http://127.0.0.1:9222').trim().replace(/\/+$/, '');
  return clean || 'http://127.0.0.1:9222';
}

export function extractCdpPort(cdpUrl: string): number {
  try {
    const parsed = new URL(normalizeCdpUrl(cdpUrl));
    const p = Number(parsed.port || '9222');
    return Number.isFinite(p) && p > 0 ? p : 9222;
  } catch {
    return 9222;
  }
}

export function buildWorkingChromeLaunchArgs(params: {
  port: number;
  profileDir: string;
  targetUrl: string;
  left: number;
  top: number;
  width: number;
  height: number;
}): string {
  const safeTargetUrl = (params.targetUrl || 'about:blank').replace(/"/g, '');
  const safeProfileDir = params.profileDir.replace(/"/g, '');
  return [
    `--remote-debugging-port=${params.port}`,
    ...CHROME_ANTI_THROTTLE_ARGS,
    `--user-data-dir="${safeProfileDir}"`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-background-mode',
    ...CHROME_CACHE_CAP_ARGS,
    '--new-window',
    `--window-position=${params.left},${params.top}`,
    `--window-size=${params.width},${params.height}`,
    `"${safeTargetUrl}"`,
  ].join(' ');
}

export function resolveSystemChromeExecutablePathSafe(): string | null {
  const candidates = [
    (process.env.CHROME_PATH || '').trim(),
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    process.env.LOCALAPPDATA
      ? path.join(
          process.env.LOCALAPPDATA,
          'Google',
          'Chrome',
          'Application',
          'chrome.exe',
        )
      : '',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    process.env.LOCALAPPDATA
      ? path.join(
          process.env.LOCALAPPDATA,
          'Microsoft',
          'Edge',
          'Application',
          'msedge.exe',
        )
      : '',
  ].filter(Boolean);

  for (const exe of candidates) {
    if (fs.existsSync(exe)) return exe;
  }
  return null;
}

export function resolveSystemChromeExecutablePath(): string {
  const found = resolveSystemChromeExecutablePathSafe();
  if (found) return found;
  throw new BadRequestException(
    'Không tìm thấy Google Chrome hoặc Microsoft Edge trên máy. Vui lòng cài đặt Google Chrome hoặc cấu hình biến môi trường CHROME_PATH.',
  );
}

export function findChromeExecutableSafe(): string | null {
  return resolveSystemChromeExecutablePathSafe();
}

export function findChromeExecutable(): string {
  return resolveSystemChromeExecutablePath();
}

export function cleanProfileSingletonLocks(profileDir?: string): string[] {
  const removed: string[] = [];
  if (!profileDir || !fs.existsSync(profileDir)) return removed;
  for (const name of [
    'SingletonLock',
    'SingletonSocket',
    'SingletonCookie',
    'DevToolsActivePort',
  ]) {
    const target = path.join(profileDir, name);
    try {
      if (fs.existsSync(target)) {
        fs.unlinkSync(target);
        removed.push(name);
      }
    } catch {
      // Bỏ qua nếu file đang bị khóa
    }
  }
  return removed;
}
