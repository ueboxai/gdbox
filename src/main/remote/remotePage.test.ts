import { describe, expect, it } from 'vitest'

import { REMOTE_PAGE_HTML } from './remotePage'

describe('远程控制页面', () => {
  it('内联脚本能解析（整页是字符串，改坏了不会有编译错误）', () => {
    const script = /<script>([\s\S]*)<\/script>/.exec(REMOTE_PAGE_HTML)?.[1] ?? ''
    expect(script.length).toBeGreaterThan(1000)
    expect(() => new Function(script)).not.toThrow()
  })

  it('认得中转路径，局域网路径不当中转', () => {
    const script = /<script>([\s\S]*)<\/script>/.exec(REMOTE_PAGE_HTML)?.[1] ?? ''
    const pattern = /var relayMatch = (\/.*\/)\.exec/.exec(script)?.[1] ?? ''
    const regex = new Function(`return ${pattern}`)() as RegExp
    expect(regex.exec('/relay/h/host_abcdefghijklmnopqrstuvwxyz/')?.[1]).toBe(
      'host_abcdefghijklmnopqrstuvwxyz'
    )
    expect(regex.exec('/')).toBeNull()
  })
})
