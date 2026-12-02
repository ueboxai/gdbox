/**
 * 操作电脑的引擎：随包的 Cua Driver（trycua/cua，MIT，版本见
 * resources/cua-driver/cua-driver.json）。设计见 docs/操作电脑设计-2026-12-02.md §7。
 *
 * 以 stdio MCP 子进程运行（`cua-driver mcp`，Windows 上自己持有运行时，不起守护进程），
 * 第一次用到才拉起，盒子退出时关掉。
 *
 * 联网行为全部关掉：遥测默认是开的，关了遥测它还会自己去 GitHub 查新版本，两样都要关；
 * 它的数据目录也从用户主目录挪进盒子自己的数据目录，卸载盒子不留东西。
 */

import { createHash } from 'node:crypto'
import { createReadStream, existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'

export interface DriverPin {
  version: string
  platforms: Record<string, { file: string; sha256: string }>
}

export interface DriverBinary {
  path: string
  version: string
  /** 哈希和固定版本一致。开发时用 `UNREAL_BOX_CUA_DRIVER_PATH` 指的二进制可以不一致 */
  pinned: boolean
}

const PIN_DIR = 'cua-driver'
const PIN_FILE = 'cua-driver.json'

export function platformKey(platform = process.platform, arch = process.arch): string {
  return `${platform}-${arch}`
}

async function sha256File(path: string): Promise<string> {
  return await new Promise((resolve, reject) => {
    const hash = createHash('sha256')
    createReadStream(path)
      .on('data', (chunk) => hash.update(chunk))
      .on('end', () => resolve(hash.digest('hex')))
      .on('error', reject)
  })
}

function readPin(resourcesRoots: string[]): DriverPin | null {
  for (const root of resourcesRoots) {
    const file = join(root, PIN_DIR, PIN_FILE)
    if (!existsSync(file)) continue
    try {
      return JSON.parse(readFileSync(file, 'utf8')) as DriverPin
    } catch {
      return null
    }
  }
  return null
}

/**
 * 找 cua-driver.exe，并核对哈希：一份被换过的 exe 会拿着键鼠权限操作用户的电脑，必须拒绝。
 * 找不到回 `problem`，操作电脑的工具就不注册。
 */
export async function resolveDriverBinary(options: {
  resourcesRoots: string[]
  envPath?: string | null
  platform?: string
}): Promise<{ binary: DriverBinary | null; problem: string | null }> {
  const pin = readPin(options.resourcesRoots)
  const key = options.platform ?? platformKey()
  const expected = pin?.platforms[key] ?? null

  if (options.envPath) {
    if (!existsSync(options.envPath)) {
      return {
        binary: null,
        problem: `UNREAL_BOX_CUA_DRIVER_PATH does not exist: ${options.envPath}`
      }
    }
    const sha256 = await sha256File(options.envPath)
    return {
      binary: {
        path: options.envPath,
        version: pin?.version ?? 'dev',
        pinned: expected !== null && sha256 === expected.sha256
      },
      problem: null
    }
  }

  if (!expected) return { binary: null, problem: `No pinned Cua Driver for ${key}` }
  for (const root of options.resourcesRoots) {
    const path = join(root, PIN_DIR, key, expected.file)
    if (!existsSync(path)) continue
    const sha256 = await sha256File(path)
    if (sha256 !== expected.sha256) {
      return {
        binary: null,
        problem: `${path} does not match the pinned SHA-256 (${expected.sha256})`
      }
    }
    return { binary: { path, version: pin!.version, pinned: true }, problem: null }
  }
  return {
    binary: null,
    problem:
      'cua-driver.exe is not installed; run `node scripts/fetch-cua-driver.mjs` (development) or reinstall'
  }
}

/**
 * 子进程的环境变量。
 *
 * 在 `process.env` 上叠加，不是替换：MCP SDK 给了 `env` 就只用它，少了 SystemRoot 之类
 * Windows 进程起不来；`launch_app` 拉起的程序也继承这份，不能缺东西。
 * 不动 HOME / USERPROFILE —— 被拉起的程序会继承，改了会让它们找错配置。
 */
export function driverEnv(
  dataDir: string,
  base: NodeJS.ProcessEnv = process.env
): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [name, value] of Object.entries(base)) {
    if (typeof value === 'string') env[name] = value
  }
  return {
    ...env,
    DO_NOT_TRACK: '1',
    CUA_TELEMETRY: '0',
    CUA_DRIVER_RS_TELEMETRY_ENABLED: '0',
    CUA_DRIVER_RS_UPDATE_CHECK: '0',
    CUA_DRIVER_RS_HOME: dataDir,
    CUA_DRIVER_HOME: dataDir,
    CUA_DRIVER_TELEMETRY_HOME: join(dataDir, 'telemetry'),
    // 盒子不给模型 run_script（在驱动里跑 JS），关掉免得它出现在工具清单里
    CUA_DRIVER_DISABLE_RUN_SCRIPT: '1'
  }
}

