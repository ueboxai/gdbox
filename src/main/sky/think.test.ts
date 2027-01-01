/** @vitest-environment node */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { SkyFrame } from '../../shared/sky'
import { ViewRevoked } from './contracts'
import { createSkyEye } from './eye'
import { SkyMind, type MindCache } from './think'

type Answer = { ms: number; later?: number; text?: string; error?: string; hang?: boolean }
let answers: Record<string, Answer>
const asked: { model: string; image: boolean; probe: boolean }[] = []

vi.mock('../ai/store', () => ({
  readSettings: async () => ({
    roles: { chat: { providerId: 'p', modelId: 'slow' } },
    providers: [
      {
        id: 'p',
        kind: 'chat',
        baseUrl: 'https://example.com',
        models: ['slow', 'claude-haiku-5-5', 'deepseek-flash'].map((id) => ({
          id,
          supportsVision: true
        }))
      }
    ]
  })
}))
vi.mock('../ai/piCompletion', () => ({
  assistantMessage: vi.fn(),
  resolveModel: (_provider: unknown, id: string) => ({
    model: { id, api: 'openai-completions' },
    models: {
      streamSimple: (
        _model: unknown,
        context: { systemPrompt: string; messages: { content: unknown }[] },
        { signal }: { signal: AbortSignal }
      ) => {
        const { ms, text, error, later, hang } = answers[id]
        if (later !== undefined) answers[id] = { ms: later, text }
        const content = JSON.stringify(context.messages.at(-1)!.content)
        if (content.includes('在吗')) expect(context.systemPrompt).not.toContain('提示')
        asked.push({
          model: id,
          image: content.includes('image/jpeg'),
          probe: content.includes('在吗')
        })
        const wait = new Promise<void>((resolve) => {
          setTimeout(resolve, ms)
          signal.addEventListener('abort', () => resolve())
        })
        return {
          async *[Symbol.asyncIterator]() {
            await wait
            if (text && !signal.aborted) yield { type: 'text_delta', delta: text }
            if (hang) {
              await new Promise((resolve) => signal.addEventListener('abort', resolve))
            }
          },
          result: async () => ({
            stopReason: error ? 'error' : signal.aborted ? 'aborted' : 'stop',
            errorMessage: error
          })
        }
      }
    }
  })
}))

const frame = { jpeg: new Uint8Array([1]) } as SkyFrame
const screen = { x: 0, y: 0, width: 1, height: 1 }
const say = 'say "在"\ndone\n'
async function reply(mind: SkyMind, picture?: SkyFrame): Promise<string> {
  let text = ''
  const request = {
    messages: [{ role: 'user' as const, text: '圈出碰撞', frame: picture }],
    signal: new AbortController().signal
  }
  for await (const delta of mind.think(request)) text += delta
  return text
}
const open = async (cache?: MindCache): Promise<SkyMind> => {
  const mind = new SkyMind(() => '提示', cache)
  await mind.open(undefined, new AbortController().signal)
  return mind
}

afterEach(() => void vi.useRealTimers())

beforeEach(() => {
  asked.length = 0
  answers = {
    slow: { ms: 200, text: say },
    'claude-haiku-5-5': { ms: 5, text: '你好，我是助手。\n' },
    'deepseek-flash': { ms: 30, text: say }
  }
})

it('测速只用合成文本，只有正式请求包含用户画面和上下文', async () => {
  const cache = { load: vi.fn(async () => undefined), save: vi.fn(async () => undefined) }
  const mind = await open(cache)
  expect(await reply(mind, frame)).toBe(say)
  expect(asked.at(-1)).toMatchObject({ model: 'deepseek-flash', probe: false, image: true })
  expect(asked.filter((item) => item.probe)).toHaveLength(3)
  expect(asked.filter((item) => item.image)).toHaveLength(1)
  expect(cache.save).toHaveBeenCalledWith({ providerId: 'p', modelId: 'deepseek-flash' })
})

it('一天内测过就直接用，不再花钱测', async () => {
  const last = { providerId: 'p', modelId: 'deepseek-flash', at: Date.now() }
  await reply(await open({ load: async () => last, save: async () => undefined }))
  expect(asked).toEqual([{ model: 'deepseek-flash', image: false, probe: false }])
})

it('用户指定了就只用它：不测速，出错也不偷偷换', async () => {
  const cache = { load: vi.fn(async () => undefined), save: vi.fn(async () => undefined) }
  const mind = new SkyMind(() => '提示', cache)
  const { signal } = new AbortController()
  const fixed = { providerId: 'p', modelId: 'slow' }
  await mind.open(undefined, signal, fixed)
  expect(mind.seesImages).toBe(true)
  expect(await reply(mind)).toBe(say)
  answers.slow = { ms: 1, error: '连不上' }
  await expect(reply(mind)).rejects.toThrow('连不上')
  expect(new Set(asked.map((item) => item.model))).toEqual(new Set(['slow']))
})

it('指定的模型这一次堵住了：同时再问一遍，谁先出字用谁', async () => {
  vi.useFakeTimers()
  const mind = new SkyMind(() => '提示')
  const fixed = { providerId: 'p', modelId: 'slow' }
  await mind.open(undefined, new AbortController().signal, fixed)
  answers.slow = { ms: 20_000, later: 1_000, text: say }
  const got = reply(mind)
  await vi.advanceTimersByTimeAsync(5_900)
  expect(asked).toHaveLength(1)
  await vi.advanceTimersByTimeAsync(1_200)
  expect(await got).toBe(say)
  expect(asked).toHaveLength(2)
  // 两遍都没回应才报错
  answers.slow = { ms: 90_000, text: say }
  const lost = expect(reply(mind)).rejects.toThrow('没有回应')
  await vi.advanceTimersByTimeAsync(32_000)
  await lost
})

it('写到一半画面不许看了：抛错，不当成写完了，也不怪模型', async () => {
  const last = { providerId: 'p', modelId: 'deepseek-flash', at: Date.now() }
  const mind = await open({ load: async () => last, save: async () => undefined })
  const eye = createSkyEye({
    display: () => 1,
    capture: async (_id, on) => {
      on.change({ ratio: 1, area: screen, jpeg: new Uint8Array([1]), width: 1, height: 1 })
      return { capture: { stop: () => undefined }, bounds: screen }
    }
  })
  await eye.start()
  answers['deepseek-flash'] = { ms: 1, text: 'say "在"\ntype "abc', hang: true }
  const got = reply(mind, eye.latest())
  setTimeout(() => eye.stop(), 30)
  await expect(got).rejects.toBeInstanceOf(ViewRevoked)
  answers['deepseek-flash'] = { ms: 1, text: say }
  expect(await reply(mind)).toBe(say)
  expect(asked.at(-1)).toMatchObject({ model: 'deepseek-flash' })
})

it('一个字没出就失败，换别的再问；都不行才报错', async () => {
  const last = { providerId: 'p', modelId: 'deepseek-flash', at: Date.now() }
  answers['deepseek-flash'] = { ms: 1, error: '余额不足' }
  const mind = await open({ load: async () => last, save: async () => undefined })
  expect(await reply(mind)).toBe(say)
  expect(asked.at(-1)).toMatchObject({ model: 'slow', probe: false })
  answers.slow = { ms: 1, error: '连不上' }
  answers['claude-haiku-5-5'] = { ms: 1, error: '连不上' }
  await expect(reply(mind)).rejects.toThrow('连不上')
})
