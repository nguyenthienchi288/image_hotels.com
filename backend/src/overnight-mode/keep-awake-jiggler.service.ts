import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { ChildProcessWithoutNullStreams, spawn } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as readline from 'readline';
import {
  OvernightJigglerStatus,
  OvernightTestJiggleResult,
} from './overnight-mode.types';

const WIN32_CSHARP_WORKER_PS = `
$ErrorActionPreference = 'Stop'
$source = @"
using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Threading;

public static class KeepAwakeWin32
{
    public const uint ES_CONTINUOUS = 0x80000000;
    public const uint ES_SYSTEM_REQUIRED = 0x00000001;
    public const uint ES_DISPLAY_REQUIRED = 0x00000002;
    public const uint ES_OVERNIGHT = ES_CONTINUOUS | ES_SYSTEM_REQUIRED | ES_DISPLAY_REQUIRED;

    public const int INPUT_MOUSE = 0;
    public const int INPUT_KEYBOARD = 1;
    public const uint MOUSEEVENTF_MOVE = 0x0001;
    public const ushort VK_F15 = 0x7E;
    public const uint KEYEVENTF_KEYUP = 0x0002;

    [StructLayout(LayoutKind.Sequential)]
    public struct POINT
    {
        public int X;
        public int Y;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct LASTINPUTINFO
    {
        public uint cbSize;
        public uint dwTime;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct MOUSEINPUT
    {
        public int dx;
        public int dy;
        public uint mouseData;
        public uint dwFlags;
        public uint time;
        public IntPtr dwExtraInfo;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct KEYBDINPUT
    {
        public ushort wVk;
        public ushort wScan;
        public uint dwFlags;
        public uint time;
        public IntPtr dwExtraInfo;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct HARDWAREINPUT
    {
        public uint uMsg;
        public ushort wParamL;
        public ushort wParamH;
    }

    [StructLayout(LayoutKind.Explicit)]
    public struct INPUTUNION
    {
        [FieldOffset(0)] public MOUSEINPUT mi;
        [FieldOffset(0)] public KEYBDINPUT ki;
        [FieldOffset(0)] public HARDWAREINPUT hi;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct INPUT
    {
        public int type;
        public INPUTUNION U;
    }

    [DllImport("kernel32.dll", SetLastError = true)]
    public static extern uint SetThreadExecutionState(uint esFlags);

    [DllImport("kernel32.dll")]
    public static extern uint GetTickCount();

    [DllImport("user32.dll", SetLastError = true)]
    public static extern uint SendInput(uint nInputs, INPUT[] pInputs, int cbSize);

    [DllImport("user32.dll", SetLastError = true)]
    public static extern bool GetLastInputInfo(ref LASTINPUTINFO plii);

    [DllImport("user32.dll", SetLastError = true)]
    public static extern bool GetCursorPos(out POINT lpPoint);

    public static uint GetLastInputIdleMs()
    {
        LASTINPUTINFO lii = new LASTINPUTINFO();
        lii.cbSize = (uint)Marshal.SizeOf(typeof(LASTINPUTINFO));
        if (!GetLastInputInfo(ref lii)) return 0;
        uint nowTicks = GetTickCount();
        return unchecked(nowTicks - lii.dwTime);
    }

    public static uint SendMouseMove(int dx, int dy, out int err)
    {
        err = 0;
        INPUT[] inputs = new INPUT[1];
        inputs[0].type = INPUT_MOUSE;
        inputs[0].U.mi = new MOUSEINPUT
        {
            dx = dx,
            dy = dy,
            mouseData = 0,
            dwFlags = MOUSEEVENTF_MOVE,
            time = 0,
            dwExtraInfo = IntPtr.Zero
        };
        uint sent = SendInput(1, inputs, Marshal.SizeOf(typeof(INPUT)));
        if (sent == 0) err = Marshal.GetLastWin32Error();
        return sent;
    }

    public static uint SendVirtualF15Pulse(out int err)
    {
        err = 0;
        INPUT[] inputs = new INPUT[2];
        inputs[0].type = INPUT_KEYBOARD;
        inputs[0].U.ki = new KEYBDINPUT
        {
            wVk = VK_F15,
            wScan = 0,
            dwFlags = 0,
            time = 0,
            dwExtraInfo = IntPtr.Zero
        };
        inputs[1].type = INPUT_KEYBOARD;
        inputs[1].U.ki = new KEYBDINPUT
        {
            wVk = VK_F15,
            wScan = 0,
            dwFlags = KEYEVENTF_KEYUP,
            time = 0,
            dwExtraInfo = IntPtr.Zero
        };
        uint sent = SendInput(2, inputs, Marshal.SizeOf(typeof(INPUT)));
        if (sent == 0) err = Marshal.GetLastWin32Error();
        return sent;
    }

    public static string JsonEscape(string s)
    {
        if (s == null) return "";
        return s.Replace("\\\\", "\\\\\\\\").Replace("\\"", "\\\\\\"").Replace("\\r", "").Replace("\\n", " ");
    }

    public static string PerformMicroJiggle(bool sendF15)
    {
        uint idleBefore = GetLastInputIdleMs();
        POINT pStart;
        bool cursorOk = GetCursorPos(out pStart);

        int e1; uint s1 = SendMouseMove(6, 2, out e1);
        Thread.Sleep(120);
        int e2; uint s2 = SendMouseMove(-6, -2, out e2);
        int ef = 0; uint sf = 0;
        if (sendF15)
        {
            sf = SendVirtualF15Pulse(out ef);
        }
        Thread.Sleep(40);

        POINT pEnd;
        GetCursorPos(out pEnd);
        uint idleAfter = GetLastInputIdleMs();
        uint totalSent = s1 + s2 + sf;
        int winErr = e1 != 0 ? e1 : (e2 != 0 ? e2 : ef);
        return "{\\"event\\":\\"jiggle\\",\\"idleMsBefore\\":" + idleBefore + ",\\"idleMsAfter\\":" + idleAfter + ",\\"x\\":" + pEnd.X + ",\\"y\\":" + pEnd.Y + ",\\"sentCount\\":" + totalSent + ",\\"win32Error\\":" + winErr + ",\\"cursorOk\\":" + (cursorOk ? "true" : "false") + ",\\"sentF15\\":" + (sendF15 ? "true" : "false") + "}";
    }

    public static string PerformVisibleTest(bool sendF15)
    {
        POINT pStart;
        bool cursorOk = GetCursorPos(out pStart);

        int e1; uint s1 = SendMouseMove(60, 0, out e1);
        Thread.Sleep(250);
        int e2; uint s2 = SendMouseMove(-60, 0, out e2);
        int ef = 0; uint sf = 0;
        if (sendF15)
        {
            sf = SendVirtualF15Pulse(out ef);
        }
        Thread.Sleep(40);

        POINT pEnd;
        GetCursorPos(out pEnd);
        uint idleAfter = GetLastInputIdleMs();
        uint totalSent = s1 + s2 + sf;
        int winErr = e1 != 0 ? e1 : (e2 != 0 ? e2 : ef);
        return "{\\"event\\":\\"test_done\\",\\"startX\\":" + pStart.X + ",\\"startY\\":" + pStart.Y + ",\\"endX\\":" + pEnd.X + ",\\"endY\\":" + pEnd.Y + ",\\"idleMsAfter\\":" + idleAfter + ",\\"sentCount\\":" + totalSent + ",\\"win32Error\\":" + winErr + ",\\"cursorOk\\":" + (cursorOk ? "true" : "false") + "}";
    }

    public static void Run(int parentPid, int initialIntervalSec, bool initialSendF15)
    {
        int intervalSec = Math.Max(20, Math.Min(120, initialIntervalSec));
        bool sendF15 = initialSendF15;
        long pauseUntilMs = 0;
        long lastJiggleMs = 0;
        bool stopFlag = false;
        object stateLock = new object();

        Thread bgThread = new Thread(() =>
        {
            uint initEs = SetThreadExecutionState(ES_OVERNIGHT);
            Console.WriteLine("{\\"event\\":\\"ready\\",\\"flagsApplied\\":" + (initEs != 0 ? "true" : "false") + "}");
            Console.Out.Flush();

            while (!stopFlag)
            {
                try
                {
                    try
                    {
                        Process p = Process.GetProcessById(parentPid);
                        if (p == null || p.HasExited)
                        {
                            SetThreadExecutionState(ES_CONTINUOUS);
                            Environment.Exit(0);
                            return;
                        }
                    }
                    catch
                    {
                        SetThreadExecutionState(ES_CONTINUOUS);
                        Environment.Exit(0);
                        return;
                    }

                    // Re-assert display/system required flags on this living thread
                    SetThreadExecutionState(ES_OVERNIGHT);

                    long nowMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
                    int curInterval;
                    bool curF15;
                    long curPauseUntil;
                    long curLastJiggle;
                    lock (stateLock)
                    {
                        curInterval = intervalSec;
                        curF15 = sendF15;
                        curPauseUntil = pauseUntilMs;
                        curLastJiggle = lastJiggleMs;
                    }

                    if (nowMs >= curPauseUntil)
                    {
                        uint idleMs = GetLastInputIdleMs();
                        if (idleMs < 25000)
                        {
                            if (nowMs - curLastJiggle >= Math.Max(15000, (long)curInterval * 500))
                            {
                                lock (stateLock) { lastJiggleMs = nowMs; }
                                Console.WriteLine("{\\"event\\":\\"skipped_active\\",\\"idleMs\\":" + idleMs + "}");
                                Console.Out.Flush();
                            }
                        }
                        else if (nowMs - curLastJiggle >= (long)curInterval * 1000)
                        {
                            string json = PerformMicroJiggle(curF15);
                            lock (stateLock) { lastJiggleMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(); }
                            Console.WriteLine(json);
                            Console.Out.Flush();
                        }
                    }
                }
                catch (Exception ex)
                {
                    Console.WriteLine("{\\"event\\":\\"error\\",\\"message\\":\\"" + JsonEscape(ex.Message) + "\\"}");
                    Console.Out.Flush();
                }

                for (int s = 0; s < 5 && !stopFlag; s++)
                {
                    Thread.Sleep(500);
                }
            }

            SetThreadExecutionState(ES_CONTINUOUS);
        });
        bgThread.IsBackground = false;
        bgThread.Start();

        try
        {
            string line;
            while ((line = Console.In.ReadLine()) != null)
            {
                string trimmed = line.Trim();
                if (trimmed == "EXIT")
                {
                    stopFlag = true;
                    break;
                }
                if (trimmed.StartsWith("PAUSE|"))
                {
                    long ms = 3000;
                    long.TryParse(trimmed.Substring(6), out ms);
                    ms = Math.Max(500, Math.Min(30000, ms));
                    lock (stateLock)
                    {
                        long target = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() + ms;
                        if (target > pauseUntilMs) pauseUntilMs = target;
                    }
                }
                else if (trimmed.StartsWith("CONFIG|"))
                {
                    string[] parts = trimmed.Split('|');
                    if (parts.Length >= 3)
                    {
                        int nextInt = 45;
                        int.TryParse(parts[1], out nextInt);
                        bool nextF15 = parts[2] == "1" || parts[2].Equals("true", StringComparison.OrdinalIgnoreCase);
                        lock (stateLock)
                        {
                            intervalSec = Math.Max(20, Math.Min(120, nextInt));
                            sendF15 = nextF15;
                        }
                    }
                }
                else if (trimmed == "TEST")
                {
                    bool curF15;
                    lock (stateLock) { curF15 = sendF15; }
                    string testJson = PerformVisibleTest(curF15);
                    lock (stateLock) { lastJiggleMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(); }
                    Console.WriteLine(testJson);
                    Console.Out.Flush();
                }
            }
        }
        finally
        {
            stopFlag = true;
            SetThreadExecutionState(ES_CONTINUOUS);
            try { bgThread.Join(1200); } catch { }
        }
    }
}
"@
Add-Type -TypeDefinition $source -Language CSharp
[KeepAwakeWin32]::Run([int]$args[0], [int]$args[1], ($args[2] -eq "1"))
`;

