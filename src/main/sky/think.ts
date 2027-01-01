import { mt } from '../i18n'
import { randomUUID } from 'node:crypto'
import type { Api, Message, Model, ThinkingLevel } from '@earendil-works/pi-ai'
import { bindingSeesImages } from '../../shared/aiProvider'
import type { SkyFrame } from '../../shared/sky'
import { thinkingOffFields } from '../agent-v3/core/piModel'
import { assistantMessage, resolveModel } from '../ai/piCompletion'
import { readSettings } from '../ai/store'
import type { AiProviderSettings, ModelBinding } from '../ai/types'
import { findCatalogModelById } from '../ai/catalog'
import type { BrainMessage } from './brain'
import { LineStream } from './lines'
import { framePermission } from './eye'

/**
 * 快脑用哪个模型、怎么调。
 *
 * 测速请求只包含固定样例，实际画面和项目上下文只交给选中的模型。
 */

const FIRST_TEXT_MS = 12_000
/** 没有别的模型可换时多等一会儿：线路堵的时候，二十秒才出字的也有 */
const PATIENT_MS = 25_000
/** 平时三秒左右就出字。到这时还没动静，多半是这一次堵住了，同一个模型再问一遍 */
const AGAIN_MS = 6_000
const PROBE_MS = 12_000
/** 除了用户指定给各个用途的，再拿几个标价最低的一起测。便宜的多半就是为了快才做的 */
const CHEAPEST = 8
/** 测过的结果用一天。线路快慢会变，但犯不着每次打开都测 */
const KEEP_MS = 24 * 60 * 60 * 1000
const MAX_SWITCHES = 2

export interface Mind {
  binding: ModelBinding
  seesImages: boolean
}

/** 上次测出来最快的那个 */
export interface MindCache {
  load(): Promise<(ModelBinding & { at: number }) | undefined>
  save(binding: ModelBinding): Promise<void>
}

const keyOf = (binding: ModelBinding): string => `${binding.providerId}\n${binding.modelId}`

/** 能当快脑的模型，对话里选的那个排最前。有能看图的就只留能看图的 */
export function candidates(
  settings: AiProviderSettings,
  preferred?: ModelBinding,
  price: (modelId: string) => number | undefined = (id) => findCatalogModelById(id)?.cost?.output
): Mind[] {
  const { roles } = settings
  const chats = settings.providers.filter((provider) => provider.kind === 'chat')
  const chosen = [preferred, roles.chat, roles.vision, roles.agent, roles.summary]
    .filter((binding) => binding !== undefined && binding !== null)
    .filter((binding) => chats.some((provider) => provider.id === binding.providerId))
  const cheap = chats
    .flatMap((provider) =>
      provider.models
        .filter((model) => model.supportsVision)
        .map((model) => ({
          binding: { providerId: provider.id, modelId: model.id },
          price: price(model.id) ?? Infinity
        }))
    )
    .filter((item) => item.price < Infinity)
    .sort((a, b) => a.price - b.price)
    .slice(0, CHEAPEST)
    .map((item) => item.binding)

  const seen = new Set<string>()
  const minds = [...chosen, ...cheap].flatMap(({ providerId, modelId }): Mind[] => {
    const binding = { providerId, modelId }
    if (seen.has(keyOf(binding))) return []
    seen.add(keyOf(binding))
    const isVision = roles.vision ? keyOf(roles.vision) === keyOf(binding) : false
    return [{ binding, seesImages: isVision || bindingSeesImages(settings, binding) }]
  })
  const seeing = minds.filter((mind) => mind.seesImages)
  return seeing.length ? seeing : minds
}

export class SkyMind {
  private readonly sessionId = randomUUID()
  private minds: Mind[] = []
  private mind: Mind | undefined
  private racing: Promise<void> | undefined
  private settings: AiProviderSettings | undefined
  private signal = new AbortController().signal

  constructor(
    private readonly system: () => string,
    private readonly cache?: MindCache
  ) {}

