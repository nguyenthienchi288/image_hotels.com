import {
  BadRequestException,
  Injectable,
  InternalServerErrorException,
  Logger,
} from '@nestjs/common';
import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as http from 'node:http';
import * as net from 'node:net';
import * as os from 'os';
import * as path from 'path';
import { chromium, type Browser, type Page } from 'playwright-core';
import {
  buildWorkingChromeLaunchArgs,
  Chrome9222Reason,
  Chrome9222TabSummary,
  cleanProfileSingletonLocks,
  extractCdpPort,
  findChromeExecutable,
  normalizeCdpUrl,
  resolveAppProfileDir,
} from './chrome-profile.util';

export interface Chrome9222Rect {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

export type Chrome9222GhostReason =
  | 'NONE'
  | 'NOT_LISTENING'
  | 'HEADLESS_CLI_FLAG'
  | 'NO_VISIBLE_HWND'
  | 'BOUNDS_OFFSCREEN_OR_TOO_SMALL'
  | 'NON_INTERACTIVE_DESKTOP'
  | 'CDP_UNREACHABLE'
  | 'NO_PAGES';

export interface Chrome9222OsState {
  listening: boolean;
  pid: number | null;
  processName: string;
  isAutomationProfile: boolean;
  treePids: number[];
  profilePids: number[];
  commandLine: string;
  isGhostOrHeadless: boolean;
  ghostReason: Chrome9222GhostReason;
  hwnd: number | null;
  windowTitle: string;
  isWindowVisible: boolean;
  isIconic: boolean;
  cloaked: number;
  bounds: Chrome9222Rect | null;
  boundsOnPrimaryScreen: boolean;
  callerDesktop: string;
  inspectedDesktop: string;
}

export interface CdpProbeResult {
  ok: boolean;
  host: '127.0.0.1' | '::1' | null;
  port: number;
  cdpUrl: string;
  webSocketDebuggerUrl: string | null;
  browserVersion?: string;
  userAgent?: string;
  pages: Chrome9222TabSummary[];
  latencyMs: number;
  error?: string;
}

export interface Chrome9222Status {
  ok: boolean;
  connected: boolean;
  alive: boolean;
  visible: boolean;
  isHeadless: boolean;
  isGhostProcess: boolean;
  ghostPid: number | null;
  reason: Chrome9222Reason;
  detailReason: Chrome9222GhostReason;
  cdpUrl: string;
  port: number;
  pid: number | null;
  listeningPid: number | null;
  processName?: string;
  isAutomationProfile?: boolean;
  webSocketDebuggerUrl?: string | null;
  latencyMs?: number;
  hwnd: number | null;
  visibleHwnd: number | null;
  mainWindowHandle: number | null;
  bounds: Chrome9222Rect | null;
  allTabsCount: number;
  tabsCount: number;
  activeUrl?: string;
  pages: Chrome9222TabSummary[];
  browserVersion?: string;
  desktopInfo?: string;
  errorDetail?: string;
  message: string;
}

export interface OpenChrome9222Result {
  ok: true;
  port: number;
  cdpUrl: string;
  pid: number;
  hwnd: number;
  bounds: Chrome9222Rect;
  activeUrl: string;
  tabsCount: number;
  webSocketDebuggerUrl?: string | null;
  latencyMs?: number;
  status: Chrome9222Status;
  message: string;
}

interface RawPsInspectOutput {
  listening: boolean;
  ownerPid: number | null;
  processName?: string;
  treePids: number[];
  profilePids: number[];
  commandLine: string;
  hwnd: number | null;
  windowTitle: string;
  isWindowVisible: boolean;
  isIconic: boolean;
  cloaked: number;
  bounds: Chrome9222Rect | null;
  callerDesktop: string;
  inspectedDesktop: string;
  openDefaultDesktopFailed: boolean;
}

const TARGET_WINDOW_LEFT = 70;
const TARGET_WINDOW_TOP = 50;
const TARGET_WINDOW_WIDTH = 1320;
const TARGET_WINDOW_HEIGHT = 860;
const FALLBACK_DEBUG_PORTS = [9225, 9226, 9227, 9228, 9229, 9230] as const;

export function isGoogleFlowUrl(url: string): boolean {
  const lower = (url || '').toLowerCase();
  return (
    lower.includes('flow.google.com') ||
    lower.includes('labs.google/fx/tools/flow')
  );
}

const WIN32_INSPECT_PORT_9222_PS = `
param([int]$Port, [string]$ProfileDir)
$ErrorActionPreference = 'SilentlyContinue'
$ownerPid = 0

if (Get-Command Get-NetTCPConnection -ErrorAction SilentlyContinue) {
  $conn = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($conn -and $conn.OwningProcess) {
    $ownerPid = [int]$conn.OwningProcess
  }
}
if ($ownerPid -le 0) {
  $netLines = netstat -ano -p tcp | Select-String (":$Port\\s+.*LISTENING\\s+(\\d+)$")
  foreach ($m in $netLines) {
    if ($m.Matches.Count -gt 0) {
      $candPid = [int]$m.Matches[0].Groups[1].Value
      if ($candPid -gt 0) { $ownerPid = $candPid; break }
    }
  }
}

$commandLine = ''
$processName = ''
$allChrome = Get-CimInstance Win32_Process -Filter "Name='chrome.exe'" -ErrorAction SilentlyContinue
if ($ownerPid -gt 0) {
  $ownerProc = Get-CimInstance Win32_Process -Filter "ProcessId = $ownerPid" -ErrorAction SilentlyContinue
  if ($ownerProc) {
    if ($ownerProc.CommandLine) { $commandLine = [string]$ownerProc.CommandLine }
    if ($ownerProc.Name) { $processName = [string]$ownerProc.Name }
  }
}

$treePids = New-Object System.Collections.Generic.HashSet[int]
if ($ownerPid -gt 0) {
  [void]$treePids.Add($ownerPid)
  $changed = $true
  while ($changed) {
    $changed = $false
    foreach ($cp in $allChrome) {
      $childId = [int]$cp.ProcessId
      $parentId = [int]$cp.ParentProcessId
      if ($treePids.Contains($parentId) -and -not $treePids.Contains($childId)) {
        [void]$treePids.Add($childId)
        $changed = $true
      }
    }
  }
}

$profilePids = New-Object System.Collections.Generic.HashSet[int]
$cleanProfile = if ($ProfileDir) { $ProfileDir.Trim().TrimEnd('\\', '/').ToLowerInvariant() } else { '' }
if ($cleanProfile.Length -gt 0) {
  foreach ($cp in $allChrome) {
    $cmd = [string]$cp.CommandLine
    if ($cmd -and $cmd.ToLowerInvariant().Contains($cleanProfile)) {
      [void]$profilePids.Add([int]$cp.ProcessId)
    }
  }
}

$inspectPids = New-Object System.Collections.Generic.HashSet[int]
foreach ($x in $treePids) { [void]$inspectPids.Add($x) }

$src = @"
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;

public static class Chrome9222OsInspector
{
    public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);
    [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }

    [DllImport("user32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    public static extern IntPtr OpenDesktop(string lpszDesktop, uint dwFlags, bool fInherit, uint dwDesiredAccess);
    [DllImport("user32.dll", SetLastError = true)]
    public static extern bool CloseDesktop(IntPtr hDesktop);
    [DllImport("user32.dll", SetLastError = true)]
    public static extern bool EnumDesktopWindows(IntPtr hDesktop, EnumWindowsProc lpfn, IntPtr lParam);
    [DllImport("user32.dll")]
    public static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);
    [DllImport("user32.dll")]
    public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);
    [DllImport("user32.dll")]
    public static extern bool IsWindowVisible(IntPtr hWnd);
    [DllImport("user32.dll")]
    public static extern bool IsIconic(IntPtr hWnd);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    public static extern int GetClassName(IntPtr hWnd, StringBuilder sb, int max);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    public static extern int GetWindowText(IntPtr hWnd, StringBuilder sb, int max);
    [DllImport("user32.dll")]
    public static extern int GetWindowTextLength(IntPtr hWnd);
    [DllImport("user32.dll")]
    public static extern int GetWindowLong(IntPtr hWnd, int nIndex);
    [DllImport("user32.dll")]
    public static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);
    [DllImport("dwmapi.dll")]
    public static extern int DwmGetWindowAttribute(IntPtr hwnd, int dwAttribute, out int pvAttribute, int cbAttribute);
    [DllImport("user32.dll")]
    public static extern IntPtr GetThreadDesktop(int dwThreadId);
    [DllImport("kernel32.dll")]
    public static extern int GetCurrentThreadId();
    [DllImport("user32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    public static extern bool GetUserObjectInformation(IntPtr hObj, int nIndex, StringBuilder pvInfo, int nLength, out int lpnLengthNeeded);

    public static string GetCallerDesktop()
    {
        var sb = new StringBuilder(128);
        int needed = 0;
        GetUserObjectInformation(GetThreadDesktop(GetCurrentThreadId()), 2, sb, 128, out needed);
        return sb.ToString();
    }

    public sealed class InspectHit
    {
        public long Hwnd;
        public string Title = "";
        public bool Visible;
        public bool Iconic;
        public int Cloaked;
        public int Left;
        public int Top;
        public int Right;
        public int Bottom;
        public int Width;
        public int Height;
        public string InspectedDesktop = "";
        public bool OpenDefaultFailed;
    }

    public static InspectHit InspectWindow(int[] targetPids)
    {
        var hit = new InspectHit();
        if (targetPids == null || targetPids.Length == 0)
        {
            hit.InspectedDesktop = "Default";
            return hit;
        }

        var pidSet = new HashSet<int>(targetPids);
        IntPtr hDefault = OpenDesktop("Default", 0, false, 0x0041);
        if (hDefault != IntPtr.Zero)
        {
            hit.InspectedDesktop = "Default";
        }
        else
        {
            hit.OpenDefaultFailed = true;
            hit.InspectedDesktop = GetCallerDesktop();
        }

        try
        {
            EnumWindowsProc cb = (hWnd, lParam) => {
                uint procId = 0;
                GetWindowThreadProcessId(hWnd, out procId);
                if (!pidSet.Contains((int)procId)) return true;

                var cls = new StringBuilder(128);
                GetClassName(hWnd, cls, 128);
                if (cls.ToString() != "Chrome_WidgetWin_1") return true;

                if (!IsWindowVisible(hWnd)) return true;

                int txtLen = GetWindowTextLength(hWnd);
                if (txtLen <= 0) return true;

                int exStyle = GetWindowLong(hWnd, -20);
                if ((exStyle & 0x80) != 0) return true;

                int cloaked = 0;
                int hr = DwmGetWindowAttribute(hWnd, 14, out cloaked, 4);
                if (hr == 0 && cloaked != 0) return true;

                RECT r;
                if (!GetWindowRect(hWnd, out r)) return true;

                var txt = new StringBuilder(256);
                GetWindowText(hWnd, txt, 256);

                hit.Hwnd = hWnd.ToInt64();
                hit.Title = txt.ToString();
                hit.Visible = true;
                hit.Iconic = IsIconic(hWnd);
                hit.Cloaked = cloaked;
                hit.Left = r.Left;
                hit.Top = r.Top;
                hit.Right = r.Right;
                hit.Bottom = r.Bottom;
                hit.Width = r.Right - r.Left;
                hit.Height = r.Bottom - r.Top;
                return false;
            };

            if (hDefault != IntPtr.Zero)
            {
                EnumDesktopWindows(hDefault, cb, IntPtr.Zero);
            }
            else
            {
                EnumWindows(cb, IntPtr.Zero);
            }
        }
        finally
        {
            if (hDefault != IntPtr.Zero)
            {
                CloseDesktop(hDefault);
            }
        }
        return hit;
    }
}
"@
Add-Type -TypeDefinition $src -Language CSharp

[int[]]$pidArray = @()
foreach ($x in $inspectPids) { $pidArray += $x }

$callerDesk = [Chrome9222OsInspector]::GetCallerDesktop()
$hit = [Chrome9222OsInspector]::InspectWindow($pidArray)

$boundsObj = $null
if ($hit.Hwnd -gt 0) {
  $boundsObj = @{
    left = $hit.Left
    top = $hit.Top
    right = $hit.Right
    bottom = $hit.Bottom
    width = $hit.Width
    height = $hit.Height
  }
}

$outObj = @{
  listening = ($ownerPid -gt 0)
  ownerPid = if ($ownerPid -gt 0) { $ownerPid } else { $null }
  processName = $processName
  treePids = @($treePids)
  profilePids = @($profilePids)
  commandLine = $commandLine
  hwnd = if ($hit.Hwnd -gt 0) { $hit.Hwnd } else { $null }
  windowTitle = $hit.Title
  isWindowVisible = [bool]$hit.Visible
  isIconic = [bool]$hit.Iconic
  cloaked = [int]$hit.Cloaked
  bounds = $boundsObj
  callerDesktop = $callerDesk
  inspectedDesktop = $hit.InspectedDesktop
  openDefaultDesktopFailed = [bool]$hit.OpenDefaultFailed
}
$outObj | ConvertTo-Json -Compress -Depth 4
`;

const WIN32_LAUNCH_ON_DEFAULT_DESKTOP_PS = `
param([string]$PayloadB64)
$ErrorActionPreference = 'Stop'
$jsonRaw = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String($PayloadB64))
$payload = $jsonRaw | ConvertFrom-Json
$chromeExe = [string]$payload.chromeExe
$chromeArgs = [string]$payload.chromeArgs

$src = @"
using System;
using System.Runtime.InteropServices;
using System.Text;

public static class Win32DefaultDesktopLauncher
{
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    public struct STARTUPINFO
    {
        public int cb;
        public string lpReserved;
        public string lpDesktop;
        public string lpTitle;
        public int dwX;
        public int dwY;
        public int dwXSize;
        public int dwYSize;
        public int dwXCountChars;
        public int dwYCountChars;
        public int dwFillAttribute;
        public int dwFlags;
        public short wShowWindow;
        public short cbReserved2;
        public IntPtr lpReserved2;
        public IntPtr hStdInput;
        public IntPtr hStdOutput;
        public IntPtr hStdError;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct PROCESS_INFORMATION
    {
        public IntPtr hProcess;
        public IntPtr hThread;
        public int dwProcessId;
        public int dwThreadId;
    }

    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    public static extern bool CreateProcessW(
        string lpApplicationName,
        StringBuilder lpCommandLine,
        IntPtr lpProcessAttributes,
        IntPtr lpThreadAttributes,
        bool bInheritHandles,
        uint dwCreationFlags,
        IntPtr lpEnvironment,
        string lpCurrentDirectory,
        ref STARTUPINFO lpStartupInfo,
        out PROCESS_INFORMATION lpProcessInformation
    );

    [DllImport("kernel32.dll", SetLastError = true)]
    public static extern bool CloseHandle(IntPtr hObject);

    public static int[] Launch(string exePath, string argsLine)
    {
        var si = new STARTUPINFO();
        si.cb = Marshal.SizeOf(typeof(STARTUPINFO));
        si.lpDesktop = "WinSta0\\\\Default";
        si.dwFlags = 0x00000001;
        si.wShowWindow = 1;

        var cmdLine = new StringBuilder("\\"" + exePath + "\\" " + argsLine);
        PROCESS_INFORMATION pi;
        bool ok = CreateProcessW(
            exePath,
            cmdLine,
            IntPtr.Zero,
            IntPtr.Zero,
            false,
            0x00000200,
            IntPtr.Zero,
            null,
            ref si,
            out pi
        );
        if (!ok)
        {
            return new int[] { 0, Marshal.GetLastWin32Error() };
        }
        int spawnedPid = pi.dwProcessId;
        if (pi.hThread != IntPtr.Zero) CloseHandle(pi.hThread);
        if (pi.hProcess != IntPtr.Zero) CloseHandle(pi.hProcess);
        return new int[] { spawnedPid, 0 };
    }
}
"@
Add-Type -TypeDefinition $src -Language CSharp

$launchPair = [Win32DefaultDesktopLauncher]::Launch($chromeExe, $chromeArgs)
if ($launchPair[0] -gt 0) {
  @{ ok = $true; method = 'create_process_default_desktop'; pid = [int]$launchPair[0]; win32Err = 0 } | ConvertTo-Json -Compress
  exit 0
}

$win32Err = [int]$launchPair[1]
$fallbackMethod = 'shell_com'
try {
  $shell = New-Object -ComObject Shell.Application
  $shell.ShellExecute($chromeExe, $chromeArgs, "", "open", 1)
} catch {
  $fallbackMethod = 'start_process_fallback'
  Start-Process -FilePath $chromeExe -ArgumentList $chromeArgs -WindowStyle Normal | Out-Null
}
@{ ok = $true; method = $fallbackMethod; pid = 0; win32Err = $win32Err } | ConvertTo-Json -Compress
`;

const WIN32_BRING_CHROME_TO_FRONT_PS = `
param([long]$HwndVal, [int]$Left, [int]$Top, [int]$Width, [int]$Height)
$ErrorActionPreference = 'SilentlyContinue'
$src = @"
using System;
using System.Runtime.InteropServices;
using System.Threading;

public static class Chrome9222WinTopmost
{
    [DllImport("user32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    public static extern IntPtr OpenDesktop(string lpszDesktop, uint dwFlags, bool fInherit, uint dwDesiredAccess);
    [DllImport("user32.dll", SetLastError = true)]
    public static extern bool SetThreadDesktop(IntPtr hDesktop);
    [DllImport("user32.dll", SetLastError = true)]
    public static extern bool CloseDesktop(IntPtr hDesktop);
    [DllImport("user32.dll")]
    public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
    [DllImport("user32.dll")]
    public static extern bool SetWindowPos(IntPtr hWnd, IntPtr hWndInsertAfter, int X, int Y, int cx, int cy, uint uFlags);
    [DllImport("user32.dll")]
    public static extern bool SetForegroundWindow(IntPtr hWnd);

    public static bool[] BringToFront(long hwndVal, int left, int top, int width, int height)
    {
        if (hwndVal <= 0) return new bool[] { false, false };
        bool done = false;
        bool setDeskOk = false;
        Exception captured = null;
        var worker = new Thread(() => {
            IntPtr hDesk = IntPtr.Zero;
            try
            {
                hDesk = OpenDesktop("Default", 0, false, 0x01FF);
                if (hDesk != IntPtr.Zero)
                {
                    setDeskOk = SetThreadDesktop(hDesk);
                }
                IntPtr hWnd = new IntPtr(hwndVal);
                ShowWindow(hWnd, 9);
                ShowWindow(hWnd, 5);
                SetWindowPos(hWnd, new IntPtr(-1), left, top, width, height, 0x0040);
                Thread.Sleep(180);
                SetWindowPos(hWnd, new IntPtr(-2), left, top, width, height, 0x0040);
                SetForegroundWindow(hWnd);
                done = true;
            }
            catch (Exception ex)
            {
                captured = ex;
            }
            finally
            {
                if (hDesk != IntPtr.Zero)
                {
                    CloseDesktop(hDesk);
                }
            }
        });
        worker.SetApartmentState(ApartmentState.STA);
        worker.Start();
        worker.Join(4000);
        return new bool[] { done && captured == null, setDeskOk };
    }
}
"@
Add-Type -TypeDefinition $src -Language CSharp
$resFlags = [Chrome9222WinTopmost]::BringToFront($HwndVal, $Left, $Top, $Width, $Height)
@{ ok = [bool]$resFlags[0]; setDeskOk = [bool]$resFlags[1]; hwnd = $HwndVal } | ConvertTo-Json -Compress
`;

function runPsScript<T>(scriptBody: string, args: string[] = []): T | null {
  if (process.platform !== 'win32') return null;
  const tmpFile = path.join(
    os.tmpdir(),
    `ih-chrome9222-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.ps1`,
  );
  try {
    fs.writeFileSync(tmpFile, scriptBody, 'utf8');
    const raw = execFileSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy',
        'Bypass',
        '-File',
        tmpFile,
        ...args,
      ],
      {
        encoding: 'utf8',
        timeout: 10000,
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );
    const jsonLine = raw
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find((line) => line.startsWith('{') && line.endsWith('}'));
    if (!jsonLine) return null;
    return JSON.parse(jsonLine) as T;
  } catch {
    return null;
  } finally {
    try {
      fs.unlinkSync(tmpFile);
    } catch {
      // Bỏ qua lỗi xóa file tạm
    }
  }
}

