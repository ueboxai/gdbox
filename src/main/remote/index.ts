/**
 * 远程控制的总开关和设置页接口（#15）。
 *
 * 两种连法，可以同时开：
 * - **局域网直连**：本机服务监听 0.0.0.0，手机在同一个网里直接打开。
 * - **中转**：本机服务只听 127.0.0.1，桌面端主动连到中转（默认 Box Plan 那台，开了任一档就能用；
 *   也可以填自建的），手机经中转进来。帧端到端加密，见 relayCrypto。
 * 两样都关着时不监听任何端口、不发任何请求。
 *
 * 设置存在 `<userData>/remote-access/`：`settings.json`（开关、端口、中转地址、主机 id）和
 * `devices.json`（配过的设备）。中转的加密密钥和自建中转的密钥进安全存储。
 *
 * 写操作经主窗口渲染层代办：发 `remote:command`，渲染层办完回 `remote:command-result`。
 */

import { randomBytes, randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { networkInterfaces } from 'node:os'
import { join } from 'node:path'

import { app, ipcMain, nativeImage, powerMonitor } from 'electron'

import { findMainWindow } from '../appWindows'
import { observeAgentRuns } from '../agent-v3/host/runObserver'
import { readGoalState } from '../ipc/agentV3'
import { readTeamState } from '../ipc/agentV3Team'
import { onPlanConnectionChanged } from '../ai/creatorPlan/connectionEvents'
import { CREATOR_PLAN_ORIGIN, REBOX_RELAY_ORIGINS } from '../ai/creatorPlan/endpoint'
import type {
  RemoteAccessState,
  RemoteCommand,
  RemoteCommandResult,
  RemoteRelayStatus,
  RemoteScope
} from '../../shared/remoteAccess'
import { isVirtualAdapter, rankLanAddresses } from '../../shared/remoteAccess'
import { RemoteAuth } from './remoteAuth'
import {
  instanceIdOf,
  lanEndpointsOf,
  listenUpToDate,
  listenWithFallback,
  remoteRunning
} from './remoteListen'
import { REMOTE_PAGE_HTML } from './remotePage'
import { relayAccount } from './relayAccount'
import { createSerialQueue } from './serialQueue'
import type { RelayHost } from './relayHost'
import { combinedPlan, combinedStatus, relayLinkBase, type RelayEntry } from './relaySet'
import type { RemoteServer } from './remoteServer'

export const DEFAULT_REMOTE_PORT = 17880
const COMMAND_TIMEOUT_MS = 15_000
const RELAY_KEY_ID = 'remote-relay-key'
const RELAY_SECRET_ID = 'remote-relay-secret'

interface RemoteSettings {
  enabled: boolean
  port: number
  relayEnabled: boolean
  relayUrl: string
  hostId: string
}

const defaults = (): RemoteSettings => ({
  enabled: false,
  port: DEFAULT_REMOTE_PORT,
  relayEnabled: false,
  relayUrl: '',
  hostId: randomBytes(24).toString('base64url')
})

let settings: RemoteSettings = defaults()
let auth: RemoteAuth | null = null
let server: RemoteServer | null = null
let serverHost = ''
/** 起这个服务时用户要的端口（实际听的可能是换过的随机端口） */
let serverPort = 0
/** 连着的中转：官方两台都连，自建的只有一台 */
let relays: (RelayEntry & { host: RelayHost })[] = []
/** 没连中转时的原因（off / noPlan / noSecret）；连了以后看 relays */
let relayStatus: RemoteRelayStatus = 'off'
let lastError: string | undefined
/** 正在退出：排在队里的同步不再连中转 */
let shuttingDown = false
const pendingCommands = new Map<
  string,
  { resolve: (result: RemoteCommandResult) => void; timer: NodeJS.Timeout }
>()

function dir(): string {
  return join(app.getPath('userData'), 'remote-access')
}

/** `https://host[:port]`，去掉路径和末尾斜杠。不是 http(s) 回空串 */
export function normalizeRelayUrl(raw: unknown): string {
  try {
    const url = new URL(String(raw ?? '').trim())
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.origin : ''
  } catch {
    return ''
  }
}

async function loadSettings(): Promise<void> {
  const fallback = defaults()
  try {
    const raw = JSON.parse(
      await fs.readFile(join(dir(), 'settings.json'), 'utf8')
    ) as Partial<RemoteSettings>
    const port = Number(raw.port)
    settings = {
      enabled: raw.enabled === true,
      port: Number.isInteger(port) && port > 0 && port < 65536 ? port : DEFAULT_REMOTE_PORT,
      relayEnabled: raw.relayEnabled === true,
      relayUrl: normalizeRelayUrl(raw.relayUrl),
      hostId:
        typeof raw.hostId === 'string' && /^[A-Za-z0-9_-]{22,64}$/.test(raw.hostId)
          ? raw.hostId
          : fallback.hostId
    }
  } catch {
    settings = fallback
  }
}

async function saveSettings(): Promise<void> {
  await fs.mkdir(dir(), { recursive: true })
  await fs.writeFile(join(dir(), 'settings.json'), JSON.stringify(settings, null, 2), 'utf8')
}

function lanAddresses(): string[] {
  const list: string[] = []
  for (const [name, items] of Object.entries(networkInterfaces())) {
    if (isVirtualAdapter(name)) continue
    for (const item of items ?? []) {
      if (item.family === 'IPv4' && !item.internal) list.push(item.address)
    }
  }
  return list
}

/** 手机看图：缩到最长边不超过 maxEdge 再压成 JPEG，经中转也塞得进一帧 */
/** 本机路径或用户发的图（data URL）缩成 JPEG */
async function renderImage(path: string, maxEdge: number): Promise<Buffer | null> {
  const image = path.startsWith('data:image/')
    ? nativeImage.createFromDataURL(path)
    : nativeImage.createFromPath(path)
  if (image.isEmpty()) return null
  const { width, height } = image.getSize()
  const scale = Math.min(1, maxEdge / Math.max(width, height))
  const out =
    scale < 1
      ? image.resize({
          width: Math.round(width * scale),
          height: Math.round(height * scale),
          quality: 'good'
        })
      : image
  return out.toJPEG(82)
}

function sendCommand(command: RemoteCommand): Promise<RemoteCommandResult> {
  return runRendererCommand(command)
}

/**
 * 转给主窗口渲染层办。没有主窗口、超时都算失败。
 *
 * 云端工作台的 runner 也走这条：它发的消息和桌面上敲的同一条路。运行中发的消息
 * 插不进这一轮时，渲染层会等这一轮收尾再发，可能远超默认的 15 秒，所以超时可调。
 */
export function runRendererCommand(
  command: RemoteCommand,
  timeoutMs = COMMAND_TIMEOUT_MS
): Promise<RemoteCommandResult> {
  const window = findMainWindow()
  if (!window || window.isDestroyed()) {
    return Promise.resolve({ ok: false, error: 'noWindow' })
  }
  const id = randomUUID()
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      pendingCommands.delete(id)
      resolve({ ok: false, error: 'timeout' })
    }, timeoutMs)
    pendingCommands.set(id, { resolve, timer })
    window.webContents.send('remote:command', { id, ...command })
  })
}

