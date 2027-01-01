/** @vitest-environment node */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AiProviderSettings } from './types'

const settings = {
  version: 2,
  providers: [
    {
      id: 'plan',
      models: [
        { id: 'claude', supportsVision: true },
        { id: 'gpt', supportsVision: true },
        { id: 'text-only' }
      ]
    },
    { id: 'relay', models: [{ id: 'claude', supportsVision: true }] }
  ],
  roles: {}
} as unknown as AiProviderSettings

vi.mock('./store', () => ({ readSettings: async () => settings }))

const { ModelRefusedError, runWithRefusalFallback } = await import('./refusalFallback')
const refused = { provider: settings.providers[0], modelId: 'claude' }

/** 记下依次用了哪些模型；outcomes 里没写的一律成功 */
function runner(outcomes: Record<string, Error>): {
  used: string[]
  run: (binding: { modelId: string }) => Promise<string>
} {
  const used: string[] = []
  return {
    used,
    run: async ({ modelId }) => {
      used.push(modelId)
      if (outcomes[modelId]) throw outcomes[modelId]
      return modelId
    }
  }
}

beforeEach(() => {
  settings.roles = {
    chat: { providerId: 'plan', modelId: 'text-only' },
    agent: { providerId: 'relay', modelId: 'claude' },
    vision: { providerId: 'plan', modelId: 'claude' },
    summary: { providerId: 'plan', modelId: 'gpt' }
  }
})

describe('拒答后换模型', () => {
  it.each([false, true])('原服务商没有替代模型时不跨服务商转发，带图 %s', async (hasImages) => {
    settings.roles = { vision: { providerId: 'relay', modelId: 'remote-vision' } }
    const original = new ModelRefusedError('blocked')
    const { used, run } = runner({ claude: original })
    await expect(runWithRefusalFallback(refused, hasImages, run)).rejects.toBe(original)
    expect(used).toEqual(['claude'])
  })

  it('中途更换服务地址也不重放请求', async () => {
    const original = new ModelRefusedError('blocked')
    const { used, run } = runner({ claude: original })
    const local = {
      ...refused,
      provider: { ...refused.provider, baseUrl: 'http://localhost:8080' }
    }
    await expect(runWithRefusalFallback(local, false, run)).rejects.toBe(original)
    expect(used).toEqual(['claude'])
  })

  it('带图时跳过看不了图的模型和同一个模型的其他渠道', async () => {
    const { used, run } = runner({ claude: new ModelRefusedError('blocked') })
    await expect(runWithRefusalFallback(refused, true, run)).resolves.toBe('gpt')
    expect(used).toEqual(['claude', 'gpt'])
  })

  it('不带图时先用对话模型', async () => {
    const { run } = runner({ claude: new ModelRefusedError('blocked') })
    await expect(runWithRefusalFallback(refused, false, run)).resolves.toBe('text-only')
  })

  it('接手的也不成时抛最初那次拒答', async () => {
    const original = new ModelRefusedError('blocked')
    const { used, run } = runner({ claude: original, gpt: new Error('502') })
    await expect(runWithRefusalFallback(refused, true, run)).rejects.toBe(original)
    expect(used).toEqual(['claude', 'gpt'])
  })

  it('不是拒答的失败不换模型', async () => {
    const { used, run } = runner({ claude: new Error('401') })
    await expect(runWithRefusalFallback(refused, true, run)).rejects.toThrow('401')
    expect(used).toEqual(['claude'])
  })
})
