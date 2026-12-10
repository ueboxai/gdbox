/**
 * 发布后把引擎和游戏包传到国内镜像（服务端见 apps/playtest-host/src/mirror.mjs）。
 *
 * 作者多半在国内，从本机直传国内对象存储很快；服务端核对内容后才对大陆玩家启用。
 * 这一步失败不算发布失败：大陆玩家照样能从 Cloudflare 下载，只是慢。
 */

import { createReadStream, createWriteStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { request } from 'node:https'
import { pipeline } from 'node:stream/promises'
import { createGzip } from 'node:zlib'

import type { LocalFile, PlaytestClient } from './client'

export const MIRRORED = new Set(['index.wasm', 'index.pck'])

/** 把本地文件 PUT 到预签名地址。S3 不收分块传输，得带上长度，所以用 node:https 流式发 */
export function putFile(
  url: string,
  path: string,
  size: number,
  signal?: AbortSignal
): Promise<void> {
  return new Promise((resolve, reject) => {
    const req = request(
      url,
      { method: 'PUT', headers: { 'Content-Length': size }, signal },
      (res) => {
        res.resume()
        res.on('end', () =>
          res.statusCode && res.statusCode < 300
            ? resolve()
            : reject(new Error(`mirror upload HTTP ${res.statusCode}`))
        )
      }
    )
    req.on('error', reject)
    createReadStream(path).on('error', reject).pipe(req)
  })
}

async function gzipTo(source: string, target: string, signal?: AbortSignal): Promise<number> {
  await pipeline(createReadStream(source), createGzip({ level: 9 }), createWriteStream(target), {
    signal
  })
  return (await stat(target)).size
}

export interface MirrorDeps {
  put?: typeof putFile
}

/**
 * 逐个文件：服务端说已经有了就跳过；否则压缩、上传到临时位置、请服务端核对。
 * 回成功放进镜像的文件名。任何一步出错只记日志、接着下一个。
 */
export async function mirrorFiles(
  client: PlaytestClient,
  files: LocalFile[],
  workDir: string,
  options: MirrorDeps & { signal?: AbortSignal; log?: (message: string) => void } = {}
): Promise<string[]> {
  const done: string[] = []
  for (const file of files) {
    if (!MIRRORED.has(file.name) || options.signal?.aborted) continue
    try {
      // 先问一次：已经有了、没开镜像就不用压缩
      const known = await client.startMirror(file.sha256)
      if (known.enabled === false) return done
      if (known.exists) {
        done.push(file.name)
        continue
      }
      // 上传地址签了内容长度，得先压缩出大小再要
      const gz = `${workDir}/${file.name}.gz`
      const size = await gzipTo(file.path, gz, options.signal)
      const start = await client.startMirror(file.sha256, size)
      if (!start.url || !start.upload_id) continue
      await (options.put ?? putFile)(start.url, gz, size, options.signal)
      const result = await client.completeMirror(file.sha256, start.upload_id)
      if (result.mirrored || result.exists) done.push(file.name)
    } catch (error) {
      options.log?.(
        `mirror ${file.name}: ${error instanceof Error ? error.message : String(error)}`
      )
    }
  }
  return done
}
