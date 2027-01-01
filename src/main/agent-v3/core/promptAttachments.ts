import { createHash } from 'crypto'
import { promises as fs } from 'fs'
import { join, resolve } from 'path'
import { app } from 'electron'

import type { ImageContent } from '@earendil-works/pi-ai'

import { writeSessionFile } from './atomicSessionFile'
import { ATTACHMENTS_BLOCK } from '../../../shared/contextMarkers'
import { sweepExpiredFiles } from '../../services/attachmentSpill'

/**
 * 把用户随这轮贴进来的图**落一份到盘上**，并把路径告诉模型。
 *
 * ## 为什么需要这一层
 *
 * 贴图本来就能进模型上下文（`ImageContent`），模型**看得见**那张图 ——
 * 真机上它能准确描述出「肌肉猛男版皮卡丘在摆美健姿势」。但它**没有任何句柄
 * 能把这张图交给工具**：`generate_3d_model` / `generate_image` 的
 * `reference_images` 收的是路径或直链，而那张图在模型上下文里是几十万字符的
 * base64，模型不可能逐字复述出来。
 *
 * 结果就是真机上那次：用户贴了图说「照着这张图生成 3D 模型」，模型只能回一句
 * 「我这边拿不到它的本地文件路径」，然后退回文生 3D 用文字描述硬凑 ——
 * 而图生 3D 的效果比文生稳得多，用户要的正是那张图。
 *
 * 落一份到盘上、把路径写进提示词，这个缺口就补上了：模型照抄那个路径即可。
 *
 * ## 为什么不存进素材库
 *
 * 素材库是用户的**成果**，聊天里随手贴的参考图不是。存进去只会把它撑爆，
 * 而且用户删不干净。这里放临时目录，由系统按自己的节奏回收。
 */

/** 落盘的目录。放 temp 而不是 userData —— 这些是过程产物，不该跟着备份走 */
function attachmentDir(): string {
  return join(app.getPath('temp'), 'gdbox-attachments')
}

/** 常见图片类型的扩展名。认不出来按 png —— 下游按扩展名判类型，不能留空 */
const EXTENSIONS: Readonly<Record<string, string>> = Object.freeze({
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/jpg': '.jpg',
  'image/webp': '.webp',
  'image/gif': '.gif',
  'image/bmp': '.bmp'
})

function extensionOf(mimeType: string): string {
  return EXTENSIONS[String(mimeType || '').toLowerCase()] ?? '.png'
}

/**
 * 顺手清掉过期的附件（保留七天，见 `attachmentSpill.ts`）。
 *
 * 系统自己会清 temp，但那个节奏说不准（Windows 上可能几个月都不清），而这里每贴
 * 一张图就落一个文件。挂在落盘这条路上而不是开个定时器：只有真的在用这个功能的人
 * 才需要清理，而定时器要管生命周期、要考虑多窗口，为一件顺带的事不值得。
 * 清理是**尽力而为**的：删不掉就跳过，绝不因此打断对话。
 */
const sweepExpired = (dir: string): Promise<void> => sweepExpiredFiles(dir)

// 收窄访问范围时只允许本会话实际收到的图片。校验内容，避免临时文件被替换后误传。
const attached = new Map<string, { size: number; digest: string }>()
// 插话的图片可能还在落盘时会话就已删除。只保留正在写的批次，不永久记录已删除的会话。
const saving = new Set<{ sessionId: string }>()
const attachmentKey = (sessionId: string, file: string): string => sessionId + '\0' + resolve(file)

// 图片会保留七天，记录也得跨重启留着，否则重启后旧贴图就认不出来了。
const indexFile = (): string => join(app.getPath('userData'), 'session-attachments.json')
let loading: Promise<void> | undefined
let writing: Promise<void> = Promise.resolve()
// 即使内存里已经删干净，前一次没有落盘的撤销也必须能重试。
const unpersistedRemovals = new Set<string>()

function loadAttached(): Promise<void> {
  loading ??= (async () => {
    try {
      const rows: unknown = JSON.parse(await fs.readFile(indexFile(), 'utf8'))
      if (!Array.isArray(rows)) return
      for (const row of rows) {
        const [key, size, digest] = Array.isArray(row) ? row : []
        if (typeof key === 'string' && typeof size === 'number' && typeof digest === 'string') {
          attached.set(key, { size, digest })
        }
      }
    } catch (error) {
      // 首次使用或损坏的记录不会授予权限。临时读错误不能当作空表覆盖。
      if ((error as NodeJS.ErrnoException).code === 'ENOENT' || error instanceof SyntaxError) return
      loading = undefined
      throw error
    }
  })()
  return loading
}

/** 写入依次执行，单次失败交给发起者处理，不阻塞后续重试。 */
function saveAttached(): Promise<void> {
  const current = writing.then(() =>
    writeSessionFile(
      indexFile(),
      JSON.stringify([...attached].map(([key, { size, digest }]) => [key, size, digest]))
    )
  )
  writing = current.catch(() => undefined)
  return current
}

export async function isSessionAttachment(
  sessionId: string | undefined,
  file: string
): Promise<boolean> {
  if (!sessionId) return false
  if (
    !(await loadAttached().then(
      () => true,
      () => false
    ))
  )
    return false
  const key = attachmentKey(sessionId, file)
  const saved = attached.get(key)
  if (!saved) return false
  try {
    const stat = await fs.lstat(file)
    if (!stat.isFile() || stat.size !== saved.size) return false
    const digest = createHash('sha256')
      .update(await fs.readFile(file))
      .digest('hex')
    return digest === saved.digest && attached.get(key) === saved
  } catch {
    return false
  }
}

