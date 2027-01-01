/**
 * @vitest-environment node
 *
 * 默认环境是 happy-dom（浏览器语义），它的 fetch 会强制 CORS，
 * 把发往 127.0.0.1 的请求当跨域拦掉。这是主进程代码（HTTP server 与真实 fetch），
 * 必须跑在 node 环境。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'

import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'

/** 已连接工程表。目标绑定那几条用例靠改它来摆布现场 */
const projects: Array<{ connectionId: string; projectPath: string; isConnected: boolean }> = []

vi.mock('../../../services/project/projectManager', () => ({
  projectManager: {
    getProject: (id: string) => projects.find((p) => p.connectionId === id),
    getAllProjects: () => projects,
    getInteractiveProjects: () => projects.filter((p) => p.isConnected)
  }
}))

import { editorScreenshotAllowed } from '../../core/editorScreenshotScope'
import { getTargetConnectionId, retargetToProject } from '../../core/projectTargetContext'
import { getMetaTeamSeat } from '../../core/team/teamSeatContext'
import { defineTool, type ToolRisk, type UnrealAgentTool } from '../../tools/defineTool'
import { CLIENT_LINK_HEADER, openClientLink, updateClientLink } from './clientLinks'
import { CLI_CONTRACT_VERSION } from './externalTarget'
import {
  McpServerHost,
  selectExposedTools,
  type McpSessionRequest,
  type McpSessionSetup
} from './McpServerHost'

function fakeTool(
  name: string,
  namespace: string,
  risk: ToolRisk,
  run: () => Promise<string> = async () => `${name} ok`,
  details?: unknown
): UnrealAgentTool<never> {
  return defineTool({
    name,
    namespace,
    risk,
    description: `测试工具 ${name}`,
    input: z.object({ value: z.string().optional() }),
    execute: async () => ({ text: await run(), ...(details ? { details } : {}) })
  }) as unknown as UnrealAgentTool<never>
}

const TOOLS: UnrealAgentTool<never>[] = [
  // 带 details：公共结果（structuredContent）那几条用例靠它
  fakeTool('editor_scene_tree', 'godot.editor', 'safe', undefined, {
    scene: 'res://main.tscn',
    tree: { path: '.', name: 'Main', type: 'Node2D' }
  }),
  fakeTool('editor_stop', 'godot.editor', 'destructive'),
  fakeTool('inspect_audio', 'godot.asset', 'safe'),
  fakeTool('gen_sprite', 'godot.asset', 'mutating'),
  fakeTool('task', 'core', 'safe'),
  fakeTool('mcp_other_thing', 'mcp.other', 'destructive'),
  fakeTool('run_shell_command', 'local.shell', 'destructive'),
  fakeTool('write_local_file', 'local', 'destructive'),
  fakeTool('read_local_file', 'local', 'safe'),
  fakeTool('boom', 'godot', 'safe', async () => {
    throw new Error('工具内部炸了')
  }),
  // 报出自己看到的目标连接和团队通行证。绑定到底生没生效，只有工具自己说了算
  fakeTool(
    'godot_check',
    'godot',
    'safe',
    async () => `目标=${getTargetConnectionId()} 通行证=${getMetaTeamSeat()}`
  )
]

describe('selectExposedTools', () => {
  // 把「删资产」「跑任意 Python」直接开给外部客户端不该是默认行为
  it('默认只暴露只读工具', () => {
    const names = selectExposedTools(TOOLS, {}).map((t) => t.name)
    expect(names).toContain('editor_scene_tree')
    expect(names).toContain('inspect_audio')
    expect(names).not.toContain('editor_stop')
    expect(names).not.toContain('gen_sprite')
  })

  it('includeMutating 才放开写操作', () => {
    const names = selectExposedTools(TOOLS, { includeMutating: true }).map((t) => t.name)
    expect(names).toContain('gen_sprite')
    expect(names).toContain('editor_stop')
  })

  /**
   * 外部客户端拿到的就是盒子助手手上那一套：本地文件、shell、转发来的第三方 MCP 工具、
   * task 都在。两边工具一致，在 Codex 里和在盒子里做同一件事才能拿来对比。
   * 审批交给客户端，按工具注解拦（见下面「工具注解」那组）。
   */
  it('开了写操作就全都给，不再按命名空间砍', () => {
    const names = selectExposedTools(TOOLS, { includeMutating: true }).map((t) => t.name)
    expect(names).toEqual(TOOLS.map((t) => t.name))
  })

  it('只读档只留只读工具 —— 本地文件里也只留读的那几个', () => {
    const names = selectExposedTools(TOOLS, {}).map((t) => t.name)
    expect(names).toContain('read_local_file')
    expect(names).not.toContain('write_local_file')
    expect(names).not.toContain('run_shell_command')
    expect(names).not.toContain('mcp_other_thing')
  })

  // 浏览器那几个声明 safe，但动的是用户真实的登录态，只读档不算它
  it('要求逐次审批的工具不进只读档', () => {
    const browser = defineTool({
      name: 'browser_interact',
      namespace: 'browser',
      risk: 'safe',
      requiresExplicitApproval: true,
      description: '测试',
      input: z.object({}),
      execute: async () => ({ text: 'ok' })
    }) as unknown as UnrealAgentTool<never>
    expect(selectExposedTools([browser], {})).toEqual([])
    expect(selectExposedTools([browser], { includeMutating: true })).toEqual([browser])
  })

  it('命名空间白名单能进一步收窄', () => {
    const names = selectExposedTools(TOOLS, { namespaces: ['godot.asset'] }).map((t) => t.name)
    expect(names).toEqual(['inspect_audio'])
  })
})

/**
 * fetch 规范里的「禁用端口」，undici 照着实现了。
 *
 * 服务端用 `port: 0` 让系统随手给一个端口，偶尔会分到 6000、10080 这类，
 * 而客户端一 fetch 就抛 `bad port`，和被测代码毫无关系。
 * 这类偶发红灯不修的话，最后是整条门禁没人信。
 *
 * 完整清单见 https://fetch.spec.whatwg.org/#port-blocking，
 * 这里只列可能落在动态端口区间里的那几个。
 */
