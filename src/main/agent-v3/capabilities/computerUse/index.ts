/**
 * 操作电脑能力的入口：驱动在哪、能不能用、全进程一份的连接。
 */

import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'

import { app, globalShortcut } from 'electron'

import { activeAgents, requestStop } from '../../../ipc/agentV3Runs'
import { ComputerActivity, ESCAPE_ACCELERATORS, sendsEscape } from './activity'
import { DriverHost, platformKey, resolveDriverBinary, type DriverResult } from './driver'
import { HeldInput } from './heldInput'
import { ComputerOverlay } from './overlay'

const ENV_PATH = 'UNREAL_BOX_CUA_DRIVER_PATH'

function resourcesRoots(): string[] {
  return app.isPackaged ? [process.resourcesPath] : [join(app.getAppPath(), 'resources')]
}

/**
 * 这台机器上有没有驱动。同步判断，建 agent 时用；哈希在第一次拉起时核对，对不上那次调用报错。
 *
 * 第一版只开 Windows：macOS 要用户去系统设置开辅助功能和屏幕录制，引导还没做（设计 §8）。
 */
export function computerUseAvailable(): boolean {
  if (process.platform !== 'win32') return false
  const envPath = process.env[ENV_PATH]
  if (envPath) return existsSync(envPath)
  try {
    return resourcesRoots().some((root) =>
      existsSync(join(root, 'cua-driver', platformKey(), 'cua-driver.exe'))
    )
  } catch {
    // 装配工具时调；没有 Electron 的环境（命令行、测试）里 `app` 不全，按没有驱动算
    return false
  }
}

/**
 * 驱动死在半路时补发抬起：修饰键和游戏常按的几个键。只在崩溃时走，慢一点（起一次
 * PowerShell 约一秒）无所谓；盒子自己不带调用系统 API 的原生模块。
 * 对没按下的键发抬起没有副作用。
 */
function releaseHeldKeys(extra: number[] = []): void {
  // Shift Ctrl Alt LWin RWin 及左右键位，加 WASD、空格，再加这次按住的键。只抬起系统认为按着的：
  // 单独一个 Alt 抬起会让有的程序进入菜单模式
  const keys = [
    ...new Set([
      0x10,
      0x11,
      0x12,
      0x5b,
      0x5c,
      0xa0,
      0xa1,
      0xa2,
      0xa3,
      0xa4,
      0xa5,
      0x57,
      0x41,
      0x53,
      0x44,
      0x20,
      ...extra
    ])
  ]
  const script = [
    "Add-Type -Namespace U -Name K -MemberDefinition '" +
      '[DllImport("user32.dll")] public static extern void keybd_event(byte v, byte s, uint f, System.UIntPtr e); ' +
      '[DllImport("user32.dll")] public static extern short GetAsyncKeyState(int v);' +
      "'",
    `foreach ($k in @(${keys.join(',')})) { if ([U.K]::GetAsyncKeyState($k) -band 0x8000) { [U.K]::keybd_event($k, 0, 2, [UIntPtr]::Zero) } }`
  ].join('; ')
  const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    windowsHide: true,
    stdio: 'ignore'
  })
  child.on('error', () => undefined)
  child.unref()
}

const host = new DriverHost(
  async () => {
    const { binary, problem } = await resolveDriverBinary({
      resourcesRoots: resourcesRoots(),
      envPath: process.env[ENV_PATH] ?? null
    })
    if (!binary) throw new Error(problem ?? 'Cua Driver is not available')
    return binary
  },
  () => join(app.getPath('userData'), 'computer-use'),
  undefined,
  () => releaseHeldKeys()
)

/** 按住输入和相对鼠标移动（驱动还没有，见 `heldInput.ts`） */
export const heldInput = new HeldInput({ releaseKeys: releaseHeldKeys })

export function callDriver(
  tool: string,
  args: Record<string, unknown>,
  signal?: AbortSignal
): Promise<DriverResult> {
  return host.call(tool, args, signal)
}

const overlay = new ComputerOverlay()

const activity = new ComputerActivity({
  showOverlay: () => overlay.show(),
  hideOverlay: () => overlay.hide(),
  registerEscape: (onPress) =>
    ESCAPE_ACCELERATORS.map((accelerator) => {
      try {
        return globalShortcut.register(accelerator, onPress)
      } catch {
        return false
      }
    }).some(Boolean),
  unregisterEscape: () => {
    for (const accelerator of ESCAPE_ACCELERATORS) globalShortcut.unregister(accelerator)
  },
  isRunning: (sessionId) => activeAgents.has(sessionId),
  onRunsChanged: (listener) => activeAgents.onChange(listener),
  stop: (sessionId) => {
    requestStop(sessionId)
  }
})

/**
 * 一次会动手的调用开始：屏幕提示出现、Esc 可以叫停。返回调用结束时要调的函数。
 * 提示在这条对话这一轮跑完时撤掉。
 */
export function beginComputerAction(sessionId: string, args: unknown): () => void {
  return activity.begin(sessionId, { sendsEscape: sendsEscape(args) })
}

/** 盒子退出时调。驱动是子进程，stdin 一关它自己就退 */
export function shutdownComputerUse(): Promise<void> {
  overlay.hide()
  heldInput.shutdown()
  return host.reset()
}
