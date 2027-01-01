import { mt } from '../i18n'
import type { SkyFrame, SkyPhase, SkyRect, SkyTarget, SkyWindow } from '../../shared/sky'
import {
  ViewRevoked,
  type SkyActResult,
  type SkyEye,
  type SkyFinder,
  type SkyHands,
  type SkyPen,
  type SkyTakeover
} from './contracts'
import { instant } from './instant'
import { front, listed, GODOT_APP } from './windows'
import { LineStream, acts, type LineTarget, type ParsedLine, type SkyLine } from './lines'

/**
 * 快脑：听一句、看一眼、写一行做一行。
 *
 * - **边听边做**：半句话稳定了就开始看画面、想、找位置，但一步都不执行；整句话出来
 *   和半句一致才放行，不一致就整份作废重来。用户说到一半改口，不会留下任何痕迹。
 * - **边想边动手**：模型写完一行执行一行。一步没成，后面靠它的几行全部作废，
 *   带着错因和新画面重想。
 * - **随时让出来**：用户开口就停在下一步之前；用户动鼠标，剩下的作废，等他停手再看一眼接着做。
 *
 * 不依赖 Electron，全部从 `BrainDeps` 注入。
 */

export interface BrainMessage {
  role: 'user' | 'assistant'
  text: string
  frame?: SkyFrame
}

/** 教学、盯着、照着做：各有自己的模块，快脑只负责把指令和找到的目标交过去 */
export type SkillLine = Extract<SkyLine, { do: 'teach' | 'watch' | 'unwatch' | 'routine' }>

export interface BrainDeps {
  eye: SkyEye
  finder: SkyFinder
  pen: SkyPen
  hands: SkyHands
  takeover: SkyTakeover
  /** 流式回文字。出错就抛 */
  think: (request: { messages: BrainMessage[]; signal: AbortSignal }) => AsyncIterable<string>
  seesImages: () => boolean
  pointer: () => { x: number; y: number }
  /** Godot 里打开着什么、选中了什么。没连着回空串 */
  focus: (signal: AbortSignal) => Promise<string>
  tools: {
    risk: (name: string, args: unknown) => 'safe' | 'mutating' | 'destructive' | undefined
    run: (name: string, args: unknown, signal: AbortSignal) => Promise<SkyActResult>
  }
  say: (text: string) => void
  /** 交给盒子助手。回一句「派出去了没有」 */
  dispatch: (task: { name: string; text: string }, signal: AbortSignal) => Promise<SkyActResult>
  /** 停掉已经交出去的活 */
  stopTasks: () => void
  /** 收不回的事之前倒数。回 false 表示用户喊停了 */
  countdown: (text: string, signal: AbortSignal) => Promise<boolean>
  remember: (text: string) => Promise<void>
  skill: (
    line: SkillLine,
    target: SkyTarget | undefined,
    signal: AbortSignal
  ) => Promise<SkyActResult>
  phase: (phase: SkyPhase) => void
  now?: () => number
}

const PARTIAL_STABLE_MS = 320
const MAX_TURNS = 30
/** 同一套动作做了几遍屏幕都没变，就别再试了 */
const MAX_STUCK = 2
const KEEP_MESSAGES = 40
const POINT_SIZE = 44
/** 识别那头一直没给结论时，最多停这么久 */
const SPEECH_MAX_MS = 15_000
/** 被打断的那一步最多等它收尾多久。有的 Godot 操作停不下来，不能让用户干等 */
const WIND_DOWN_MS = 1_500
/** 点下去之后等画面变化的上限 */
const SENT_WAIT_MS = 1_800
/** 认鼠标指着什么最多等这么久。认不出来画面里也看得到指针 */
const POINTED_MS = 700

/** Godot 编辑器的窗口标题都带这个，不随界面语言变 */
const EDITOR_TITLE = /Godot Engine/i

const TOUCHES = new Set<SkyLine['do']>(['click', 'type', 'press', 'scroll', 'drag', 'focus'])

/** 办成了就完了，没有下一步要看的。其余的动作要看过结果再说 */
const settles = (line: SkyLine): boolean =>
  !acts(line) ||
  ['task', 'teach', 'watch', 'unwatch', 'remember'].includes(line.do) ||
  (line.do === 'routine' && ['record', 'forget'].includes(line.action))

class Stopped extends Error {}

interface Run {
  request: string
  /** 不是用户说的，是 Sky 自己等到的事（教学这步做到了、盯的条件到了） */
  notice: boolean
  pointer: { x: number; y: number }
  controller: AbortController
  /** 整句话确认了没有。没确认之前什么都不执行 */
  release: () => void
  released: Promise<void>
  confirmed: boolean
  /** 用户叫停的，不是被新的话打断的 */
  cancelled?: boolean
  messages: BrainMessage[]
  counted: boolean
  /** 刚切到前面的窗口。紧接着的按键、滚动给它，不再猜哪个最靠前 */
  focused?: SkyWindow
  /** 最近一轮做到哪了。中途被打断，历史里要留下已经做过的 */
  progress?: { script: string[]; notes: StepNote[]; doing?: string }
  finished: Promise<void>
}

interface StepNote {
  line: string
  result: string
  ok: boolean
  /** 发出去了但没看到结果：`still` 画面没变，`blind` 眼睛看不到那个窗口 */
  unseen?: 'still' | 'blind'
}

const same = (a: string, b: string): boolean => {
  // 只忽略语音识别补的句末标点。负号、小数点、路径、大小写和词间空格都可能是参数。
  const clean = (s: string): string => s.trim().replace(/[。！？!?]+$/u, '')
  return clean(a) === clean(b)
}