const FETCH_BLOCKED_PORTS = new Set([6000, 6566, 6665, 6666, 6667, 6668, 6669, 6679, 6697, 10080])

/** 起服务；系统随机分到 fetch 禁用端口就停了重开，端口是调用方指定的就照办 */
async function startFetchable(
  host: McpServerHost,
  ...args: Parameters<McpServerHost['start']>
): ReturnType<McpServerHost['start']> {
  for (let attempt = 0; ; attempt++) {
    const status = await host.start(...args)
    const port = status.url ? Number(new URL(status.url).port) : 0
    // 10 次都摇到禁用端口是不可能事件，真发生了就让它红，别无限转
    if (args[1]?.port || !FETCH_BLOCKED_PORTS.has(port) || attempt >= 10) return status
    await host.stop()
  }
}

describe('McpServerHost 端到端', () => {
  const hosts: McpServerHost[] = []
  const clients: Client[] = []

  afterEach(async () => {
    await Promise.all(clients.splice(0).map((c) => c.close().catch(() => undefined)))
    await Promise.all(hosts.splice(0).map((h) => h.stop()))
  })

  async function startHost(
    options: Parameters<McpServerHost['start']>[1] = {}
  ): Promise<{ host: McpServerHost; url: string; token: string }> {
    const host = new McpServerHost()
    hosts.push(host)
    const status = await startFetchable(host, TOOLS, options)
    expect(status.error).toBeUndefined()
    expect(status.running).toBe(true)
    return { host, url: status.url!, token: status.token! }
  }

  async function connect(url: string, token?: string): Promise<Client> {
    const client = new Client({ name: 'test', version: '1.0.0' }, { capabilities: {} })
    clients.push(client)
    await client.connect(
      new StreamableHTTPClientTransport(new URL(url), {
        ...(token ? { requestInit: { headers: { Authorization: `Bearer ${token}` } } } : {})
      })
    )
    return client
  }

  it('只绑 127.0.0.1 —— 绑 0.0.0.0 等于把引擎开放给局域网', async () => {
    const { url } = await startHost()
    expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/$/)
  }, 30_000)

  it('外部客户端能列出被暴露的工具', async () => {
    const { url, token } = await startHost()
    const client = await connect(url, token)

    const listed = await client.listTools()
    expect(listed.tools.map((t) => t.name).sort()).toEqual([
      'boom',
      'editor_scene_tree',
      'godot_check',
      'inspect_audio',
      'read_local_file',
      'task'
    ])
  }, 30_000)

  it('工具的 JSON Schema 原样透出，不经 Zod 往返', async () => {
    const { url, token } = await startHost()
    const client = await connect(url, token)

    const listed = await client.listTools()
    const tool = listed.tools.find((t) => t.name === 'editor_scene_tree')!
    expect(tool.inputSchema.type).toBe('object')
    expect(Object.keys(tool.inputSchema.properties ?? {})).toEqual(['value'])
  }, 30_000)

  it('外部客户端能真的调通工具', async () => {
    const { url, token } = await startHost()
    const client = await connect(url, token)

    const result = await client.callTool({ name: 'editor_scene_tree', arguments: {} })
    expect(result.content).toEqual([{ type: 'text', text: 'editor_scene_tree ok' }])
  }, 30_000)

  // 我们的工具用抛异常表示失败，MCP 协议用 isError —— 这里要翻译
  it('工具抛异常时转成 MCP 的 isError，而不是让请求整个失败', async () => {
    const { url, token } = await startHost()
    const client = await connect(url, token)

    const result = await client.callTool({ name: 'boom', arguments: {} })
    expect(result.isError).toBe(true)
    expect(JSON.stringify(result.content)).toContain('工具内部炸了')
  }, 30_000)

  it('调用未暴露的工具被拒 —— 不能绕过白名单', async () => {
    const { url, token } = await startHost()
    const client = await connect(url, token)

    const result = await client.callTool({ name: 'editor_stop', arguments: {} })
    expect(result.isError).toBe(true)
    expect(JSON.stringify(result.content)).toContain('不存在或未暴露')
  }, 30_000)

  it('没有 token 连不上', async () => {
    const { url } = await startHost()
    await expect(connect(url)).rejects.toThrow()
  }, 30_000)

  it('token 不对连不上', async () => {
    const { url } = await startHost()
    await expect(connect(url, 'wrong-token')).rejects.toThrow()
  }, 30_000)

  it('每次启动的 token 都不同', async () => {
    const a = await startHost()
    const b = await startHost()
    expect(a.token).not.toBe(b.token)
    expect(a.token.length).toBeGreaterThanOrEqual(32)
  }, 30_000)

  /**
   * 宿主层传持久化的那把 token 进来。
   *
   * 外部客户端的 MCP 配置写在它们自己的磁盘上，是长期配置 ——
   * 凭据每次重启都变的话，那份配置隔天就废了。
   */
  it('传了 token 就用传进来的那把，并且真的能用它连上', async () => {
    const fixed = 'fixed-token-for-test-0123456789abcdef'
    const { url, token } = await startHost({ token: fixed })
    expect(token).toBe(fixed)

    const client = await connect(url, fixed)
    expect((await client.listTools()).tools.length).toBeGreaterThan(0)
  }, 30_000)

  /**
   * 端口固定之后 EADDRINUSE 从「几乎不可能」变成「常见」。
   * 原样把 Node 的错误抛给界面，用户不知道该干什么。
   */
  it('端口被占用时给出能照做的说明，而不是原始的 EADDRINUSE', async () => {
    const first = new McpServerHost()
    hosts.push(first)
    const taken = await first.start(TOOLS, {})
    const port = Number(new URL(taken.url!).port)

    const second = new McpServerHost()
    hosts.push(second)
    const status = await second.start(TOOLS, { port })

    expect(status.running).toBe(false)
    expect(status.error).toContain(String(port))
    expect(status.error).toContain('占用')
    expect(status.error).not.toContain('EADDRINUSE')
  }, 30_000)

  it('起失败后状态是干净的，可以换个端口重来', async () => {
    const first = new McpServerHost()
    hosts.push(first)
    const port = Number(new URL((await first.start(TOOLS, {})).url!).port)

    const second = new McpServerHost()
    hosts.push(second)
    await second.start(TOOLS, { port })
    expect(second.status()).toMatchObject({ running: false, exposedTools: 0 })
    expect(second.status().token).toBeUndefined()

    // 换成系统分配的端口应该能起来
    const retry = await second.start(TOOLS, { port: 0 })
    expect(retry.running).toBe(true)
    expect(retry.error).toBeUndefined()
  }, 30_000)

  it('stop 之后端口释放，状态归零', async () => {
    const { host } = await startHost()
    await host.stop()

    const status = host.status()
    expect(status.running).toBe(false)
    expect(status.exposedTools).toBe(0)
    expect(status.token).toBeUndefined()
  }, 30_000)

  /**
   * 用户报的「开关只能开不能关」。
   *
   * MCP 的 Streamable HTTP 是长连接：客户端连上后挂着一条 SSE 流不放。
   * `server.close(cb)` 的回调要等**所有连接断开**才触发 —— 于是
   * `stop()` 的 await 永远不返回，界面的 hostBusy 卡住，开关弹回「开」。
   * 应用退出时同样卡在 `will-quit` 里。
   *
   * 复现过：有一个客户端连着，close 的回调 4 秒不来，再等也不会来。
   */
  it('有外部客户端连着时也能停下来，不会挂住', async () => {
    const { host, url, token } = await startHost()
    await connect(url, token)

    const started = Date.now()
    await host.stop()
    const elapsed = Date.now() - started

    expect(host.status().running).toBe(false)
    // 主动踢连接之后是毫秒级；真挂住的话这里会跑满 3 秒的兜底超时
    expect(elapsed).toBeLessThan(2000)
  }, 30_000)

  it('停下之后同一个端口能立刻重新用起来', async () => {
    // 走 startHost 而不是自己 new —— 这个用例要真的 fetch，得拿一个 fetch 不禁用的端口
    const { host, url, token } = await startHost()
    const port = Number(new URL(url).port)

    const client = new Client({ name: 'holder', version: '1.0.0' }, { capabilities: {} })
    clients.push(client)
    await client.connect(
      new StreamableHTTPClientTransport(new URL(url), {
        requestInit: { headers: { Authorization: `Bearer ${token}` } }
      })
    )

    await host.stop()
    const again = await host.start(TOOLS, { port })
    expect(again.running).toBe(true)
    expect(again.error).toBeUndefined()
  }, 30_000)
})

