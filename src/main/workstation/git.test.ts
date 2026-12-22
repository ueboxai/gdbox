import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { mustGit, repoRoot } from './git'

let root: string

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'ws-git-'))
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

describe('repoRoot', { timeout: 60_000 }, () => {
  it('tells the repository root, a folder inside it and a plain folder apart', async () => {
    const repo = join(root, 'repo')
    const inner = join(repo, 'game')
    mkdirSync(inner, { recursive: true })
    expect(await repoRoot(repo)).toEqual({ kind: 'none' })
    await mustGit(repo, ['init', '-q'])
    expect(await repoRoot(repo)).toEqual({ kind: 'own' })
    expect(await repoRoot(inner)).toMatchObject({
      kind: 'inside',
      top: expect.stringMatching(/repo$/)
    })
  })

  // 同一个目录有好几种写法（联接、8.3 短路径）。git 报的是真实路径，拿字符串比会把项目自己
  // 认成别的仓库
  it('goes by the real folder when the path reaches it through a link', async () => {
    const repo = join(root, 'repo')
    mkdirSync(join(repo, 'game'), { recursive: true })
    await mustGit(repo, ['init', '-q'])
    symlinkSync(repo, join(root, 'link'), 'junction')
    symlinkSync(join(repo, 'game'), join(root, 'game-link'), 'junction')
    expect(await repoRoot(join(root, 'link'))).toEqual({ kind: 'own' })
    expect(await repoRoot(join(root, 'game-link'))).toMatchObject({ kind: 'inside' })
  })
})