export class SkyBrain {
  private history: BrainMessage[] = []
  private run: Run | undefined
  /** 等上个动作收尾的指令还没有 Run，停下或改口时也要作废。 */
  private requestVersion = 0
  private partial = ''
  private partialTimer: ReturnType<typeof setTimeout> | undefined
  /** 开口那一刻鼠标在哪。说完再看，手可能已经挪开了 */
  private pointedAt: Point | undefined
  private pointed: { point: Point; target: Promise<SkyTarget | undefined> } | undefined
  private speaking:
    | { wait: Promise<void>; end: () => void; timer: ReturnType<typeof setTimeout> }
    | undefined
  private refs = new Map<string, SkyTarget>()
  private refCount = 0
  private closed = false
  private readonly offTake: () => void

  constructor(private readonly deps: BrainDeps) {
    this.offTake = deps.takeover.onTake(() => this.deps.phase('paused'))
  }

  get busy(): boolean {
    return this.run !== undefined
  }

  // ── 听 ──

  /** 有人出声了。手上的活停在下一步之前，等听清再说 */
  speechStarted(): void {
    if (this.closed || this.speaking) return
    this.pointedAt = this.deps.pointer()
    // 他一张嘴就开始认鼠标指着什么，等他说完时已经有答案了
    this.pointed = this.identify(this.pointedAt)
    let end = (): void => undefined
    const wait = new Promise<void>((resolve) => (end = resolve))
    this.speaking = { wait, end, timer: setTimeout(() => this.speechIgnored(), SPEECH_MAX_MS) }
  }

  /** 刚才那是杂音，接着做 */
  speechIgnored(): void {
    clearTimeout(this.partialTimer)
    this.partial = ''
    this.dropPrepared()
    this.endSpeech()
  }

  hearPartial(text: string): void {
    if (this.closed || !text.trim()) return
    this.speechStarted()
    if (same(text, this.partial)) return
    this.partial = text
    clearTimeout(this.partialTimer)
    // 「停」不等整句：手上的事先停，后面说的是别的也会另起一份
    if (this.run?.confirmed && instant(text)?.kind === 'stop') {
      this.requestVersion++
      this.run.cancelled = true
      this.run.controller.abort(new Stopped())
      return
    }
    // 手上有活在跑时不预备：两份一起想会抢画面，插话也多半是短句
    if (this.run?.confirmed) return
    this.partialTimer = setTimeout(() => this.prepare(text), PARTIAL_STABLE_MS)
  }

  /** 一整句话。做完（或被打断）才 resolve */
  async hear(text: string): Promise<void> {
    if (this.closed || !text.trim()) return
    clearTimeout(this.partialTimer)
    this.partial = ''
    const quick = instant(text)
    if (quick?.kind === 'stop') {
      this.stop()
      this.deps.stopTasks()
      return
    }
    const version = ++this.requestVersion
    const prepared = this.run
    if (prepared && !prepared.confirmed && !quick && same(prepared.request, text)) {
      this.confirm(prepared)
      this.endSpeech()
      return prepared.finished
    }
    // 打字进来的没有「开口那一刻」，界面可能已经变了，重新认
    if (!this.pointedAt) this.pointed = undefined
    const pointer = this.pointedAt ?? this.deps.pointer()
    await this.interrupt()
    if (this.closed || version !== this.requestVersion) return
    this.endSpeech()
    const run = this.start(text, pointer, quick?.kind === 'lines' ? quick.lines : undefined)
    this.confirm(run)
    return run.finished
  }

  /**
   * 等到了一件事，接着往下做。用户正说着话或者手上有活时排在后面，不抢。
   * 回 false 表示没轮到（中途关了，或者用户有了新的要求）。
   */
  async notice(text: string, stillWanted: () => boolean = () => true): Promise<boolean> {
    while (!this.closed && (this.run || this.speaking)) {
      await (this.run?.finished ?? this.speaking?.wait)
    }
    if (this.closed || !stillWanted()) return false
    const run = this.start(text, this.deps.pointer(), undefined, true)
    this.confirm(run)
    await run.finished
    return true
  }

  /** 记一笔它该知道的事，不用它马上回应（后台的活做完了） */
  note(text: string): void {
    this.history.push(
      { role: 'user', text: `【通知】${text}` },
      { role: 'assistant', text: 'done' }
    )
    this.history = this.history.slice(-KEEP_MESSAGES)
  }

  /** 全部停下：想的、做的、画在路上的。交出去的后台活由调用方决定 */
  stop(): void {
    this.requestVersion++
    clearTimeout(this.partialTimer)
    this.partial = ''
    if (this.run) this.run.cancelled = true
    this.run?.controller.abort(new Stopped())
    this.deps.pen.hideCursor()
    this.deps.pen.clear()
    this.endSpeech()
    this.deps.phase('idle')
  }

  close(): void {
    this.stop()
    this.closed = true
    this.offTake()
    this.refs.clear()
    this.history = []
  }

  private endSpeech(): void {
    this.pointedAt = undefined
    clearTimeout(this.speaking?.timer)
    this.speaking?.end()
    this.speaking = undefined
  }

  private prepare(text: string): void {
    if (this.closed || instant(text)) return
    this.dropPrepared()
    if (this.run) return
    this.start(text, this.pointedAt ?? this.deps.pointer())
  }

  private dropPrepared(): void {
    if (this.run && !this.run.confirmed) {
      this.run.controller.abort(new Stopped())
      this.run = undefined
    }
  }

  private confirm(run: Run): void {
    run.confirmed = true
    run.release()
  }