describe('McpServerHost 默认关闭', () => {
  it('没调 start 时不监听任何端口', () => {
    const host = new McpServerHost()
    expect(host.status()).toMatchObject({ running: false, exposedTools: 0 })
    expect(host.status().url).toBeUndefined()
  })
})

/**
 * 多客户端。
 *
 * 改动之前这里是**一个** Server 配**一个** Transport，所有客户端共用。
 * 有状态模式下一个 transport 只认一次初始化：SDK 对第二个 `initialize`
 * 直接回 400 `Server already initialized`。
 *
 * 也就是说「开着 Claude Code 的时候再跑一条 CLI 命令」不是会互相干扰，
 * 而是**后来的那个根本连不上** —— 而这正是 CLI 每条命令都要做的第一件事。
 */
describe('McpServerHost 多客户端', () => {
  const hosts: McpServerHost[] = []
  const clients: Client[] = []

  afterEach(async () => {
    await Promise.all(clients.splice(0).map((c) => c.close().catch(() => undefined)))
    await Promise.all(hosts.splice(0).map((h) => h.stop()))
  })

  async function startHost(): Promise<{ host: McpServerHost; url: string; token: string }> {
    const host = new McpServerHost()
    hosts.push(host)
    const status = await startFetchable(host, TOOLS, {})
    expect(status.running).toBe(true)
    return { host, url: status.url!, token: status.token! }
  }

  async function connect(url: string, token: string, name = 'test'): Promise<Client> {
    const client = new Client({ name, version: '1.0.0' }, { capabilities: {} })
    clients.push(client)
    await client.connect(
      new StreamableHTTPClientTransport(new URL(url), {
        requestInit: { headers: { Authorization: `Bearer ${token}` } }
      })
    )
    return client
  }

  it('两个客户端能同时连上，各自都能列工具、调工具', async () => {
    const { url, token } = await startHost()

    const a = await connect(url, token, 'client-a')
    const b = await connect(url, token, 'client-b')

    const [listA, listB] = await Promise.all([a.listTools(), b.listTools()])
    expect(listA.tools.length).toBeGreaterThan(0)
    expect(listB.tools.length).toBe(listA.tools.length)

    const [callA, callB] = await Promise.all([
      a.callTool({ name: 'inspect_audio', arguments: {} }),
      b.callTool({ name: 'inspect_audio', arguments: {} })
    ])
    expect(JSON.stringify(callA.content)).toContain('inspect_audio ok')
    expect(JSON.stringify(callB.content)).toContain('inspect_audio ok')
  }, 30_000)

  it('两个客户端的会话 id 不同 —— 会话是真的分开的', async () => {
    const { url, token } = await startHost()
    const a = await connect(url, token, 'client-a')
    const b = await connect(url, token, 'client-b')

    // transport 上的 session id 是服务端发回来的
    const idA = (a.transport as StreamableHTTPClientTransport).sessionId
    const idB = (b.transport as StreamableHTTPClientTransport).sessionId
    expect(idA).toBeTruthy()
    expect(idA).not.toBe(idB)
  }, 30_000)

  it('一方退出不影响另一方', async () => {
    const { url, token } = await startHost()
    const a = await connect(url, token, 'client-a')
    const b = await connect(url, token, 'client-b')

    await a.close()

    const result = await b.callTool({ name: 'inspect_audio', arguments: {} })
    expect(JSON.stringify(result.content)).toContain('inspect_audio ok')
  }, 30_000)

  /**
   * CLI 是一条命令一个进程。首版通过标准里写着「连续启动 10 次全部能完成」，
   * 这条就是它在服务端这一侧的对应物。
   */
  it('连续 10 次连上-调用-退出都能完成', async () => {
    const { url, token } = await startHost()

    for (let i = 0; i < 10; i++) {
      const client = new Client({ name: `cli-${i}`, version: '1.0.0' }, { capabilities: {} })
      await client.connect(
        new StreamableHTTPClientTransport(new URL(url), {
          requestInit: { headers: { Authorization: `Bearer ${token}` } }
        })
      )
      const result = await client.callTool({ name: 'inspect_audio', arguments: {} })
      expect(JSON.stringify(result.content)).toContain('inspect_audio ok')
      await client.close()
    }
  }, 60_000)

  it('未知的会话 id 回 404，让客户端重新初始化', async () => {
    const { url, token } = await startHost()

    const response = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        'mcp-session-id': 'not-a-real-session'
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} })
    })

    expect(response.status).toBe(404)
    expect(JSON.stringify(await response.json())).toContain('重新初始化')
  }, 30_000)

  it('没有会话 id 的非初始化请求被挡下，而不是当成新会话', async () => {
    const { url, token } = await startHost()

    const response = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream'
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} })
    })

    expect(response.status).toBe(400)
  }, 30_000)

  /** 认证要挡在会话之前 —— 拿不到 token 的进程不该能造出一条会话 */
  it('token 不对时连初始化都进不来', async () => {
    const { host, url } = await startHost()

    const response = await fetch(url, {
      method: 'POST',
      headers: { Authorization: 'Bearer wrong', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-06-18',
          capabilities: {},
          clientInfo: { name: 'x', version: '1' }
        }
      })
    })

    expect(response.status).toBe(401)
    // 服务本身还是好的
    expect(host.status().running).toBe(true)
  }, 30_000)

  it('停服务会把所有会话一起结束掉', async () => {
    const { host, url, token } = await startHost()
    const client = await connect(url, token)
    await client.listTools()

    await host.stop()

    await expect(client.listTools()).rejects.toThrow()
  }, 30_000)
})

