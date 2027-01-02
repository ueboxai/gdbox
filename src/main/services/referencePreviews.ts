/**
 * 搜来的预览图，没人留下的过期清掉。
 *
 * 只清登记过的：参考板自己搜图、自动收集时新存下的才登记。放进过参考板、对话里用过的
 * 立刻划掉，以后也不清 —— 它的路径可能已经写进了对话。没登记的一律不动。
 */
import { readdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { logger } from './logger'

/** savePreview 存下来的图 */
export const PICTURE_NAME = /^[a-f0-9]{64}\.(?:jpg|png)$/
const LIST = 'unused.json'
const EXPIRES = 30 * 24 * 60 * 60 * 1000

interface Ledger {
  file: string
  /** 文件名 → 存下的时间 */
  unused: Map<string, number>
  /** 同一张图，对话和搜图可能同时在存，先说留下的算数 */
  kept: Set<string>
  dirty: boolean
  writing?: Promise<void>
}
const ledgers = new Map<string, Promise<Ledger>>()

async function read(file: string): Promise<Ledger> {
  let list: unknown
  try {
    list = JSON.parse(await readFile(file, 'utf8'))
  } catch {
    // 还没有，或者坏了。不知道哪些能清，就都留着
  }
  const entries = Object.entries(list ?? {}).filter(
    (entry): entry is [string, number] => PICTURE_NAME.test(entry[0]) && Number.isFinite(entry[1])
  )
  return { file, unused: new Map(entries), kept: new Set(), dirty: false }
}
function ledgerOf(folder: string): Promise<Ledger> {
  let ledger = ledgers.get(folder)
  if (!ledger) ledgers.set(folder, (ledger = read(join(folder, LIST))))
  return ledger
}
function write(ledger: Ledger): Promise<void> {
  ledger.dirty = true
  ledger.writing ??= (async () => {
    try {
      while (ledger.dirty) {
        ledger.dirty = false
        await writeFile(ledger.file + '.tmp', JSON.stringify(Object.fromEntries(ledger.unused)))
        await rename(ledger.file + '.tmp', ledger.file)
      }
    } catch (error) {
      logger.warn(`[ReferencePreviews] 登记没写下来：${String(error)}`)
    } finally {
      ledger.writing = undefined
    }
  })()
  return ledger.writing
}

/** 刚搜来的，还没人要 */
export async function markUnused(folder: string, name: string): Promise<void> {
  const ledger = await ledgerOf(folder)
  if (ledger.kept.has(name)) return
  ledger.unused.set(name, Date.now())
  await write(ledger)
}
/** 有人留下了，以后不清 */
export async function keepPreviews(folder: string, names: string[]): Promise<void> {
  const ledger = await ledgerOf(folder)
  let changed = false
  for (const name of names) {
    ledger.kept.add(name)
    changed = ledger.unused.delete(name) || changed
  }
  if (changed) await write(ledger)
}
/** 清掉过期的。启动时做一次：这时画布上没有上次搜到的图 */
export async function clearPreviews(root: string, folder: string): Promise<void> {
  const ledger = await ledgerOf(folder)
  if (!ledger.unused.size) return
  // 参考板和它的备份里还写着的，不管登记成什么都留下
  const files = (await readdir(root)).filter((name) => name.startsWith('workspace.json'))
  const boards = await Promise.all(files.map((name) => readFile(join(root, name), 'utf8')))
  const used = [...ledger.unused.keys()].filter((name) => boards.some((b) => b.includes(name)))
  await keepPreviews(folder, used)
  const old = [...ledger.unused].filter(([, time]) => Date.now() - time > EXPIRES)
  if (!old.length) return
  for (const [name] of old) {
    if (ledger.kept.has(name)) continue
    try {
      await unlink(join(folder, name))
    } catch (error) {
      // 正被占用，下次再清
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') continue
    }
    ledger.unused.delete(name)
  }
  await write(ledger)
}
