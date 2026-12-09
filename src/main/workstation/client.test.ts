import { describe, expect, it, vi } from 'vitest'

import { normalizeServerUrl } from '../../shared/workstation'
import { WorkstationClient, type Connection } from './client'

function memory(): {
  connection: Connection | null
  token: string | null
  deps: ConstructorParameters<typeof WorkstationClient>[0]
} {
  const box = {
    connection: null as Connection | null,
    token: null as string | null,
    deps: null as unknown as ConstructorParameters<typeof WorkstationClient>[0]
  }
  box.deps = {
    loadConnection: async () => box.connection,
    saveConnection: async (c) => {
      box.connection = c
    },
    loadToken: async () => box.token,
    saveToken: async (t) => {
      box.token = t
    },
    deviceName: () => 'my-pc'
  }
  return box
}

function json(status: number, body?: unknown): Response {
  return new Response(body === undefined ? null : JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' }
  })
}

describe('normalizeServerUrl', () => {
  it('requires HTTPS except on this computer and private networks', () => {
    expect(normalizeServerUrl('https://ws.example.com/')).toBe('https://ws.example.com')
    expect(normalizeServerUrl('http://ws.example.com')).toBeNull()
    expect(normalizeServerUrl('http://192.168.1.20:18660')).toBe('http://192.168.1.20:18660')
    expect(normalizeServerUrl('http://localhost:18660')).toBe('http://localhost:18660')
    expect(normalizeServerUrl('http://8.8.8.8')).toBeNull()
    expect(normalizeServerUrl('https://user:pw@ws.example.com')).toBeNull()
    expect(normalizeServerUrl('ftp://ws.example.com')).toBeNull()
    expect(normalizeServerUrl('not a url')).toBeNull()
  })
})