/**
 * 契约声明与工具元数据。
 *
 * 外部客户端必须先读能力声明，才知道这个盒子认不认「显式指定工程」那套约定。
 * 旧盒子没有这一段 —— 客户端据此报 INCOMPATIBLE_SERVER，
 * 而不是把 `--project` 发出去然后被静默忽略。
 */
describe('McpServerHost 契约声明', () => {
  const hosts: McpServerHost[] = []
  const clients: Client[] = []

  afterEach(async () => {
    await Promise.all(clients.splice(0).map((c) => c.close().catch(() => undefined)))
    await Promise.all(hosts.splice(0).map((h) => h.stop()))
  })

  async function connected(): Promise<Client> {
    const host = new McpServerHost()
    hosts.push(host)
    const status = await startFetchable(host, TOOLS, {})
    const client = new Client({ name: 'test', version: '1.0.0' }, { capabilities: {} })
    clients.push(client)
    await client.connect(
      new StreamableHTTPClientTransport(new URL(status.url!), {
        requestInit: { headers: { Authorization: `Bearer ${status.token!}` } }
      })
    )
    return client
  }

  it('初始化响应里声明 unrealBox 能力', async () => {
    const client = await connected()

    expect(client.getServerCapabilities()?.experimental?.unrealBox).toEqual({
      cliContractVersion: CLI_CONTRACT_VERSION,
      projectTargeting: true,
      publicResults: true
    })
  }, 30_000)

  it('工具清单带命名空间、风险和是否需要指定工程', async () => {
    const client = await connected()
    const listed = await client.listTools()

    const actor = listed.tools.find((t) => t.name === 'editor_scene_tree')!
    expect(actor._meta?.unrealBox).toMatchObject({
      namespace: 'godot.editor',
      risk: 'safe',
      projectScoped: true
    })
  }, 30_000)

  /**
   * `godot_check` 的进程检测在盒子这一侧做，不走引擎 RPC ——
   * 标成 projectScoped 会让调用方在「引擎没连上」时不敢调它，
   * 而那正是最需要它的时候。
   */
  it('不依赖引擎连接的 ue.* 工具不标 projectScoped', async () => {
    const client = await connected()
    const listed = await client.listTools()

    const health = listed.tools.find((t) => t.name === 'godot_check')!
    expect(health._meta?.unrealBox).toMatchObject({ projectScoped: false })
  }, 30_000)
})

/**
 * 目标工程绑定。
 *
 * 改动之前，外部调用**根本没有绑定** —— 调用 handler 直接 `tool.execute()`。
 * 于是每一次都掉进 `pickDefaultConnectionId()` 的「恰好一个连接才回退」：
 * 同时开两个工程时，现有客户端一条引擎命令都发不出去。
 */
