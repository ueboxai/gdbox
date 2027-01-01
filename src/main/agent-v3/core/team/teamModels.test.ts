import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../../ai/store', () => ({ readSettings: vi.fn() }))
// 体检缓存和履历的目录：二期的用例各指一个临时目录；其余用例也落在系统临时目录，别写进仓库
const paths = vi.hoisted(() => ({
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  dir: `${(require('node:os') as typeof import('node:os')).tmpdir()}/team-models-test-default`
}))
vi.mock('./teamSession', () => ({
  teamModelsDir: () => paths.dir,
  trackRecordFile: () => `${paths.dir}/track-record.jsonl`
}))
const findCatalogEntry = vi.hoisted(() => vi.fn())
vi.mock('../../../ai/catalog', () => ({ findCatalogEntry }))
const checkupChatModel = vi.hoisted(() => vi.fn())
vi.mock('../../../ai/probe', () => ({ checkupChatModel }))

import { teamModelCandidates, type TeamModel } from '../../../../shared/agentTeam'
import type { SubAgentResult } from '../../tools/builtin/task'
import { createTeamStore, type TeamStore } from './teamStore'
import { createTeamTools, type RunMemberInput, type TeamToolDeps } from './teamTools'
import {
  assignMemberModel,
  assignMemberThinking,
  describeCandidates,
  describeTrackRecords,
  loadTeamModels,
  pickModel,
  recordReopen,
  routeMember,
  type TeamModels
} from './teamModels'
import { createTrackRecord } from './trackRecord'
import { buildTeamStatus } from './teamStatus'

const CLAUDE: TeamModel = { providerId: 'anthropic', modelId: 'claude-opus-5-5' }
const DEEPSEEK: TeamModel = { providerId: 'deepseek', modelId: 'deepseek-chat' }
const GPT: TeamModel = { providerId: 'openai', modelId: 'gpt-6' }

const PROVIDERS = [
  {
    id: 'anthropic',
    displayName: 'Anthropic',
    kind: 'chat' as const,
    models: [
      {
        id: 'claude-opus-5-5',
        displayName: 'Claude Opus 5.5',
        supportsVision: true,
        contextWindow: 1_000_000
      }
    ]
  },
  {
    id: 'deepseek',
    displayName: 'DeepSeek',
    kind: 'chat' as const,
    models: [
      { id: 'deepseek-chat', displayName: 'DeepSeek V4', contextWindow: 128_000 },
      // 明确标了不能调工具：队员干活全靠工具，不进名单
      { id: 'deepseek-ocr', supportsTools: false }
    ]
  },
  { id: 'openai', displayName: 'OpenAI', kind: 'chat' as const, models: [{ id: 'gpt-6' }] },
  // 不是对话类来源：不进名单
  { id: 'img', displayName: '生图', kind: 'image' as const, models: [{ id: 'flux' }] }
]

