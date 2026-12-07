import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { WorkstationClient } from './client'
import { mustGit } from './git'
import { REMOTE, ProjectSync } from './sync'

let root: string
let bare: string
let client: {
  create: ReturnType<typeof vi.fn>
  markLocalCopy: ReturnType<typeof vi.fn>
  repoAccess: ReturnType<typeof vi.fn>
}
let sync: ProjectSync

const ws = { id: 'w1', name: 'game', permission: 'ask', archived: false, state: 'idle', created: 1 }

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'ws-sync-'))
  bare = join(root, 'server.git')
  await mustGit(root, ['init', '-q', '--bare', '--initial-branch=main', bare])
  client = {
    create: vi.fn(async () => ({ ok: true, data: ws })),
    markLocalCopy: vi.fn(async () => ({ ok: true, data: ws })),
    repoAccess: vi.fn(async () => ({ url: bare, token: 'tok' }))
  }
  sync = new ProjectSync(client as unknown as WorkstationClient, join(root, 'links.json'))
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

function project(): string {
  const dir = join(root, 'game')
  mkdirSync(dir)
  writeFileSync(join(dir, 'project.godot'), 'config_version=5\n')
  mkdirSync(join(dir, '.godot'))
  writeFileSync(join(dir, '.godot', 'cache.bin'), 'x')
  return dir
}

/** 工作台在服务器上往 workstation 分支提交了一个文件 */
async function workstationCommits(file: string, text: string): Promise<void> {
  const bot = join(root, `bot-${Math.random().toString(36).slice(2)}`)
  await mustGit(root, ['clone', '-q', bare, bot])
  const exists = await mustGit(bot, ['ls-remote', '--heads', 'origin', 'workstation'])
  await mustGit(bot, [
    'checkout',
    '-q',
    '-B',
    'workstation',
    exists ? 'origin/workstation' : 'origin/main'
  ])
  writeFileSync(join(bot, file), text)
  await mustGit(bot, ['add', '-A'])
  await mustGit(bot, ['commit', '-q', '-m', file], { author: { name: 'bot', email: 'b@b' } })
  await mustGit(bot, ['push', '-q', 'origin', 'workstation'])
}

describe('ProjectSync', { timeout: 60_000 }, () => {
  it('hands over a folder that is not a repo yet, without the editor cache', async () => {
    const dir = project()
    const result = await sync.handOver(dir)
    expect(result).toEqual({ ok: true, data: { workstation: 'w1' } })
    expect(client.create).toHaveBeenCalledWith('game', true)
    const files = await mustGit(root, ['--git-dir', bare, 'ls-tree', '-r', '--name-only', 'main'])
    expect(files.split('\n').sort()).toEqual(['.gitignore', 'project.godot'])
    expect(await mustGit(dir, ['remote'])).toContain(REMOTE)
    expect(await sync.linkOf(dir)).toBe('w1')
    // 再点一次不会再建一个工作台
    await sync.handOver(dir)
    expect(client.create).toHaveBeenCalledTimes(1)
  })

  it("uploads uncommitted changes, and merges the workstation's work back", async () => {
    const dir = project()
    await sync.handOver(dir)
    writeFileSync(join(dir, 'player.gd'), 'extends Node\n')
    expect((await sync.upload(dir)).ok).toBe(true)
    const files = await mustGit(root, ['--git-dir', bare, 'ls-tree', '-r', '--name-only', 'main'])
    expect(files).toContain('player.gd')

    await workstationCommits('enemy.gd', 'extends Node\n')
    expect(await sync.mergeChanges(dir)).toEqual({
      ok: true,
      data: { merged: true, conflicts: [] }
    })
    expect(existsSync(join(dir, 'enemy.gd'))).toBe(true)
  })

  it('a conflicting merge is not done, and the project is left as it was', async () => {
    const dir = project()
    await sync.handOver(dir)
    await workstationCommits('project.godot', 'config_version=5\n[bot]\n')
    writeFileSync(join(dir, 'project.godot'), 'config_version=5\n[mine]\n')
    const result = await sync.mergeChanges(dir)
    expect(result).toEqual({ ok: true, data: { merged: false, conflicts: ['project.godot'] } })
    expect(readFileSync(join(dir, 'project.godot'), 'utf8')).toMatch(/\[mine\]/)
    expect(await mustGit(dir, ['status', '--porcelain'])).toBe('')
  })

  it('downloads: marks the local copy first, then clones next to existing folders', async () => {
    const dir = project()
    await sync.handOver(dir)
    const result = await sync.download('w1', root, 'game')
    expect(client.markLocalCopy.mock.invocationCallOrder[0]).toBeLessThan(
      client.repoAccess.mock.invocationCallOrder.at(-1)!
    )
    expect(result).toEqual({ ok: true, data: { path: join(root, 'game (2)') } })
    expect(existsSync(join(root, 'game (2)', 'project.godot'))).toBe(true)
    expect(await sync.linkOf(join(root, 'game (2)'))).toBe('w1')
  })

  it('a project inside another repository is refused and that repository is left alone', async () => {
    const outer = join(root, 'outer')
    mkdirSync(outer)
    await mustGit(outer, ['init', '-q', '--initial-branch=main'])
    writeFileSync(join(outer, 'other.txt'), 'not yours')
    await mustGit(outer, ['add', '-A'])
    await mustGit(outer, ['commit', '-q', '-m', 'outer'], { author: { name: 'o', email: 'o@o' } })
    writeFileSync(join(outer, 'uncommitted.txt'), 'still not yours')
    const inner = join(outer, 'game')
    mkdirSync(inner)
    writeFileSync(join(inner, 'project.godot'), 'config_version=5\n')
    const before = await mustGit(outer, ['rev-parse', 'HEAD'])

    const result = await sync.handOver(inner)
    expect(result.ok).toBe(false)
    expect(!result.ok && result.error).toMatch(/^insideAnotherRepo:/)
    expect(client.create).not.toHaveBeenCalled()
    expect(await mustGit(outer, ['rev-parse', 'HEAD'])).toBe(before)
    expect(await mustGit(outer, ['remote'])).toBe('')
    expect(await mustGit(outer, ['status', '--porcelain'])).toContain('uncommitted.txt')
  })

  it('an unlinked project cannot upload', async () => {
    expect(await sync.upload(project())).toEqual({ ok: false, error: 'notLinked' })
  })
})