  private async interrupt(): Promise<void> {
    const previous = this.run
    if (!previous) return
    previous.controller.abort(new Stopped())
    // 等它把正在执行的那一步收完：两只手不能同时动
    let timer: ReturnType<typeof setTimeout> | undefined
    await Promise.race([
      previous.finished,
      new Promise<void>((resolve) => (timer = setTimeout(resolve, WIND_DOWN_MS)))
    ])
    clearTimeout(timer)
  }

  // ── 想和做 ──

  private start(
    request: string,
    pointer: { x: number; y: number },
    lines?: SkyLine[],
    notice = false
  ): Run {
    let release = (): void => undefined
    const released = new Promise<void>((resolve) => (release = resolve))
    const run: Run = {
      request,
      notice,
      pointer,
      controller: new AbortController(),
      release,
      released,
      confirmed: false,
      messages: [],
      counted: false,
      finished: Promise.resolve()
    }
    this.run = run
    run.finished = (lines ? this.playInstant(run, lines) : this.work(run))
      .catch((error: unknown) => {
        if (run.controller.signal.aborted || !run.confirmed) return
        this.deps.phase('error')
        this.deps.say(error instanceof Error ? error.message : String(error))
      })
      .finally(() => {
        // 没确认过的预备不进历史，模型不会以为自己说过那些话
        if (run.confirmed && run.messages.length) this.remember(run)
        if (this.run !== run) return
        this.run = undefined
        this.deps.takeover.stop()
        this.deps.pen.hideCursor()
        if (run.confirmed) this.deps.phase('idle')
      })
    return run
  }

  private remember(run: Run): void {
    const unfinished = run.controller.signal.aborted
    const kept = run.messages.map(({ role, text }) => ({ role, text }))
    if (unfinished) {
      const { script = [], notes = [], doing } = run.progress ?? {}
      if (kept.at(-1)?.role === 'user' && script.length) {
        kept.push({ role: 'assistant', text: script.join('\n') })
      }
      // 不写清做过什么，接着做的时候会把交出去的活、按过的键再来一遍
      const done = report(
        doing
          ? [...notes, { line: doing, result: '做到一半被打断，不知道做成没有', ok: false }]
          : notes
      )
      const why = run.cancelled
        ? '用户叫停了，这件事到此为止，别再接着做，也别再接着说'
        : '这件事被打断了，还没做完。新的话是补充就接着做，是别的事就只管新的'
      kept.push({ role: 'user', text: [done, `（${why}）`].filter(Boolean).join('\n') })
    }
    this.history.push(...kept)
    this.history = this.history.slice(-KEEP_MESSAGES)
    // 裁完开头必须是用户说的，有的厂商不收助手开头的对话
    while (this.history[0]?.role === 'assistant') this.history.shift()
  }

  private async playInstant(run: Run, lines: SkyLine[]): Promise<void> {
    await run.released
    const off = this.deps.takeover.onTake(() => run.controller.abort(new Stopped()))
    try {
      await this.instantSteps(run, lines)
    } finally {
      off()
    }
  }

  private async instantSteps(run: Run, lines: SkyLine[]): Promise<void> {
    this.deps.takeover.start()
    const notes: StepNote[] = []
    for (const line of lines) {
      const note = await this.step(run, line, undefined, run.controller.signal)
      notes.push(note)
      if (!note.ok) {
        this.deps.say(mt(complaint(line, note)))
        break
      }
    }
    run.messages.push(
      { role: 'user', text: run.request },
      { role: 'assistant', text: 'done' },
      { role: 'user', text: report(notes) }
    )
  }

  private async work(run: Run): Promise<void> {
    const { signal } = run.controller
    // 预备的那份可能只是旁人在说话，确认了才算在想
    void run.released.then(() => this.deps.phase('thinking'))
    let feedback = ''
    let lastScript = ''
    let stuck = 0
    let waiting = false

    for (let turn = 0; turn < MAX_TURNS; turn++) {
      const { text: scene, frame } = await this.scene(run, signal)
      const seen = this.deps.seesImages() ? frame : undefined
      run.messages.push({
        role: 'user',
        text: [
          turn === 0
            ? `${run.notice ? '【通知，不是用户说的】' : '用户说：'}${run.request}`
            : feedback,
          scene
        ]
          .filter(Boolean)
          .join('\n\n'),
        ...(seen ? { frame: seen } : {})
      })
      const startedAt = this.now()
      const outcome = await this.turn(run, seen)
      run.messages.push({ role: 'assistant', text: outcome.script || 'look' })
      signal.throwIfAborted()

      // 数据工具自己会回结果；点界面的要亲眼看到变化，才认它说的「做完了」
      if (outcome.done && !outcome.touched) return
      const worked = outcome.notes.some((note) => note.ok)
      if (!outcome.again && !outcome.took && outcome.notes.every((note) => note.ok)) {
        // 只说只画、交代出去就完的，不用它再写 done
        if (!outcome.pending) return
      }

      // 连着两轮只看不动，是在干等用户，等的事该用 watch。不占着，也不算没做成
      const onlyLooked =
        outcome.again &&
        !outcome.acted &&
        !outcome.took &&
        !outcome.lost &&
        outcome.notes.every((note) => note.ok)
      if (onlyLooked && waiting) return
      waiting = onlyLooked

      const settled: Awaited<ReturnType<SkyEye['settle']>> = outcome.acted
        ? await this.deps.eye.settle({ since: startedAt, signal })
        : { changed: true }
      // 眼睛关着就等不到变化，等也没用
      if (outcome.done && (settled.changed || settled.blind)) return
      stuck =
        !outcome.took &&
        !outcome.lost &&
        outcome.script === lastScript &&
        !(worked && settled.changed)
          ? stuck + 1
          : 0
      lastScript = outcome.script
      if (stuck >= MAX_STUCK) {
        const failed = outcome.notes.find((note) => !note.ok)
        this.deps.say(mt(failed ? 'sky.failed' : 'sky.stuck'))
        return
      }
      const idle =
        outcome.again && outcome.notes.every((note) => note.ok && note.line.startsWith('focus '))
      feedback = [
        report(outcome.notes),
        outcome.notes.some((note) => !note.ok)
          ? '没成的那一行后面的都没有执行。还要做的就从那一行改好接着写，别当成做完了。'
          : '',
        idle ? '画面已经是最新的，这一轮直接动手或者回答，不用再 focus、look。' : '',
        outcome.took ? '用户刚才自己动了鼠标，剩下的没有执行。按现在的画面重新判断。' : '',
        outcome.lost ? '话还没写完画面就变了，写到一半的那行没有执行。按现在的情况接着做。' : '',
        outcome.acted && !settled.changed && !settled.blind ? '动作之后画面没有变化。' : ''
      ]
        .filter(Boolean)
        .join('\n')
      this.deps.phase('thinking')
    }
    this.deps.say(mt('sky.tooLong'))
  }

