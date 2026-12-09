/**
 * 云端工作台客户端：这台电脑和工作台服务器之间的连接。
 *
 * 连接信息（服务器地址、设备 id、设备名）明文存在 userData；设备令牌走主进程的加密存储
 * （`ai/credentials` 的同一个加密文件），不进 localStorage。服务器接口见
 * `apps/cloud-bot/README.md`「设备接口」。
 *
 * 只连用户自己填的服务器。官方服务器接上 uebox.ai 账号登录之后再加，这里不预置任何官方地址。
 */

import { randomUUID } from 'node:crypto'
import { hostname } from 'node:os'

import {
  normalizeServerUrl,
  WORKSTATION_PERMISSIONS,
  type WorkstationDevice,
  type WorkstationEvent,
  type WorkstationResult,
  type WorkstationPermission,
  type WorkstationState,
  type WorkstationView
} from '../../shared/workstation'

export const DEVICE_KEY_ID = 'workstation-device'

export interface Connection {
  serverUrl: string
  deviceId: string
  deviceName: string
}

/** 发出去、还没确认进了服务器队列的消息。重发时沿用它的请求编号，服务器按编号去重 */
export interface PendingMessage {
  request: string
  workstation: string
  text: string
  steer: boolean
  created: number
}

export interface ClientDeps {
  loadConnection: () => Promise<Connection | null>
  saveConnection: (connection: Connection | null) => Promise<void>
  loadToken: () => Promise<string | null>
  saveToken: (token: string | null) => Promise<void>
  /** 待确认的消息。不给就只记在内存里（重启应用会丢） */
  loadPending?: () => Promise<PendingMessage[]>
  savePending?: (pending: PendingMessage[]) => Promise<void>
  fetch?: typeof fetch
  deviceName?: () => string
  now?: () => number
}

/** 待确认的消息留多久。超过这个时间再发同样的话，当成新的一条 */
const PENDING_TTL_MS = 24 * 60 * 60_000
/** 普通请求的超时 */
const REQUEST_TIMEOUT_MS = 15_000
/** 长轮询在服务器那边最多等多久（秒），客户端的超时要比它长 */
const FOLLOW_WAIT_S = 25

class ServerError extends Error {
  constructor(
    readonly status: number,
    message: string,
    /** 服务器给的稳定错误码，界面按它翻译；老服务器没有时用原话 */
    readonly code?: string
  ) {
    super(message)
  }
}

function describe(error: unknown): string {
  if (error instanceof ServerError) {
    if (error.status === 401) return 'loggedOut'
    return error.code ?? error.message
  }
  return 'unreachable'
}

interface RequestOptions {
  timeoutMs?: number
  signal?: AbortSignal
}

export class WorkstationClient {
  private memoryPending: PendingMessage[] = []

  constructor(private readonly deps: ClientDeps) {}