const WIN32_SINGLE_TEST_PS = `
$ErrorActionPreference = 'Stop'
$source = @"
using System;
using System.Runtime.InteropServices;
using System.Threading;

public static class QuickTestJiggler
{
    public const int INPUT_MOUSE = 0;
    public const int INPUT_KEYBOARD = 1;
    public const uint MOUSEEVENTF_MOVE = 0x0001;
    public const ushort VK_F15 = 0x7E;
    public const uint KEYEVENTF_KEYUP = 0x0002;

    [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X; public int Y; }
    [StructLayout(LayoutKind.Sequential)] public struct LASTINPUTINFO { public uint cbSize; public uint dwTime; }
    [StructLayout(LayoutKind.Sequential)] public struct MOUSEINPUT { public int dx; public int dy; public uint mouseData; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
    [StructLayout(LayoutKind.Sequential)] public struct KEYBDINPUT { public ushort wVk; public ushort wScan; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
    [StructLayout(LayoutKind.Sequential)] public struct HARDWAREINPUT { public uint uMsg; public ushort wParamL; public ushort wParamH; }
    [StructLayout(LayoutKind.Explicit)] public struct INPUTUNION { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; [FieldOffset(0)] public HARDWAREINPUT hi; }
    [StructLayout(LayoutKind.Sequential)] public struct INPUT { public int type; public INPUTUNION U; }

    [DllImport("kernel32.dll")] public static extern uint GetTickCount();
    [DllImport("user32.dll", SetLastError = true)] public static extern uint SendInput(uint nInputs, INPUT[] pInputs, int cbSize);
    [DllImport("user32.dll", SetLastError = true)] public static extern bool GetLastInputInfo(ref LASTINPUTINFO plii);
    [DllImport("user32.dll", SetLastError = true)] public static extern bool GetCursorPos(out POINT lpPoint);

    public static string Execute(bool sendF15)
    {
        POINT pStart;
        bool cursorOk = GetCursorPos(out pStart);

        INPUT[] m1 = new INPUT[1];
        m1[0].type = INPUT_MOUSE;
        m1[0].U.mi = new MOUSEINPUT { dx = 60, dy = 0, dwFlags = MOUSEEVENTF_MOVE };
        uint s1 = SendInput(1, m1, Marshal.SizeOf(typeof(INPUT)));
        int e1 = s1 == 0 ? Marshal.GetLastWin32Error() : 0;
        Thread.Sleep(250);

        INPUT[] m2 = new INPUT[1];
        m2[0].type = INPUT_MOUSE;
        m2[0].U.mi = new MOUSEINPUT { dx = -60, dy = 0, dwFlags = MOUSEEVENTF_MOVE };
        uint s2 = SendInput(1, m2, Marshal.SizeOf(typeof(INPUT)));
        int e2 = s2 == 0 ? Marshal.GetLastWin32Error() : 0;

        uint sf = 0;
        int ef = 0;
        if (sendF15)
        {
            INPUT[] k = new INPUT[2];
            k[0].type = INPUT_KEYBOARD;
            k[0].U.ki = new KEYBDINPUT { wVk = VK_F15 };
            k[1].type = INPUT_KEYBOARD;
            k[1].U.ki = new KEYBDINPUT { wVk = VK_F15, dwFlags = KEYEVENTF_KEYUP };
            sf = SendInput(2, k, Marshal.SizeOf(typeof(INPUT)));
            if (sf == 0) ef = Marshal.GetLastWin32Error();
        }
        Thread.Sleep(40);

        POINT pEnd;
        GetCursorPos(out pEnd);
        LASTINPUTINFO lii = new LASTINPUTINFO { cbSize = (uint)Marshal.SizeOf(typeof(LASTINPUTINFO)) };
        GetLastInputInfo(ref lii);
        uint idleAfter = unchecked(GetTickCount() - lii.dwTime);
        uint totalSent = s1 + s2 + sf;
        int winErr = e1 != 0 ? e1 : (e2 != 0 ? e2 : ef);
        return "{\\"startX\\":" + pStart.X + ",\\"startY\\":" + pStart.Y + ",\\"endX\\":" + pEnd.X + ",\\"endY\\":" + pEnd.Y + ",\\"idleMsAfter\\":" + idleAfter + ",\\"sentCount\\":" + totalSent + ",\\"win32Error\\":" + winErr + ",\\"cursorOk\\":" + (cursorOk ? "true" : "false") + "}";
    }
}
"@
Add-Type -TypeDefinition $source -Language CSharp
Write-Output ([QuickTestJiggler]::Execute($args[0] -eq "1"))
`;