describe('McpServerHost 目标工程', () => {
  const hosts: McpServerHost[] = []
  const clients: Client[] = []

  beforeEach(() => {
    projects.length = 0
  })

  afterEach(async () => {
    await Promise.all(clients.splice(0).map((c) => c.close().catch(() => undefined)))
    await Promise.all(hosts.splice(0).map((h) => h.stop()))
    projects.length = 0
  })

  async function connected(
    tools: UnrealAgentTool<never>[] = TOOLS,
    headers: Record<string, string> = {}
  ): Promise<Client> {
    const host = new McpServerHost()
    hosts.push(host)
    const status = await startFetchable(host, tools, {})
    const client = new Client({ name: 'test', version: '1.0.0' }, { capabilities: {} })
    clients.push(client)
    await client.connect(
      new StreamableHTTPClientTransport(new URL(status.url!), {
        requestInit: { headers: { Authorization: `Bearer ${status.token!}`, ...headers } }
      })
    )
    return client
  }

  /** 工具报出它自己看到的 connectionId —— 绑定生没生效只有它说了算 */
  async function callWithTarget(
    client: Client,
    unrealBox: Record<string, unknown> | undefined
  ): ReturnType<Client['callTool']> {
    return client.callTool({
      name: 'godot_check',
      arguments: {},
      ...(unrealBox ? { _meta: { unrealBox } } : {})
    })
  }

  it('指定工程路径后，工具看到的是那个工程的连接', async () => {
    projects.push({ connectionId: 'conn-a', projectPath: 'D:/Games/Demo', isConnected: true })
    projects.push({ connectionId: 'conn-b', projectPath: 'D:/Games/Other', isConnected: true })
    const client = await connected()

    const result = await callWithTarget(client, {
      cliContractVersion: CLI_CONTRACT_VERSION,
      projectPath: 'D:/Games/Other'
    })

    expect(result.isError).toBeFalsy()
    expect(JSON.stringify(result.content)).toContain('目标=conn-b')
  }, 30_000)

  /**
   * 这条是整件事的重点。
   *
   * 两个工程都在线时，不指定目标的调用**拿不到任何连接**（`pickDefaultConnectionId`
   * 拒绝猜）；指定之后才能干活。改动之前根本没有「指定」这个动作。
   */
  it('两个工程同时在线时，不指定就没有目标，指定了才有', async () => {
    projects.push({ connectionId: 'conn-a', projectPath: 'D:/Games/Demo', isConnected: true })
    projects.push({ connectionId: 'conn-b', projectPath: 'D:/Games/Other', isConnected: true })
    const client = await connected()

    const blind = await callWithTarget(client, undefined)
    expect(JSON.stringify(blind.content)).toContain('目标=undefined')

    const aimed = await callWithTarget(client, { projectPath: 'D:/Games/Demo' })
    expect(JSON.stringify(aimed.content)).toContain('目标=conn-a')
  }, 30_000)

  it('点名的工程没连上时报 PROJECT_NOT_CONNECTED，不改发给在线的那个', async () => {
    projects.push({ connectionId: 'conn-b', projectPath: 'D:/Games/Other', isConnected: true })
    const client = await connected()

    const result = await callWithTarget(client, { projectPath: 'D:/Games/Demo' })

    expect(result.isError).toBe(true)
    expect(result._meta?.unrealBox).toMatchObject({ errorCode: 'PROJECT_NOT_CONNECTED' })
    // 绝不能悄悄发给 conn-b
    expect(JSON.stringify(result.content)).not.toContain('目标=conn-b')
  }, 30_000)

  it('同一路径多条连接时报 PROJECT_AMBIGUOUS，不猜', async () => {
    projects.push({ connectionId: 'conn-1', projectPath: 'D:/Games/Demo', isConnected: true })
    projects.push({ connectionId: 'conn-2', projectPath: 'D:/Games/Demo', isConnected: true })
    const client = await connected()

    const result = await callWithTarget(client, { projectPath: 'D:/Games/Demo' })

    expect(result.isError).toBe(true)
    expect(result._meta?.unrealBox).toMatchObject({ errorCode: 'PROJECT_AMBIGUOUS' })
  }, 30_000)

  it('契约版本对不上时报 INVALID_ARGUMENT，工具不会被执行', async () => {
    projects.push({ connectionId: 'conn-a', projectPath: 'D:/Games/Demo', isConnected: true })
    const client = await connected()

    const result = await callWithTarget(client, {
      cliContractVersion: 99,
      projectPath: 'D:/Games/Demo'
    })

    expect(result.isError).toBe(true)
    expect(result._meta?.unrealBox).toMatchObject({ errorCode: 'INVALID_ARGUMENT' })
    expect(JSON.stringify(result.content)).not.toContain('目标=')
  }, 30_000)

  /** 旧客户端不发 `_meta.unrealBox`，行为必须与改动之前一模一样 */
  it('不带元数据的调用照常执行，不被强绑目标', async () => {
    projects.push({ connectionId: 'conn-a', projectPath: 'D:/Games/Demo', isConnected: true })
    const client = await connected()

    const result = await callWithTarget(client, undefined)

    expect(result.isError).toBeFalsy()
    // 会话还没选过工程，工具读到的是 undefined，由 WebSocket 那层做单连接回退
    expect(JSON.stringify(result.content)).toContain('目标=undefined')
  }, 30_000)

  /**
   * issue #96：Codex 这类第三方客户端不发 `_meta`。两个工程同时在线时，
   * `open_project` 选定的工程要记在会话上，后面的调用发往它；换一个工程再选就切过去。
   */
  it('不带元数据时，open_project 选定的工程在这条会话里一直有效', async () => {
    projects.push({ connectionId: 'conn-a', projectPath: 'D:/Games/Demo', isConnected: true })
    projects.push({ connectionId: 'conn-b', projectPath: 'D:/Games/Other', isConnected: true })
    const openProject = defineTool({
      name: 'project_manage',
      namespace: 'ue.system',
      risk: 'safe',
      description: '测试工具 project_manage',
      input: z.object({ value: z.string() }),
      execute: async ({ value }) => {
        const outcome = retargetToProject(value)
        return { text: outcome.ok ? `切到=${outcome.connectionId}` : `没切=${outcome.reason}` }
      }
    }) as unknown as UnrealAgentTool<never>
    const client = await connected([...TOOLS, openProject])
    const health = async (): Promise<string> =>
      JSON.stringify((await callWithTarget(client, undefined)).content)

    expect(await health()).toContain('目标=undefined')

    const opened = await client.callTool({
      name: 'project_manage',
      arguments: { value: 'D:/Games/Other/Other.uproject' }
    })
    expect(JSON.stringify(opened.content)).toContain('切到=conn-b')
    expect(await health()).toContain('目标=conn-b')

    await client.callTool({ name: 'project_manage', arguments: { value: 'D:/Games/Demo' } })
    expect(await health()).toContain('目标=conn-a')

    // 另一条会话不受影响
    const other = await connected([...TOOLS, openProject])
    expect(JSON.stringify((await callWithTarget(other, undefined)).content)).toContain(
      '目标=undefined'
    )
  }, 30_000)

  it('盒子拉起的客户端跟着那条对话的工程走，中途换工程不用重连', async () => {
    projects.push({ connectionId: 'conn-a', projectPath: 'D:/Games/Demo', isConnected: true })
    projects.push({ connectionId: 'conn-b', projectPath: 'D:/游戏/塔防', isConnected: true })
    const link = openClientLink()
    const client = await connected(TOOLS, { [CLIENT_LINK_HEADER]: link })
    const target = async (): Promise<string> =>
      JSON.stringify((await callWithTarget(client, undefined)).content)

    updateClientLink(link, { projectPath: 'D:/游戏/塔防' })
    expect(await target()).toContain('目标=conn-b')
    updateClientLink(link, { projectPath: 'D:/Games/Demo' })
    expect(await target()).toContain('目标=conn-a')

    // 指定的工程没开着：不能改发给旁边开着的那个
    updateClientLink(link, { projectPath: 'D:/Games/Closed' })
    expect(await target()).toContain('目标=offline:D:/Games/Closed')
    updateClientLink(link, {})
    expect(await target()).toContain('目标=undefined')
  }, 30_000)

  it('那条对话关了编辑器截图，客户端的调用也不准截', async () => {
    const probe = defineTool({
      name: 'ue_screenshot_probe',
      namespace: 'ue.system',
      risk: 'safe',
      description: '测试工具',
      input: z.object({}),
      execute: async () => ({ text: `准截=${editorScreenshotAllowed()}` })
    }) as unknown as UnrealAgentTool<never>
    const link = openClientLink()
    const client = await connected([probe], { [CLIENT_LINK_HEADER]: link })
    const allowed = async (): Promise<string> =>
      JSON.stringify(await client.callTool({ name: 'ue_screenshot_probe', arguments: {} }))

    updateClientLink(link, { editorScreenshotEnabled: false })
    expect(await allowed()).toContain('准截=false')
    updateClientLink(link, { editorScreenshotEnabled: true })
    expect(await allowed()).toContain('准截=true')
  }, 30_000)

  it('会话钉着的工程断了：不改发给别的工程，报错说清楚是哪个', async () => {
    projects.push({ connectionId: 'conn-a', projectPath: 'D:/Games/Demo', isConnected: true })
    projects.push({ connectionId: 'conn-b', projectPath: 'D:/Games/Other', isConnected: true })
    const openProject = defineTool({
      name: 'project_manage',
      namespace: 'ue.system',
      risk: 'safe',
      description: '测试工具 project_manage',
      input: z.object({ value: z.string() }),
      execute: async ({ value }) => ({ text: String(retargetToProject(value).ok) })
    }) as unknown as UnrealAgentTool<never>
    const engineCall = defineTool({
      name: 'ue_describe',
      namespace: 'ue.system',
      risk: 'safe',
      description: '测试工具 ue_describe',
      input: z.object({}),
      execute: async () => {
        throw new Error(`连不上 ${getTargetConnectionId()}`)
      }
    }) as unknown as UnrealAgentTool<never>
    const localRead = defineTool({
      name: 'local_read',
      namespace: 'ue.system',
      risk: 'safe',
      description: '测试工具 local_read',
      input: z.object({}),
      execute: async () => {
        throw new Error('文件不存在')
      }
    }) as unknown as UnrealAgentTool<never>
    const client = await connected([...TOOLS, openProject, engineCall, localRead])

    await client.callTool({ name: 'project_manage', arguments: { value: 'D:/Games/Demo' } })
    projects.splice(0, 1)

    const result = await client.callTool({ name: 'ue_describe', arguments: {} })
    expect(result.isError).toBe(true)
    const text = JSON.stringify(result.content)
    expect(text).toContain('连不上 conn-a')
    expect(text).toContain('D:/Games/Demo')
    expect(text).toContain('open_project')

    // 同一个工程换了新连接回来：还没有引擎命令认回它，也不能说它断了
    projects.push({ connectionId: 'conn-a2', projectPath: 'D:/Games/Demo', isConnected: true })
    const unrelated = await client.callTool({ name: 'local_read', arguments: {} })
    expect(JSON.stringify(unrelated.content)).not.toContain('没连着')
  }, 30_000)

  it('perCallTarget 的会话不记目标', async () => {
    projects.push({ connectionId: 'conn-a', projectPath: 'D:/Games/Demo', isConnected: true })
    projects.push({ connectionId: 'conn-b', projectPath: 'D:/Games/Other', isConnected: true })
    const openProject = defineTool({
      name: 'project_manage',
      namespace: 'ue.system',
      risk: 'safe',
      description: '测试工具 project_manage',
      input: z.object({ value: z.string() }),
      execute: async ({ value }) => {
        const outcome = retargetToProject(value)
        return { text: outcome.ok ? 'ok' : outcome.reason }
      }
    }) as unknown as UnrealAgentTool<never>
    const host = new McpServerHost()
    hosts.push(host)
    const status = await startFetchable(
      host,
      async () => ({ tools: [...TOOLS, openProject], perCallTarget: true }),
      {}
    )
    const client = new Client({ name: 'test', version: '1.0.0' }, { capabilities: {} })
    clients.push(client)
    await client.connect(
      new StreamableHTTPClientTransport(new URL(status.url!), {
        requestInit: { headers: { Authorization: `Bearer ${status.token!}` } }
      })
    )

    const opened = await client.callTool({
      name: 'project_manage',
      arguments: { value: 'D:/Games/Other' }
    })
    expect(JSON.stringify(opened.content)).toContain('no-context')
    expect(JSON.stringify((await callWithTarget(client, undefined)).content)).toContain(
      '目标=undefined'
    )
  }, 30_000)

  it('_meta.unrealBox.teamSeat 带进工具的执行流；不带就没有', async () => {
    const client = await connected()

    const seated = await callWithTarget(client, { teamSeat: 'ext-t1.abc' })
    expect(JSON.stringify(seated.content)).toContain('通行证=ext-t1.abc')
    const plain = await callWithTarget(client, undefined)
    expect(JSON.stringify(plain.content)).toContain('通行证=undefined')
  }, 30_000)

  it('工具执行失败仍然是 isError，不会被包装成成功', async () => {
    const client = await connected()

    const result = await client.callTool({ name: 'boom', arguments: {} })

    expect(result.isError).toBe(true)
    expect(result._meta?.unrealBox).toMatchObject({ errorCode: 'TOOL_FAILED' })
    expect(JSON.stringify(result.content)).toContain('工具内部炸了')
  }, 30_000)
})

