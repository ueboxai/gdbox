/**
 * 手机传上来的图和文件（#15）。
 *
 * 经中转时一帧最多 1MB，所以统一分片传：开头报名字和大小，之后按顺序一片片送（base64），
 * 最后收尾核对总大小。落在 `userData/remote-uploads/<编号>/<文件名>`，发消息时按编号认回本地路径。
 * 一天没用的自动清掉。
 */

import { randomBytes } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { basename, join } from 'node:path'

/** 单个文件上限 */
export const MAX_UPLOAD_BYTES = 50 * 1024 * 1024
/** 一片的原始字节上限（base64 之后约 700KB，塞得进中转的一帧） */
export const MAX_CHUNK_BYTES = 512 * 1024
const KEEP_MS = 24 * 60 * 60_000

export interface RemoteUpload {
  id: string
  name: string
  mime: string
  size: number
  path: string
}

interface Pending extends RemoteUpload {
  received: number
  nextIndex: number
  done: boolean
  createdAt: number
}

/** 文件名只留最后一段，去掉不能做文件名的字符 */
function safeName(name: string): string {
  const base = [...basename(String(name ?? '').replace(/\\/g, '/'))]
    .map((ch) => (ch.charCodeAt(0) < 32 || '<>:"|?*'.includes(ch) ? '_' : ch))
    .join('')
    .trim()
  return (base && base !== '.' && base !== '..' ? base : 'file').slice(0, 120)
}

export class RemoteUploads {
  private readonly uploads = new Map<string, Pending>()

  constructor(
    private readonly dir: string,
    private readonly now: () => number = Date.now
  ) {}

  /** 开始一个上传。大小不对回错误码 */
  async begin(
    name: unknown,
    size: unknown,
    mime: unknown
  ): Promise<{ id: string } | { error: string }> {
    const bytes = Number(size)
    if (!Number.isInteger(bytes) || bytes <= 0) return { error: 'badRequest' }
    if (bytes > MAX_UPLOAD_BYTES) return { error: 'tooLarge' }
    await this.sweep()
    const id = randomBytes(9).toString('base64url')
    const folder = join(this.dir, id)
    await fs.mkdir(folder, { recursive: true })
    const upload: Pending = {
      id,
      name: safeName(String(name ?? '')),
      mime: typeof mime === 'string' && mime ? mime.slice(0, 100) : 'application/octet-stream',
      size: bytes,
      path: '',
      received: 0,
      nextIndex: 0,
      done: false,
      createdAt: this.now()
    }
    upload.path = join(folder, upload.name)
    await fs.writeFile(upload.path, Buffer.alloc(0))
    this.uploads.set(id, upload)
    return { id }
  }

  /** 收一片。必须按顺序；超出报的大小算错 */
  async chunk(id: string, index: unknown, data: unknown): Promise<string | null> {
    const upload = this.uploads.get(id)
    if (!upload || upload.done) return 'notFound'
    if (Number(index) !== upload.nextIndex || typeof data !== 'string') return 'badRequest'
    const bytes = Buffer.from(data, 'base64')
    if (bytes.length === 0 || bytes.length > MAX_CHUNK_BYTES) return 'badRequest'
    if (upload.received + bytes.length > upload.size) return 'tooLarge'
    await fs.appendFile(upload.path, bytes)
    upload.received += bytes.length
    upload.nextIndex += 1
    return null
  }

  /** 收尾：字节数对得上才算传完 */
  async finish(id: string): Promise<RemoteUpload | { error: string }> {
    const upload = this.uploads.get(id)
    if (!upload) return { error: 'notFound' }
    if (upload.received !== upload.size) return { error: 'incomplete' }
    upload.done = true
    return {
      id: upload.id,
      name: upload.name,
      mime: upload.mime,
      size: upload.size,
      path: upload.path
    }
  }

  /** 发消息时按编号认回传完的文件 */
  resolve(id: string): RemoteUpload | null {
    const upload = this.uploads.get(id)
    if (!upload?.done) return null
    return {
      id: upload.id,
      name: upload.name,
      mime: upload.mime,
      size: upload.size,
      path: upload.path
    }
  }

  /** 清掉一天前的 */
  async sweep(): Promise<void> {
    const cutoff = this.now() - KEEP_MS
    for (const [id, upload] of this.uploads) {
      if (upload.createdAt >= cutoff) continue
      this.uploads.delete(id)
      await fs.rm(join(this.dir, id), { recursive: true, force: true }).catch(() => undefined)
    }
  }
}
