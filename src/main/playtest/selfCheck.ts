/**
 * 上传前在 GDBox 自带的浏览器内核里隐藏打开一次导出的网页版，确认引擎起得来。
 *
 * 判据：控制台打出 Godot 的版本横幅（`Godot Engine v4.x…`）就算起来了。
 * 超时、渲染进程崩了、页面加载失败都算没起来，把控制台里的报错带回去给人看。
 * 文件经本机一个只听 127.0.0.1 的临时 HTTP 服务给出（wasm 不能从 file:// 加载），检查完就关。
 *
 * 起来之后再等几秒截一张画面，当分享卡片的封面（JPEG）。截不到就不要封面，不算检查失败。
 */

import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'

import { BrowserWindow, session } from 'electron'

import { PlaytestError } from './client'

const TYPES: Record<string, string> = {
  html: 'text/html; charset=utf-8',
  js: 'text/javascript; charset=utf-8',
  wasm: 'application/wasm',
  pck: 'application/octet-stream',
  png: 'image/png'
}

const SERVED = /^index(?:\.[a-z0-9_-]+)*\.(?:html|js|wasm|pck|png|jpg)$/

function serve(dir: string): Promise<Server> {
  const server = createServer((req, res) => {
    const path = new URL(req.url ?? '/', 'http://localhost').pathname
    const name = path === '/' ? 'index.html' : path.slice(1)
    if (!SERVED.test(name)) {
      res.writeHead(404).end()
      return
    }
    const file = join(dir, name)
    stat(file)
      .then((info) => {
        res.writeHead(200, {
          'Content-Type':
            TYPES[name.slice(name.lastIndexOf('.') + 1)] ?? 'application/octet-stream',
          'Content-Length': info.size
        })
        createReadStream(file).pipe(res)
      })
      .catch(() => res.writeHead(404).end())
  })
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => resolve(server))
  })
}

const BANNER = /^Godot Engine v\d/
const TIMEOUT_MS = 90_000
/** 引擎起来后等多久再截封面：让开机画面过去、主场景画出来 */
const COVER_DELAY_MS = 4_000
const COVER_WIDTH = 1200

/**
 * 去掉四周纯黑的边，回剩下那块的位置。`bitmap` 是 BGRA，每像素 4 字节。
 * 整张都黑（还没画出来）时原样返回。隔 4 个像素抽查一次，够用也快
 */
export function contentBounds(
  bitmap: Buffer,
  size: { width: number; height: number }
): { x: number; y: number; width: number; height: number } {
  const { width, height } = size
  const dark = (x: number, y: number): boolean => {
    const i = (y * width + x) * 4
    return bitmap[i] < 16 && bitmap[i + 1] < 16 && bitmap[i + 2] < 16
  }
  const rowDark = (y: number): boolean => {
    for (let x = 0; x < width; x += 4) if (!dark(x, y)) return false
    return true
  }
  const colDark = (x: number, top: number, bottom: number): boolean => {
    for (let y = top; y < bottom; y += 4) if (!dark(x, y)) return false
    return true
  }
  let top = 0
  while (top < height && rowDark(top)) top++
  if (top === height) return { x: 0, y: 0, width, height }
  let bottom = height
  while (bottom > top && rowDark(bottom - 1)) bottom--
  let left = 0
  while (left < width && colDark(left, top, bottom)) left++
  let right = width
  while (right > left && colDark(right - 1, top, bottom)) right--
  return { x: left, y: top, width: right - left, height: bottom - top }
}

async function captureCover(window: BrowserWindow, signal?: AbortSignal): Promise<Buffer | null> {
  await new Promise((resolve) => setTimeout(resolve, COVER_DELAY_MS))
  if (signal?.aborted || window.isDestroyed()) return null
  try {
    const captured = await window.webContents.capturePage(undefined, { stayHidden: true })
    if (captured.isEmpty()) return null
    // Godot 按比例放大时四周留黑边，封面只要画面本身
    const image = captured.crop(contentBounds(captured.toBitmap(), captured.getSize()))
    const { width } = image.getSize()
    return (width > COVER_WIDTH ? image.resize({ width: COVER_WIDTH }) : image).toJPEG(82)
  } catch {
    return null
  }
}

/** 引擎起不来抛 check_failed；起来了回封面截图（截不到回 null） */
export async function checkWebBuild(dir: string, signal?: AbortSignal): Promise<Buffer | null> {
  const server = await serve(dir)
  const port = (server.address() as AddressInfo).port
  // 每次一个不落盘的会话：游戏写的 IndexedDB、缓存不留在 GDBox 里
  const partition = `playtest-check-${Date.now()}-${Math.random().toString(36).slice(2)}`
  const window = new BrowserWindow({
    show: false,
    width: 1152,
    height: 648,
    webPreferences: {
      session: session.fromPartition(partition),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false
    }
  })
  window.webContents.setAudioMuted(true)
  const errors: string[] = []
  try {
    await new Promise<void>((resolve, reject) => {
      const finish = (error?: Error): void => {
        clearTimeout(timer)
        signal?.removeEventListener('abort', onAbort)
        if (error) reject(error)
        else resolve()
      }
      const fail = (reason: string): void =>
        finish(
          new PlaytestError('check_failed', {
            lines: [...errors, reason].filter(Boolean).slice(0, 12)
          })
        )
      const onAbort = (): void => finish(new PlaytestError('cancelled'))
      const timer = setTimeout(() => fail('timeout'), TIMEOUT_MS)
      signal?.addEventListener('abort', onAbort, { once: true })
      // Electron 35 起事件只给一个 details 对象；旧的位置参数也兼容着
      window.webContents.on(
        'console-message',
        (event: unknown, level?: unknown, text?: unknown) => {
          const details = event as { message?: string; level?: string | number }
          const message = typeof text === 'string' ? text : (details.message ?? '')
          const severity = typeof level === 'number' ? level : details.level
          if (BANNER.test(message)) finish()
          else if (severity === 3 || severity === 'error') errors.push(message.slice(0, 300))
        }
      )
      window.webContents.on('render-process-gone', (_event, details) => fail(details.reason))
      window.webContents.on('did-fail-load', (_event, code, description) =>
        fail(`${code} ${description}`)
      )
      window.loadURL(`http://127.0.0.1:${port}/`).catch(() => {})
    })
    return await captureCover(window, signal)
  } finally {
    if (!window.isDestroyed()) window.destroy()
    await session
      .fromPartition(partition)
      .clearStorageData()
      .catch(() => {})
    await new Promise((resolve) => server.close(resolve))
  }
}