async function secret(id: string): Promise<string> {
  const { resolveApiKey } = await import('../ai/credentials')
  return resolveApiKey({ kind: 'literal', id }).catch(() => '')
}

async function relayKey(): Promise<string> {
  const existing = await secret(RELAY_KEY_ID)
  if (existing) return existing
  const { saveLiteralKey } = await import('../ai/credentials')
  const { generateRelayKey } = await import('./relayCrypto')
  const key = generateRelayKey()
  await saveLiteralKey(RELAY_KEY_ID, key)
  return key
}

/** 免费档升级：中转站网页端的套餐页 */
const UPGRADE_URL = `${CREATOR_PLAN_ORIGIN}/plans`

function relayOrigins(): string[] {
  return settings.relayUrl ? [settings.relayUrl] : REBOX_RELAY_ORIGINS
}

/** 手机现在能直连的地址；规则见 remoteListen */
function lanEndpoints(): string[] {
  return lanEndpointsOf(serverHost, server?.port, lanAddresses())
}

/** 中转认的 Key：自建中转是用户填的密钥，官方中转是 Box Plan 的 Key。没有回空串 */
async function relayAuthKey(): Promise<string> {
  if (settings.relayUrl) return secret(RELAY_SECRET_ID)
  const { planConnection } = await import('../ai/creatorPlan/refresh')
  return (await planConnection())?.apiKey ?? ''
}

