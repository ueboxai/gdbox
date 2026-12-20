/**
 * 太长的文档附件不进对话，只把路径交给模型。
 *
 * ## 这里修的是什么
 *
 * 真机上一份 4MB 的会话历史（.md）被拖进输入框，解析出的全文原样拼进用户消息，
 * 一条消息就超过了 100 万 token 的窗口。厂商网关连报错都没给全，界面只看到
 * 「stream ended without a stop reason」；全文已经落进 transcript，「继续尝试」
 * 每次重发同一条消息，这条对话就此报废。
 *
 * ## 为什么是「只给路径」，不是截断或分片
 *
 * - 截断：模型以为读完了，用户问到后半段时它照着前半段答。
 * - 分片塞进去：占的还是那么多窗口，4MB 分多少片都装不下。
 * - 只给路径：模型用搜索和按行分段读自己取，读了多少它自己清楚。读文件工具本来就
 *   有单次上限（2000 行 / 50KB），附件这条路之前绕过了它。
 *
 * Claude Code 和 Codex 都是这个做法：大文件只留引用，由模型按需读。
 *
 * ## 上限为什么是固定值，不跟模型窗口走
 *
 * 附件是在输入框里解析的，这时这条消息还没发：对话可能还没跑过第一轮（界面拿不到
 * 窗口大小），用户也可能在发送前换模型。在这里按窗口算，算出来的是一个会过期的数。
 * 所以这里取一个小窗口模型也装得下的固定值，跟窗口有关的那一道放在发送时
 * （`agent-v3/core/promptSize.ts`），那时用哪个模型已经定了。
 */

import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { estimateTokens } from '../../shared/tokenBudget'

/**
 * 单个文档放进对话的上限。
 *
 * 一条消息最多带 3 个文档（`InputComposer` 的 `MAX_DOC_FILES`），3 × 3 万 = 9 万 token，
 * 128k 窗口的模型装得下并留有回话的余地。量级和 Claude Code 读文件的单次上限
 * （2.5 万 token）相当。
 */
export const INLINE_DOCUMENT_MAX_TOKENS = 30_000

/** 临时文件保留多久。够「昨天那份再问一次」，又不会无限堆 */
const KEEP_MS = 7 * 24 * 60 * 60 * 1000

/**
 * 聊天附件的临时目录：贴图落盘、解析出的文本、网页拖来的文件都放这里。
 *
 * `os.tmpdir()` 与 Electron 的 `app.getPath('temp')` 是同一个目录，这里不引 electron，
 * 好让这个模块在单测里直接跑。
 */
export function attachmentTempDir(): string {
  return path.join(os.tmpdir(), 'unreal-box-attachments')
}

/**
 * 清掉目录里过期的文件。尽力而为：删不掉的跳过，目录读不了就算了，绝不抛。
 */
export async function sweepExpiredFiles(dir: string, keepMs: number = KEEP_MS): Promise<void> {
  try {
    const now = Date.now()
    const names = await fs.readdir(dir)
    await Promise.all(
      names.map(async (name) => {
        const target = path.join(dir, name)
        try {
          const stat = await fs.stat(target)
          if (now - stat.mtimeMs > keepMs) await fs.rm(target, { force: true })
        } catch {
          // 单个删不掉就算了
        }
      })
    )
  } catch {
    // 目录读不了就算了
  }
}

/**
 * 按内容哈希落盘：同一份内容反复发只存一份，路径也稳定。
 *
 * 已经有了就把修改时间刷成现在：清理按修改时间算七天，不刷的话一份八天前存过的文件
 * 再发一次，刚把路径交给模型，转头就被清掉了。
 */
async function writeOnce(dir: string, bytes: Buffer, suffix: string): Promise<string> {
  await fs.mkdir(dir, { recursive: true })
  const hash = createHash('sha256').update(bytes).digest('hex').slice(0, 16)
  const target = path.join(dir, `${hash}${suffix}`)
  try {
    await fs.writeFile(target, bytes, { flag: 'wx' })
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code !== 'EEXIST') throw error
    const now = new Date()
    await fs.utimes(target, now, now)
  }
  return target
}

/** 文件名里不能进路径的字符换掉，只留最后一段，免得 `..\\` 之类写到目录外面 */
function safeBaseName(fileName: string): string {
  const base = path.basename(String(fileName || '').replace(/\\/g, '/'))
  // eslint-disable-next-line no-control-regex
  const cleaned = base.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').trim()
  return cleaned || 'attachment'
}