describe('队员能用的模型', () => {
  it('只收对话类来源、去掉明确不能调工具的，顺序同设置页', () => {
    const list = teamModelCandidates(PROVIDERS)
    expect(list.map((c) => c.key)).toEqual([
      'anthropic/claude-opus-5-5',
      'deepseek/deepseek-chat',
      'openai/gpt-6'
    ])
    expect(list[0]).toMatchObject({
      name: 'Claude Opus 5.5',
      providerName: 'Anthropic',
      vision: true
    })
    // 没填能力位的按「不知道」留着，展示名缺省用 id
    expect(list[2]).toMatchObject({ name: 'gpt-6', vision: false })
  })

  it('用户标了优先的排最前并写进简历，标了不给队员用的不进名单', () => {
    const providers = [
      {
        ...PROVIDERS[0],
        models: [{ ...PROVIDERS[0].models[0], teamPreference: 'avoid' as const }]
      },
      PROVIDERS[1],
      { ...PROVIDERS[2], models: [{ id: 'gpt-6', teamPreference: 'prefer' as const }] }
    ]
    const list = teamModelCandidates(providers)
    expect(list.map((c) => c.key)).toEqual(['openai/gpt-6', 'deepseek/deepseek-chat'])
    expect(list[0].preferred).toBe(true)

    const lines = describeCandidates({
      candidates: list,
      producer: DEEPSEEK,
      isAvailable: async () => true
    }).split('\n')
    expect(lines[0]).toContain('用户指定优先用')
    expect(lines[1]).not.toContain('用户指定优先用')
  })

  it('派活时模型用不了：改用制作人的，不报错', async () => {
    const models: TeamModels = {
      candidates: teamModelCandidates(PROVIDERS),
      producer: CLAUDE,
      isAvailable: async (m) => m.providerId !== 'deepseek'
    }
    const base = { name: 'A', persona: 'a', readOnly: false, hiredAt: 1 }
    await expect(
      routeMember(models, { ...base, tier: 'strong', model: DEEPSEEK })
    ).resolves.toEqual({ used: CLAUDE, fellBack: true })
    await expect(routeMember(models, { ...base, tier: 'strong', model: GPT })).resolves.toEqual({
      pin: GPT,
      used: GPT,
      fellBack: false
    })
    // 老名册：strong 跟着制作人，fast 说不准是哪个
    await expect(routeMember(models, { ...base, tier: 'strong' })).resolves.toEqual({
      used: CLAUDE,
      fellBack: false
    })
    await expect(routeMember(models, { ...base, tier: 'fast' })).resolves.toEqual({
      fellBack: false
    })
  })
})

describe('外部调用方点名模型', () => {
  const models: TeamModels = {
    candidates: teamModelCandidates(PROVIDERS),
    isAvailable: async (m) => m.providerId !== 'deepseek'
  }

  it('按名单里的 id 认出模型', async () => {
    await expect(pickModel(models, ' openai/gpt-6 ')).resolves.toEqual(GPT)
  })

  it('点错名、点的用不了都报错，不悄悄换成别的', async () => {
    await expect(pickModel(models, 'gpt-6')).rejects.toThrow(
      '可选：anthropic/claude-opus-5-5、deepseek/deepseek-chat、openai/gpt-6'
    )
    await expect(pickModel(models, 'deepseek/deepseek-chat')).rejects.toThrow('现在用不了')
  })
})