@Injectable()
export class Chrome9222ManagerService {
  private readonly logger = new Logger(Chrome9222ManagerService.name);
  private launchInFlight: Promise<OpenChrome9222Result> | null = null;
  private activeDebugPort = 9222;

  getWorkingProfileDir(): string {
    return resolveAppProfileDir('google-flow-chrome-profile');
  }

  getActiveDebugPort(): number {
    return this.activeDebugPort;
  }

  getActiveCdpUrl(): string {
    return `http://127.0.0.1:${this.activeDebugPort}`;
  }

  resolveEffectiveCdpUrl(raw?: string): string {
    const trimmed = (raw || '').trim();
    if (!trimmed) {
      return this.getActiveCdpUrl();
    }
    const normalized = normalizeCdpUrl(trimmed);
    const requestedPort = extractCdpPort(normalized);
    if (requestedPort === 9222 && this.activeDebugPort !== 9222) {
      return this.getActiveCdpUrl();
    }
    return normalized;
  }

  normalizeCdpUrl(raw?: string): string {
    return this.resolveEffectiveCdpUrl(raw);
  }

  extractCdpPort(cdpUrl: string): number {
    return extractCdpPort(cdpUrl);
  }

  private isBoundsOnPrimaryMonitor(
    bounds: Chrome9222Rect | null,
    isIconic: boolean,
  ): boolean {
    if (!bounds || isIconic) return false;
    return (
      bounds.width >= 400 &&
      bounds.height >= 300 &&
      bounds.left >= -20 &&
      bounds.left < 1600
    );
  }

