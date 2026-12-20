/**
 * 聊天附件解释的 IPC 出口。
 *
 * 渲染层只管把绝对路径递进来，怎么解释是主进程的事 —— 视频要起 ffmpeg、
 * 文档要加载 anydoc 原生模块，这两件都不该在渲染进程里发生。
 *
 * 抽帧产物是临时文件，渲染层读不到磁盘，所以这里**压完直接回传 data URL**：
 * 联系表本来就要当图片进上下文，多一趟「回传路径 → 渲染层再来要内容」
 * 只会多一次往返，还得额外管生命周期。读完即删，临时目录不留。
 */

import { ipcMain } from 'electron'
import { promises as fs } from 'fs'

import { CONTACT_SHEET_MAX_WIDTH, compressForContext } from '../agent-v3/tools/contextImage'
import {
  classifyAttachment,
  ingestAttachment,
  releaseIngestedImages,
  type AttachmentIngestResult
} from '../services/attachmentIngest'
import {
  attachmentTempDir,
  saveAttachmentBuffer,
  sweepExpiredFiles
} from '../services/attachmentSpill'

/** 回给渲染层的结果：图片路径换成了可以直接塞进 `<img>` 和模型请求的 data URL */
export interface AttachmentIngestIpcResult
  extends Omit<AttachmentIngestResult, 'imagePaths' | 'success'> {
  success: boolean
  /** `data:image/png;base64,...`，按时间先后排列 */
  images?: string[]
}

/**
 * 两种来源二选一：有本地路径的给 `filePath`；网页里拖来、拿不到路径的给
 * `fileName` + `data`。
 */
export interface AttachmentIngestArgs {
  filePath?: string
  fileName?: string
  data?: Uint8Array
}

/**
 * 没有路径的文件先落一份到临时目录，之后和有路径的走同一条解析路。
 *
 * 原来这类文件由渲染层直接调 `file:execute` 的 `parseDocument`，解析完全文原样回去，
 * 既绕过了「太长只给路径」那道闸，模型也没有一个能自己去读的地方。
 * 只收文档：音视频要交给 ffmpeg 和上传，几十 MB 搬过 IPC 不划算，渲染层已经拦了。
 */
async function resolveSource(
  args: AttachmentIngestArgs
): Promise<{ filePath: string; fileName?: string } | { fileName: string; error: string }> {
  const filePath = String(args?.filePath ?? '').trim()
  if (filePath) return { filePath }

  const fileName = String(args?.fileName ?? '').trim()
  if (!fileName || !args?.data) return { filePath: '' }
  if (classifyAttachment(fileName) !== 'document') {
    return { fileName, error: `${fileName} 需要从本地文件选择` }
  }
  try {
    return { filePath: await saveAttachmentBuffer(fileName, args.data), fileName }
  } catch (error) {
    return {
      fileName,
      error: `${fileName} 写入临时目录失败：${error instanceof Error ? error.message : String(error)}`
    }
  }
}

export function registerAttachmentIPC(): void {
  ipcMain.handle(
    'attachment:ingest',
    async (event, args: AttachmentIngestArgs): Promise<AttachmentIngestIpcResult> => {
      const source = await resolveSource(args)
      if ('error' in source) {
        return {
          success: false,
          kind: 'unsupported',
          fileName: source.fileName,
          error: source.error
        }
      }

      const result = await ingestAttachment({
        filePath: source.filePath,
        ...(source.fileName ? { fileName: source.fileName } : {}),
        // 视频那条可能要跑一两分钟（压缩、上传、抽帧），全程静默用户会以为卡死
        onProgress: (note) => {
          if (!event.sender.isDestroyed()) {
            event.sender.send('attachment:ingest-progress', { filePath: args?.filePath, note })
          }
        }
      })

      // 解析出的文本和网页拖来的文件都落在临时目录里，顺手清一次过期的。不等它。
      // 放在这次落盘之后：同时跑的话，刚刷过修改时间的旧文件可能已经被它判成过期
      void sweepExpiredFiles(attachmentTempDir())

      const { imagePaths, ...rest } = result
      if (!imagePaths || imagePaths.length === 0) return rest

      try {
        // 必须压。一张 4×6 的 1080p 联系表出片就有 2MB，两张直接顶穿
        // `requestBudget` 的 3MB —— 而 pi 每轮重发整条 transcript，
        // 一次顶穿会毒死这条会话之后的每一轮。走 `compressForContext` 的
        // 拼图档（更宽的 1152，见 CONTACT_SHEET_MAX_WIDTH），每张压到 180KB 上下
        const compressed = await Promise.all(
          imagePaths.map(async (p) =>
            compressForContext(await fs.readFile(p), { maxWidth: CONTACT_SHEET_MAX_WIDTH })
          )
        )

        const images = compressed
          .filter((image): image is NonNullable<typeof image> => image !== null)
          .map((image) => `data:${image.mimeType};base64,${image.data}`)

        if (images.length === 0) {
          return { ...rest, success: false, error: '抽出来的帧压不进上下文' }
        }
        return { ...rest, images }
      } catch (error) {
        return {
          ...rest,
          success: false,
          error: `联系表读取失败：${error instanceof Error ? error.message : String(error)}`
        }
      } finally {
        await releaseIngestedImages(imagePaths)
      }
    }
  )
}
