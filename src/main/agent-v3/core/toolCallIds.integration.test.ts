/** @vitest-environment node */
import { mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createModels, type Model } from '@earendil-works/pi-ai'
import { streamSimple as streamAnthropic } from '@earendil-works/pi-ai/api/anthropic-messages'
import { streamSimple as streamResponses } from '@earendil-works/pi-ai/api/openai-responses'
import type { AgentMessage, StreamFn } from '@earendil-works/pi-agent-core'

const userData = vi.hoisted(() => ({ dir: '' }))
const resolveModel = vi.hoisted(() => vi.fn())
vi.mock('./streamFn', () => ({ resolveAgentModel: resolveModel }))
vi.mock('../tools/registry', () => ({ buildAllTools: () => [] }))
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
vi.mock('./compactionCheckpoint', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./compactionCheckpoint')>()),
  loadCheckpoint: async () => null
}))

import { createUnrealAgent } from './createAgent'

beforeAll(() => {
  userData.dir = mkdtempSync(join(tmpdir(), 'tool-call-ids-'))
})
afterAll(() => {
  rmSync(userData.dir, { recursive: true, force: true })
})

const usage = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 0,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 }
}

/** 带着这两次调用的历史发一句话，返回 pi 组好的请求体。不联网。 */
async function requestBody(
  api: 'anthropic-messages' | 'openai-responses',
  ids: [string, string],
  fromOtherModel = false
): Promise<Record<string, unknown>> {
  const model = {
    id: 'test-model',
    name: 'test-model',
    api,
    provider: 'relay',
    baseUrl: 'http://127.0.0.1:1',
    reasoning: false,
    input: ['text'],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 200000,
    maxTokens: 4096
  } as unknown as Model<never>
  let body: Record<string, unknown> | undefined
  const stream = (api === 'anthropic-messages' ? streamAnthropic : streamResponses) as StreamFn
  resolveModel.mockResolvedValue({
    selection: { providerId: 'relay', modelId: model.id, role: 'agent', model },
    models: createModels(),
    summaryModel: model,
    streamFn: ((target, context, options) =>
      stream(target, context, {
        ...options,
        apiKey: 'sk-test-key',
        onPayload: (payload) => {
          body = structuredClone(payload) as Record<string, unknown>
          throw new Error('stop before network')
        }
      })) as StreamFn
  })

  const { agent } = await createUnrealAgent({
    sessionId: `dup-${api}`,
    ueConnected: false,
    skills: []
  })
  agent.state.messages = [
    { role: 'user', content: '看两个文件', timestamp: 0 },
    ...ids.flatMap((id, i) => [
      {
        role: 'assistant',
        content: [{ type: 'toolCall', id, name: 'read', arguments: { file: i } }],
        api: fromOtherModel ? 'openai-completions' : api,
        provider: fromOtherModel ? 'other' : model.provider,
        model: fromOtherModel ? 'previous-model' : model.id,
        usage,
        stopReason: 'toolUse',
        timestamp: 0
      },
      {
        role: 'toolResult',
        toolCallId: id,
        toolName: 'read',
        content: [{ type: 'text', text: `文件 ${i}` }],
        isError: false,
        timestamp: 0
      }
    ])
  ] as unknown as AgentMessage[]
  await agent.prompt('继续')

  if (!body) throw new Error('没有组出请求体')
  return body
}

describe('历史里有重复的工具调用 ID 时，实际发出的请求', () => {
  it('Claude：tool_use 的 id 各不相同，结果对得上', async () => {
    const body = await requestBody('anthropic-messages', ['toolu_1', 'toolu_1'])
    const blocks = (body.messages as { content: unknown }[]).flatMap((message) =>
      Array.isArray(message.content)
        ? (message.content as { type: string; id?: string; tool_use_id?: string }[])
        : []
    )
    const uses = blocks.filter((b) => b.type === 'tool_use').map((b) => b.id)
    const results = blocks.filter((b) => b.type === 'tool_result').map((b) => b.tool_use_id)

    expect(uses).toEqual(['toolu_1', 'toolu_1_dup2'])
    expect(results).toEqual(uses)
  })

  it.each([
    ['read:1', 'read_1'],
    ['read_1', 'read:1'],
    ['call_1|fc_a', 'call_1_fc_a'],
    ['x'.repeat(64) + '1', 'x'.repeat(64) + '2']
  ])('切到 Claude 后，替换字符或截断也不会让 %s 和 %s 重名', async (first, second) => {
    const body = await requestBody('anthropic-messages', [first, second], true)
    const blocks = (body.messages as { content: unknown }[]).flatMap((message) =>
      Array.isArray(message.content)
        ? (message.content as {
            type: string
            id?: string
            tool_use_id?: string
            is_error?: boolean
          }[])
        : []
    )
    const calls = blocks.filter((b) => b.type === 'tool_use').map((b) => b.id)
    const results = blocks.filter((b) => b.type === 'tool_result')
    expect(new Set(calls).size).toBe(2)
    expect(results.map((b) => b.tool_use_id)).toEqual(calls)
    expect(results.some((b) => b.is_error)).toBe(false)
  })

  it('Responses：call_id 各不相同，换过的调用不带编造的 item id', async () => {
    const body = await requestBody('openai-responses', ['call_1|fc_a', 'call_1|fc_b'])
    const input = body.input as { type?: string; id?: string; call_id?: string }[]
    const calls = input.filter((item) => item.type === 'function_call')
    const outputs = input.filter((item) => item.type === 'function_call_output')

    expect(calls.map((c) => c.call_id)).toEqual(['call_1', 'call_1_dup2'])
    expect(calls.map((c) => c.id)).toEqual(['fc_a', undefined])
    expect(outputs.map((o) => o.call_id)).toEqual(['call_1', 'call_1_dup2'])
  })
})