  private hasHeadlessCliFlag(commandLine: string): boolean {
    if (!commandLine) return false;
    return /(?:^|\s)--(?:headless(?:=[^\s]+)?|bwsi|silent-launch)(?=\s|$)/i.test(
      commandLine,
    );
  }

  isAutomationProfileProcess(
    commandLine: string,
    processName = '',
    profileDir = this.getWorkingProfileDir(),
  ): boolean {
    if (!commandLine) return false;
    if (processName && !/chrome|chromium/i.test(processName)) {
      return false;
    }
    const cmdNorm = commandLine.replace(/\\/g, '/').toLowerCase();
    const profileNorm = profileDir
      .replace(/\\/g, '/')
      .replace(/\/+$/, '')
      .toLowerCase();
    const backendDirNorm = path
      .dirname(profileDir)
      .replace(/\\/g, '/')
      .replace(/\/+$/, '')
      .toLowerCase();

    if (cmdNorm.includes('google-flow-chrome-profile')) {
      return true;
    }
    if (profileNorm && cmdNorm.includes(profileNorm)) {
      return true;
    }
    if (
      backendDirNorm &&
      cmdNorm.includes('--user-data-dir') &&
      cmdNorm.includes(backendDirNorm)
    ) {
      return true;
    }
    if (/(?:^|\s)--headless(?:=[^\s]+)?(?=\s|$)/i.test(commandLine)) {
      return true;
    }
    return false;
  }

  private httpGetJsonNoProxy<T>(
    host: '127.0.0.1' | '::1',
    port: number,
    urlPath: string,
    timeoutMs: number,
  ): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      let settled = false;
      const done = (err?: Error, val?: T) => {
        if (settled) return;
        settled = true;
        if (err) reject(err);
        else resolve(val as T);
      };

