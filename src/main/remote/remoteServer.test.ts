/**
 * @vitest-environment node
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { hostname, tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import WebSocket from 'ws'

import type { AgentRunSignal } from '../agent-v3/host/runObserver'
import { RemoteAuth } from './remoteAuth'
import { RemoteServer, type RemoteCommand } from './remoteServer'

let dir: string
let server: RemoteServer
let base: string
let emit: (signal: AgentRunSignal) => void
let sendCommand: ReturnType<typeof vi.fn<(command: RemoteCommand) => Promise<{ ok: boolean }>>>
let auth: RemoteAuth

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'remote-server-'))
  mkdirSync(join(dir, 'chat-history', 'sessions'), { recursive: true })
  writeFileSync(
    join(dir, 'chat-history', 'chat-sessions.json'),
    JSON.stringify({
      sessions: [
        { id: 'chat1', title: '第一条', updatedAt: 2, agentSessionId: 'agent-1' },
        { id: 'old', title: '归档', updatedAt: 1, archived: true },
        { id: 'pinned', title: '置顶', updatedAt: 0, pinned: true }
      ]
    })
  )
  writeFileSync(
    join(dir, 'chat-history', 'sessions', 'chat1.json'),
    JSON.stringify({
      sid: 'chat1',
      messages: [
        { id: 'u1', role: 'user', content: '你好' },
        {
          id: 'a1',
          role: 'assistant',
          content: [{ type: 'text', text: '在' }],
          status: 'done',
          agentProcess: [
            { type: 'tool-call', data: { function: { name: 'read_file' } } },
            {
              type: 'tool-result',
              data: {
                toolName: 'generate_image',
                result: { image_paths: ['C:/shots/a.png', 'C:/shots/b.png'] }
              }
            },
            {
              type: 'tool-result',
              data: {
                toolName: 'screenshot',
                result: JSON.stringify({ path: 'res://not-a-file.png' })
              }
            }
          ]
        },
        {
          id: 'a2',
          role: 'assistant',
          content: '先查后改',
          agentProcess: [
            { type: 'text', data: { text: '先' } },
            { type: 'text', data: { text: '查' } },
            { type: 'tool-call', data: { name: 'read_file' } },
            { type: 'user-steer', data: { text: '别改 UI' } },
            { type: 'user-steer', data: { text: '（附件）', textSynthetic: true } },
            { type: 'text', data: { text: '后改' } }
          ]
        },
        {
          id: 'u2',
          role: 'user',
          content: [
            { type: 'text', text: '看看这些' },
            { type: 'image_url', image_url: { url: 'data:image/png;base64,QUJD' } }
          ],
          excelFiles: [
            { fileName: '数值表.xlsx', kind: 'excel', rowCount: 3 },
            { fileName: 'clip.mp4', kind: 'video' }
          ]
        },
        {
          id: 'a3',
          role: 'assistant',
          content: '做好了两首',
          agentProcess: [
            {
              type: 'tool-result',
              data: {
                toolName: 'generate_task_music',
                result: {
                  path: join(dir, 'out', 'dawn-a.mp3'),
                  tracks: [
                    { path: join(dir, 'out', 'dawn-a.mp3'), seconds: 100 },
                    { path: join(dir, 'out', 'dawn-b.mp3'), seconds: 100 }
                  ]
                }
              }
            },
            {
              type: 'tool-result',
              data: {
                toolName: 'generate_3d_model',
                result: JSON.stringify({ success: true, model_path: join(dir, 'out', 'chest.glb') })
              }
            },
            {
              type: 'tool-result',
              data: {
                toolName: 'generate_video',
                result: { video_path: join(dir, 'out', 'gone.mp4') }
              }
            },
            {
              type: 'tool-result',
              data: {
                toolName: 'edit_file',
                result: {
                  fileChange: {
                    path: 'D:/game/player.gd',
                    before: 'a\nb\n',
                    after: 'a\nB\n',
                    created: false
                  }
                }
              }
            }
          ]
        }
      ]
    })
  )
  mkdirSync(join(dir, 'out'))
  writeFileSync(join(dir, 'out', 'dawn-a.mp3'), Buffer.alloc(600 * 1024, 1))
  writeFileSync(join(dir, 'out', 'dawn-b.mp3'), Buffer.alloc(10, 2))
  writeFileSync(join(dir, 'out', 'chest.glb'), Buffer.alloc(20, 3))
  auth = new RemoteAuth(join(dir, 'devices.json'))
  sendCommand = vi.fn(async () => ({ ok: true }))
  server = new RemoteServer({
    auth,
    product: { id: 'gdbox', name: 'GDBox', version: '0.1.0' },
    userData: dir,
    sendCommand,
    goalState: async (sessionId) =>
      sessionId === 'agent-1' ? { objective: '做完第三关', settled: false } : null,
    observe: (listener) => {
      emit = listener
      return () => undefined
    },
    renderImage: async (path, edge) => Buffer.from(`jpeg:${path}:${edge}`),
    teamState: async (agentSessionId) =>
      agentSessionId === 'agent-1'
        ? ({
            objective: '做个小游戏',
            verdict: null,
            verdictStale: false,
            deliveries: 1,
            members: [
              { name: 'Mo', persona: '美术', tier: 'standard', readOnly: false, hiredAt: 1 }
            ],
            board: [],
            mail: [],
            jobs: [
              {
                id: 'j1',
                member: 'Mo',
                brief: '画主角',
                startedAt: 1,
                endedAt: 2,
                outcome: 'done',
                report: '# 主角\n好了'
              }
            ]
          } as never)
        : null,
    upgradeUrl: 'https://plan.example/',
    instance: 'inst-1',
    lanEndpoints: () => ['192.168.1.5:17880'],
    pingMs: 80
  })
  await server.start(0, '127.0.0.1')
  base = `http://127.0.0.1:${server.port}`
})

afterEach(async () => {
  await server.stop()
  rmSync(dir, { recursive: true, force: true })
})

interface Paired {
  token: string
  scope: string
  protocol: number
  host: string
  product: { id: string; name: string }
}

async function pairRaw(scope: 'read' | 'operate'): Promise<Paired> {
  const { code } = auth.createPairing(scope)
  const res = await fetch(`${base}/rc/pair`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code, name: 'Phone' })
  })
  return (await res.json()) as Paired
}

const pair = async (scope: 'read' | 'operate'): Promise<string> => (await pairRaw(scope)).token

const get = (path: string, token?: string): Promise<Response> =>
  fetch(`${base}${path}`, { headers: token ? { Authorization: `Bearer ${token}` } : {} })

const post = (path: string, token: string, body: unknown): Promise<Response> =>
  fetch(`${base}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify(body)
  })

describe('RemoteServer', () => {
  it('没令牌一律 401；配对后能列对话（不含归档）、读消息', async () => {
    expect((await get('/rc/chats')).status).toBe(401)
    const token = await pair('read')

    const chats = (await (await get('/rc/chats', token)).json()) as { chats: { id: string }[] }
    expect(chats.chats.map((chat) => chat.id)).toEqual(['pinned', 'chat1'])

    const chat = (await (await get('/rc/chats/chat1', token)).json()) as {
      messages: { role: string; text: string; tools: string[] }[]
    }
    expect(chat.messages.slice(0, 2)).toEqual([
      { id: 'u1', role: 'user', text: '你好', tools: [] },
      {
        id: 'a1',
        role: 'assistant',
        text: '在',
        tools: ['read_file'],
        media: [
          { id: '1.0', kind: 'image' },
          { id: '1.1', kind: 'image' }
        ],
        status: 'done'
      }
    ])
    expect((await get('/rc/chats/nope', token)).status).toBe(404)
  })

  it('不带令牌也能看产品、协议版本和电脑名；配对结果里也带一份', async () => {
    const info = (await (await get('/rc/info')).json()) as Omit<Paired, 'token' | 'scope'> & {
      features: string[]
    }
    expect(info).toMatchObject({
      protocol: 1,
      product: { id: 'gdbox', name: 'GDBox' },
      host: hostname()
    })
    expect(info.features).toContain('approvals')
    // 手机靠这两项认电脑、跟上电脑换过的局域网地址
    expect(info).toMatchObject({ instance: 'inst-1', lan: ['192.168.1.5:17880'] })

    const paired = await pairRaw('read')
    expect(paired).toMatchObject({
      scope: 'read',
      protocol: 1,
      product: { id: 'gdbox' },
      host: hostname()
    })
  })

  it('只读设备不能发消息；可操作设备的消息转给渲染层', async () => {
    const reader = await pair('read')
    expect((await post('/rc/chats/chat1/send', reader, { text: 'hi' })).status).toBe(403)
    expect(sendCommand).not.toHaveBeenCalled()

    const operator = await pair('operate')
    expect((await post('/rc/chats/chat1/send', operator, { text: ' hi ' })).status).toBe(200)
    expect(sendCommand).toHaveBeenCalledWith({ type: 'send', chatId: 'chat1', text: 'hi' })

    sendCommand.mockResolvedValueOnce({ ok: false, error: 'busy' } as never)
    expect((await post('/rc/chats/chat1/send', operator, { text: 'again' })).status).toBe(409)
    expect((await post('/rc/chats/chat1/approval', operator, { verdict: 'yes' })).status).toBe(400)

    const created = await post('/rc/chats', operator, { text: '新的一条' })
    const body = (await created.json()) as { chatId: string }
    expect(body.chatId).toMatch(/^remote-/)
    expect(sendCommand).toHaveBeenLastCalledWith({
      type: 'new',
      chatId: body.chatId,
      text: '新的一条'
    })
    expect((await post('/rc/chats', reader, { text: 'x' })).status).toBe(403)
  })

  it('配对码连错十次锁住', async () => {
    for (let i = 0; i < 10; i++) {
      await fetch(`${base}/rc/pair`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: 'WRONG' })
      })
    }
    const { code } = auth.createPairing('read')
    const res = await fetch(`${base}/rc/pair`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code })
    })
    expect(res.status).toBe(429)
  })

  it('推送要先认证；信号带上对话 id，待审批的读对话时也给', async () => {
    const token = await pair('read')
    const ws = new WebSocket(`ws://127.0.0.1:${server.port}/rc/events`)
    const received: Array<Record<string, unknown>> = []
    await new Promise<void>((resolve) => ws.on('open', () => resolve()))
    ws.on('message', (raw) => received.push(JSON.parse(String(raw))))
    ws.send(JSON.stringify({ type: 'auth', token }))
    await vi.waitFor(() => expect(received[0]).toMatchObject({ type: 'ready', scope: 'read' }))

    emit({
      type: 'approval',
      sessionId: 'agent-1',
      toolCallId: 't1',
      toolName: 'write_file',
      risk: 'write',
      allowAlways: true
    })
    await vi.waitFor(() =>
      expect(received[1]).toMatchObject({ type: 'approval', chatId: 'chat1', toolCallId: 't1' })
    )
    const chat = (await (await get('/rc/chats/chat1', token)).json()) as { pending: unknown[] }
    expect(chat.pending).toHaveLength(1)

    emit({ type: 'started', sessionId: 'agent-1' })
    await vi.waitFor(async () => {
      const list = (await (await get('/rc/chats', token)).json()) as {
        chats: { id: string; running: boolean }[]
      }
      expect(list.chats.find((chat) => chat.id === 'chat1')?.running).toBe(true)
    })

    emit({ type: 'approval-settled', sessionId: 'agent-1', toolCallId: 't1' })
    await vi.waitFor(() => expect(received).toHaveLength(4))
    const after = (await (await get('/rc/chats/chat1', token)).json()) as { pending: unknown[] }
    expect(after.pending).toHaveLength(0)
    ws.close()
  })

  it('中转走专用的本机端口：局域网端口的回环地址被别的程序占了也照常', async () => {
    await server.stop()
    await server.start(0, '0.0.0.0')
    const lanPort = server.port!
    const relayPort = server.relayPort!
    expect(relayPort).not.toBe(lanPort)

    // 别的程序单独绑 127.0.0.1:<局域网端口>。Windows 上绑得上，而且回环流量归它；
    // 别的系统直接报占用，这一段就不用演了
    const { createServer } = await import('node:http')
    const squatter = createServer((_req, res) => res.writeHead(426).end('Upgrade Required'))
    const squatting = await new Promise<boolean>((resolve) => {
      squatter.once('error', () => resolve(false))
      squatter.listen(lanPort, '127.0.0.1', () => resolve(true))
    })
    try {
      if (squatting) {
        expect((await fetch(`http://127.0.0.1:${lanPort}/rc/info`)).status).toBe(426)
      }
      // 中转转发用的那个端口不受影响
      expect((await fetch(`http://127.0.0.1:${relayPort}/rc/info`)).status).toBe(200)
    } finally {
      if (squatting) await new Promise<void>((resolve) => squatter.close(() => resolve()))
    }
  })

  it('停掉服务后两个端口都不再听', async () => {
    const relayPort = server.relayPort!
    await server.stop()
    expect(server.port).toBeNull()
    expect(server.relayPort).toBeNull()
    await expect(fetch(`http://127.0.0.1:${relayPort}/rc/info`)).rejects.toThrow()
  })

  it('断线那会儿冒出来的审批：手机重新连上就补发', async () => {
    const token = await pair('read')
    emit({
      type: 'approval',
      sessionId: 'agent-1',
      toolCallId: 't9',
      toolName: 'write_file',
      risk: 'write',
      allowAlways: false
    })
    await vi.waitFor(async () => {
      const chat = (await (await get('/rc/chats/chat1', token)).json()) as { pending: unknown[] }
      expect(chat.pending).toHaveLength(1)
    })

    const ws = new WebSocket(`ws://127.0.0.1:${server.port}/rc/events`)
    const received: Array<Record<string, unknown>> = []
    ws.on('message', (raw) => received.push(JSON.parse(String(raw))))
    await new Promise<void>((resolve) => ws.on('open', () => resolve()))
    ws.send(JSON.stringify({ type: 'auth', token }))
    await vi.waitFor(() => expect(received).toHaveLength(2))
    expect(received[0]).toMatchObject({ type: 'ready' })
    expect(received[1]).toMatchObject({ type: 'approval', chatId: 'chat1', toolCallId: 't9' })
    ws.close()
  })

  it('推送连接没回音就掐掉；有回音的留着', async () => {
    const token = await pair('read')
    const connect = async (autoPong: boolean): Promise<WebSocket> => {
      const ws = new WebSocket(`ws://127.0.0.1:${server.port}/rc/events`, { autoPong })
      await new Promise<void>((resolve) => ws.on('open', () => resolve()))
      const ready = new Promise<void>((resolve) => ws.once('message', () => resolve()))
      ws.send(JSON.stringify({ type: 'auth', token }))
      await ready
      return ws
    }
    const alive = await connect(true)
    const silent = await connect(false)
    const code = await new Promise<number>((resolve) => silent.on('close', resolve))
    expect(code).toBe(1006)
    // 再过两拍，有回音的那条还在
    await new Promise((resolve) => setTimeout(resolve, 200))
    expect(alive.readyState).toBe(WebSocket.OPEN)
    alive.close()
  })

  it('推送连接发来超长的帧：只断开这一条，服务照常', async () => {
    const send = async (authed: boolean): Promise<number> => {
      const ws = new WebSocket(`ws://127.0.0.1:${server.port}/rc/events`)
      await new Promise<void>((resolve) => ws.on('open', () => resolve()))
      if (authed) {
        const ready = new Promise<void>((resolve) => ws.once('message', () => resolve()))
        ws.send(JSON.stringify({ type: 'auth', token: await pair('read') }))
        await ready
      }
      const closed = new Promise<number>((resolve) => ws.on('close', (code) => resolve(code)))
      ws.send('x'.repeat(100 * 1024))
      return closed
    }
    // 没认证的谁都能发，认证过的也一样
    expect(await send(false)).toBe(1009)
    expect(await send(true)).toBe(1009)
    expect((await fetch(`http://127.0.0.1:${server.port}/rc/info`)).status).toBe(200)
  })

  it('推送认证失败就断开', async () => {
    const ws = new WebSocket(`ws://127.0.0.1:${server.port}/rc/events`)
    await new Promise<void>((resolve) => ws.on('open', () => resolve()))
    const closed = new Promise<number>((resolve) => ws.on('close', (code) => resolve(code)))
    ws.send(JSON.stringify({ type: 'auth', token: 'nope' }))
    expect(await closed).toBe(4003)
  })

  it('有插话的回复带上时间线：正文、工具、插话按顺序，补出来的说明不算', async () => {
    const token = await pair('read')
    const detail = (await (await get('/rc/chats/chat1', token)).json()) as {
      messages: { id: string; timeline?: unknown }[]
    }
    expect(detail.messages.find((m) => m.id === 'a1')?.timeline).toBeUndefined()
    expect(detail.messages.find((m) => m.id === 'a2')?.timeline).toEqual([
      { kind: 'text', text: '先查' },
      { kind: 'tool', name: 'read_file' },
      { kind: 'steer', text: '别改 UI' },
      { kind: 'text', text: '后改' }
    ])
  })

  it('置顶的排前面；工具产出的图只给编号，按编号要回缩好的图', async () => {
    const token = await pair('read')
    const chats = (await (await get('/rc/chats', token)).json()) as { chats: { id: string }[] }
    expect(chats.chats.map((chat) => chat.id)).toEqual(['pinned', 'chat1'])

    const detail = (await (await get('/rc/chats/chat1', token)).json()) as {
      messages: { media?: { id: string }[] }[]
    }
    const media = detail.messages[1].media!
    expect(media.map((item) => item.id)).toEqual(['1.0', '1.1'])
    expect(JSON.stringify(detail)).not.toContain('C:/shots')

    const thumb = await get('/rc/chats/chat1/media/1.1', token)
    expect(thumb.headers.get('content-type')).toContain('image/jpeg')
    expect(await thumb.text()).toBe('jpeg:C:/shots/b.png:360')
    expect(await (await get('/rc/chats/chat1/media/1.0?size=full', token)).text()).toBe(
      'jpeg:C:/shots/a.png:1280'
    )
    expect((await get('/rc/chats/chat1/media/1.9', token)).status).toBe(404)
    expect((await get('/rc/chats/chat1/media/..%2F..', token)).status).toBe(404)
  })

  it('回复正文里写到的本机图片也给编号；文件不在的不给，编号不挪', async () => {
    const token = await pair('read')
    const shot = join(dir, 'out', '冰淇淋截图.png')
    writeFileSync(shot, 'png')
    const chatFile = join(dir, 'chat-history', 'sessions', 'chat1.json')
    const chat = JSON.parse(readFileSync(chatFile, 'utf8'))
    chat.messages[1].content = [
      {
        type: 'text',
        text: `存到 \`C:/shots/a.png\` 了，没存的 \`D:/missing/x.png\`\n\n![冰淇淋](${shot})`
      }
    ]
    writeFileSync(chatFile, JSON.stringify(chat))

    const detail = (await (await get('/rc/chats/chat1', token)).json()) as {
      messages: { media?: { id: string }[] }[]
    }
    // 1.0、1.1 是工具产出的；正文里 C:/shots/a.png 重复不算，D: 那张不存在跳过，截图是 1.3
    expect(detail.messages[1].media!.map((item) => item.id)).toEqual(['1.0', '1.1', '1.3'])
    expect(await (await get('/rc/chats/chat1/media/1.3', token)).text()).toBe(`jpeg:${shot}:360`)
  })

  it('选项和设置经渲染层查；改设置、管理对话要可操作权限，参数不对直接 400', async () => {
    sendCommand.mockImplementation(async (command: RemoteCommand) =>
      command.type === 'options' ? { ok: true, data: { models: [] } } : { ok: true }
    )
    const reader = await pair('read')
    expect(await (await get('/rc/options', reader)).json()).toEqual({ models: [] })
    expect((await post('/rc/chats/chat1/settings', reader, { approvalMode: 'ask' })).status).toBe(
      403
    )

    const token = await pair('operate')
    expect(
      (await post('/rc/chats/chat1/settings', token, { approvalMode: 'whatever' })).status
    ).toBe(400)
    expect(
      (
        await post('/rc/chats/chat1/settings', token, {
          model: { providerId: 'p', modelId: 'm' },
          thinkingLevel: 'high'
        })
      ).status
    ).toBe(200)
    expect(sendCommand).toHaveBeenLastCalledWith({
      type: 'setSettings',
      chatId: 'chat1',
      settings: { model: { providerId: 'p', modelId: 'm' }, thinkingLevel: 'high' }
    })

    await post('/rc/chats/chat1/rename', token, { title: ' 新名字 ' })
    expect(sendCommand).toHaveBeenLastCalledWith({
      type: 'rename',
      chatId: 'chat1',
      title: '新名字'
    })
    await post('/rc/chats/chat1/pin', token, { pinned: false })
    expect(sendCommand).toHaveBeenLastCalledWith({ type: 'pin', chatId: 'chat1', pinned: false })
    await post('/rc/chats/chat1/archive', token, {})
    expect(sendCommand).toHaveBeenLastCalledWith({
      type: 'archive',
      chatId: 'chat1',
      archived: true
    })
    await post('/rc/chats/chat1/delete', token, {})
    expect(sendCommand).toHaveBeenLastCalledWith({ type: 'delete', chatId: 'chat1' })

    await post('/rc/chats', token, {
      text: 'hi',
      settings: { approvalMode: 'auto-edit' },
      project: { name: 'Pixel Runner', path: 'D:/games/pixel' }
    })
    expect(sendCommand).toHaveBeenLastCalledWith(
      expect.objectContaining({
        type: 'new',
        text: 'hi',
        settings: { approvalMode: 'auto-edit' },
        project: { name: 'Pixel Runner', path: 'D:/games/pixel' }
      })
    )
  })

  it('用户发的图和文件：图按编号要回，文件只给名字和种类', async () => {
    const token = await pair('read')
    const detail = (await (await get('/rc/chats/chat1', token)).json()) as {
      messages: { id: string; media?: unknown; files?: unknown }[]
    }
    const user = detail.messages.find((m) => m.id === 'u2')!
    expect(user.media).toEqual([{ id: '3.u0', kind: 'image' }])
    expect(user.files).toEqual([
      { name: '数值表.xlsx', kind: 'excel' },
      { name: 'clip.mp4', kind: 'video' }
    ])
    expect(JSON.stringify(detail)).not.toContain('base64')
    expect(await (await get('/rc/chats/chat1/media/3.u0', token)).text()).toBe(
      'jpeg:data:image/png;base64,QUJD:360'
    )
    expect((await get('/rc/chats/chat1/media/3.u1', token)).status).toBe(404)
  })

  it('附件分片传上来，发消息时按编号换成本机文件；编号不对、只读设备都不收', async () => {
    const reader = await pair('read')
    expect((await post('/rc/uploads', reader, { name: 'a.txt', size: 3 })).status).toBe(403)

    const token = await pair('operate')
    expect(
      (await post('/rc/uploads', token, { name: 'big.zip', size: 51 * 1024 * 1024 })).status
    ).toBe(413)
    const begun = await post('/rc/uploads', token, {
      name: '笔记.txt',
      size: 300_000,
      mime: 'text/plain'
    })
    const { id } = (await begun.json()) as { id: string }

    // 一片 300KB，base64 后超过普通请求的 64KB 上限，分片路由单独放宽
    const data = Buffer.alloc(300_000, 97).toString('base64')
    expect((await post(`/rc/uploads/${id}/chunk`, token, { index: 0, data })).status).toBe(200)
    expect((await post('/rc/chats/chat1/send', token, { text: 'x'.repeat(70_000) })).status).toBe(
      413
    )
    const finished = await post(`/rc/uploads/${id}/finish`, token, {})
    expect(await finished.json()).toEqual({ ok: true, id, name: '笔记.txt', size: 300_000 })

    expect((await post('/rc/chats/chat1/send', token, { text: '', files: [id] })).status).toBe(200)
    expect(sendCommand).toHaveBeenLastCalledWith({
      type: 'send',
      chatId: 'chat1',
      text: '',
      attachments: [
        {
          path: join(dir, 'remote-uploads', id, '笔记.txt'),
          name: '笔记.txt',
          mime: 'text/plain',
          size: 300_000
        }
      ]
    })
    expect(
      (await post('/rc/chats/chat1/send', token, { text: 'hi', files: ['nope'] })).status
    ).toBe(400)
    expect((await post('/rc/chats/chat1/send', token, { text: '', files: [] })).status).toBe(400)

    const created = await post('/rc/chats', token, { text: '', files: [id] })
    expect(created.status).toBe(200)
    expect(sendCommand).toHaveBeenLastCalledWith(
      expect.objectContaining({
        type: 'new',
        text: '',
        attachments: [expect.objectContaining({ name: '笔记.txt' })]
      })
    )
  })

  it('工具产出的音乐、模型给编号和大小，按片下载；文件不在了的不给', async () => {
    const token = await pair('read')
    const detail = (await (await get('/rc/chats/chat1', token)).json()) as {
      messages: { id: string; outputs?: unknown }[]
    }
    expect(detail.messages.find((m) => m.id === 'a3')?.outputs).toEqual([
      { id: '4.o0', kind: 'audio', name: 'dawn-a.mp3', size: 600 * 1024 },
      { id: '4.o1', kind: 'audio', name: 'dawn-b.mp3', size: 10 },
      { id: '4.o2', kind: 'model', name: 'chest.glb', size: 20 }
    ])
    expect(JSON.stringify(detail)).not.toContain(join(dir, 'out'))

    const first = Buffer.from(
      await (await get('/rc/chats/chat1/outputs/4.o0', token)).arrayBuffer()
    )
    expect(first.length).toBe(512 * 1024)
    const second = await get('/rc/chats/chat1/outputs/4.o0?part=1', token)
    expect(Buffer.from(await second.arrayBuffer()).length).toBe(88 * 1024)
    expect((await get('/rc/chats/chat1/outputs/4.o0?part=2', token)).status).toBe(404)
    expect((await get('/rc/chats/chat1/outputs/4.o3', token)).status).toBe(404)
    expect((await get('/rc/chats/chat1/outputs/1.0', token)).status).toBe(404)
  })

  it('经中转的免费档：大图和传文件要订阅，/rc/info 少这两项并给升级地址；订阅档和局域网不受影响', async () => {
    const free = { 'x-rebox-route': 'relay', 'x-rebox-tier': 'free' }
    const token = await pair('operate')
    const auth = { Authorization: `Bearer ${token}` }

    const info = (await (await fetch(`${base}/rc/info`, { headers: free })).json()) as {
      features: string[]
      tier?: string
      upgradeUrl?: string
    }
    expect(info.features).not.toContain('mediaFull')
    expect(info.features).not.toContain('upload')
    expect(info.features).toContain('media')
    expect(info).toMatchObject({ tier: 'free', upgradeUrl: 'https://plan.example/' })

    expect(
      (await fetch(`${base}/rc/chats/chat1/media/1.0?size=full`, { headers: { ...auth, ...free } }))
        .status
    ).toBe(402)
    expect(
      (await fetch(`${base}/rc/chats/chat1/media/1.0`, { headers: { ...auth, ...free } })).status
    ).toBe(200)
    const upload = await fetch(`${base}/rc/uploads`, {
      method: 'POST',
      headers: { ...auth, ...free, 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'a.png', size: 3, mime: 'image/png' })
    })
    expect(upload.status).toBe(402)
    expect(info.features).not.toContain('outputs')
    expect(
      (await fetch(`${base}/rc/chats/chat1/outputs/4.o0`, { headers: { ...auth, ...free } })).status
    ).toBe(402)

    const paid = { 'x-rebox-route': 'relay', 'x-rebox-tier': 'plan' }
    expect(
      (await fetch(`${base}/rc/chats/chat1/media/1.0?size=full`, { headers: { ...auth, ...paid } }))
        .status
    ).toBe(200)
    const lan = (await (await fetch(`${base}/rc/info`)).json()) as {
      features: string[]
      tier?: string
    }
    expect(lan.features).toContain('mediaFull')
    expect(lan.tier).toBeUndefined()
  })

  it('压缩上下文经渲染层办，回压完的用量；没成就 409 带原因；只读设备不能压', async () => {
    const reader = await pair('read')
    expect((await post('/rc/chats/chat1/compact', reader, {})).status).toBe(403)
    const token = await pair('operate')
    sendCommand.mockResolvedValueOnce({
      ok: true,
      data: { tokensAfter: 3, contextWindow: 10 }
    } as never)
    const done = await post('/rc/chats/chat1/compact', token, {})
    expect(await done.json()).toEqual({ tokensAfter: 3, contextWindow: 10 })
    expect(sendCommand).toHaveBeenLastCalledWith({ type: 'compact', chatId: 'chat1' })
    sendCommand.mockResolvedValueOnce({ ok: false, error: 'too-short' } as never)
    const refused = await post('/rc/chats/chat1/compact', token, {})
    expect(refused.status).toBe(409)
    expect(await refused.json()).toMatchObject({ error: 'too-short' })
  })

  it('原图按片下：工具产出的读本机文件，用户发的从 data URL 解；经中转免费档要订阅', async () => {
    const token = await pair('read')
    writeFileSync(join(dir, 'out', 'big.png'), Buffer.alloc(600 * 1024, 7))
    const chatFile = join(dir, 'chat-history', 'sessions', 'chat1.json')
    const chat = JSON.parse(readFileSync(chatFile, 'utf8'))
    chat.messages[1].agentProcess[1].data.result.image_paths[0] = join(dir, 'out', 'big.png')
    writeFileSync(chatFile, JSON.stringify(chat))

    const first = await get('/rc/chats/chat1/media/1.0/original', token)
    expect(first.headers.get('content-type')).toContain('application/octet-stream')
    expect(Buffer.from(await first.arrayBuffer()).length).toBe(512 * 1024)
    const second = await get('/rc/chats/chat1/media/1.0/original?part=1', token)
    expect(Buffer.from(await second.arrayBuffer()).length).toBe(88 * 1024)
    expect((await get('/rc/chats/chat1/media/1.0/original?part=2', token)).status).toBe(404)

    const sent = await get('/rc/chats/chat1/media/3.u0/original', token)
    expect(Buffer.from(await sent.arrayBuffer()).toString()).toBe('ABC')

    const free = {
      'x-rebox-route': 'relay',
      'x-rebox-tier': 'free',
      Authorization: `Bearer ${token}`
    }
    expect(
      (await fetch(`${base}/rc/chats/chat1/media/1.0/original`, { headers: free })).status
    ).toBe(402)
  })

  it('跑到一半重连：读对话给这一轮到目前为止的内容和序号，盘上跑到一半的那条不给', async () => {
    const token = await pair('read')
    const chatFile = join(dir, 'chat-history', 'sessions', 'chat1.json')
    const chat = JSON.parse(readFileSync(chatFile, 'utf8'))
    chat.messages.push({ id: 'a9', role: 'assistant', content: '写到一', status: 'typing' })
    writeFileSync(chatFile, JSON.stringify(chat))

    emit({ type: 'started', sessionId: 'agent-1' })
    emit({ type: 'text', sessionId: 'agent-1', text: '写到' })
    emit({ type: 'tool', sessionId: 'agent-1', toolName: 'read_file' })
    emit({ type: 'text', sessionId: 'agent-1', text: '一半' })
    await new Promise((resolve) => setTimeout(resolve, 50))

    const detail = (await (await get('/rc/chats/chat1', token)).json()) as {
      messages: { id: string }[]
      live?: unknown
    }
    expect(detail.live).toEqual({
      seq: 4,
      parts: [
        { kind: 'text', text: '写到' },
        { kind: 'tool', name: 'read_file' },
        { kind: 'text', text: '一半' }
      ],
      toolsRunning: 1
    })
    expect(detail.messages.map((m) => m.id)).not.toContain('a9')

    emit({ type: 'released', sessionId: 'agent-1' })
    await new Promise((resolve) => setTimeout(resolve, 50))
    const after = (await (await get('/rc/chats/chat1', token)).json()) as {
      messages: { id: string }[]
      live?: unknown
    }
    expect(after.live).toBeUndefined()
    expect(after.messages.map((m) => m.id)).toContain('a9')
  })

  it('这一轮里的工具带目标和清单；工具跑完了就不再算在跑', async () => {
    const token = await pair('read')
    const plan = [
      { content: '搭场景', status: 'completed' as const },
      { content: '写主角', status: 'in_progress' as const }
    ]
    emit({ type: 'started', sessionId: 'agent-1' })
    emit({ type: 'tool', sessionId: 'agent-1', toolName: 'update_plan' })
    emit({ type: 'tool-done', sessionId: 'agent-1', toolName: 'update_plan', plan })
    emit({
      type: 'tool',
      sessionId: 'agent-1',
      toolName: 'edit_local_file',
      target: 'scripts/player.gd'
    })
    await new Promise((resolve) => setTimeout(resolve, 50))

    const running = (await (await get('/rc/chats/chat1', token)).json()) as { live?: unknown }
    expect(running.live).toEqual({
      seq: 4,
      parts: [
        { kind: 'tool', name: 'update_plan' },
        { kind: 'tool', name: 'edit_local_file', target: 'scripts/player.gd' }
      ],
      toolsRunning: 1,
      plan
    })

    emit({ type: 'tool-done', sessionId: 'agent-1', toolName: 'edit_local_file' })
    await new Promise((resolve) => setTimeout(resolve, 50))
    const idle = (await (await get('/rc/chats/chat1', token)).json()) as {
      live?: { toolsRunning: number }
    }
    expect(idle.live?.toolsRunning).toBe(0)
  })

  it('参考板的提问手机答不了，按下去也不会传给那一轮', async () => {
    const token = await pair('operate')
    const questions = [
      {
        header: '参考',
        question: '选方向',
        multiSelect: true,
        options: [],
        referenceBoard: { title: '选方向', items: [] }
      }
    ]
    emit({ type: 'question', sessionId: 'agent-1', toolCallId: 'board', questions })
    await vi.waitFor(async () => {
      const chat = (await (await get('/rc/chats/chat1', token)).json()) as { pending: unknown[] }
      expect(chat.pending).toHaveLength(1)
    })
    sendCommand.mockClear()
    for (const action of ['accept', 'decline']) {
      const body = { toolCallId: 'board', action, answers: [''] }
      expect((await post('/rc/chats/chat1/question', token, body)).status).toBe(409)
    }
    expect(sendCommand).not.toHaveBeenCalled()
  })

  it('提问：倒计时的时刻推给手机，有人开始答就撤掉；答完把每一问的结果推过去并留在这一轮里', async () => {
    const token = await pair('operate')
    const ws = new WebSocket(`ws://127.0.0.1:${server.port}/rc/events`)
    const received: Record<string, unknown>[] = []
    ws.on('message', (raw) => received.push(JSON.parse(String(raw))))
    await new Promise((resolve) => ws.once('open', resolve))
    ws.send(JSON.stringify({ type: 'auth', token }))
    await vi.waitFor(() => expect(received).toHaveLength(1))

    const questions = [
      { header: '题材', question: '先定题材', multiSelect: false, options: [] },
      { header: '画风', question: '再定画风', multiSelect: false, options: [] }
    ]
    emit({ type: 'started', sessionId: 'agent-1' })
    emit({ type: 'question', sessionId: 'agent-1', toolCallId: 'q1', questions, autoAnswerAt: 99 })
    await vi.waitFor(() => expect(received).toHaveLength(3))
    expect(received[2]).toMatchObject({
      type: 'question',
      chatId: 'chat1',
      autoAnswerAt: 99,
      now: expect.any(Number)
    })
    const fresh = (await (await get('/rc/chats/chat1', token)).json()) as {
      pending: { now?: number }[]
    }
    expect(fresh.pending[0].now).toEqual(expect.any(Number))

    const held = await post('/rc/chats/chat1/question', token, { toolCallId: 'q1', action: 'hold' })
    expect(held.status).toBe(200)
    expect(sendCommand).toHaveBeenLastCalledWith({
      type: 'question',
      chatId: 'chat1',
      toolCallId: 'q1',
      action: 'hold'
    })
    emit({ type: 'question-held', sessionId: 'agent-1', toolCallId: 'q1' })
    await vi.waitFor(() => expect(received).toHaveLength(4))
    const waiting = (await (await get('/rc/chats/chat1', token)).json()) as {
      pending: { autoAnswerAt?: number }[]
    }
    expect(waiting.pending).toHaveLength(1)
    expect(waiting.pending[0].autoAnswerAt).toBeUndefined()

    emit({
      type: 'question-settled',
      sessionId: 'agent-1',
      toolCallId: 'q1',
      action: 'accept',
      answers: ['修仙', '\u0000delegate'],
      auto: true
    })
    await vi.waitFor(() => expect(received).toHaveLength(5))
    const answered = [
      { header: '题材', text: '修仙' },
      { header: '画风', text: '' }
    ]
    expect(received[4]).toMatchObject({ type: 'question-settled', auto: true, answered })
    expect(received[4].answers).toBeUndefined()

    const after = (await (await get('/rc/chats/chat1', token)).json()) as {
      pending: unknown[]
      live?: { parts: unknown[] }
    }
    expect(after.pending).toHaveLength(0)
    expect(after.live?.parts).toEqual([{ kind: 'answer', answers: answered, auto: true }])
    ws.close()
  })

  it('团队：按对话找到内核 session 读出精简的一份，报告按编号单独要；没开过团队 404', async () => {
    const token = await pair('read')
    const team = (await (await get('/rc/chats/chat1/team', token)).json()) as {
      objective: string
      members: { name: string; status: string }[]
      jobs: { id: string; title: string; hasReport: boolean }[]
    }
    expect(team.objective).toBe('做个小游戏')
    expect(team.members).toEqual([{ name: 'Mo', role: '美术', status: 'delivered' }])
    expect(team.jobs[0]).toMatchObject({ id: 'j1', title: '主角', hasReport: true })
    expect(await (await get('/rc/chats/chat1/team/jobs/j1', token)).json()).toEqual({
      report: '# 主角\n好了'
    })
    expect((await get('/rc/chats/chat1/team/jobs/nope', token)).status).toBe(404)
    expect((await get('/rc/chats/pinned/team', token)).status).toBe(404)
  })

  it('目标和文件改动：目标按对话认回内核 session；回复带改动列表，按编号要差异', async () => {
    const token = await pair('read')
    expect(await (await get('/rc/chats/chat1/goal', token)).json()).toEqual({
      objective: '做完第三关',
      settled: false
    })
    expect((await get('/rc/chats/pinned/goal', token)).status).toBe(404)

    const detail = (await (await get('/rc/chats/chat1', token)).json()) as {
      messages: { id: string; changes?: unknown }[]
    }
    expect(detail.messages.find((m) => m.id === 'a3')?.changes).toEqual([
      { id: '4.c0', path: 'D:/game/player.gd', created: false, added: 1, removed: 1 }
    ])
    const diff = (await (await get('/rc/chats/chat1/changes/4.c0', token)).json()) as {
      lines: { kind: string; text?: string }[]
    }
    expect(diff.lines).toEqual([
      { kind: 'same', text: 'a', oldLine: 1, newLine: 1 },
      { kind: 'remove', text: 'b', oldLine: 2 },
      { kind: 'add', text: 'B', newLine: 2 }
    ])
    expect((await get('/rc/chats/chat1/changes/4.c9', token)).status).toBe(404)
  })
})
