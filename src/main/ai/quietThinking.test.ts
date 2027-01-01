/** @vitest-environment node */
import { expect, it } from 'vitest'
import type { Api, Model, TranscriptContext } from '@earendil-works/pi-ai'
import { streamSimple } from '@earendil-works/pi-ai/api/anthropic-messages'
import { getBuiltinModel } from '@earendil-works/pi-ai/providers/all'

import { quietest } from './quietThinking'

/** 让装着的 pi 真拼一次请求体，拼完就掐断，不联网 */
async function payloadOf(model: Model<Api>): Promise<Record<string, unknown>> {
  let payload: Record<string, unknown> = {}
  const level = quietest(model)
  await streamSimple(
    model as never,
    { messages: [{ role: 'user', content: '在吗', timestamp: 0 }] } as unknown as TranscriptContext,
    {
      apiKey: 'test',
      ...(level ? { reasoning: level } : {}),
      onPayload: (built: unknown) => {
        payload = built as Record<string, unknown>
        throw new Error('stop')
      }
    }
  ).result()
  return payload
}

it.each(['claude-haiku-4-5', 'claude-sonnet-4-6'])(
  '%s：真的关掉思考，输出上限是有效数字',
  async (id) => {
    const payload = await payloadOf(getBuiltinModel('anthropic', id as never) as Model<Api>)
    expect(payload.thinking).toEqual({ type: 'disabled' })
    expect(payload.max_tokens).toBeGreaterThan(0)
  }
)

it('关不掉思考的 Claude 用最低档，不发 disabled', async () => {
  const sonnet = getBuiltinModel('anthropic', 'claude-sonnet-4-6' as never) as Model<Api>
  const payload = await payloadOf({
    ...sonnet,
    thinkingLevelMap: { ...sonnet.thinkingLevelMap, off: null }
  })
  expect(payload.thinking).toMatchObject({ type: 'adaptive' })
  expect(payload.output_config).toEqual({ effort: 'low' })
})
