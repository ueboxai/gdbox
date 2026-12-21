/** @vitest-environment node */
import { promises as fs } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { projectLastOpenTime, readProjectsLastOpened } from './recentProjects'

let root: string

beforeEach(async () => {
  root = await fs.mkdtemp(join(tmpdir(), 'gdbox-recent-'))
})

afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true })
})

async function project(name: string): Promise<string> {
  const dir = join(root, name)
  await fs.mkdir(dir, { recursive: true })
  await fs.writeFile(join(dir, 'project.godot'), 'config_version=5\n')
  return dir
}

async function touch(path: string, iso: string): Promise<void> {
  const time = new Date(iso)
  await fs.utimes(path, time, time)
}

describe('projectLastOpenTime', () => {
  it('编辑器留下的布局、元数据文件里取最新的', async () => {
    const dir = await project('a')
    await fs.mkdir(join(dir, '.godot', 'editor'), { recursive: true })
    const layout = join(dir, '.godot', 'editor', 'editor_layout.cfg')
    const meta = join(dir, '.godot', 'editor', 'project_metadata.cfg')
    await fs.writeFile(layout, '')
    await fs.writeFile(meta, '')
    await touch(layout, '2026-12-01T00:00:00Z')
    await touch(meta, '2026-12-10T00:00:00Z')
    // .godot 目录本身更新也不算：导入、无头检查都会碰它
    await touch(join(dir, '.godot'), '2026-12-15T00:00:00Z')

    expect(await projectLastOpenTime(dir)).toBe('2026-12-10T00:00:00.000Z')
  })

  it('没被编辑器开过就退回 .godot 目录，再退回 project.godot', async () => {
    const withCache = await project('b')
    await fs.mkdir(join(withCache, '.godot'))
    await touch(join(withCache, '.godot'), '2026-11-01T00:00:00Z')
    expect(await projectLastOpenTime(withCache)).toBe('2026-11-01T00:00:00.000Z')

    const bare = await project('c')
    await touch(join(bare, 'project.godot'), '2026-10-01T00:00:00Z')
    expect(await projectLastOpenTime(bare)).toBe('2026-10-01T00:00:00.000Z')
  })
})

describe('readProjectsLastOpened', () => {
  it('不在 Godot 名单里的工程也有时间；目录不存在的不出现', async () => {
    const dir = await project('d')
    await touch(join(dir, 'project.godot'), '2026-12-20T00:00:00Z')

    expect(await readProjectsLastOpened([dir, join(root, 'missing')])).toEqual({
      [dir]: '2026-12-20T00:00:00.000Z'
    })
  })
})
