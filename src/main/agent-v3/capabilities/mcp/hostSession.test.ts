/**
 * @vitest-environment node
 *
 * 外部会话的握手说明、工具集和 `task` 模型。
 *
 * 真机上查出来的：外部会话没写 `modelRequest`，按默认角色落到了对话模型上，
 * 和盒子助手用的 agent 那一档不是同一个 —— 那家额度一用完，外部派的子任务整路 429。
 */

import { encode } from 'gpt-tokenizer/encoding/o200k_base'
import { describe, expect, it, vi } from 'vitest'

import { teamModelCandidates } from '../../../../shared/agentTeam'
import { electronMock, servicesMock, targetContextMock } from '../../testSupport/toolMocks'

vi.mock('electron', () => electronMock())
vi.mock('../../../services', () => servicesMock())
vi.mock('../../core/projectTargetContext', async (importOriginal) =>
  targetContextMock(importOriginal)
)
const getSettings = vi.hoisted(() => vi.fn(() => ({ agentDisabledTools: [] as string[] })))
vi.mock('../../../appSettingsManager', () => ({ appSettingsManager: { getSettings } }))
const projects = vi.hoisted(() =>
  vi.fn((): { projectName: string; projectPath: string; engineVersion: string }[] => [])
)
vi.mock('../../../services/project/projectManager', () => ({
  projectManager: { getInteractiveProjects: projects }
}))
const readPersonal = vi.hoisted(() => vi.fn(async () => 'private-box-instruction'))
vi.mock('../userInstructions', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  readUserInstructions: readPersonal
}))
const discoverSkills = vi.hoisted(() =>
  vi.fn(async () => [
    { name: 'test-skill', description: 'private-skill-description', path: '/test' }
  ])
)
vi.mock('../skills', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  discoverEnabledSkills: discoverSkills
}))
vi.mock('../../tools/builtin/localShell', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  isShellAvailable: async () => true
}))
vi.mock('./index', () => ({
  ensureConnected: async () => ({ getTools: () => [], getStatuses: () => [] })
}))

const runSubAgent = vi.hoisted(() => vi.fn(async () => ({ text: '完成', messageCount: 2 })))
vi.mock('../../core/createAgent', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  runSubAgent
}))

const providers = vi.hoisted(() => ({
  list: [] as Parameters<typeof teamModelCandidates>[0]
}))
vi.mock('../../core/team/teamModels', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  loadTeamModels: async () => ({
    candidates: teamModelCandidates(providers.list),
    isAvailable: async () => true
  })
}))

import { setupMcpSession } from './hostSession'

const chat = (id: string, models: string[]): Parameters<typeof teamModelCandidates>[0][number] => ({
  id,
  kind: 'chat',
  models: models.map((m) => ({ id: m }))
})

async function taskTool(): Promise<{
  parameters: unknown
  execute: (id: string, params: unknown) => Promise<unknown>
}> {
  const { tools } = await setupMcpSession({ sessionId: 'mcp-test' } as never)
  const tool = tools.find((t) => t.name === 'task')
  if (!tool) throw new Error('task 没有装上')
  return tool as never
}

describe('外部会话的 task 用哪个模型', () => {
  it('不点名：子任务照盒子助手用 agent 那一档，不落到对话模型上', async () => {
    providers.list = [chat('a', ['m1']), chat('b', ['m2'])]
    runSubAgent.mockClear()

    await (await taskTool()).execute('c1', { prompt: 'x', context_mode: 'fresh' })

    const [parent, input] = runSubAgent.mock.calls[0] as unknown as [
      { modelRequest?: { role?: string }; userInstructions?: string },
      { model?: unknown }
    ]
    expect(parent.modelRequest?.role).toBe('agent')
    expect(parent.userInstructions).toBe('private-box-instruction')
    expect(input.model).toBeUndefined()
  })

  it('点名：按名单里的 id 钉到那个模型', async () => {
    providers.list = [chat('a', ['m1']), chat('b', ['m2'])]
    runSubAgent.mockClear()

    const tool = await taskTool()
    expect(JSON.stringify(tool.parameters)).toContain('b/m2')
    await tool.execute('c1', { prompt: 'x', context_mode: 'fresh', model: 'b/m2' })

    const [, input] = runSubAgent.mock.calls[0] as unknown as [unknown, { model?: unknown }]
    expect(input.model).toEqual({ providerId: 'b', modelId: 'm2' })
  })

  it('只配了一个模型：没得挑，不出 model 参数', async () => {
    providers.list = [chat('a', ['m1'])]

    const { parameters } = await taskTool()
    expect(Object.keys((parameters as { properties: object }).properties)).not.toContain('model')
  })
})

