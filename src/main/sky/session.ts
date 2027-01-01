import type { SkyEvent, SkyFrame, SkyPhase, SkyRect } from '../../shared/sky'
import type { CascadeListener } from '../ai/realtime/cascadeRealtime'
import type { ModelBinding } from '../ai/types'
import { SkyBrain, type BrainMessage } from './brain'
import type { SkyActResult, SkyEye, SkyFinder, SkyHands, SkyPen, SkyTakeover } from './contracts'
import { instant } from './instant'
import { LineStream } from './lines'
import { skyPrompt } from './prompt'
import { SkyRoutines } from './routines'
import type { SkyStore } from './store'
import type { SkyMind } from './think'
import type { SkyTools } from './tools'
import { SkyWatcher, type Verdict } from './watcher'

/**
 * 一次打开的 Sky：把眼、手、笔、快脑、教学、盯着、记忆接成一个。
 *
 * 不碰 Electron，窗口和语音由 `index.ts` 接进来。
 */

export interface SkyParts {
  eye: SkyEye
  finder: SkyFinder
  pen: SkyPen
  hands: SkyHands
  takeover: SkyTakeover
  mind: SkyMind
  tools: Pick<SkyTools, 'load' | 'usage' | 'target' | 'risk' | 'run' | 'focus' | 'call'>
  store: SkyStore
}

export interface SkyPorts {
  armStop: (on: boolean) => void
  send: (event: SkyEvent) => void
  /** 念出来，字幕跟着念的走。没在通话回 false */
  speak: (text: string) => boolean
  hush: () => void
  /** 交出去的活还有几件在跑 */
  running: () => number
  /** 喇叭里还在念 */
  speaking: () => boolean
  pointer: () => { x: number; y: number }
}

const COUNTDOWN_S = 3

const DISPATCH_MS = 15_000

const CHECK_SYSTEM =
  '你在看用户的屏幕，判断一个条件现在成立没有。只回一个词：yes、no 或 unsure。\n' +
  '画面和现场信息看不出来、但有工具能查到时，先只写一行「godot 工具名 {参数}」，结果会给你，再回那个词。' +
  '参数里写物体的名字，不写 selection，用户随时会选别的。不要解释。'

const SUMMARY_SYSTEM =
  '用户刚在Godot 编辑器里做了一遍操作给你看。把它写成以后能照着做的步骤，一行一步，不超过 12 步。\n' +
  '写「对什么做什么、改成多少」，不写坐标和鼠标动作。凡是换个对象就会变的地方，用【】括起来，例如【选中的物体】。\n' +
  '以改动记录为准，画面用来看懂意图。没看到的不要编。只写步骤。'

/** 告诉模型的流程名最多这么多个，只留最近学的 */
const MAX_ROUTINES = 40

/** 数据没变就沿用上次的判断，最多这么久。读的那项万一不相干，过一阵还会重新看画面 */
const SAME_DATA_MS = 45_000

/**
 * 盯着的时候能反复用的工具：读一下就回，不起进程。
 *
 * 风险等级不够用：`godot_check`、`godot_run` 不改项目，也算 safe，可每次都要导入、
 * 试跑一遍游戏，几秒问一次就是一直在后台跑游戏。新加的工具默认不在这里。
 */
const WATCH_READS: ReadonlySet<string> = new Set([
  'editor_scene_tree',
  'find_local_files',
  'grep_local_files',
  'read_local_file'
])

interface Read {
  tool: string
  args: Record<string, unknown>
  /** 模型当时写的那一行 */
  answer: string
  detail: string
  /** 模型什么时候判断的 */
  at: number
  /** 没有就是读了也看不出来 */
  verdict?: Verdict
}

export class SkySession {
  readonly brain: SkyBrain
  private readonly watcher: SkyWatcher
  private readonly routines: SkyRoutines
  private phase: SkyPhase = 'idle'
  private readonly closing = new AbortController()
  private memory = ''
  private learned: string[] = []
  /** 每个条件靠读哪份数据判断。读对过就一直用它，数据没变也不用再问模型 */
  private readonly reads = new Map<string, Read>()
  private dispatches = new Map<number, (result: SkyActResult) => void>()
  private dispatchCount = 0

