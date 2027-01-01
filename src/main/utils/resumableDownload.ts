import { createHash } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { rename, rm, stat } from 'node:fs/promises'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'

/** 大文件下载：断点续传、没动静就算断、下完核对 sha256。内置语音识别和图像搜索共用 */

/** 只用到这几样，测试里可以换成假的 */
export type DownloadFetch = (url: string, init: RequestInit) => Promise<Response>

/**
 * - `network`：连不上，或者中途断了
 * - `disk`：磁盘空间不够
 * - `checksum`：下载到的文件和预期不一致
 * - `write`：文件写不进去
 */
export type DownloadErrorCode = 'network' | 'disk' | 'checksum' | 'write'

export class DownloadError extends Error {
  constructor(readonly code: DownloadErrorCode) {
    super(code)
  }
}

/** 写盘出错和网络出错在同一条流水线里抛出来，靠 Node 的错误码分开 */
export function downloadErrorCode(error: unknown): DownloadErrorCode {
  if (error instanceof DownloadError) return error.code
  const code = (error as NodeJS.ErrnoException | undefined)?.code
  if (code === 'ENOSPC') return 'disk'
  if (code === 'EACCES' || code === 'EPERM' || code === 'EROFS' || code === 'EBUSY') return 'write'
  return 'network'
}

export const sizeOf = (path: string): Promise<number> =>
  stat(path).then(
    (info) => info.size,
    () => 0
  )

async function sha256Of(path: string): Promise<string> {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer)
  return hash.digest('hex')
}

export interface TransferOptions {
  fetch: DownloadFetch
  /** 下到哪里。已经有的部分接着下 */
  part: string
  /** 文件的完整大小 */
  size: number
  signal: AbortSignal
  /** 途中多久没动静算断了 */
  stallMs: number
  /** 多久没应答算连不上，不填同 `stallMs` */
  connectMs?: number
  onSize: (size: number) => void
}

/** 从一个地址下载，到文件完整为止。断了就抛错，已经下好的部分留着 */
export async function transfer(url: string, options: TransferOptions): Promise<void> {
  const { fetch, part, size, signal, stallMs, connectMs = stallMs, onSize } = options
  let have = await sizeOf(part)
  // 比原文件还大，说明不是这一份的断点
  if (have > size) have = 0

  const stalled = new AbortController()
  let timer = setTimeout(() => stalled.abort(), connectMs)
  const alive = (): void => {
    clearTimeout(timer)
    timer = setTimeout(() => stalled.abort(), stallMs)
  }
  const combined = AbortSignal.any([signal, stalled.signal])
  try {
    const response = await fetch(url, {
      signal: combined,
      headers: have ? { Range: `bytes=${have}-` } : {}
    })
    if (!response.ok || !response.body) throw new Error(`HTTP ${response.status}`)
    alive()
    const length = response.headers.get('content-length')
    const whole = length !== null && Number(length) === size
    if (response.status !== 206) {
      // 上网登录页对什么请求都回 200。不是整份文件就不能拿它盖掉断点，也不能当新的断点。
      // 压缩传输时长度是压缩后的，从头下载不拿它比
      const mismatch = length !== null && !response.headers.has('content-encoding') && !whole
      if (have ? !whole : mismatch) throw new Error('给的不是原文件')
      // 这个源不支持续传，从头给了整份
      have = 0
    }
    onSize(have)
    const body = Readable.fromWeb(response.body as Parameters<typeof Readable.fromWeb>[0])
    body.on('data', (chunk: Buffer) => {
      alive()
      have += chunk.length
      onSize(Math.min(have, size))
    })
    await pipeline(body, createWriteStream(part, { flags: have ? 'a' : 'w' }), {
      signal: combined
    })
    if ((await sizeOf(part)) < size) {
      // 没报长度、又正常收完了却不够大：多半是网页，留着会让下一个源接在它后面
      if (response.status !== 206 && !whole) await rm(part, { force: true })
      throw new Error('连接提前断开')
    }
  } finally {
    clearTimeout(timer)
  }
}

/** 核对下好的文件，对了才挪到正式位置；不对就删掉，下次重新下 */
export async function acceptDownload(
  part: string,
  target: string,
  sha256: string,
  signal: AbortSignal
): Promise<void> {
  if ((await sha256Of(part)) !== sha256) {
    await rm(part, { force: true })
    throw new DownloadError('checksum')
  }
  signal.throwIfAborted()
  await rename(part, target)
}
