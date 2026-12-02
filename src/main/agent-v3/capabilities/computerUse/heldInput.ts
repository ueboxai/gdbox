/**
 * 按住输入和相对鼠标移动：游戏要的那两样，驱动 0.71.1 还没有。
 *
 * 游戏每帧看「键是不是按着」，驱动的按键是按下马上松开，角色不动；3D 游戏锁住鼠标，
 * 只认移动量，驱动只会按坐标移。上游在做（按住：RFC trycua/cua#3757；相对移动：
 * PR trycua/cua#8589），参数名照它们的方案起，等驱动发版就换成驱动自带的。
 *
 * 做法：一个常驻的 PowerShell 子进程，里面编译一小段 C#，用 SendInput 发键鼠。
 * 计时、看前台、松开都在它里面做，不靠盒子这边按时发「松开」：
 *
 *   - 只往目标窗口发。按住期间每 10 毫秒看一次前台，换了窗口立刻全部松开。
 *   - 盒子发「取消」（Esc、停止按钮）立刻松开。
 *   - 盒子退出或崩溃，子进程的标准输入断开，它松开手里的键再退出。
 *   - 子进程自己死了，盒子补发一次抬起（`releaseKeys`）。
 *
 * 只松开自己按下的键，不碰用户按着的。
 */

import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { createInterface } from 'node:readline'

/** 一个键：虚拟键码和是不是扩展键（方向键这类要带扩展标记，不然按成小键盘） */
export interface VirtualKey {
  vk: number
  extended: boolean
}

const NAMED_KEYS: Record<string, VirtualKey> = {
  space: { vk: 0x20, extended: false },
  return: { vk: 0x0d, extended: false },
  enter: { vk: 0x0d, extended: false },
  tab: { vk: 0x09, extended: false },
  escape: { vk: 0x1b, extended: false },
  esc: { vk: 0x1b, extended: false },
  backspace: { vk: 0x08, extended: false },
  shift: { vk: 0xa0, extended: false },
  lshift: { vk: 0xa0, extended: false },
  rshift: { vk: 0xa1, extended: false },
  ctrl: { vk: 0xa2, extended: false },
  control: { vk: 0xa2, extended: false },
  lctrl: { vk: 0xa2, extended: false },
  rctrl: { vk: 0xa3, extended: true },
  alt: { vk: 0xa4, extended: false },
  lalt: { vk: 0xa4, extended: false },
  ralt: { vk: 0xa5, extended: true },
  up: { vk: 0x26, extended: true },
  down: { vk: 0x28, extended: true },
  left: { vk: 0x25, extended: true },
  right: { vk: 0x27, extended: true },
  insert: { vk: 0x2d, extended: true },
  delete: { vk: 0x2e, extended: true },
  home: { vk: 0x24, extended: true },
  end: { vk: 0x23, extended: true },
  pageup: { vk: 0x21, extended: true },
  pagedown: { vk: 0x22, extended: true },
  capslock: { vk: 0x14, extended: false }
}

/** 键名 → 虚拟键。认不出返回 undefined */
export function virtualKey(name: string): VirtualKey | undefined {
  const key = name.trim().toLowerCase()
  if (NAMED_KEYS[key]) return NAMED_KEYS[key]
  if (/^[a-z0-9]$/.test(key)) return { vk: key.toUpperCase().charCodeAt(0), extended: false }
  const f = /^f([1-9]|1[0-9]|2[0-4])$/.exec(key)
  if (f) return { vk: 0x6f + Number(f[1]), extended: false }
  return undefined
}

export const KEY_VOCABULARY =
  'a-z, 0-9, f1-f24, space, return, tab, escape, backspace, shift/ctrl/alt (and lshift, rshift, lctrl, rctrl, lalt, ralt), up, down, left, right, insert, delete, home, end, pageup, pagedown, capslock'

export type MouseButton = 'left' | 'right' | 'middle'

/** 一次按住或移动的结果 */
export interface HeldInputResult {
  /** 实际按住或移动了多久（毫秒） */
  elapsedMs: number
  /** 提前结束的原因：`cancelled` 被叫停，`focus_lost` 前台换了窗口，`delivery_failed` 系统没收下 */
  interrupted?: 'cancelled' | 'focus_lost' | 'delivery_failed'
  /** 相对移动实际发出去的量 */
  moved?: { dx: number; dy: number }
  /** 有几个键没松开成功。非 0 是严重问题 */
  releaseFailures: number
}

