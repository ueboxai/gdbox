/** @vitest-environment node */
import { homedir } from 'os'
import { resolve } from 'path'
import { describe, expect, it } from 'vitest'

import { affectedPathsFor } from './affectedPaths'

describe('affectedPathsFor', () => {
  it('写文件的工具就是它的 path；认不出的工具不给', async () => {
    const abs = resolve('Game', 'player.gd')
    expect(await affectedPathsFor('edit_local_file', { path: abs })!()).toEqual([resolve(abs)])
    expect(await affectedPathsFor('write_local_file', { path: 'b.gd' }, 'D:/base')!()).toEqual([
      resolve('D:/base', 'b.gd')
    ])
    expect(affectedPathsFor('write_local_file', {})).toBeUndefined()
    expect(affectedPathsFor('editor_save_all', {})).toBeUndefined()
  })

  it('相对路径按用户目录解析，和本地文件工具一致，不按进程工作目录', async () => {
    expect(await affectedPathsFor('write_local_file', { path: 'proj/a.ini' })!()).toEqual([
      resolve(homedir(), 'proj/a.ini')
    ])
  })
})
