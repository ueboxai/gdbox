import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { mustGit } from './git'
import { RunnerRepo } from './runnerRepo'

const ME = { name: 'me', email: 'me@example.com' }
let root: string
let bare: string

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'runner-repo-'))
  bare = join(root, 'server.git')
  await mustGit(root, ['init', '-q', '--bare', '--initial-branch=main', bare])
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

async function userClone(): Promise<string> {
  const dir = join(root, 'user')
  await mustGit(root, ['clone', '-q', bare, dir])
  await mustGit(dir, ['checkout', '-q', '-B', 'main'])
  return dir
}

async function userCommit(dir: string, file: string, text: string): Promise<void> {
  writeFileSync(join(dir, file), text)
  await mustGit(dir, ['add', '-A'])
  await mustGit(dir, ['commit', '-q', '-m', file], { author: ME })
  await mustGit(dir, ['push', '-q', 'origin', 'main'])
}

async function serverLog(ref: string): Promise<string[]> {
  const out = await mustGit(root, ['--git-dir', bare, 'log', '--format=%s', ref])
  return out ? out.split('\n') : []
}

// 真跑 git：Windows 上一次 git 进程要几十到几百毫秒
describe('RunnerRepo', { timeout: 60_000 }, () => {
  it('a project built from nothing: commits on workstation and fast-forwards main', async () => {
    const repo = new RunnerRepo(join(root, 'bot'), bare, 'tok')
    expect(await repo.prepare()).toBe('')
    writeFileSync(join(root, 'bot', 'project.godot'), 'config_version=5\n')
    const outcome = await repo.complete('做一个横版跳跃小游戏', 'done', false)
    expect(outcome.kept).toHaveLength(1)
    expect(outcome.note).toBe('')
    expect(await serverLog('workstation')).toEqual(['做一个横版跳跃小游戏'])
    expect(await serverLog('main')).toEqual(['做一个横版跳跃小游戏'])
    expect(readFileSync(join(root, 'bot', '.gitignore'), 'utf8')).toContain('.godot/')
  })

  it("with a local copy, main stays the user's, and their uploads are merged in before work", async () => {
    const user = await userClone()
    await userCommit(user, 'player.gd', 'extends Node\n')
    const repo = new RunnerRepo(join(root, 'bot'), bare, 'tok')
    expect(await repo.prepare()).toBe('')
    writeFileSync(join(root, 'bot', 'enemy.gd'), 'extends Node\n')
    await repo.complete('加一个敌人', 'done', true)
    expect(await serverLog('main')).toEqual(['player.gd'])
    expect((await serverLog('workstation'))[0]).toBe('加一个敌人')

    await userCommit(user, 'hud.gd', 'extends Control\n')
    expect(await repo.prepare()).toBe('')
    expect(readFileSync(join(root, 'bot', 'hud.gd'), 'utf8')).toMatch(/^extends Control\r?\n$/)
  })

  it('a stopped task keeps its commit but does not move main', async () => {
    const repo = new RunnerRepo(join(root, 'bot'), bare, 'tok')
    await repo.prepare()
    writeFileSync(join(root, 'bot', 'a.txt'), 'x')
    const outcome = await repo.complete('做到一半', 'stopped', false)
    expect(outcome.kept).toHaveLength(1)
    expect(await serverLog('workstation')).toEqual(['做到一半（已停止）'])
    await expect(serverLog('main')).rejects.toThrow()
  })

  it('a conflicting upload stops the task before work, naming the file', async () => {
    const user = await userClone()
    await userCommit(user, 'level.tscn', 'a\n')
    const repo = new RunnerRepo(join(root, 'bot'), bare, 'tok')
    await repo.prepare()
    writeFileSync(join(root, 'bot', 'level.tscn'), 'bot\n')
    await repo.complete('改关卡', 'done', true)
    await userCommit(user, 'level.tscn', 'user\n')
    const problem = await repo.prepare()
    expect(problem).toContain('level.tscn')
    expect(await mustGit(join(root, 'bot'), ['status', '--porcelain'])).toBe('')
  })

  it('a project folder inside another repository gets its own repository', async () => {
    const outer = join(root, 'outer')
    await mustGit(root, ['init', '-q', '--initial-branch=main', outer])
    writeFileSync(join(outer, 'other.txt'), 'x')
    await mustGit(outer, ['add', '-A'])
    await mustGit(outer, ['commit', '-q', '-m', 'outer'], { author: { name: 'o', email: 'o@o' } })
    const dir = join(outer, 'bot')
    mkdirSync(dir)
    writeFileSync(join(dir, 'seed.txt'), 'x')
    const before = await mustGit(outer, ['rev-parse', 'HEAD'])
    const repo = new RunnerRepo(dir, bare, 'tok')
    expect(await repo.prepare()).toBe('')
    await repo.complete('t', 'done', false)
    expect(await mustGit(outer, ['rev-parse', 'HEAD'])).toBe(before)
    expect(await mustGit(dir, ['rev-parse', '--show-toplevel'])).toMatch(/bot$/)
  })

  it('an unpushed commit that diverged from the server: no work, the commit is kept', async () => {
    const repo = new RunnerRepo(join(root, 'bot'), bare, 'tok')
    await repo.prepare()
    writeFileSync(join(root, 'bot', 'a.txt'), 'x')
    await repo.complete('第一次', 'done', true)
    // 本地又提交了一个，没推上去
    writeFileSync(join(root, 'bot', 'b.txt'), 'local')
    await mustGit(join(root, 'bot'), ['add', '-A'])
    await mustGit(join(root, 'bot'), ['commit', '-q', '-m', 'unpushed'], { author: ME })
    const unpushed = (await mustGit(join(root, 'bot'), ['rev-parse', 'HEAD'])).slice(0, 12)
    // 另一个 runner 把服务器上的工作分支推进了
    const other = join(root, 'other')
    await mustGit(root, ['clone', '-q', '-b', 'workstation', bare, other])
    writeFileSync(join(other, 'c.txt'), 'other')
    await mustGit(other, ['add', '-A'])
    await mustGit(other, ['commit', '-q', '-m', 'other'], { author: ME })
    await mustGit(other, ['push', '-q', 'origin', 'workstation'])

    const problem = await repo.prepare()
    expect(problem).toContain('分叉')
    expect(problem).toContain(unpushed)
    expect((await mustGit(join(root, 'bot'), ['rev-parse', 'HEAD'])).slice(0, 12)).toBe(unpushed)
  })

  it('nothing changed: nothing to keep', async () => {
    const repo = new RunnerRepo(join(root, 'bot'), bare, 'tok')
    await repo.prepare()
    const outcome = await repo.complete('看看', 'done', false)
    // .gitignore is the only new file
    expect(outcome.kept.length).toBeLessThanOrEqual(1)
  })
})