function stopRelays(): void {
  for (const entry of relays) entry.host.stop()
  relays = []
}

/** 局域网开着就听 0.0.0.0；只开中转时只听本机。端口绑不上时怎么办见 remoteListen */
async function syncServer(): Promise<void> {
  const want = settings.enabled ? '0.0.0.0' : settings.relayEnabled ? '127.0.0.1' : ''
  if (
    server &&
    listenUpToDate(
      { host: serverHost, port: serverPort, error: lastError },
      { host: want, port: settings.port }
    )
  )
    return
  const old = server
  server = null
  serverHost = ''
  await old?.stop()
  lastError = undefined
  if (!want || !auth) return

  // express 只在真开了远程控制时才加载：光加载就要几百毫秒，而这个功能默认关
  const { RemoteServer } = await import('./remoteServer')
  const instance = new RemoteServer({
    auth,
    product: { id: 'gdbox', name: 'GDBox', version: app.getVersion() },
    renderImage,
    teamState: readTeamState,
    goalState: readGoalState,
    upgradeUrl: UPGRADE_URL,
    instance: instanceIdOf(settings.hostId),
    lanEndpoints,
    userData: app.getPath('userData'),
    sendCommand,
    observe: observeAgentRuns
  })
  const listening = await listenWithFallback(instance, {
    port: settings.port,
    lan: settings.enabled,
    relay: settings.relayEnabled
  })
  lastError = listening.error
  if (listening.error) console.warn('[Remote] 启动失败:', listening.error)
  if (!listening.host) return
  server = instance
  serverHost = listening.host
  serverPort = settings.port
}

/** 现在这批中转连接用的认证 Key；没连时为空。Box Plan 重新导入时 Key 没变就不用重连 */
let relayAuthInUse = ''

async function syncRelay(): Promise<void> {
  stopRelays()
  relayAuthInUse = ''
  if (shuttingDown) return
  if (!settings.relayEnabled) {
    relayStatus = 'off'
    return
  }
  const authKey = await relayAuthKey()
  if (!authKey) {
    relayStatus = settings.relayUrl ? 'noSecret' : 'noPlan'
    return
  }
  const { RelayHost } = await import('./relayHost')
  const key = Buffer.from(await relayKey(), 'base64url')
  relays = relayOrigins().map((origin) => {
    const entry = { origin, status: 'connecting' as const, plan: null } as RelayEntry & {
      host: RelayHost
    }
    entry.host = new RelayHost({
      url: `${origin.replace(/^http/, 'ws')}/relay/host`,
      authKey: relayAuthKey,
      hostId: settings.hostId,
      relayKey: key,
      localPort: () => server?.relayPort ?? null,
      page: REMOTE_PAGE_HTML,
      onPlan: (plan) => {
        entry.plan = plan
      },
      onStatus: (status) => {
        entry.status = status
      }
    })
    return entry
  })
  for (const entry of relays) entry.host.start()
  // 连上了才记：中途抛错时留空，下次 Box Plan 变化还会再试
  relayAuthInUse = authKey
}

/** 同步一次一个，见 serialQueue */
const serially = createSerialQueue()

function sync(): Promise<void> {
  return serially(async () => {
    await syncServer()
    await syncRelay()
  })
}