export interface DriverContentBlock {
  type: string
  text?: string
  data?: string
  mimeType?: string
}

export interface DriverResult {
  content: DriverContentBlock[]
  structuredContent?: Record<string, unknown>
  isError?: boolean
}

/** 一次调用的上限。截图慢的窗口驱动自己 4 秒就放弃，这里只防它整个卡死 */
const CALL_TIMEOUT_MS = 60_000
const CONNECT_TIMEOUT_MS = 20_000

export interface DriverSession {
  /** 子进程已经退出（崩溃、被杀毒软件结束）。下次调用要重新拉起 */
  readonly closed: boolean
  call(tool: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<DriverResult>
  close(): Promise<void>
}

/** 拉起驱动并握手。测试里换成假的 */
export async function connectDriver(binary: string, dataDir: string): Promise<DriverSession> {
  const client = new Client({ name: 'gdbox', version: '1.0.0' }, { capabilities: {} })
  const transport = new StdioClientTransport({
    command: binary,
    args: ['mcp'],
    env: driverEnv(dataDir),
    stderr: 'pipe'
  })
  transport.stderr?.on('data', (chunk: Buffer) => {
    const line = chunk.toString('utf8').trim()
    if (line) console.warn('[ComputerUse][driver]', line.slice(0, 500))
  })

  let closed = false
  client.onclose = () => {
    closed = true
  }

  let timer: NodeJS.Timeout | undefined
  try {
    await Promise.race([
      client.connect(transport),
      new Promise((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`Cua Driver did not start within ${CONNECT_TIMEOUT_MS}ms`)),
          CONNECT_TIMEOUT_MS
        )
      })
    ])
  } catch (error) {
    await client.close().catch(() => undefined)
    throw error
  } finally {
    clearTimeout(timer)
  }

  return {
    get closed() {
      return closed
    },
    async call(tool, args, signal) {
      const result = await client.callTool({ name: tool, arguments: args }, undefined, {
        timeout: CALL_TIMEOUT_MS,
        ...(signal ? { signal } : {})
      })
      return result as DriverResult
    },
    close: () => client.close()
  }
}

/**
 * 全进程一份。并发的第一次调用共用同一次启动；子进程意外退出后下次调用重新拉起。
 */
export class DriverHost {
  private session: Promise<DriverSession> | undefined

  constructor(
    private readonly locate: () => Promise<DriverBinary>,
    private readonly dataDir: () => string,
    private readonly connect: typeof connectDriver = connectDriver,
    /**
     * 调用途中驱动退出时调。前台模式下驱动会按住修饰键（点击时按着 Ctrl 之类）、
     * 游戏输入会按住移动键；它死在半路，这些键在系统里就一直是按下的，要有人补发抬起
     */
    private readonly onCrash?: () => void
  ) {}

  private async ensure(): Promise<DriverSession> {
    const current = await this.session?.catch(() => undefined)
    if (current?.closed) this.session = undefined
    if (!this.session) {
      this.session = (async () => {
        const binary = await this.locate()
        return this.connect(binary.path, this.dataDir())
      })()
      this.session.catch(() => {
        this.session = undefined
      })
    }
    return this.session
  }

  async call(
    tool: string,
    args: Record<string, unknown>,
    signal?: AbortSignal
  ): Promise<DriverResult> {
    // 调用途中驱动退出的，这一次照样报错、不重试 —— 动作可能已经做了一半，
    // 重做比报错危险。下次调用时 `ensure` 看到它已关闭，会重新拉起
    const session = await this.ensure()
    try {
      return await session.call(tool, args, signal)
    } catch (error) {
      if (session.closed) this.onCrash?.()
      throw error
    }
  }

  async reset(): Promise<void> {
    const current = this.session
    this.session = undefined
    if (current) await (await current.catch(() => undefined))?.close().catch(() => undefined)
  }
}