describe('WorkstationClient', () => {
  it('logs in with the invite, keeps the token apart from the connection, and lists', async () => {
    const box = memory()
    const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith('/v1/login')) {
        expect(JSON.parse(String(init?.body))).toEqual({ invite: 'code', name: 'my-pc' })
        return json(200, { device: 'd1', token: 'secret-token' })
      }
      expect((init?.headers as Record<string, string>).Authorization).toBe('Bearer secret-token')
      if (url.endsWith('/v1/workstations')) {
        return json(200, {
          workstations: [
            { id: 'w1', name: 'A', permission: 'ask', archived: false, state: 'idle' },
            { id: 'w2', name: 'old', permission: 'ask', archived: true, state: 'idle' }
          ]
        })
      }
      return json(200, { devices: [{ id: 'd1', name: 'my-pc', seen: 1 }] })
    })
    const client = new WorkstationClient({
      ...box.deps,
      fetch: fetchImpl as unknown as typeof fetch
    })
    const state = await client.connect(' https://ws.example.com/ ', ' code ')
    expect(box.token).toBe('secret-token')
    expect(box.connection).toEqual({
      serverUrl: 'https://ws.example.com',
      deviceId: 'd1',
      deviceName: 'my-pc'
    })
    expect(JSON.stringify(box.connection)).not.toContain('secret-token')
    expect(state.connected).toBe(true)
    expect(state.workstations.map((w) => w.id)).toEqual(['w1'])
    expect(state.devices).toEqual([{ id: 'd1', name: 'my-pc', seen: 1, current: true }])
  })

  it('rejects a bad address before sending anything, and maps a bad invite', async () => {
    const box = memory()
    const fetchImpl = vi.fn(async () => json(400, { error: '代码无效或已过期' }))
    const client = new WorkstationClient({
      ...box.deps,
      fetch: fetchImpl as unknown as typeof fetch
    })
    expect((await client.connect('http://ws.example.com', 'code')).error).toBe('badUrl')
    expect(fetchImpl).not.toHaveBeenCalled()
    expect((await client.connect('https://ws.example.com', 'code')).error).toBe('badInvite')
    expect(box.token).toBeNull()
  })

  it('treats a 401 as signed out and forgets the local connection', async () => {
    const box = memory()
    box.connection = { serverUrl: 'https://ws.example.com', deviceId: 'd1', deviceName: 'pc' }
    box.token = 'revoked'
    const client = new WorkstationClient({
      ...box.deps,
      fetch: (async () => json(401, { error: 'x' })) as unknown as typeof fetch
    })
    const state = await client.state()
    expect(state).toMatchObject({ connected: false, error: 'loggedOut' })
    expect(box.token).toBeNull()
    expect(box.connection).toBeNull()
  })

  it('stays connected but offline when the server cannot be reached', async () => {
    const box = memory()
    box.connection = { serverUrl: 'https://ws.example.com', deviceId: 'd1', deviceName: 'pc' }
    box.token = 'tok'
    const client = new WorkstationClient({
      ...box.deps,
      fetch: (async () => {
        throw new TypeError('fetch failed')
      }) as unknown as typeof fetch
    })
    expect(await client.state()).toMatchObject({
      connected: true,
      offline: true,
      error: 'unreachable'
    })
    expect(box.token).toBe('tok')
  })

  it('disconnect revokes this device on the server, and disconnects locally even when offline', async () => {
    const box = memory()
    box.connection = { serverUrl: 'https://ws.example.com', deviceId: 'd1', deviceName: 'pc' }
    box.token = 'tok'
    const calls: string[] = []
    const client = new WorkstationClient({
      ...box.deps,
      fetch: (async (url: string, init?: RequestInit) => {
        calls.push(`${init?.method} ${url}`)
        throw new TypeError('fetch failed')
      }) as unknown as typeof fetch
    })
    expect((await client.disconnect()).connected).toBe(false)
    expect(calls).toEqual(['DELETE https://ws.example.com/v1/devices/d1'])
    expect(box.token).toBeNull()
  })

  it('refuses an unknown permission level without calling the server', async () => {
    const box = memory()
    const fetchImpl = vi.fn()
    const client = new WorkstationClient({
      ...box.deps,
      fetch: fetchImpl as unknown as typeof fetch
    })
    expect((await client.setPermission('w1', 'read-only' as never)).error).toBe('badPermission')
    expect(fetchImpl).not.toHaveBeenCalled()
  })
})