/** Box Plan 连上、断开或换了 Key：官方中转跟着连上或停掉 */
function syncRelayForPlan(): void {
  if (!settings.relayEnabled || settings.relayUrl) return
  serially(async () => {
    if ((await relayAuthKey()) === relayAuthInUse) return
    await syncRelay()
  }).catch((error: unknown) => {
    // 不记进 lastError：那是本机服务的错，记了会让下次同步把好好的服务重启一遍
    console.warn('[Remote] 中转重连失败:', error)
  })
}

async function state(): Promise<RemoteAccessState> {
  const status = relays.length ? combinedStatus(relays) : relayStatus
  const plan = relays.length ? combinedPlan(relays) : null
  const linkBase =
    status === 'online' ? relayLinkBase(relays, settings.hostId, await relayKey()) : undefined
  return {
    enabled: settings.enabled,
    // 开了局域网就看局域网那个端口绑上没有；绑不上时可能只剩给中转用的本机端口
    running: remoteRunning(settings.enabled, serverHost),
    port: settings.port,
    addresses: settings.enabled ? rankLanAddresses(lanAddresses()) : [],
    ...(lastError ? { error: lastError } : {}),
    devices: auth ? await auth.listDevices() : [],
    pairings: auth ? auth.activePairings() : [],
    relay: {
      enabled: settings.relayEnabled,
      status,
      ...(plan && settings.relayEnabled
        ? {
            tier: plan.tier,
            used: plan.used,
            limit: plan.limit,
            ...(plan.tier === 'free' && !settings.relayUrl ? { upgradeUrl: UPGRADE_URL } : {})
          }
        : {}),
      customUrl: settings.relayUrl,
      account: await relayAccount(status === 'unauthorized'),
      hasSecret: Boolean(await secret(RELAY_SECRET_ID)),
      ...(linkBase ? { linkBase } : {})
    }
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
    pending.resolve({
      ok: payload.ok === true,
      ...(payload.error ? { error: payload.error } : {}),
      ...(payload.data !== undefined ? { data: payload.data } : {})
    })
  })

  ipcMain.handle('remote:state', () => state())

  ipcMain.handle('remote:set-enabled', async (_event, enabled: unknown, port?: unknown) => {
    const nextPort = Number(port)
    if (Number.isInteger(nextPort) && nextPort > 0 && nextPort < 65536) settings.port = nextPort
    settings.enabled = enabled === true
    await saveSettings()
    await sync()
    return state()
  })

  ipcMain.handle(
    'remote:set-relay',
    async (_event, options: { enabled?: unknown; url?: unknown; secret?: unknown }) => {
      settings.relayEnabled = options?.enabled === true
      if (options?.url !== undefined) settings.relayUrl = normalizeRelayUrl(options.url)
      if (typeof options?.secret === 'string' && options.secret.trim()) {
        const { saveLiteralKey } = await import('../ai/credentials')
        await saveLiteralKey(RELAY_SECRET_ID, options.secret.trim())
      }
      await saveSettings()
      await sync()
      return state()
    }
  )

  ipcMain.handle('remote:create-pairing', async (_event, scope: unknown) => {
    auth!.createPairing(scope === 'operate' ? 'operate' : ('read' as RemoteScope))
    return state()
  })

  ipcMain.handle('remote:revoke-device', async (_event, id: unknown) => {
    await auth!.revoke(String(id ?? ''))
    server?.disconnectDevice(String(id ?? ''))
    return state()
  })

  // 官方中转用 Box Plan 的 Key：连上就连中转，断开就停，不用用户再点一次开关
  onPlanConnectionChanged(syncRelayForPlan)
  // 睡醒后旧连接多半已经断了，TCP 却不会马上告诉这边：别等心跳，马上查一遍
  powerMonitor.on('resume', () => {
    for (const entry of relays) entry.host.kick()
  })

  if (settings.enabled || settings.relayEnabled) await sync()
}

export async function shutdownRemoteAccess(): Promise<void> {
  shuttingDown = true
  stopRelays()
  const old = server
  server = null
  await old?.stop()
}
