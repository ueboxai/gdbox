import { app, type IpcMainInvokeEvent } from 'electron'
import { createHash, randomUUID } from 'node:crypto'
import { createReadStream, constants } from 'node:fs'
import {
  copyFile,
  mkdir,
  readFile,
  realpath,
  rename,
  stat,
  unlink,
  writeFile
} from 'node:fs/promises'
import { basename, extname, isAbsolute, join, resolve } from 'node:path'
import { z } from 'zod'
import {
  referenceFileKind as kindOf,
  referenceUses,
  type ReferenceCandidate,
  type ReferenceWorkspace,
  type WorkspaceResult
} from '../../shared/referenceBoard'
import { referenceMedia } from '../../shared/referencePlayback'
import {
  AIGC_ROOT_FOLDER_KEY,
  AIGC_REFERENCE_LIBRARY_FOLDER_KEY as folderKey,
  AIGC_REFERENCE_LIBRARY_FOLDER_NAME as folderName
} from '../../shared/aigcReferenceLibrary'
import { checkNavigationUrl } from '../services/agentBrowser/urlPolicy'
import { searchReferences } from '../services/referenceSearch'
import { logger } from '../services/logger'

const id = z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/)
const text = z.string().max(4096)
const seconds = z.number().finite().min(0).max(604800).optional()
const point = z.number().finite().min(0).max(100)
const item = z.object({
  id,
  title: text,
  kind: z.enum(['image', 'video']),
  origin: z.enum(['local', 'web', 'aigc']),
  source: text.min(1),
  preview: text.optional(),
  videoUrl: text.optional(),
  model: text.optional(),
  prompt: text.optional(),
  author: text.optional(),
  direction: text.optional(),
  reason: text.optional(),
  analysis: z.enum(['frames', 'video']).optional(),
  start: seconds,
  end: seconds
})
const board = z.object({
  id,
  title: z.string().max(120),
  note: z.string().max(1000).optional(),
  items: z.array(item).max(300),
  retained: z
    .array(
      z.object({
        id,
        uses: z.array(z.enum(referenceUses)).max(referenceUses.length),
        exclude: z.boolean(),
        note: z.string().max(500),
        start: seconds,
        end: seconds,
        region: z.object({ x: point, y: point, width: point, height: point }).optional()
      })
    )
    .max(300)
    .optional()
})
const workspace = z.object({ current: id, boards: z.array(board).min(1).max(100) })
/** 每一项先不验，由 usable 逐项判断，坏一项不连累别的 */
const stored = z.looseObject({ boards: z.array(z.looseObject({ items: z.array(z.unknown()) })) })
const request = z.discriminatedUnion('action', [
  z.object({ action: z.literal('load') }),
  z.object({ action: z.literal('save'), workspace: stored }),
  z.object({ action: z.literal('import'), paths: z.array(text).min(1).max(300) }),
  z.object({
    action: z.literal('search'),
    kind: z.enum(['image', 'video']),
    query: z.string().trim().min(1).max(2048)
  }),
  z.object({ action: z.literal('collect'), items: z.array(item).min(1).max(300) })
])

function publicLink(source: string): boolean {
  const checked = checkNavigationUrl(source, { allowLocalNetwork: false })
  return (
    checked.ok &&
    !checked.url.port &&
    !checked.url.username &&
    !checked.url.password &&
    !/[\r\n]/.test(source)
  )
}
function allowedFile(file: string): boolean {
  return isAbsolute(file) && !/^[\\/]{2}/.test(file) && !file.slice(2).includes(':')
}
function validItem(entry: ReferenceCandidate, root: string): boolean {
  if (entry.origin !== 'web')
    return allowedFile(entry.source) && kindOf(entry.source) === entry.kind
  return (
    publicLink(entry.source) &&
    (!entry.videoUrl || publicLink(entry.videoUrl)) &&
    (!entry.preview ||
      (/^[a-f0-9]{64}\.jpg$/.test(basename(entry.preview)) &&
        resolve(entry.preview) === join(root, 'previews', basename(entry.preview))))
  )
}

