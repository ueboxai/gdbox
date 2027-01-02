import { app, type IpcMainInvokeEvent } from 'electron'
import { createHash, randomUUID } from 'node:crypto'
import { createReadStream, constants } from 'node:fs'
import { copyFile, mkdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises'
import { basename, extname, isAbsolute, join, resolve } from 'node:path'
import { z } from 'zod'
import {
  REFERENCE_BOARDS_MAX,
  REFERENCE_RESULTS,
  referenceFileKind as kindOf,
  referenceUses,
  type ReferenceCandidate,
  type ReferenceWorkspace,
  type SimilarItem,
  type WorkspaceResult
} from '../../shared/referenceBoard'
import { referenceMedia } from '../../shared/referencePlayback'
import {
  AIGC_ROOT_FOLDER_KEY,
  AIGC_REFERENCE_LIBRARY_FOLDER_KEY as folderKey,
  AIGC_REFERENCE_LIBRARY_FOLDER_NAME as folderName
} from '../../shared/aigcReferenceLibrary'
import { checkNavigationUrl } from '../services/agentBrowser/urlPolicy'
import { clearPreviews, keepPreviews, PICTURE_NAME } from '../services/referencePreviews'
import { saveFound, savePreview, searchReferences } from '../services/referenceSearch'
import { logger } from '../services/logger'
import { isPlainFile, realMediaPath } from '../utils/mediaPath'
import { getSharp } from '../utils/sharpLoader'
import { mt } from '../i18n'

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
  end: seconds,
  image: text.optional(),
  suspectAi: z.boolean().optional(),
  from: z.array(id).max(300).optional(),
  ask: text.optional()
})
const region = z.object({ x: point, y: point, width: point, height: point }).optional()
const uses = z.array(z.enum(referenceUses)).max(referenceUses.length)
const need = z.array(z.number().int().min(0).max(300)).max(8)
const spot = z.number().finite().min(-1e6).max(1e6)
const place = z.object({
  x: spot,
  y: spot,
  w: z.number().finite().min(20).max(4000),
  ratio: z.number().finite().min(0.05).max(20)
})
const board = z.object({
  id,
  title: z.string().max(120),
  note: z.string().max(4000).optional(),
  items: z.array(item).max(300),
  layout: z.record(id, place).optional(),
  retained: z
    .array(
      z.object({
        id,
        uses,
        exclude: z.boolean(),
        note: z.string().max(500),
        start: seconds,
        end: seconds,
        region
      })
    )
    .max(300)
    .optional()
})
const workspace = z.object({ current: id, boards: z.array(board).min(1).max(REFERENCE_BOARDS_MAX) })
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
  z.object({
    action: z.literal('similar'),
    items: z
      .array(item.extend({ region, uses: uses.optional() }))
      .min(1)
      .max(16)
  }),
  z.object({
    action: z.literal('gatherPlan'),
    run: id,
    goal: z.string().trim().max(4000),
    items: z.array(item.extend({ region, uses: uses.optional() })).max(16),
    need
  }),
  z.object({
    action: z.literal('gather'),
    run: id,
    query: z.object({
      group: z.number().int().min(0).max(8),
      query: z.string().min(1).max(200),
      site: z.string().max(200).optional()
    }),
    need,
    have: z.array(item).max(300)
  }),
  z.object({ action: z.literal('gatherStop'), run: id }),
  z.object({
    action: z.literal('paste'),
    data: z.instanceof(Uint8Array).refine((bytes) => bytes.length <= 60 * 1024 * 1024)
  }),
  z.object({
    action: z.literal('marks'),
    marks: z.array(z.object({ key: z.string().max(8192), id })).max(300)
  }),
  z.object({ action: z.literal('drop') }),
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
      (PICTURE_NAME.test(basename(entry.preview)) &&
        resolve(entry.preview) === join(root, 'previews', basename(entry.preview))))
  )
}