describe('外部 MCP 握手说明', () => {
  const project = { projectName: '演示', projectPath: 'D:/项目/演示', engineVersion: '4.5' }
  const connect = (readOnly = false): ReturnType<typeof setupMcpSession> =>
    setupMcpSession({ sessionId: 'mcp-slim', readOnly })

  it('未连接仍提供工程工具，保留确认目标、.godot 和 uid 规则、检查与试玩，不转发内部提示', async () => {
    readPersonal.mockClear()
    const { instructions = '', tools } = await connect()
    expect(encode(instructions).length).toBeLessThan(1000)
    expect(readPersonal).not.toHaveBeenCalled()
    expect(instructions).not.toMatch(
      /private-|<available_skills>|<runtime-status>|<editor-snapshot>/
    )
    expect(instructions).not.toContain('assistant inside GDBox')
    expect(instructions).toContain('<environment>')
    expect(instructions).toContain('Snapshot at connection time')
    expect(instructions).toContain('no GDBox Link connection')
    expect(instructions.trimEnd()).toMatch(/<\/environment>$/)
    expect(instructions).toContain('`.godot/`')
    expect(instructions).toContain('uid://')
    expect(instructions).toContain('box_status({sections:["editors"]})')
    const names = tools.map((tool) => tool.name)
    for (const name of ['godot_check', 'godot_run']) {
      expect(names).toContain(name)
      expect(instructions).toContain(name)
    }
  })

  it('只读连接也可按需列出和加载技能，不指示写入', async () => {
    const { instructions = '', tools } = await connect(true)
    expect(instructions).toContain('read-only')
    expect(instructions).not.toContain('godot_check')
    expect(instructions).toContain('box_status({sections:["skills"]})')
    expect(instructions).toContain('load_skill({name})')
    expect(tools.map((t) => t.name)).toEqual(expect.arrayContaining(['box_status', 'load_skill']))
  })

  it('没有技能或用户禁用发现工具时，不引导调用不可用的工具', async () => {
    discoverSkills.mockResolvedValueOnce([])
    // box_status 还管编辑器连接，没有技能时照样提它，只是不提技能那一节
    const noSkills = (await connect()).instructions
    expect(noSkills).not.toMatch(/load_skill|sections:\["skills"\]/)
    getSettings.mockReturnValueOnce({ agentDisabledTools: ['box_status'] })
    const { instructions } = await connect()
    expect(instructions).not.toMatch(/box_status/)
    expect(instructions).toContain('load_skill')
  })

  it('同一份快照只在恰好一个工程在线时点名，多工程不猜目标', async () => {
    const other = { ...project, projectName: 'Other', projectPath: 'D:/Other' }
    projects.mockReturnValueOnce([project]).mockReturnValueOnce([project, other])
    const single = (await connect()).instructions!
    expect(single).toContain('connected')
    expect(single).toContain(project.projectPath)
    expect(single).toContain(project.engineVersion)
    const many = (await connect()).instructions!
    expect(many).toContain('2 interactive connections, no default target')
    expect(many).not.toContain(project.projectName)
    expect(many).not.toContain(other.projectPath)
  })

  it('超长路径不挤占握手预算，也不把截断的路径交给客户端', async () => {
    projects.mockReturnValueOnce([{ ...project, projectPath: 'D:/超长/'.repeat(1000) }])
    const { instructions = '' } = await connect()
    expect(encode(instructions).length).toBeLessThan(1000)
    expect(instructions).toContain('connected (project details omitted)')
    expect(instructions).not.toContain('D:/超长')
  })
})