export class HeldInputError extends Error {
  constructor(
    readonly code: 'foreground_unavailable' | 'busy' | 'helper_failed',
    message: string
  ) {
    super(message)
  }
}

/**
 * C# 部分。Windows PowerShell 5.1 的 Add-Type 用的是 C# 5 编译器：
 * 不能用字符串插值、=> 成员、out var。
 */
const CSHARP = String.raw`
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Threading;
using System.Threading.Tasks;

public static class BoxInput {
  [StructLayout(LayoutKind.Sequential)] public struct MOUSEINPUT { public int dx; public int dy; public uint mouseData; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Sequential)] public struct KEYBDINPUT { public ushort wVk; public ushort wScan; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Explicit)] public struct UNION { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; }
  [StructLayout(LayoutKind.Sequential)] public struct INPUT { public uint type; public UNION u; }

  [DllImport("user32.dll")] static extern uint SendInput(uint n, INPUT[] inputs, int size);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr h, uint flags);
  [DllImport("user32.dll")] static extern uint MapVirtualKey(uint code, uint type);

  static readonly object writeLock = new object();
  static CancellationTokenSource current;
  static Task running;

  static void Reply(string line) { lock (writeLock) { Console.Out.WriteLine(line); Console.Out.Flush(); } }

  static IntPtr Root(IntPtr h) { IntPtr r = GetAncestor(h, 3); return r == IntPtr.Zero ? h : r; }
  static bool IsFront(IntPtr target) { return Root(GetForegroundWindow()) == Root(target); }

  static bool Send(INPUT input) { return SendInput(1, new INPUT[] { input }, Marshal.SizeOf(typeof(INPUT))) == 1; }

  // 带扫描码发：DirectInput 和原始输入读扫描码，只填虚拟键的话有的游戏收不到
  static INPUT Key(ushort vk, bool extended, bool up) {
    INPUT i = new INPUT(); i.type = 1;
    i.u.ki.wVk = vk;
    i.u.ki.wScan = (ushort)MapVirtualKey(vk, 0);
    i.u.ki.dwFlags = (extended ? 1u : 0u) | (up ? 2u : 0u);
    return i;
  }

  static INPUT Button(string name, bool up) {
    uint flag = name == "right" ? 0x8u : name == "middle" ? 0x20u : 0x2u;
    INPUT i = new INPUT(); i.type = 0;
    i.u.mi.dwFlags = up ? flag << 1 : flag;
    return i;
  }

  static INPUT Move(int dx, int dy) {
    INPUT i = new INPUT(); i.type = 0;
    i.u.mi.dx = dx; i.u.mi.dy = dy; i.u.mi.dwFlags = 0x1;
    return i;
  }

  static void Start(Action<CancellationToken> work) {
    current = new CancellationTokenSource();
    CancellationToken token = current.Token;
    running = Task.Run(delegate { work(token); });
  }

  // id  hold  hwnd  vk:ext,vk:ext  left,right  durationMs
  static void Hold(string id, IntPtr hwnd, string keys, string buttons, int duration) {
    Start(delegate (CancellationToken token) {
      List<INPUT> releases = new List<INPUT>();
      string reason = "";
      Stopwatch watch = new Stopwatch();
      int failed = 0;
      try {
        if (!IsFront(hwnd)) { Reply(id + "\terror\tforeground_unavailable"); return; }
        List<INPUT> downs = new List<INPUT>();
        List<INPUT> ups = new List<INPUT>();
        foreach (string k in keys.Split(new char[] { ',' }, StringSplitOptions.RemoveEmptyEntries)) {
          string[] p = k.Split(':');
          ushort vk = ushort.Parse(p[0]); bool ext = p[1] == "1";
          downs.Add(Key(vk, ext, false)); ups.Add(Key(vk, ext, true));
        }
        foreach (string b in buttons.Split(new char[] { ',' }, StringSplitOptions.RemoveEmptyEntries)) {
          downs.Add(Button(b, false)); ups.Add(Button(b, true));
        }
        for (int n = 0; n < downs.Count; n++) {
          if (token.IsCancellationRequested) { reason = "cancelled"; break; }
          if (!IsFront(hwnd)) { reason = "focus_lost"; break; }
          if (!Send(downs[n])) { reason = "delivery_failed"; break; }
          releases.Insert(0, ups[n]);
        }
        watch.Start();
        while (reason == "" && watch.ElapsedMilliseconds < duration) {
          if (token.WaitHandle.WaitOne(10)) { reason = "cancelled"; break; }
          if (!IsFront(hwnd)) { reason = "focus_lost"; break; }
        }
      } finally {
        foreach (INPUT up in releases) { if (!Send(up)) failed++; }
        if (releases.Count > 0 || reason != "") {
          Reply(id + "\tdone\t" + watch.ElapsedMilliseconds + "\t" + reason + "\t" + failed + "\t0\t0");
        }
      }
    });
  }

  // id  move  hwnd  dx  dy  durationMs   约 8 毫秒一步，各步加起来正好是 dx、dy
  static void MoveRelative(string id, IntPtr hwnd, int dx, int dy, int duration) {
    Start(delegate (CancellationToken token) {
      if (!IsFront(hwnd)) { Reply(id + "\terror\tforeground_unavailable"); return; }
      int steps = Math.Max(1, duration / 8);
      int sentX = 0, sentY = 0;
      string reason = "";
      Stopwatch watch = Stopwatch.StartNew();
      for (int n = 1; n <= steps; n++) {
        if (token.IsCancellationRequested) { reason = "cancelled"; break; }
        if (!IsFront(hwnd)) { reason = "focus_lost"; break; }
        int x = (int)Math.Round((double)dx * n / steps) - sentX;
        int y = (int)Math.Round((double)dy * n / steps) - sentY;
        if (x != 0 || y != 0) {
          if (!Send(Move(x, y))) { reason = "delivery_failed"; break; }
          sentX += x; sentY += y;
        }
        // 按截止时间等，不按固定间隔：系统计时精度约 15 毫秒，固定等 8 毫秒总时长会翻倍
        long wait = (long)duration * n / steps - watch.ElapsedMilliseconds;
        if (n < steps && wait > 0 && token.WaitHandle.WaitOne((int)wait)) { reason = "cancelled"; break; }
      }
      Reply(id + "\tdone\t" + watch.ElapsedMilliseconds + "\t" + reason + "\t0\t" + sentX + "\t" + sentY);
    });
  }

  public static void Handle(string line) {
    string[] f = line.Split('\t');
    if (f.Length < 2) return;
    if (f[1] == "cancel") { if (current != null) current.Cancel(); return; }
    if (running != null && !running.IsCompleted) { Reply(f[0] + "\terror\tbusy"); return; }
    IntPtr hwnd = new IntPtr(long.Parse(f[2]));
    if (f[1] == "hold") Hold(f[0], hwnd, f[3], f[4], int.Parse(f[5]));
    else if (f[1] == "move") MoveRelative(f[0], hwnd, int.Parse(f[3]), int.Parse(f[4]), int.Parse(f[5]));
  }

  public static void Shutdown() {
    if (current != null) current.Cancel();
    if (running != null) running.Wait(3000);
  }
}
`

