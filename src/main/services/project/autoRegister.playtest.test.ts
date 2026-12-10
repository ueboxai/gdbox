// @vitest-environment node
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import { isPlaytestCopy } from './autoRegister'

describe('发布试玩的临时副本不登记', () => {
  it('临时目录下的认出来，别处的不算', () => {
    expect(isPlaytestCopy(join(tmpdir(), 'gdbox-playtest', 'abc', 'project'))).toBe(true)
    expect(
      isPlaytestCopy(join(tmpdir(), 'gdbox-playtest', 'abc', 'project', 'project.godot'))
    ).toBe(true)
    expect(isPlaytestCopy(join(tmpdir(), 'gdbox-playtest'))).toBe(false)
    expect(isPlaytestCopy('H:/Games/Jumper')).toBe(false)
  })
})