describe('招人挑模型、派活用模型', () => {
  let dir: string
  let store: TeamStore
  let runs: RunMemberInput[]
  const ok = (text: string): SubAgentResult => ({ text, messageCount: 1 })

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'team-models-'))
    store = createTeamStore({ stateDir: join(dir, 'state'), workspaceDir: join(dir, 'ws') })
    await store.ensure()
    runs = []
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  function teamModels(over: Partial<TeamModels> = {}): TeamModels {
    return {
      candidates: teamModelCandidates(PROVIDERS),
      producer: CLAUDE,
      isAvailable: async () => true,
      ...over
    }
  }

  function tools(over: Partial<TeamToolDeps> = {}): {
    byName: Record<string, ReturnType<typeof createTeamTools>[number]>
    call: (name: string, args: unknown) => Promise<string>
  } {
    const list = createTeamTools({
      store,
      objective: '做一个跳台关卡',
      namespaces: ['ue.actor'],
      runMember: async (input) => {
        runs.push(input)
        return ok('好了')
      },
      runAcceptance: async () => 'VERDICT: PASS',
      ...over
    })
    const byName = Object.fromEntries(list.map((tool) => [tool.name, tool]))
    const call = async (name: string, args: unknown): Promise<string> => {
      const result = await byName[name]!.execute('call-1', args as never)
      return result.content.map((c) => ('text' in c ? c.text : '')).join('')
    }
    return { byName, call }
  }

  it('只有一个模型：参数里没有 model，新人钉成制作人的模型', async () => {
    const { byName, call } = tools({
      models: teamModels({ candidates: teamModelCandidates(PROVIDERS.slice(2, 3)), producer: GPT })
    })
    const schema = JSON.stringify(byName.team_hire!.parameters)
    expect(schema).not.toMatch(/model/)
    expect(byName.team_hire!.description).not.toMatch(/可用模型/)
    await expect(call('team_hire', { name: '搭建', role: '搭' })).resolves.toMatch(/已招入 搭建。/)
    expect(await store.findMember('搭建')).toMatchObject({ model: GPT, modelBy: 'producer' })
  })

  it('多个模型：说明里列出候选和事实，标出制作人自己用的', () => {
    const { byName } = tools({ models: teamModels() })
    const description = byName.team_hire!.description
    expect(description).toMatch(
      /- anthropic\/claude-opus-5-5：Claude Opus 5\.5（Anthropic，能看图，上下文 1M） ← 你自己用的/
    )
    expect(description).toMatch(
      /- deepseek\/deepseek-chat：DeepSeek V4（DeepSeek，看不了图，上下文 128k）\n/
    )
    expect(description).not.toMatch(/deepseek-ocr/)
  })

  it('挑了和制作人不同的模型要写理由；挑一样的不用', async () => {
    const { call } = tools({ models: teamModels() })
    await expect(
      call('team_hire', { name: '搭建', role: '搭', model: 'deepseek/deepseek-chat' })
    ).rejects.toThrow(/model_reason/)
    await expect(
      call('team_hire', {
        name: '搭建',
        role: '搭',
        model: 'deepseek/deepseek-chat',
        model_reason: '活多量大，用便宜的'
      })
    ).resolves.toMatch(/已招入 搭建（DeepSeek V4：活多量大，用便宜的）/)
    await expect(
      call('team_hire', { name: '策划', role: '想', model: 'anthropic/claude-opus-5-5' })
    ).resolves.toMatch(/已招入 策划（Claude Opus 5\.5）/)
    expect(await store.findMember('搭建')).toMatchObject({
      model: DEEPSEEK,
      modelReason: '活多量大，用便宜的',
      modelBy: 'producer'
    })
  })

  it('填了名单外的模型：报出可选的', async () => {
    const { call } = tools({ models: teamModels() })
    await expect(
      call('team_hire', { name: 'A', role: 'a', model: 'deepseek/deepseek-ocr', model_reason: 'x' })
    ).rejects.toThrow(/没有「deepseek\/deepseek-ocr」.*可选：anthropic\/claude-opus-5-5、deepseek/)
  })

  describe('思考档位', () => {
    // DeepSeek 只有 off / high，其余模型问不到（按「不知道」放行）
    const thinkingLevels: TeamModels['thinkingLevels'] = async (m) =>
      m.providerId === 'deepseek' ? ['off', 'high'] : undefined

    it('招人时钉上，派活带给队员；follow 清掉', async () => {
      const { call } = tools({ models: teamModels({ thinkingLevels }) })
      await expect(
        call('team_hire', { name: '策划', role: '想', thinking: 'xhigh' })
      ).resolves.toMatch(/已招入 策划（Claude Opus 5\.5；思考 xhigh）/)
      await call('team_send', { to: '策划', message: '出方案' })
      expect(runs[0]!.member.thinkingLevel).toBe('xhigh')
      // 改设定不提：不变
      await call('team_hire', { name: '策划', role: '想清楚' })
      expect((await store.findMember('策划'))?.thinkingLevel).toBe('xhigh')
      await call('team_hire', { name: '策划', role: '想清楚', thinking: 'follow' })
      expect((await store.findMember('策划'))?.thinkingLevel).toBeUndefined()
    })

    it('它的模型没有的档位：退回并列出有哪几档，不招', async () => {
      const { call } = tools({ models: teamModels({ thinkingLevels }) })
      await expect(
        call('team_hire', {
          name: '搭建',
          role: '搭',
          model: 'deepseek/deepseek-chat',
          model_reason: '量大',
          thinking: 'max'
        })
      ).rejects.toThrow('DeepSeek V4 没有「max」这一档思考。可选：auto、off、high、follow')
      expect(await store.findMember('搭建')).toBeUndefined()
    })

    it('换了模型而新模型没有原来那一档：清掉，回执里说', async () => {
      const { call } = tools({ models: teamModels({ thinkingLevels }) })
      await call('team_hire', { name: '搭建', role: '搭', thinking: 'max' })
      await expect(
        call('team_hire', {
          name: '搭建',
          role: '搭',
          model: 'deepseek/deepseek-chat',
          model_reason: '量大'
        })
      ).resolves.toMatch(/它原来的思考档位 max 新模型没有，已改回跟团队那一档/)
      expect((await store.findMember('搭建'))?.thinkingLevel).toBeUndefined()
    })

    it('用户在任务板上定：模型没有的不收；null 清掉；换模型时没有的那一档清掉', async () => {
      await store.putMember({
        name: '搭建',
        persona: 'a',
        tier: 'strong',
        model: DEEPSEEK,
        readOnly: false,
        hiredAt: 1
      })
      await expect(
        assignMemberThinking(store, '搭建', 'max', thinkingLevels)
      ).resolves.toMatchObject({ success: false })
      await expect(assignMemberThinking(store, '没这人', 'high')).resolves.toMatchObject({
        success: false
      })
      await expect(assignMemberThinking(store, '搭建', 'high', thinkingLevels)).resolves.toEqual({
        success: true
      })
      expect((await store.findMember('搭建'))?.thinkingLevel).toBe('high')
      await assignMemberThinking(store, '搭建', null, thinkingLevels)
      expect((await store.findMember('搭建'))?.thinkingLevel).toBeUndefined()

      // GPT 只有 low：从 DeepSeek 的 high 换过去就清掉
      await assignMemberThinking(store, '搭建', 'high', thinkingLevels)
      await assignMemberModel(
        store,
        teamModelCandidates(PROVIDERS),
        '搭建',
        GPT,
        undefined,
        async () => ['low']
      )
      expect(await store.findMember('搭建')).toMatchObject({ model: GPT })
      expect((await store.findMember('搭建'))?.thinkingLevel).toBeUndefined()
    })

    it('team_status 的名册行带上档位', async () => {
      await store.putMember({
        name: '策划',
        persona: 'a',
        tier: 'strong',
        model: CLAUDE,
        thinkingLevel: 'high',
        readOnly: false,
        hiredAt: 1
      })
      const text = await buildTeamStatus({ store, models: teamModels(), sessionId: 's1' })
      expect(text).toContain('- 策划（Claude Opus 5.5，思考 high）：空闲')
    })
  })

  it('改设定不提模型：模型、理由、谁定的都不变', async () => {
    const { call } = tools({ models: teamModels() })
    await store.putMember({
      name: '审核',
      persona: '旧',
      tier: 'strong',
      model: GPT,
      modelBy: 'user',
      readOnly: true,
      hiredAt: 1
    })
    await expect(call('team_hire', { name: '审核', role: '新', read_only: true })).resolves.toMatch(
      /已更新 审核（gpt-6，用户定的；只读）/
    )
    expect(await store.findMember('审核')).toMatchObject({
      persona: '新',
      model: GPT,
      modelBy: 'user',
      hiredAt: 1
    })
  })

  it('用户换了制作人的模型，已招的队员不跟着换', async () => {
    const first = tools({ models: teamModels() })
    await first.call('team_hire', { name: '搭建', role: '搭' })
    const later = tools({ models: teamModels({ producer: GPT }) })
    await later.call('team_send', { to: '搭建', message: '搭一段' })
    expect(runs[0]!.pin).toEqual(CLAUDE)
  })

  it('派活钉上它的模型，回话抬头说是谁干的，并记进账', async () => {
    const { call } = tools({ models: teamModels() })
    await store.putMember({
      name: '搭建',
      persona: 'a',
      tier: 'strong',
      model: DEEPSEEK,
      readOnly: false,
      hiredAt: 1
    })
    await expect(call('team_send', { to: '搭建', message: '搭一段\n细节' })).resolves.toMatch(
      /^搭建（DeepSeek V4） 回话：\n好了/
    )
    expect(runs[0]!.pin).toEqual(DEEPSEEK)
    expect(await store.activity()).toEqual([
      expect.objectContaining({ who: '搭建', what: '搭一段', model: DEEPSEEK })
    ])
  })

  it('它的模型用不了：不钉，这件活用制作人的，回话里说一声', async () => {
    const { call } = tools({
      models: teamModels({ isAvailable: async (m) => m.providerId !== 'deepseek' })
    })
    await store.putMember({
      name: '搭建',
      persona: 'a',
      tier: 'strong',
      model: DEEPSEEK,
      readOnly: false,
      hiredAt: 1
    })
    await expect(call('team_send', { to: '搭建', message: '搭' })).resolves.toMatch(
      /^搭建（它的模型 DeepSeek V4 现在用不了，这件活改用你的模型） 回话：/
    )
    expect(runs[0]!.pin).toBeUndefined()
    expect((await store.activity())[0]!.model).toEqual(CLAUDE)
  })

  it('排队期间用户换了模型：轮到它时用新的', async () => {
    let release: () => void = () => undefined
    const gate = new Promise<void>((resolve) => (release = resolve))
    const { call } = tools({
      models: teamModels(),
      runMember: async (input) => {
        runs.push(input)
        if (runs.length === 1) await gate
        return ok('好了')
      }
    })
    await store.putMember({
      name: '搭建',
      persona: 'a',
      tier: 'strong',
      model: DEEPSEEK,
      readOnly: false,
      hiredAt: 1
    })
    const first = call('team_send', { to: '搭建', message: '一' })
    const second = call('team_send', { to: '搭建', message: '二' })
    await new Promise((r) => setTimeout(r, 10))
    const member = (await store.findMember('搭建'))!
    await store.putMember({ ...member, model: GPT, modelBy: 'user' })
    release()
    await Promise.all([first, second])
    expect(runs.map((r) => r.pin)).toEqual([DEEPSEEK, GPT])
  })
})

