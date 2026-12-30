import { createModels, type Context } from '@earendil-works/pi-ai'
import { describe, expect, it, vi } from 'vitest'

vi.mock('../../ai/credentials', () => ({
  // pi 从令牌里解账号 id，给一个形状对的假令牌
  resolveRequestAuth: async () => ({
    apiKey: `h.${Buffer.from(
      JSON.stringify({ 'https://api.openai.com/auth': { chatgpt_account_id: 'acc' } })
    ).toString('base64')}.s`
  })
}))
vi.mock('../../ai/store', () => ({ readSettings: async () => ({ providers: [], roles: {} }) }))

import type { ProviderConfig } from '../../ai/types'
import { moveInstructionsIntoInput } from './codexPromptCache'
import { toPiProvider } from './piModel'

const codex: ProviderConfig = {
  id: 'chatgpt',
  displayName: 'Codex',
  kind: 'chat',
  protocol: 'openai-codex-responses',
  baseUrl: 'https://chatgpt.com/backend-api/codex',
  apiKey: { kind: 'none' },
  models: [{ id: 'gpt-6.2-sol' }]
}

interface CodexBody {
  instructions?: string
  input: { role?: string; content?: { text?: string }[] }[]
  service_tier?: string
  prompt_cache_key?: string
}

const developer = (text: string): object => ({
  type: 'message',
  role: 'developer',
  content: [{ type: 'input_text', text }]
})

/** 走盒子真实的 provider，记下 pi 真正要发的请求体，在联网前停下 */
async function sentBody(
  method: 'stream' | 'streamSimple',
  onPayload?: (payload: unknown) => unknown
): Promise<{ seen: CodexBody; sent: CodexBody }> {
  const models = createModels()
  models.setProvider(toPiProvider(codex))
  const model = models.getModel('chatgpt', 'gpt-6.2-sol')!
  const context = {
    systemPrompt: '你是 GDBox',
    messages: [{ role: 'user', content: '你好', timestamp: 0 }]
  } as unknown as Context

  let seen: CodexBody | undefined
  let sent: CodexBody | undefined
  const events = models[method](model, context, {
    sessionId: 's1',
    transport: 'sse',
    maxRetries: 0,
    onPayload: (payload: unknown) => {
      seen = payload as CodexBody
      return onPayload?.(payload)
    },
    fetch: async (_input: unknown, init?: RequestInit) => {
      const headers = new Headers(init?.headers)
      const raw = Buffer.from(init?.body as Uint8Array | string)
      const { zstdDecompressSync } = await import('node:zlib')
      const text = headers.get('content-encoding') === 'zstd' ? zstdDecompressSync(raw) : raw
      sent = JSON.parse(text.toString())
      return new Response('{"error":{"message":"stop"}}', { status: 400 })
    }
  } as never)
  for await (const event of events) if (event.type === 'error') break
  expect(sent).toBeDefined()
  return { seen: seen!, sent: sent! }
}

describe('Codex 的系统提示词放进可缓存的位置', () => {
  it.each(['stream', 'streamSimple'] as const)(
    '%s 发出去的请求：系统提示词是 input 第一条，顶层没有 instructions',
    async (method) => {
      const { seen, sent } = await sentBody(method)

      expect(sent).not.toHaveProperty('instructions')
      expect(sent.input[0]).toEqual(developer('你是 GDBox'))
      expect(sent.input[1].role).toBe('user')
      expect(sent.input).toHaveLength(2)
      expect(sent.prompt_cache_key).toBe('s1')
      // 诊断看到的就是发出去的那份
      expect(seen).toEqual(sent)
    }
  )

  it('调用方在 onPayload 里改的字段照样生效（快速模式）', async () => {
    const { sent } = await sentBody('streamSimple', (payload) => ({
      ...(payload as object),
      service_tier: 'priority'
    }))

    expect(sent.service_tier).toBe('priority')
    expect(sent).not.toHaveProperty('instructions')
    expect(sent.input[0]).toEqual(developer('你是 GDBox'))
  })

  it('没有 instructions 的请求体原样返回', () => {
    const body = { input: [developer('已经在里面了')] }
    expect(moveInstructionsIntoInput(body)).toBe(body)
  })
})