  /** 模型的一次回答：边收边执行 */
  private async turn(
    run: Run,
    frame: SkyFrame | undefined
  ): Promise<{
    script: string
    notes: StepNote[]
    done: boolean
    again: boolean
    acted: boolean
    /** 有动作的结果要给模型看 */
    pending: boolean
    /** 动了界面（不算 godot 工具和交出去的活） */
    touched: boolean
    took: boolean
    /** 写到一半画面不许看了，没写完 */
    lost: boolean
  }> {
    const stream = new LineStream()
    const cut = new AbortController()
    const signal = AbortSignal.any([run.controller.signal, cut.signal])
    const notes: StepNote[] = []
    const script: string[] = []
    const progress: NonNullable<Run['progress']> = (run.progress = { script, notes })
    let done = false
    let again = false
    let acted = false
    let pending = false
    let touched = false
    let took = false
    let lost = false
    let broken = false
    let queue = Promise.resolve()

    const offTake = this.deps.takeover.onTake(() => {
      took = true
      broken = true
      cut.abort()
    })

    const enqueue = (parsed: ParsedLine): void => {
      // 没确认之前先把位置找好，确认那一刻直接动手。找不到等真正执行时再报
      const ready =
        parsed.ok && !run.confirmed ? this.prefind(parsed.line, frame, signal) : undefined
      queue = queue.then(async () => {
        if (broken || done) return
        await this.gate(run, signal)
        if (signal.aborted) return
        if (!parsed.ok) {
          script.push(parsed.raw)
          notes.push({ line: parsed.raw, result: `没有执行，写法不对：${parsed.error}`, ok: false })
          broken = true
          cut.abort()
          return
        }
        const { line } = parsed
        script.push(render(line))
        if (line.do === 'done') {
          done = true
          return
        }
        if (line.do === 'look') {
          again = true
          return
        }
        await ready
        if (signal.aborted) return
        if (acts(line)) {
          if (!acted) this.deps.takeover.start()
          acted = true
          touched ||= TOUCHES.has(line.do)
          this.deps.phase('acting')
          progress.doing = render(line)
        }
        const note = await this.step(run, line, frame, signal)
        progress.doing = undefined
        notes.push(note)
        pending ||= !settles(line)
        // 读回来的数据模型还没看到，得再来一轮
        if (line.do === 'godot') again = true
        if (!note.ok) {
          broken = true
          cut.abort()
        }
      })
      // 错误由下面的 await 接；这里先挂一个，免得在等模型时变成未处理的拒绝
      queue.catch(() => undefined)
    }

    try {
      try {
        const messages = [...this.history, ...onlyLastFrame(run.messages)]
        for await (const delta of this.deps.think({ messages, signal })) {
          if (signal.aborted) break
          for (const parsed of stream.push(delta)) enqueue(parsed)
        }
        if (!signal.aborted) for (const parsed of stream.end()) enqueue(parsed)
      } catch (error) {
        if (error instanceof ViewRevoked && !signal.aborted) {
          // 写完的行照做，写到一半的不做，带着新画面再想
          lost = true
          again = true
        } else if (!cut.signal.aborted) {
          // 自己掐断的流会抛，那不是模型出错
          await queue
          throw error
        }
      }
      await queue
    } catch (error) {
      if (!took || run.controller.signal.aborted) throw error
    } finally {
      offTake()
    }
    if (took) await this.handBack(run.controller.signal)
    return {
      script: script.join('\n'),
      notes,
      done: done && !broken,
      again,
      acted,
      pending,
      touched,
      took,
      lost
    }
  }

  /** 每一步之前：整句确认了、用户没在说话 */
  private async gate(run: Run, signal: AbortSignal): Promise<void> {
    await abortable(run.released, signal)
    while (this.speaking) await abortable(this.speaking.wait, signal)
    signal.throwIfAborted()
  }

  private handBack(signal: AbortSignal): Promise<void> {
    if (!this.deps.takeover.userActive) return Promise.resolve()
    let off = (): void => undefined
    const released = new Promise<void>((resolve) => {
      off = this.deps.takeover.onRelease(resolve)
    })
    return abortable(released, signal).finally(() => off())
  }

