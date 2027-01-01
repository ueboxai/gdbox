import { randomUUID } from 'crypto'
import {
  contentText,
  createModels,
  type AssistantMessage,
  type Message,
  type ThinkingLevel,
  type Tool
} from '@earendil-works/pi-ai'
import { thinkingOffFields, toPiProvider } from '../agent-v3/core/piModel'
import { ModelRefusedError } from './refusalFallback'
import {
  ModelNotConfiguredError,
  describeMissingRole,
  findBinding,
  resolveRoleForRequest
} from './resolveModel'
import { readSettings } from './store'
import type { ModelRequest, ModelRole, ProviderConfig } from './types'

/**
 * 不带工具的一次模型调用。
 *
 * 应用里除 Agent 之外还有一批「一问一答」的调用点：连通性探针、
 * 助手对话、追问建议、截图分析。它们此前走 AI SDK，而 Agent 走 pi —— 同一个
 * Provider 配置要伺候两套 HTTP 实现，等于每家厂商的怪癖都要修两遍。
 * 上一次就栽在这上面：ChatGPT 订阅的 Codex 后端在 pi 那边是好的，AI SDK 这边
 * 一调用就 400，于是又加了一层「把 pi 的模型包成 AI SDK 模型」的桥。
 *
 * 这个模块把那批调用点收敛到 pi 上，桥就不需要了。
 *
 * ## 边界
 *
 * **只做不带工具的调用。** 带工具的循环（判断该不该继续、审批、压缩）是
 * `agent-v3` 的事，那边直接用 pi 的 Agent，不经过这里。
 */

/**
 * pi 的模型 + 它所属的 Models 实例。两者要一起用，分开拿没有意义。
 *
 * 导出给拼装通话（`realtime/cascadeDeps.ts`）：那边要带工具的流，这个模块按边界不做，
 * 但「按 Provider 造一个 pi 模型」这一步两边必须是同一份，免得厂商怪癖修两遍。
 */
export function resolveModel(
  provider: ProviderConfig,
  modelId: string
): {
  models: ReturnType<typeof createModels>
  model: Parameters<ReturnType<typeof createModels>['complete']>[0]
} {
  const models = createModels()
  models.setProvider(toPiProvider(provider))
  const model =
    models.getModel(provider.id, modelId) ??
    // 绑定的模型不在清单里（用户在设置页删了它）。按绑定现场造一个，让调用
    // 仍然打得出去 —— 厂商不认这个 id 会给出明确的报错，比在这里拦下更有
    // 诊断价值。与 piLanguageModel / streamFn 的处理保持一致。
    toPiProvider({ ...provider, models: [{ id: modelId }] }).getModels()[0]
  return { models, model }
}

/**
 * pi 失败时**不 reject**，而是回一条 `stopReason: 'error'` 的消息。
 *
 * 不在这里翻成异常的话，调用方拿到的是一条内容为空的「正常」回复 ——
 * 界面上表现为模型答了个空，而真正的报错在 errorMessage 里没人看。
 */
function throwIfFailed(message: AssistantMessage): void {
  if (message.stopReason !== 'error' && message.stopReason !== 'aborted') return
  if (message.rawStopReason === 'refusal') {
    throw new ModelRefusedError(message.errorMessage || '模型拒绝了这次请求')
  }
  throw new Error(message.errorMessage || `模型调用失败（${message.stopReason}）`)
}

export async function resolveBinding(
  request: ModelRequest = {}
): Promise<{ provider: ProviderConfig; modelId: string; role: ModelRole }> {
  const settings = await readSettings()
  const role = resolveRoleForRequest(settings, request)
  // 钉死的模型无条件用；`fallback` 只在这一角色用户没单独选模型时用
  const direct = request.pin ?? (settings.roles[role] ? undefined : request.fallback)
  const directProvider = direct
    ? settings.providers.find((item) => item.id === direct.providerId)
    : undefined
  if (direct && directProvider) {
    return { provider: directProvider, modelId: direct.modelId, role }
  }
  const found = findBinding(settings, role)
  if (!found) throw new ModelNotConfiguredError(describeMissingRole(role), role)

  const provider = settings.providers.find((item) => item.id === found.binding.providerId)
  if (!provider) {
    // normalizeRoles 已经丢弃了悬空绑定，走到这里说明配置在读取之后被改过
    throw new ModelNotConfiguredError(
      `模型绑定指向了不存在的 Provider «${found.binding.providerId}»，请重新配置。`,
      role
    )
  }

  return { provider, modelId: found.binding.modelId, role: found.usedRole }
}

export interface CompletionRequest {
  /** 系统提示词。不给就不发 */
  system?: string
  /** 对话消息。单轮直接给一条 user */
  messages: Message[]
  /** 给模型的工具。只用来探它会不会调工具（入职体检），工具本身不会被执行 */
  tools?: Tool[]
  signal?: AbortSignal
  temperature?: number
  maxTokens?: number
  /** 原样并进请求体的额外字段（如 response_format）。只有 OpenAI 兼容那几家会读 */
  samplingParams?: Record<string, unknown>
  /**
   * 思考档位。`off` 是请模型别思考：关不掉的模型（有些推理模型只有档位没有开关）pi 会
   * 夹到它支持的最低一档（`clampThinkingLevel`），不报错。不给就按模型自己的默认。
   * 给具体档位的只有「测试连接」：它要发出和对话里同一种形状的请求，见 probe.ts
   */
  reasoning?: 'off' | ThinkingLevel
}

