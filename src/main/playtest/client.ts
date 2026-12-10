/**
 * 试玩托管的 HTTP 客户端（协议见 apps/playtest-host/README.md）。
 *
 * 用用户自己的 Box Plan Key 鉴权。地址从参数进来，这里不写域名；fetch 可注入，方便测试。
 * 服务端回的错误码原样带出来（PlaytestError.code / detail），说法由界面按码挑。
 */

import { open } from 'node:fs/promises'
import { request as httpsRequest } from 'node:https'

import type { PlaytestFailure, PlaytestGame, PlaytestOverview } from '../../shared/playtest'

type Fetch = typeof fetch

export class PlaytestError extends Error {
  constructor(
    readonly code: string,
    readonly detail: PlaytestFailure['detail'] = {}
  ) {
    super(code)
  }
}

export interface LocalFile {
  name: string
  path: string
  size: number
  sha256: string
}

export interface DraftVersion {
  version: { id: string; bytes: number }
  missing: string[]
  part_bytes: number
}

export class PlaytestClient {
  constructor(
    private readonly baseUrl: string,
    private readonly apiKey: string,
    private readonly fetchImpl: Fetch = fetch
  ) {}

  private async request(
    method: string,
    path: string,
    body?: unknown,
    signal?: AbortSignal
  ): Promise<Response> {
    const raw = body instanceof Uint8Array
    let response: Response
    try {
      response = await this.fetchImpl(this.baseUrl + path, {
        method,
        signal,
        headers: {
          Authorization: `Bearer ${this.apiKey}`,
          ...(body === undefined
            ? {}
            : raw
              ? { 'Content-Type': 'application/octet-stream' }
              : { 'Content-Type': 'application/json' })
        },
        body: body === undefined ? undefined : raw ? (body as BodyInit) : JSON.stringify(body)
      })
    } catch (error) {
      if (signal?.aborted) throw new PlaytestError('cancelled')
      throw new PlaytestError('unreachable', {
        message: error instanceof Error ? error.message : String(error)
      })
    }
    if (response.ok) return response
    const payload = (await response.json().catch(() => null)) as {
      error?: { code?: string } & Record<string, unknown>
    } | null
    const { code, ...detail } = payload?.error ?? {}
    throw new PlaytestError(
      code || (response.status === 401 ? 'unauthorized' : `http_${response.status}`),
      detail as PlaytestFailure['detail']
    )
  }

  private async json<T>(
    method: string,
    path: string,
    body?: unknown,
    signal?: AbortSignal
  ): Promise<T> {
    return (await (await this.request(method, path, body, signal)).json()) as T
  }

  overview(): Promise<PlaytestOverview> {
    return this.json('GET', '/v1/playtests')
  }

  create(projectKey: string, title: string): Promise<PlaytestGame> {
    return this.json('POST', '/v1/playtests', { project_key: projectKey, title })
  }

  draft(
    gameId: string,
    files: LocalFile[],
    meta: { label?: string | null; note?: string | null } = {},
    signal?: AbortSignal
  ): Promise<DraftVersion> {
    return this.json(
      'POST',
      `/v1/playtests/${gameId}/versions`,
      {
        files: files.map(({ name, size, sha256 }) => ({ name, size, sha256 })),
        label: meta.label ?? undefined,
        note: meta.note ?? undefined
      },
      signal
    )
  }

  publish(gameId: string, versionId: string, signal?: AbortSignal): Promise<PlaytestGame> {
    return this.json(
      'POST',
      `/v1/playtests/${gameId}/versions/${versionId}/publish`,
      undefined,
      signal
    )
  }

  rollback(gameId: string, versionId: string): Promise<PlaytestGame> {
    return this.json('POST', `/v1/playtests/${gameId}/rollback`, { version: versionId })
  }

  rotate(gameId: string): Promise<PlaytestGame> {
    return this.json('POST', `/v1/playtests/${gameId}/rotate`)
  }

  /** 国内镜像：已有回 exists；没配回 enabled:false；否则给临时位置的上传地址 */
  startMirror(
    sha256: string,
    bytes?: number
  ): Promise<{
    enabled?: false
    exists?: boolean
    upload_id?: string
    url?: string
  }> {
    return this.json('POST', `/v1/mirror/${sha256}`, bytes === undefined ? undefined : { bytes })
  }