  private async prefind(
    line: SkyLine,
    frame: SkyFrame | undefined,
    signal: AbortSignal
  ): Promise<void> {
    if (!('target' in line) || line.target?.by !== 'name') return
    // 预备阶段不许展开、滚动 —— 那会动用户的界面
    await this.resolve(line.target, frame, signal, false, true).catch(() => undefined)
  }

  /** 执行一行。做不成不抛，回错因；只有停止才抛 */
  private async step(
    run: Run,
    line: SkyLine,
    frame: SkyFrame | undefined,
    signal: AbortSignal
  ): Promise<StepNote> {
    signal.throwIfAborted()
    const text = render(line)
    try {
      const since = this.now()
      const result = await this.perform(run, line, frame, signal)
      if (result.state === 'sent') {
        // Godot 的控件系统查不到，点没点中只能看画面。变了就接着做下一行，不用再问一次模型
        const { changed, blind } = await this.deps.eye.settle({
          since,
          timeoutMs: SENT_WAIT_MS,
          signal,
          ...(result.area ? { within: result.area } : {})
        })
        if (changed) return { line: text, result: '做了，画面有变化', ok: true }
        // 看不到不等于没做成：停在这里的话，眼睛一关就什么都做不下去
        return blind
          ? {
              line: text,
              result: '已经发出，看不到那个窗口的画面，不知道生效没有',
              ok: true,
              unseen: 'blind'
            }
          : { line: text, result: result.detail, ok: false, unseen: 'still' }
      }
      return { line: text, result: result.detail, ok: result.ok }
    } catch (error) {
      signal.throwIfAborted()
      return {
        line: text,
        result: error instanceof Error ? error.message : String(error),
        ok: false
      }
    } finally {
      // 倒数只管紧接着的那一个动作，不能留给后面的删除用
      if (acts(line) && line.do !== 'countdown') run.counted = false
      if (acts(line) && line.do !== 'focus') run.focused = undefined
    }
  }

  private async perform(
    run: Run,
    line: SkyLine,
    frame: SkyFrame | undefined,
    signal: AbortSignal
  ): Promise<SkyActResult> {
    const { deps } = this
    const find = async (target: LineTarget): Promise<SkyTarget> => {
      const found = await this.resolve(target, frame, signal, true, true)
      return found.covered ? this.uncover(found, signal) : found
    }
    // 点和输入发给窗口就行，不用先抢到前面来
    const reach = (target: LineTarget): Promise<SkyTarget> =>
      this.resolve(target, frame, signal, true)

    switch (line.do) {
      case 'say':
        deps.say(line.text)
        return ok('说了')
      case 'draw': {
        if (line.to && line.target.by === 'point') {
          const from = onScreen(line.target, need(frame))
          const to = onScreen(line.to, need(frame))
          const points =
            line.kind === 'arrow'
              ? arrow(from, to)
              : line.kind === 'circle'
                ? ellipse(around([from, to]))
                : undefined
          await deps.pen.draw({
            id: line.id ?? `ink-${++this.refCount}`,
            kind: points ? 'pen' : line.kind,
            rect: around(points ?? [from, to]),
            keep: line.keep,
            ...(points ? { points } : {}),
            ...(line.text ? { text: line.text } : {})
          })
          return ok('画好了')
        }
        const target = await find(line.target)
        // 找的工夫里喊了停，标记已经清掉，不能再画上去
        signal.throwIfAborted()
        // 画面上随手指的一个点没有东西可跟，跟了就会当成「不见了」马上擦掉
        const loose = line.target.by === 'point' && target.source === 'vision'
        await deps.pen.draw(
          {
            id: line.id ?? `ink-${++this.refCount}`,
            kind: line.kind,
            rect: target.rect,
            keep: line.keep,
            ...(line.text ? { text: line.text } : {}),
            ...(line.step ? { step: line.step } : {})
          },
          loose ? undefined : target
        )
        return ok(`已标出 ${describe(target)}`)
      }
      case 'pen': {
        const points = line.points.map((point) => onScreen(point, need(frame)))
        await deps.pen.draw({
          id: line.id ?? `ink-${++this.refCount}`,
          kind: 'pen',
          rect: around(points),
          points,
          keep: line.keep
        })
        return ok('画好了')
      }
      case 'erase':
        if (line.id) {
          if (!deps.pen.list().some((ink) => ink.id === line.id))
            return no(`没有叫「${line.id}」的标记，可能已经自动消失了`)
          deps.pen.erase(line.id)
        } else deps.pen.clear()
        return ok('擦掉了')
      case 'click': {
        const target = await this.approach(await reach(line.target), signal)
        return deps.hands.click(target, { button: line.button, count: line.count }, signal)
      }
      case 'type': {
        const target = line.target && (await this.approach(await reach(line.target), signal))
        return deps.hands.type(line.text, target, signal)
      }
      case 'press':
        return deps.hands.press(line.chord, run.focused ?? (await this.front(signal)), signal)
      case 'scroll':
        return deps.hands.scroll(run.focused ?? (await this.front(signal)), line, signal)
      case 'drag': {
        const from = await reach(line.from)
        const to = await reach(line.to)
        return deps.hands.drag(await this.approach(from, signal), to, signal)
      }
      case 'focus': {
        const wanted = line.app.toLowerCase()
        const matches = listed(await deps.finder.windows(signal)).filter((window) =>
          `${window.app}\n${window.title}`.toLowerCase().includes(wanted)
        )
        signal.throwIfAborted()
        // 程序名对上的优先：标题里带「Godot」的可能是网页
        const named = matches.filter((window) => window.app.toLowerCase().includes(wanted))
        const pool = named.length ? named : matches
        // 编辑器跑起来的游戏和编辑器是同一个程序，要的是编辑器
        const window =
          (GODOT_APP.test(wanted) &&
            pool.find((item) => GODOT_APP.test(item.app) && EDITOR_TITLE.test(item.title))) ||
          pool[0]
        if (!window) return no(`没有找到「${line.app}」的窗口`)
        const result = await deps.hands.focus(window, signal)
        if (result.ok) run.focused = window
        return result
      }
      case 'godot': {
        const risk = deps.tools.risk(line.tool, line.args)
        if (!risk) return no(`没有 ${line.tool} 这个工具，要用列表里的，或者用 task 交出去`)
        if (risk === 'destructive' && !(await this.count(run, line.tool, signal)))
          throw new Stopped()
        signal.throwIfAborted()
        return deps.tools.run(line.tool, line.args, signal)
      }
      case 'countdown': {
        const allowed = await deps.countdown(line.text, signal)
        signal.throwIfAborted()
        if (!allowed) throw this.cancelled(run)
        await this.gate(run, signal)
        run.counted = true
        return ok('用户没有叫停，可以做')
      }
      case 'task':
        return deps.dispatch({ name: line.name, text: line.text }, signal)
      case 'remember':
        await deps.remember(line.text)
        return ok('记住了')
      case 'teach':
      case 'watch':
      case 'unwatch':
      case 'routine': {
        const target = line.do === 'teach' && line.target ? await find(line.target) : undefined
        return deps.skill(line, target, signal)
      }
      case 'look':
      case 'done':
        return ok('')
    }
  }