  private async request<T>(
    connection: Pick<Connection, 'serverUrl'>,
    token: string | null,
    method: string,
    path: string,
    body?: unknown,
    options: RequestOptions = {}
  ): Promise<T> {
    const fetchImpl = this.deps.fetch ?? fetch
    const timeout = AbortSignal.timeout(options.timeoutMs ?? REQUEST_TIMEOUT_MS)
    let response: Response
    try {
      response = await fetchImpl(`${connection.serverUrl}/v1${path}`, {
        method,
        headers: {
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' })
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: options.signal ? AbortSignal.any([timeout, options.signal]) : timeout
      })
    } catch (error) {
      throw new Error(`unreachable: ${(error as Error).message}`)
    }
    if (!response.ok) {
      const detail = (await response.json().catch(() => ({}))) as {
        error?: unknown
        code?: unknown
      }
      throw new ServerError(
        response.status,
        typeof detail.error === 'string' ? detail.error : `HTTP ${response.status}`,
        typeof detail.code === 'string' ? detail.code : undefined
      )
    }
    return (response.status === 204 ? undefined : await response.json()) as T
  }

  /** 已连接时调服务器；令牌失效（401）就当已断开，清掉本地连接 */
  private async authed<T>(
    method: string,
    path: string,
    body?: unknown,
    options?: RequestOptions
  ): Promise<T> {
    const connection = await this.deps.loadConnection()
    const token = await this.deps.loadToken()
    if (!connection || !token) throw new ServerError(401, 'loggedOut')
    try {
      return await this.request<T>(connection, token, method, path, body, options)
    } catch (error) {
      if (error instanceof ServerError && error.status === 401) await this.forget()
      throw error
    }
  }

  private async forget(): Promise<void> {
    await this.deps.saveToken(null)
    await this.deps.saveConnection(null)
  }

  async state(error?: string): Promise<WorkstationState> {
    const connection = await this.deps.loadConnection()
    if (!connection || !(await this.deps.loadToken())) {
      return {
        connected: false,
        serverUrl: '',
        deviceName: '',
        workstations: [],
        devices: [],
        ...(error ? { error } : {})
      }
    }
    try {
      const [{ workstations }, { devices }] = await Promise.all([
        this.authed<{ workstations: WorkstationView[] }>('GET', '/workstations'),
        this.authed<{ devices: Array<Omit<WorkstationDevice, 'current'>> }>('GET', '/devices')
      ])
      return {
        connected: true,
        serverUrl: connection.serverUrl,
        deviceName: connection.deviceName,
        workstations: workstations.filter((w) => !w.archived),
        devices: devices.map((d) => ({ ...d, current: d.id === connection.deviceId })),
        ...(error ? { error } : {})
      }
    } catch (failure) {
      const reason = describe(failure)
      if (reason === 'loggedOut') return this.state('loggedOut')
      return {
        connected: true,
        serverUrl: connection.serverUrl,
        deviceName: connection.deviceName,
        workstations: [],
        devices: [],
        offline: true,
        error: error ?? reason
      }
    }
  }

  async connect(serverUrl: string, invite: string): Promise<WorkstationState> {
    const url = normalizeServerUrl(serverUrl)
    if (!url) return this.state('badUrl')
    const code = invite.trim()
    if (!code) return this.state('badInvite')
    const deviceName = (this.deps.deviceName ?? hostname)().slice(0, 80) || 'GDBox'
    try {
      const device = await this.request<{ device: string; token: string }>(
        { serverUrl: url },
        null,
        'POST',
        '/login',
        { invite: code, name: deviceName }
      )
      await this.deps.saveToken(device.token)
      await this.deps.saveConnection({ serverUrl: url, deviceId: device.device, deviceName })
    } catch (failure) {
      return this.state(
        failure instanceof ServerError && failure.status === 400 ? 'badInvite' : describe(failure)
      )
    }
    return this.state()
  }

  /** 断开：先让服务器吊销这台设备（连不上也照样在本地断开），再清本地 */
  async disconnect(): Promise<WorkstationState> {
    const connection = await this.deps.loadConnection()
    if (connection) {
      await this.authed('DELETE', `/devices/${connection.deviceId}`).catch(() => undefined)
    }
    await this.forget()
    return this.state()
  }

  async setPermission(id: string, permission: WorkstationPermission): Promise<WorkstationState> {
    if (!WORKSTATION_PERMISSIONS.includes(permission)) return this.state('badPermission')
    return this.act(() => this.authed('PATCH', `/workstations/${id}`, { permission }))
  }

  async remove(id: string): Promise<WorkstationState> {
    return this.act(() => this.authed('DELETE', `/workstations/${id}`))
  }

  async revokeDevice(id: string): Promise<WorkstationState> {
    return this.act(() => this.authed('DELETE', `/devices/${id}`))
  }

  private async act(run: () => Promise<unknown>): Promise<WorkstationState> {
    try {
      await run()
      return await this.state()
    } catch (failure) {
      return this.state(describe(failure))
    }
  }

  // -- 对话 ------------------------------------------------------------------------------

  private async result<T>(run: () => Promise<T>): Promise<WorkstationResult<T>> {
    try {
      return { ok: true, data: await run() }
    } catch (failure) {
      return { ok: false, error: describe(failure) }
    }
  }

  /** 一个工作台最近的记录（或 `before` 之前的一页），按时间正序 */
  history(
    workstation: string,
    before?: number
  ): Promise<WorkstationResult<{ events: WorkstationEvent[]; cursor: number }>> {
    const page = before === undefined ? 'latest=1' : `before=${before}`
    return this.result(() =>
      this.authed('GET', `/events?workstation=${encodeURIComponent(workstation)}&${page}&limit=500`)
    )
  }

  private async loadPending(): Promise<PendingMessage[]> {
    const now = (this.deps.now ?? Date.now)()
    const all = this.deps.loadPending ? await this.deps.loadPending() : this.memoryPending
    return all.filter((p) => now - p.created < PENDING_TTL_MS)
  }

  private async savePending(pending: PendingMessage[]): Promise<void> {
    if (this.deps.savePending) await this.deps.savePending(pending)
    else this.memoryPending = pending
  }

  /**
   * 发一句话。`steer` 为真时插进正在跑的那一轮，插不进去就排在后面。
   *
   * 请求编号先落盘再发，服务器确认收下才删。服务器已经收下、回执却丢了的时候，用户重启
   * 应用或再点一次发送，发的还是同一个编号：服务器按编号去重，不会多出一个任务（设计稿第 8 节）。
   */
  send(
    workstation: string,
    text: string,
    steer: boolean
  ): Promise<WorkstationResult<{ id: string }>> {
    return this.result(async () => {
      const pending = await this.loadPending()
      let entry = pending.find(
        (p) => p.workstation === workstation && p.text === text && p.steer === steer
      )
      if (!entry) {
        entry = {
          request: randomUUID(),
          workstation,
          text,
          steer,
          created: (this.deps.now ?? Date.now)()
        }
        await this.savePending([...pending, entry])
      }
      const request = entry.request
      const settle = async (): Promise<void> =>
        this.savePending((await this.loadPending()).filter((p) => p.request !== request))
      for (let attempt = 0; ; attempt += 1) {
        try {
          const sent = await this.authed<{ id: string }>(
            'POST',
            `/workstations/${workstation}/messages`,
            { request, text, steer }
          )
          await settle()
          return sent
        } catch (failure) {
          // 服务器明确回了不收（4xx），编号不用留了。5xx 可能是反向代理在任务入队之后
          // 才出的错：留着编号，用户再发同一句还用它，服务器认得出是同一条
          if (failure instanceof ServerError && failure.status < 500) {
            await settle()
            throw failure
          }
          if (attempt >= 2) throw failure
          await new Promise((r) => setTimeout(r, 1000 * (attempt + 1)))
        }
      }
    })
  }

  stop(task: string): Promise<WorkstationResult<{ status: string }>> {
    return this.result(() => this.authed('POST', `/tasks/${task}/stop`))
  }

  // -- 项目同步要用的 ----------------------------------------------------------------------

  create(name: string, localCopy: boolean): Promise<WorkstationResult<WorkstationView>> {
    return this.result(() =>
      this.authed<WorkstationView>('POST', '/workstations', { name, permission: 'ask', localCopy })
    )
  }

  /** 有人拿到本地副本了：从此主分支归用户，工作台不再自己快进 */
  markLocalCopy(id: string): Promise<WorkstationResult<WorkstationView>> {
    return this.result(() =>
      this.authed<WorkstationView>('PATCH', `/workstations/${id}`, { localCopy: true })
    )
  }

  /** 这个工作台的仓库地址和访问凭据（凭据只交给本机 git 进程的环境变量） */
  async repoAccess(id: string): Promise<{ url: string; token: string; server: string } | null> {
    const connection = await this.deps.loadConnection()
    const token = await this.deps.loadToken()
    if (!connection || !token) return null
    return {
      url: `${connection.serverUrl}/git/${encodeURIComponent(id)}.git`,
      token,
      server: connection.serverUrl
    }
  }

  /** 现在连着的服务器地址；没连就是 null */
  async serverUrl(): Promise<string | null> {
    return (await this.deps.loadConnection())?.serverUrl ?? null
  }

  decide(
    approval: string,
    verdict: 'approve' | 'always' | 'reject'
  ): Promise<WorkstationResult<{ status: string; first: boolean }>> {
    return this.result(() => this.authed('POST', `/approvals/${approval}`, { verdict }))
  }

  /**
   * 跟着服务器的事件走，每来一批调一次 `onEvents`。从「现在」开始跟，旧的由各对话自己翻。
   * 断网就隔几秒再连；登录失效（被吊销）就停。
   */
  async follow(
    onEvents: (events: WorkstationEvent[]) => void,
    signal: AbortSignal,
    sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms))
  ): Promise<void> {
    let cursor: number | null = null
    while (!signal.aborted) {
      try {
        if (cursor === null) {
          cursor = (await this.authed<{ cursor: number }>('GET', '/events?latest=1')).cursor
          continue
        }
        // 服务器最多等 25 秒才回，超时要比它长；断开时跟着取消
        const page = await this.authed<{ events: WorkstationEvent[]; cursor: number }>(
          'GET',
          `/events?after=${cursor}&wait=${FOLLOW_WAIT_S}`,
          undefined,
          { timeoutMs: (FOLLOW_WAIT_S + 15) * 1000, signal }
        )
        cursor = page.cursor
        if (page.events.length && !signal.aborted) onEvents(page.events)
      } catch (failure) {
        if (failure instanceof ServerError && failure.status === 401) {
          onEvents([])
          return
        }
        await sleep(5000)
      }
    }
  }
}

