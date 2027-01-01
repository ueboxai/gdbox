import type { SkyFrame, SkyRoutine } from '../../shared/sky'
import { projectPathKey } from '../agent-v3/core/projectPathKey'
import type { SkyActResult } from './contracts'
import type { SkyStore } from './store'

/**
 * 「看我做一遍」。
 *
 * 不装键鼠钩子，所以记的不是点了哪些坐标，而是**发生了什么**：Godot 撤销记录里新增的每一条
 * 改动，加上关键画面。结束时让模型归纳成能换对象、换数值的步骤 —— 照着坐标重放
 * 换个窗口大小就全错，照着步骤做不会。
 */

export interface RoutineDeps {
  store: SkyStore
  project: () => string | undefined
  /** Godot 撤销记录，从旧到新，一条一个改动。没连着 Godot 回空 */
  edits: (signal: AbortSignal) => Promise<string[]>
  latest: () => SkyFrame | undefined
  /** 把记下的东西归纳成步骤 */
  summarize: (
    input: { name: string; edits: string[]; frames: SkyFrame[] },
    signal: AbortSignal
  ) => Promise<string>
  now?: () => number
  onRecordingChange?: () => void
}

const FRAME_GAP_MS = 1_500
const MAX_FRAMES = 12
const MAX_RECORD_MS = 10 * 60_000

interface Recording {
  name: string
  project?: string
  before: string[]
  frames: SkyFrame[]
  timer: ReturnType<typeof setInterval>
  startedAt: number
}

export class SkyRoutines {
  private recording: Recording | undefined
  private generation = 0

  constructor(private readonly deps: RoutineDeps) {}

  async available(): Promise<SkyRoutine[]> {
    const key = projectPathKey(this.deps.project())
    const items = await this.deps.store.listRoutines()
    const local = new Set(
      items
        .filter((item) => item.project && projectPathKey(item.project) === key)
        .map((item) => item.name)
    )
    return items.filter((item) =>
      item.project ? projectPathKey(item.project) === key : !local.has(item.name)
    )
  }

  private expired(recording: Recording): boolean {
    return (
      this.now() - recording.startedAt >= MAX_RECORD_MS ||
      projectPathKey(this.deps.project()) !== projectPathKey(recording.project)
    )
  }

  get recordingName(): string | undefined {
    return this.recording?.name
  }

  async record(name: string, signal: AbortSignal): Promise<SkyActResult> {
    this.cancel()
    const generation = this.generation
    const project = this.deps.project()
    const before = await this.deps.edits(signal)
    if (
      signal.aborted ||
      generation !== this.generation ||
      projectPathKey(project) !== projectPathKey(this.deps.project())
    ) {
      return { ok: false, detail: '演示已取消或工程已切换' }
    }
    const frames: SkyFrame[] = []
    const recording: Recording = {
      name,
      project,
      before,
      frames,
      startedAt: this.now(),
      timer: setInterval(() => {
        if (this.expired(recording)) return this.cancel()
        const frame = this.deps.latest()
        if (!frame || frame.id === frames.at(-1)?.id) return
        frames.push(frame)
        // 满了就隔一张丢一张：首尾都在，中间变稀，比只留最后几张强
        if (frames.length > MAX_FRAMES) {
          frames.splice(0, frames.length, ...frames.filter((_, index) => index % 2 === 0))
        }
      }, FRAME_GAP_MS)
    }
    this.recording = recording
    this.deps.onRecordingChange?.()
    return { ok: true, detail: '开始看了。让用户做一遍，他说好了再 routine stop' }
  }

  async stop(name: string, signal: AbortSignal): Promise<SkyActResult> {
    const { recording } = this
    if (!recording) return { ok: false, detail: '没有在看用户操作，要先 routine record' }
    this.cancel()
    const generation = this.generation
    const invalid = (): boolean =>
      signal.aborted || generation !== this.generation || this.expired(recording)
    const expired = { ok: false, detail: '演示已取消、超时或工程已切换，请重新开始演示' }
    if (invalid()) return expired
    const edits = added(recording.before, await this.deps.edits(signal))
    if (invalid()) return expired
    const last = this.deps.latest()
    const frames =
      last && last.id !== recording.frames.at(-1)?.id
        ? [...recording.frames, last]
        : recording.frames
    if (!edits.length && frames.length < 2) {
      return { ok: false, detail: '没看到用户做了什么改动，请他再做一遍' }
    }
    const steps = (await this.deps.summarize({ name, edits, frames }, signal)).trim()
    if (invalid()) return expired
    if (!steps) return { ok: false, detail: '没归纳出步骤，请他再做一遍' }
    await this.deps.store.saveRoutine(name, steps, recording.project)
    return { ok: true, detail: `学会了「${name}」：\n${steps}\n用一两句话跟用户核对` }
  }

  async run(name: string, note: string | undefined): Promise<SkyActResult> {
    const routines = await this.available()
    const routine =
      routines.find((item) => item.name === name) ??
      only(routines.filter((item) => item.name.includes(name) || name.includes(item.name)))
    if (!routine) {
      const names = routines.map((item) => item.name).join('、')
      return { ok: false, detail: names ? `没有「${name}」。会的有：${names}` : '还没学过任何做法' }
    }
    return {
      ok: true,
      detail: `「${routine.name}」的步骤：\n${routine.steps}\n${note ? `这次不同的地方：${note}\n` : ''}照着做；对象多就用 task 交出去，把步骤原样带上`
    }
  }

  async forget(name: string): Promise<SkyActResult> {
    const routine = (await this.available()).find((item) => item.name === name)
    const found = !!routine && (await this.deps.store.forgetRoutine(name, routine.project))
    return { ok: found, detail: found ? '忘掉了' : `没有「${name}」` }
  }

  cancel(): void {
    this.generation++
    if (!this.recording) return
    clearInterval(this.recording.timer)
    this.recording = undefined
    this.deps.onRecordingChange?.()
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now()
  }
}

function only<T>(items: T[]): T | undefined {
  return items.length === 1 ? items[0] : undefined
}

/**
 * 录制期间新增的改动：编号在录之前没见过的都算。
 *
 * 只比「|」前面的编号。后面的数值是编辑器现读的，同一个东西演示时又改了一次，
 * 旧记录里的数值也跟着变，整条拿来比就对不上。编号由插件在每次改动时现编，不会重复
 * （`gdbox_edit_log.gd`）。一次只拿最近两百条，撤销几步会让更早的又露出来，
 * 所以从认得的最早一条看起。
 */
export function added(before: string[], after: string[]): string[] {
  const id = (edit: string): string => edit.split('|', 1)[0]
  const known = new Set(before.map(id))
  const from = Math.max(
    0,
    after.findIndex((edit) => known.has(id(edit)))
  )
  return after.slice(from).filter((edit) => !known.has(id(edit)))
}
