import { describe, expect, it } from 'vitest'

import { migrateRetiredModel } from './retiredModels'

const ARK = 'https://ark.cn-beijing.volces.com/api/v3'

describe('migrateRetiredModel', () => {
  it('方舟地址下的下线型号换成接替型号', () => {
    expect(migrateRetiredModel('doubao-seedream-5-0-260128', ARK)).toBe(
      'doubao-seedream-5-0-pro-260628'
    )
  })

  it('中转站地址不改', () => {
    expect(
      migrateRetiredModel('doubao-seedream-5-0-260128', 'https://relay.example.com/volces.com/v1')
    ).toBe('doubao-seedream-5-0-260128')
  })

  it('OpenCode Go 的下线型号换成接替型号，Zen 和别的地址不动', () => {
    const go = 'https://opencode.ai/zen/go/v1'
    expect(migrateRetiredModel('hungerg-free', go)).toBe('step-5')
    expect(migrateRetiredModel('step-5-preview', go)).toBe('step-5')
    expect(migrateRetiredModel('hy4-flash-free', go)).toBe('hy4-flash')
    expect(migrateRetiredModel('hy4-flash-free', 'https://opencode.ai/zen/v1')).toBe(
      'hy4-flash-free'
    )
    expect(migrateRetiredModel('hungerg-free', 'https://relay.example.com/zen/go/v1')).toBe(
      'hungerg-free'
    )
  })

  it('和对象原型同名的模型名原样返回', () => {
    expect(migrateRetiredModel('constructor', ARK)).toBe('constructor')
    expect(migrateRetiredModel('toString', ARK)).toBe('toString')
  })
})