      const req = http.request(
        {
          host,
          port,
          path: urlPath,
          method: 'GET',
          agent: false,
          headers: {
            Host: `127.0.0.1:${port}`,
            Connection: 'close',
          },
          timeout: timeoutMs,
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (chunk: Buffer | string) => {
            chunks.push(
              typeof chunk === 'string' ? Buffer.from(chunk) : chunk,
            );
          });
          res.on('end', () => {
            const rawText = Buffer.concat(chunks).toString('utf8');
            if ((res.statusCode || 0) < 200 || (res.statusCode || 0) >= 300) {
              done(
                new Error(
                  `CDP ${urlPath} trả về mã HTTP ${res.statusCode || 0}`,
                ),
              );
              return;
            }
            try {
              done(undefined, JSON.parse(rawText) as T);
            } catch (parseErr) {
              done(
                new Error(
                  `Phản hồi CDP ${urlPath} không phải JSON hợp lệ: ${
                    parseErr instanceof Error
                      ? parseErr.message
                      : String(parseErr)
                  }`,
                ),
              );
            }
          });
        },
      );

      req.on('timeout', () => {
        req.destroy(new Error(`Hết thời gian chờ CDP ${host}:${port}${urlPath}`));
      });
      req.on('error', (err) => {
        done(err instanceof Error ? err : new Error(String(err)));
      });
      req.end();
    });
  }

  async probeCdpEndpoint(
    port = this.activeDebugPort,
    timeoutMs = 3500,
  ): Promise<CdpProbeResult> {
    const startedAt = Date.now();
    const hosts: Array<'127.0.0.1' | '::1'> = ['127.0.0.1', '::1'];
    let lastError = 'Không kết nối được cổng CDP.';

    for (const host of hosts) {
      try {
        const version = await this.httpGetJsonNoProxy<{
          Browser?: string;
          ['User-Agent']?: string;
          webSocketDebuggerUrl?: string;
        }>(host, port, '/json/version', timeoutMs);

        let wsUrl = (version?.webSocketDebuggerUrl || '').trim();
        if (host === '::1' && wsUrl) {
          wsUrl = wsUrl.replace(
            /^ws:\/\/127\.0\.0\.1:/i,
            'ws://[::1]:',
          );
        }

        let pages: Chrome9222TabSummary[] = [];
        try {
          const list = await this.httpGetJsonNoProxy<Chrome9222TabSummary[]>(
            host,
            port,
            '/json/list',
            Math.max(1500, timeoutMs),
          );
          if (Array.isArray(list)) {
            pages = list.filter((t) => t.type === 'page');
          }
        } catch {
          // /json/version đã phản hồi; giữ pages rỗng nếu /json/list chưa sẵn sàng
        }

        const cdpUrl =
          host === '::1'
            ? `http://[::1]:${port}`
            : `http://127.0.0.1:${port}`;
        return {
          ok: Boolean(wsUrl),
          host,
          port,
          cdpUrl,
          webSocketDebuggerUrl: wsUrl || null,
          browserVersion: version?.Browser,
          userAgent: version?.['User-Agent'],
          pages,
          latencyMs: Date.now() - startedAt,
          error: wsUrl ? undefined : 'Thiếu webSocketDebuggerUrl trong /json/version.',
        };
      } catch (err) {
        lastError = err instanceof Error ? err.message : String(err);
      }
    }

    return {
      ok: false,
      host: null,
      port,
      cdpUrl: `http://127.0.0.1:${port}`,
      webSocketDebuggerUrl: null,
      pages: [],
      latencyMs: Date.now() - startedAt,
      error: lastError,
    };
  }

  async probeCdpWithRetry(
    port = this.activeDebugPort,
    timeoutMs = 3500,
  ): Promise<CdpProbeResult> {
    const first = await this.probeCdpEndpoint(port, timeoutMs);
    if (first.ok) return first;
    await new Promise((r) => setTimeout(r, 600));
    return this.probeCdpEndpoint(port, timeoutMs);
  }

  private async isTcpPortFreeOnLocalhost(port: number): Promise<boolean> {
    return new Promise<boolean>((resolve) => {
      const server = net.createServer();
      server.unref();
      server.once('error', () => {
        resolve(false);
      });
      server.listen(port, '127.0.0.1', () => {
        server.close(() => resolve(true));
      });
    });
  }

  private async findCleanFallbackPort(
    profileDir = this.getWorkingProfileDir(),
  ): Promise<number> {
    for (const candidate of FALLBACK_DEBUG_PORTS) {
      const osCheck = this.inspectPort9222OsState(candidate, profileDir);
      if (osCheck.listening) continue;
      const free = await this.isTcpPortFreeOnLocalhost(candidate);
      if (free) return candidate;
    }
    throw new InternalServerErrorException(
      'Không tìm thấy cổng dự phòng trống (9225-9230) để khởi chạy Chrome làm việc.',
    );
  }

  inspectPort9222OsState(
    port = this.activeDebugPort,
    profileDir = this.getWorkingProfileDir(),
  ): Chrome9222OsState {
    if (process.platform !== 'win32') {
      return {
        listening: false,
        pid: null,
        processName: '',
        isAutomationProfile: false,
        treePids: [],
        profilePids: [],
        commandLine: '',
        isGhostOrHeadless: false,
        ghostReason: 'NOT_LISTENING',
        hwnd: null,
        windowTitle: '',
        isWindowVisible: false,
        isIconic: false,
        cloaked: 0,
        bounds: null,
        boundsOnPrimaryScreen: false,
        callerDesktop: process.platform,
        inspectedDesktop: process.platform,
      };
    }

    const raw = runPsScript<RawPsInspectOutput>(WIN32_INSPECT_PORT_9222_PS, [
      String(port),
      profileDir,
    ]);

    if (!raw || !raw.listening || !raw.ownerPid) {
      return {
        listening: false,
        pid: null,
        processName: raw?.processName || '',
        isAutomationProfile: false,
        treePids: raw?.treePids || [],
        profilePids: raw?.profilePids || [],
        commandLine: raw?.commandLine || '',
        isGhostOrHeadless: false,
        ghostReason: 'NOT_LISTENING',
        hwnd: null,
        windowTitle: '',
        isWindowVisible: false,
        isIconic: false,
        cloaked: 0,
        bounds: null,
        boundsOnPrimaryScreen: false,
        callerDesktop: raw?.callerDesktop || 'unknown',
        inspectedDesktop: raw?.inspectedDesktop || 'Default',
      };
    }

    const commandLine = raw.commandLine || '';
    const processName = raw.processName || '';
    const isAutomationProfile = this.isAutomationProfileProcess(
      commandLine,
      processName,
      profileDir,
    );
    const hasHeadlessFlag = this.hasHeadlessCliFlag(commandLine);
    const bounds = raw.bounds || null;
    const isWindowVisible = Boolean(
      raw.hwnd && raw.hwnd > 0 && raw.isWindowVisible,
    );
    const boundsOnPrimaryScreen = this.isBoundsOnPrimaryMonitor(
      bounds,
      Boolean(raw.isIconic),
    );

    let isGhostOrHeadless = false;
    let ghostReason: Chrome9222GhostReason = 'NONE';

    if (hasHeadlessFlag) {
      isGhostOrHeadless = true;
      ghostReason = 'HEADLESS_CLI_FLAG';
    } else if (
      raw.openDefaultDesktopFailed &&
      (raw.callerDesktop || '').toLowerCase() !== 'default'
    ) {
      isGhostOrHeadless = true;
      ghostReason = 'NON_INTERACTIVE_DESKTOP';
    } else if (!raw.hwnd || raw.hwnd <= 0 || !isWindowVisible) {
      isGhostOrHeadless = true;
      ghostReason = 'NO_VISIBLE_HWND';
    } else if (!boundsOnPrimaryScreen) {
      ghostReason = 'BOUNDS_OFFSCREEN_OR_TOO_SMALL';
    }

    return {
      listening: true,
      pid: raw.ownerPid,
      processName,
      isAutomationProfile,
      treePids: Array.isArray(raw.treePids) ? raw.treePids : [],
      profilePids: Array.isArray(raw.profilePids) ? raw.profilePids : [],
      commandLine,
      isGhostOrHeadless,
      ghostReason,
      hwnd: raw.hwnd || null,
      windowTitle: raw.windowTitle || '',
      isWindowVisible,
      isIconic: Boolean(raw.isIconic),
      cloaked: Number(raw.cloaked || 0),
      bounds,
      boundsOnPrimaryScreen,
      callerDesktop: raw.callerDesktop || 'unknown',
      inspectedDesktop: raw.inspectedDesktop || 'Default',
    };
  }

  async getStatus(rawCdpUrl?: string): Promise<Chrome9222Status> {
    const cdpUrl = this.resolveEffectiveCdpUrl(rawCdpUrl);
    const port = this.extractCdpPort(cdpUrl);
    const profileDir = this.getWorkingProfileDir();

    const osState = this.inspectPort9222OsState(port, profileDir);
    const probe = await this.probeCdpEndpoint(port, 3500);
    const cdpReachable = probe.ok;
    const pages = probe.pages;

    const browserStr = `${probe.browserVersion || ''} ${probe.userAgent || ''}`;
    const isHeadlessHeader = /HeadlessChrome/i.test(browserStr);
    const isHeadless =
      isHeadlessHeader || osState.ghostReason === 'HEADLESS_CLI_FLAG';
    const alive = osState.listening || cdpReachable;

    if (!alive) {
      return {
        ok: false,
        connected: false,
        alive: false,
        visible: false,
        isHeadless: false,
        isGhostProcess: false,
        ghostPid: null,
        reason: 'not_running',
        detailReason: 'NOT_LISTENING',
        cdpUrl,
        port,
        pid: null,
        listeningPid: null,
        processName: '',
        isAutomationProfile: false,
        webSocketDebuggerUrl: null,
        latencyMs: probe.latencyMs,
        hwnd: null,
        visibleHwnd: null,
        mainWindowHandle: null,
        bounds: null,
        allTabsCount: 0,
        tabsCount: 0,
        pages: [],
        desktopInfo: osState.inspectedDesktop,
        message: `Chưa phát hiện cửa sổ Chrome làm việc trên cổng ${port}.`,
      };
    }

    const effectivePid = osState.pid;
    const effectiveHwnd = osState.hwnd;
    const hasPrimaryWindow =
      Boolean(effectiveHwnd && effectiveHwnd > 0) &&
      osState.isWindowVisible &&
      osState.boundsOnPrimaryScreen;

    const isReady =
      osState.listening &&
      !osState.isGhostOrHeadless &&
      !isHeadless &&
      hasPrimaryWindow &&
      cdpReachable &&
      Boolean(probe.webSocketDebuggerUrl) &&
      pages.length > 0;

    if (!isReady) {
      let detailReason: Chrome9222GhostReason = osState.ghostReason;
      if (isHeadlessHeader && detailReason === 'NONE') {
        detailReason = 'HEADLESS_CLI_FLAG';
      } else if (!cdpReachable && detailReason === 'NONE') {
        detailReason = 'CDP_UNREACHABLE';
      } else if (pages.length === 0 && detailReason === 'NONE') {
        detailReason = 'NO_PAGES';
      } else if (!hasPrimaryWindow && detailReason === 'NONE') {
        detailReason = osState.hwnd
          ? 'BOUNDS_OFFSCREEN_OR_TOO_SMALL'
          : 'NO_VISIBLE_HWND';
      }

      const isGhost = osState.isGhostOrHeadless || isHeadlessHeader;
      const errorDetail =
        detailReason === 'HEADLESS_CLI_FLAG'
          ? `Cổng ${port} đang bị chiếm bởi tiến trình chạy ẩn (PID=${effectivePid || '?'}).`
          : detailReason === 'NO_VISIBLE_HWND'
            ? `Tiến trình Chrome cổng ${port} (PID=${effectivePid || '?'}, desktop=${osState.callerDesktop}) đang chạy ẩn và không có cửa sổ hiển thị trên màn hình chính (HWND=0).`
            : detailReason === 'NON_INTERACTIVE_DESKTOP'
              ? `Không thể truy cập màn hình chính Default để xác minh cửa sổ Chrome (PID=${effectivePid || '?'}).`
              : detailReason === 'BOUNDS_OFFSCREEN_OR_TOO_SMALL'
                ? `Cửa sổ Chrome (PID=${effectivePid || '?'}, HWND=${effectiveHwnd || 0}) đang thu nhỏ hoặc nằm ngoài màn hình chính.`
                : detailReason === 'CDP_UNREACHABLE'
                  ? `Cổng ${port} đang lắng nghe (PID=${effectivePid || '?'}) nhưng không phản hồi CDP.`
                  : `Chrome cổng ${port} (PID=${effectivePid || '?'}) chưa có tab trình duyệt nào.`;

      return {
        ok: false,
        connected: false,
        alive: true,
        visible: false,
        isHeadless,
        isGhostProcess: isGhost,
        ghostPid: isGhost ? effectivePid : null,
        reason: 'hidden_or_headless_process',
        detailReason,
        cdpUrl: probe.ok ? probe.cdpUrl : cdpUrl,
        port,
        pid: effectivePid,
        listeningPid: effectivePid,
        processName: osState.processName,
        isAutomationProfile: osState.isAutomationProfile,
        webSocketDebuggerUrl: probe.webSocketDebuggerUrl,
        latencyMs: probe.latencyMs,
        hwnd: effectiveHwnd,
        visibleHwnd: hasPrimaryWindow ? effectiveHwnd : null,
        mainWindowHandle: hasPrimaryWindow ? effectiveHwnd : null,
        bounds: osState.bounds,
        allTabsCount: pages.length,
        tabsCount: pages.length,
        activeUrl: pages[0]?.url || '',
        pages,
        browserVersion: probe.browserVersion,
        desktopInfo: osState.inspectedDesktop,
        errorDetail,
        message: `${errorDetail} Hệ thống sẽ tự động thu hồi hoặc chuyển cổng sạch khi chạy công cụ, hoặc bấm "Mở Chrome".`,
      };
    }

    const activeUrl = pages[0]?.url || '';
    return {
      ok: true,
      connected: true,
      alive: true,
      visible: true,
      isHeadless: false,
      isGhostProcess: false,
      ghostPid: null,
      reason: 'ready',
      detailReason: 'NONE',
      cdpUrl: probe.cdpUrl,
      port,
      pid: effectivePid,
      listeningPid: effectivePid,
      processName: osState.processName,
      isAutomationProfile: osState.isAutomationProfile,
      webSocketDebuggerUrl: probe.webSocketDebuggerUrl,
      latencyMs: probe.latencyMs,
      hwnd: effectiveHwnd,
      visibleHwnd: effectiveHwnd,
      mainWindowHandle: effectiveHwnd,
      bounds: osState.bounds,
      allTabsCount: pages.length,
      tabsCount: pages.length,
      activeUrl,
      pages,
      browserVersion: probe.browserVersion,
      desktopInfo: osState.inspectedDesktop,
      message: `Đã kết nối Chrome cổng ${port} thật (PID=${effectivePid}, HWND=${effectiveHwnd}, ${pages.length} tab).`,
    };
  }

  async purgeGhost9222Process(
    port = this.activeDebugPort,
    profileDir = this.getWorkingProfileDir(),
  ): Promise<{ killedPids: number[]; removedLocks: string[] }> {
    const killedPids: number[] = [];
    if (process.platform === 'win32') {
      const osState = this.inspectPort9222OsState(port, profileDir);
      const treeSet = new Set(osState.treePids);

      // Bước 1: Nếu chủ cổng thuộc profile tự động hóa, diệt gọn cả cây tiến trình bằng /T trước
      if (osState.isAutomationProfile && osState.pid && osState.pid > 0) {
        try {
          execFileSync(
            'taskkill.exe',
            ['/F', '/T', '/PID', String(osState.pid)],
            { stdio: 'ignore', timeout: 5000 },
          );
          killedPids.push(osState.pid);
        } catch {
          try {
            execFileSync(
              'powershell.exe',
              [
                '-NoProfile',
                '-NonInteractive',
                '-Command',
                `Stop-Process -Id ${osState.pid} -Force -ErrorAction SilentlyContinue`,
              ],
              { stdio: 'ignore', timeout: 4000 },
            );
            killedPids.push(osState.pid);
          } catch {
            // Tiến trình đã kết thúc trước đó
          }
        }
      }

      // Bước 2: Chỉ dọn thêm các PID thuộc profile tự động hóa không nằm trong cây vừa diệt
      const extraProfilePids = Array.from(new Set(osState.profilePids)).filter(
        (n) =>
          Number.isFinite(n) &&
          n > 0 &&
          n !== osState.pid &&
          !(osState.isAutomationProfile && treeSet.has(n)),
      );
      if (extraProfilePids.length > 0) {
        try {
          execFileSync(
            'powershell.exe',
            [
              '-NoProfile',
              '-NonInteractive',
              '-Command',
              `Stop-Process -Id @(${extraProfilePids.join(',')}) -Force -ErrorAction SilentlyContinue`,
            ],
            { stdio: 'ignore', timeout: 5000 },
          );
          killedPids.push(...extraProfilePids);
        } catch {
          // Tiến trình đã kết thúc trước đó
        }
      }
    }

    // Chờ tối thiểu 800ms cho cổng giải phóng hoàn toàn rồi xác nhận lại
    await new Promise((r) => setTimeout(r, 800));
    for (let i = 0; i < 6; i++) {
      const free = await this.isTcpPortFreeOnLocalhost(port);
      if (free) break;
      await new Promise((r) => setTimeout(r, 300));
    }

    const removedLocks = cleanProfileSingletonLocks(profileDir);
    return { killedPids, removedLocks };
  }

  resetProfileWindowPlacement(profileDir: string): void {
    const prefsPath = path.join(profileDir, 'Default', 'Preferences');
    if (!fs.existsSync(prefsPath)) return;
    try {
      const raw = fs.readFileSync(prefsPath, 'utf8');
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      const browserSection =
        parsed.browser && typeof parsed.browser === 'object'
          ? (parsed.browser as Record<string, unknown>)
          : {};
      browserSection.window_placement = {
        bottom: TARGET_WINDOW_TOP + TARGET_WINDOW_HEIGHT,
        left: TARGET_WINDOW_LEFT,
        maximized: false,
        right: TARGET_WINDOW_LEFT + TARGET_WINDOW_WIDTH,
        top: TARGET_WINDOW_TOP,
        work_area_bottom: 1040,
        work_area_left: 0,
        work_area_right: 1920,
        work_area_top: 0,
      };
      parsed.browser = browserSection;
      fs.writeFileSync(prefsPath, JSON.stringify(parsed), 'utf8');
    } catch (err) {
      this.logger.warn(
        `Bỏ qua cập nhật vị trí cửa sổ trong Preferences: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }

  private launchChromeViaInteractiveShell(
    chromeExe: string,
    chromeArgs: string,
  ): { method: string; pid: number; win32Err: number } {
    if (process.platform !== 'win32') {
      throw new InternalServerErrorException(
        'Trình khởi chạy Chrome WinSta0 Default chỉ hỗ trợ hệ điều hành Windows.',
      );
    }
    const payloadB64 = Buffer.from(
      JSON.stringify({ chromeExe, chromeArgs }),
      'utf8',
    ).toString('base64');
    const res = runPsScript<{
      ok: boolean;
      method: string;
      pid?: number;
      win32Err?: number;
    }>(WIN32_LAUNCH_ON_DEFAULT_DESKTOP_PS, [payloadB64]);
    if (!res?.ok) {
      throw new InternalServerErrorException(
        'Không thể khởi chạy cửa sổ Chrome làm việc trên màn hình chính WinSta0 Default.',
      );
    }
    return {
      method: res.method || 'create_process_default_desktop',
      pid: Number(res.pid || 0),
      win32Err: Number(res.win32Err || 0),
    };
  }

  focusWindowByPort(
    port = this.activeDebugPort,
    profileDir = this.getWorkingProfileDir(),
  ): boolean {
    if (process.platform !== 'win32') return false;
    const osState = this.inspectPort9222OsState(port, profileDir);
    if (!osState.hwnd || osState.hwnd <= 0) return false;
    const res = runPsScript<{ ok?: boolean }>(WIN32_BRING_CHROME_TO_FRONT_PS, [
      String(osState.hwnd),
      String(TARGET_WINDOW_LEFT),
      String(TARGET_WINDOW_TOP),
      String(TARGET_WINDOW_WIDTH),
      String(TARGET_WINDOW_HEIGHT),
    ]);
    return Boolean(res?.ok);
  }

  async bringChrome9222ToFront(params: {
    cdpUrl: string;
    port: number;
    targetUrl: string;
    profileDir: string;
    webSocketDebuggerUrl?: string | null;
    preferredUrlMatcher?: (url: string) => boolean;
  }): Promise<{ activeUrl: string }> {
    let activeUrl = params.targetUrl;
    let browser: Browser | null = null;
    try {
      let wsEndpoint = (params.webSocketDebuggerUrl || '').trim();
      if (!wsEndpoint) {
        const probe = await this.probeCdpEndpoint(params.port, 3500);
        wsEndpoint = probe.webSocketDebuggerUrl || '';
      }
      if (wsEndpoint) {
        browser = await chromium.connectOverCDP(wsEndpoint, { timeout: 10000 });
        const ctx = browser.contexts()[0];
        const pages = browser.contexts().flatMap((c) => c.pages());

        let targetHostname = '';
        try {
          targetHostname = new URL(params.targetUrl).hostname.toLowerCase();
        } catch {
          targetHostname = '';
        }

        let targetPage: Page | undefined =
          (params.preferredUrlMatcher &&
            pages.find((p) => !p.isClosed() && params.preferredUrlMatcher!(p.url()))) ||
          (isGoogleFlowUrl(params.targetUrl)
            ? pages.find((p) => !p.isClosed() && isGoogleFlowUrl(p.url()))
            : undefined) ||
          (targetHostname
            ? pages.find(
                (p) =>
                  !p.isClosed() &&
                  p.url().toLowerCase().includes(targetHostname),
              )
            : undefined);

        if (!targetPage && ctx) {
          const blankPage = pages.find(
            (p) =>
              !p.isClosed() &&
              (/^(?:about:blank|chrome:\/\/newtab\/?)/i.test(p.url()) ||
                p.url() === ''),
          );
          if (blankPage) {
            await blankPage
              .goto(params.targetUrl, {
                waitUntil: 'domcontentloaded',
                timeout: 25000,
              })
              .catch(() => undefined);
            targetPage = blankPage;
          } else {
            const created = await ctx.newPage().catch(() => null);
            if (created) {
              await created
                .goto(params.targetUrl, {
                  waitUntil: 'domcontentloaded',
                  timeout: 25000,
                })
                .catch(() => undefined);
              targetPage = created;
            }
          }
        }

        if (!targetPage) {
          targetPage = pages.find((p) => !p.isClosed());
        }

        if (targetPage && ctx) {
          const curUrl = targetPage.url() || '';
          const desiredLower = (params.targetUrl || '').toLowerCase();
          const curIsBlank =
            /^(?:about:blank|chrome:\/\/newtab\/?)/i.test(curUrl) ||
            curUrl === '';
          const targetHasDeepPath = (() => {
            try {
              const u = new URL(params.targetUrl);
              return u.pathname.length > 1;
            } catch {
              return false;
            }
          })();
          const needNavigateSpecific =
            Boolean(params.targetUrl) &&
            params.targetUrl !== 'about:blank' &&
            (curIsBlank ||
              (targetHasDeepPath &&
                !curUrl.toLowerCase().includes(
                  desiredLower.replace(/^https?:\/\//i, '').replace(/\/+$/, ''),
                )));

          if (needNavigateSpecific) {
            await targetPage
              .goto(params.targetUrl, {
                waitUntil: 'domcontentloaded',
                timeout: 25000,
              })
              .catch(() => undefined);
          }

          activeUrl = targetPage.url() || params.targetUrl;
          await targetPage.bringToFront().catch(() => undefined);
          try {
            const cdp = await ctx.newCDPSession(targetPage);
            const win = (await cdp.send('Browser.getWindowForTarget')) as {
              windowId?: number;
            };
            if (typeof win?.windowId === 'number') {
              await cdp
                .send('Browser.setWindowBounds', {
                  windowId: win.windowId,
                  bounds: { windowState: 'normal' },
                })
                .catch(() => undefined);
              await cdp
                .send('Browser.setWindowBounds', {
                  windowId: win.windowId,
                  bounds: {
                    left: TARGET_WINDOW_LEFT,
                    top: TARGET_WINDOW_TOP,
                    width: TARGET_WINDOW_WIDTH,
                    height: TARGET_WINDOW_HEIGHT,
                  },
                })
                .catch(() => undefined);
            }
            await cdp.detach().catch(() => undefined);
          } catch {
            // Bỏ qua lỗi setWindowBounds qua CDP; bước Win32 bên dưới sẽ xử lý
          }
          await targetPage.bringToFront().catch(() => undefined);
        }
      }
    } catch {
      // Bỏ qua lỗi gắn CDP ở bước focus; bước kiểm tra OS sẽ xử lý tiếp
    } finally {
      if (browser) {
        // Trong Playwright, close() trên browser connectOverCDP chỉ ngắt kết nối WebSocket CDP
        await browser.close().catch(() => undefined);
      }
    }

    this.focusWindowByPort(params.port, params.profileDir);
    return { activeUrl };
  }

  async openOrFocusChrome9222(
    targetUrl: string,
    opts?: {
      cdpUrl?: string;
      forceRestart?: boolean;
      preferredUrlMatcher?: (url: string) => boolean;
      onLog?: (level: 'info' | 'warn' | 'success' | 'error', msg: string) => void;
    },
  ): Promise<OpenChrome9222Result> {
    if (this.launchInFlight) {
      return this.launchInFlight;
    }
    const run = this.openOrFocusChrome9222Internal(targetUrl, opts).finally(
      () => {
        this.launchInFlight = null;
      },
    );
    this.launchInFlight = run;
    return run;
  }

  private async openOrFocusChrome9222Internal(
    targetUrl: string,
    opts?: {
      cdpUrl?: string;
      forceRestart?: boolean;
      preferredUrlMatcher?: (url: string) => boolean;
      onLog?: (level: 'info' | 'warn' | 'success' | 'error', msg: string) => void;
    },
  ): Promise<OpenChrome9222Result> {
    let cdpUrl = this.resolveEffectiveCdpUrl(opts?.cdpUrl);
    let port = this.extractCdpPort(cdpUrl);
    const profileDir = this.getWorkingProfileDir();
    const log = opts?.onLog || (() => undefined);

    if (!opts?.forceRestart) {
      const preStatus = await this.getStatus(cdpUrl);
      if (
        preStatus.ok &&
        preStatus.connected &&
        preStatus.pid &&
        preStatus.hwnd &&
        preStatus.webSocketDebuggerUrl
      ) {
        const { activeUrl } = await this.bringChrome9222ToFront({
          cdpUrl: preStatus.cdpUrl,
          port: preStatus.port,
          targetUrl,
          profileDir,
          webSocketDebuggerUrl: preStatus.webSocketDebuggerUrl,
          preferredUrlMatcher: opts?.preferredUrlMatcher,
        });
        const postExisting = await this.getStatus(preStatus.cdpUrl);
        if (
          postExisting.ok &&
          postExisting.connected &&
          postExisting.pid &&
          postExisting.hwnd &&
          postExisting.bounds &&
          this.isBoundsOnPrimaryMonitor(postExisting.bounds, false)
        ) {
          const msg = `Đã kích hoạt cửa sổ Chrome cổng ${postExisting.port} hiển thị trên màn hình (PID=${postExisting.pid}, HWND=${postExisting.hwnd}, ${postExisting.allTabsCount} tab).`;
          log('success', msg);
          return {
            ok: true,
            port: postExisting.port,
            cdpUrl: postExisting.cdpUrl,
            pid: postExisting.pid,
            hwnd: postExisting.hwnd,
            bounds: postExisting.bounds,
            activeUrl: postExisting.activeUrl || activeUrl,
            tabsCount: postExisting.allTabsCount,
            webSocketDebuggerUrl: postExisting.webSocketDebuggerUrl,
            latencyMs: postExisting.latencyMs,
            status: postExisting,
            message: msg,
          };
        }
      }
    }

    const osBefore = this.inspectPort9222OsState(port, profileDir);

    if (osBefore.listening) {
      if (opts?.forceRestart) {
        if (osBefore.isAutomationProfile) {
          log(
            'info',
            `Đang khởi động lại Chrome làm việc trên cổng ${port} (PID=${osBefore.pid})...`,
          );
          await this.purgeGhost9222Process(port, profileDir);
        } else {
          const fallbackPort = await this.findCleanFallbackPort(profileDir);
          log(
            'warn',
            `Cổng ${port} đang thuộc phần mềm khác hoặc Chrome cá nhân (${osBefore.processName || 'tiến trình ngoài'}, PID=${osBefore.pid}). Hệ thống giữ nguyên tiến trình này và tự động chuyển sang cổng dự phòng sạch ${fallbackPort}.`,
          );
          this.activeDebugPort = fallbackPort;
          port = fallbackPort;
          cdpUrl = `http://127.0.0.1:${port}`;
          if (osBefore.profilePids.length > 0) {
            await this.purgeGhost9222Process(port, profileDir);
          } else {
            cleanProfileSingletonLocks(profileDir);
          }
        }
      } else {
        const retryProbe = await this.probeCdpWithRetry(port, 3500);
        if (
          retryProbe.ok &&
          !osBefore.isGhostOrHeadless &&
          osBefore.hwnd &&
          osBefore.hwnd > 0
        ) {
          log(
            'info',
            `Phát hiện cửa sổ Chrome cổng ${port} đã tồn tại (PID=${osBefore.pid}, HWND=${osBefore.hwnd}), đang kéo lên màn hình chính...`,
          );
          const { activeUrl } = await this.bringChrome9222ToFront({
            cdpUrl: retryProbe.cdpUrl,
            port,
            targetUrl,
            profileDir,
            webSocketDebuggerUrl: retryProbe.webSocketDebuggerUrl,
            preferredUrlMatcher: opts?.preferredUrlMatcher,
          });
          const postRestored = await this.getStatus(retryProbe.cdpUrl);
          if (
            postRestored.ok &&
            postRestored.connected &&
            postRestored.pid &&
            postRestored.hwnd &&
            postRestored.bounds &&
            this.isBoundsOnPrimaryMonitor(postRestored.bounds, false)
          ) {
            const msg = `Đã khôi phục và kéo cửa sổ Chrome cổng ${postRestored.port} lên màn hình chính (PID=${postRestored.pid}, HWND=${postRestored.hwnd}).`;
            log('success', msg);
            return {
              ok: true,
              port: postRestored.port,
              cdpUrl: postRestored.cdpUrl,
              pid: postRestored.pid,
              hwnd: postRestored.hwnd,
              bounds: postRestored.bounds,
              activeUrl: postRestored.activeUrl || activeUrl,
              tabsCount: postRestored.allTabsCount,
              webSocketDebuggerUrl: postRestored.webSocketDebuggerUrl,
              latencyMs: postRestored.latencyMs,
              status: postRestored,
              message: msg,
            };
          }
        }

        if (osBefore.isAutomationProfile) {
          const healReason = !retryProbe.ok
            ? `Cổng ${port} bị treo phản hồi CDP (PID=${osBefore.pid || '?'}), hệ thống đang tự động thu hồi và khởi động lại Chrome làm việc...`
            : `Phát hiện tiến trình Chrome làm việc cổng ${port} chạy ẩn hoặc lỗi (${osBefore.ghostReason}, PID=${osBefore.pid || '?'}). Hệ thống đang tự động thu hồi và khởi động lại...`;
          log('warn', healReason);
          await this.purgeGhost9222Process(port, profileDir);
        } else {
          const fallbackPort = await this.findCleanFallbackPort(profileDir);
          log(
            'warn',
            `Cổng ${port} đang bị phần mềm khác hoặc Chrome cá nhân chiếm dụng (${osBefore.processName || 'tiến trình ngoài'}, PID=${osBefore.pid || '?'}). Hệ thống giữ nguyên tiến trình đó và tự động chuyển sang cổng dự phòng sạch ${fallbackPort}.`,
          );
          this.activeDebugPort = fallbackPort;
          port = fallbackPort;
          cdpUrl = `http://127.0.0.1:${port}`;
          if (osBefore.profilePids.length > 0) {
            await this.purgeGhost9222Process(port, profileDir);
          } else {
            cleanProfileSingletonLocks(profileDir);
          }
        }
      }
    } else if (osBefore.profilePids.length > 0) {
      log(
        'warn',
        `Phát hiện tiến trình Chrome cũ giữ hồ sơ google-flow-chrome-profile (PID=${osBefore.profilePids.join(', ')}) nhưng chưa mở cổng ${port}. Đang thu hồi để khởi động sạch...`,
      );
      await this.purgeGhost9222Process(port, profileDir);
    } else {
      cleanProfileSingletonLocks(profileDir);
    }

    const chromeExe = findChromeExecutable();
    fs.mkdirSync(profileDir, { recursive: true });
    cleanProfileSingletonLocks(profileDir);
    this.resetProfileWindowPlacement(profileDir);

    const safeTargetUrl = (targetUrl || 'about:blank').replace(/"/g, '');
    const chromeArgs = buildWorkingChromeLaunchArgs({
      port,
      profileDir,
      targetUrl: safeTargetUrl,
      left: TARGET_WINDOW_LEFT,
      top: TARGET_WINDOW_TOP,
      width: TARGET_WINDOW_WIDTH,
      height: TARGET_WINDOW_HEIGHT,
    });

    log(
      'info',
      `Đang khởi chạy Chrome làm việc cổng ${port} trên màn hình chính (vị trí ${TARGET_WINDOW_LEFT},${TARGET_WINDOW_TOP} kích thước ${TARGET_WINDOW_WIDTH}x${TARGET_WINDOW_HEIGHT})...`,
    );
    const launchMeta = this.launchChromeViaInteractiveShell(chromeExe, chromeArgs);
    log(
      'info',
      `Đã gửi lệnh khởi chạy Chrome qua ${launchMeta.method} (spawnPid=${launchMeta.pid}, win32Err=${launchMeta.win32Err}). Đang chờ cổng ${port} phản hồi CDP...`,
    );

    let focusedOnce = false;
    let activeUrlResolved = safeTargetUrl;

    for (let i = 0; i < 18; i++) {
      await new Promise((r) => setTimeout(r, 450));
      const probeNow = await this.probeCdpEndpoint(port, 1500);
      if (!probeNow.ok || (probeNow.pages.length === 0 && i < 6)) {
        continue;
      }

      const osNow = this.inspectPort9222OsState(port, profileDir);
      if (osNow.listening && !osNow.isGhostOrHeadless && osNow.hwnd) {
        if (!focusedOnce) {
          focusedOnce = true;
          const focusRes = await this.bringChrome9222ToFront({
            cdpUrl: probeNow.cdpUrl,
            port,
            targetUrl: safeTargetUrl,
            profileDir,
            webSocketDebuggerUrl: probeNow.webSocketDebuggerUrl,
            preferredUrlMatcher: opts?.preferredUrlMatcher,
          });
          activeUrlResolved = focusRes.activeUrl || safeTargetUrl;
        }
        const verified = await this.getStatus(probeNow.cdpUrl);
        if (
          verified.ok &&
          verified.connected &&
          verified.pid &&
          verified.hwnd &&
          verified.bounds &&
          this.isBoundsOnPrimaryMonitor(verified.bounds, false)
        ) {
          this.activeDebugPort = port;
          const msg = `Đã mở cửa sổ Chrome cổng ${verified.port} trên màn hình chính (PID=${verified.pid}, HWND=${verified.hwnd}, ${verified.allTabsCount} tab, phản hồi ${verified.latencyMs ?? 0}ms).`;
          log('success', msg);
          return {
            ok: true,
            port: verified.port,
            cdpUrl: verified.cdpUrl,
            pid: verified.pid,
            hwnd: verified.hwnd,
            bounds: verified.bounds,
            activeUrl: verified.activeUrl || activeUrlResolved,
            tabsCount: verified.allTabsCount,
            webSocketDebuggerUrl: verified.webSocketDebuggerUrl,
            latencyMs: verified.latencyMs,
            status: verified,
            message: msg,
          };
        }
      }
    }

    const finalStatus = await this.getStatus(cdpUrl);
    const diagMsg =
      `Không thể xác minh cửa sổ Chrome cổng ${port} hiển thị trên màn hình chính (PID=${finalStatus.pid || 0}, HWND=${finalStatus.hwnd || 0}, lý do=${finalStatus.detailReason}, desktop=${finalStatus.desktopInfo || 'unknown'}). ` +
      (finalStatus.errorDetail || finalStatus.message);

    log('error', diagMsg);
    throw new InternalServerErrorException({
      ok: false,
      connected: false,
      port,
      cdpUrl,
      pid: finalStatus.pid,
      hwnd: finalStatus.hwnd,
      reason: finalStatus.detailReason,
      bounds: finalStatus.bounds,
      desktopInfo: finalStatus.desktopInfo,
      message: diagMsg,
    });
  }

  async ensureHealthyBrowser(
    targetUrl?: string,
    opts?: {
      cdpUrl?: string;
      forceRestart?: boolean;
      preferredUrlMatcher?: (url: string) => boolean;
      onLog?: (level: 'info' | 'warn' | 'success' | 'error', msg: string) => void;
    },
  ): Promise<Chrome9222Status> {
    const effectiveCdpUrl = this.resolveEffectiveCdpUrl(opts?.cdpUrl);
    if (!opts?.forceRestart) {
      const current = await this.getStatus(effectiveCdpUrl);
      if (
        current.ok &&
        current.connected &&
        current.pid &&
        current.hwnd &&
        current.webSocketDebuggerUrl
      ) {
        return current;
      }
    }

    const launched = await this.openOrFocusChrome9222(
      (targetUrl || '').trim() || 'about:blank',
      {
        cdpUrl: effectiveCdpUrl,
        forceRestart: opts?.forceRestart,
        preferredUrlMatcher: opts?.preferredUrlMatcher,
        onLog: opts?.onLog,
      },
    );
    return launched.status;
  }

  async connectCdpBrowser(opts?: {
    cdpUrl?: string;
    targetUrl?: string;
    autoHeal?: boolean;
    forceRestart?: boolean;
    preferredUrlMatcher?: (url: string) => boolean;
    onLog?: (level: 'info' | 'warn' | 'success' | 'error', msg: string) => void;
    timeoutMs?: number;
  }): Promise<{
    browser: Browser;
    status: Chrome9222Status;
    wsEndpoint: string;
    disconnect: () => Promise<void>;
  }> {
    const effectiveCdpUrl = this.resolveEffectiveCdpUrl(opts?.cdpUrl);
    const status =
      opts?.autoHeal === false
        ? await this.assertRealChrome9222Ready(effectiveCdpUrl)
        : await this.ensureHealthyBrowser(opts?.targetUrl, {
            cdpUrl: effectiveCdpUrl,
            forceRestart: opts?.forceRestart,
            preferredUrlMatcher: opts?.preferredUrlMatcher,
            onLog: opts?.onLog,
          });

    let wsEndpoint = (status.webSocketDebuggerUrl || '').trim();
    if (!wsEndpoint) {
      const probe = await this.probeCdpWithRetry(status.port, 3500);
      wsEndpoint = probe.webSocketDebuggerUrl || '';
    }
    if (!wsEndpoint) {
      throw new BadRequestException(
        `Không lấy được WebSocket CDP từ Chrome cổng ${status.port}. Vui lòng bấm "Khởi động lại Chrome".`,
      );
    }

    let browser: Browser;
    try {
      browser = await chromium.connectOverCDP(wsEndpoint, {
        timeout: opts?.timeoutMs ?? 30000,
      });
    } catch (err) {
      throw new BadRequestException(
        `Không kết nối được WebSocket CDP tới Chrome cổng ${status.port} (${wsEndpoint}). (${
          err instanceof Error ? err.message : String(err)
        })`,
      );
    }

    return {
      browser,
      status,
      wsEndpoint,
      disconnect: async () => {
        // Trong Playwright, close() trên kết nối CDP chỉ ngắt WebSocket client, không tắt trình duyệt Chrome
        await browser.close().catch(() => undefined);
      },
    };
  }

  async withCdpBrowser<T>(
    fn: (browser: Browser, status: Chrome9222Status) => Promise<T>,
    opts?: {
      cdpUrl?: string;
      targetUrl?: string;
      autoHeal?: boolean;
      preferredUrlMatcher?: (url: string) => boolean;
      onLog?: (level: 'info' | 'warn' | 'success' | 'error', msg: string) => void;
      timeoutMs?: number;
    },
  ): Promise<T> {
    const conn = await this.connectCdpBrowser(opts);
    try {
      return await fn(conn.browser, conn.status);
    } finally {
      await conn.disconnect();
    }
  }

  async assertRealChrome9222Ready(rawCdpUrl?: string): Promise<Chrome9222Status> {
    const effective = this.resolveEffectiveCdpUrl(rawCdpUrl);
    const status = await this.getStatus(effective);
    if (!status.connected || !status.pid || !status.hwnd) {
      throw new BadRequestException(
        status.errorDetail ||
          status.message ||
          `Chrome cổng ${status.port} chưa sẵn sàng trên màn hình chính. Vui lòng bấm "Mở Chrome".`,
      );
    }
    return status;
  }
}
