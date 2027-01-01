import { describe, expect, it } from 'vitest'

import { codexArgs } from './client'

const MXC = ['-c', 'features.prefer_mxc=true', 'app-server']
const listed = (stage: string) => async (): Promise<string> =>
  `multi_agent    stable    true\nprefer_mxc    ${stage}    false\n`

describe('codexArgs', () => {
  it('Windows 上支持新沙盒就用它', async () => {
    expect(await codexArgs('codex', 'win32', listed('under development'))).toEqual(MXC)
  })

  it('不认识、已移除、问不出来的不带，带了旧版会启动失败', async () => {
    const plain = ['app-server']
    expect(await codexArgs('codex', 'win32', async () => 'multi_agent  stable  true')).toEqual(
      plain
    )
    expect(await codexArgs('codex', 'win32', listed('removed'))).toEqual(plain)
    expect(await codexArgs('codex', 'win32', () => Promise.reject(new Error('x')))).toEqual(plain)
  })

  it('别的系统不问', async () => {
    expect(await codexArgs('codex', 'darwin', listed('stable'))).toEqual(['app-server'])
  })
})
