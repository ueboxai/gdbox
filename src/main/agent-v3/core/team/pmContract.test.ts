import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { UnrealAgentTool } from '../../tools/defineTool'
import { parsePmCommand, parseTeamCommand } from './teamCommand'
import { buildAcceptancePrompt, buildProducerBrief } from './teamPrompt'
import { buildTeamNudge, newTeamState } from './teamSession'
import {
  applyPmResponse,
  createPmAskTool,
  createPmBriefTool,
  createPmReportTool,
  gatePmTeamTools,
  pmWaitingOnClient,
  readPmContract,
  updatePmContract
} from './pmContract'

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'pm-contract-'))
})
afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

const passed = async (): Promise<{ verdict: 'pass'; stale: boolean }> => ({
  verdict: 'pass',
  stale: false
})

const BRIEF_ARGS = {
  title: '在 ShooterKit 里做竞技场射击',
  sources: ['用户原话', 'Docs/GDD.md'],
  commitments: ['60 秒一轮的竞技场波次射击', '回放上一轮的操作'],
  protected_paths: ['/Game/Characters'],
  stages: [
    { title: '竞技场', deliverable: '能打一轮', signoff: true },
    { title: '回放', deliverable: '回放角色出现' },
    { title: '交付', deliverable: '打包' }
  ],
  decisions: [
    {
      question: '回放角色会被打死吗',
      options: ['会', '不会'],
      recommended: 0,
      affects_stages: [2]
    }
  ]
}

async function sendBrief(args: Record<string, unknown> = BRIEF_ARGS): Promise<string> {
  const tool = createPmBriefTool({ stateDir: dir, verdict: passed })
  const result = await tool.execute('b', args as never)
  return (result.content[0] as { text: string }).text
}

async function respond(response: Parameters<typeof applyPmResponse>[1]): Promise<void> {
  await updatePmContract(dir, (contract) => applyPmResponse(contract, response))
}

/** 假的 team_hire / team_send：记下收到的参数 */
function fakeTeamTools(): {
  tools: UnrealAgentTool<never>[]
  calls: Array<{ name: string; args: unknown }>
} {
  const calls: Array<{ name: string; args: unknown }> = []
  const make = (name: string): UnrealAgentTool<never> =>
    ({
      name,
      parameters: {
        type: 'object',
        properties: { to: {}, message: {} },
        required: ['to', 'message']
      },
      unrealBox: { namespace: 'core', risk: 'safe' },
      execute: vi.fn(async (_id: string, args: unknown) => {
        calls.push({ name, args })
        return { content: [{ type: 'text', text: 'ok' }], details: undefined }
      })
    }) as unknown as UnrealAgentTool<never>
  return { tools: [make('team_hire'), make('team_send'), make('team_board')], calls }
}

describe('/pm 命令', () => {
  it('只认开头的 /pm，和 /team 互不相干', () => {
    expect(parsePmCommand('/pm 按 Docs/GDD.md 做')).toBe('按 Docs/GDD.md 做')
    expect(parsePmCommand('/pms 做')).toBeNull()
    expect(parsePmCommand('/pm')).toBeNull()
    expect(parseTeamCommand('/pm 做')).toBeNull()
  })
})