describe('外部会话没有盒子的界面', () => {
  it('客户端支持提问也不给 update_plan / wrap_up，说明里也不提', async () => {
    providers.list = [chat('a', ['m1'])]

    const { tools, instructions } = await setupMcpSession({
      sessionId: 'mcp-test',
      elicit: async () => ({ action: 'cancel' })
    } as never)
    const names = tools.map((t) => t.name)

    expect(names).toContain('ask_user')
    expect(names).not.toContain('update_plan')
    expect(names).not.toContain('wrap_up')
    expect(instructions).not.toContain('wrap_up')
    // 外部会话的子任务不继承对话，用户也看不到盒子的改动台账
    expect(instructions).not.toContain('inherits this conversation in full')
    expect(instructions).not.toContain('The UI already lists which assets you touched')
  })
})

describe('混合团队制作人的工具集（X-GDBox-Profile: producer）', () => {
  it('只有团队工具，盒子的读写工具、task 一个都没有；工具说明不超过 Claude Code 的截断长度', async () => {
    // 比赛那一队的四个队员模型，外加一个：招人说明里的候选名单按这个量
    providers.list = [
      chat('deepseek', ['deepseek-v4.1-flash']),
      chat('xai', ['grok-4.7']),
      chat('moonshot', ['kimi-k3.1']),
      chat('qwen', ['qwen3.8-max']),
      chat('openrouter', ['glm-5'])
    ]
    const { tools, instructions } = await setupMcpSession({
      sessionId: 'mcp-producer',
      profile: 'producer'
    } as never)

    expect(tools.map((t) => t.name).sort()).toEqual([
      'box_status',
      'project_list',
      'team_approve',
      'team_board',
      'team_dismiss',
      'team_gate',
      'team_hire',
      'team_inbox',
      'team_list',
      'team_message',
      'team_open',
      'team_send',
      'team_snapshot',
      'team_status',
      'team_wait'
    ])
    // Claude Code 把握手说明和每个工具说明截在 4096 字符
    expect(instructions!.length).toBeLessThan(4096)
    expect(encode(instructions!).length).toBeLessThan(1000)
    for (const tool of tools) expect(tool.description.length).toBeLessThan(4096)
    // GDBox 的制作人只读：团队工具之外，盒子工具只有列工程、看状态，没有写工具
    for (const tool of tools.filter((t) => !t.name.startsWith('team_'))) {
      expect(tool.unrealBox.risk).toBe('safe')
    }
    // 候选名单不在招人说明里（模型一多就被截断），随 team_open 的须知给
    const hire = tools.find((t) => t.name === 'team_hire')!
    expect(hire.description).not.toContain('deepseek/deepseek-v4.1-flash')
    expect(JSON.stringify(hire.parameters)).toContain('model_reason')
    // team_open 是混合团队的那份：能选思考档位
    const open = tools.find((t) => t.name === 'team_open')!
    expect(Object.keys((open.parameters as { properties: object }).properties)).toContain(
      'thinking_level'
    )

    // 制作人每轮都要付的那份工具定义有多大（汇报给录制方用）
    const schema = JSON.stringify(
      tools.map((t) => ({ name: t.name, description: t.description, inputSchema: t.parameters }))
    )
    console.log(
      `[hybrid] producer tools: ${tools.length} tools, ${schema.length} chars, ` +
        `${Buffer.byteLength(schema, 'utf8')} bytes; instructions ${instructions!.length} chars`
    )
    expect(schema.length).toBeLessThan(40_000)
  })

  it('不认识的工具集直接报错，不悄悄换成完整的那一套', async () => {
    await expect(
      setupMcpSession({ sessionId: 'mcp-x', profile: 'produce' } as never)
    ).rejects.toThrow('不认识的工具集')
  })
})
