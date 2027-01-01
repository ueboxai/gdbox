import Database from 'better-sqlite3'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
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

describe('personal reference boards', () => {
  it('restores clip metadata and refuses to overwrite a valid workspace with unsafe content', async () => {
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
      { videoUrl: 'http://127.0.0.1/test.mp4' }
    ]) {
      await expect(
        referenceWorkspace(root, {
          action: 'save',
          workspace: { ...workspace, boards: [{ ...board, items: [{ ...video, ...extra }] }] }
        })
      ).rejects.toThrow()
    }
    expect(await referenceWorkspace(root, { action: 'load' })).toEqual({ workspace })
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
