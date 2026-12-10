/**
 * 在本机把 Godot 项目导出成网页版。
 *
 * - 不碰用户的项目：整个复制到临时目录（带上 .godot 导入缓存，省得重新导入），在副本里写自己的
 *   导出预设再导出。用户项目里的 export_presets.cfg 原样不动。
 * - 预设沿用原型 apps/cloud-bot/web_build.py：单线程、不开 GDExtension 和 PWA。单线程版不需要
 *   托管端配跨源隔离响应头，嵌进别的网页也能跑。
 * - 导出模板只要单线程网页模板一个文件，从试玩托管的镜像下载（它从 Godot 官方模板包里按需取出），
 *   缓存在用户数据目录，版本必须和 Godot 完全一致。
 */

import { createHash } from 'node:crypto'
import { createReadStream, createWriteStream, existsSync } from 'node:fs'
import { cp, mkdir, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { basename, join, relative } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'

import { runGodot } from '../godot/run'
import { PlaytestError, type LocalFile } from './client'
import { adaptForMobile } from './mobile'

/** `godot --version` → 模板版本（"4.6.1.stable"）。C# 版和 4.3 以前的给不出单线程网页模板 */
export function webTemplateVersion(
  godotVersion: string
): { version: string } | { error: 'csharp' | 'godot_too_old' } {
  const m = /^(\d+)\.(\d+)(?:\.(\d+))?\.(stable|dev\d+|alpha\d+|beta\d+|rc\d+)(\..*)?$/.exec(
    godotVersion.trim()
  )
  if (!m) return { error: 'godot_too_old' }
  if (/\.mono(\.|$)/.test(m[5] ?? '')) return { error: 'csharp' }
  const major = Number(m[1])
  const minor = Number(m[2])
  if (major < 4 || (major === 4 && minor < 3)) return { error: 'godot_too_old' }
  return { version: `${m[1]}.${m[2]}${m[3] ? '.' + m[3] : ''}.${m[4]}` }
}

const SKIP_DIRS = new Set(['.godot', '.git', 'node_modules'])

/** Godot 目前导不出网页版的项目：用了 C# 或 GDExtension */
export async function unsupportedReason(
  projectDir: string
): Promise<'csharp' | 'gdextension' | null> {
  const stack = [projectDir]
  while (stack.length) {
    const dir = stack.pop()!
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => [])
    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) stack.push(join(dir, entry.name))
        continue
      }
      const name = entry.name.toLowerCase()
      if (name.endsWith('.csproj') || name.endsWith('.cs')) return 'csharp'
      if (name.endsWith('.gdextension')) return 'gdextension'
    }
  }
  return null
}

/** 缓存好的模板路径；没有就下载 */
export async function ensureTemplate(options: {
  version: string
  cacheRoot: string
  apiOrigin: string
  fetchImpl?: typeof fetch
  onProgress?: (done: number, total: number) => void
  signal?: AbortSignal
}): Promise<string> {
  const dir = join(options.cacheRoot, options.version)
  const target = join(dir, 'web_nothreads_release.zip')
  if (existsSync(target)) return target
  await mkdir(dir, { recursive: true })
  const url = `${options.apiOrigin}/v1/templates/${encodeURIComponent(options.version)}/web_nothreads_release.zip`
  let response: Response
  try {
    response = await (options.fetchImpl ?? fetch)(url, { signal: options.signal })
  } catch (error) {
    if (options.signal?.aborted) throw new PlaytestError('cancelled')
    throw new PlaytestError('unreachable', {
      message: error instanceof Error ? error.message : String(error)
    })
  }
  if (response.status === 404) throw new PlaytestError('template_unavailable')
  if (!response.ok || !response.body)
    throw new PlaytestError('unreachable', { message: `HTTP ${response.status}` })
  const total = Number(response.headers.get('Content-Length')) || 0
  let done = 0
  const partial = target + '.part'
  const counted = Readable.fromWeb(response.body as import('node:stream/web').ReadableStream).on(
    'data',
    (chunk: Buffer) => {
      done += chunk.length
      options.onProgress?.(done, total)
    }
  )
  try {
    await pipeline(counted, createWriteStream(partial), { signal: options.signal })
  } catch (error) {
    await rm(partial, { force: true })
    if (options.signal?.aborted) throw new PlaytestError('cancelled')
    throw error
  }
  if (total && done !== total) {
    await rm(partial, { force: true })
    throw new PlaytestError('unreachable', { message: 'template download incomplete' })
  }
  await rename(partial, target)
  return target
}

