/**
 * 后台开窗跑的 Godot（截图、带截图的试玩）不许把用户的鼠标锁住（#21）。
 *
 * 游戏把 `Input.mouse_mode` 设成 CAPTURED / CONFINED 时，Godot 立刻 `ClipCursor` 到自己窗口的
 * 客户区，不看窗口有没有焦点；失焦和退出时只 `ReleaseCapture`，不撤 `ClipCursor`。后台窗口用
 * `--position 10000,10000` 往屏幕外放，Godot 又把它夹回屏幕右下角，于是用户的鼠标被锁在右下角
 * 一小块里，Godot 退了也不放，直到用户 Alt+Tab。
 *
 * 做法：一个常驻的 PowerShell 子进程（编译一小段 C#），盯着交给它的 Godot 进程，记下它每个
 * 窗口的客户区；每 50 毫秒看一次当前的鼠标限制区，落在这些客户区里就撤掉。只撤我们后台
 * Godot 设的那种，别的程序（包括用户自己开的游戏）设的不碰。进程退出后再盯两秒，
 * 撤掉它退出时留下的那一份。
 */

import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'

/** Windows PowerShell 5.1 的 Add-Type 是 C# 5：不能用字符串插值、=> 成员、out var */
const CSHARP = String.raw`
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Threading;

public static class BoxClipGuard {
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L; public int T; public int R; public int B; }
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X; public int Y; }
  public delegate bool EnumProc(IntPtr h, IntPtr l);

  [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc cb, IntPtr l);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] static extern bool GetClientRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] static extern bool ClientToScreen(IntPtr h, ref POINT p);
  [DllImport("user32.dll")] static extern bool GetClipCursor(out RECT r);
  [DllImport("user32.dll")] static extern bool ClipCursor(IntPtr r);
  [DllImport("user32.dll")] static extern int GetSystemMetrics(int i);

  class Watched { public uint Pid; public List<RECT> Rects = new List<RECT>(); public DateTime GoneAt = DateTime.MaxValue; }

  static readonly object gate = new object();
  static readonly List<Watched> watched = new List<Watched>();
  static readonly EnumProc collect = Collect;
  static Watched scanning;

  public static void Watch(uint pid) {
    lock (gate) { Watched w = new Watched(); w.Pid = pid; watched.Add(w); }
  }

  static bool Collect(IntPtr h, IntPtr l) {
    uint pid;
    GetWindowThreadProcessId(h, out pid);
    if (pid != scanning.Pid) return true;
    RECT c;
    if (!GetClientRect(h, out c) || c.R <= 0 || c.B <= 0) return true;
    POINT tl = new POINT();
    if (!ClientToScreen(h, ref tl)) return true;
    RECT s = new RECT(); s.L = tl.X; s.T = tl.Y; s.R = tl.X + c.R; s.B = tl.Y + c.B;
    if (!scanning.Rects.Contains(s)) scanning.Rects.Add(s);
    return true;
  }

  static bool Alive(uint pid) {
    try { Process p = Process.GetProcessById((int)pid); return !p.HasExited; } catch { return false; }
  }

  // 系统把限制区夹在虚拟屏幕以内：比较前先把客户区也夹一下，再留 2 像素余量
  static bool Inside(RECT clip, RECT r) {
    int vl = GetSystemMetrics(76), vt = GetSystemMetrics(77);
    int vr = vl + GetSystemMetrics(78), vb = vt + GetSystemMetrics(79);
    int l = Math.Max(r.L, vl), t = Math.Max(r.T, vt), rr = Math.Min(r.R, vr), b = Math.Min(r.B, vb);
    if (rr <= l || b <= t) return false;
    return clip.L >= l - 2 && clip.T >= t - 2 && clip.R <= rr + 2 && clip.B <= b + 2;
  }

  static bool Unclipped(RECT clip) {
    int vl = GetSystemMetrics(76), vt = GetSystemMetrics(77);
    return clip.L <= vl && clip.T <= vt && clip.R >= vl + GetSystemMetrics(78) && clip.B >= vt + GetSystemMetrics(79);
  }

  public static void Tick() {
    lock (gate) {
      DateTime now = DateTime.UtcNow;
      foreach (Watched w in watched) {
        if (w.GoneAt != DateTime.MaxValue) continue;
        if (Alive(w.Pid)) { scanning = w; EnumWindows(collect, IntPtr.Zero); }
        else w.GoneAt = now;
      }
      RECT clip;
      if (GetClipCursor(out clip) && !Unclipped(clip)) {
        foreach (Watched w in watched) {
          bool hit = false;
          foreach (RECT r in w.Rects) { if (Inside(clip, r)) { hit = true; break; } }
          if (hit) { ClipCursor(IntPtr.Zero); Console.Out.WriteLine("released " + w.Pid); Console.Out.Flush(); break; }
        }
      }
      watched.RemoveAll(delegate(Watched w) { return w.GoneAt != DateTime.MaxValue && (now - w.GoneAt).TotalSeconds > 2; });
    }
  }

  public static void Run() {
    SetProcessDPIAware();
    Thread t = new Thread(delegate() { while (true) { try { Tick(); } catch { } Thread.Sleep(50); } });
    t.IsBackground = true;
    t.Start();
    Console.Out.WriteLine("ready"); Console.Out.Flush();
    string line;
    while ((line = Console.In.ReadLine()) != null) {
      uint pid;
      if (line.StartsWith("watch ") && UInt32.TryParse(line.Substring(6), out pid)) Watch(pid);
    }
    // 盒子要收摊：手里还有没退出的进程就把最后一份限制撤完再走
    for (int i = 0; i < 40; i++) { lock (gate) { if (watched.Count == 0) break; } Thread.Sleep(50); }
  }
}
`

