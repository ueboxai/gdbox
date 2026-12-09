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

  it('和对象原型同名的模型名原样返回', () => {
    expect(migrateRetiredModel('constructor', ARK)).toBe('constructor')
    expect(migrateRetiredModel('toString', ARK)).toBe('toString')
  })
})
