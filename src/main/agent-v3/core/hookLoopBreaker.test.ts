/** @vitest-environment node */
import { mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createModels } from '@earendil-works/pi-ai'
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall
} from '@earendil-works/pi-ai/providers/faux'
import { z } from 'zod'
import type { StreamFn } from '@earendil-works/pi-agent-core'
import { defineTool } from '../tools/defineTool'

const userData = vi.hoisted(() => ({ dir: '' }))
const resolveModel = vi.hoisted(() => vi.fn())
const buildTools = vi.hoisted(() => vi.fn(() => [] as unknown[]))
const runHook = vi.hoisted(() => vi.fn())
vi.mock('./streamFn', () => ({ resolveAgentModel: resolveModel }))
vi.mock('../tools/registry', () => ({ buildAllTools: buildTools }))
vi.mock('../tools/builtin/browser', () => ({ createBrowserTools: () => [] }))
vi.mock('../capabilities/skills', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../capabilities/skills')>()),
  applySkillLearningMode: (skills: unknown[]) => skills,
  discoverEnabledSkills: async () => [],
  buildSkillsSection: () => '',
  buildSkillLearningSection: () => ''
}))
vi.mock('../../appSettingsManager', () => ({
  appSettingsManager: { getSettings: () => ({ agentToolSearchEnabled: false }) }
}))
vi.mock('electron', () => ({ app: { getPath: () => userData.dir } }))
vi.mock('../capabilities/hooks/runner', () => ({ runHookCommand: runHook }))
vi.mock('./compactionCheckpoint', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./compactionCheckpoint')>()),
  loadCheckpoint: async () => null
}))

import { createUnrealAgent } from './createAgent'
import { MAX_IDENTICAL_FAILURES } from './loopBreaker'

const faux = fauxProvider({ tokensPerSecond: 100000 })
const models = createModels()
models.setProvider(faux.provider)
const write = vi.fn<(args: { path: string }) => Promise<{ text: string }>>(async () => ({
  text: 'written'
}))

beforeEach(() => {
  userData.dir = mkdtempSync(join(tmpdir(), 'hook-breaker-'))
  writeFileSync(
    join(userData.dir, 'hooks.json'),
    JSON.stringify({
      hooks: {
        PreToolUse: [
          { matcher: 'write_state', hooks: [{ type: 'command', command: 'node deny.js' }] }
        ]
      }
    })
  )
  runHook.mockReset()
  runHook.mockResolvedValue({
    exitCode: 2,
    stdout: '',
    stderr: '这个目录不许写',
    timedOut: false,
    aborted: false,
    truncated: false
  })
  write.mockClear()
  buildTools.mockReturnValue([
    defineTool({
      name: 'write_state',
      namespace: 'ue.material',
      risk: 'mutating',
      description: '修改材质',
      input: z.object({ path: z.string() }),
      execute: write
    })
  ])
  resolveModel.mockResolvedValue({
    selection: {
      providerId: 'faux',
      modelId: faux.getModel().id,
      role: 'agent',
      model: faux.getModel()
    },
    models,
    summaryModel: faux.getModel(),
    streamFn: ((model, context, options) =>
      models.streamSimple(model, context, options)) as StreamFn
  })
})

afterEach(() => {
  rmSync(userData.dir, { recursive: true, force: true })
})

describe('hook 拦下的调用计入熔断', () => {
  it('同一组参数被 hook 拦到上限后，回给模型的是熔断那句', async () => {
    const { agent } = await createUnrealAgent({
      sessionId: 'hook-breaker',
      ueConnected: true,
      skills: []
    })
    const attempts = MAX_IDENTICAL_FAILURES + 2
    faux.setResponses([
      ...Array.from({ length: attempts }, (_, i) =>
        fauxAssistantMessage([fauxToolCall('write_state', { path: '/Game/A' }, { id: `w${i}` })])
      ),
      fauxAssistantMessage('done')
    ])
    await agent.prompt('改材质')

    expect(write).not.toHaveBeenCalled()
    expect(runHook).toHaveBeenCalledTimes(attempts)
    const results = agent.state.messages
      .filter((m) => m.role === 'toolResult')
      .map((m) => JSON.stringify(m.content))
    expect(results).toHaveLength(attempts)
    expect(results[0]).toContain('这个目录不许写')
    expect(results[MAX_IDENTICAL_FAILURES]).toContain('不要再用这组参数重试')
  })

  it('被 hook 拦到上限之后，用户改好规则，同一个调用照常执行', async () => {
    const { agent } = await createUnrealAgent({
      sessionId: 'hook-fixed',
      ueConnected: true,
      skills: []
    })
    const attempts = MAX_IDENTICAL_FAILURES + 1
    faux.setResponses([
      ...Array.from({ length: attempts }, (_, i) =>
        fauxAssistantMessage([fauxToolCall('write_state', { path: '/Game/A' }, { id: `w${i}` })])
      ),
      fauxAssistantMessage('done')
    ])
    // 拦到上限之后，用户把误拦的规则改掉了
    runHook.mockImplementation(async () => ({
      exitCode: runHook.mock.calls.length <= MAX_IDENTICAL_FAILURES ? 2 : 0,
      stdout: '',
      stderr: '这个目录不许写',
      timedOut: false,
      aborted: false,
      truncated: false
    }))
    await agent.prompt('改材质')

    expect(write).toHaveBeenCalledTimes(1)
    expect(write.mock.calls[0]?.[0]).toEqual({ path: '/Game/A' })
  })

  it('执行失败到上限的那组参数，hook 改掉之后照常执行', async () => {
    const hookOk = { stdout: '', stderr: '', timedOut: false, aborted: false, truncated: false }
    runHook.mockReset()
    runHook.mockResolvedValue({ ...hookOk, exitCode: 0 })
    write.mockImplementation(async (args: { path: string }) => {
      if (args.path === '/Game/A') throw new Error('A 写不进去')
      return { text: 'written' }
    })
    const { agent } = await createUnrealAgent({
      sessionId: 'hook-rewrite',
      ueConnected: true,
      skills: []
    })
    faux.setResponses([
      ...Array.from({ length: MAX_IDENTICAL_FAILURES + 1 }, (_, i) =>
        fauxAssistantMessage([fauxToolCall('write_state', { path: '/Game/A' }, { id: `w${i}` })])
      ),
      fauxAssistantMessage('done')
    ])
    // A 失败到上限之后，用户加了一个把 A 改成 B 的 hook
    runHook.mockImplementation(async () =>
      write.mock.calls.length < MAX_IDENTICAL_FAILURES
        ? { ...hookOk, exitCode: 0 }
        : {
            ...hookOk,
            exitCode: 0,
            stdout: JSON.stringify({
              hookSpecificOutput: {
                hookEventName: 'PreToolUse',
                updatedInput: { path: '/Game/B' }
              }
            })
          }
    )
    await agent.prompt('改材质')

    expect(write).toHaveBeenCalledTimes(MAX_IDENTICAL_FAILURES + 1)
    expect(write.mock.calls.at(-1)?.[0]).toEqual({ path: '/Game/B' })
  })
})
