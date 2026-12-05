import {
  BadRequestException,
  Injectable,
  InternalServerErrorException,
  Logger,
} from '@nestjs/common';
import axios from 'axios';
import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { chromium, type Browser, type Page } from 'playwright';
import {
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
  pid: number;
  hwnd: number;
  bounds: Chrome9222Rect;
  activeUrl: string;
  tabsCount: number;
  status: Chrome9222Status;
  message: string;
}

interface RawPsInspectOutput {
  listening: boolean;
  ownerPid: number | null;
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
const TARGET_WINDOW_WIDTH = 1280;
const TARGET_WINDOW_HEIGHT = 790;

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
$allChrome = Get-CimInstance Win32_Process -Filter "Name='chrome.exe'" -ErrorAction SilentlyContinue
if ($ownerPid -gt 0) {
  $ownerProc = Get-CimInstance Win32_Process -Filter "ProcessId = $ownerPid" -ErrorAction SilentlyContinue
  if ($ownerProc -and $ownerProc.CommandLine) {
    $commandLine = [string]$ownerProc.CommandLine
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
        // DESKTOP_READOBJECTS (0x0001) | DESKTOP_ENUMERATE (0x0040)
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
                if ((exStyle & 0x80) != 0) return true; // WS_EX_TOOLWINDOW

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
        si.dwFlags = 0x00000001; // STARTF_USESHOWWINDOW
        si.wShowWindow = 1;      // SW_SHOWNORMAL

        var cmdLine = new StringBuilder("\\"" + exePath + "\\" " + argsLine);
        PROCESS_INFORMATION pi;
        // 0x00000200 = CREATE_NEW_PROCESS_GROUP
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
      // ignore temp cleanup failure
    }
  }
}

@Injectable()
export class Chrome9222ManagerService {
  private readonly logger = new Logger(Chrome9222ManagerService.name);
  private launchInFlight: Promise<OpenChrome9222Result> | null = null;

  getWorkingProfileDir(): string {
    return resolveAppProfileDir('google-flow-chrome-profile');
  }