describe('确认单', () => {
  it('第 1 版待确认；确认前招人、派活都被拒', async () => {
    expect(await sendBrief()).toContain('第 1 版已发给用户')
    const { tools, calls } = fakeTeamTools()
    const [hire, send] = gatePmTeamTools(tools, dir)
    await expect(hire.execute('h', { to: 'a' } as never)).rejects.toThrow(/还没确认/)
    await expect(send.execute('s', { to: 'a', message: 'x', stage: 1 } as never)).rejects.toThrow(
      /还没确认/
    )
    expect(calls).toEqual([])
  })

  it('确认后按阶段放行：被决定卡着的阶段拒，派活单带上「不碰」', async () => {
    await sendBrief()
    await respond({ kind: 'confirmBrief', version: 1 })
    const { tools, calls } = fakeTeamTools()
    const [, send] = gatePmTeamTools(tools, dir)

    await send.execute('s1', { to: '程序', message: '搭竞技场', stage: 1 } as never)
    expect(calls[0].args).toEqual({
      to: '程序',
      message: expect.stringContaining('/Game/Characters')
    })
    // stage 已经剥掉，原工具收不到
    expect(calls[0].args).not.toHaveProperty('stage')

    await expect(
      send.execute('s2', { to: '程序', message: '做回放', stage: 2 } as never)
    ).rejects.toThrow(/回放角色会被打死吗/)
  })

  it('team_send 的参数说明里多了必填的 stage', async () => {
    const { tools } = fakeTeamTools()
    const send = gatePmTeamTools(tools, dir)[1]
    const schema = send.parameters as unknown as { required: string[]; properties: object }
    expect(schema.required).toContain('stage')
    expect(schema.properties).toHaveProperty('stage')
  })

  it('第 1 版没有要用户选的事：发出即生效，直接能招人派活', async () => {
    const text = await sendBrief({ ...BRIEF_ARGS, decisions: [] })
    expect(text).toContain('已生效')
    const contract = await readPmContract(dir)
    expect(contract.briefs[0]).toMatchObject({ status: 'confirmed', title: BRIEF_ARGS.title })
    expect(pmWaitingOnClient(contract)).toBe(false)
    const { tools, calls } = fakeTeamTools()
    const [hire] = gatePmTeamTools(tools, dir)
    await hire.execute('h', { to: 'a' } as never)
    expect(calls).toHaveLength(1)
  })

  it('改版即使没有要选的事也等用户确认，生效的仍是旧版', async () => {
    await sendBrief({ ...BRIEF_ARGS, decisions: [] })
    await sendBrief({
      ...BRIEF_ARGS,
      decisions: [],
      changes: ['砍掉回放'],
      change_affects_stages: [2]
    })
    const contract = await readPmContract(dir)
    expect(contract.briefs.map((b) => b.status)).toEqual(['confirmed', 'pending'])
  })

  it('开工时带上选项、改过的验收标准和新位置，一次写进确认单', async () => {
    await sendBrief({ ...BRIEF_ARGS, project: 'D:/Godot/ClickRush', new_project: true })
    await respond({
      kind: 'confirmBrief',
      version: 1,
      answers: { d1: '不会' },
      commitments: ['  60 秒一轮 ', '', '回放角色不会被打死'],
      project: 'E:/Games/ClickRush'
    })
    const [brief] = (await readPmContract(dir)).briefs
    expect(brief.status).toBe('confirmed')
    expect(brief.decisions[0].answer).toBe('不会')
    expect(brief.commitments).toEqual(['60 秒一轮', '回放角色不会被打死'])
    expect(brief.project).toBe('E:/Games/ClickRush')
  })

  it('开工带来的改动有一处不对，整份不动、不确认', async () => {
    await sendBrief()
    await expect(
      respond({ kind: 'confirmBrief', version: 1, project: 'E:/Other' })
    ).rejects.toThrow(/只有新建的工程/)
    await expect(
      respond({ kind: 'confirmBrief', version: 1, answers: { d1: '会', d9: 'x' } })
    ).rejects.toThrow(/找不到/)
    await expect(respond({ kind: 'confirmBrief', version: 1, commitments: [' '] })).rejects.toThrow(
      /至少/
    )
    const [brief] = (await readPmContract(dir)).briefs
    expect(brief.status).toBe('pending')
    expect(brief.decisions[0].answer).toBeUndefined()
  })

  it('作废的版本不能再确认，新版确认后旧版退役', async () => {
    await sendBrief()
    await respond({ kind: 'confirmBrief', version: 1 })
    await sendBrief({ ...BRIEF_ARGS, changes: ['新增击杀数'], change_affects_stages: [3] })
    await sendBrief({ ...BRIEF_ARGS, changes: ['改成第三人称'], change_affects_stages: [1] })
    await expect(respond({ kind: 'confirmBrief', version: 2 })).rejects.toThrow(/已作废/)
    await respond({ kind: 'confirmBrief', version: 3 })
    const contract = await readPmContract(dir)
    expect(contract.briefs.map((b) => b.status)).toEqual(['superseded', 'superseded', 'confirmed'])
  })
})

describe('阶段成果和交付', () => {
  it('签字点交了成果、甲方确认之后，后面的阶段才放行', async () => {
    await sendBrief()
    await respond({ kind: 'confirmBrief', version: 1 })
    await respond({ kind: 'answer', version: 1, decisionId: 'd1', answer: '会' })
    const report = createPmReportTool({ stateDir: dir, verdict: passed })
    const text = await report.execute('r', {
      stage: 1,
      done: ['竞技场'],
      how_to_check: '运行 L_Arena',
      evidence: ['arena.mp4']
    } as never)
    expect((text.content[0] as { text: string }).text).toContain('签字点')
    expect(pmWaitingOnClient(await readPmContract(dir))).toBe(true)

    const { tools } = fakeTeamTools()
    const send = gatePmTeamTools(tools, dir)[1]
    await expect(
      send.execute('s', { to: '程序', message: '回放', stage: 2 } as never)
    ).rejects.toThrow(/签字点/)

    await respond({ kind: 'report', reportId: 'r1', response: 'confirmed' })
    await expect(
      send.execute('s', { to: '程序', message: '回放', stage: 2 } as never)
    ).resolves.toBeDefined()
    expect(pmWaitingOnClient(await readPmContract(dir))).toBe(false)
  })

  it('交付要先过验收、带逐条结论；签收只对交付有效', async () => {
    await sendBrief()
    await respond({ kind: 'confirmBrief', version: 1 })
    const failing = createPmReportTool({
      stateDir: dir,
      verdict: async () => ({ verdict: 'fail', stale: false })
    })
    const final = {
      stage: 3,
      done: ['全部'],
      how_to_check: '打开 exe',
      evidence: ['build.zip'],
      final: true,
      checklist: [{ item: '竞技场', ok: true, evidence: '录屏 00:12' }]
    }
    await expect(failing.execute('f', final as never)).rejects.toThrow(/team_deliver/)

    const ok = createPmReportTool({ stateDir: dir, verdict: passed })
    await expect(ok.execute('f', { ...final, checklist: [] } as never)).rejects.toThrow(/checklist/)
    await ok.execute('f', final as never)
    await expect(
      respond({ kind: 'report', reportId: 'r1', response: 'signedOff' })
    ).resolves.toBeUndefined()
    expect((await readPmContract(dir)).reports[0].status).toBe('signedOff')
  })
})