// -- 本机存储 --------------------------------------------------------------------------

export function fileDeps(userData: string): ClientDeps {
  const path = async (): Promise<string> =>
    (await import('node:path')).join(userData, 'workstation.json')
  return {
    loadConnection: async () => {
      const { readFile } = await import('node:fs/promises')
      try {
        const raw = JSON.parse(await readFile(await path(), 'utf8')) as Partial<Connection>
        return typeof raw.serverUrl === 'string' && typeof raw.deviceId === 'string'
          ? {
              serverUrl: raw.serverUrl,
              deviceId: raw.deviceId,
              deviceName: String(raw.deviceName ?? '')
            }
          : null
      } catch {
        return null
      }
    },
    saveConnection: async (connection) => {
      const { writeFile, rm } = await import('node:fs/promises')
      if (connection) await writeFile(await path(), JSON.stringify(connection))
      else await rm(await path(), { force: true })
    },
    loadToken: async () => {
      const { hasApiKey, resolveApiKey } = await import('../ai/credentials')
      const ref = { kind: 'literal', id: DEVICE_KEY_ID } as const
      return (await hasApiKey(ref)) ? resolveApiKey(ref) : null
    },
    saveToken: async (token) => {
      const { saveLiteralKey, deleteLiteralKey } = await import('../ai/credentials')
      if (token) await saveLiteralKey(DEVICE_KEY_ID, token)
      else await deleteLiteralKey(DEVICE_KEY_ID)
    },
    loadPending: async () => {
      const { readFile } = await import('node:fs/promises')
      const { join } = await import('node:path')
      try {
        const raw = JSON.parse(
          await readFile(join(userData, 'workstation-pending.json'), 'utf8')
        ) as unknown
        return Array.isArray(raw)
          ? raw.filter(
              (p): p is PendingMessage =>
                typeof p?.request === 'string' &&
                typeof p?.workstation === 'string' &&
                typeof p?.text === 'string' &&
                typeof p?.steer === 'boolean' &&
                typeof p?.created === 'number'
            )
          : []
      } catch {
        return []
      }
    },
    savePending: async (pending) => {
      const { writeFile } = await import('node:fs/promises')
      const { join } = await import('node:path')
      await writeFile(join(userData, 'workstation-pending.json'), JSON.stringify(pending))
    }
  }
}