/** 一条纯文本的用户消息。单轮调用点占多数，省得每处都拼一遍 */
export function userMessage(text: string): Message {
  return { role: 'user', content: text, timestamp: 0 }
}

/**
 * 一条**回放用**的助手消息。
 *
 * 内核的 `AssistantMessage` 带着 api / provider / model / usage 这些「这条是谁
 * 生成的」的元信息，因为它平时就是内核自己产出的。但界面回放历史时手上只有
 * 文字 —— 那些元信息在这条消息上本来就不存在，填 0 和空串是**如实表示没有**，
 * 而不是编一个。它们不进请求体，各家适配器只取 role 与 content。
 */
export function assistantMessage(text: string): Message {
  return {
    role: 'assistant',
    content: [{ type: 'text', text }],
    api: '',
    provider: '',
    model: '',
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 }
    },
    stopReason: 'stop',
    timestamp: 0
  }
}

/**
 * 发一次请求，拿回**纯文本**。
 *
 * 思考内容（ThinkingContent）不在返回值里：调用方要的是答案本身，
 * 把思考拼进去会让「取模型回复」的地方多出一段用户没要的自言自语。
 */
export async function completeText(
  provider: ProviderConfig,
  modelId: string,
  request: CompletionRequest
): Promise<string> {
  const message = await complete(provider, modelId, request)
  return contentText(message.content.filter((part) => part.type === 'text'))
}

/** 同上，但回整条消息 —— 需要 usage、stopReason 的调用点用它 */
export async function complete(
  provider: ProviderConfig,
  modelId: string,
  request: CompletionRequest
): Promise<AssistantMessage> {
  const { models, model } = resolveModel(provider, modelId)
  const context = {
    ...(request.system ? { systemPrompt: request.system } : {}),
    messages: request.messages,
    ...(request.tools ? { tools: request.tools } : {})
  }
  const options = {
    // 每次单发也带一个会话 id，pi 会据此发 prompt_cache_key。有的 Codex 专线中转
    // （packyapi）缺这一位就回 403「客户端异常」：对话里带着所以能用，测试连接
    // 不带就测不过，被说成「密钥没权限」
    sessionId: randomUUID(),
    ...(request.signal ? { signal: request.signal } : {}),
    ...(request.temperature !== undefined ? { temperature: request.temperature } : {}),
    ...(request.maxTokens !== undefined ? { maxTokens: request.maxTokens } : {}),
    ...(request.samplingParams ? { samplingParams: request.samplingParams } : {})
  }
  // 思考档位只有 simple 那条路认。`off` 不在 pi 的类型里但运行时认，理由见 streamFn 的 toPiReasoning。
  // 下面那个 as 只为 `off`；具体档位本来就是 ThinkingLevel
  // 有几家光靠 `off` 关不掉，得在请求体里补自家字段（见 piModel 的 thinkingOffFields）
  const offFields = request.reasoning === 'off' ? thinkingOffFields(provider.baseUrl) : undefined
  // Claude 那条路收到 `off` 反而按最高档思考，不传才是关；关不掉的型号用最低档
  const reasoning =
    request.reasoning === 'off' && provider.protocol === 'anthropic-messages'
      ? model.thinkingLevelMap?.off === null
        ? 'low'
        : undefined
      : request.reasoning
  const message = request.reasoning
    ? await models.completeSimple(model, context, {
        ...options,
        ...(offFields ? { samplingParams: { ...options.samplingParams, ...offFields } } : {}),
        ...(reasoning ? { reasoning: reasoning as unknown as ThinkingLevel } : {})
      })
    : await models.complete(model, context, options)
  throwIfFailed(message)
  return message
}

/**
 * 流式版本。逐段吐出**新增的**文本。
 *
 * 给的是增量而不是全量：调用方（助手对话、库面板）要往界面上追加，
 * 拿全量还得自己做差分，而差分算错的表现是文字重复或漏字。
 */
export async function* streamText(
  provider: ProviderConfig,
  modelId: string,
  request: CompletionRequest
): AsyncGenerator<string, AssistantMessage> {
  const { models, model } = resolveModel(provider, modelId)
  const stream = models.stream(
    model,
    {
      ...(request.system ? { systemPrompt: request.system } : {}),
      messages: request.messages
    },
    {
      ...(request.signal ? { signal: request.signal } : {}),
      ...(request.temperature !== undefined ? { temperature: request.temperature } : {}),
      ...(request.maxTokens !== undefined ? { maxTokens: request.maxTokens } : {}),
      ...(request.samplingParams ? { samplingParams: request.samplingParams } : {})
    }
  )

  // 思考增量（thinking_delta）不吐：那是模型的自言自语，界面上另有地方显示，
  // 混进正文会让「模型回复」变成一段用户没要的推理过程
  let emitted = 0
  for await (const event of stream) {
    if (event.type !== 'text_delta') continue
    emitted += event.delta.length
    yield event.delta
  }

  const message = await stream.result()
  throwIfFailed(message)

  // 收尾补一次：有的 provider 只在结束时给全文、不发增量。不补的话用户看到的
  // 是一片空白，而且没有任何报错
  const full = contentText(message.content.filter((part) => part.type === 'text'))
  if (full.length > emitted) yield full.slice(emitted)

  return message
}
