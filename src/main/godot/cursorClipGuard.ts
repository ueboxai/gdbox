/**
 * 后台开窗跑的 Godot（截图、带截图的试玩）不许把用户的鼠标锁住（#21）。
 *
 * 游戏把 `Input.mouse_mode` 设成 CAPTURED / CONFINED 时，Godot 立刻 `ClipCursor` 到自己窗口的
 * 客户区，不看窗口有没有焦点；失焦时只 `ReleaseCapture`，不撤 `ClipCursor`。后台窗口用
 * `--position 10000,10000` 往屏幕外放，Godot 又把它夹回屏幕右下角，于是整个试玩期间（几秒到
 * 几十秒）用户的鼠标都被锁在右下角一小块里，只有 Alt+Tab 能解开。
 *
 * 做法：一个常驻的 PowerShell 子进程（编译一小段 C#），盯着交给它的 Godot 进程和它的子进程
 * （`_console.exe` 和包管理器的 shim 会再起一个真正开窗的 Godot），记下每个窗口最新的客户区，
 * 每 50 毫秒把「当前鼠标限制区 + 屏幕 + 这些客户区」报上来；由 `shouldReleaseClip` 判断，
 * 限制区正好是其中某个客户区时才让它撤掉。别的程序（包括用户自己开的游戏）设的限制区对不上，
 * 不碰。进程退出后再盯两秒，万一退出时留下了限制区也一并撤掉。
 *
 * `runGodot` 开窗跑之前先等子进程就绪（`whenReady`）：编译 C# 要一两秒，一次截图可能比这还短，
 * 子进程还没起来 Godot 就退了，窗口位置没记下，留下的限制区就没人认得了。
 */

import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { createInterface } from 'node:readline'

export interface Rect {
  l: number
  t: number
  r: number
  b: number
}

/** 系统把限制区夹在虚拟屏幕以内，所以窗口也夹一下再比；边上留 2 像素余量 */
const TOLERANCE = 2

/**
 * 当前的鼠标限制区是不是我们后台 Godot 的某个窗口设的。
 * 只认「正好等于某个窗口的客户区」：窗口铺满屏幕时，别的程序的限制区也落在它里面，不能按包含算。
 */
export function shouldReleaseClip(clip: Rect, screen: Rect, windows: Rect[]): boolean {
  const unclipped =
    clip.l <= screen.l && clip.t <= screen.t && clip.r >= screen.r && clip.b >= screen.b
  if (unclipped) return false
  return windows.some((w) => {
    const l = Math.max(w.l, screen.l)
    const t = Math.max(w.t, screen.t)
    const r = Math.min(w.r, screen.r)
    const b = Math.min(w.b, screen.b)
    if (r <= l || b <= t) return false
    return (
      Math.abs(clip.l - l) <= TOLERANCE &&
      Math.abs(clip.t - t) <= TOLERANCE &&
      Math.abs(clip.r - r) <= TOLERANCE &&
      Math.abs(clip.b - b) <= TOLERANCE
    )
  })
}

function parseRect(text: string): Rect | undefined {
  const parts = text.split(',').map(Number)
  if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n))) return undefined
  const [l, t, r, b] = parts
  return { l, t, r, b }
}

/** `state <限制区> <屏幕> <窗口>...`，每个矩形写成 `l,t,r,b` */
export function parseStateLine(
  line: string
): { clip: Rect; screen: Rect; windows: Rect[] } | undefined {
  const [head, clipText, screenText, ...windowTexts] = line.trim().split(/\s+/)
  if (head !== 'state' || !clipText || !screenText) return undefined
  const clip = parseRect(clipText)
  const screen = parseRect(screenText)
  if (!clip || !screen) return undefined
  const windows = windowTexts.map(parseRect).filter((r): r is Rect => r !== undefined)
  return { clip, screen, windows }
}