const SCRIPT = `$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
${CSHARP}
'@
[Console]::Out.WriteLine('ready'); [Console]::Out.Flush()
while ($null -ne ($line = [Console]::In.ReadLine())) {
  try { [BoxInput]::Handle($line) } catch { $id = ($line -split "\`t")[0]; [Console]::Out.WriteLine("$id\`terror\`thelper_failed"); [Console]::Out.Flush() }
}
[BoxInput]::Shutdown()
`

type Pending = {
  resolve: (result: HeldInputResult) => void
  reject: (error: Error) => void
}

export interface HeldInputOptions {
  /** 子进程死在按住的半路时，补发这些键的抬起 */
  releaseKeys: (vks: number[]) => void
  spawnHelper?: () => ChildProcessWithoutNullStreams
}

function spawnPowerShell(): ChildProcessWithoutNullStreams {
  const encoded = Buffer.from(SCRIPT, 'utf16le').toString('base64')
  return spawn(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
    { windowsHide: true }
  )
}

/** 首次用到时编译 C#，约一两秒 */
const READY_TIMEOUT_MS = 30_000

export class HeldInput {
  private child: ChildProcessWithoutNullStreams | undefined
  private ready: Promise<void> | undefined
  private readonly pending = new Map<string, Pending & { vks: number[] }>()
  private nextId = 1

