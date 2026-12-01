/**
 * 远程控制的总开关和设置页接口（#15）。
 *
 * 设置存在 `<userData>/remote-access/`：`settings.json`（开没开、端口）和
 * `devices.json`（配过的设备，见 remoteAuth）。默认关；关着的时候不监听任何端口。
 *
 * 写操作经主窗口渲染层代办：发 `remote:command`，渲染层办完回 `remote:command-result`。
 */

import { randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { networkInterfaces } from 'node:os'
import { join } from 'node:path'

import { app, ipcMain } from 'electron'

import { findMainWindow } from '../appWindows'
import { observeAgentRuns } from '../agent-v3/host/runObserver'
import type {
  RemoteAccessState,
  RemoteCommand,
  RemoteCommandResult,
  RemoteScope
} from '../../shared/remoteAccess'
import { RemoteAuth } from './remoteAuth'
import type { RemoteServer } from './remoteServer'

export const DEFAULT_REMOTE_PORT = 17880
const COMMAND_TIMEOUT_MS = 15_000

interface RemoteSettings {
  enabled: boolean
  port: number
}

let settings: RemoteSettings = { enabled: false, port: DEFAULT_REMOTE_PORT }
let auth: RemoteAuth | null = null
let server: RemoteServer | null = null
let lastError: string | undefined
const pendingCommands = new Map<
  string,
  { resolve: (result: RemoteCommandResult) => void; timer: NodeJS.Timeout }
>()

function dir(): string {
  return join(app.getPath('userData'), 'remote-access')
}

async function loadSettings(): Promise<void> {
  try {
    const raw = JSON.parse(
      await fs.readFile(join(dir(), 'settings.json'), 'utf8')
    ) as Partial<RemoteSettings>
    const port = Number(raw.port)
    settings = {
      enabled: raw.enabled === true,
      port: Number.isInteger(port) && port > 0 && port < 65536 ? port : DEFAULT_REMOTE_PORT
    }
  } catch {
    settings = { enabled: false, port: DEFAULT_REMOTE_PORT }
  }
}

async function saveSettings(): Promise<void> {
  await fs.mkdir(dir(), { recursive: true })
  await fs.writeFile(join(dir(), 'settings.json'), JSON.stringify(settings, null, 2), 'utf8')
}

function lanAddresses(): string[] {
  const list: string[] = []
  for (const items of Object.values(networkInterfaces())) {
    for (const item of items ?? []) {
      if (item.family === 'IPv4' && !item.internal) list.push(item.address)
    }
  }
  return list
}

/** 转给主窗口渲染层办。没有主窗口、超时都算失败 */
function sendCommand(command: RemoteCommand): Promise<RemoteCommandResult> {
  const window = findMainWindow()
  if (!window || window.isDestroyed()) {
    return Promise.resolve({ ok: false, error: 'noWindow' })
  }
  const id = randomUUID()
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      pendingCommands.delete(id)
      resolve({ ok: false, error: 'timeout' })
    }, COMMAND_TIMEOUT_MS)
    pendingCommands.set(id, { resolve, timer })
    window.webContents.send('remote:command', { id, ...command })
  })
}

async function startServer(): Promise<void> {
  if (server || !auth) return
  // express 只在真开了远程控制时才加载：光加载就要几百毫秒，而这个功能默认关
  const { RemoteServer } = await import('./remoteServer')
  const instance = new RemoteServer({
    auth,
    userData: app.getPath('userData'),
    sendCommand,
    observe: observeAgentRuns
  })
  try {
    await instance.start(settings.port)
    server = instance
    lastError = undefined
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    lastError = code === 'EADDRINUSE' || code === 'EACCES' ? code : String(error)
    console.warn('[Remote] 启动失败:', lastError)
  }
}

async function stopServer(): Promise<void> {
  const instance = server
  server = null
  await instance?.stop()
}

async function state(): Promise<RemoteAccessState> {
  return {
    enabled: settings.enabled,
    running: server !== null,
    port: settings.port,
    addresses: lanAddresses(),
    ...(lastError ? { error: lastError } : {}),
    devices: auth ? await auth.listDevices() : [],
    pairings: auth ? auth.activePairings() : []
  }
}

/** 应用启动时调一次：注册 IPC，开着就起服务 */
export async function initRemoteAccess(): Promise<void> {
  auth = new RemoteAuth(join(dir(), 'devices.json'))
  await loadSettings()

  ipcMain.on('remote:command-result', (_event, payload: { id?: string } & RemoteCommandResult) => {
    const pending = payload?.id ? pendingCommands.get(payload.id) : undefined
    if (!pending) return
    clearTimeout(pending.timer)
    pendingCommands.delete(payload.id!)
    pending.resolve({ ok: payload.ok === true, ...(payload.error ? { error: payload.error } : {}) })
  })

  ipcMain.handle('remote:state', () => state())

  ipcMain.handle('remote:set-enabled', async (_event, enabled: unknown, port?: unknown) => {
    const nextPort = Number(port)
    if (Number.isInteger(nextPort) && nextPort > 0 && nextPort < 65536) settings.port = nextPort
    settings.enabled = enabled === true
    await saveSettings()
    await stopServer()
    lastError = undefined
    if (settings.enabled) await startServer()
    return state()
  })

  ipcMain.handle('remote:create-pairing', async (_event, scope: unknown) => {
    auth!.createPairing(scope === 'operate' ? 'operate' : ('read' as RemoteScope))
    return state()
  })

  ipcMain.handle('remote:revoke-device', async (_event, id: unknown) => {
    await auth!.revoke(String(id ?? ''))
    server?.disconnectDevice(String(id ?? ''))
    return state()
  })

  if (settings.enabled) await startServer()
}

export async function shutdownRemoteAccess(): Promise<void> {
  await stopServer()
}