  private async count(run: Run, what: string, signal: AbortSignal): Promise<boolean> {
    if (run.counted) return true
    const allowed = await this.deps.countdown(what, signal)
    signal.throwIfAborted()
    if (!allowed) {
      this.cancelled(run)
      return false
    }
    await this.gate(run, signal)
    return true
  }

  /** 倒数时被叫停：整件事停，不是只跳过这一步 */
  private cancelled(run: Run): Stopped {
    const reason = new Stopped()
    run.cancelled = true
    run.controller.abort(reason)
    return reason
  }

  /** 小光标先飞过去让用户看到，动手前再核对一次位置 */
  private async approach(target: SkyTarget, signal: AbortSignal): Promise<SkyTarget> {
    if (!target.covered) await this.deps.pen.fly(target.rect, target.name)
    signal.throwIfAborted()
    if (target.source === 'vision') return target
    const now = await this.deps.finder.track(target, signal)
    signal.throwIfAborted()
    if (!now) throw new Error(`「${target.name}」刚刚不见了，没有点`)
    return now
  }

  private async front(signal: AbortSignal): Promise<SkyWindow | undefined> {
    const windows = await this.deps.finder.windows(signal)
    signal.throwIfAborted()
    return front(windows)[0]
  }

  // ── 认目标 ──

  private async resolve(
    target: LineTarget,
    frame: SkyFrame | undefined,
    signal: AbortSignal,
    reveal: boolean,
    /** 只是画圈、预找：名字没完全对上也行。要动手的不行 */
    loose = false
  ): Promise<SkyTarget> {
    if (target.by === 'ref') {
      const known = this.refs.get(target.ref)
      if (!known) throw new Error(`没有 #${target.ref} 这个编号，重新看一眼`)
      return known
    }
    if (target.by === 'point') {
      const point = onScreen(target, need(frame))
      const hit = await this.deps.finder.at(point, signal)
      // 整块画布、整个窗口也算「命中」，那不是他指的那一小块
      if (hit && hit.rect.width * hit.rect.height < 400 * 200) return hit
      const half = POINT_SIZE / 2
      return {
        id: `point-${++this.refCount}`,
        source: 'vision',
        name: hit?.name ?? '',
        role: hit?.role ?? 'point',
        rect: { x: point.x - half, y: point.y - half, width: POINT_SIZE, height: POINT_SIZE },
        ...(hit?.source === 'ue' ? { editor: true } : {}),
        ...(hit?.pid ? { pid: hit.pid } : {}),
        ...(hit?.windowId ? { windowId: hit.windowId } : {})
      }
    }
    const { finder } = this.deps
    const { name, within: place } = target
    let near: string[] = []
    const query = { name, reveal, near: (paths: string[]) => void (near = paths) }
    let found = await finder.find({ ...query, ...(place ? { within: place } : {}) }, signal)
    // 模型常把面板名写成自己的说法，对不上就只按名字找；有好几个时照样会让它挑
    if (!found.length && place) found = await finder.find(query, signal)
    if (found.length === 0) {
      const asleep = (await finder.windows(signal)).find(
        (window) => window.minimized && GODOT_APP.test(window.app)
      )
      const hint = asleep ? `。「${asleep.title}」最小化了，要找的在它里面就先 focus 它` : ''
      // 听岔了字、界面译法不同都会对不上，把最像的给它自己认
      const alike = near.length ? `。名字最像的：${near.slice(0, 5).join('；')}` : ''
      throw new Error(`界面上没有找到「${target.name}」${alike}${hint}`)
    }
    const same = found.filter((item) => !item.partial)
    found = outermost(same.length ? same : found)
    if (found.length === 1 && (loose || !found[0].partial)) return found[0]
    const pointed = found.filter((item) => contains(item.rect, this.run?.pointer))
    if (pointed.length === 1) return pointed[0]
    const options = found
      .slice(0, 6)
      .map((item) => `${this.ref(item)} ${describe(item)}${frame ? ` ${spot(item, frame)}` : ''}`)
    // 说「保存」，界面上只有「保存全部」：点错了收不回来，先让模型看清楚再点
    if (!same.length) {
      throw new Error(
        `没有正好叫「${target.name}」的，名字里带它的有：${options.join('；')}。` +
          '确定要的就是其中一个才用编号，都不是就告诉用户'
      )
    }
    throw new Error(
      `「${target.name}」有 ${found.length} 个，用编号指明是哪个：${options.join('；')}`
    )
  }