  get seesImages(): boolean {
    return (this.mind ?? this.minds[0])?.seesImages ?? false
  }

  /** 一个对话模型都没有就抛。测速在后台做，不挡着打开 */
  async open(
    preferred: ModelBinding | undefined,
    signal: AbortSignal,
    fixed?: ModelBinding
  ): Promise<void> {
    this.settings = await readSettings()
    this.signal = signal
    if (fixed) {
      // 用户指定的就只用它，出错照实说，不偷偷换别的
      const kept = candidates(this.settings, fixed).find(
        (mind) => keyOf(mind.binding) === keyOf(fixed)
      )
      this.mind = kept ?? { binding: fixed, seesImages: false }
      this.minds = [this.mind]
      return
    }
    this.minds = candidates(this.settings, preferred)
    if (!this.minds.length) throw new Error(mt('sky.noModel'))
    const last = await this.cache?.load().catch(() => undefined)
    this.mind = last && this.minds.find((mind) => keyOf(mind.binding) === keyOf(last))
    if (!this.mind || !last || Date.now() - last.at > KEEP_MS) this.race()
  }

  async *think(request: { messages: BrainMessage[]; signal: AbortSignal }): AsyncIterable<string> {
    yield* this.answer(request.messages, request.signal)
  }

  /** 问一句，把整段回答收回来。教学、盯着、归纳步骤用 */
  async ask(system: string, messages: BrainMessage[], signal: AbortSignal): Promise<string> {
    let text = ''
    for await (const delta of this.answer(messages, signal, system)) text += delta
    return text
  }

  /** 一个字都没出就失败的，换下一个最快的再问；已经出了字就不能重来，前面的可能已经执行了 */
  private async *answer(
    messages: BrainMessage[],
    signal: AbortSignal,
    system?: string
  ): AsyncIterable<string> {
    for (let switches = 0; ; switches++) {
      const mind = await this.pick(signal)
      let started = false
      try {
        const deltas =
          this.minds.length < 2
            ? this.insist(mind, messages, signal, system)
            : this.stream(mind, messages, signal, FIRST_TEXT_MS, system)
        for await (const delta of deltas) {
          started = true
          yield delta
        }
        return
      } catch (error) {
        if (started || signal.aborted || this.minds.length < 2 || switches >= MAX_SWITCHES) {
          throw error
        }
        if (this.mind === mind) this.mind = undefined
        this.minds = this.minds.filter((item) => item !== mind)
        this.race()
      }
    }
  }

  /** 只有一个模型可用：迟迟不出字就同时再问一遍，谁先出字用谁，另一个停掉 */
  private async *insist(
    mind: Mind,
    messages: BrainMessage[],
    signal: AbortSignal,
    system?: string
  ): AsyncIterable<string> {
    const runs: AbortController[] = []
    const ask = async (): Promise<{
      stop: AbortController
      rest: AsyncIterator<string>
      head: IteratorResult<string>
    }> => {
      const stop = new AbortController()
      runs.push(stop)
      const either = AbortSignal.any([signal, stop.signal])
      const rest = this.stream(mind, messages, either, PATIENT_MS, system)[Symbol.asyncIterator]()
      return { stop, rest, head: await rest.next() }
    }
    let timer: NodeJS.Timeout | undefined
    try {
      const first = ask()
      const early = await Promise.race([
        first,
        new Promise<undefined>((resolve) => {
          timer = setTimeout(() => resolve(undefined), AGAIN_MS)
        })
      ])
      const won =
        early ??
        (await Promise.any([first, ask()]).catch((error: AggregateError) => {
          throw error.errors[0]
        }))
      for (const run of runs) if (run !== won.stop) run.abort()
      for (let next = won.head; !next.done; next = await won.rest.next()) yield next.value
    } finally {
      clearTimeout(timer)
      for (const run of runs) run.abort()
    }
  }

