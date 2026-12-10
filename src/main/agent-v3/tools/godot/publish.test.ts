// @vitest-environment node
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../../playtest/instance', () => ({
  playtests: () => {
    throw new Error('tests pass their own service')
  },
  broadcastProgress: vi.fn()
}))

import { projectKey, type PlaytestService } from '../../../playtest/service'
import {
  createManagePlaytestTool,
  createPlaytestStatusTool,
  createPublishPlaytestTool,
  describeFailure,
  describeOverview
} from './publish'

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function project(): string {
  const dir = mkdtempSync(join(tmpdir(), 'publish-tool-'))
  dirs.push(dir)
  writeFileSync(join(dir, 'project.godot'), '')
  return dir
}

const game = {
  id: 'g1',
  project_key: 'k',
  title: 'Jumper',
  url: 'https://abc.gdbox.app/',
  status: 'live' as const,
  live_version: 'v1',
  published_at: 1,
  delete_after: null,
  takedown_reason: null,
  versions: [{ id: 'v1', published_at: 1, bytes: 40 * 1024 * 1024, live: true }]
}

type ToolResult = ReturnType<ReturnType<typeof createPublishPlaytestTool>['execute']>

function run(
  service: Partial<PlaytestService>,
  args: Record<string, unknown>,
  signal?: AbortSignal
): { reports: string[]; result: ToolResult } {
  const tool = createPublishPlaytestTool(() => service as PlaytestService)
  const reports: string[] = []
  return {
    reports,
    result: tool.execute('call-1', args as never, signal, (partial) => {
      const text = partial.content.find((c) => c.type === 'text')
      if (text && 'text' in text) reports.push(text.text)
    })
  }
}

describe('publish_playtest', () => {
  it('每次发布都要当场批准', () => {
    const tool = createPublishPlaytestTool(() => ({}) as PlaytestService)
    expect(tool.unrealBox.risk).toBe('destructive')
    expect(tool.unrealBox.requiresExplicitApproval).toBe(true)
  })

  it('发布成功回链接，标题默认用目录名，进度报给界面', async () => {
    const dir = project()
    const publish = vi.fn(async (_dir: string, _title: string, onProgress) => {
      onProgress({ projectPath: _dir, stage: 'upload', done: 1, total: 4 })
      return { ok: true as const, data: game }
    })
    const { result, reports } = run({ publish, cancel: vi.fn() }, { project_path: dir })
    const text = (await result).content.map((c) => ('text' in c ? c.text : '')).join('')
    expect(publish.mock.calls[0][1]).toBe(dir.split(/[\\/]/).pop())
    expect(text).toContain('https://abc.gdbox.app/')
    expect(text).toContain('40.0 MB')
    expect(reports).toContain('Uploading 25%')
  })

  it('失败时把原因交给模型，不当成成功', async () => {
    const dir = project()
    const publish = vi.fn(async () => ({
      ok: false as const,
      error: { code: 'too_large', detail: { limit: 100 * 1024 * 1024, bytes: 130 * 1024 * 1024 } }
    }))
    await expect(run({ publish, cancel: vi.fn() }, { project_path: dir }).result).rejects.toThrow(
      'This build is 130.0 MB, over the 100.0 MB limit per playtest.'
    )
  })

  it('用户按停止时取消这次发布', async () => {
    const dir = project()
    const controller = new AbortController()
    const cancel = vi.fn()
    const publish = vi.fn(async () => {
      controller.abort()
      return { ok: false as const, error: { code: 'cancelled' } }
    })
    await run({ publish, cancel }, { project_path: dir }, controller.signal).result.catch(() => {})
    expect(cancel).toHaveBeenCalledWith(dir)
  })

  it('没连 Box Plan 时让模型去连', () => {
    expect(describeFailure({ code: 'not_connected' })).toContain('box_plan')
  })
})

describe('playtest_status', () => {
  const overview = {
    tier: 'paid' as const,
    paid_until: 1800000000,
    limits: { games: 10, bytes: 500 * 1024 * 1024 },
    games: [
      game,
      {
        ...game,
        id: 'g2',
        title: 'Old',
        project_key: 'other',
        status: 'suspended' as const,
        delete_after: 1800000000
      }
    ]
  }

  it('只读；列出额度、链接、版本，并对回本机项目目录', async () => {
    const tool = createPlaytestStatusTool(
      () => ({ overview: async () => ({ ok: true as const, data: overview }) }) as never,
      async () => [{ path: 'C:/Games/Jumper', name: 'Jumper' }]
    )
    expect(tool.unrealBox.risk).toBe('safe')
    const withKey = {
      ...overview,
      games: [{ ...game, project_key: projectKey('C:/Games/Jumper') }]
    }
    const text = describeOverview(withKey, [{ path: 'C:/Games/Jumper', name: 'Jumper' }])
    expect(text).toContain('1 of 10 used')
    expect(text).toContain('500.0 MB')
    expect(text).toContain('https://abc.gdbox.app/')
    expect(text).toContain('C:/Games/Jumper')
    expect(text).toContain('v1')
    const result = await tool.execute('c', {} as never)
    const all = result.content.map((c) => ('text' in c ? c.text : '')).join('')
    // 被停的不占名额，写明哪天删
    expect(all).toContain('1 of 10 used')
    expect(all).toContain('subscription ended')
  })
})

describe('manage_playtest', () => {
  it('每次当场批准；三个动作各调对应的服务方法', async () => {
    const stop = vi.fn(async () => ({ ok: true as const, data: null }))
    const rotate = vi.fn(async () => ({
      ok: true as const,
      data: { ...game, url: 'https://new.gdbox.app/' }
    }))
    const rollback = vi.fn(async () => ({ ok: true as const, data: game }))
    const pause = vi.fn(async () => ({
      ok: true as const,
      data: { ...game, status: 'paused' as const }
    }))
    const tool = createManagePlaytestTool(() => ({ stop, rotate, rollback, pause }) as never)
    expect(tool.unrealBox.risk).toBe('destructive')
    expect(tool.unrealBox.requiresExplicitApproval).toBe(true)

    const text = async (args: Record<string, unknown>): Promise<string> =>
      (await tool.execute('c', args as never)).content
        .map((c) => ('text' in c ? c.text : ''))
        .join('')
    expect(await text({ action: 'new_link', game_id: 'g1' })).toContain('https://new.gdbox.app/')
    expect(await text({ action: 'rollback', game_id: 'g1', version_id: 'v0' })).toContain('v0')
    expect(rollback).toHaveBeenCalledWith('g1', 'v0')
    expect(await text({ action: 'delete', game_id: 'g1' })).toContain('Deleted')
    expect(await text({ action: 'unpublish', game_id: 'g1' })).toContain('Unpublished')
    expect(pause).toHaveBeenCalledWith('g1')
    expect(stop).toHaveBeenCalledWith('g1')
    await expect(tool.execute('c', { action: 'rollback', game_id: 'g1' } as never)).rejects.toThrow(
      'version_id'
    )
  })
})

describe('playtest_status 的项目目录', () => {
  it('对不上本机项目时不写目录，免得说成「项目不在了」', () => {
    const text = describeOverview(
      { tier: 'free', paid_until: null, limits: { games: 1, bytes: 1 }, games: [game] },
      []
    )
    expect(text).not.toContain('Project folder')
  })
})