  constructor(
    private readonly parts: SkyParts,
    private readonly ports: SkyPorts
  ) {
    const { eye, finder, pen, hands, takeover, mind, tools, store } = parts
    const project = (): string | undefined => tools.target()?.projectPath
    this.watcher = new SkyWatcher({
      pen,
      latest: () => eye.latest(),
      check: (condition, signal) => this.check(condition, signal),
      notice: (text, wanted) => this.brain.notice(text, wanted),
      say: (text) => this.say(text)
    })
    this.routines = new SkyRoutines({
      store,
      project,
      onRecordingChange: () => ports.armStop(this.needsEscape),
      edits: async () => userEdits(await tools.call<UserEdits>('ui.edits', { limit: 200 })),
      latest: () => eye.latest(),
      summarize: (input, signal) => this.summarize(input, signal)
    })
    this.brain = new SkyBrain({
      eye,
      finder,
      pen,
      hands,
      takeover,
      think: (request) => mind.think(request),
      seesImages: () => mind.seesImages,
      pointer: ports.pointer,
      focus: () => tools.focus(),
      tools: {
        risk: (name, args) => tools.risk(name, args),
        run: (name, args, signal) => tools.run(name, args, signal)
      },
      say: (text) => this.say(text),
      dispatch: (task, signal) => this.dispatch(task, signal),
      stopTasks: () => ports.send({ type: 'stop-tasks' }),
      countdown: (text, signal) => this.countdown(text, signal),
      remember: async (text) => {
        await store.remember(text, project())
        await this.refreshMemory()
      },
      skill: (line, target, signal) => {
        if (line.do === 'teach') return this.watcher.teach(line.text, line.until, target)
        if (line.do === 'watch') {
          return Promise.resolve(this.watcher.watch(line.condition, line.then))
        }
        if (line.do === 'unwatch') return Promise.resolve(this.watcher.unwatch(line.condition))
        switch (line.action) {
          case 'record':
            return this.routines.record(line.name, signal)
          case 'stop':
            return this.routines.stop(line.name, signal).finally(() => this.refreshMemory())
          case 'run':
            return this.routines.run(line.name, line.note)
          case 'forget':
            return this.routines.forget(line.name).finally(() => this.refreshMemory())
        }
      },
      phase: (phase: SkyPhase) => {
        this.phase = phase
        ports.armStop(this.needsEscape)
        ports.send({ type: 'phase', phase })
      }
    })
  }

  /** 模型说完「开始演示」就回到空闲，画面采集此时还没有结束；最后那句也还在念。 */
  get needsEscape(): boolean {
    return (
      !this.closing.signal.aborted &&
      (this.phase === 'thinking' ||
        this.phase === 'acting' ||
        this.ports.speaking() ||
        this.routines.recordingName !== undefined)
    )
  }

  /** 开始念、念完了 */
  voiceChanged(): void {
    this.ports.armStop(this.needsEscape)
  }

  /** 给模型的系统提示词。工程连上、记忆变了才会变 */
  system(): string {
    return skyPrompt({
      tools: this.parts.tools.usage(),
      memory: this.memory,
      routines: this.learned,
      seesImages: this.parts.mind.seesImages
    })
  }

  async open(options: {
    model?: ModelBinding
    /** 用户在设置里指定的，指定了就不测速 */
    lookModel?: ModelBinding
    disabledTools: readonly string[]
  }): Promise<void> {
    await Promise.all([
      this.parts.tools.load(options.disabledTools),
      this.refreshMemory().catch((error: unknown) => {
        // 记忆文件读坏了不挡着用 Sky，但要让他知道
        this.say(error instanceof Error ? error.message : String(error))
      })
    ])
    const { eye } = this.parts
    // 首帧要两三秒，不让浮条等它。没画面时照样能凭 Godot 数据做事
    this.closing.signal.throwIfAborted()
    const watching = eye.start()
    await this.parts.mind.open(options.model, this.closing.signal, options.lookModel)
    void watching
      .then(() => this.ports.send({ type: 'phase', phase: 'idle' }))
      .catch((error: unknown) => this.say(error instanceof Error ? error.message : String(error)))
  }

