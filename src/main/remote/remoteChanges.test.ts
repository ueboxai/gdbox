/**
 * @vitest-environment node
 */
import { describe, expect, it } from 'vitest'

import { remoteChangesOf, remoteDiffOf } from './remoteChanges'

const lines = (count: number, from = 1): string =>
  Array.from({ length: count }, (_, i) => `line ${i + from}\n`).join('')

const result = (path: string, before: string, after: string, created = false): unknown => ({
  type: 'tool-result',
  data: { result: { fileChange: { path, before, after, created } } }
})

describe('remoteChangesOf', () => {
  it('同一个文件连着改并成一段，给增删行数；报错的结果不算', () => {
    const process = [
      result('D:/game/player.gd', 'a\nb\n', 'a\nB\n'),
      result('D:/game/player.gd', 'a\nB\n', 'a\nB\nc\n'),
      result('D:/game/new.gd', '', 'x\n', true),
      {
        type: 'tool-result',
        data: {
          isError: true,
          result: { fileChange: { path: 'D:/no.gd', before: '', after: 'z', created: true } }
        }
      }
    ]
    expect(remoteChangesOf(process, 3)).toEqual([
      { id: '3.c0', path: 'D:/game/player.gd', created: false, added: 2, removed: 1 },
      { id: '3.c1', path: 'D:/game/new.gd', created: true, added: 1, removed: 0 }
    ])
  })
})

describe('remoteDiffOf', () => {
  it('只留改动的行和前后三行，中间没动的折成空档', () => {
    const before = lines(30)
    const after = before.replace('line 15\n', 'line fifteen\n')
    const diff = remoteDiffOf({ path: 'a.txt', before, after, created: false })
    expect(diff.lines[0]).toEqual({ kind: 'gap', count: 11 })
    expect(diff.lines.filter((line) => line.kind === 'remove')).toEqual([
      { kind: 'remove', text: 'line 15', oldLine: 15 }
    ])
    expect(diff.lines.filter((line) => line.kind === 'add')).toEqual([
      { kind: 'add', text: 'line fifteen', newLine: 15 }
    ])
    expect(diff.lines[diff.lines.length - 1]).toEqual({ kind: 'gap', count: 12 })
    expect(diff.truncated).toBeUndefined()
  })

  it('太长的截掉并标出来', () => {
    const diff = remoteDiffOf({ path: 'big.txt', before: '', after: lines(3000), created: true })
    expect(diff.truncated).toBe(true)
    expect(diff.lines.length).toBeLessThanOrEqual(2500)
  })
})