  private async pick(signal: AbortSignal): Promise<Mind> {
    if (!this.mind) await this.racing
    signal.throwIfAborted()
    const mind = this.mind ?? this.minds[0]
    if (!mind) throw new Error(mt('sky.notReady'))
    return mind
  }

  private race(): void {
    this.racing ??= this.fastest(this.minds).then((mind) => {
      this.racing = undefined
      // 都没测出来就用排最前的，真不能用会在用户说第一句话时报出来
      if (!mind) return
      this.mind = mind
      void this.cache?.save(mind.binding).catch(() => undefined)
    })
  }

  private async fastest(minds: Mind[]): Promise<Mind | undefined> {
    const done = new AbortController()
    const signal = AbortSignal.any([this.signal, done.signal])
    const first = async (mind: Mind): Promise<Mind> => {
      const lines = new LineStream()
      const ask: BrainMessage = { role: 'user', text: '用户说：在吗' }
      const probe = '只输出一行 done，不要附加说明。'
      for await (const delta of this.stream(mind, [ask], signal, PROBE_MS, probe)) {
        const line = lines.push(delta)[0]
        if (line) {
          if (line.ok) return mind
          break
        }
      }
      if (lines.end()[0]?.ok) return mind
      throw new Error('没有按格式回答')
    }
    return Promise.any(minds.map(first))
      .catch(() => undefined)
      .finally(() => done.abort())
  }

  private async *stream(
    mind: Mind,
    messages: BrainMessage[],
    signal: AbortSignal,
    firstTextMs: number,
    system = this.system()
  ): AsyncIterable<string> {
    const provider = this.settings?.providers.find((item) => item.id === mind.binding.providerId)
    if (!provider) throw new Error(mt('sky.modelGone'))
    const { models, model } = resolveModel(provider, mind.binding.modelId)
    const offFields = thinkingOffFields(provider.baseUrl)
    const level = quietest(model)
    const slow = new AbortController()
    const timer = setTimeout(() => slow.abort(), firstTextMs)
    try {
      signal.throwIfAborted()
      const views = messages.flatMap(({ frame }) => {
        const view = frame && framePermission(frame)
        return view && !view.aborted ? [view] : []
      })
      const stream = models.streamSimple(
        model,
        { systemPrompt: system, messages: messages.map(toPi) },
        {
          sessionId: this.sessionId,
          signal: AbortSignal.any([signal, slow.signal, ...views]),
          ...(level ? { reasoning: level } : {}),
          ...(offFields ? { samplingParams: offFields } : {})
        }
      )
      for await (const event of stream) {
        if (event.type !== 'text_delta') continue
        clearTimeout(timer)
        yield event.delta
      }
      const message = await stream.result()
      signal.throwIfAborted()
      if (slow.signal.aborted) throw new Error(mt('sky.noReply'))
      if (message.stopReason === 'error') throw new Error(message.errorMessage || '模型调用失败')
    } finally {
      clearTimeout(timer)
    }
  }
}

/**
 * 尽量不思考时该传的档位。Claude 那条路把 `off` 当成一个认不出的档位，反而按最高档思考；
 * 不传才是关。关不掉的模型（有的 Claude、直连 OpenAI 的 GPT-6）用最低档。
 */
export function quietest(
  model: Pick<Model<Api>, 'api' | 'thinkingLevelMap'>
): ThinkingLevel | undefined {
  if (model.thinkingLevelMap?.off === null) return 'low'
  return model.api === 'anthropic-messages' ? undefined : ('off' as unknown as ThinkingLevel)
}

function toPi(message: BrainMessage): Message {
  if (message.role === 'assistant') return assistantMessage(message.text)
  return {
    role: 'user',
    content:
      message.frame && !framePermission(message.frame)?.aborted
        ? [{ type: 'text', text: message.text }, image(message.frame)]
        : message.text,
    timestamp: 0
  }
}

function image(frame: SkyFrame): { type: 'image'; data: string; mimeType: string } {
  return { type: 'image', data: Buffer.from(frame.jpeg).toString('base64'), mimeType: 'image/jpeg' }
}