/** 预览图挪了位置（换电脑、换用户）就认现在的目录，路径里只有文件名算数 */
function relocate(entry: ReferenceCandidate, root: string): ReferenceCandidate {
  const [folder, name] = entry.preview?.split(/[\\/]/).slice(-2) ?? []
  if (entry.origin !== 'web' || folder !== 'previews' || !name) return entry
  return { ...entry, preview: join(root, 'previews', name) }
}
function usable(
  raw: z.infer<typeof stored>,
  root: string
): { state: ReferenceWorkspace; skipped: number } {
  let skipped = 0
  const boards = raw.boards.map((entry) => ({
    ...entry,
    items: entry.items.flatMap((value) => {
      const parsed = item.safeParse(value)
      const found = parsed.success ? relocate(parsed.data, root) : undefined
      if (found && validItem(found, root)) return [found]
      skipped++
      return []
    })
  }))
  const state = workspace.parse({ ...raw, boards })
  if (!state.boards.some((b) => b.id === state.current)) throw new Error('Invalid workspace')
  return { state, skipped }
}
async function writeWorkspace(
  root: string,
  file: string,
  state: ReferenceWorkspace
): Promise<void> {
  await mkdir(root, { recursive: true })
  const temp = file + '.' + randomUUID() + '.tmp'
  try {
    await writeFile(temp, JSON.stringify(state), { flag: 'wx' })
    await rename(temp, file)
  } finally {
    await unlink(temp).catch(() => undefined)
  }
}
/** 坏掉的那几项跳过，别的照常打开。跳过之前先留一份原件 */
async function readWorkspace(root: string, file: string, json: string): Promise<WorkspaceResult> {
  const { state, skipped } = usable(stored.parse(JSON.parse(json)), root)
  if (!skipped) return { workspace: state }
  await copyFile(file, `${file}.${Date.now()}.bak`)
  logger.warn(`[ReferenceWorkspace] ${skipped} 项读不出来，原件已备份`)
  // 写回去，不然每次打开都再备份、再提示一遍
  await writeWorkspace(root, file, state).catch((error: unknown) =>
    logger.warn(`[ReferenceWorkspace] 去掉坏项后没能存回去：${String(error)}`)
  )
  return { workspace: state, skipped }
}

async function localCandidate(file: string): Promise<ReferenceCandidate> {
  if (!allowedFile(file)) throw new Error('Invalid media path')
  const source = await realpath(file)
  const info = await stat(source)
  if (!allowedFile(source) || !info.isFile() || !info.size) throw new Error('Missing file')
  const title = basename(source)
  const kind = kindOf(source)
  if (kind) return { id: randomUUID(), title, source, kind, origin: 'local' }
  // Only our own public-video bookmarks. Never execute a shortcut or fetch its target on import.
  if (/\.url$/i.test(title) && info.size < 16384) {
    const body = await readFile(source, 'utf8')
    const url = body.match(/^URL=(https?:\/\/[^\r\n]+)$/im)?.[1]
    const meta = body.match(/^GDBoxVideo=(.+)$/m)?.[1]
    if (url && meta && publicLink(url)) {
      const parsed = item.parse({
        ...JSON.parse(meta),
        id: randomUUID(),
        source: url,
        kind: 'video',
        origin: 'web'
      })
      if (
        !parsed.preview &&
        (!parsed.videoUrl || publicLink(parsed.videoUrl)) &&
        referenceMedia(parsed)
      )
        return parsed
    }
  }
  throw new Error('Unsupported media')
}

async function digest(path: string): Promise<string> {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk)
  return hash.digest('hex')
}