/**
 * 公共结果。
 *
 * `details` 从来没发给过 MCP 客户端。这一段确认它现在以固定形状发出去了，
 * 而且**文本块一个字没动** —— 旧客户端读的是文本，不能因为加了结构化视图
 * 就变了样。
 */
describe('McpServerHost 公共结果', () => {
  const hosts: McpServerHost[] = []
  const clients: Client[] = []

  afterEach(async () => {
    await Promise.all(clients.splice(0).map((c) => c.close().catch(() => undefined)))
    await Promise.all(hosts.splice(0).map((h) => h.stop()))
  })

  async function connected(): Promise<Client> {
    const host = new McpServerHost()
    hosts.push(host)
    const status = await startFetchable(host, TOOLS, {})
    const client = new Client({ name: 'test', version: '1.0.0' }, { capabilities: {} })
    clients.push(client)
    await client.connect(
      new StreamableHTTPClientTransport(new URL(status.url!), {
        requestInit: { headers: { Authorization: `Bearer ${status.token!}` } }
      })
    )
    return client
  }

  it('有 serializer 的工具带上 structuredContent', async () => {
    const client = await connected()

    const result = await client.callTool({ name: 'editor_scene_tree', arguments: {} })

    expect(result.structuredContent).toMatchObject({
      scene: 'res://main.tscn',
      tree: { name: 'Main', type: 'Node2D' }
    })
  }, 30_000)

  it('文本块保持原样 —— 旧客户端看到的东西不变', async () => {
    const client = await connected()

    const result = await client.callTool({ name: 'editor_scene_tree', arguments: {} })

    expect(result.content).toEqual([{ type: 'text', text: 'editor_scene_tree ok' }])
  }, 30_000)

  it('没有 serializer 的工具不返回 structuredContent', async () => {
    const client = await connected()

    const result = await client.callTool({ name: 'inspect_audio', arguments: {} })

    expect(result.structuredContent).toBeUndefined()
  }, 30_000)
})