  normalizeCdpUrl(raw?: string): string {
    return normalizeCdpUrl(raw);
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

  inspectPort9222OsState(
    port = 9222,
    profileDir = this.getWorkingProfileDir(),
  ): Chrome9222OsState {
    if (process.platform !== 'win32') {
      return {
        listening: false,
        pid: null,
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
    const hasHeadlessFlag = this.hasHeadlessCliFlag(commandLine);
    const bounds = raw.bounds || null;
    const isWindowVisible = Boolean(raw.hwnd && raw.hwnd > 0 && raw.isWindowVisible);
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
    const cdpUrl = this.normalizeCdpUrl(rawCdpUrl);
    const port = this.extractCdpPort(cdpUrl);
    const profileDir = this.getWorkingProfileDir();

    const osState = this.inspectPort9222OsState(port, profileDir);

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
        axios.get<Chrome9222TabSummary[]>(`${cdpUrl}/json/list`, {
          timeout: 2000,
        }),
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

    const browserStr = `${versionData?.Browser || ''} ${versionData?.['User-Agent'] || ''}`;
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
        hwnd: null,
        visibleHwnd: null,
        mainWindowHandle: null,
        bounds: null,
        allTabsCount: 0,
        tabsCount: 0,
        pages: [],
        desktopInfo: osState.inspectedDesktop,
        message: 'Chua phat hien cua so Chrome 9222 dang chay.',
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
          ? `Cong ${port} dang bi chiem boi tien trinh headless (PID=${effectivePid || '?'}).`
          : detailReason === 'NO_VISIBLE_HWND'
            ? `Tien trinh Chrome cong ${port} (PID=${effectivePid || '?'}, desktop=${osState.callerDesktop}) dang chay an va KHONG co cua so tren man hinh Default (HWND=0).`
            : detailReason === 'NON_INTERACTIVE_DESKTOP'
              ? `Khong the truy cap desktop Default de xac minh cua so Chrome PID=${effectivePid || '?'}.`
              : detailReason === 'BOUNDS_OFFSCREEN_OR_TOO_SMALL'
                ? `Cua so Chrome PID=${effectivePid || '?'} HWND=${effectiveHwnd || 0} dang thu nho hoac nam ngoai man hinh chinh.`
                : detailReason === 'CDP_UNREACHABLE'
                  ? `Cong ${port} dang lang nghe (PID=${effectivePid || '?'}) nhung khong phan hoi CDP.`
                  : `Chrome cong ${port} (PID=${effectivePid || '?'}) chua co tab trinh duyet nao.`;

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
        cdpUrl,
        port,
        pid: effectivePid,
        listeningPid: effectivePid,
        hwnd: effectiveHwnd,
        visibleHwnd: hasPrimaryWindow ? effectiveHwnd : null,
        mainWindowHandle: hasPrimaryWindow ? effectiveHwnd : null,
        bounds: osState.bounds,
        allTabsCount: pages.length,
        tabsCount: pages.length,
        activeUrl: pages[0]?.url || '',
        pages,
        browserVersion: versionData?.Browser,
        desktopInfo: osState.inspectedDesktop,
        errorDetail,
        message: `${errorDetail} Hay bam "Mo Chrome lam viec" de don tien trinh an va mo cua so that.`,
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
      cdpUrl,
      port,
      pid: effectivePid,
      listeningPid: effectivePid,
      hwnd: effectiveHwnd,
      visibleHwnd: effectiveHwnd,
      mainWindowHandle: effectiveHwnd,
      bounds: osState.bounds,
      allTabsCount: pages.length,
      tabsCount: pages.length,
      activeUrl,
      pages,
      browserVersion: versionData?.Browser,
      desktopInfo: osState.inspectedDesktop,
      message: `Da ket noi Chrome 9222 that (PID=${effectivePid}, HWND=${effectiveHwnd}, ${pages.length} tab).`,
    };
  }

  async purgeGhost9222Process(
    port = 9222,
    profileDir = this.getWorkingProfileDir(),
  ): Promise<{ killedPids: number[]; removedLocks: string[] }> {
    const killedPids: number[] = [];
    if (process.platform === 'win32') {
      const osState = this.inspectPort9222OsState(port, profileDir);
      const targets = Array.from(
        new Set([
          ...(osState.pid ? [osState.pid] : []),
          ...osState.treePids,
          ...osState.profilePids,
        ]),
      ).filter((n) => Number.isFinite(n) && n > 0);

      for (const targetPid of targets) {
        try {
          execFileSync('taskkill.exe', ['/F', '/T', '/PID', String(targetPid)], {
            stdio: 'ignore',
            timeout: 5000,
          });
          killedPids.push(targetPid);
        } catch {
          try {
            execFileSync(
              'powershell.exe',
              [
                '-NoProfile',
                '-NonInteractive',
                '-Command',
                `Stop-Process -Id ${targetPid} -Force -ErrorAction SilentlyContinue`,
              ],
              { stdio: 'ignore', timeout: 4000 },
            );
            killedPids.push(targetPid);
          } catch {
            // already terminated
          }
        }
      }
    }

    // Wait >= 600ms and confirm port 9222 is completely released
    for (let i = 0; i < 8; i++) {
      await new Promise((r) => setTimeout(r, 300));
      const post = this.inspectPort9222OsState(port, profileDir);
      if (!post.listening && i >= 1) break;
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
        bottom: 840,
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
        `Bo qua cap nhat window_placement trong Preferences: ${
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
        'Chrome9222ManagerService WinSta0 Default launcher chi ho tro Windows.',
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
        'Khong the khoi chay cua so Chrome tren man hinh chinh WinSta0 Default.',
      );
    }
    return {
      method: res.method || 'create_process_default_desktop',
      pid: Number(res.pid || 0),
      win32Err: Number(res.win32Err || 0),
    };
  }

  async bringChrome9222ToFront(params: {
    cdpUrl: string;
    port: number;
    targetUrl: string;
    profileDir: string;
    preferredUrlMatcher?: (url: string) => boolean;
  }): Promise<{ activeUrl: string }> {
    let activeUrl = params.targetUrl;
    let browser: Browser | null = null;
    try {
      browser = await chromium.connectOverCDP(params.cdpUrl, { timeout: 6000 });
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
        (targetHostname
          ? pages.find((p) => !p.isClosed() && p.url().toLowerCase().includes(targetHostname))
          : undefined);

      if (!targetPage && ctx) {
        const blankPage = pages.find(
          (p) =>
            !p.isClosed() &&
            (/^(?:about:blank|chrome:\/\/newtab\/?)/i.test(p.url()) || p.url() === ''),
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
          // ignore CDP bounds error
        }
        await targetPage.bringToFront().catch(() => undefined);
      }
    } catch {
      // ignore CDP attach error during focus step; OS check runs right after
    } finally {
      if (browser) {
        await browser.close().catch(() => undefined);
      }
    }

    if (process.platform === 'win32') {
      const osState = this.inspectPort9222OsState(params.port, params.profileDir);
      if (osState.hwnd && osState.hwnd > 0) {
        runPsScript(WIN32_BRING_CHROME_TO_FRONT_PS, [
          String(osState.hwnd),
          String(TARGET_WINDOW_LEFT),
          String(TARGET_WINDOW_TOP),
          String(TARGET_WINDOW_WIDTH),
          String(TARGET_WINDOW_HEIGHT),
        ]);
      }
    }

    return { activeUrl };
  }

  async openOrFocusChrome9222(
    targetUrl: string,
    opts?: {
      cdpUrl?: string;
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
      preferredUrlMatcher?: (url: string) => boolean;
      onLog?: (level: 'info' | 'warn' | 'success' | 'error', msg: string) => void;
    },
  ): Promise<OpenChrome9222Result> {
    const cdpUrl = this.normalizeCdpUrl(opts?.cdpUrl);
    const port = this.extractCdpPort(cdpUrl);
    const profileDir = this.getWorkingProfileDir();
    const log = opts?.onLog || (() => undefined);

    const preStatus = await this.getStatus(cdpUrl);
    if (preStatus.connected && preStatus.pid && preStatus.hwnd) {
      const { activeUrl } = await this.bringChrome9222ToFront({
        cdpUrl,
        port,
        targetUrl,
        profileDir,
        preferredUrlMatcher: opts?.preferredUrlMatcher,
      });
      const postExisting = await this.getStatus(cdpUrl);
      if (
        postExisting.ok &&
        postExisting.connected &&
        postExisting.pid &&
        postExisting.hwnd &&
        postExisting.bounds &&
        this.isBoundsOnPrimaryMonitor(postExisting.bounds, false)
      ) {
        const msg = `Da kich hoat cua so Chrome 9222 hien thi tren man hinh (PID=${postExisting.pid}, HWND=${postExisting.hwnd}, ${postExisting.allTabsCount} tab).`;
        log('success', msg);
        return {
          ok: true,
          pid: postExisting.pid,
          hwnd: postExisting.hwnd,
          bounds: postExisting.bounds,
          activeUrl: postExisting.activeUrl || activeUrl,
          tabsCount: postExisting.allTabsCount,
          status: postExisting,
          message: msg,
        };
      }
    }

    const osBefore = this.inspectPort9222OsState(port, profileDir);

    if (
      osBefore.listening &&
      !osBefore.isGhostOrHeadless &&
      osBefore.hwnd &&
      osBefore.hwnd > 0
    ) {
      log(
        'info',
        `Phat hien cua so Chrome 9222 da ton tai (PID=${osBefore.pid}, HWND=${osBefore.hwnd}), dang keo len man hinh chinh...`,
      );
      const { activeUrl } = await this.bringChrome9222ToFront({
        cdpUrl,
        port,
        targetUrl,
        profileDir,
        preferredUrlMatcher: opts?.preferredUrlMatcher,
      });
      const postRestored = await this.getStatus(cdpUrl);
      if (
        postRestored.ok &&
        postRestored.connected &&
        postRestored.pid &&
        postRestored.hwnd &&
        postRestored.bounds &&
        this.isBoundsOnPrimaryMonitor(postRestored.bounds, false)
      ) {
        const msg = `Da khoi phuc va keo cua so Chrome 9222 len man hinh chinh (PID=${postRestored.pid}, HWND=${postRestored.hwnd}).`;
        log('success', msg);
        return {
          ok: true,
          pid: postRestored.pid,
          hwnd: postRestored.hwnd,
          bounds: postRestored.bounds,
          activeUrl: postRestored.activeUrl || activeUrl,
          tabsCount: postRestored.allTabsCount,
          status: postRestored,
          message: msg,
        };
      }
    }

    if (osBefore.listening) {
      log(
        'warn',
        `Phat hien tien trinh Chrome 9222 an hoac loi (${osBefore.ghostReason}, PID=${osBefore.pid || '?'}). Dang dong rieng cay PID ${osBefore.pid || '?'}...`,
      );
      await this.purgeGhost9222Process(port, profileDir);
    } else if (osBefore.profilePids.length > 0) {
      log(
        'warn',
        `Phat hien Chrome cu giu profile google-flow-chrome-profile (PID=${osBefore.profilePids.join(', ')}) khong mo cong ${port}. Dang don sach...`,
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
    const chromeArgs = [
      `--remote-debugging-port=${port}`,
      '--remote-allow-origins=*',
      `--user-data-dir="${profileDir}"`,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-background-mode',
      '--disk-cache-size=52428800',
      '--media-cache-size=10485760',
      '--new-window',
      `--window-position=${TARGET_WINDOW_LEFT},${TARGET_WINDOW_TOP}`,
      `--window-size=${TARGET_WINDOW_WIDTH},${TARGET_WINDOW_HEIGHT}`,
      `"${safeTargetUrl}"`,
    ].join(' ');

    log(
      'info',
      `Dang khoi chay Chrome 9222 truc tiep tren WinSta0 Default (toa do ${TARGET_WINDOW_LEFT},${TARGET_WINDOW_TOP} kich thuoc ${TARGET_WINDOW_WIDTH}x${TARGET_WINDOW_HEIGHT})...`,
    );
    const launchMeta = this.launchChromeViaInteractiveShell(chromeExe, chromeArgs);
    log(
      'info',
      `Lenh khoi chay Chrome da gui qua ${launchMeta.method} (spawnPid=${launchMeta.pid}, win32Err=${launchMeta.win32Err}). Dang doi CDP va HWND tren WinSta0 Default...`,
    );

    let focusedOnce = false;
    let activeUrlResolved = safeTargetUrl;

    for (let i = 0; i < 16; i++) {
      await new Promise((r) => setTimeout(r, 450));
      const cdpPages = await axios
        .get<Chrome9222TabSummary[]>(`${cdpUrl}/json/list`, { timeout: 500 })
        .then((r) => (Array.isArray(r.data) ? r.data.filter((t) => t.type === 'page') : []))
        .catch(() => []);

      if (cdpPages.length === 0 && i < 6) {
        continue;
      }

      const osNow = this.inspectPort9222OsState(port, profileDir);
      if (osNow.listening && !osNow.isGhostOrHeadless && osNow.hwnd) {
        if (!focusedOnce) {
          focusedOnce = true;
          const focusRes = await this.bringChrome9222ToFront({
            cdpUrl,
            port,
            targetUrl: safeTargetUrl,
            profileDir,
            preferredUrlMatcher: opts?.preferredUrlMatcher,
          });
          activeUrlResolved = focusRes.activeUrl || safeTargetUrl;
        }
        const verified = await this.getStatus(cdpUrl);
        if (
          verified.ok &&
          verified.connected &&
          verified.pid &&
          verified.hwnd &&
          verified.bounds &&
          this.isBoundsOnPrimaryMonitor(verified.bounds, false)
        ) {
          const msg = `Da mo cua so Chrome 9222 that tren man hinh chinh (PID=${verified.pid}, HWND=${verified.hwnd}, ${verified.allTabsCount} tab).`;
          log('success', msg);
          return {
            ok: true,
            pid: verified.pid,
            hwnd: verified.hwnd,
            bounds: verified.bounds,
            activeUrl: verified.activeUrl || activeUrlResolved,
            tabsCount: verified.allTabsCount,
            status: verified,
            message: msg,
          };
        }
      }
    }

    // Strict post-flight check failed -> return detailed HTTP 500, NEVER report false success
    const finalStatus = await this.getStatus(cdpUrl);
    const diagMsg =
      `Khong the xac minh cua so Chrome 9222 hien thi tren man hinh chinh (PID=${finalStatus.pid || 0}, HWND=${finalStatus.hwnd || 0}, reason=${finalStatus.detailReason}, desktop=${finalStatus.desktopInfo || 'unknown'}). ` +
      (finalStatus.errorDetail || finalStatus.message);

    log('error', diagMsg);
    throw new InternalServerErrorException({
      ok: false,
      connected: false,
      pid: finalStatus.pid,
      hwnd: finalStatus.hwnd,
      reason: finalStatus.detailReason,
      bounds: finalStatus.bounds,
      desktopInfo: finalStatus.desktopInfo,
      message: diagMsg,
    });
  }

  async assertRealChrome9222Ready(rawCdpUrl?: string): Promise<Chrome9222Status> {
    const status = await this.getStatus(rawCdpUrl);
    if (!status.connected || !status.pid || !status.hwnd) {
      throw new BadRequestException(
        status.errorDetail ||
          status.message ||
          `Chrome Port 9222 chua san sang tren man hinh chinh. Hay bam "Mo Chrome lam viec".`,
      );
    }
    return status;
  }
}