  close(): void {
    if (this.closing.signal.aborted) return
    this.closing.abort()
    this.watcher.clear()
    this.routines.cancel()
    this.brain.close()
    this.parts.eye.stop()
    this.parts.pen.clear()
    for (const settle of this.dispatches.values()) settle({ ok: false, detail: 'Sky 已经关闭' })
  }

  /** 语音那边听到的都送到这里 */
  readonly listener: CascadeListener = {
    started: () => this.brain.speechStarted(),
    ignored: () => this.brain.speechIgnored(),
    partial: (text) => this.brain.hearPartial(text),
    final: (text) => this.hear(text),
    urgent: (text) => instant(text)?.kind === 'stop',
    busy: () => this.brain.busy || this.ports.running() > 0
  }

  /** 说的、打的都从这里进 */
  hear(text: string): void {
    if (instant(text)?.kind === 'stop') return this.stop()
    // 教到一半他说了别的，等他说完再决定还教不教：模型要接着教会重新 teach
    this.watcher.endLesson()
    void this.brain.hear(text)
  }

  /** 字幕找空地方用：眼前的画面，和不能压着的标记 */
  get view(): { frame: SkyFrame | undefined; marks: SkyRect[] } {
    return {
      frame: this.parts.eye.latest(),
      marks: this.parts.pen.list().map((ink) => ink.rect)
    }
  }

  get looking(): boolean {
    return this.parts.eye.running
  }

  /** 眼睛的开关。关掉之后只凭 Godot 数据和控件文字做事 */
  async look(on: boolean): Promise<void> {
    if (on && !this.closing.signal.aborted) await this.parts.eye.start()
    else this.parts.eye.stop()
  }

  /**
   * 按了停、按了 Esc：手上的、说着的、交出去的、教着的都停。盯着的留着；
   * 本来就没在忙、也没在说话还按停，那要停的就是盯着的。
   */
  stop(): void {
    const busy =
      this.brain.busy || this.watcher.lesson || this.ports.running() || this.ports.speaking()
    if (!busy) this.watcher.clear()
    this.watcher.endLesson()
    this.routines.cancel()
    this.brain.stop()
    this.ports.hush()
    this.ports.send({ type: 'stop-tasks' })
  }

  /** 后台的活有了进展或结果 */
  report(speech: string, context: string): void {
    this.brain.note(context)
    this.say(speech)
  }

  dispatched(id: number, result: SkyActResult): void {
    this.dispatches.get(id)?.(result)
  }

  async refreshMemory(): Promise<void> {
    const { store, tools } = this.parts
    this.memory = await store.memoryFor(tools.target()?.projectPath)
    this.learned = (await this.routines.available())
      .slice(-MAX_ROUTINES)
      .map((item) => `「${item.name}」`)
  }

  private say(text: string): void {
    if (!this.ports.speak(text)) this.ports.send({ type: 'say', text })
  }

  private dispatch(
    task: { name: string; text: string },
    signal: AbortSignal
  ): Promise<SkyActResult> {
    const id = ++this.dispatchCount
    return new Promise((resolve) => {
      const settle = (result: SkyActResult): void => {
        clearTimeout(timer)
        signal.removeEventListener('abort', onAbort)
        this.dispatches.delete(id)
        resolve(result)
      }
      const onAbort = (): void => settle({ ok: false, detail: '用户叫停了' })
      const timer = setTimeout(
        () => settle({ ok: false, detail: '没有交出去，盒子主窗口没有回应' }),
        DISPATCH_MS
      )
      signal.addEventListener('abort', onAbort, { once: true })
      this.dispatches.set(id, settle)
      this.ports.send({ type: 'dispatch', id, ...task })
    })
  }

  private async countdown(text: string, signal: AbortSignal): Promise<boolean> {
    try {
      for (let left = COUNTDOWN_S; left > 0; left--) {
        this.ports.send({ type: 'countdown', text, left })
        await pause(1_000, signal)
      }
      return !signal.aborted
    } finally {
      this.ports.send({ type: 'countdown', text: '', left: 0 })
    }
  }