/**
 * 按会话装配：外部客户端和盒子助手走同一条装配路（`hostSession.ts`）。
 *
 * 这里验的是协议层接得对不对：每条会话各拿一份、说明在握手时下发、
 * 只读档和 elicitation 能力如实传给装配函数、取消能传到工具里。
 */
describe('McpServerHost 按会话装配', () => {
  const hosts: McpServerHost[] = []
  const clients: Client[] = []

  afterEach(async () => {
    await Promise.all(clients.splice(0).map((c) => c.close().catch(() => undefined)))
    await Promise.all(hosts.splice(0).map((h) => h.stop()))
  })

  async function connect(
    source: Parameters<McpServerHost['start']>[0],
    options: Parameters<McpServerHost['start']>[1] = { includeMutating: true },
    capabilities: ConstructorParameters<typeof Client>[1] = { capabilities: {} }
  ): Promise<Client> {
    const host = new McpServerHost()
    hosts.push(host)
    const status = await startFetchable(host, source, options)
    const client = new Client({ name: 'test', version: '1.0.0' }, capabilities)
    clients.push(client)
    await client.connect(
      new StreamableHTTPClientTransport(new URL(status.url!), {
        requestInit: { headers: { Authorization: `Bearer ${status.token!}` } }
      })
    )
    return client
  }

  it('每条会话各装配一次，会话 id 就是 MCP 的会话 id', async () => {
    const seen: string[] = []
    const source = async (request: McpSessionRequest): Promise<McpSessionSetup> => {
      seen.push(request.sessionId)
      return { tools: TOOLS }
    }

    const a = await connect(source)
    const transport = (a as unknown as { transport: { sessionId?: string } }).transport
    // 第一条是 start 时的预览，第二条才是真连上的会话
    expect(seen).toHaveLength(2)
    expect(seen[1]).toBe(transport.sessionId)
    expect(seen[1]).toMatch(/^mcp-/)
  }, 30_000)

  it('会话结束时调一次装配给的收尾（外部团队靠它把没交回的活收成停下）', async () => {
    let disposed = 0
    const client = await connect(async () => ({
      tools: TOOLS,
      dispose: () => {
        disposed++
      }
    }))
    const transport = (client as unknown as { transport: StreamableHTTPClientTransport }).transport
    await transport.terminateSession()
    await client.close()
    await vi.waitFor(() => expect(disposed).toBe(1))
  }, 30_000)

  it('初始化请求带的 X-GDBox-Profile 头原样交给装配函数，不带就没有', async () => {
    const profiles: Array<string | undefined> = []
    const host = new McpServerHost()
    hosts.push(host)
    const status = await startFetchable(
      host,
      async (request) => {
        if (request.clientCapabilities) profiles.push(request.profile)
        return { tools: TOOLS }
      },
      { includeMutating: true }
    )
    const variants: Array<Record<string, string>> = [{ 'X-GDBox-Profile': 'producer' }, {}]
    for (const headers of variants) {
      const client = new Client({ name: 'test', version: '1.0.0' }, { capabilities: {} })
      clients.push(client)
      await client.connect(
        new StreamableHTTPClientTransport(new URL(status.url!), {
          requestInit: { headers: { Authorization: `Bearer ${status.token!}`, ...headers } }
        })
      )
    }
    expect(profiles).toEqual(['producer', undefined])
  }, 30_000)

  it('握手时下发说明', async () => {
    const client = await connect(async () => ({ tools: TOOLS, instructions: '盒子的规矩' }))
    expect(client.getInstructions()).toBe('盒子的规矩')
  }, 30_000)

  it('只读档如实传给装配函数，装配结果还会再按只读收窄一遍', async () => {
    const flags: boolean[] = []
    const client = await connect(async (request) => {
      flags.push(request.readOnly)
      return { tools: TOOLS }
    }, {})
    expect(flags.every(Boolean)).toBe(true)
    const names = (await client.listTools()).tools.map((t) => t.name)
    expect(names).not.toContain('editor_stop')
  }, 30_000)

  it('客户端声明了 elicitation 才给提问通道', async () => {
    const withElicit: boolean[] = []
    const source = async (request: McpSessionRequest): Promise<McpSessionSetup> => {
      if (request.clientCapabilities) withElicit.push(Boolean(request.elicit))
      return { tools: TOOLS }
    }

    await connect(source)
    await connect(
      source,
      { includeMutating: true },
      { capabilities: { elicitation: { form: {} } } }
    )
    expect(withElicit).toEqual([false, true])
  }, 30_000)

  it('客户端取消调用时，工具收到的 signal 跟着中止', async () => {
    let aborted: Promise<boolean> | undefined
    const waiting = defineTool({
      name: 'wait_forever',
      namespace: 'godot',
      risk: 'safe',
      description: '一直等到被取消',
      input: z.object({}),
      execute: async (_input, ctx) => {
        aborted = new Promise((resolve) =>
          ctx.signal?.addEventListener('abort', () => resolve(true), { once: true })
        )
        await aborted
        return { text: 'cancelled' }
      }
    }) as unknown as UnrealAgentTool<never>

    const client = await connect(async () => ({ tools: [waiting] }))
    const controller = new AbortController()
    const call = client.callTool({ name: 'wait_forever', arguments: {} }, undefined, {
      signal: controller.signal
    })
    await vi.waitFor(() => expect(aborted).toBeDefined())
    controller.abort()
    await expect(call).rejects.toThrow()
    await expect(aborted).resolves.toBe(true)
  }, 30_000)
})