async function collect(entry: ReferenceCandidate, root: string): Promise<boolean> {
  if (!validItem(entry, root)) throw new Error('Unsupported reference')
  const link = entry.origin === 'web' && entry.kind === 'video'
  let path: string | undefined
  let bookmark = ''
  if (link) {
    const { title, start, end, videoUrl } = entry
    if (!referenceMedia(entry)) throw new Error('Unsupported video page')
    bookmark = `[InternetShortcut]\r\nURL=${entry.source}\r\nGDBoxVideo=${JSON.stringify({ title, start, end, videoUrl })}\r\n`
  } else {
    path = entry.origin === 'web' ? entry.preview : entry.source
    if (
      !path ||
      (await realpath(path)) !== resolve(path) ||
      kindOf(path) !== entry.kind ||
      !(await stat(path)).isFile()
    )
      throw new Error('File unavailable')
  }
  const vault = await import('../services/aigcVaultService')
  vault.assertAIGCVaultLocalWritesAllowed()
  const dir = await vault.ensureAIGCDirectory('AIGC', folderName)
  const hash = path ? await digest(path) : createHash('sha256').update(bookmark).digest('hex')
  const extension = path ? extname(path).toLowerCase() : '.url'
  const fileName = hash + extension
  const target = join(dir, fileName)
  try {
    if (path) await copyFile(path, target, constants.COPYFILE_EXCL)
    else await writeFile(target, bookmark, { flag: 'wx' })
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EEXIST' || (await digest(target)) !== hash) throw e
  }
  const { createAssetData } = await import('../sqliteDataBase/models/assetData')
  const info = await stat(target)
  const display =
    basename(entry.title)
      .replace(/[\\/:*?"<>|]/g, ' ')
      .trim()
      .slice(0, 100) || 'Reference'
  const name = display.toLowerCase().endsWith(extension) ? display : display + extension
  await vault.withAIGCVaultDatabase((db) => {
    vault.ensureFolderRecord(db, AIGC_ROOT_FOLDER_KEY, null, 'system', 'AIGC')
    vault.ensureFolderRecord(db, folderKey, AIGC_ROOT_FOLDER_KEY, 'folder', folderName)
    const lookup = db.prepare(
      'SELECT assetKey FROM assetData WHERE folderKey = ? AND filePath = ? AND isDelete = 0 LIMIT 1'
    )
    if (lookup.get(folderKey, target)) return
    createAssetData(db, {
      assetKey: 'ref_' + randomUUID(),
      folderKey,
      assetName: name,
      filePath: target,
      originPath: target,
      fileSize: info.size,
      fileExtension: extension.slice(1),
      modifiedTime: info.mtime.toISOString(),
      processorType: 'AIGC',
      assetType: 'AIGC',
      classNameCn: folderName,
      note: entry.origin === 'web' ? entry.source : entry.title
    })
    if (!lookup.get(folderKey, target)) throw new Error('Asset not indexed')
  })
  return link
}

export async function referenceWorkspace(root: string, raw: unknown): Promise<WorkspaceResult> {
  const data = request.parse(raw)
  const file = join(root, 'workspace.json')
  if (data.action === 'load') {
    const json = await readFile(file, 'utf8').catch((e: NodeJS.ErrnoException) => {
      if (e.code === 'ENOENT') return undefined
      throw e
    })
    return json === undefined ? {} : readWorkspace(root, file, json)
  }
  if (data.action === 'save') {
    const { state, skipped } = usable(data.workspace, root)
    await writeWorkspace(root, file, state)
    return skipped ? { skipped } : {}
  }
  if (data.action === 'search') {
    const explicit = /^https?:\/\//i.test(data.query)
    const { candidates } = await searchReferences(
      { kind: data.kind, limit: 8, ...(explicit ? { urls: [data.query] } : { query: data.query }) },
      join(root, 'previews')
    )
    return { items: candidates.map((c) => ({ ...c, id: randomUUID() })) }
  }
  if (data.action === 'import') {
    const items: ReferenceCandidate[] = []
    for (const path of data.paths) {
      try {
        items.push(await localCandidate(path))
      } catch {
        /* Count files that moved or are not playable. */
      }
    }
    return { items, skipped: data.paths.length - items.length }
  }
  let saved = 0
  let links = 0
  for (const entry of data.items) {
    try {
      if (await collect(entry, root)) links++
      saved++
    } catch {
      /* Preserve successful assets even when another source is missing. */
    }
  }
  return { saved, links, skipped: data.items.length - saved }
}

export async function handleReferenceWorkspace(
  event: IpcMainInvokeEvent,
  raw: unknown
): Promise<{ success: true; data: WorkspaceResult } | { success: false; error: string }> {
  try {
    if (event.senderFrame !== event.sender.mainFrame) throw new Error('Invalid sender')
    const action = (raw as { action?: unknown })?.action
    if (
      action === 'generationModels' ||
      action === 'generate' ||
      action === 'stopGeneration' ||
      action === 'resumeGeneration'
    ) {
      const { handleGeneration } = await import('./referenceGeneration')
      const root = join(app.getPath('userData'), 'reference-boards')
      return {
        success: true,
        data: await handleGeneration(
          event.sender,
          raw,
          async () => (await referenceWorkspace(root, { action: 'load' })).workspace
        )
      }
    }
    return {
      success: true,
      data: await referenceWorkspace(join(app.getPath('userData'), 'reference-boards'), raw)
    }
  } catch {
    return { success: false, error: 'Reference workspace unavailable' }
  }
}