export async function forgetSessionAttachments(sessionId: string): Promise<void> {
  for (const batch of saving) if (batch.sessionId === sessionId) saving.delete(batch)
  await loadAttached()
  const before = attached.size
  for (const key of attached.keys()) if (key.startsWith(sessionId + '\0')) attached.delete(key)
  if (attached.size === before && !unpersistedRemovals.has(sessionId)) return
  unpersistedRemovals.add(sessionId)
  await saveAttached()
  unpersistedRemovals.delete(sessionId)
}

export interface SavedAttachment {
  path: string
  mimeType: string
}

/**
 * 把这一轮的图落盘。返回落盘成功的那些。
 *
 * **落盘失败不算整轮失败**：图照样进模型上下文，模型仍然看得见，只是没法
 * 交给工具。为一个「顺带的便利」把整轮对话打断，代价不成比例。
 *
 * 文件名用内容哈希：同一张图反复贴（改一句话重发很常见）不会堆出一堆副本，
 * 而且同一张图在同一轮里拿到的是同一个路径。
 */
export async function savePromptAttachments(
  images: readonly ImageContent[] | undefined,
  sessionId?: string
): Promise<SavedAttachment[]> {
  if (!images || images.length === 0) return []
  if (!sessionId) return writeAttachments(images)

  const batch = { sessionId }
  saving.add(batch)
  try {
    return await writeAttachments(images, batch)
  } finally {
    saving.delete(batch)
  }
}

async function writeAttachments(
  images: readonly ImageContent[],
  batch?: { sessionId: string }
): Promise<SavedAttachment[]> {
  const sessionId = batch?.sessionId
  const dir = attachmentDir()
  const saved: SavedAttachment[] = []
  try {
    await fs.mkdir(dir, { recursive: true })
  } catch {
    return []
  }

  // 顺手清一次过期的。不 await 之前的结果 —— 清理慢不该拖着这轮对话
  void sweepExpired(dir)
  const canIndex =
    sessionId &&
    (await loadAttached().then(
      () => true,
      () => false
    ))

  for (const image of images) {
    if (batch && !saving.has(batch)) return []
    try {
      const bytes = Buffer.from(image.data, 'base64')
      if (bytes.byteLength === 0) continue
      const digest = createHash('sha256').update(bytes).digest('hex')
      const hash = digest.slice(0, 16)
      const path = join(dir, `${hash}${extensionOf(image.mimeType)}`)
      // 已经存过就不重写 —— 同一张图重发时省一次磁盘写
      await fs.writeFile(path, bytes, { flag: 'wx' }).catch((error: NodeJS.ErrnoException) => {
        if (error?.code !== 'EEXIST') throw error
      })
      // 文件按内容共享，不能删除其他会话仍在使用的图；只撤销这一批的关联。
      if (batch && !saving.has(batch)) return []
      if (sessionId && canIndex) {
        const key = attachmentKey(sessionId, path)
        attached.delete(key)
        if (attached.size >= 4096) attached.delete(attached.keys().next().value!)
        attached.set(key, { size: bytes.length, digest })
      }
      saved.push({ path, mimeType: image.mimeType })
    } catch {
      // 单张失败跳过，其余照存
    }
  }
  if (canIndex && saved.length > 0) {
    await saveAttached().catch((error: unknown) =>
      console.warn('[AgentV3] 会话附件记录没写进磁盘:', error)
    )
  }
  return batch && !saving.has(batch) ? [] : saved
}

/** 附件块的开闭标签。拼和剥都从这里取 —— 两边各写一遍迟早会分叉 */
const BLOCK_OPEN = ATTACHMENTS_BLOCK.open
const BLOCK_CLOSE = ATTACHMENTS_BLOCK.close

/**
 * 拼给模型看的那一段。
 *
 * 措辞上要说清**两件事**，缺一不可：
 * 1. 这些路径对应的就是上面那几张图（否则模型不知道谁是谁）
 * 2. 要把图交给工具时**用路径**，不要试图自己复述图片内容
 *
 * 第二条是真机那次的直接教训：模型没有路径时，会退而求其次用文字描述去做
 * 文生，而它自己并不知道那样效果差很多。
 */
export function formatAttachmentBlock(saved: readonly SavedAttachment[]): string {
  if (saved.length === 0) return ''
  const lines = saved.map((item, index) => `${index + 1}. ${item.path}`)
  return [
    BLOCK_OPEN,
    `The user attached ${saved.length} image(s) to this message. You can see them directly above.`,
    'Each one is also saved on disk at the path below.',
    ...lines,
    'When a tool needs one of these images (reference_images, image inputs, etc.), pass the PATH.',
    'Do not describe the image in words as a substitute — image-driven generation is markedly better than text-driven.',
    BLOCK_CLOSE
  ].join('\n')
}

/**
 * 把附件块剥掉，还原成用户真正打的那句话。
 *
 * 和闪存块的 `stripEditorSnapshotBlock` 是同一件事、同一个理由：插话的回执按
 * **文本相等**匹配（`steerQueue.markSteerDelivered` / `agentStream.markSteerApplied`），
 * 界面上存的是原话，而模型收到的是「闪存块 + 附件块 + 原话」。不剥的话两边永远
 * 对不上，那条带图的插话会一直显示「未生效」—— 而它其实早就进上下文了。
 *
 * 只认开头那一处：块永远拼在最前面，正文里出现同名标签是用户自己写的字，不该动。
 */
export function stripAttachmentBlock(text: string): string {
  if (!text.startsWith(BLOCK_OPEN)) return text
  const end = text.indexOf(BLOCK_CLOSE)
  if (end < 0) return text
  return text.slice(end + BLOCK_CLOSE.length).replace(/^\r?\n\r?\n?/, '')
}