describe('team_status 的名册', () => {
  let dir: string
  let store: TeamStore

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'team-models-status-'))
    store = createTeamStore({ stateDir: join(dir, 'state'), workspaceDir: join(dir, 'ws') })
    await store.ensure()
    await store.putMember({
      name: '审核',
      persona: 'a',
      tier: 'strong',
      model: GPT,
      modelBy: 'user',
      readOnly: true,
      hiredAt: 1
    })
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  it('标出各自用哪个模型、哪个是用户定的；只有一个模型时不标', async () => {
    const models: TeamModels = {
      candidates: teamModelCandidates(PROVIDERS),
      producer: CLAUDE,
      isAvailable: async () => true
    }
    await expect(buildTeamStatus({ store, sessionId: 's1', models })).resolves.toMatch(
      /- 审核（gpt-6，用户定的）：空闲/
    )
    await expect(
      buildTeamStatus({
        store,
        sessionId: 's1',
        models: { ...models, candidates: models.candidates.slice(0, 1) }
      })
    ).resolves.toMatch(/- 审核：空闲/)
  })
})

describe('用户在任务板上换模型', () => {
  let dir: string
  let store: TeamStore
  const candidates = teamModelCandidates(PROVIDERS)

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'team-models-assign-'))
    store = createTeamStore({ stateDir: join(dir, 'state'), workspaceDir: join(dir, 'ws') })
    await store.ensure()
    await store.putMember({
      name: '搭建',
      persona: 'a',
      tier: 'strong',
      model: DEEPSEEK,
      modelReason: '活多量大',
      modelBy: 'producer',
      readOnly: false,
      hiredAt: 1
    })
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  it('记成用户定的，清掉制作人原来的理由', async () => {
    await expect(assignMemberModel(store, candidates, '搭建', GPT)).resolves.toEqual({
      success: true
    })
    const member = await store.findMember('搭建')
    expect(member).toMatchObject({ model: GPT, modelBy: 'user' })
    expect(member?.modelReason).toBeUndefined()
  })

  it('名单外的模型、不存在的队员都拒掉，名册不动', async () => {
    await expect(
      assignMemberModel(store, candidates, '搭建', {
        providerId: 'deepseek',
        modelId: 'deepseek-ocr'
      })
    ).resolves.toMatchObject({ success: false })
    await expect(assignMemberModel(store, candidates, '没这人', GPT)).resolves.toMatchObject({
      success: false
    })
    expect(await store.findMember('搭建')).toMatchObject({ model: DEEPSEEK, modelBy: 'producer' })
  })

  it('和另一个 store 实例同时改名册：两边的改动都在', async () => {
    const other = createTeamStore({ stateDir: join(dir, 'state'), workspaceDir: join(dir, 'ws') })
    await Promise.all([
      assignMemberModel(store, candidates, '搭建', GPT),
      other.putMember({ name: '审核', persona: 'b', tier: 'strong', readOnly: true, hiredAt: 2 })
    ])
    const roster = await store.roster()
    expect(roster.map((m) => m.name).sort()).toEqual(['审核', '搭建'])
    expect(roster.find((m) => m.name === '搭建')?.model).toEqual(GPT)
  })
})