  private async check(condition: string, signal: AbortSignal): Promise<Verdict> {
    const { mind, tools, eye } = this.parts
    const known = this.reads.get(condition)
    if (known?.verdict && Date.now() - known.at < SAME_DATA_MS) {
      const { ok, detail } = await tools.run(known.tool, known.args, signal)
      if (ok && detail === known.detail) return known.verdict
    }
    const readable = (name: string, args: unknown): boolean =>
      WATCH_READS.has(name) && tools.risk(name, args) === 'safe'
    const list = tools
      .usage()
      .filter((tool) => readable(tool.name, {}))
      .map((tool) => `${tool.name} ${tool.usage}`)
    const frame = mind.seesImages ? eye.latest() : undefined
    const messages: BrainMessage[] = [
      {
        role: 'user',
        text: [
          `条件：${condition}`,
          `Godot：${await tools.focus().catch(() => '')}`,
          list.length ? `【godot 工具】\n${list.join('\n')}` : '',
          known?.verdict ? `上次靠这一行判断出来的，还用它：${known.answer}` : '',
          known && !known.verdict ? `上次读这个看不出来，换一个：${known.answer}` : ''
        ].join('\n'),
        ...(frame ? { frame } : {})
      }
    ]
    let read: Read | undefined
    let answer = await mind.ask(CHECK_SYSTEM, messages, signal)
    const stream = new LineStream()
    const [first] = [...stream.push(answer), ...stream.end()]
    const line = first?.ok ? first.line : undefined
    if (line?.do === 'godot' && readable(line.tool, line.args)) {
      const result = await tools.run(line.tool, line.args, signal)
      read = { tool: line.tool, args: line.args, answer, detail: result.detail, at: Date.now() }
      messages.push(
        { role: 'assistant', text: answer },
        { role: 'user', text: `结果：${result.detail}\n现在回 yes、no 或 unsure。` }
      )
      answer = await mind.ask(CHECK_SYSTEM, messages, signal)
    }
    const word = /\b(yes|no|unsure)\b/i.exec(answer)?.[1].toLowerCase()
    const verdict = (word as Verdict | undefined) ?? 'unsure'
    if (read) this.reads.set(condition, verdict === 'unsure' ? read : { ...read, verdict })
    return verdict
  }

  private summarize(
    input: { name: string; edits: string[]; frames: SkyFrame[] },
    signal: AbortSignal
  ): Promise<string> {
    const { mind } = this.parts
    const edits = input.edits.map((edit) => `- ${edit.slice(edit.indexOf('|') + 1)}`)
    return mind.ask(
      SUMMARY_SYSTEM,
      [
        ...(mind.seesImages
          ? input.frames.map(
              (frame, index): BrainMessage => ({ role: 'user', text: `画面 ${index + 1}`, frame })
            )
          : []),
        {
          role: 'user',
          text: `名字：${input.name}\n改动记录：\n${edits.join('\n') || '（没有）'}`
        }
      ],
      signal
    )
  }
}

export interface UserEdits {
  entries?: {
    id?: string
    title?: string
    objects?: { name?: string; class?: string }[]
    properties?: unknown[]
  }[]
}

/** 每条前面带事务编号，前后两次才对得上；「|」后面才是给人看的 */
export function userEdits(result: UserEdits | undefined): string[] {
  return (result?.entries ?? []).map((entry) => {
    const objects = (entry.objects ?? []).map((item) => `${item.name}（${item.class}）`).join('、')
    const values = (entry.properties ?? [])
      .map((item) => (typeof item === 'string' ? item : JSON.stringify(item)))
      .join('，')
    return `${entry.id}|${[entry.title, objects, values].filter(Boolean).join('：')}`
  })
}

function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve()
    const done = (): void => {
      clearTimeout(timer)
      signal.removeEventListener('abort', done)
      resolve()
    }
    const timer = setTimeout(done, ms)
    signal.addEventListener('abort', done, { once: true })
  })
}
