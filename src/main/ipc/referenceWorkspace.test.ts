import Database from 'better-sqlite3'
import sharp from 'sharp'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { it, describe, expect, beforeEach, afterEach, vi } from 'vitest'
import { initAssetDataModel } from '../sqliteDataBase/models/assetData'
import { initAssetFolderModel } from '../sqliteDataBase/models/assetFolder'
import { referenceWorkspace } from './referenceWorkspace'

const vision = vi.hoisted(() => vi.fn())
vi.mock('electron', () => ({ app: {} }))
vi.mock('../services/configuredImageAnalysis', () => ({ analyzeImageWithConfiguredModel: vision }))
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
  vision.mockReset()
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

async function picture(color: string): Promise<Buffer> {
  return sharp({ create: { width: 400, height: 200, channels: 3, background: color } })
    .png()
    .toBuffer()
}

describe('粘贴和找相似', () => {
  it('粘贴的截图存进参考板自己的文件夹，能随参考板一起存盘', async () => {
    const { items } = await referenceWorkspace(root, {
      action: 'paste',
      data: new Uint8Array(await picture('red'))
    })
    expect(items![0]).toMatchObject({ origin: 'local', kind: 'image' })
    expect(items![0].source.startsWith(join(root, 'pasted'))).toBe(true)
    const layout = { [items![0].id]: { x: 1, y: 2, w: 300, ratio: 2 } }
    const workspace = { current: 'one', boards: [{ id: 'one', title: '', items, layout }] }
    await referenceWorkspace(root, { action: 'save', workspace })
    expect(await referenceWorkspace(root, { action: 'load' })).toEqual({ workspace })
  })
  it('透明底的图标存下来还是透明底', async () => {
    const icon = await sharp({
      create: { width: 64, height: 64, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } }
    })
      .png()
      .toBuffer()
    const { items } = await referenceWorkspace(root, {
      action: 'paste',
      data: new Uint8Array(icon)
    })
    expect(items![0].source).toMatch(/\.png$/)
    expect((await sharp(items![0].source).stats()).isOpaque).toBe(false)
  })
  it('粘贴进来的不是图片就报错，不留下文件', async () => {
    await expect(
      referenceWorkspace(root, { action: 'paste', data: new Uint8Array([1, 2, 3]) })
    ).rejects.toThrow()
  })
  it('几张图拼成一张去看，只看框选的部分，回答整理成搜索词', async () => {
    const file = join(root, 'a.png')
    await writeFile(file, await picture('red'))
    const own = { origin: 'local', kind: 'image', title: 'A', source: file }
    vision.mockResolvedValueOnce({ content: '\n「机甲 机库 冷光」\n说明' })
    const region = { x: 0, y: 0, width: 50, height: 100 }
    expect(
      await referenceWorkspace(root, {
        action: 'similar',
        items: [
          { ...own, id: '1', region, uses: ['light'] },
          { ...own, id: '2', uses: [] },
          { ...own, id: '3', source: join(root, 'gone.png'), uses: [] }
        ]
      })
    ).toEqual({ query: '机甲 机库 冷光' })
    expect(vision).toHaveBeenCalledOnce()
    const sent = vision.mock.calls[0][0]
    expect(sent.prompt).toContain('光影')
    const { width, height } = await sharp(Buffer.from(sent.imageData, 'base64')).metadata()
    expect([width, height]).toEqual([1280, 640])
  })
  it('没有可看的图、没配看图模型，各说各的原因', async () => {
    const gone = {
      id: '1',
      origin: 'local',
      kind: 'image',
      title: 'A',
      source: join(root, 'x.png')
    }
    const ask = (source: string): Promise<unknown> =>
      referenceWorkspace(root, { action: 'similar', items: [{ ...gone, source, uses: [] }] })
    expect(await ask(gone.source)).toEqual({ issue: 'noPicture' })
    const file = join(root, 'a.png')
    await writeFile(file, await picture('red'))
    vision.mockResolvedValueOnce(undefined)
    expect(await ask(file)).toEqual({ issue: 'noVision' })
  })
})

describe('打开存下来的参考板', () => {
  const name = 'a'.repeat(64)
  const open = async (items: unknown[]): ReturnType<typeof referenceWorkspace> => {
    const workspace = { current: 'one', boards: [{ id: 'one', title: '机库', items }] }
    await mkdir(root, { recursive: true })
    await writeFile(join(root, 'workspace.json'), JSON.stringify(workspace))
    return referenceWorkspace(root, { action: 'load' })
  }
  const old = 'D:\\old user\\reference-boards\\'

  it('换了电脑、数据目录变了也打得开，图认到现在的目录', async () => {
    const web = {
      id: 'a',
      title: 'A',
      kind: 'image',
      origin: 'web',
      source: 'https://example.com/a',
      preview: `${old}previews\\${name}.jpg`
    }
    const pasted = { ...web, id: 'b', origin: 'local', preview: undefined }
    const { workspace, skipped } = await open([
      web,
      { ...pasted, source: `${old}pasted\\${name}.png` },
      { ...pasted, id: 'c', source: 'D:\\art\\c.png' }
    ])
    expect(skipped).toBeUndefined()
    const [first, second, third] = workspace!.boards[0].items
    expect(first.preview).toBe(join(root, 'previews', name + '.jpg'))
    expect(second.source).toBe(join(root, 'pasted', name + '.png'))
    expect(third.source).toBe('D:\\art\\c.png')
    await referenceWorkspace(root, { action: 'save', workspace })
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
  it('mkv 视频、用了很多张参考的生成结果都存得下', async () => {
    const made = {
      id: 'made',
      title: '',
      kind: 'image',
      origin: 'aigc',
      source: 'C:\\made.png',
      from: Array.from({ length: 40 }, (_, n) => 'i' + n)
    }
    const clip = { ...made, id: 'clip', kind: 'video', origin: 'local', source: 'C:\\clip.mkv' }
    const workspace = { current: 'one', boards: [{ id: 'one', title: '', items: [made, clip] }] }
    expect(await referenceWorkspace(root, { action: 'save', workspace })).toEqual({})
  })
})

describe('personal reference boards', () => {
  it('连着存两份，留下的是后发来的那份', async () => {
    const save = (title: string, count: number): Promise<unknown> => {
      const items = Array.from({ length: count }, (_, n) => ({ ...video, id: 'v' + n }))
      const workspace = { current: 'one', boards: [{ id: 'one', title, items }] }
      return referenceWorkspace(root, { action: 'save', workspace })
    }
    await Promise.all([save('旧', 300), save('新', 1)])
    const { workspace } = await referenceWorkspace(root, { action: 'load' })
    expect(workspace!.boards[0].title).toBe('新')
  })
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
