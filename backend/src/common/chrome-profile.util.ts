import { BadRequestException } from '@nestjs/common';
import axios from 'axios';
import { execFileSync, spawn } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { chromium, type Browser, type Page } from 'playwright';

/**
 * Chromium CLI flags that cap browser disk & media cache sizes (~150 MB max total)
 * while keeping cookies, logins, and IndexedDB session data 100% intact.
 */
export const CHROME_CACHE_CAP_ARGS: readonly string[] = [
  '--disk-cache-size=104857600',
  '--media-cache-size=52428800',
  '--disable-gpu-shader-disk-cache',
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

export interface Chrome9222Verification {
  alive: boolean;
  visible: boolean;
  isHeadless: boolean;
  cdpUrl: string;
  port: number;
  listeningPid: number | null;
  visibleHwnd: number | null;
  mainWindowHandle: number | null;
  allTabsCount: number;
  pages: Chrome9222TabSummary[];
  reason: Chrome9222Reason;
  desktopInfo?: string;
  browserVersion?: string;
  errorDetail?: string;
}

interface Win32ChromeInspectResult {
  listeningPid: number | null;
  treePids: number[];
  profilePids: number[];
  mainWindowHandle: number | null;
  visibleHwnd: number | null;
  desktopInfo: string;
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
  if (baseName !== 'backend' && fs.existsSync(path.join(cwd, 'backend', 'package.json'))) {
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

export function findChromeExecutableSafe(): string | null {
  const candidates = [
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    process.env.LOCALAPPDATA
      ? path.join(
          process.env.LOCALAPPDATA,
          'Google\\Chrome\\Application\\chrome.exe',
        )
      : '',
  ].filter(Boolean);

  for (const exe of candidates) {
    if (fs.existsSync(exe)) return exe;
  }
  return null;
}

export function findChromeExecutable(): string {
  const found = findChromeExecutableSafe();
  if (found) return found;
  throw new BadRequestException(
    'Khong tim thay Google Chrome tren may. Vui long cai dat Google Chrome hoac tu mo Chrome voi co --remote-debugging-port=9222.',
  );
}

function runPowerShellInlineFile<T>(scriptBody: string, args: string[] = []): T | null {
  if (process.platform !== 'win32') return null;
  const tmpFile = path.join(
    os.tmpdir(),
    `ih-win32-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}.ps1`,
  );
  try {
    fs.writeFileSync(tmpFile, scriptBody, 'utf8');
    const raw = execFileSync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', tmpFile, ...args],
      { encoding: 'utf8', timeout: 8000, stdio: ['ignore', 'pipe', 'pipe'] },
    );
    const jsonLine = raw
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find((l) => l.startsWith('{') && l.endsWith('}'));
    if (!jsonLine) return null;
    return JSON.parse(jsonLine) as T;
  } catch {
    return null;
  } finally {
    try {
      fs.unlinkSync(tmpFile);
    } catch {
      // ignore temp cleanup errors
    }
  }
}

const WIN32_INSPECT_CHROME_PS = `
param([int]$Port, [string]$ProfileDir)
$ErrorActionPreference = 'SilentlyContinue'
$listeningPid = 0

if (Get-Command Get-NetTCPConnection -ErrorAction SilentlyContinue) {
  $conn = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($conn -and $conn.OwningProcess) {
    $listeningPid = [int]$conn.OwningProcess
  }
}
if ($listeningPid -le 0) {
  $netLines = netstat -ano -p tcp | Select-String (":$Port\\s+.*LISTENING\\s+(\\d+)$")
  foreach ($m in $netLines) {
    if ($m.Matches.Count -gt 0) {
      $candPid = [int]$m.Matches[0].Groups[1].Value
      if ($candPid -gt 0) { $listeningPid = $candPid; break }
    }
  }
}

$allChrome = Get-CimInstance Win32_Process -Filter "Name='chrome.exe'" -ErrorAction SilentlyContinue
$treePids = New-Object System.Collections.Generic.HashSet[int]
if ($listeningPid -gt 0) {
  [void]$treePids.Add($listeningPid)
  $changed = $true
  while ($changed) {
    $changed = $false
    foreach ($cp in $allChrome) {
      $cid = [int]$cp.ProcessId
      $ppid = [int]$cp.ParentProcessId
      if ($treePids.Contains($ppid) -and -not $treePids.Contains($cid)) {
        [void]$treePids.Add($cid)
        $changed = $true
      }
    }
  }
}

$profilePids = New-Object System.Collections.Generic.HashSet[int]
$cleanProfile = if ($ProfileDir) { $ProfileDir.Trim().TrimEnd('\', '/').ToLowerInvariant() } else { "" }
if ($cleanProfile.Length -gt 0) {
  foreach ($cp in $allChrome) {
    $cmd = [string]$cp.CommandLine
    if ($cmd -and $cmd.ToLowerInvariant().Contains($cleanProfile)) {
      [void]$profilePids.Add([int]$cp.ProcessId)
    }
  }
}

$combinedSet = New-Object System.Collections.Generic.HashSet[int]
foreach ($x in $treePids) { [void]$combinedSet.Add($x) }
foreach ($x in $profilePids) { [void]$combinedSet.Add($x) }

$src = @"
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;

public static class ChromeWinInspect
{
    public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);
    [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }
    [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);
    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);
    [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);
    [DllImport("user32.dll")] public static extern IntPtr GetThreadDesktop(int dwThreadId);
    [DllImport("kernel32.dll")] public static extern int GetCurrentThreadId();
    [DllImport("user32.dll", SetLastError = true)] public static extern bool GetUserObjectInformation(IntPtr hObj, int nIndex, StringBuilder pvInfo, int nLength, out int lpnLengthNeeded);

    public static string GetDesktopName()
    {
        var sb = new StringBuilder(128);
        int needed;
        GetUserObjectInformation(GetThreadDesktop(GetCurrentThreadId()), 2, sb, 128, out needed);
        return sb.ToString();
    }

    public static long FindVisibleHwnd(int[] targetPids)
    {
        var pidSet = new HashSet<int>(targetPids);
        long found = 0;
        EnumWindows((hWnd, lParam) => {
            uint pid = 0;
            GetWindowThreadProcessId(hWnd, out pid);
            if (!pidSet.Contains((int)pid)) return true;
            if (!IsWindowVisible(hWnd)) return true;
            RECT r;
            if (!GetWindowRect(hWnd, out r)) return true;
            int w = r.Right - r.Left;
            int h = r.Bottom - r.Top;
            if (!IsIconic(hWnd) && (w < 120 || h < 80)) return true;
            found = hWnd.ToInt64();
            return false;
        }, IntPtr.Zero);
        return found;
    }
}
"@
Add-Type -TypeDefinition $src -Language CSharp

[int[]]$pidArray = @()
foreach ($x in $combinedSet) { $pidArray += $x }

[long]$mainHwnd = 0
foreach ($pidVal in $pidArray) {
  $proc = Get-Process -Id $pidVal -ErrorAction SilentlyContinue
  if ($proc -and $proc.MainWindowHandle -ne [IntPtr]::Zero) {
    $mainHwnd = [long]$proc.MainWindowHandle.ToInt64()
    if ($mainHwnd -ne 0) { break }
  }
}

[long]$visibleHwnd = if ($pidArray.Length -gt 0) { [ChromeWinInspect]::FindVisibleHwnd($pidArray) } else { 0 }
$deskName = [ChromeWinInspect]::GetDesktopName()

$outObj = @{
  listeningPid = if ($listeningPid -gt 0) { $listeningPid } else { $null }
  treePids = @($treePids)
  profilePids = @($profilePids)
  mainWindowHandle = if ($mainHwnd -ne 0) { $mainHwnd } else { $null }
  visibleHwnd = if ($visibleHwnd -ne 0) { $visibleHwnd } else { $null }
  desktopInfo = $deskName
}
$outObj | ConvertTo-Json -Compress
`;

const WIN32_ACTIVATE_CHROME_PS = `
param([long]$HwndHint, [string]$CandidatePidsCsv)
$ErrorActionPreference = 'SilentlyContinue'
$src = @"
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;

public static class ChromeWinFocus
{
    public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);
    [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }
    [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);
    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);
    [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);

    public static long FocusBestWindow(long hwndHint, int[] pids)
    {
        IntPtr target = hwndHint > 0 ? new IntPtr(hwndHint) : IntPtr.Zero;
        if (target == IntPtr.Zero && pids != null && pids.Length > 0)
        {
            var pidSet = new HashSet<int>(pids);
            EnumWindows((hWnd, lParam) => {
                uint pid = 0;
                GetWindowThreadProcessId(hWnd, out pid);
                if (!pidSet.Contains((int)pid)) return true;
                if (!IsWindowVisible(hWnd) && !IsIconic(hWnd)) return true;
                RECT r;
                if (!GetWindowRect(hWnd, out r)) return true;
                if (!IsIconic(hWnd) && ((r.Right - r.Left) < 120 || (r.Bottom - r.Top) < 80)) return true;
                target = hWnd;
                return false;
            }, IntPtr.Zero);
        }
        if (target == IntPtr.Zero) return 0;
        if (IsIconic(target)) {
            ShowWindow(target, 9);
        } else {
            ShowWindow(target, 5);
        }
        SetForegroundWindow(target);
        return target.ToInt64();
    }
}
"@
Add-Type -TypeDefinition $src -Language CSharp
[int[]]$candArray = @()
if ($CandidatePidsCsv) {
  foreach ($part in ($CandidatePidsCsv -split ',')) {
    $n = 0
    if ([int]::TryParse($part.Trim(), [ref]$n) -and $n -gt 0) { $candArray += $n }
  }
}
$focused = [ChromeWinFocus]::FocusBestWindow($HwndHint, $candArray)
@{ focusedHwnd = $focused } | ConvertTo-Json -Compress
`;

export function inspectWin32ChromeWindow(
  port: number,
  profileDir?: string,
): Win32ChromeInspectResult {
  if (process.platform !== 'win32') {
    return {
      listeningPid: null,
      treePids: [],
      profilePids: [],
      mainWindowHandle: null,
      visibleHwnd: null,
      desktopInfo: process.platform,
    };
  }
  const res = runPowerShellInlineFile<Win32ChromeInspectResult>(
    WIN32_INSPECT_CHROME_PS,
    [String(port), profileDir || ''],
  );
  return (
    res || {
      listeningPid: null,
      treePids: [],
      profilePids: [],
      mainWindowHandle: null,
      visibleHwnd: null,
      desktopInfo: 'unknown',
    }
  );
}

/**
 * Verifies BOTH CDP reachability (/json/version + /json/list) AND actual OS visible GUI window
 * status (`MainWindowHandle != 0` / `IsWindowVisible` && not `HeadlessChrome`) so callers never
 * report false-positive `connected: true` for hidden or headless background Chrome instances.
 */
export async function verifyRealVisibleChrome9222(
  rawCdpUrl?: string,
  profileDir?: string,
): Promise<Chrome9222Verification> {
  const cdpUrl = normalizeCdpUrl(rawCdpUrl);
  const port = extractCdpPort(cdpUrl);

  let versionData: { Browser?: string; ['User-Agent']?: string } | null = null;
  let pages: Chrome9222TabSummary[] = [];
  let cdpReachable = false;

  try {
    const [verRes, listRes] = await Promise.all([
      axios
        .get<{ Browser?: string; ['User-Agent']?: string }>(
          `${cdpUrl}/json/version`,
          { timeout: 1800 },
        )
        .catch(() => null),
      axios.get<Chrome9222TabSummary[]>(`${cdpUrl}/json/list`, { timeout: 2000 }),
    ]);

    if (listRes && Array.isArray(listRes.data)) {
      cdpReachable = true;
      pages = listRes.data.filter((t) => t.type === 'page');
    }
    if (verRes?.data) {
      versionData = verRes.data;
    }
  } catch {
    cdpReachable = false;
  }

  if (!cdpReachable) {
    return {
      alive: false,
      visible: false,
      isHeadless: false,
      cdpUrl,
      port,
      listeningPid: null,
      visibleHwnd: null,
      mainWindowHandle: null,
      allTabsCount: 0,
      pages: [],
      reason: 'not_running',
    };
  }

  const browserStr = `${versionData?.Browser || ''} ${versionData?.['User-Agent'] || ''}`;
  const isHeadless = /HeadlessChrome/i.test(browserStr);

  if (process.platform !== 'win32') {
    const visible = !isHeadless && pages.length > 0;
    return {
      alive: true,
      visible,
      isHeadless,
      cdpUrl,
      port,
      listeningPid: null,
      visibleHwnd: visible ? 1 : null,
      mainWindowHandle: visible ? 1 : null,
      allTabsCount: pages.length,
      pages,
      reason: visible ? 'ready' : 'hidden_or_headless_process',
      browserVersion: versionData?.Browser,
    };
  }

  const winInfo = inspectWin32ChromeWindow(port, profileDir);
  const effectiveHwnd = winInfo.mainWindowHandle || winInfo.visibleHwnd || null;
  const visible = !isHeadless && pages.length > 0 && effectiveHwnd !== null;

  let errorDetail: string | undefined;
  if (!visible) {
    if (isHeadless) {
      errorDetail = `Cong ${port} dang bi chiem boi HeadlessChrome (PID=${winInfo.listeningPid || '?'})`;
    } else if (effectiveHwnd === null) {
      errorDetail = `Chrome cong ${port} (PID=${winInfo.listeningPid || '?'}, desktop=${winInfo.desktopInfo || '?'}) dang chay an voi MainWindowHandle=0`;
    } else if (pages.length === 0) {
      errorDetail = `Chrome cong ${port} khong co tab trinh duyet nao`;
    }
  }

  return {
    alive: true,
    visible,
    isHeadless,
    cdpUrl,
    port,
    listeningPid: winInfo.listeningPid,
    visibleHwnd: winInfo.visibleHwnd,
    mainWindowHandle: winInfo.mainWindowHandle,
    allTabsCount: pages.length,
    pages,
    reason: visible ? 'ready' : 'hidden_or_headless_process',
    desktopInfo: winInfo.desktopInfo,
    browserVersion: versionData?.Browser,
    errorDetail,
  };
}

export function cleanProfileSingletonLocks(profileDir?: string): string[] {
  const removed: string[] = [];
  if (!profileDir || !fs.existsSync(profileDir)) return removed;
  for (const name of ['SingletonLock', 'SingletonCookie', 'SingletonSocket']) {
    const target = path.join(profileDir, name);
    try {
      if (fs.existsSync(target)) {
        fs.unlinkSync(target);
        removed.push(name);
      }
    } catch {
      // ignore if locked
    }
  }
  return removed;
}

/**
 * Terminates ONLY Chrome processes owning `port` (or holding `profileDir`), never touching
 * the user's personal Chrome browser windows.
 */
export async function killPortOwnedChrome9222(
  port: number,
  profileDir?: string,
): Promise<{ killedPids: number[]; removedLocks: string[] }> {
  const killedPids: number[] = [];
  if (process.platform === 'win32') {
    const info = inspectWin32ChromeWindow(port, profileDir);
    const targets = Array.from(
      new Set([
        ...(info.listeningPid ? [info.listeningPid] : []),
        ...info.treePids,
        ...info.profilePids,
      ]),
    ).filter((n) => Number.isFinite(n) && n > 0);

    for (const pid of targets) {
      try {
        execFileSync('taskkill.exe', ['/F', '/T', '/PID', String(pid)], {
          stdio: 'ignore',
          timeout: 5000,
        });
        killedPids.push(pid);
      } catch {
        // Fallback PowerShell Stop-Process for that specific PID only
        try {
          execFileSync(
            'powershell.exe',
            [
              '-NoProfile',
              '-NonInteractive',
              '-Command',
              `Stop-Process -Id ${pid} -Force -ErrorAction SilentlyContinue`,
            ],
            { stdio: 'ignore', timeout: 4000 },
          );
          killedPids.push(pid);
        } catch {
          // already exited
        }
      }
    }
  }

  // Wait at least 600ms and verify port release cleanly
  for (let i = 0; i < 6; i++) {
    await new Promise((r) => setTimeout(r, 300));
    const stillAlive = await axios
      .get(`http://127.0.0.1:${port}/json/version`, { timeout: 600 })
      .then(() => true)
      .catch(() => false);
    if (!stillAlive && i >= 1) break;
  }

  const removedLocks = cleanProfileSingletonLocks(profileDir);
  return { killedPids, removedLocks };
}

export async function activateChromeWindow(params: {
  cdpUrl: string;
  listeningPid?: number | null;
  hwndHint?: number | null;
  profileDir?: string;
  preferredUrlMatcher?: (url: string) => boolean;
  startUrlIfMissing?: string;
}): Promise<void> {
  const cdpUrl = normalizeCdpUrl(params.cdpUrl);
  let browser: Browser | null = null;
  try {
    browser = await chromium.connectOverCDP(cdpUrl, { timeout: 5000 });
    const ctx = browser.contexts()[0];
    const pages = browser.contexts().flatMap((c) => c.pages());
    let targetPage: Page | undefined =
      (params.preferredUrlMatcher &&
        pages.find((p) => params.preferredUrlMatcher!(p.url()))) ||
      pages[0];

    if (
      !targetPage ||
      (params.preferredUrlMatcher &&
        !params.preferredUrlMatcher(targetPage.url()) &&
        params.startUrlIfMissing &&
        ctx)
    ) {
      if (params.startUrlIfMissing && ctx) {
        const created = await ctx.newPage().catch(() => null);
        if (created) {
          await created
            .goto(params.startUrlIfMissing, {
              waitUntil: 'domcontentloaded',
              timeout: 25000,
            })
            .catch(() => undefined);
          targetPage = created;
        }
      }
    }

    if (targetPage && ctx) {
      await targetPage.bringToFront().catch(() => undefined);
      try {
        const cdp = await ctx.newCDPSession(targetPage);
        const win = (await cdp.send('Browser.getWindowForTarget')) as {
          windowId?: number;
        };
        if (typeof win?.windowId === 'number') {
          await cdp.send('Browser.setWindowBounds', {
            windowId: win.windowId,
            bounds: {
              windowState: 'normal',
              left: 60,
              top: 40,
              width: 1360,
              height: 860,
            },
          });
        }
        await cdp.detach().catch(() => undefined);
      } catch {
        // ignore CDP bounds error on unsupported targets
      }
      await targetPage.bringToFront().catch(() => undefined);
    }
  } catch {
    // ignore CDP connect error during window activation
  } finally {
    if (browser) await browser.close().catch(() => undefined);
  }

  if (process.platform === 'win32') {
    const port = extractCdpPort(cdpUrl);
    const info = inspectWin32ChromeWindow(port, params.profileDir);
    const hwnd = params.hwndHint || info.mainWindowHandle || info.visibleHwnd || 0;
    const pids = Array.from(
      new Set([
        ...(params.listeningPid ? [params.listeningPid] : []),
        ...(info.listeningPid ? [info.listeningPid] : []),
        ...info.treePids,
      ]),
    );
    if (hwnd > 0 || pids.length > 0) {
      runPowerShellInlineFile(WIN32_ACTIVATE_CHROME_PS, [
        String(hwnd || 0),
        pids.join(','),
      ]);
    }
  }
}

export async function launchVisibleChrome9222(params: {
  cdpUrl?: string;
  profileDir: string;
  startUrl: string;
  preferredUrlMatcher?: (url: string) => boolean;
  onLog?: (level: 'info' | 'warn' | 'success' | 'error', msg: string) => void;
}): Promise<{ ok: boolean; verification: Chrome9222Verification; message: string }> {
  const cdpUrl = normalizeCdpUrl(params.cdpUrl);
  const port = extractCdpPort(cdpUrl);
  const log = params.onLog || (() => undefined);

  const initial = await verifyRealVisibleChrome9222(cdpUrl, params.profileDir);
  if (initial.alive && initial.visible && !initial.isHeadless) {
    await activateChromeWindow({
      cdpUrl,
      listeningPid: initial.listeningPid,
      hwndHint: initial.mainWindowHandle || initial.visibleHwnd,
      profileDir: params.profileDir,
      preferredUrlMatcher: params.preferredUrlMatcher,
      startUrlIfMissing: params.startUrl,
    });
    const refreshed = await verifyRealVisibleChrome9222(cdpUrl, params.profileDir);
    if (refreshed.visible) {
      log(
        'info',
        `Cong CDP ${cdpUrl} da co cua so Chrome that (PID=${refreshed.listeningPid || '?'}, HWND=${refreshed.mainWindowHandle || refreshed.visibleHwnd}, ${refreshed.allTabsCount} tab).`,
      );
      return {
        ok: true,
        verification: refreshed,
        message: `Da gan vao cua so Chrome lam viec (${refreshed.allTabsCount} tab)`,
      };
    }
  }

  if (initial.alive && (!initial.visible || initial.isHeadless)) {
    log(
      'warn',
      `Phat hien Chrome ngam/khong hien thi tren cong ${port} (${initial.errorDetail || 'HWND=0'}). Dang dong rieng PID ${initial.listeningPid || '?'} va don SingletonLock...`,
    );
    await killPortOwnedChrome9222(port, params.profileDir);
  } else {
    // Also cleanup stale non-CDP Chrome lock on this profile if port 9222 was closed
    const winPre = inspectWin32ChromeWindow(port, params.profileDir);
    if (winPre.profilePids.length > 0) {
      log(
        'warn',
        `Phat hien Chrome cu giu profile ${path.basename(params.profileDir)} ma khong mo cong ${port}. Dang don rieng PID ${winPre.profilePids.join(', ')}...`,
      );
      await killPortOwnedChrome9222(port, params.profileDir);
    } else {
      cleanProfileSingletonLocks(params.profileDir);
    }
  }

  const chromePath = findChromeExecutable();
  fs.mkdirSync(params.profileDir, { recursive: true });
  log(
    'info',
    `Dang mo Cua So Chrome That (port ${port}, kich thuoc 1360x860, profile rieng)...`,
  );

  const child = spawn(
    chromePath,
    [
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${params.profileDir}`,
      ...CHROME_CACHE_CAP_ARGS,
      '--new-window',
      '--window-position=60,40',
      '--window-size=1360,860',
      '--no-first-run',
      '--no-default-browser-check',
      params.startUrl,
    ],
    {
      detached: true,
      windowsHide: false,
      stdio: 'ignore',
    },
  );
  child.unref();

  let latest: Chrome9222Verification = {
    alive: false,
    visible: false,
    isHeadless: false,
    cdpUrl,
    port,
    listeningPid: null,
    visibleHwnd: null,
    mainWindowHandle: null,
    allTabsCount: 0,
    pages: [],
    reason: 'not_running',
  };

  let activatedOnce = false;
  for (let i = 0; i < 16; i++) {
    await new Promise((r) => setTimeout(r, 700));
    latest = await verifyRealVisibleChrome9222(cdpUrl, params.profileDir);
    if (latest.alive && !latest.isHeadless && latest.pages.length > 0 && !activatedOnce) {
      activatedOnce = true;
      await activateChromeWindow({
        cdpUrl,
        listeningPid: latest.listeningPid,
        hwndHint: latest.mainWindowHandle || latest.visibleHwnd,
        profileDir: params.profileDir,
        preferredUrlMatcher: params.preferredUrlMatcher,
      });
      latest = await verifyRealVisibleChrome9222(cdpUrl, params.profileDir);
    }
    if (latest.alive && latest.visible && !latest.isHeadless) {
      const msg = `Da mo cua so Chrome lam viec thanh cong (PID=${latest.listeningPid || '?'}, HWND=${latest.mainWindowHandle || latest.visibleHwnd})!`;
      log('success', msg);
      return { ok: true, verification: latest, message: msg };
    }
  }

  const failMsg = latest.alive
    ? `Chrome cong ${port} da chay (PID=${latest.listeningPid || '?'}) nhung KHONG co cua so giao dien hien thi (MainWindowHandle=${latest.mainWindowHandle || 0}, Desktop=${latest.desktopInfo || '?'}). Neu ban dang chay Backend tu terminal sandbox an, hay chay Backend tu CMD/PowerShell Windows binh thuong de hien cua so Chrome.`
    : `Khong the khoi chay Chrome cong ${port} hoac profile ${path.basename(params.profileDir)} dang bi khoa.`;
  log('error', failMsg);
  return { ok: false, verification: latest, message: failMsg };
}