/**
 * 没有本地路径的文件（网页里拖来的）落一份到临时目录，回它的路径。
 *
 * 之后它和有路径的文件走同一条解析路；太长时模型也有一个能读的地方。
 */
export async function saveAttachmentBuffer(
  fileName: string,
  bytes: Uint8Array,
  dir: string = attachmentTempDir()
): Promise<string> {
  // 解析器按扩展名认格式，所以原名跟在哈希后面
  return writeOnce(dir, Buffer.from(bytes), `-${safeBaseName(fileName)}`)
}

const UTF8_BOM = Buffer.from([0xef, 0xbb, 0xbf])

/**
 * 磁盘上的原文件是不是就等于解析出的文本。
 *
 * 纯文本（md / txt / 代码 / json）解析前后一样，模型直接读原文件即可，不用另存一份；
 * PDF、Word 这类容器模型读不了，才需要把解析结果落盘。
 * 先比大小再读内容：一个 500MB 的 PDF 不值得为了这句判断整份读进内存。
 */
async function sourceIsPlainText(filePath: string, content: string): Promise<boolean> {
  try {
    const expected = Buffer.byteLength(content, 'utf8')
    const { size } = await fs.stat(filePath)
    if (size !== expected && size !== expected + UTF8_BOM.length) return false
    const raw = await fs.readFile(filePath)
    const body = raw.subarray(0, 3).equals(UTF8_BOM) ? raw.subarray(3) : raw
    return body.equals(Buffer.from(content, 'utf8'))
  } catch {
    return false
  }
}

export type FittedDocument =
  | {
      success: true
      /** 要放进对话的文本：全文，或者一段只含路径的说明 */
      text: string
      /** 正文没进对话，只给了路径 */
      referenced: boolean
    }
  | { success: false; error: string }

/**
 * 把解析好的文档变成能进对话的东西：装得下就是全文，装不下就是路径。
 */
export async function fitDocumentForPrompt(args: {
  /** 原文件的绝对路径 */
  filePath: string
  fileName: string
  /** 解析出的文本 */
  content: string
  maxTokens?: number
  dir?: string
}): Promise<FittedDocument> {
  const { filePath, fileName, content } = args
  const maxTokens = args.maxTokens ?? INLINE_DOCUMENT_MAX_TOKENS
  const heading = `### 文件：${fileName}`

  // 一个字符最多算一个 token，字符数没过线就不用逐字估
  if (content.length <= maxTokens) {
    return { success: true, text: `${heading}\n\n${content}`, referenced: false }
  }
  const tokens = estimateTokens(content)
  if (tokens <= maxTokens) {
    return { success: true, text: `${heading}\n\n${content}`, referenced: false }
  }

  let textPath = filePath
  if (!(await sourceIsPlainText(filePath, content))) {
    try {
      textPath = await writeOnce(
        args.dir ?? attachmentTempDir(),
        Buffer.from(content, 'utf8'),
        '.md'
      )
    } catch (error) {
      // 全文放不进对话，文本又存不下来：没有第三条路，如实报错
      return {
        success: false,
        error:
          `${fileName} 太长（约 ${tokens} token），放不进对话；` +
          `解析出的文本写入临时目录失败：${error instanceof Error ? error.message : String(error)}`
      }
    }
  }

  const lines = content.split('\n').length
  const text = [
    heading,
    '',
    `这份文档约 ${tokens} token、${lines} 行，超过单个附件放进对话的上限（${maxTokens} token），正文没有放进对话。`,
    `原文件：${filePath}`,
    ...(textPath === filePath ? [] : [`解析出的文本：${textPath}`]),
    `需要内容时，先用搜索工具在 ${textPath} 里定位，再用读文件工具按行分段读。没有读到的部分不要当成已读。`,
    // 落在临时目录里的（解析出的文本、网页拖来的文件）七天后清掉；用户自己的原文件不归这里管
    ...(path.resolve(path.dirname(textPath)) === path.resolve(args.dir ?? attachmentTempDir())
      ? ['这份文本只保留七天，读不到时请用户重新添加这个附件。']
      : [])
  ].join('\n')

  return { success: true, text, referenced: true }
}