describe('候选名单的 id', () => {
  it('来源和模型 id 拼出来撞上时加序号，两个都留着', () => {
    const list = teamModelCandidates([
      { id: 'or', kind: 'chat', models: [{ id: 'x/y' }] },
      { id: 'or/x', kind: 'chat', models: [{ id: 'y' }] }
    ])
    expect(list.map((c) => [c.providerId, c.modelId, c.key])).toEqual([
      ['or', 'x/y', 'or/x/y'],
      ['or/x', 'y', 'or/x/y#2']
    ])
  })
})

describe('派活时能不能用，和任务板同一条规矩', () => {
  it('标了不能调工具的模型算用不了', async () => {
    const { readSettings } = await import('../../../ai/store')
    vi.mocked(readSettings).mockResolvedValue({
      version: 1,
      roles: {},
      providers: [
        {
          id: 'deepseek',
          displayName: 'DeepSeek',
          kind: 'chat',
          models: [{ id: 'deepseek-chat' }, { id: 'deepseek-ocr', supportsTools: false }]
        }
      ]
    } as never)
    const models = (await loadTeamModels(CLAUDE))!
    await expect(models.isAvailable(DEEPSEEK)).resolves.toBe(true)
    await expect(
      models.isAvailable({ providerId: 'deepseek', modelId: 'deepseek-ocr' })
    ).resolves.toBe(false)
    await expect(models.isAvailable(GPT)).resolves.toBe(false)
  })
})

