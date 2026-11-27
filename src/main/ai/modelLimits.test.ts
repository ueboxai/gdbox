import { describe, expect, it, vi } from 'vitest'

/**
 * 目录每次同步都会变，这里换成一份固定的：两家卖同一个模型、窗口不一样，
 * 正是真目录里 ChatGPT 订阅（272k）和 OpenAI API（1050k）的形状。
 */
vi.mock('./catalog.generated', () => ({
  GENERATED_CATALOG: [
    {
      id: 'plan',
      displayName: 'Plan',
      kind: 'chat',
      protocol: 'openai-completions',
      baseUrl: 'https://plan.test/v1',
      requiresApiKey: true,
      models: [{ id: 'shared-model', contextWindow: 272_000, maxOutputTokens: 32_000 }]
    },
    {
      id: 'vendor',
      displayName: 'Vendor',
      kind: 'chat',
      protocol: 'openai-completions',
      baseUrl: 'https://vendor.test/v1',
      requiresApiKey: true,
      models: [
        { id: 'shared-model', contextWindow: 1_000_000, maxOutputTokens: 128_000 },
        { id: 'no-window-model' }
      ]
    }
  ]
}))

import { resolveModelLimits, resolveModelLimitsById } from './modelLimits'
import type { ProviderConfig } from './types'
import { FALLBACK_MODEL_LIMITS } from '../../shared/tokenBudget'

function provider(id: string, models: ProviderConfig['models']): ProviderConfig {
  return {
    id,
    displayName: id,
    kind: 'chat',
    protocol: 'openai-completions',
    baseUrl: 'https://example.test/v1',
    apiKey: { kind: 'none' },
    models
  }
}

describe('resolveModelLimits', () => {
  it('模型自己写了窗口就用它的', () => {
    const relay = provider('relay-example', [
      { id: 'shared-model', contextWindow: 200_000, maxOutputTokens: 8_000 }
    ])

    expect(resolveModelLimits(relay, relay.models[0])).toEqual({
      contextWindow: 200_000,
      maxOutputTokens: 8_000
    })
  })

  it('服务商在目录里，用这家自己的那条，不拿别家更大的', () => {
    const plan = provider('plan', [{ id: 'shared-model' }])

    expect(resolveModelLimits(plan, plan.models[0])).toEqual({
      contextWindow: 272_000,
      maxOutputTokens: 32_000
    })
  })

  it('服务商对不上目录时按模型 id 找，同名的取窗口最大的那条', () => {
    for (const id of ['relay-example', 'vendor-7']) {
      const unknown = provider(id, [{ id: 'shared-model' }])

      expect(resolveModelLimits(unknown, unknown.models[0])).toEqual({
        contextWindow: 1_000_000,
        maxOutputTokens: 128_000
      })
    }
  })

  it('目录里哪家都没有这个模型的窗口，回落到缺省值', () => {
    const relay = provider('relay-example', [{ id: 'brand-new-model' }, { id: 'no-window-model' }])

    expect(resolveModelLimits(relay, relay.models[0])).toEqual(FALLBACK_MODEL_LIMITS)
    expect(resolveModelLimits(relay, relay.models[1])).toEqual(FALLBACK_MODEL_LIMITS)
  })

  it('模型不在这条来源的配置里，只凭 id 也查得到', () => {
    const relay = provider('relay-example', [])

    expect(resolveModelLimitsById(relay, 'shared-model').contextWindow).toBe(1_000_000)
  })
})