const PRESET_NAME = 'GDBox Web'

export function presetText(templatePath: string): string {
  // Godot 读预设里的路径用正斜杠也认；反斜杠在 cfg 的字符串里要转义，干脆换掉
  const template = templatePath.replace(/\\/g, '/').replace(/"/g, '\\"')
  return [
    '[preset.0]',
    `name="${PRESET_NAME}"`,
    'platform="Web"',
    'runnable=true',
    'export_filter="all_resources"',
    'include_filter=""',
    'exclude_filter=""',
    '',
    '[preset.0.options]',
    `custom_template/release="${template}"`,
    'variant/thread_support=false',
    'variant/extensions_support=false',
    'progressive_web_app/enabled=false',
    // 电脑和手机两套显卡纹理格式都导出，3D 贴图在手机浏览器里才显示得出来（mobile.ts）
    'vram_texture_compression/for_desktop=true',
    'vram_texture_compression/for_mobile=true',
    ''
  ].join('\n')
}

const SERVED = /^index(?:\.[a-z0-9_-]+)*\.(?:html|js|wasm|pck|png|jpg)$/

async function sha256File(path: string): Promise<string> {
  const hash = createHash('sha256')
  await pipeline(createReadStream(path), hash)
  return hash.digest('hex')
}

/** 导出目录里要上传的文件，带大小和哈希 */
export async function collectFiles(outDir: string): Promise<LocalFile[]> {
  const files: LocalFile[] = []
  for (const name of (await readdir(outDir)).sort()) {
    if (!SERVED.test(name)) continue
    const path = join(outDir, name)
    files.push({ name, path, size: (await stat(path)).size, sha256: await sha256File(path) })
  }
  return files
}

const EXPORT_TIMEOUT_MS = 20 * 60_000

/** 从 Godot 输出里挑出报错行给人看 */
export function exportErrors(output: string): string[] {
  return output
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => /^(ERROR|SCRIPT ERROR|USER ERROR)\b|^Parse Error|^\s*at:/i.test(line))
    .slice(0, 12)
}

/**
 * 导出到 `workDir/out`，返回要上传的文件。`workDir` 由调用方清理。
 */
export async function exportWeb(options: {
  godotPath: string
  projectDir: string
  templatePath: string
  workDir: string
  /** 手机上打开时加触屏按键（项目有键盘绑定时才加）。默认加 */
  touchControls?: boolean
  signal?: AbortSignal
}): Promise<{ outDir: string; files: LocalFile[]; touchControls?: boolean }> {
  const copy = join(options.workDir, 'project')
  const outDir = join(options.workDir, 'out')
  await rm(options.workDir, { recursive: true, force: true })
  await mkdir(outDir, { recursive: true })
  await cp(options.projectDir, copy, {
    recursive: true,
    filter: (source) => {
      const rel = relative(options.projectDir, source)
      if (!rel) return true
      const top = rel.split(/[\\/]/)[0]
      return top !== '.git' && rel !== 'export_presets.cfg' && basename(source) !== '.DS_Store'
    }
  })
  await writeFile(join(copy, 'export_presets.cfg'), presetText(options.templatePath), 'utf8')
  const mobile = await adaptForMobile(copy, { touchControls: options.touchControls !== false })

  const run = async (args: string[]): Promise<string> => {
    const result = await runGodot(options.godotPath, ['--headless', '--path', copy, ...args], {
      timeoutMs: EXPORT_TIMEOUT_MS,
      signal: options.signal
    })
    if (options.signal?.aborted) throw new PlaytestError('cancelled')
    if (result.timedOut) throw new PlaytestError('export_failed', { lines: ['timeout'] })
    return result.output
  }
  await run(['--import'])
  const output = await run(['--export-release', PRESET_NAME, join(outDir, 'index.html')])
  const files = await collectFiles(outDir)
  const names = new Set(files.map((f) => f.name))
  const missing = ['index.html', 'index.js', 'index.wasm', 'index.pck'].filter((n) => !names.has(n))
  if (missing.length) {
    const lines = exportErrors(output)
    throw new PlaytestError('export_failed', {
      lines: lines.length ? lines : output.trim().split(/\r?\n/).slice(-12)
    })
  }
  return { outDir, files, touchControls: mobile.touchControls }
}