describe('二期：简历、体检、履历', () => {
  let dir: string
  let store: TeamStore
  let runs: RunMemberInput[]

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'team-models-p2-'))
    paths.dir = join(dir, 'team-models')
    store = createTeamStore({ stateDir: join(dir, 'state'), workspaceDir: join(dir, 'ws') })
    await store.ensure()
    runs = []
    findCatalogEntry.mockReset()
    checkupChatModel.mockReset()
    const { readSettings } = await import('../../../ai/store')
    vi.mocked(readSettings).mockResolvedValue({
      version: 1,
      roles: {},
      providers: [
        { ...PROVIDERS[0], baseUrl: 'https://api.anthropic.com' },
        { ...PROVIDERS[1], baseUrl: 'https://my-proxy.example/v1' },
        { ...PROVIDERS[2], baseUrl: 'https://api.openai.com/v1' }
      ]
    } as never)
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  function tools(
    models: TeamModels,
    run?: TeamToolDeps['runMember']
  ): (name: string, args: unknown) => Promise<string> {
    const list = createTeamTools({
      store,
      objective: '做一个跳台关卡',
      namespaces: ['ue.actor'],
      models,
      runMember:
        run ??
        (async (input) => {
          runs.push(input)
          return { text: '好了', messageCount: 1 }
        }),
      runAcceptance: async () => 'VERDICT: PASS'
    })
    const byName = Object.fromEntries(list.map((tool) => [tool.name, tool]))
    return async (name, args) => {
      const result = await byName[name]!.execute('call-1', args as never)
      return result.content.map((c) => ('text' in c ? c.text : '')).join('')
    }
  }

  it('标价只认直连官方的：地址和内置目录对不上的（中转网关）不标', async () => {
    findCatalogEntry.mockImplementation((id: string) =>
      id === 'anthropic'
        ? {
            baseUrl: 'https://api.anthropic.com',
            models: [{ id: 'claude-opus-5-5', cost: { input: 5, output: 25 } }]
          }
        : id === 'deepseek'
          ? {
              baseUrl: 'https://api.deepseek.com',
              models: [{ id: 'deepseek-chat', cost: { input: 0.3, output: 1.2 } }]
            }
          : undefined
    )
    const models = (await loadTeamModels(CLAUDE))!
    expect(models.candidates.map((c) => c.price)).toEqual([
      { input: 5, output: 25 },
      undefined,
      undefined
    ])
    expect(describeCandidates(models)).toContain(
      'Claude Opus 5.5（Anthropic，能看图，上下文 1M，官方标价 $5/$25 每百万 token（输入/输出）） ← 你自己用的'
    )
  })

  it('履历和体检没过的原因另列一份，每次现读', async () => {
    const record = createTrackRecord(join(paths.dir, 'track-record.jsonl'))
    await record.add({ kind: 'task', at: 1, model: DEEPSEEK, roleType: '搭建', outcome: 'done' })
    await record.add({ kind: 'reopened', at: 2, model: DEEPSEEK, roleType: '搭建' })
    checkupChatModel.mockResolvedValue({ at: 3, reachable: true, tools: 'fail' })
    const first = (await loadTeamModels(CLAUDE))!
    await first.checkup!(GPT)
    const models = (await loadTeamModels(CLAUDE))!
    // 两样都没有的（制作人自己那个）不列
    expect((await describeTrackRecords(models)).split('\n')).toEqual([
      '- deepseek/deepseek-chat：在用户项目里：搭建 1 件（被用户打回 1）',
      '- openai/gpt-6：体检没过：让它调一个工具，两次都没调'
    ])
    // 同一轮里又交回一件：不用重建 agent 就看得到
    await models.record!({ kind: 'task', model: DEEPSEEK, roleType: '搭建', outcome: 'done' })
    expect(await describeTrackRecords(models)).toContain('搭建 2 件（被用户打回 1）')
  })

  it('履历读不出来：照样列体检问题，不报错', async () => {
    const text = await describeTrackRecords({
      candidates: teamModelCandidates(PROVIDERS),
      isAvailable: async () => true,
      knownCheckup: (m) =>
        m.providerId === 'openai' ? { at: 1, reachable: true, tools: 'fail' } : undefined,
      records: async () => {
        throw new Error('EBUSY')
      }
    })
    expect(text).toBe('- openai/gpt-6：体检没过：让它调一个工具，两次都没调')
  })

  it('招人挑了体检没过的模型：拒掉、说清原因，名册不动；挑制作人自己那个不体检', async () => {
    checkupChatModel.mockResolvedValue({ at: 1, reachable: true, tools: 'fail' })
    const call = tools((await loadTeamModels(CLAUDE))!)
    await expect(
      call('team_hire', { name: '审核', role: '查', model: 'openai/gpt-6', model_reason: '换一家' })
    ).rejects.toThrow('gpt-6 入职体检没过：让它调一个工具，两次都没调。换一个模型')
    expect(await store.findMember('审核')).toBeUndefined()
    await call('team_hire', { name: '策划', role: '想', model: 'anthropic/claude-opus-5-5' })
    expect(checkupChatModel).toHaveBeenCalledOnce()
  })

  it('岗位类型记在名册上；交回来、没干完都记进履历，带上类型和实际用的模型', async () => {
    checkupChatModel.mockResolvedValue({ at: 1, reachable: true, tools: 'ok' })
    let fail = false
    const call = tools((await loadTeamModels(CLAUDE))!, async () => {
      if (fail) throw new Error('stopped')
      return { text: '好了', messageCount: 1 }
    })
    await call('team_hire', {
      name: '搭建',
      role: '搭',
      role_type: '搭建',
      model: 'deepseek/deepseek-chat',
      model_reason: '量大'
    })
    expect(await store.findMember('搭建')).toMatchObject({ roleType: '搭建' })
    // 改设定不提类型：类型不变
    await call('team_hire', { name: '搭建', role: '搭得更快' })
    expect(await store.findMember('搭建')).toMatchObject({ roleType: '搭建' })

    await call('team_send', { to: '搭建', message: '一' })
    fail = true
    await expect(call('team_send', { to: '搭建', message: '二' })).rejects.toThrow('stopped')
    await new Promise((r) => setTimeout(r, 20))
    const entries = await createTrackRecord(join(paths.dir, 'track-record.jsonl')).all()
    expect(entries).toEqual([
      expect.objectContaining({ kind: 'task', model: DEEPSEEK, roleType: '搭建', outcome: 'done' }),
      expect.objectContaining({
        kind: 'task',
        model: DEEPSEEK,
        roleType: '搭建',
        outcome: 'unfinished'
      })
    ])
  })

  it('用户打回一件活：记到当时干这件活的模型头上，不是它现在的模型', async () => {
    await store.putMember({
      name: '搭建',
      persona: 'a',
      tier: 'strong',
      model: GPT,
      roleType: '搭建',
      readOnly: false,
      hiredAt: 1
    })
    await store.recordActivity({
      who: '搭建',
      what: '搭',
      writes: '',
      model: DEEPSEEK,
      project: 'D:/A'
    })
    await store.patchBoard([{ id: 't1', title: '灰盒', owner: '搭建', status: 'done' }])
    await store.patchBoard([{ id: 't2', title: '没人管的', status: 'done' }])
    const added: unknown[] = []
    const add = async (entry: unknown): Promise<void> => {
      added.push(entry)
    }
    await recordReopen(store, 't1', add, () => 9)
    await recordReopen(store, 't2', add, () => 9)
    await recordReopen(store, 'nope', add, () => 9)
    expect(added).toEqual([
      { kind: 'reopened', at: 9, model: DEEPSEEK, roleType: '搭建', project: 'D:/A' }
    ])
  })

  it('用户在任务板上换模型：体检没过就不换，带回结论', async () => {
    await store.putMember({
      name: '审核',
      persona: 'a',
      tier: 'strong',
      model: CLAUDE,
      readOnly: true,
      hiredAt: 1
    })
    const candidates = teamModelCandidates(PROVIDERS)
    const failed = {
      at: 1,
      reachable: false,
      tools: 'fail' as const,
      failure: { code: 'unauthorized' as const }
    }
    await expect(
      assignMemberModel(store, candidates, '审核', GPT, async () => failed)
    ).resolves.toEqual({
      success: false,
      error: expect.stringContaining('体检没过'),
      checkup: failed
    })
    expect((await store.findMember('审核'))?.model).toEqual(CLAUDE)
    await expect(
      assignMemberModel(store, candidates, '审核', GPT, async () => ({
        at: 1,
        reachable: true,
        tools: 'ok'
      }))
    ).resolves.toEqual({ success: true })
  })
})