/** 自己存的图挪了位置（换电脑、换用户）就认现在的目录，路径里只有文件名算数 */
function relocate(entry: ReferenceCandidate, root: string): ReferenceCandidate {
  const path = entry.origin === 'web' ? entry.preview : entry.source
  const [folder, name] = path?.split(/[\\/]/).slice(-2) ?? []
  if (!name || !PICTURE_NAME.test(name)) return entry
  if (entry.origin === 'web' && folder === 'previews')
    return { ...entry, preview: join(root, 'previews', name) }
  if (entry.origin === 'local' && folder === 'pasted')
    return { ...entry, source: join(root, 'pasted', name) }
  return entry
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
  const source = await realMediaPath(file)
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
    if (!path || kindOf(path) !== entry.kind || !(await isPlainFile(path)))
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

const SIMILAR_PROMPT = `你在帮人找相似的参考图。看这些图，写出一句用来搜图的中文关键词。
- 只写 2 到 5 个词，用空格隔开，最重要的放最前面
- 依次写：主体、场景、光线或时间、画面风格；图里看不出来的不写
- 多张图只写它们共同的地方
- 不写人名、作品名、网站名，不加标点和解释`
const USE_WORDS: Record<(typeof referenceUses)[number], string> = {
  layout: '构图',
  palette: '配色',
  light: '光影',
  shape: '造型',
  texture: '材质',
  camera: '镜头角度',
  timing: '动作'
}

/** 看图写出搜图的词。几张图拼成一张送去，只花一次识图 */
async function describeForSearch(items: SimilarItem[], root: string): Promise<WorkspaceResult> {
  const sharp = await getSharp()
  const tiles: Buffer[] = []
  for (const entry of items) {
    if (!validItem(entry, root)) continue
    const path =
      entry.origin !== 'web' && entry.kind === 'image' ? entry.source : (entry.preview ?? '')
    if (!path || tiles.length === 4) continue
    try {
      const upright = await sharp(path, { limitInputPixels: 80_000_000 })
        .rotate()
        .toBuffer({ resolveWithObject: true })
      const part = entry.region
      const { width, height } = upright.info
      const image = sharp(upright.data)
      if (part && part.width > 0 && part.height > 0) {
        const left = Math.min(width - 1, Math.floor((width * part.x) / 100))
        const top = Math.min(height - 1, Math.floor((height * part.y) / 100))
        image.extract({
          left,
          top,
          width: Math.max(1, Math.min(width - left, Math.round((width * part.width) / 100))),
          height: Math.max(1, Math.min(height - top, Math.round((height * part.height) / 100)))
        })
      }
      tiles.push(
        await image
          .flatten({ background: '#fff' })
          .resize(640, 640, { fit: 'contain', background: '#fff' })
          .jpeg({ quality: 85 })
          .toBuffer()
      )
    } catch {
      // 文件挪走了或打不开，用剩下的
    }
  }
  if (!tiles.length) return { issue: 'noPicture' }
  const sheet = await sharp({
    create: { width: 640 * tiles.length, height: 640, channels: 3, background: '#fff' }
  })
    .composite(tiles.map((input, index) => ({ input, left: 640 * index, top: 0 })))
    .jpeg({ quality: 85 })
    .toBuffer()
  const focus = [...new Set(items.flatMap((entry) => entry.uses ?? []))].map((u) => USE_WORDS[u])
  const { analyzeImageWithConfiguredModel } = await import('../services/configuredImageAnalysis')
  const answer = await analyzeImageWithConfiguredModel({
    imageData: sheet.toString('base64'),
    mimeType: 'image/jpeg',
    prompt: SIMILAR_PROMPT + (focus.length ? `\n- 重点看这几方面：${focus.join('、')}` : '')
  })
  if (!answer) return { issue: 'noVision' }
  const query = answer.content
    ?.split('\n')
    .map((line) => line.replace(/["'“”「」*`]|^[-\s]+/g, '').trim())
    .find(Boolean)
    ?.slice(0, 80)
  if (query) return { query }
  logger.warn(`[ReferenceWorkspace] 没能看懂所选的图：${answer.error ?? '回答是空的'}`)
  return { issue: 'failed', reason: answer.error }
}

/** 存盘一份一份来，先发来的先写，旧的不会盖掉新的 */
let saving: Promise<unknown> = Promise.resolve()
const cleared = new Set<string>()
export async function referenceWorkspace(root: string, raw: unknown): Promise<WorkspaceResult> {
  const data = request.parse(raw)
  const file = join(root, 'workspace.json')
  if (data.action === 'load' || data.action === 'save') {
    const previews = join(root, 'previews')
    if (data.action === 'load') {
      if (!cleared.has(root)) {
        cleared.add(root)
        void clearPreviews(root, previews).catch((error: unknown) =>
          logger.warn(`[ReferenceWorkspace] 没能清理预览图：${String(error)}`)
        )
      }
      const json = await readFile(file, 'utf8').catch((e: NodeJS.ErrnoException) => {
        if (e.code === 'ENOENT') return undefined
        throw e
      })
      return json === undefined ? {} : readWorkspace(root, file, json)
    }
    const { state, skipped } = usable(data.workspace, root)
    const write = saving.then(async () => {
      await writeWorkspace(root, file, state)
      const used = state.boards.flatMap((b) => b.items.map((entry) => entry.preview ?? ''))
      await keepPreviews(
        previews,
        used.filter(Boolean).map((path) => basename(path))
      )
    })
    saving = write.catch(() => undefined)
    await write
    return skipped ? { skipped } : {}
  }
  if (data.action === 'search') {
    const explicit = /^https?:\/\//i.test(data.query)
    const { candidates } = await searchReferences(
      {
        kind: data.kind,
        limit: REFERENCE_RESULTS,
        save: saveFound,
        ...(explicit ? { urls: [data.query] } : { query: data.query })
      },
      join(root, 'previews')
    )
    return { items: candidates.map((c) => ({ ...c, id: randomUUID() })) }
  }
  if (data.action === 'similar') return describeForSearch(data.items, root)
  if (data.action === 'gatherPlan') {
    const { dropGather, openGather, planGather } = await import('../services/referenceGather')
    // 先登记，看图那几秒里点停止才停得住
    openGather(data.run, data.goal)
    let goal = data.goal
    let shown = data.goal
    if (data.items.length) {
      const seen = await describeForSearch(data.items, root)
      // 只选了图、没写字，看不了图就没有目标
      if (!seen.query && !goal) {
        dropGather(data.run)
        return seen
      }
      if (seen.query) {
        goal = `${goal || '找和参考图同类的图'}\n参考图的样子：${seen.query}`
        shown ||= seen.query
      }
    }
    try {
      const plan = await planGather(data.run, {
        goal,
        need: data.need,
        describe: async (entry) => (await describeForSearch([entry], root)).query
      })
      return { plan, query: shown }
    } catch (error) {
      const { ModelNotConfiguredError } = await import('../ai/resolveModel')
      if (error instanceof ModelNotConfiguredError) return { issue: 'noModel' }
      logger.warn(`[ReferenceGather] 没能定出方向：${String(error).slice(0, 300)}`)
      return { issue: 'failed' }
    }
  }
  if (data.action === 'gather') {
    const { gather } = await import('../services/referenceGather')
    const { items, ...rest } = await gather(
      data.run,
      { ...data, have: data.have.filter((entry) => validItem(entry, root)) },
      join(root, 'previews')
    )
    return { ...rest, items: items.map((entry) => ({ ...entry, id: randomUUID() })) }
  }
  if (data.action === 'gatherStop') {
    const { stopGather } = await import('../services/referenceGather')
    stopGather(data.run)
    return {}
  }
  if (data.action === 'paste') {
    const source = await savePreview(Buffer.from(data.data), join(root, 'pasted'), {
      width: 4096,
      height: 4096,
      small: true
    })
    return {
      items: [
        {
          id: randomUUID(),
          origin: 'local',
          kind: 'image',
          source,
          title: mt('reference.pasted')
        }
      ]
    }
  }
  if (data.action === 'marks' || data.action === 'drop') {
    const clip = await import('../services/referenceClip')
    if (data.action === 'marks') {
      clip.setReferenceMarks(data.marks)
      return {}
    }
    const dropped = await clip.takeDraggedClip()
    return { items: dropped ? [dropped] : [] }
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
  const action = (raw as { action?: unknown } | undefined)?.action
  try {
    if (event.senderFrame !== event.sender.mainFrame) throw new Error('Invalid sender')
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
  } catch (error) {
    logger.warn(`[ReferenceWorkspace] ${String(action)} 失败：${String(error).slice(0, 500)}`)
    return { success: false, error: 'Reference workspace unavailable' }
  }
}
