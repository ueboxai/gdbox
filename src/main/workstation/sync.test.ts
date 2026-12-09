import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { WorkstationClient } from './client'
import { mustGit } from './git'
import { folderName, REMOTE, ProjectSync } from './sync'

let root: string
let bare: string
let client: {
  create: ReturnType<typeof vi.fn>
  markLocalCopy: ReturnType<typeof vi.fn>
  repoAccess: ReturnType<typeof vi.fn>
  serverUrl: ReturnType<typeof vi.fn>
}
let server: string
let sync: ProjectSync

const ws = { id: 'w1', name: 'game', permission: 'ask', archived: false, state: 'idle', created: 1 }

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'ws-sync-'))
  bare = join(root, 'server.git')
  await mustGit(root, ['init', '-q', '--bare', '--initial-branch=main', bare])
  server = 'https://ws.example'
  client = {
    create: vi.fn(async () => ({ ok: true, data: ws })),
    markLocalCopy: vi.fn(async () => ({ ok: true, data: ws })),
    repoAccess: vi.fn(async () => ({ url: bare, token: 'tok', server })),
    serverUrl: vi.fn(async () => server)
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

  it('downloads: clones next to existing folders, then marks the local copy', async () => {
    const dir = project()
    await sync.handOver(dir)
    const result = await sync.download('w1', root, 'game')
    expect(result).toEqual({ ok: true, data: { path: join(root, 'game (2)') } })
    expect(existsSync(join(root, 'game (2)', 'project.godot'))).toBe(true)
    expect(client.markLocalCopy).toHaveBeenCalledTimes(1)
    expect(await sync.linkOf(join(root, 'game (2)'))).toBe('w1')
  })

  it('a failed clone does not hand main over', async () => {
    client.repoAccess.mockImplementation(async () => ({
      url: join(root, 'missing.git'),
      token: 'tok',
      server
    }))
    const result = await sync.download('w1', root, 'game')
    expect(result.ok).toBe(false)
    expect(client.markLocalCopy).not.toHaveBeenCalled()
  })

  it('if the server will not take the mark, the fresh copy is removed and not linked', async () => {
    const dir = project()
    await sync.handOver(dir)
    client.markLocalCopy.mockImplementation(async () => ({ ok: false, error: 'workstationGone' }))
    const parent = join(root, 'downloads')
    expect(await sync.download('w1', parent, 'game')).toEqual({
      ok: false,
      error: 'workstationGone'
    })
    expect(existsSync(join(parent, 'game'))).toBe(false)
    expect(await sync.linkOf(join(parent, 'game'))).toBeNull()
  })

  it('an uncommitted secret stops the hand-over before anything is committed', async () => {
    const dir = project()
    await mustGit(dir, ['init', '-q', '--initial-branch=main'])
    await mustGit(dir, ['add', '-A'])
    await mustGit(dir, ['commit', '-q', '-m', 'start'], { author: { name: 'u', email: 'u@u' } })
    const before = await mustGit(dir, ['rev-parse', 'HEAD'])
    writeFileSync(join(dir, 'signing.keystore'), 'k')

    expect(await sync.handOver(dir)).toEqual({ ok: false, error: 'secretsFound:signing.keystore' })
    expect(await mustGit(dir, ['rev-parse', 'HEAD'])).toBe(before)
    expect(await mustGit(dir, ['status', '--porcelain'])).toContain('signing.keystore')
    expect(client.create).not.toHaveBeenCalled()
  })

  it('a merge the user has not finished is left alone', async () => {
    const dir = project()
    await sync.handOver(dir)
    const author = { name: 'u', email: 'u@u' }
    await mustGit(dir, ['checkout', '-q', '-b', 'side'])
    writeFileSync(join(dir, 'project.godot'), 'side\n')
    await mustGit(dir, ['commit', '-q', '-am', 'side'], { author })
    await mustGit(dir, ['checkout', '-q', 'main'])
    writeFileSync(join(dir, 'project.godot'), 'main\n')
    await mustGit(dir, ['commit', '-q', '-am', 'main'], { author })
    await mustGit(dir, ['merge', 'side'], { author }).catch(() => undefined)
    const before = await mustGit(dir, ['rev-parse', 'HEAD'])

    expect(await sync.upload(dir)).toEqual({ ok: false, error: 'gitBusy' })
    expect(await sync.mergeChanges(dir)).toEqual({ ok: false, error: 'gitBusy' })
    expect(await mustGit(dir, ['rev-parse', 'HEAD'])).toBe(before)
    expect(await mustGit(dir, ['ls-files', '--unmerged'])).toContain('project.godot')
  })

  it('a separate push url on the remote does not send the project elsewhere', async () => {
    const dir = project()
    await sync.handOver(dir)
    const elsewhere = join(root, 'elsewhere.git')
    await mustGit(root, ['init', '-q', '--bare', '--initial-branch=main', elsewhere])
    await mustGit(dir, ['config', `remote.${REMOTE}.pushurl`, elsewhere])
    writeFileSync(join(dir, 'player.gd'), 'extends Node\n')

    expect((await sync.upload(dir)).ok).toBe(true)
    const files = await mustGit(root, ['--git-dir', bare, 'ls-tree', '-r', '--name-only', 'main'])
    expect(files).toContain('player.gd')
    expect(await mustGit(root, ['--git-dir', elsewhere, 'branch', '--list'])).toBe('')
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

  it('a secret deleted long ago is still in history: asks before pushing, pushes when allowed', async () => {
    const dir = project()
    await mustGit(dir, ['init', '-q', '--initial-branch=main'])
    writeFileSync(join(dir, '.env'), 'KEY=1\n')
    // 运行时拼出来：源码里写成整串会被仓库自己的密钥扫描拦下
    writeFileSync(join(dir, 'net.gd'), `var key = "${'sk-'}${'x'.repeat(32)}"\n`)
    await mustGit(dir, ['add', '-A'])
    await mustGit(dir, ['commit', '-q', '-m', 'oops'], { author: { name: 'u', email: 'u@u' } })
    rmSync(join(dir, '.env'))
    rmSync(join(dir, 'net.gd'))

    const refused = await sync.handOver(dir)
    expect(refused).toEqual({ ok: false, error: 'secretsFound:.env\nnet.gd' })
    expect(await mustGit(root, ['--git-dir', bare, 'branch', '--list'])).toBe('')

    expect(await sync.handOver(dir, { allowSecrets: true })).toEqual({
      ok: true,
      data: { workstation: 'w1' }
    })
    // 第一次被拦在建工作台之前
    expect(client.create).toHaveBeenCalledTimes(1)

    // 已经推上去的历史，下次上传不再问
    writeFileSync(join(dir, 'player.gd'), 'extends Node\n')
    expect((await sync.upload(dir)).ok).toBe(true)
  })

  it('the remote is pointed back at the connected server before fetching', async () => {
    const dir = project()
    await sync.handOver(dir)
    await workstationCommits('enemy.gd', 'extends Node\n')
    await mustGit(dir, ['remote', 'set-url', REMOTE, join(root, 'elsewhere.git')])
    expect(await sync.mergeChanges(dir)).toEqual({
      ok: true,
      data: { merged: true, conflicts: [] }
    })
    expect(await mustGit(dir, ['remote', 'get-url', REMOTE])).toBe(bare)
  })

  it('links belong to one server, and go away when the workstation is deleted', async () => {
    const dir = project()
    await sync.handOver(dir)
    server = 'https://other.example'
    expect(await sync.linkOf(dir)).toBeNull()
    expect(await sync.links()).toEqual([])
    server = 'https://ws.example'
    expect(await sync.linkOf(dir)).toBe('w1')
    await sync.unlinkWorkstation('w1')
    expect(await sync.linkOf(dir)).toBeNull()
  })

  it('a workstation deleted from another device is forgotten once the list no longer has it', async () => {
    const dir = project()
    await sync.handOver(dir)
    await sync.forgetMissing(['w1', 'w2'])
    expect(await sync.linkOf(dir)).toBe('w1')
    await sync.forgetMissing(['w2'])
    expect(await sync.linkOf(dir)).toBeNull()
  })

  it('a workstation name cannot climb out of the chosen folder', async () => {
    const dir = project()
    await sync.handOver(dir)
    const parent = join(root, 'downloads')
    const result = await sync.download('w1', parent, '../../evil')
    expect(result).toEqual({ ok: true, data: { path: join(parent, '.._.._evil') } })
  })
})

describe('folderName', () => {
  it.each([
    ['game', 'game'],
    ['a/b\\c', 'a_b_c'],
    ['..', 'project'],
    ['  ', 'project'],
    ['CON', 'CON_'],
    ['lpt1.txt', 'lpt1.txt_'],
    ['name. ', 'name']
  ])('%s → %s', (name, folder) => {
    expect(folderName(name)).toBe(folder)
  })
})
