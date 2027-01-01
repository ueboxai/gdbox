import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { existsSync } from 'node:fs'
import { createInterface } from 'node:readline'
import { createHash } from 'node:crypto'
import source from './visualEncoder.py?raw'
import { PACK_VERSION } from './visualPackFiles'
import { visualPackReady } from './visualPackReady'

// Pin model + preprocessing, not just dimensions. No network access or dynamic Python code from a vault.
export const visualRevision = '787800c8990e6f058423089178e718139608408c'
const home = join(homedir(), '.gdbox', 'asset-search')
/** 一键安装装到这里，见 visualPack.ts */
export const visualPackRoot = join(home, `pack-${PACK_VERSION}`)
/** 用户卸载过。别的资产库打开时据此停用图像索引、清掉向量，重新安装后删掉 */
export const visualRemovedFile = join(home, 'removed')
/** 排在前面的先用。第二个是 scripts/install-asset-search.ps1 装的 */
const locations = [
  { python: join(visualPackRoot, 'runtime', 'python.exe'), root: join(visualPackRoot, 'model') },
  {
    python: join(
      home,
      'runtime',
      process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python'
    ),
    root: join(
      process.env.HF_HUB_CACHE ||
        join(process.env.HF_HOME || join(homedir(), '.cache', 'huggingface'), 'hub'),
      'models--google--siglip2-large-patch16-256',
      'snapshots',
      visualRevision
    )
  }
]
const located = (): (typeof locations)[number] | undefined =>
  locations.find(
    ({ python, root }, index) =>
      (index !== 0 || visualPackReady(visualPackRoot)) &&
      existsSync(python) &&
      ['model.safetensors', 'config.json', 'tokenizer.json', 'preprocessor_config.json'].every(
        (name) => existsSync(join(root, name))
      )
  )

export function visualInstalled(): boolean {
  return located() !== undefined
}
export const visualRemoved = (): boolean => existsSync(visualRemovedFile)

type Batch = { text: string } | { images: string[] }
let processHandle: ChildProcessWithoutNullStreams | undefined
let idle: NodeJS.Timeout | undefined
let pending:
  | { resolve: (value: (Buffer | null)[]) => void; reject: (error: Error) => void }
  | undefined
interface Waiting {
  input: Batch
  verifyPack?: boolean
  resolve: (value: (Buffer | null)[]) => void
  reject: (error: unknown) => void
}
const waiting: Waiting[] = []
let draining = false

function stop(child: ChildProcessWithoutNullStreams, reason: string): void {
  if (processHandle !== child) return
  processHandle = undefined
  pending?.reject(new Error(reason))
  pending = undefined
  child.kill()
}
function start(verifyPack: boolean): ChildProcessWithoutNullStreams {
  const found = verifyPack ? locations[0] : located()
  if (!found) throw new Error('modelMissing')
  const child = spawn(found.python, ['-I', '-u', '-c', source, found.root], {
    cwd: home,
    windowsHide: true,
    stdio: 'pipe'
  })
  processHandle = child
  child.on('error', () => stop(child, 'modelFailed'))
  child.stdin.on('error', () => stop(child, 'modelFailed'))
  child.on('exit', () => stop(child, 'modelFailed'))
  child.stderr.on('data', (data) => console.warn('[SigLIP]', String(data).slice(-500)))
  createInterface({ input: child.stdout }).on('line', (line) => {
    if (processHandle !== child || !pending) return
    try {
      const values: unknown = JSON.parse(line)
      if (!Array.isArray(values)) throw new Error('modelFailed')
      pending.resolve(
        values.map((v) => {
          if (v === null) return null
          const vec = Buffer.from(String(v), 'base64')
          if (vec.length !== 4096) throw new Error('modelFailed')
          return vec
        })
      )
      pending = undefined
    } catch {
      stop(child, 'modelFailed')
    }
  })
  return child
}

async function encode(input: Batch, verifyPack = false): Promise<(Buffer | null)[]> {
  // 试运行必须启动刚解压的包，不能复用旧进程或回退到手动安装的模型。
  if (verifyPack) stopVisualEncoder()
  clearTimeout(idle)
  // A cold start includes mapping several GiB of weights from disk.
  const timeout = processHandle ? 150000 : 480000
  const child = processHandle ?? start(verifyPack)
  const timer = setTimeout(() => stop(child, 'modelTimeout'), timeout)
  try {
    const result = await new Promise<(Buffer | null)[]>((resolve, reject) => {
      pending = { resolve, reject }
      child.stdin.write(JSON.stringify(input) + '\n')
    })
    if (result.length !== ('text' in input ? 1 : input.images.length))
      throw new Error('modelFailed')
    return result
  } finally {
    clearTimeout(timer)
    idle = setTimeout(() => stop(child, 'idle'), 90000)
    idle.unref()
    if (verifyPack) stopVisualEncoder()
  }
}

async function drain(): Promise<void> {
  if (draining) return
  draining = true
  for (let job = waiting.shift(); job; job = waiting.shift()) {
    await encode(job.input, job.verifyPack).then(job.resolve, job.reject)
  }
  draining = false
}

/** 编码器一次只算一批。`urgent` 是用户在等的查询，排到后台索引前面 */
export function encodeVisual(input: Batch, urgent = false): Promise<(Buffer | null)[]> {
  return new Promise((resolve, reject) => {
    const job = { input, resolve, reject }
    if (urgent) waiting.unshift(job)
    else waiting.push(job)
    void drain()
  })
}

export async function verifyVisualPack(): Promise<void> {
  const [vector] = await new Promise<(Buffer | null)[]>((resolve, reject) => {
    waiting.unshift({ input: { text: 'test' }, verifyPack: true, resolve, reject })
    void drain()
  })
  if (!vector) throw new Error('modelFailed')
}

// Keep neither image bytes nor filenames for repeated queries / paging.
const recent = new Map<string, Promise<Buffer>>()
export function queryVisual(input: Batch): Promise<Buffer> {
  const key = createHash('sha256').update(JSON.stringify(input)).digest('hex')
  const prior = recent.get(key)
  if (prior) return prior
  const run = encodeVisual(input, true).then(([vector]) => {
    if (!vector) throw new Error('invalidImage')
    return vector
  })
  if (recent.size >= 32) recent.delete(recent.keys().next().value!)
  recent.set(key, run)
  run.catch(() => {
    if (recent.get(key) === run) recent.delete(key)
  })
  return run
}

export function stopVisualEncoder(): void {
  if (processHandle) stop(processHandle, 'closed')
}