  /**
   * 服务端要把文件从国内桶下载回来核对，500 MB 的游戏包要几分钟；Node 自带的 fetch 等响应头
   * 最多 300 秒就放弃。所以真发请求时走 node:https、给 30 分钟；测试注入了 fetch 就照常用它
   */
  async completeMirror(
    sha256: string,
    uploadId: string
  ): Promise<{ mirrored?: true; exists?: true }> {
    const path = `/v1/mirror/${sha256}/${uploadId}/complete`
    if (this.fetchImpl !== fetch) return this.json('POST', path)
    const { status, body } = await new Promise<{ status: number; body: string }>(
      (resolve, reject) => {
        const req = httpsRequest(
          this.baseUrl + path,
          {
            method: 'POST',
            headers: { Authorization: `Bearer ${this.apiKey}`, 'Content-Length': 0 },
            timeout: 30 * 60_000
          },
          (res) => {
            let text = ''
            res.setEncoding('utf8')
            res.on('data', (chunk: string) => (text += chunk))
            res.on('end', () => resolve({ status: res.statusCode ?? 0, body: text }))
          }
        )
        req.on('timeout', () => req.destroy(new Error('mirror verify timeout')))
        req.on('error', (error) =>
          reject(new PlaytestError('unreachable', { message: error.message }))
        )
        req.end()
      }
    )
    const payload = JSON.parse(body || '{}') as { error?: { code?: string } }
    if (status >= 400) throw new PlaytestError(payload.error?.code || `http_${status}`)
    return payload as { mirrored?: true; exists?: true }
  }

  async acceptRules(version: string): Promise<void> {
    await this.request('POST', '/v1/rules', { version })
  }

  pause(gameId: string): Promise<PlaytestGame> {
    return this.json('POST', `/v1/playtests/${gameId}/pause`)
  }

  resume(gameId: string): Promise<PlaytestGame> {
    return this.json('POST', `/v1/playtests/${gameId}/resume`)
  }

  async stop(gameId: string): Promise<void> {
    await this.request('DELETE', `/v1/playtests/${gameId}`)
  }

  /**
   * 上传一个文件。不超过一片的整个发；更大的分片发，服务端拼好后校验哈希。
   * `onBytes` 每传完一段报一次这一段的字节数。
   */
  async upload(
    file: LocalFile,
    partBytes: number,
    onBytes: (n: number) => void,
    signal?: AbortSignal
  ): Promise<void> {
    const handle = await open(file.path, 'r')
    try {
      const read = async (offset: number, length: number): Promise<Uint8Array> => {
        const buffer = Buffer.alloc(length)
        const { bytesRead } = await handle.read(buffer, 0, length, offset)
        if (bytesRead !== length) throw new PlaytestError('export_failed', { message: file.name })
        return buffer
      }
      if (file.size <= partBytes) {
        await this.request('PUT', `/v1/blobs/${file.sha256}`, await read(0, file.size), signal)
        onBytes(file.size)
        return
      }
      const start = await this.json<{ exists?: boolean; upload_id?: string; part_bytes?: number }>(
        'POST',
        `/v1/blobs/${file.sha256}/uploads`,
        undefined,
        signal
      )
      if (start.exists || !start.upload_id) {
        onBytes(file.size)
        return
      }
      const size = start.part_bytes || partBytes
      const uploadId = encodeURIComponent(start.upload_id)
      const parts: Array<{ part_number: number; etag: string }> = []
      for (let offset = 0, n = 1; offset < file.size; offset += size, n++) {
        const length = Math.min(size, file.size - offset)
        parts.push(
          await this.json(
            'PUT',
            `/v1/blobs/${file.sha256}/uploads/${uploadId}/${n}`,
            await read(offset, length),
            signal
          )
        )
        onBytes(length)
      }
      await this.request(
        'POST',
        `/v1/blobs/${file.sha256}/uploads/${uploadId}/complete`,
        { parts },
        signal
      )
    } finally {
      await handle.close()
    }
  }
}