  /** 要圈的在编辑器里，编辑器被别的窗口挡着：切到前面，位置再核对一遍 */
  private async uncover(target: SkyTarget, signal: AbortSignal): Promise<SkyTarget> {
    const { finder, hands } = this.deps
    const window = (await finder.windows(signal)).find((item) => item.windowId === target.windowId)
    if (!window) throw new Error(`「${target.name}」所在的窗口不见了`)
    signal.throwIfAborted()
    const { ok: shown, detail } = await hands.focus(window, signal)
    if (!shown) throw new Error(`「${target.name}」被别的窗口挡着。${detail}`)
    const now = await finder.track(target, signal)
    if (!now || now.covered) throw new Error(`「${target.name}」刚刚不见了`)
    return now
  }

  private ref(target: SkyTarget): string {
    for (const [key, known] of this.refs) {
      if (known.source === target.source && known.id === target.id) {
        this.refs.set(key, target)
        return `#${key}`
      }
    }
    const key = `u${++this.refCount}`
    this.refs.set(key, target)
    // 编号只为「这几轮」服务，留太多只会让模型拿旧的来用
    if (this.refs.size > 60) this.refs.delete(this.refs.keys().next().value!)
    return `#${key}`
  }

  /** 现场信息。每一样都可能拿不到，拿不到就不写，不让它拖住整轮 */
  private async scene(
    run: Run,
    signal: AbortSignal
  ): Promise<{ text: string; frame: SkyFrame | undefined }> {
    const [windows, pointed, focus] = await Promise.all([
      this.deps.finder.windows(signal).catch(() => []),
      within(this.pointedBy(run.pointer), POINTED_MS),
      this.deps.focus(signal).catch(() => '')
    ])
    signal.throwIfAborted()
    const shown = listed(windows).slice(0, 8)
    const text = [
      '【现场】',
      pointed ? `鼠标指着：${this.ref(pointed)} ${describe(pointed)}` : '',
      focus ? `Godot：${focus}` : '',
      this.deps.eye.running
        ? ''
        : '画面：用户关了看屏幕，你看不到界面。动手之后不知道生效没有，要照实告诉他。',
      shown.length
        ? `窗口（从前到后）：${shown
            .map(
              (window) =>
                `${clip(window.title || window.app, 60)}${window.minimized ? '（最小化）' : ''}`
            )
            .join('；')}`
        : ''
    ]
      .filter(Boolean)
      .join('\n')
    return { text, frame: this.deps.eye.latest() }
  }

  /** 某个点上是什么。同一个点不认两遍 */
  private pointedBy(point: Point): Promise<SkyTarget | undefined> {
    const known = this.pointed
    if (known && known.point.x === point.x && known.point.y === point.y) return known.target
    return (this.pointed = this.identify(point)).target
  }

  private identify(point: Point): { point: Point; target: Promise<SkyTarget | undefined> } {
    return { point, target: this.deps.finder.at(point).catch(() => undefined) }
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now()
  }
}

type Point = { x: number; y: number }

/** 到点还没有就不等了 */
function within<T>(work: Promise<T>, ms: number): Promise<T | undefined> {
  let timer: ReturnType<typeof setTimeout>
  const late = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => resolve(undefined), ms)
  })
  return Promise.race([work, late]).finally(() => clearTimeout(timer))
}

const ok = (detail: string): SkyActResult => ({ ok: true, detail })
const no = (detail: string): SkyActResult => ({ ok: false, detail })

function need(frame: SkyFrame | undefined): SkyFrame {
  if (!frame) throw new Error('现在没有画面，不能用 @x,y，请写界面上的文字')
  return frame
}

function onScreen(point: { x: number; y: number }, frame: SkyFrame): { x: number; y: number } {
  return {
    x: Math.round(frame.bounds.x + (point.x / 1000) * frame.bounds.width),
    y: Math.round(frame.bounds.y + (point.y / 1000) * frame.bounds.height)
  }
}

function around(points: { x: number; y: number }[]): SkyRect {
  const xs = points.map((point) => point.x)
  const ys = points.map((point) => point.y)
  const [x, y] = [Math.min(...xs), Math.min(...ys)]
  return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y }
}

/** 正好贴着四边的圆。标记用的圈会往外扩一圈去包住目标，自己画图时不要那样 */
function ellipse({ x, y, width, height }: SkyRect): Point[] {
  return Array.from({ length: 33 }, (_, index) => {
    const turn = (index / 32) * Math.PI * 2
    return {
      x: Math.round(x + (width / 2) * (1 + Math.cos(turn))),
      y: Math.round(y + (height / 2) * (1 + Math.sin(turn)))
    }
  })
}

/** 从起点到终点的直箭头。手绘线会把拐角磨圆，拐弯的点写两遍才是尖的 */
function arrow(from: Point, to: Point): Point[] {
  const back = Math.atan2(from.y - to.y, from.x - to.x)
  const size = Math.min(24, Math.hypot(from.x - to.x, from.y - to.y) / 2)
  const [left, right] = [0.5, -0.5].map((turn) => ({
    x: Math.round(to.x + Math.cos(back + turn) * size),
    y: Math.round(to.y + Math.sin(back + turn) * size)
  }))
  return [from, to, to, left, left, to, to, right]
}

