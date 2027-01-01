import Database from 'better-sqlite3'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { it, describe, expect, beforeEach, afterEach, vi } from 'vitest'
import { initAssetDataModel } from '../sqliteDataBase/models/assetData'
import { initAssetFolderModel } from '../sqliteDataBase/models/assetFolder'
import { referenceWorkspace } from './referenceWorkspace'

vi.mock('electron', () => ({ app: {} }))
vi.mock('../services/webSearch', () => ({ searchWeb: vi.fn() }))
let root: string
let db: Database.Database
vi.mock('../sqliteDataBase/VaultManager', () => ({
  SYSTEM_VAULT_KEYS: { AIGC: 'aigc' },
  VaultType: { NETWORK: 'network' },
  VaultManager: {
    getInstance: () => ({
      getVaultBySystemKey: () => ({ id: 'test', path: join(root, 'vault') }),
      withVaultDatabase: (_id: string, fn: (db: Database.Database) => unknown) => fn(db)
    })
  }
}))
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'ref-board-'))
  db = new Database(':memory:')
  initAssetFolderModel(db)
  initAssetDataModel(db)
})
afterEach(async () => {
  db.close()
  await rm(root, { recursive: true, force: true })
})
const video = {
  id: 'V2',
  origin: 'web',
  title: 'Flight',
  kind: 'video',
  source: 'https://www.bilibili.com/video/BV14L41147JS?p=2',
  start: 2.1,
  end: 5.4
}

describe('打开存下来的参考板', () => {
  const open = async (items: unknown[]): ReturnType<typeof referenceWorkspace> => {
    const workspace = { current: 'one', boards: [{ id: 'one', title: '机库', items }] }
    await writeFile(join(root, 'workspace.json'), JSON.stringify(workspace))
    return referenceWorkspace(root, { action: 'load' })
  }

  it('换了电脑、数据目录变了也打得开，预览图认到现在的目录', async () => {
    const name = 'a'.repeat(64) + '.jpg'
    const { workspace, skipped } = await open([
      {
        id: 'a',
        title: 'A',
        kind: 'image',
        origin: 'web',
        source: 'https://example.com/a',
        preview: 'D:\\old user\\reference-boards\\previews\\' + name
      }
    ])
    expect(skipped).toBeUndefined()
    expect(workspace!.boards[0].items[0].preview).toBe(join(root, 'previews', name))
    expect(await referenceWorkspace(root, { action: 'save', workspace })).toEqual({})
  })
  it('坏掉的一项不连累别的，原件先备份', async () => {
    const { workspace, skipped } = await open([video, { ...video, id: 'x', source: 'file:///a' }])
    expect(workspace!.boards[0].items.map((i) => i.id)).toEqual(['V2'])
    expect(skipped).toBe(1)
    const backup = (await readdir(root)).find((file) => file.endsWith('.bak'))!
    expect(await readFile(join(root, backup), 'utf8')).toContain('file:///a')
    // 再打开就是好的，不再备份和提示
    expect((await referenceWorkspace(root, { action: 'load' })).skipped).toBeUndefined()
    expect((await readdir(root)).filter((file) => file.endsWith('.bak'))).toHaveLength(1)
  })
  it('mkv 视频存得下', async () => {
    const clip = { id: 'c', title: '', kind: 'video', origin: 'local', source: 'C:\\clip.mkv' }
    const workspace = { current: 'one', boards: [{ id: 'one', title: '', items: [clip] }] }
    expect(await referenceWorkspace(root, { action: 'save', workspace })).toEqual({})
  })
})

describe('personal reference boards', () => {
  it('restores clip metadata and never stores unsafe content, without blocking the other items', async () => {
    expect(await referenceWorkspace(root, { action: 'load' })).toEqual({})
    const board = {
      id: 'one',
      title: 'View',
      items: [video],
      retained: [{ id: 'V2', note: 'pan', exclude: false, uses: ['camera'], start: 2.2, end: 3.1 }]
    }
    const workspace = { current: 'one', boards: [board] }
    await referenceWorkspace(root, { action: 'save', workspace })
    for (const extra of [
      { source: 'file:///a.txt' },
      { preview: join(root, 'secret.jpg') },
      { videoUrl: 'http://127.0.0.1/test.mp4' },
      { start: null }
    ]) {
      const items = [video, { ...video, id: 'bad', ...extra }]
      expect(
        await referenceWorkspace(root, {
          action: 'save',
          workspace: { ...workspace, boards: [{ ...board, items }] }
        })
      ).toEqual({ skipped: 1 })
      expect(await referenceWorkspace(root, { action: 'load' })).toEqual({ workspace })
    }
  })
  it('round-trips a mixed selection through the vault and SQLite without downloading video or duplicating files', async () => {
    const photo = join(root, 'a.png')
    const movie = join(root, 'b.mp4')
    await writeFile(photo, 'image bytes')
    await writeFile(movie, 'local movie')
    const { items, skipped } = await referenceWorkspace(root, {
      action: 'import',
      paths: [photo, movie, join(root, 'missing.jpg')]
    })
    expect(skipped).toBe(1)
    expect(items?.map((i) => i.kind)).toEqual(['image', 'video'])
    const selection = [...items!, video, { ...video, source: 'http://localhost/watch' }]
    for (let pass = 0; pass < 2; pass++) {
      expect(await referenceWorkspace(root, { action: 'collect', items: selection })).toEqual({
        saved: 3,
        links: 1,
        skipped: 1
      })
    }
    const rows = db
      .prepare("SELECT filePath FROM assetData WHERE folderKey='AIGC_reference' ORDER BY id")
      .all() as { filePath: string }[]
    expect(rows).toHaveLength(3)
    expect(await readFile(rows[0].filePath, 'utf8')).toBe('image bytes')
    expect(await readFile(rows[1].filePath, 'utf8')).toBe('local movie')
    expect(rows[2].filePath).toMatch(/\.url$/)
    const back = await referenceWorkspace(root, {
      action: 'import',
      paths: rows.map((r) => r.filePath)
    })
    expect(back.items?.[2]).toMatchObject({ source: video.source, start: 2.1, end: 5.4 })
    expect(await readFile(movie, 'utf8')).toBe('local movie')
  })
})