const SCRIPT = `$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
${CSHARP}
'@
[BoxClipGuard]::Run()
`

/** 没有要盯的进程多久后让子进程退出 */
const IDLE_EXIT_MS = 120_000
/** 被盯的进程退出后，子进程还要再盯这么久（和 C# 里的 2 秒对上，多留点余量） */
const AFTER_EXIT_MS = 3_000

export interface CursorClipGuardOptions {
  platform?: NodeJS.Platform
  spawnHelper?: () => ChildProcessWithoutNullStreams
}

export class CursorClipGuard {
  private child: ChildProcessWithoutNullStreams | undefined
  private idleTimer: NodeJS.Timeout | undefined
  private active = 0
  private readonly platform: NodeJS.Platform
  private readonly spawnHelper: () => ChildProcessWithoutNullStreams

  constructor(options: CursorClipGuardOptions = {}) {
    this.platform = options.platform ?? process.platform
    this.spawnHelper = options.spawnHelper ?? spawnPowerShell
  }

  /** 提前起子进程：编译 C# 要一两秒，开窗的那次 Godot 可能比这还短 */
  warm(): void {
    if (this.platform !== 'win32') return
    this.ensureChild()
    this.scheduleIdleExit()
  }

  /**
   * 盯住一个刚起的 Godot 进程，返回的函数在它退出时调用。
   * 子进程起不来只是少了这层保护，不影响 Godot 本身。
   */
  watch(pid: number | undefined): () => void {
    if (this.platform !== 'win32' || !pid) return () => {}
    const child = this.ensureChild()
    if (!child) return () => {}
    child.stdin.write(`watch ${pid}\n`)
    this.active++
    clearTimeout(this.idleTimer)
    let done = false
    return () => {
      if (done) return
      done = true
      setTimeout(() => {
        this.active--
        this.scheduleIdleExit()
      }, AFTER_EXIT_MS).unref()
    }
  }

  private ensureChild(): ChildProcessWithoutNullStreams | undefined {
    if (this.child) return this.child
    try {
      const child = this.spawnHelper()
      child.on('error', () => {
        if (this.child === child) this.child = undefined
      })
      child.on('exit', () => {
        if (this.child === child) this.child = undefined
      })
      child.stdin.on('error', () => {})
      child.stdout.resume()
      child.stderr.resume()
      this.child = child
      return child
    } catch {
      return undefined
    }
  }

  private scheduleIdleExit(): void {
    clearTimeout(this.idleTimer)
    if (this.active > 0) return
    this.idleTimer = setTimeout(() => {
      if (this.active > 0) return
      this.child?.stdin.end()
      this.child = undefined
    }, IDLE_EXIT_MS)
    this.idleTimer.unref()
  }
}

function spawnPowerShell(): ChildProcessWithoutNullStreams {
  const encoded = Buffer.from(SCRIPT, 'utf16le').toString('base64')
  return spawn(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
    { windowsHide: true }
  )
}

export const cursorClipGuard = new CursorClipGuard()