function contains(rect: SkyRect, point: { x: number; y: number } | undefined): boolean {
  return (
    !!point &&
    point.x >= rect.x &&
    point.y >= rect.y &&
    point.x < rect.x + rect.width &&
    point.y < rect.y + rect.height
  )
}

const clip = (text: string, max: number): string => {
  const line = text.replace(/\s+/g, ' ').trim()
  return line.length > max ? `${line.slice(0, max)}…` : line
}

/** 图标格子和它下面的字同名，是同一个东西，留外面那个 */
const outermost = (found: SkyTarget[]): SkyTarget[] =>
  found.filter(
    (item, at) =>
      !found.some(
        (other, index) =>
          other !== item &&
          contains(other.rect, item.rect) &&
          contains(other.rect, {
            x: item.rect.x + item.rect.width - 1,
            y: item.rect.y + item.rect.height - 1
          }) &&
          (index < at || !contains(item.rect, other.rect))
      )
  )

/** 在画面的哪儿，写法和 `@x,y` 一样 */
function spot({ rect }: SkyTarget, { bounds }: SkyFrame): string {
  const x = ((rect.x + rect.width / 2 - bounds.x) / bounds.width) * 1000
  const y = ((rect.y + rect.height / 2 - bounds.y) / bounds.height) * 1000
  return `@${Math.round(x)},${Math.round(y)}`
}

function describe(target: SkyTarget): string {
  // 网页、聊天窗口会把一整段正文报成控件名，原样塞给模型会把别的都淹没
  const path = (target.path ?? '')
    .split(' > ')
    .slice(-4)
    .map((part) => clip(part, 30))
  const where = path.length > 1 ? `（${path.join(' > ')}）` : ''
  const value = target.value ? ` = ${clip(target.value, 80)}` : ''
  return `${clip(target.name || target.role, 60)}${where}${value}`
}

function report(notes: StepNote[]): string {
  if (!notes.length) return ''
  return [
    '【上一轮的结果】',
    ...notes.map(
      (note) =>
        `${note.unseen === 'blind' ? '不确定' : note.ok ? '成' : '没成'}｜${note.line}｜${note.result}`
    )
  ].join('\n')
}

/** 短指令没办成时对用户说哪一句。步骤结果是写给模型看的，不能念出来 */
function complaint(line: SkyLine, note: StepNote): string {
  if (note.unseen) return 'sky.noChange'
  return line.do === 'focus' ? 'sky.noGodot' : 'sky.notDone'
}

/** 只给最后一张画面：旧画面会让模型去点已经不在的东西，也白花钱 */
function onlyLastFrame(messages: BrainMessage[]): BrainMessage[] {
  const last = messages.length - 1
  return messages.map((message, index) =>
    index === last ? message : { role: message.role, text: message.text }
  )
}

/** 还原成一行，写进结果和历史。只求模型认得出是哪一步 */
function render(line: SkyLine): string {
  const name = (target: LineTarget): string =>
    target.by === 'name'
      ? `${JSON.stringify(target.name)}${target.within ? ` in ${JSON.stringify(target.within)}` : ''}`
      : target.by === 'ref'
        ? `#${target.ref}`
        : `@${target.x},${target.y}`
  switch (line.do) {
    case 'task':
      return `task ${JSON.stringify(line.name)} ${JSON.stringify(line.text)}`
    case 'say':
    case 'countdown':
    case 'remember':
      return `${line.do} ${JSON.stringify(line.text)}`
    case 'draw':
      return [
        line.kind,
        line.step,
        name(line.target),
        line.to && `@${line.to.x},${line.to.y}`,
        line.text && JSON.stringify(line.text),
        line.id && `id=${JSON.stringify(line.id)}`,
        line.keep && 'keep'
      ]
        .filter(Boolean)
        .join(' ')
    case 'click':
      return `${line.button === 'right' ? 'rclick' : line.count === 2 ? 'dclick' : 'click'} ${name(line.target)}`
    case 'type':
      return `type ${JSON.stringify(line.text)}${line.target ? ` into ${name(line.target)}` : ''}`
    case 'press':
      return `press ${line.chord}`
    case 'scroll':
      return `scroll ${line.direction} ${line.pages}`
    case 'drag':
      return `drag ${name(line.from)} to ${name(line.to)}`
    case 'focus':
      return `focus ${JSON.stringify(line.app)}`
    case 'godot':
      return `godot ${line.tool} ${JSON.stringify(line.args)}`
    case 'teach':
      return `teach ${JSON.stringify(line.text)}${line.target ? ` at ${name(line.target)}` : ''} until ${JSON.stringify(line.until)}`
    case 'watch':
      return `watch ${JSON.stringify(line.condition)} then ${JSON.stringify(line.then)}`
    case 'unwatch':
      return line.condition ? `unwatch ${JSON.stringify(line.condition)}` : 'unwatch'
    case 'routine':
      return `routine ${line.action} ${JSON.stringify(line.name)}${line.note ? ` ${JSON.stringify(line.note)}` : ''}`
    case 'erase':
      return `erase${line.id ? ` ${JSON.stringify(line.id)}` : ''}`
    case 'pen':
      return [
        'pen',
        ...line.points.map((point) => `@${point.x},${point.y}`),
        line.id && `id=${JSON.stringify(line.id)}`,
        line.keep && 'keep'
      ]
        .filter(Boolean)
        .join(' ')
    default:
      return line.do
  }
}

function abortable<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  signal.throwIfAborted()
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => reject(signal.reason)
    signal.addEventListener('abort', onAbort, { once: true })
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort))
  })
}
