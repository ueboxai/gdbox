import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { z } from 'zod'
import type { SkyMemory, SkyRoutine } from '../../shared/sky'
import { projectPathKey } from '../agent-v3/core/projectPathKey'

/**
 * Sky 记住的事和存下来的做法。真相源就是磁盘上这两个 JSON 文件，用户能拷走、能直接改。
 *
 * 文件读坏了不许当成「没有」再写回去 —— 那会把用户攒下的东西清空。读坏就报错，保持原样。
 */

const memorySchema = z.object({
  id: z.string(),
  text: z.string(),
  /** 只在这个工程里算数。没有就是到处都算数 */
  project: z.string().optional(),
  at: z.number()
})
const routineSchema = z.object({
  name: z.string(),
  steps: z.string(),
  project: z.string().optional(),
  at: z.number()
})

const mindSchema = z.object({ providerId: z.string(), modelId: z.string(), at: z.number() })

const MAX_TEXT = 500
/** 给模型看的记忆总长。超了先丢最旧的，文件里照样留着 */
const MAX_PROMPT = 3_000

class JsonList<T> {
  private queue: Promise<unknown> = Promise.resolve()

  constructor(
    private readonly path: string,
    private readonly schema: z.ZodType<T>
  ) {}

  async read(): Promise<T[]> {
    let raw: string
    try {
      raw = await readFile(this.path, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
      throw error
    }
    try {
      return z.array(this.schema).parse(JSON.parse(raw))
    } catch {
      throw new Error(`${this.path} 的内容读不懂，已保持原样`)
    }
  }

  /** 排队改，两次「记住」挨着来也不会互相盖掉 */
  update(change: (items: T[]) => T[]): Promise<T[]> {
    const work = this.queue.then(async () => {
      const next = change(await this.read())
      await mkdir(dirname(this.path), { recursive: true })
      const temporary = `${this.path}.${randomUUID()}.tmp`
      await writeFile(temporary, JSON.stringify(next, null, 2), 'utf8')
      await rename(temporary, this.path)
      return next
    })
    this.queue = work.catch(() => undefined)
    return work
  }
}

export class SkyStore {
  private readonly memories: JsonList<SkyMemory>
  private readonly routines: JsonList<SkyRoutine>
  private readonly minds: JsonList<z.infer<typeof mindSchema>>

  constructor(directory: string) {
    this.memories = new JsonList(join(directory, 'memory.json'), memorySchema)
    this.routines = new JsonList(join(directory, 'routines.json'), routineSchema)
    this.minds = new JsonList(join(directory, 'mind.json'), mindSchema)
  }

  /** 上次测出来最快的模型。只是个缓存，删了会重新测 */
  readonly mind = {
    load: async () => (await this.minds.read())[0],
    save: async (binding: { providerId: string; modelId: string }): Promise<void> => {
      await this.minds.update(() => [{ ...binding, at: Date.now() }])
    }
  }

  listMemory(): Promise<SkyMemory[]> {
    return this.memories.read()
  }

  async remember(text: string, project?: string): Promise<void> {
    const value = text.trim().slice(0, MAX_TEXT)
    if (!value) return
    await this.memories.update((items) => [
      ...items.filter((item) => item.text !== value || item.project !== project),
      { id: randomUUID(), text: value, at: Date.now(), ...(project ? { project } : {}) }
    ])
  }

  async editMemory(id: string, text: string): Promise<void> {
    const value = text.trim().slice(0, MAX_TEXT)
    await this.memories.update((items) =>
      items.flatMap((item) => (item.id !== id ? [item] : value ? [{ ...item, text: value }] : []))
    )
  }

  async clearMemory(): Promise<void> {
    await this.memories.update(() => [])
  }

  /** 给模型看的：通用的加这个工程的，新的在后 */
  async memoryFor(project?: string): Promise<string> {
    const items = (await this.memories.read()).filter(
      (item) => !item.project || item.project === project
    )
    const lines: string[] = []
    let size = 0
    for (const item of items.reverse()) {
      size += item.text.length
      if (size > MAX_PROMPT) break
      lines.unshift(`- ${item.text}`)
    }
    return lines.join('\n')
  }

  listRoutines(): Promise<SkyRoutine[]> {
    return this.routines.read()
  }

  async saveRoutine(name: string, steps: string, project?: string): Promise<void> {
    await this.routines.update((items) => [
      ...items.filter(
        (item) => item.name !== name || projectPathKey(item.project) !== projectPathKey(project)
      ),
      { name, steps, at: Date.now(), ...(project ? { project } : {}) }
    ])
  }

  async forgetRoutine(name: string, project?: string): Promise<boolean> {
    let found = false
    await this.routines.update((items) =>
      items.filter((item) => {
        if (item.name !== name || projectPathKey(item.project) !== projectPathKey(project))
          return true
        found = true
        return false
      })
    )
    return found
  }
}
