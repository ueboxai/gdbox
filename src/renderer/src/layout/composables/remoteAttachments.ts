/**
 * 手机传来的附件变成这一轮的消息（#15）。
 *
 * 和桌面输入框同一套处理：图压过后内联、文档和表格解析成正文、音视频只把路径交给主进程，
 * 别的格式只给路径让 agent 自己读。解析失败的也退回只给路径，话照发，不卡在手机上。
 */

import type { RemoteAttachment } from '@core/shared/remoteAccess'
import type { ChatMessageContent, ExcelFileInfo } from '@renderer/store/modules/chatMessages'
import { remoteAPI } from '@renderer/api/remote'
import { compressImageToTarget, fileToBase64 } from '@renderer/utils/imageUpload'
import { buildMultimodalContent } from '@renderer/views/Assistant/composables/chatSendPrimitives'
import {
  CHAT_AUDIO_EXTENSIONS,
  CHAT_DOC_EXTENSIONS,
  CHAT_VIDEO_EXTENSIONS,
  type ChatMediaFile
} from '@renderer/views/Assistant/composables/turnAttachments'

const IMAGE_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp'])
const EXCEL_EXTENSIONS = new Set(['xlsx', 'xls', 'xlsm'])

export interface PreparedTurn {
  /** 进气泡、也交给 agent 的那条用户消息（文字 + 图） */
  content: ChatMessageContent
  /** 文档、表格的正文。走 `appExecuteAgent` 的附件上下文，并进这一轮的用户消息 */
  context?: string
  mediaFiles?: ChatMediaFile[]
  /** 气泡上那排附件 */
  files?: ExcelFileInfo[]
}

export interface AttachmentReaders {
  /** 读成压过的 data URL；读不了回 null */
  image(file: RemoteAttachment): Promise<string | null>
  /** 解析文档、表格；解析不了回 null */
  document(file: RemoteAttachment): Promise<{ text?: string; images?: string[] } | null>
  /** 只给路径时那段话 */
  pathOnly(file: RemoteAttachment): string
}

function extensionOf(name: string): string {
  const dot = name.lastIndexOf('.')
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : ''
}

export async function prepareTurn(
  text: string,
  attachments: readonly RemoteAttachment[],
  readers: AttachmentReaders
): Promise<PreparedTurn> {
  const images: string[] = []
  const contexts: string[] = []
  const mediaFiles: ChatMediaFile[] = []
  const files: ExcelFileInfo[] = []

  for (const file of attachments) {
    const ext = extensionOf(file.name)
    if (IMAGE_EXTENSIONS.has(ext) || file.mime.startsWith('image/')) {
      const url = await readers.image(file)
      if (url) images.push(url)
      else contexts.push(readers.pathOnly(file))
      continue
    }
    const media = CHAT_VIDEO_EXTENSIONS.has(ext)
      ? 'video'
      : CHAT_AUDIO_EXTENSIONS.has(ext)
        ? 'audio'
        : undefined
    if (media) {
      mediaFiles.push({ filePath: file.path, fileName: file.name, kind: media })
      files.push({ fileName: file.name, kind: media })
      continue
    }
    const excel = EXCEL_EXTENSIONS.has(ext)
    files.push({ fileName: file.name, kind: excel ? 'excel' : 'document' })
    if (excel || CHAT_DOC_EXTENSIONS.has(ext)) {
      const parsed = await readers.document(file)
      if (parsed?.text) contexts.push(parsed.text)
      if (parsed?.images?.length) images.push(...parsed.images)
      if (parsed?.text || parsed?.images?.length) continue
    }
    contexts.push(readers.pathOnly(file))
  }

  return {
    content: buildMultimodalContent(text, images),
    ...(contexts.length ? { context: contexts.join('\n\n---\n\n') } : {}),
    ...(mediaFiles.length ? { mediaFiles } : {}),
    ...(files.length ? { files } : {})
  }
}

/** 桌面输入框的那几步：图压到 300KB 左右内联，文档走 attachment:ingest */
export function createAttachmentReaders(
  t: (key: string, params: Record<string, unknown>) => string
): AttachmentReaders {
  return {
    async image(file) {
      try {
        const data = await remoteAPI.readUpload(file.path)
        if (!data) return null
        const original = new File([data], file.name, { type: file.mime || 'image/jpeg' })
        const compressed = await compressImageToTarget(original, 300).catch(() => original)
        return await fileToBase64(compressed)
      } catch {
        return null
      }
    },
    async document(file) {
      const result = await remoteAPI.ingestUpload(file.path).catch(() => null)
      if (!result?.success) return null
      return { text: result.text, images: result.images }
    },
    pathOnly: (file) =>
      t('assistantInputComposer.pathOnlyAttachment', { name: file.name, path: file.path })
  }
}
