/**
 * @vitest-environment node
 *
 * 真起进程：系统 shell、标准输入、退出码、超时杀进程树、中文输出。
 * 脚本用跑测试的这个 node 执行，不依赖机器上装了 Python。
 */
import { mkdtemp, rm, writeFile } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { HOOK_OUTPUT_LIMIT, runHookCommand, type HookRunResult } from './runner'

let dir: string

beforeAll(async () => {
  // 目录名带中文和空格：用户的工程路径常常就是这样
  dir = await mkdtemp(join(tmpdir(), 'hook 运行 '))
})

afterAll(async () => {
  await rm(dir, { recursive: true, force: true })
})

async function script(name: string, body: string): Promise<string> {
  const path = join(dir, name)
  await writeFile(path, body, 'utf-8')
  return `"${process.execPath}" "${path}"`
}

const run = (
  command: string,
  stdin = '',
  timeoutMs = 10_000,
  signal?: AbortSignal
): Promise<HookRunResult> =>
  runHookCommand({
    command,
    cwd: dir,
    env: process.env,
    stdin,
    timeoutMs,
    ...(signal ? { signal } : {})
  })

describe('runHookCommand', () => {
  it('JSON 从标准输入进，中文从标准输出原样出来', async () => {
    const command = await script(
      'echo.cjs',
      `let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{const i=JSON.parse(s);` +
        `process.stdout.write(JSON.stringify({got:i.tool_name,note:'已签出'}))})`
    )
    const result = await run(command, JSON.stringify({ tool_name: 'write_local_file' }))
    expect(result.exitCode).toBe(0)
    expect(JSON.parse(result.stdout)).toEqual({ got: 'write_local_file', note: '已签出' })
  })

  it('退出码和标准错误照实交回', async () => {
    const command = await script('deny.cjs', `process.stderr.write('P4 没连上');process.exit(2)`)
    const result = await run(command)
    expect(result).toMatchObject({ exitCode: 2, stderr: 'P4 没连上', timedOut: false })
  })

  it('脚本不读标准输入就退出，不算出错', async () => {
    const command = await script('quick.cjs', `process.exit(0)`)
    const result = await run(command, 'x'.repeat(200_000))
    expect(result.exitCode).toBe(0)
  })

  it('超时杀掉整棵进程树，并标明超时', async () => {
    const command = await script(
      'hang.cjs',
      `require('child_process').spawn(process.execPath,['-e','setTimeout(()=>{},60000)'],{stdio:'ignore'});` +
        `setTimeout(()=>{},60000)`
    )
    const started = Date.now()
    const result = await run(command, '', 800)
    expect(result.timedOut).toBe(true)
    expect(result.exitCode).toBeNull()
    expect(Date.now() - started).toBeLessThan(15_000)
  }, 20_000)

  it('用户点停也杀掉', async () => {
    const command = await script('wait.cjs', `setTimeout(()=>{},60000)`)
    const controller = new AbortController()
    const pending = run(command, '', 30_000, controller.signal)
    setTimeout(() => controller.abort(), 300)
    const result = await pending
    expect(result.aborted).toBe(true)
  }, 20_000)

  it('输出超过上限截断并标明', async () => {
    const command = await script(
      'flood.cjs',
      `process.stdout.write('x'.repeat(${HOOK_OUTPUT_LIMIT * 2}))`
    )
    const result = await run(command)
    expect(result.truncated).toBe(true)
    expect(result.stdout.length).toBe(HOOK_OUTPUT_LIMIT)
  })

  it('命令不存在：shell 报错，退出码非 0', async () => {
    const result = await run('definitely-not-a-command-gdbox-hook')
    expect(result.exitCode).not.toBe(0)
  })
})