describe('pm_ask', () => {
  it('确认前不能问；确认后挂到生效的确认单上，卡住受影响的阶段，交付闸放项目经理停下', async () => {
    const ask = createPmAskTool({ stateDir: dir, verdict: passed })
    const args = {
      question: '工程的引擎装不上插件，换到 5.8 吗',
      options: ['换到 5.8', '我自己装'],
      recommended: 0,
      affects_stages: [1, 2]
    }
    await sendBrief()
    await expect(ask.execute('a', args as never)).rejects.toThrow(/还没确认/)

    await respond({ kind: 'confirmBrief', version: 1, answers: { d1: '会' } })
    expect(pmWaitingOnClient(await readPmContract(dir))).toBe(false)
    const result = await ask.execute('a', args as never)
    expect((result.content[0] as { text: string }).text).toContain('阶段 1、2')

    const contract = await readPmContract(dir)
    expect(pmWaitingOnClient(contract)).toBe(true)
    const { tools } = fakeTeamTools()
    const send = gatePmTeamTools(tools, dir)[1]
    await expect(
      send.execute('s', { to: '程序', message: 'x', stage: 1 } as never)
    ).rejects.toThrow(/换到 5.8/)

    await respond({ kind: 'answer', version: 1, decisionId: 'd2', answer: '换到 5.8' })
    await expect(
      respond({ kind: 'answer', version: 1, decisionId: 'd2', answer: '我自己装' })
    ).rejects.toThrow(/已经回答过/)
    expect((await readPmContract(dir)).briefs[0].decisions[1].answer).toBe('换到 5.8')
    await expect(
      send.execute('s', { to: '程序', message: 'x', stage: 1 } as never)
    ).resolves.toBeDefined()
  })

  it('新版还在等确认时，生效那份上的问题照样能答；作废的旧版不能确认', async () => {
    await sendBrief({ ...BRIEF_ARGS, decisions: [] })
    await respond({ kind: 'confirmBrief', version: 1 })
    await createPmAskTool({ stateDir: dir, verdict: passed }).execute('a', {
      question: '换引擎吗',
      options: ['换', '不换'],
      affects_stages: [1]
    } as never)
    await sendBrief({
      ...BRIEF_ARGS,
      decisions: [],
      changes: ['加击杀数'],
      change_affects_stages: [2]
    })
    await expect(
      respond({ kind: 'answer', version: 1, decisionId: 'd1', answer: '换' })
    ).resolves.toBeUndefined()
    await expect(respond({ kind: 'confirmBrief', version: 1 })).rejects.toThrow(/已作废/)
  })
})

describe('交付闸提醒', () => {
  it('项目经理模式指向 pm_ask，制作人模式照旧', () => {
    expect(buildTeamNudge({ ...newTeamState('x', 'pm') })).toContain('pm_ask')
    expect(buildTeamNudge(newTeamState('x'))).not.toContain('pm_ask')
  })
})

describe('提示词', () => {
  it('项目经理那段讲确认单和签收，不讲「做到七八成」', () => {
    const text = buildProducerBrief({ objective: '做竞技场射击', workspaceDir: 'W', pm: true })
    expect(text).toContain('pm_brief')
    expect(text).toContain('pm_report')
    expect(text).not.toContain('70–80%')
  })

  it('验收员按承诺逐条判，底线照查', () => {
    const text = buildAcceptancePrompt({
      objective: 'x',
      report: 'r',
      howToPlay: 'h',
      commitments: ['回放上一轮的操作']
    })
    expect(text).toContain('回放上一轮的操作')
    expect(text).toContain('`godot_check` reports zero errors')
    expect(text).not.toContain('70–80% is the bar')
  })
})
