import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import sharp from 'sharp'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ app: {} }))
vi.mock('./webSearch', () => ({ searchWeb: vi.fn() }))

const DAY = 24 * 60 * 60 * 1000
let root: string
let folder: string
/** 每次都像刚启动：登记只剩文件里那一份 */
async function start(): Promise<
  typeof import('./referencePreviews') & typeof import('./referenceSearch')
> {
  vi.resetModules()
  return { ...(await import('./referencePreviews')), ...(await import('./referenceSearch')) }
}
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'ref-previews-'))
  folder = join(root, 'previews')
})
afterEach(async () => {
  vi.restoreAllMocks()
  await rm(root, { recursive: true, force: true })
})
const picture = (background: string): Promise<Buffer> =>
  sharp({ create: { width: 320, height: 180, channels: 3, background } })
    .png()
    .toBuffer()
const name = (path: string): string => path.slice(-68)
const pictures = async (): Promise<string[]> =>
  (await readdir(folder)).filter((file) => file.endsWith('.jpg')).sort()

it('搜来没人留的过期清掉；对话用过的、参考板留下的不清', async () => {
  const first = await start()
  const unused = name(await first.saveFound(await picture('red'), folder))
  const board = name(await first.saveFound(await picture('green'), folder))
  const chat = name(await first.savePreview(await picture('blue'), folder))
  // 先搜到，后来对话里也用了同一张；反过来也一样
  const both = name(await first.saveFound(await picture('white'), folder))
  await first.savePreview(await picture('white'), folder)
  await first.saveFound(await picture('blue'), folder)
  await first.keepPreviews(folder, [board])

  const soon = await start()
  await soon.clearPreviews(root, folder)
  expect(await pictures()).toEqual([unused, board, chat, both].sort())

  vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 31 * DAY)
  const later = await start()
  await later.clearPreviews(root, folder)
  expect(await pictures()).toEqual([board, chat, both].sort())
})
it('登记没来得及改，参考板或备份里写着的也不清', async () => {
  const first = await start()
  const saved = name(await first.saveFound(await picture('red'), folder))
  const backup = name(await first.saveFound(await picture('green'), folder))
  await first.saveFound(await picture('blue'), folder)
  await writeFile(join(root, 'workspace.json'), JSON.stringify({ preview: saved }))
  await writeFile(join(root, 'workspace.json.1.bak'), JSON.stringify({ preview: backup }))
  vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 31 * DAY)
  const later = await start()
  await later.clearPreviews(root, folder)
  expect(await pictures()).toEqual([saved, backup].sort())
})
it('登记坏了就一张都不清，也不会去删别处的文件', async () => {
  const first = await start()
  await first.saveFound(await picture('red'), folder)
  await writeFile(join(root, 'mine.txt'), 'x')
  vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 31 * DAY)
  for (const list of ['{', '{"../mine.txt":1}', 'null']) {
    await writeFile(join(folder, 'unused.json'), list)
    await (await start()).clearPreviews(root, folder)
  }
  expect(await pictures()).toHaveLength(1)
  expect(await readdir(root)).toContain('mine.txt')
})