  constructor(private readonly options: HeldInputOptions) {}

  hold(
    hwnd: number,
    keys: VirtualKey[],
    buttons: MouseButton[],
    durationMs: number,
    signal?: AbortSignal
  ): Promise<HeldInputResult> {
    const keyList = keys.map((k) => `${k.vk}:${k.extended ? 1 : 0}`).join(',')
    return this.request(
      ['hold', String(hwnd), keyList, buttons.join(','), String(durationMs)],
      keys.map((k) => k.vk),
      signal
    )
  }

  moveRelative(
    hwnd: number,
    dx: number,
    dy: number,
    durationMs: number,
    signal?: AbortSignal
  ): Promise<HeldInputResult> {
    return this.request(
      ['move', String(hwnd), String(dx), String(dy), String(durationMs)],
      [],
      signal
    )
  }

  /** 盒子退出时调：关掉标准输入，子进程松开手里的键自己退出 */
  shutdown(): void {
    this.child?.stdin.end()
    this.child = undefined
    this.ready = undefined
  }

  private async request(
    fields: string[],
    vks: number[],
    signal?: AbortSignal
  ): Promise<HeldInputResult> {
    if (signal?.aborted) throw new Error('aborted')
    await this.start()
    const child = this.child
    if (!child) throw new HeldInputError('helper_failed', 'Input helper is not running')
    const id = String(this.nextId++)
    return new Promise<HeldInputResult>((resolve, reject) => {
      const onAbort = (): void => {
        child.stdin.write(`${id}\tcancel\n`)
      }
      signal?.addEventListener('abort', onAbort, { once: true })
      const settle = (): void => {
        signal?.removeEventListener('abort', onAbort)
        this.pending.delete(id)
      }
      this.pending.set(id, {
        vks,
        resolve: (result) => {
          settle()
          resolve(result)
        },
        reject: (error) => {
          settle()
          reject(error)
        }
      })
      child.stdin.write(`${[id, ...fields].join('\t')}\n`)
    })
  }

  private start(): Promise<void> {
    if (this.ready) return this.ready
    const child = (this.options.spawnHelper ?? spawnPowerShell)()
    this.child = child
    let stderr = ''
    child.stderr.on('data', (chunk: Buffer) => {
      stderr = (stderr + chunk.toString()).slice(-2000)
    })
    this.ready = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new HeldInputError('helper_failed', 'Input helper did not start in time'))
        child.kill()
      }, READY_TIMEOUT_MS)
      const lines = createInterface({ input: child.stdout })
      lines.on('line', (line) => {
        if (line === 'ready') {
          clearTimeout(timer)
          resolve()
          return
        }
        this.onLine(line)
      })
      child.on('error', (error) => {
        clearTimeout(timer)
        reject(new HeldInputError('helper_failed', error.message))
      })
      child.on('exit', () => {
        clearTimeout(timer)
        reject(new HeldInputError('helper_failed', stderr.trim() || 'Input helper exited'))
        this.onExit(child, stderr)
      })
    })
    // 起不来的这次作废，下次重起
    this.ready.catch(() => {
      if (this.child === child) {
        this.child = undefined
        this.ready = undefined
      }
    })
    return this.ready
  }

  private onLine(line: string): void {
    const [id, kind, ...rest] = line.split('\t')
    const pending = this.pending.get(id)
    if (!pending) return
    if (kind === 'error') {
      const code = rest[0] as HeldInputError['code']
      pending.reject(new HeldInputError(code, code))
      return
    }
    const [elapsed, reason, failed, dx, dy] = rest
    pending.resolve({
      elapsedMs: Number(elapsed),
      ...(reason ? { interrupted: reason as HeldInputResult['interrupted'] } : {}),
      ...(dx !== '0' || dy !== '0' ? { moved: { dx: Number(dx), dy: Number(dy) } } : {}),
      releaseFailures: Number(failed)
    })
  }

  private onExit(child: ChildProcessWithoutNullStreams, stderr: string): void {
    if (this.child === child) {
      this.child = undefined
      this.ready = undefined
    }
    const stuck = [...this.pending.values()].flatMap((p) => p.vks)
    if (stuck.length) this.options.releaseKeys(stuck)
    for (const pending of [...this.pending.values()]) {
      pending.reject(new HeldInputError('helper_failed', stderr.trim() || 'Input helper exited'))
    }
  }
}
