/** @vitest-environment node */
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { build } from 'vite'
import { afterAll, describe, expect, it } from 'vitest'
import config from '../../electron.vite.config'

const ROOT = resolve(__dirname, '../..')
// 放在仓库里，产物里 require 的外部包才找得到
const work = mkdtempSync(join(ROOT, 'node_modules/.main-bundle-interop-'))
afterAll(() => rmSync(work, { recursive: true, force: true }))

/**
 * 用主进程真正的打包配置打一小段代码，再用 Node 跑产物。
 * 这类错只在打包后出现：直接 import 源码的单测全绿，装好的版本一连 Gemini 就崩。
 */
async function runBundled(name: string, code: string): Promise<string> {
  const main = (config as { main: { plugins: never[]; build: { rollupOptions: object } } }).main
  const entry = join(work, `${name}.entry.mjs`)
  const outDir = join(work, name)
  writeFileSync(entry, code)
  await build({
    configFile: false,
    root: ROOT,
    logLevel: 'error',
    plugins: main.plugins,
    ssr: { noExternal: true },
    build: {
      ssr: true,
      outDir,
      emptyOutDir: true,
      minify: false,
      rollupOptions: {
        ...main.build.rollupOptions,
        input: { index: entry },
        external: [/^node:/, 'ws', 'stream'],
        output: {
          ...(main.build.rollupOptions as { output?: object }).output,
          format: 'cjs',
          entryFileNames: '[name].cjs',
          chunkFileNames: '[name].cjs'
        }
      }
    }
  })
  return execFileSync(process.execPath, [join(outDir, 'index.cjs')], {
    encoding: 'utf8',
    timeout: 30_000
  }).trim()
}

describe('主进程打包产物', () => {
  it('能整包导入 ws 和 stream', async () => {
    const output = await runBundled(
      'externals',
      `import * as ws from 'ws'
       import * as stream from 'stream'
       console.log(typeof ws.WebSocket, typeof stream.Readable)`
    )
    expect(output).toBe('function function')
  }, 60_000)

  it('Gemini 的 SDK 能加载', async () => {
    const output = await runBundled(
      'gemini',
      `import { stream } from '@earendil-works/pi-ai/api/google-generative-ai'
       console.log(typeof stream)`
    )
    expect(output).toBe('function')
  }, 60_000)
})