describe('WorkstationClient chat', () => {
  function connected(): ReturnType<typeof memory> {
    const box = memory()
    box.connection = { serverUrl: 'https://ws.example.com', deviceId: 'd1', deviceName: 'pc' }
    box.token = 'tok'
    return box
  }

  it('resends with the same request id after a network failure', async () => {
    const bodies: Array<Record<string, unknown>> = []
    let calls = 0
    const client = new WorkstationClient({
      ...connected().deps,
      fetch: (async (_url: string, init?: RequestInit) => {
        bodies.push(JSON.parse(String(init?.body)))
        calls += 1
        if (calls === 1) throw new TypeError('fetch failed')
        return json(202, { id: 't1', duplicate: false })
      }) as unknown as typeof fetch
    })
    const result = await client.send('w1', '做一个关卡', true)
    expect(result).toEqual({ ok: true, data: { id: 't1', duplicate: false } })
    expect(bodies).toHaveLength(2)
    expect(bodies[0].request).toBe(bodies[1].request)
    expect(bodies[0]).toMatchObject({ text: '做一个关卡', steer: true })
  })

  it('after a restart, sending the same words again reuses the saved request id', async () => {
    let saved: unknown[] = []
    const bodies: Array<Record<string, unknown>> = []
    const deps = (fail: boolean): ConstructorParameters<typeof WorkstationClient>[0] => ({
      ...connected().deps,
      loadPending: async () => saved as never,
      savePending: async (pending) => {
        saved = pending
      },
      fetch: (async (_url: string, init?: RequestInit) => {
        bodies.push(JSON.parse(String(init?.body)))
        if (fail) throw new TypeError('fetch failed')
        return json(202, { id: 't1', duplicate: true })
      }) as unknown as typeof fetch
    })
    // 服务器可能已经收下了，但回执丢了：三次都没拿到回音
    expect((await new WorkstationClient(deps(true)).send('w1', '做一个关卡', false)).ok).toBe(false)
    expect(saved).toHaveLength(1)
    // 重启应用（新的客户端）再发一次同样的话
    expect((await new WorkstationClient(deps(false)).send('w1', '做一个关卡', false)).ok).toBe(true)
    expect(new Set(bodies.map((b) => b.request)).size).toBe(1)
    expect(saved).toEqual([])
  }, 20_000)

  it('the event long poll waits longer than the server does', async () => {
    const timeouts: number[] = []
    const realTimeout = AbortSignal.timeout
    AbortSignal.timeout = ((ms: number) => {
      timeouts.push(ms)
      return realTimeout.call(AbortSignal, ms)
    }) as typeof AbortSignal.timeout
    try {
      let polls = 0
      const client = new WorkstationClient({
        ...connected().deps,
        fetch: (async (url: string) => {
          if (url.includes('latest=1')) return json(200, { events: [], cursor: 1 })
          polls += 1
          return json(401, { error: 'x' })
        }) as unknown as typeof fetch
      })
      await client.follow(
        () => {},
        new AbortController().signal,
        async () => {}
      )
      expect(polls).toBe(1)
      expect(Math.max(...timeouts)).toBeGreaterThan(25_000)
    } finally {
      AbortSignal.timeout = realTimeout
    }
  })

  it('a business error comes back as its stable code, for the interface to translate', async () => {
    const client = new WorkstationClient({
      ...connected().deps,
      fetch: (async () =>
        json(409, {
          error: '工作台有正在执行的任务，先停止再删除',
          code: 'workstationBusy'
        })) as unknown as typeof fetch
    })
    expect((await client.remove('w1')).error).toBe('workstationBusy')
  })

  it('does not resend what the server refused', async () => {
    const fetchImpl = vi.fn(async () => json(409, { error: '待执行的消息已满' }))
    const client = new WorkstationClient({
      ...connected().deps,
      fetch: fetchImpl as unknown as typeof fetch
    })
    expect(await client.send('w1', 'x', false)).toEqual({ ok: false, error: '待执行的消息已满' })
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  it('a 502 from a proxy keeps the request id: the task may already be queued', async () => {
    const bodies: Array<Record<string, unknown>> = []
    const client = new WorkstationClient({
      ...connected().deps,
      fetch: (async (_url: string, init?: RequestInit) => {
        bodies.push(JSON.parse(String(init?.body)))
        return bodies.length === 1
          ? json(502, { error: 'Bad Gateway' })
          : json(202, { id: 't1', duplicate: true })
      }) as unknown as typeof fetch
    })
    expect(await client.send('w1', 'x', false)).toEqual({
      ok: true,
      data: { id: 't1', duplicate: true }
    })
    expect(bodies).toHaveLength(2)
    expect(bodies[0].request).toBe(bodies[1].request)
  })

  it('follows events from now on and stops when signed out', async () => {
    const urls: string[] = []
    const batches: unknown[][] = []
    let polls = 0
    const client = new WorkstationClient({
      ...connected().deps,
      fetch: (async (url: string) => {
        urls.push(url.replace('https://ws.example.com/v1', ''))
        if (url.includes('latest=1')) return json(200, { events: [], cursor: 7 })
        polls += 1
        if (polls === 1) return json(200, { events: [{ seq: 8 }], cursor: 8 })
        return json(401, { error: 'x' })
      }) as unknown as typeof fetch
    })
    await client.follow(
      (events) => batches.push(events),
      new AbortController().signal,
      async () => {}
    )
    expect(urls).toEqual(['/events?latest=1', '/events?after=7&wait=25', '/events?after=8&wait=25'])
    expect(batches).toEqual([[{ seq: 8 }], []])
  })
})
