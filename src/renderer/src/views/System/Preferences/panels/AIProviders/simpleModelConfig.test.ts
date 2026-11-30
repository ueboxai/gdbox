import { describe, expect, it } from 'vitest'

import type { ProviderView } from '@core/shared/aiProvider'
import {
  checkupState,
  findCheckup,
  groupSources,
  relayRootOf,
  splitRelayPaste
} from './simpleModelConfig'

function provider(id: string, baseUrl: string, displayName = id): ProviderView {
  return {
    id,
    displayName,
    kind: 'chat',
    protocol: 'openai-completions',
    baseUrl,
    apiKey: { kind: 'literal', hasKey: true },
    models: [{ id: `${id}-m` }]
  } as unknown as ProviderView
}

describe('groupSources', () => {
  it('同一个中转站拆出来的几个来源合成一张卡片，盒子订阅不进卡片', () => {
    const groups = groupSources(
      [
        provider('relay-api-relay-cn', 'https://api.relay.cn/v1'),
        provider('anthropic', 'https://api.anthropic.com', 'Anthropic'),
        provider('relay-api-relay-cn-claude', 'https://api.relay.cn'),
        provider('creator-plan', 'https://plan.uebox.ai/v1')
      ],
      (id) => id.startsWith('creator-plan')
    )
    expect(groups.map((g) => [g.key, g.name, g.providers.length, g.relayRoot])).toEqual([
      ['relay:api.relay.cn', 'api.relay.cn', 2, 'https://api.relay.cn'],
      ['anthropic', 'Anthropic', 1, null]
    ])
  })
})

describe('relayRootOf', () => {
  it('去掉末尾的 /v1', () => {
    expect(relayRootOf('https://api.relay.cn/v1/')).toBe('https://api.relay.cn')
    expect(relayRootOf('https://api.relay.cn')).toBe('https://api.relay.cn')
  })
})

describe('splitRelayPaste', () => {
  it('一段文字里同时有地址和密钥：拆开', () => {
    expect(splitRelayPaste('地址：https://api.relay.cn/v1\n令牌：sk-AbCdEf1234567890')).toEqual({
      baseUrl: 'https://api.relay.cn/v1',
      apiKey: 'sk-AbCdEf1234567890'
    })
  })

  it('只有一样：不拦，照常粘贴', () => {
    expect(splitRelayPaste('https://api.relay.cn')).toBeNull()
    expect(splitRelayPaste('sk-AbCdEf1234567890')).toBeNull()
  })

  it('句末的中文标点不算进地址', () => {
    expect(splitRelayPaste('用 https://api.relay.cn。密钥 sk-AbCdEf1234567890')?.baseUrl).toBe(
      'https://api.relay.cn'
    )
  })
})

describe('checkupState', () => {
  it('没测过不显示；不通、不会调工具、可用各是一种', () => {
    expect(checkupState(undefined)).toBeNull()
    expect(checkupState({ reachable: false, tools: 'fail' })).toBe('fail')
    expect(checkupState({ reachable: true, tools: 'fail' })).toBe('notools')
    expect(checkupState({ reachable: true, tools: 'ok' })).toBe('ok')
  })

  it('按来源和模型找体检结论', () => {
    const list = [{ providerId: 'a', modelId: 'm', at: 1, reachable: true, tools: 'ok' as const }]
    expect(findCheckup(list, 'a', 'm')).toBe(list[0])
    expect(findCheckup(list, 'b', 'm')).toBeUndefined()
  })
})