/** 审批交给客户端，所以工具注解必须如实、而且往严里标 */
describe('McpServerHost 工具注解', () => {
  const hosts: McpServerHost[] = []
  const clients: Client[] = []

  afterEach(async () => {
    await Promise.all(clients.splice(0).map((c) => c.close().catch(() => undefined)))
    await Promise.all(hosts.splice(0).map((h) => h.stop()))
  })

  it('只读 / 破坏性 / 派子任务各自标对', async () => {
    const host = new McpServerHost()
    hosts.push(host)
    const status = await startFetchable(host, TOOLS, { includeMutating: true })
    const client = new Client({ name: 'test', version: '1.0.0' }, { capabilities: {} })
    clients.push(client)
    await client.connect(
      new StreamableHTTPClientTransport(new URL(status.url!), {
        requestInit: { headers: { Authorization: `Bearer ${status.token!}` } }
      })
    )
    const listed = (await client.listTools()).tools
    const byName = new Map(listed.map((t) => [t.name, t.annotations]))

    expect(byName.get('editor_scene_tree')).toMatchObject({
      readOnlyHint: true,
      destructiveHint: false
    })
    expect(byName.get('gen_sprite')).toMatchObject({
      readOnlyHint: false,
      destructiveHint: false
    })
    expect(byName.get('run_shell_command')).toMatchObject({ destructiveHint: true })
    // task 声明 safe，但子任务能动整个工具池、不过客户端的审批
    expect(byName.get('task')).toMatchObject({ readOnlyHint: false, destructiveHint: true })
    // uebox CLI 只按 _meta 里的 risk 判断要不要 --allow-write：这里也不能报 safe
    const taskMeta = listed.find((t) => t.name === 'task')?._meta as
      | { unrealBox?: { risk?: string } }
      | undefined
    expect(taskMeta?.unrealBox?.risk).toBe('destructive')
    expect(byName.get('mcp_other_thing')).toMatchObject({ openWorldHint: true })
  }, 30_000)
})

/**
 * 进度转发。
 *
 * `task` 一跑几分钟，进度原来只冒泡到盒子界面，经 MCP 调用时半路就丢了：
 * 调用方（CLI 的 ask）只能干等，还会被自己的超时判死。
 */
describe('McpServerHost 进度', () => {
  const hosts: McpServerHost[] = []
  const clients: Client[] = []

  afterEach(async () => {
    await Promise.all(clients.splice(0).map((c) => c.close().catch(() => undefined)))
    await Promise.all(hosts.splice(0).map((h) => h.stop()))
  })

  const reporter = defineTool({
    name: 'slow_job',
    namespace: 'core',
    risk: 'safe',
    description: '会报进度的测试工具',
    input: z.object({}),
    execute: async (_args, ctx) => {
      ctx.report({ text: '第一步' })
      ctx.report({ text: '第二步' })
      // 进度链是异步的，等它排空再返回，免得最终结果先到
      await new Promise((resolve) => setTimeout(resolve, 50))
      return { text: '完成' }
    }
  }) as unknown as UnrealAgentTool<never>

  async function open(): Promise<Client> {
    const host = new McpServerHost()
    hosts.push(host)
    const status = await startFetchable(host, [reporter])
    const client = new Client({ name: 'test', version: '1.0.0' }, { capabilities: {} })
    clients.push(client)
    await client.connect(
      new StreamableHTTPClientTransport(new URL(status.url!), {
        requestInit: { headers: { Authorization: `Bearer ${status.token}` } }
      })
    )
    return client
  }

  it('调用方要了进度，就按顺序收到工具报的每一条', async () => {
    const client = await open()
    const seen: string[] = []

    const result = await client.callTool({ name: 'slow_job', arguments: {} }, undefined, {
      onprogress: (progress) => seen.push(progress.message ?? '')
    })

    expect(seen).toEqual(['第一步', '第二步'])
    expect(JSON.stringify(result.content)).toContain('完成')
  }, 30_000)

  it('没要进度就不发，结果照常', async () => {
    const client = await open()

    const result = await client.callTool({ name: 'slow_job', arguments: {} })

    expect(JSON.stringify(result.content)).toContain('完成')
  }, 30_000)
})
