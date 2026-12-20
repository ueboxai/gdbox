/** @vitest-environment node */
import { resolve } from 'path'
import { describe, expect, it } from 'vitest'

import { affectedPathsFor } from './affectedPaths'

describe('affectedPathsFor', () => {
  it('写文件的工具就是它的 path；认不出的工具不给', async () => {
    expect(await affectedPathsFor('edit_local_file', { path: 'a.txt' })!()).toEqual([
      resolve('a.txt')
    ])
    expect(await affectedPathsFor('write_local_file', { path: 'b.gd' })!()).toEqual([
      resolve('b.gd')
    ])
    expect(affectedPathsFor('write_local_file', {})).toBeUndefined()
    expect(affectedPathsFor('editor_save_all', {})).toBeUndefined()
  })
})
