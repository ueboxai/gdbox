/** @vitest-environment node */
/**
 * 官方中转跟着 Box Plan 走：连上就连、断开就停、Key 没变（重新导入）不重连；
 * 同步一次一个，不会留下没人管的连接；后台重连出错不算本机服务的错。
 */
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  userData: '',
  planKey: null as string | null,
  secrets: new Map<string, string>(),
  failSave: false,
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  hosts: [] as Array<{ started: boolean; stopped: boolean }>
}))

vi.mock('electron', () => ({
  app: { getPath: () => h.userData, getVersion: () => '0.0.0' },
  ipcMain: {
    handle: (channel: string, fn: (...args: unknown[]) => unknown) => h.handlers.set(channel, fn),
    on: () => {}
  },
  nativeImage: {},
  powerMonitor: { on: () => {} }
}))
vi.mock('../appWindows', () => ({ findMainWindow: () => null }))
vi.mock('../agent-v3/host/runObserver', () => ({ observeAgentRuns: () => () => {} }))
vi.mock('../ipc/agentV3Team', () => ({ readGoalState: vi.fn(), readTeamState: vi.fn() }))
vi.mock('./relayAccount', () => ({ relayAccount: async () => undefined }))
vi.mock('../ai/creatorPlan/refresh', () => ({
  planConnection: async () =>
    h.planKey ? { baseUrl: 'https://plan.example/v1', apiKey: h.planKey } : null
}))
vi.mock('../ai/credentials', () => ({
  resolveApiKey: async ({ id }: { id: string }) => {
    const value = h.secrets.get(id)
    if (!value) throw new Error('missing')
    return value
  },
  saveLiteralKey: async (id: string, value: string) => {
    if (h.failSave) throw new Error('encryption unavailable')
    h.secrets.set(id, value)
  }
}))
vi.mock('./remoteServer', () => ({
  RemoteServer: class {
    port = 0
    async start(port: number): Promise<void> {
      this.port = port
    }
    async stop(): Promise<void> {
      this.port = 0
    }
  }
}))
vi.mock('./relayHost', () => ({
  RelayHost: class {
    started = false
    stopped = false
    constructor() {
      h.hosts.push(this)
    }
    start(): void {
      this.started = true
    }
    stop(): void {
      this.stopped = true
    }
    kick(): void {
      this.started = true
    }
  }
}))

const live = (): number => h.hosts.filter((host) => host.started && !host.stopped).length
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 30))

async function boot(): Promise<{
  notify: () => void
  invoke: (channel: string, ...args: unknown[]) => Promise<unknown>
  shutdown: () => Promise<void>
}> {
  vi.resetModules()
  h.userData = mkdtempSync(join(tmpdir(), 'remote-relay-sync-'))
  mkdirSync(join(h.userData, 'remote-access'))
  writeFileSync(
    join(h.userData, 'remote-access', 'settings.json'),
    JSON.stringify({ enabled: false, relayEnabled: true, relayUrl: '', port: 17999 })
  )
  const remote = await import('./index')
  const events = await import('../ai/creatorPlan/connectionEvents')
  await remote.initRemoteAccess()
  return {
    notify: events.notifyPlanConnectionChanged,
    invoke: async (channel, ...args) => h.handlers.get(channel)!({}, ...args),
    shutdown: remote.shutdownRemoteAccess
  }
}

beforeEach(() => {
  h.planKey = null
  h.secrets.clear()
  h.failSave = false
  h.handlers.clear()
  h.hosts.length = 0
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

it('连上就连中转；重新导入（Key 没变）不重连；断开就停', async () => {
  const { notify, invoke, shutdown } = await boot()
  expect(live()).toBe(0)
  expect(await invoke('remote:state')).toMatchObject({ relay: { status: 'noPlan' } })

  h.planKey = 'key-a'
  notify()
  await settle()
  expect(live()).toBe(2)

  const before = h.hosts.length
  notify()
  await settle()
  expect(h.hosts.length).toBe(before)
  expect(live()).toBe(2)

  h.planKey = null
  notify()
  await settle()
  expect(live()).toBe(0)
  expect(await invoke('remote:state')).toMatchObject({ relay: { status: 'noPlan' } })
  await shutdown()
})

it('几次同步叠在一起：只留一批连接', async () => {
  const { notify, invoke, shutdown } = await boot()
  h.planKey = 'key-a'
  notify()
  const toggled = invoke('remote:set-relay', { enabled: true })
  h.planKey = 'key-b'
  notify()
  await toggled
  await settle()
  expect(live()).toBe(2)
  await shutdown()
})

it('后台重连出错：不算本机服务的错；修好后同一把 Key 还会再试', async () => {
  const { notify, invoke, shutdown } = await boot()
  h.failSave = true
  h.planKey = 'key-a'
  notify()
  await settle()
  expect(live()).toBe(0)
  expect(await invoke('remote:state')).not.toHaveProperty('error')

  h.failSave = false
  notify()
  await settle()
  expect(live()).toBe(2)
  await shutdown()
})

it('退出后排在队里的同步不再连中转', async () => {
  const { notify, shutdown } = await boot()
  h.planKey = 'key-a'
  const quitting = shutdown()
  notify()
  await quitting
  await settle()
  expect(live()).toBe(0)
})