@Injectable()
export class KeepAwakeJigglerService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(KeepAwakeJigglerService.name);

  private workerProcess: ChildProcessWithoutNullStreams | null = null;
  private stdoutReader: readline.Interface | null = null;
  private isShuttingDown = false;
  private startStopMutex: Promise<void> = Promise.resolve();
  private listeners: Array<() => void> = [];

  private currentIntervalSec = 45;
  private currentSendF15 = true;
  private activeJobsCount = 0;

  private pendingTestResolver:
    | ((payload: {
        startX: number;
        startY: number;
        endX: number;
        endY: number;
        idleMsAfter: number;
        sentCount?: number;
        win32Error?: number;
        cursorOk?: boolean;
      }) => void)
    | null = null;
  private pendingTestRejecter: ((err: Error) => void) | null = null;

  private status: OvernightJigglerStatus = {
    workerRunning: false,
    workerPid: null,
    parentPid: process.pid,
    lastJiggleAt: null,
    totalJigglesCount: 0,
    skippedUserActiveCount: 0,
    pausedByCdpLockUntil: 0,
    lastIdleMsBeforeJiggle: null,
    lastIdleMsAfterJiggle: null,
    lastError: undefined,
    activeJobsCount: 0,
    executionStateFlagsApplied: false,
  };

  onModuleInit(): void {
    // Cleanup safety when Node receives termination signals
    const onSig = () => {
      void this.stopWorker('process_signal');
    };
    process.once('SIGINT', onSig);
    process.once('SIGTERM', onSig);
  }

  async onModuleDestroy(): Promise<void> {
    this.isShuttingDown = true;
    await this.stopWorker('module_destroy');
  }

  onStatusChange(cb: () => void): () => void {
    this.listeners.push(cb);
    return () => {
      this.listeners = this.listeners.filter((fn) => fn !== cb);
    };
  }

  private notifyListeners(): void {
    for (const cb of this.listeners) {
      try {
        cb();
      } catch {
        // ignore listener errors
      }
    }
  }

  getStatus(): OvernightJigglerStatus {
    return {
      ...this.status,
      parentPid: process.pid,
      activeJobsCount: this.activeJobsCount,
    };
  }

  setActiveJobsCount(count: number): void {
    this.activeJobsCount = Math.max(0, Math.floor(count || 0));
    this.status.activeJobsCount = this.activeJobsCount;
  }

  private runSerialized<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.startStopMutex.then(fn, fn);
    this.startStopMutex = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  async syncWorkerDesiredState(params: {
    shouldRun: boolean;
    intervalSec: number;
    sendVirtualF15Key: boolean;
  }): Promise<void> {
    this.currentIntervalSec = Math.max(
      20,
      Math.min(120, Math.round(params.intervalSec || 45)),
    );
    this.currentSendF15 = Boolean(params.sendVirtualF15Key);

    await this.runSerialized(async () => {
      if (this.isShuttingDown || !params.shouldRun) {
        if (this.workerProcess) {
          await this.stopWorkerInternal('config_disabled');
        }
        return;
      }

      if (process.platform !== 'win32') {
        this.status.lastError =
          'Win32 SendInput chỉ hoạt động trên Windows.';
        this.notifyListeners();
        return;
      }

      if (this.workerProcess && !this.workerProcess.killed) {
        try {
          this.workerProcess.stdin.write(
            `CONFIG|${this.currentIntervalSec}|${this.currentSendF15 ? '1' : '0'}\n`,
          );
          return;
        } catch {
          await this.stopWorkerInternal('broken_pipe');
        }
      }

      await this.startWorkerInternal();
    });
  }

  private async startWorkerInternal(): Promise<void> {
    if (process.platform !== 'win32' || this.isShuttingDown) return;

    const scriptPath = path.join(
      os.tmpdir(),
      `image-hotels-keepawake-${process.pid}-${Date.now()}.ps1`,
    );
    await fs.promises.writeFile(scriptPath, WIN32_CSHARP_WORKER_PS, 'utf8');

    const child = spawn(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy',
        'Bypass',
        '-File',
        scriptPath,
        String(process.pid),
        String(this.currentIntervalSec),
        this.currentSendF15 ? '1' : '0',
      ],
      {
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
      },
    );

    this.workerProcess = child;
    this.status.workerRunning = true;
    this.status.workerPid = child.pid ?? null;
    this.status.lastError = undefined;
    this.status.executionStateFlagsApplied = false;

    const rl = readline.createInterface({ input: child.stdout });
    this.stdoutReader = rl;
    rl.on('line', (line) => this.handleWorkerLine(line));

    let stderrBuf = '';
    child.stderr.on('data', (chunk: Buffer) => {
      const msg = chunk.toString('utf8').trim();
      if (msg) {
        stderrBuf = `${stderrBuf} ${msg}`.trim().slice(-400);
      }
    });

    child.on('error', (err) => {
      void fs.promises.unlink(scriptPath).catch(() => undefined);
      if (this.workerProcess === child) {
        this.workerProcess = null;
        this.stdoutReader?.close();
        this.stdoutReader = null;
        this.status.workerRunning = false;
        this.status.workerPid = null;
        this.status.executionStateFlagsApplied = false;
        this.status.lastError = err.message;
        if (this.pendingTestRejecter) {
          this.pendingTestRejecter(err);
          this.pendingTestResolver = null;
          this.pendingTestRejecter = null;
        }
        this.notifyListeners();
      }
    });

    child.on('exit', (code, signal) => {
      void fs.promises.unlink(scriptPath).catch(() => undefined);
      if (this.workerProcess === child) {
        this.workerProcess = null;
        this.stdoutReader?.close();
        this.stdoutReader = null;
        this.status.workerRunning = false;
        this.status.workerPid = null;
        this.status.executionStateFlagsApplied = false;
        if (code && code !== 0 && !this.isShuttingDown) {
          this.status.lastError =
            stderrBuf || `Worker thoát với mã ${code} (${signal || 'none'})`;
        }
        if (this.pendingTestRejecter) {
          this.pendingTestRejecter(
            new Error(
              stderrBuf || 'Tiến trình giữ thức đã dừng trong lúc kiểm tra.',
            ),
          );
          this.pendingTestResolver = null;
          this.pendingTestRejecter = null;
        }
        this.notifyListeners();
      }
    });

    this.logger.log(
      `[KeepAwake] Đã khởi chạy Win32 Mouse Jiggler (PID=${child.pid}, Watchdog Parent=${process.pid}, chu kỳ=${this.currentIntervalSec}s, F15=${this.currentSendF15})`,
    );
    this.notifyListeners();
  }

  private handleWorkerLine(rawLine: string): void {
    const trimmed = (rawLine || '').trim();
    if (!trimmed.startsWith('{')) return;
    try {
      const msg = JSON.parse(trimmed) as {
        event?: string;
        flagsApplied?: boolean;
        idleMsBefore?: number;
        idleMsAfter?: number;
        idleMs?: number;
        startX?: number;
        startY?: number;
        endX?: number;
        endY?: number;
        sentCount?: number;
        win32Error?: number;
        cursorOk?: boolean;
        x?: number;
        y?: number;
        message?: string;
      };

      if (msg.event === 'ready') {
        this.status.executionStateFlagsApplied = Boolean(msg.flagsApplied);
        this.status.lastError = undefined;
        this.notifyListeners();
      } else if (msg.event === 'jiggle') {
        const sentCount = msg.sentCount ?? 0;
        const win32Err = msg.win32Error ?? 0;
        this.status.lastIdleMsBeforeJiggle =
          typeof msg.idleMsBefore === 'number' ? msg.idleMsBefore : null;
        this.status.lastIdleMsAfterJiggle =
          typeof msg.idleMsAfter === 'number' ? msg.idleMsAfter : null;
        if (sentCount > 0) {
          this.status.lastJiggleAt = Date.now();
          this.status.totalJigglesCount += 1;
          this.status.lastError = undefined;
        } else {
          this.status.lastError = `Windows từ chối Win32 SendInput (Win32Error=${win32Err}). Thường do màn hình đang bị khóa (Win+L), đang bật hộp thoại UAC hoặc backend không chạy trong Interactive Desktop; SetThreadExecutionState vẫn đang giữ cờ thức.`;
        }
        this.notifyListeners();
      } else if (msg.event === 'skipped_active') {
        this.status.skippedUserActiveCount += 1;
        this.notifyListeners();
      } else if (msg.event === 'test_done' && this.pendingTestResolver) {
        const resolve = this.pendingTestResolver;
        this.pendingTestResolver = null;
        this.pendingTestRejecter = null;
        resolve({
          startX: msg.startX ?? 0,
          startY: msg.startY ?? 0,
          endX: msg.endX ?? 0,
          endY: msg.endY ?? 0,
          idleMsAfter: msg.idleMsAfter ?? 0,
          sentCount: msg.sentCount,
          win32Error: msg.win32Error,
          cursorOk: msg.cursorOk,
        });
      } else if (msg.event === 'error') {
        this.status.lastError = msg.message || 'Lỗi worker Win32';
        this.notifyListeners();
      }
    } catch {
      // ignore non-JSON stdout noise
    }
  }

  async stopWorker(reason = 'manual'): Promise<void> {
    await this.runSerialized(async () => {
      await this.stopWorkerInternal(reason);
    });
  }

  private async stopWorkerInternal(reason: string): Promise<void> {
    const child = this.workerProcess;
    if (!child) {
      this.status.workerRunning = false;
      this.status.workerPid = null;
      this.status.executionStateFlagsApplied = false;
      this.notifyListeners();
      return;
    }

    try {
      child.stdin.write('EXIT\n');
    } catch {
      // ignore broken stdin
    }

    await new Promise<void>((resolve) => {
      let settled = false;
      const done = () => {
        if (!settled) {
          settled = true;
          resolve();
        }
      };
      const timer = setTimeout(() => {
        try {
          if (!child.killed) {
            child.kill();
          }
        } catch {
          // ignore kill failure
        }
        done();
      }, 900);
      child.once('exit', () => {
        clearTimeout(timer);
        done();
      });
    });

    this.stdoutReader?.close();
    this.stdoutReader = null;
    this.workerProcess = null;
    this.status.workerRunning = false;
    this.status.workerPid = null;
    this.status.executionStateFlagsApplied = false;
    this.logger.log(`[KeepAwake] Đã dừng Win32 Mouse Jiggler (${reason}).`);
    this.notifyListeners();
  }

  /**
   * Tạm hoãn rê chuột OS trong `ms` (mặc định 3000ms) trước khi Chrome CDP thực hiện
   * click/kéo thả tọa độ thực để tuyệt đối tránh xung đột con trỏ chuột.
   */
  async pauseJiggleFor(ms = 3000): Promise<void> {
    const child = this.workerProcess;
    if (!child || child.killed) {
      return;
    }
    const safeMs = Math.max(500, Math.min(30_000, Math.round(ms || 3000)));
    this.status.pausedByCdpLockUntil = Math.max(
      this.status.pausedByCdpLockUntil,
      Date.now() + safeMs,
    );
    try {
      child.stdin.write(`PAUSE|${safeMs}\n`);
    } catch {
      // ignore pipe write error
    }
  }

  async withMouseActionLock<T>(
    fn: () => Promise<T>,
    pauseMs = 3500,
  ): Promise<T> {
    await this.pauseJiggleFor(pauseMs);
    return fn();
  }

  /**
   * Thực thi ngay 1 lượt rê chuột biên độ lớn (+60px sang phải -> chờ 250ms -> -60px về gốc)
   * để người dùng nhìn thấy bằng mắt thường và xác minh GetLastInputInfo() đã reset về < 500ms.
   */
  async testJiggleVisibleNow(): Promise<OvernightTestJiggleResult> {
    if (process.platform !== 'win32') {
      throw new Error('Win32 SendInput chỉ hỗ trợ trên hệ điều hành Windows.');
    }

    const startedAt = Date.now();
    await this.pauseJiggleFor(1000);

    let result: {
      startX: number;
      startY: number;
      endX: number;
      endY: number;
      idleMsAfter: number;
      sentCount?: number;
      win32Error?: number;
      cursorOk?: boolean;
    };

    if (this.workerProcess && !this.workerProcess.killed) {
      result = await new Promise((resolve, reject) => {
        this.pendingTestResolver = resolve;
        this.pendingTestRejecter = reject;
        const timer = setTimeout(() => {
          this.pendingTestResolver = null;
          this.pendingTestRejecter = null;
          reject(new Error('Quá thời gian chờ phản hồi từ Win32 worker.'));
        }, 7000);

        const wrappedResolve: typeof resolve = (val) => {
          clearTimeout(timer);
          resolve(val);
        };
        const wrappedReject: typeof reject = (err) => {
          clearTimeout(timer);
          reject(err);
        };
        this.pendingTestResolver = wrappedResolve;
        this.pendingTestRejecter = wrappedReject;

        try {
          this.workerProcess!.stdin.write('TEST\n');
        } catch (err) {
          clearTimeout(timer);
          this.pendingTestResolver = null;
          this.pendingTestRejecter = null;
          reject(err instanceof Error ? err : new Error(String(err)));
        }
      });
    } else {
      result = await this.runStandaloneVisibleTest();
    }

    const sentCount = result.sentCount ?? 0;
    const win32Error = result.win32Error ?? 0;
    const cursorOk = result.cursorOk ?? true;
    const ok = sentCount > 0 && result.idleMsAfter < 500;

    if (sentCount > 0) {
      this.status.lastJiggleAt = Date.now();
      this.status.totalJigglesCount += 1;
      this.status.lastIdleMsAfterJiggle = result.idleMsAfter;
      this.status.lastError = undefined;
    } else {
      this.status.lastIdleMsAfterJiggle = result.idleMsAfter;
      this.status.lastError = `Windows từ chối Win32 SendInput (Win32Error=${win32Error}). Thường do màn hình đang khóa (Win+L), đang bật hộp thoại UAC hoặc chạy trong desktop bị cô lập.`;
    }
    this.notifyListeners();

    const durationMs = Date.now() - startedAt;
    let message: string;
    if (ok) {
      message = `Đã rê chuột +60px rồi trả về tọa độ gốc (${result.endX}, ${result.endY}). Bộ đếm rảnh Windows GetLastInputInfo đã reset về ${result.idleMsAfter}ms!`;
    } else if (sentCount === 0) {
      message = `Windows từ chối SendInput (sentCount=0, Win32Error=${win32Error}, cursorOk=${cursorOk}). Khi bạn chạy tool bình thường trên Windows Desktop (màn hình mở khóa, không phải cửa sổ UAC/bị cô lập), SendInput sẽ rê chuột +60px và reset GetLastInputInfo về < 500ms.`;
    } else {
      message = `Đã gửi ${sentCount} sự kiện Win32 SendInput nhưng bộ đếm rảnh Windows GetLastInputInfo đang là ${result.idleMsAfter}ms (>= 500ms).`;
    }

    return {
      ok,
      message,
      startX: result.startX,
      startY: result.startY,
      endX: result.endX,
      endY: result.endY,
      lastInputIdleMs: result.idleMsAfter,
      sentCount,
      win32Error,
      cursorOk,
      durationMs,
      executedAt: Date.now(),
    };
  }

  private async runStandaloneVisibleTest(): Promise<{
    startX: number;
    startY: number;
    endX: number;
    endY: number;
    idleMsAfter: number;
    sentCount?: number;
    win32Error?: number;
    cursorOk?: boolean;
  }> {
    const scriptPath = path.join(
      os.tmpdir(),
      `image-hotels-jiggle-test-${process.pid}-${Date.now()}.ps1`,
    );
    await fs.promises.writeFile(scriptPath, WIN32_SINGLE_TEST_PS, 'utf8');

    return new Promise((resolve, reject) => {
      const cleanupScript = () => {
        void fs.promises.unlink(scriptPath).catch(() => undefined);
      };

      const child = spawn(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-ExecutionPolicy',
          'Bypass',
          '-File',
          scriptPath,
          this.currentSendF15 ? '1' : '0',
        ],
        {
          windowsHide: true,
          stdio: ['ignore', 'pipe', 'pipe'],
        },
      );

      let out = '';
      let errOut = '';
      child.stdout.on('data', (d: Buffer) => {
        out += d.toString('utf8');
      });
      child.stderr.on('data', (d: Buffer) => {
        errOut += d.toString('utf8');
      });

      const timer = setTimeout(() => {
        try {
          child.kill();
        } catch {
          // ignore
        }
        cleanupScript();
        reject(new Error('Hết giờ chạy thử Win32 SendInput.'));
      }, 10_000);

      child.on('error', (err) => {
        clearTimeout(timer);
        cleanupScript();
        reject(err);
      });

      child.on('exit', (code) => {
        clearTimeout(timer);
        cleanupScript();
        if (code && code !== 0) {
          reject(new Error(errOut.trim() || `PowerShell thoát mã ${code}`));
          return;
        }
        const jsonLine = out
          .split(/\r?\n/)
          .map((l) => l.trim())
          .find((l) => l.startsWith('{') && l.endsWith('}'));
        if (!jsonLine) {
          reject(
            new Error(
              errOut.trim() || 'Không đọc được tọa độ phản hồi từ Win32 SendInput.',
            ),
          );
          return;
        }
        try {
          resolve(JSON.parse(jsonLine));
        } catch (parseErr) {
          reject(
            parseErr instanceof Error ? parseErr : new Error(String(parseErr)),
          );
        }
      });
    });
  }
}