/** Windows PowerShell 5.1 的 Add-Type 是 C# 5：不能用字符串插值、=> 成员、out var */
const CSHARP = String.raw`
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

public static class BoxClipGuard {
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L; public int T; public int R; public int B; }
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X; public int Y; }
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] public struct PROCESSENTRY32 {
    public uint dwSize; public uint cntUsage; public uint th32ProcessID; public IntPtr th32DefaultHeapID;
    public uint th32ModuleID; public uint cntThreads; public uint th32ParentProcessID; public int pcPriClassBase;
    public uint dwFlags; [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)] public string szExeFile;
  }
  public delegate bool EnumProc(IntPtr h, IntPtr l);

  [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc cb, IntPtr l);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] static extern bool GetClientRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] static extern bool ClientToScreen(IntPtr h, ref POINT p);
  [DllImport("user32.dll")] static extern bool GetClipCursor(out RECT r);
  [DllImport("user32.dll")] static extern bool ClipCursor(IntPtr r);
  [DllImport("user32.dll")] static extern int GetSystemMetrics(int i);
  [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr CreateToolhelp32Snapshot(uint flags, uint pid);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern bool Process32FirstW(IntPtr h, ref PROCESSENTRY32 e);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern bool Process32NextW(IntPtr h, ref PROCESSENTRY32 e);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);

  class Watched {
    public HashSet<uint> Pids = new HashSet<uint>();
    public Dictionary<IntPtr, RECT> Windows = new Dictionary<IntPtr, RECT>();
    public DateTime GoneAt = DateTime.MaxValue;
  }

  static readonly object gate = new object();
  static readonly List<Watched> watched = new List<Watched>();
  static readonly EnumProc collect = Collect;
  static Watched scanning;
  static string lastState;

  static void Emit(string line) { Console.Out.WriteLine(line); Console.Out.Flush(); }

  static string Text(RECT r) { return r.L + "," + r.T + "," + r.R + "," + r.B; }

  static bool Collect(IntPtr h, IntPtr l) {
    uint pid;
    GetWindowThreadProcessId(h, out pid);
    if (!scanning.Pids.Contains(pid)) return true;
    RECT c;
    if (!GetClientRect(h, out c) || c.R <= 0 || c.B <= 0) return true;
    POINT tl = new POINT();
    if (!ClientToScreen(h, ref tl)) return true;
    RECT s = new RECT(); s.L = tl.X; s.T = tl.Y; s.R = tl.X + c.R; s.B = tl.Y + c.B;
    scanning.Windows[h] = s;
    return true;
  }

  static bool Alive(uint pid) {
    try { Process p = Process.GetProcessById((int)pid); return !p.HasExited; } catch { return false; }
  }

  // 子进程表：_console.exe、shim 起的真正的 Godot 是被盯那个进程的后代
  static Dictionary<uint, List<uint>> ChildrenByParent() {
    Dictionary<uint, List<uint>> map = new Dictionary<uint, List<uint>>();
    IntPtr snap = CreateToolhelp32Snapshot(2, 0);
    if (snap == IntPtr.Zero || snap == new IntPtr(-1)) return map;
    try {
      PROCESSENTRY32 e = new PROCESSENTRY32();
      e.dwSize = (uint)Marshal.SizeOf(typeof(PROCESSENTRY32));
      if (!Process32FirstW(snap, ref e)) return map;
      do {
        List<uint> list;
        if (!map.TryGetValue(e.th32ParentProcessID, out list)) { list = new List<uint>(); map[e.th32ParentProcessID] = list; }
        list.Add(e.th32ProcessID);
      } while (Process32NextW(snap, ref e));
    } finally { CloseHandle(snap); }
    return map;
  }

  public static void Watch(uint pid) {
    lock (gate) { Watched w = new Watched(); w.Pids.Add(pid); watched.Add(w); }
  }

  public static void Release(string expected) {
    lock (gate) {
      RECT clip;
      // 判断回来的这段时间里限制区换了，就不撤
      if (GetClipCursor(out clip) && Text(clip) == expected) ClipCursor(IntPtr.Zero);
      lastState = null;
    }
  }

  public static void Tick() {
    lock (gate) {
      DateTime now = DateTime.UtcNow;
      Dictionary<uint, List<uint>> children = null;
      foreach (Watched w in watched) {
        if (w.GoneAt != DateTime.MaxValue) continue;
        if (children == null) children = ChildrenByParent();
        Queue<uint> queue = new Queue<uint>(w.Pids);
        while (queue.Count > 0) {
          List<uint> kids;
          if (children.TryGetValue(queue.Dequeue(), out kids)) {
            foreach (uint k in kids) { if (w.Pids.Add(k)) queue.Enqueue(k); }
          }
        }
        bool alive = false;
        foreach (uint p in w.Pids) { if (Alive(p)) { alive = true; break; } }
        if (alive) { scanning = w; EnumWindows(collect, IntPtr.Zero); }
        else w.GoneAt = now;
      }
      watched.RemoveAll(delegate(Watched w) { return w.GoneAt != DateTime.MaxValue && (now - w.GoneAt).TotalSeconds > 2; });

      StringBuilder windows = new StringBuilder();
      foreach (Watched w in watched) { foreach (RECT r in w.Windows.Values) { windows.Append(' ').Append(Text(r)); } }
      RECT clip;
      if (windows.Length == 0 || !GetClipCursor(out clip)) { lastState = null; return; }
      int vl = GetSystemMetrics(76), vt = GetSystemMetrics(77);
      RECT screen = new RECT(); screen.L = vl; screen.T = vt; screen.R = vl + GetSystemMetrics(78); screen.B = vt + GetSystemMetrics(79);
      string state = "state " + Text(clip) + " " + Text(screen) + windows.ToString();
      if (state != lastState) { lastState = state; Emit(state); }
    }
  }

  public static void Run() {
    SetProcessDPIAware();
    Thread t = new Thread(delegate() { while (true) { try { Tick(); } catch { } Thread.Sleep(50); } });
    t.IsBackground = true;
    t.Start();
    Emit("ready");
    string line;
    while ((line = Console.In.ReadLine()) != null) {
      uint pid;
      if (line.StartsWith("watch ") && UInt32.TryParse(line.Substring(6), out pid)) Watch(pid);
      else if (line.StartsWith("release ")) Release(line.Substring(8).Trim());
    }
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
  private ready: Promise<void> | undefined
  private idleTimer: NodeJS.Timeout | undefined
  private active = 0
  private readonly platform: NodeJS.Platform
  private readonly spawnHelper: () => ChildProcessWithoutNullStreams

  constructor(options: CursorClipGuardOptions = {}) {
    this.platform = options.platform ?? process.platform
    this.spawnHelper = options.spawnHelper ?? spawnPowerShell
  }

  /** 提前起子进程，省下开窗那次 Godot 等它编译的时间 */
  warm(): void {
    if (this.platform !== 'win32') return
    this.ensureChild()
    this.scheduleIdleExit()
  }

  /**
   * 等子进程能开始盯，最多等 `timeoutMs`。等不到（没有 PowerShell、编译失败）也照常返回：
   * 只是少了这层保护，不能让 Godot 因此跑不起来。
   */
  async whenReady(timeoutMs: number): Promise<void> {
    if (this.platform !== 'win32') return
    this.ensureChild()
    const ready = this.ready
    if (!ready) return
    let timer: NodeJS.Timeout | undefined
    await Promise.race([
      ready,
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, timeoutMs)
      })
    ])
    clearTimeout(timer)
  }

  /** 盯住一个刚起的 Godot 进程，返回的函数在它退出时调用 */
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
    let child: ChildProcessWithoutNullStreams
    try {
      child = this.spawnHelper()
    } catch {
      return undefined
    }
    let markReady: () => void = () => {}
    this.ready = new Promise<void>((resolve) => {
      markReady = resolve
    })
    const forget = (): void => {
      markReady()
      if (this.child === child) {
        this.child = undefined
        this.ready = undefined
      }
    }
    child.on('error', forget)
    child.on('exit', forget)
    child.stdin.on('error', () => {})
    child.stderr.resume()
    createInterface({ input: child.stdout }).on('line', (line) => {
      if (line === 'ready') {
        markReady()
        return
      }
      const state = parseStateLine(line)
      if (state && shouldReleaseClip(state.clip, state.screen, state.windows)) {
        const { l, t, r, b } = state.clip
        child.stdin.write(`release ${l},${t},${r},${b}\n`)
      }
    })
    this.child = child
    return child
  }

  private scheduleIdleExit(): void {
    clearTimeout(this.idleTimer)
    if (this.active > 0) return
    this.idleTimer = setTimeout(() => {
      if (this.active > 0) return
      this.child?.stdin.end()
      this.child = undefined
      this.ready = undefined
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
