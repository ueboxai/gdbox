import { describe, expect, it, vi } from 'vitest'
import type { AgentMessage } from '@earendil-works/pi-agent-core'

// vi.mock 会被提升到文件顶部，工厂里不能引用普通的顶层变量。
// vi.hoisted 让这个 mock 函数跟着一起提升。
const { generateSummary } = vi.hoisted(() => ({ generateSummary: vi.fn() }))
vi.mock('../vendor/pi-harness', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../vendor/pi-harness')>()
  return { ...actual, generateSummary }
})

const { logInfo } = vi.hoisted(() => ({ logInfo: vi.fn() }))
vi.mock('../../services/electronLog', () => ({ logger: { info: logInfo } }))

import { estimateContextTokens } from '../vendor/pi-harness'

import {
  COMPACT_AT_RATIO,
  compactionThreshold,
  compactMessages,
  createAutoCompact,
  estimateMessagesTokens,
  measureCompaction,
  splitAtRecentBudget,
  precompactionThreshold,
  resetPrecompactionsForTest,
  UNREAL_BOX_COMPACTION
} from './compaction'
import { setAutoCompactSetting } from './autoCompactSetting'

/**
 * pi 的消息形态：assistant / toolResult 的 content 必须是**块数组**。
 * 写成字符串的话 estimateTokens 一律返回 0，测试就测不出真实的切分行为。
 */
const msg = (role: string, text: string): AgentMessage =>
  ({
    role,
    content: role === 'user' ? text : [{ type: 'text', text }],
    timestamp: 0,
    ...(role === 'toolResult' ? { toolCallId: 'c1', toolName: 't' } : {})
  }) as unknown as AgentMessage

/** 造一条足够长的消息，用来撑爆 token 预算。pi 的启发式是 4 字符 ≈ 1 token */
const bigMsg = (role: string, n: number): AgentMessage => msg(role, 'x'.repeat(n))

/**
 * 给 assistant 消息挂上厂商回报的用量 —— 真实 transcript 落盘时就带着这个。
 * `estimateContextTokens` 会优先采信它，这正是「压缩前后数字纹丝不动」的来源。
 */
const withUsage = (message: AgentMessage, totalTokens: number): AgentMessage =>
  ({ ...message, stopReason: 'endTurn', usage: { totalTokens } }) as unknown as AgentMessage

/**
 * 造一段确定会触发压缩的历史。
 *
 * 必须超过 keepRecentTokens（24000），否则 splitAtRecentBudget 会把所有消息
 * 都算进"最近"，head 为空 → 直接原样返回。用小量数据写的测试会**假绿**：
 * 断言通过只是因为压缩根本没跑。
 */
const longHistory = (): AgentMessage[] => [
  ...Array.from({ length: 8 }, (_, i) => bigMsg(i % 2 === 0 ? 'user' : 'assistant', 40_000)),
  msg('user', '继续')
]

const deps = (contextWindow: number): Parameters<typeof createAutoCompact>[0] => ({
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  models: {} as any,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  summaryModel: { id: 'm', contextWindow } as any,
  contextWindow
})

describe('splitAtRecentBudget', () => {
  it('尾部留够预算，头部拿去摘要', () => {
    const messages = longHistory()

    const { head, tail } = splitAtRecentBudget(messages, 20_000)

    expect(head.length).toBeGreaterThan(0)
    expect(tail).toContain(messages[messages.length - 1])
    expect(head.length + tail.length).toBe(messages.length)
  })

  it('保留本轮超长用户指令，即使它独占整个保留额度', () => {
    const request = bigMsg('user', 120_000)
    expect(splitAtRecentBudget([request], 24_000)).toEqual({ head: [], tail: [request] })
    expect(splitAtRecentBudget([msg('assistant', '历史'), request], 24_000).tail).toEqual([request])
  })

  it('消息很少时全部保留，不做无谓的摘要', () => {
    const messages = [msg('user', '你好'), msg('assistant', '你好')]

    const { head, tail } = splitAtRecentBudget(messages, 20_000)

    expect(head).toEqual([])
    expect(tail).toEqual(messages)
  })

  it('切点不落在孤儿 toolResult 上（厂商会直接拒绝这种请求）', () => {
    const messages = [
      bigMsg('user', 60_000),
      bigMsg('assistant', 10_000),
      msg('toolResult', '工具结果'),
      msg('assistant', '结论')
    ]

    const { tail } = splitAtRecentBudget(messages, 1_000)

    expect((tail[0] as { role: string }).role).not.toBe('toolResult')
  })
})

describe('compactionThreshold', () => {
  it('按八成五压，最多到 40 万', () => {
    expect(compactionThreshold(200_000)).toBe(170_000)
    expect(compactionThreshold(400_000)).toBe(340_000)
    expect(compactionThreshold(1_000_000)).toBe(400_000)
    expect(compactionThreshold(2_000_000)).toBe(400_000)
  })

  it('用户改了阈值，压缩线和后台线当场跟着变', () => {
    try {
      setAutoCompactSetting(500_000)
      expect(compactionThreshold(1_000_000)).toBe(500_000)
      expect(Math.round(precompactionThreshold(1_000_000))).toBe(352_941)
      setAutoCompactSetting(1_000_000)
      expect(compactionThreshold(1_000_000)).toBe(850_000)
      expect(precompactionThreshold(1_000_000)).toBe(600_000)
    } finally {
      setAutoCompactSetting(0)
    }
  })

  it('8K 窗口下能压缩超过其保留预算的历史，同时让短会话正常开始', async () => {
    const compact = createAutoCompact(deps(8192))
    const short = [msg('user', '继续')]
    expect(await compact(short)).toBe(short)
    generateSummary.mockReset().mockResolvedValue({ ok: true, value: '旧任务' })
    const history = [bigMsg('user', 18_000), msg('assistant', '完成'), ...short]
    expect((await compact(history)).slice(1)).toEqual(history.slice(1))
    expect(compactionThreshold(8192)).toBeGreaterThan(0)
  })

  it('小窗口退回「窗口 - 保留额度」—— 八成五那条线会把摘要 prompt 自己挤掉', () => {
    // 32K 窗口：八成五是 27.2K，比 32K-16.4K=15.6K 更晚，取更早的那条
    expect(compactionThreshold(32_000)).toBe(32_000 - UNREAL_BOX_COMPACTION.reserveTokens)
  })
})

describe('createAutoCompact', () => {
  it('没超阈值时原样返回，不调摘要模型', async () => {
    generateSummary.mockReset()
    const compact = createAutoCompact(deps(200_000))

    const messages = [msg('user', '你好')]
    expect(await compact(messages)).toBe(messages)
    expect(generateSummary).not.toHaveBeenCalled()
  })

  it('每次都上报用量，供界面画用量条', async () => {
    const onUsage = vi.fn()
    const compact = createAutoCompact({ ...deps(200_000), onUsage })

    await compact([msg('user', '你好')])

    expect(onUsage).toHaveBeenCalledWith(
      expect.objectContaining({ contextWindow: 200_000, tokens: expect.any(Number) })
    )
  })

  // 界面按这条线画「压缩缓冲区」。小窗口下它不是窗口 × 比例，所以要报准数
  it('用量里带着压缩触发线', async () => {
    const onUsage = vi.fn()
    await createAutoCompact({ ...deps(200_000), onUsage })([msg('user', '你好')])
    expect(onUsage.mock.calls[0]![0].compactAt).toBe(compactionThreshold(200_000))

    const small = vi.fn()
    await createAutoCompact({ ...deps(32_000), onUsage: small })([msg('user', '你好')])
    expect(small.mock.calls[0]![0].compactAt).toBe(compactionThreshold(32_000))
    expect(small.mock.calls[0]![0].compactAt).toBeLessThan(32_000 * COMPACT_AT_RATIO)
  })

  it('超阈值时生成摘要并替换头部', async () => {
    generateSummary.mockReset().mockResolvedValue({ ok: true, value: '此前做了 A 和 B' })
    const onCompacting = vi.fn()
    const compact = createAutoCompact({ ...deps(8_000), onCompacting })

    const messages = longHistory()
    const result = await compact(messages)

    expect(onCompacting).toHaveBeenCalled()
    expect(result.length).toBeLessThan(messages.length)
    expect(generateSummary).toHaveBeenCalled()
    expect(String((result[0] as { content: string }).content)).toContain('此前做了 A 和 B')
  })

  it('压完提示词和工具还在最前面，不被当成历史摘掉（pi 1.0 把它们放在 transcript 里）', async () => {
    generateSummary.mockReset().mockResolvedValue({ ok: true, value: '此前做了 A 和 B' })
    const compact = createAutoCompact(deps(8_000))
    const tool = { name: 'read_state', description: '读', parameters: { type: 'object' } }
    const later = { name: 'write_state', description: '写', parameters: { type: 'object' } }
    const history = longHistory()
    const messages = [
      { role: 'system', content: '你是 GDBox', toolsAdded: [tool], timestamp: 0 },
      ...history.slice(0, 2),
      // 这一轮中途加载的工具：落在会被摘要的那段里
      { role: 'system', content: '', toolsAdded: [later], timestamp: 1 },
      ...history.slice(2)
    ] as unknown as AgentMessage[]

    const result = await compact(messages)

    expect(result[0]).toMatchObject({
      role: 'system',
      content: '你是 GDBox',
      toolsAdded: [tool, later]
    })
    expect(result.filter((message) => message.role === 'system')).toHaveLength(1)
    expect(String((result[1] as { content: string }).content)).toContain('此前做了 A 和 B')
    // 摘要模型只看对话本身
    const summarized = generateSummary.mock.calls[0][0] as AgentMessage[]
    expect(summarized.some((message) => message.role === 'system')).toBe(false)
  })

  it('没压时带 system 消息的原数组原样交回', async () => {
    const compact = createAutoCompact(deps(200_000))
    const messages = [
      { role: 'system', content: '你是 GDBox', timestamp: 0 },
      msg('user', '你好')
    ] as unknown as AgentMessage[]
    expect(await compact(messages)).toBe(messages)
  })

  it('摘要失败时返回原始消息，不让循环崩掉', async () => {
    generateSummary.mockReset().mockResolvedValue({ ok: false, error: new Error('厂商 500') })
    const compact = createAutoCompact(deps(8_000))

    const messages = longHistory()
    expect(await compact(messages)).toBe(messages)
    // 确认真的走到了摘要那一步，而不是因为没触发压缩才"通过"
    expect(generateSummary).toHaveBeenCalled()
  })

  it('摘要模型抛异常时也返回原始消息（transformContext 不能抛）', async () => {
    generateSummary.mockReset().mockRejectedValue(new Error('网络断了'))
    const compact = createAutoCompact(deps(8_000))

    const messages = longHistory()
    await expect(compact(messages)).resolves.toBe(messages)
    expect(generateSummary).toHaveBeenCalled()
  })

  it.each([
    [
      '厂商回错',
      () => generateSummary.mockResolvedValue({ ok: false, error: new Error('厂商 500') }),
      '厂商 500'
    ],
    ['摘要模型抛异常', () => generateSummary.mockRejectedValue(new Error('网络断了')), '网络断了'],
    [
      '摘要是空的',
      () => generateSummary.mockResolvedValue({ ok: true, value: '' }),
      'Empty summary'
    ],
    [
      '摘要比原文还长',
      () => generateSummary.mockResolvedValue({ ok: true, value: 'x'.repeat(2_000_000) }),
      'reason=not-smaller'
    ]
  ])('摘要失败时日志写明原因：%s', async (_name, arrange, reason) => {
    generateSummary.mockReset()
    logInfo.mockReset()
    arrange()
    await createAutoCompact(deps(8_000))(longHistory())

    await vi.waitFor(() => {
      const ended = logInfo.mock.calls
        .map(([line]) => String(line))
        .filter((l) => l.includes('摘要结束'))
      expect(ended).toHaveLength(1)
      expect(ended[0]).toContain('ok=false')
      expect(ended[0]).toContain(reason)
    })
  })

  it('厂商回整页 HTML 时日志只留一行，不整页写进去', async () => {
    logInfo.mockReset()
    generateSummary
      .mockReset()
      .mockResolvedValue({ ok: false, error: new Error(`502\n${'<p>x</p>\n'.repeat(1000)}`) })
    await createAutoCompact(deps(8_000))(longHistory())

    await vi.waitFor(() => expect(logInfo.mock.calls.join()).toContain('摘要结束'))
    const line = String(logInfo.mock.calls.at(-1)?.[0])
    expect(line).toContain('502 <p>')
    expect(line).not.toContain('\n')
    expect(line.length).toBeLessThan(700)
  })

  it('窗口用到八成五就压，不等到贴着上限才动手', async () => {
    generateSummary.mockReset().mockResolvedValue({ ok: true, value: '摘要' })
    // 8 条 40000 字符 ≈ 80K token，窗口 90K → 已过 76.5K 线，但没到 pi 的 73.6K 之外那条
    const compact = createAutoCompact(deps(90_000))

    const messages = longHistory()
    const result = await compact(messages)

    expect(generateSummary).toHaveBeenCalled()
    expect(result.length).toBeLessThan(messages.length)
  })

  it('四成用量不压，也不在后台写 —— 压缩仍是兜底不是常态', async () => {
    generateSummary.mockReset()
    // 同一段历史（≈80K），窗口放到 200K → 只用了四成
    const compact = createAutoCompact(deps(200_000))

    const messages = longHistory()
    expect(await compact(messages)).toBe(messages)
    expect(generateSummary).not.toHaveBeenCalled()
  })

  it('保留额度比 pi 默认更大 —— UE 工作流丢不起最近几轮的路径和 node_id', () => {
    expect(UNREAL_BOX_COMPACTION.keepRecentTokens).toBeGreaterThanOrEqual(24_000)
    expect(UNREAL_BOX_COMPACTION.enabled).toBe(true)
  })
})

/**
 * 手动压缩走的是**同一个** `compactMessages`。
 *
 * 自动和手动各写一遍的话，两边生成的摘要会慢慢分叉，而那种差异只会在
 * 用户抱怨「压完之后它就忘事了」时才被发现。这里钉住共用这件事。
 */
describe('compactMessages', () => {
  const summaryDeps = deps(128_000)

  it('把早期对话换成摘要，最近几轮原样保留', async () => {
    generateSummary.mockResolvedValue({ ok: true, value: '这是摘要' })
    const history = longHistory()

    const outcome = await compactMessages(history, summaryDeps)

    expect(outcome.ok).toBe(true)
    if (!outcome.ok) return
    expect(outcome.summary).toBe('这是摘要')
    expect(outcome.messages.length).toBeLessThan(history.length)
    expect(String((outcome.messages[0] as { content?: unknown }).content)).toContain('这是摘要')
    // 最后一条必须还是原来那条 —— 压缩不该动最近的对话
    expect(outcome.messages.at(-1)).toEqual(history.at(-1))
  })

  // 和自动压缩的唯一区别：不看阈值。用户明说要压就压
  it('不做阈值判断 —— 远没满也照压', async () => {
    generateSummary.mockResolvedValue({ ok: true, value: 'S' })
    // 窗口给到 1000 万，自动压缩绝不会触发
    const outcome = await compactMessages(longHistory(), deps(10_000_000))
    expect(outcome.ok).toBe(true)
  })

  /**
   * 对话不够长时明确说清楚，而不是假装压过了。
   * 界面据此给出「已经很紧凑了」，用户才不会以为按钮坏了。
   */
  it('最近几轮就占满保留额度时报 too-short', async () => {
    const outcome = await compactMessages([msg('user', '你好')], summaryDeps)
    expect(outcome).toEqual({ ok: false, reason: 'too-short' })
    expect(generateSummary).not.toHaveBeenCalled()
  })

  // 原文要带出去：只报「压缩失败」，用户分不清是额度、网络还是模型的问题，我们也没法排查
  it('摘要生成失败时报 summary-failed，并带上厂商原文', async () => {
    generateSummary.mockResolvedValue({ ok: false, error: new Error('429 quota exceeded') })
    const outcome = await compactMessages(longHistory(), summaryDeps)
    expect(outcome).toEqual({ ok: false, reason: 'summary-failed', error: '429 quota exceeded' })
  })
})

/**
 * 手动压缩报给用户的数字。
 *
 * 曾经这里用 `estimateContextTokens` 量压缩后的体积，结果永远等于压缩前 ——
 * 界面显示「162K → 162K」，再点一次还被判成「已经压过了」。
 */
describe('measureCompaction', () => {
  it('量得出头部被砍掉 —— 而 estimateContextTokens 量不出', async () => {
    generateSummary.mockResolvedValue({ ok: true, value: '摘要' })
    const history = longHistory()
    // 最后一条 assistant 带着厂商回报的 162K。压缩砍的是头部，它原样留在尾巴里
    history[7] = withUsage(history[7], 162_000)

    const outcome = await compactMessages(history, deps(128_000))
    expect(outcome.ok).toBe(true)
    if (!outcome.ok) return
    // 先确认这一趟真砍掉了东西，否则下面的断言只是在测「什么都没发生」
    expect(outcome.messages.length).toBeLessThan(history.length)

    // 旧量尺：两边一模一样。这条钉住的是「为什么不能用它」
    expect(estimateContextTokens(outcome.messages).tokens).toBe(
      estimateContextTokens(history).tokens
    )

    const { tokensBefore, tokensAfter, saved } = measureCompaction(history, outcome.messages)
    expect(tokensBefore).toBeGreaterThanOrEqual(162_000)
    expect(saved).toBeGreaterThan(0)
    expect(tokensBefore - tokensAfter).toBe(saved)
  })

  it('没砍掉任何东西时 saved 不为正 —— 界面据此说「已经压过了」', () => {
    const history = longHistory()
    expect(measureCompaction(history, history).saved).toBe(0)
  })

  it('真实基数含系统提示词和工具定义，不会掉到字符估算那个量级', () => {
    const history = longHistory()
    history[7] = withUsage(history[7], 162_000)

    // 字符估算只看得见消息本身（约 8 × 10K），厂商报的 162K 才是用户真正用掉的
    expect(estimateMessagesTokens(history)).toBeLessThan(162_000)
    expect(measureCompaction(history, history).tokensAfter).toBeGreaterThanOrEqual(162_000)
  })

  /**
   * `saved` 必须和 `tokensBefore` 同一把尺。
   *
   * 它俩一个来自 `estimateContextTokens`（图片记 1200 token 或直接采信厂商用量），
   * 一个来自逐条求和。混用按字节计价的那把尺之后，一张大图就能让 `saved`
   * 比 `tokensBefore` 大一个数量级，`tokensAfter` 被夹到 0，界面显示「162K → 0」。
   */
  it('saved 和 tokensBefore 同尺，tokensAfter 不会被夹到 0', () => {
    const withImage = (kb: number): AgentMessage =>
      ({
        role: 'user',
        content: [{ type: 'image', data: 'A'.repeat(kb * 1024), mimeType: 'image/jpeg' }],
        timestamp: 0
      }) as unknown as AgentMessage
    const before = [withImage(4700), msg('user', '问题')]

    const { tokensBefore, tokensAfter, saved } = measureCompaction(before, [msg('user', '问题')])

    expect(saved).toBeLessThanOrEqual(tokensBefore)
    expect(tokensBefore - tokensAfter).toBe(saved)
  })
})

/**
 * 图片的字节差额只补给「厂商还没报过账」的那一段。
 *
 * pi 把图片一律按 4800 字符（1200 token）算，不看实际多大 —— 真机上两张原样
 * 发出去的截图把上下文顶到 123 万 token，而按 pi 的算法它们合计只有 2400。
 * 但差额**不能全量补**：厂商已经如实计过价的那一段再补一遍，数字会虚高两三倍，
 * 于是每一轮都判定「该压了」，而按 pi 的尺那些图只值 1200，切头部根本降不下来。
 */
describe('图片字节差额只补未计价的那段', () => {
  const withImage = (kb: number): AgentMessage =>
    ({
      role: 'user',
      content: [{ type: 'image', data: 'A'.repeat(kb * 1024), mimeType: 'image/jpeg' }],
      timestamp: 0
    }) as unknown as AgentMessage

  /**
   * 这把尺**不能**用在切点上：一张正常压过的截图就值 6 万 token，而
   * keepRecentTokens 一共才 24000 —— 用它算，第一轮就把额度耗光，`cut` 停在
   * 末尾，连用户刚发的那条一起被摘要掉。
   */
  it('切点不受图片大小影响，最近那条留得住', () => {
    const messages = [msg('user', '早先'), msg('assistant', '答'), withImage(180)]

    const { tail } = splitAtRecentBudget(messages, UNREAL_BOX_COMPACTION.keepRecentTokens)

    expect(tail.length).toBeGreaterThan(0)
  })

  /**
   * 正常大小的图不该把压缩逼出来。
   *
   * 三张压在预算内（180KB）的截图，全量补差额是 13.8 万 token，在 128k 窗口上
   * 直接越过阈值 —— 而 `splitAtRecentBudget` 按 pi 的尺看它们只值 3600，
   * 切不出头部，于是每个模型请求都宣布一次压缩、什么都没压。
   */
  it('厂商报过账之后，正常大小的图不会反复触发压缩', async () => {
    const base = [msg('user', '你好'), withImage(180), withImage(180), withImage(180)]
    const onCompacting = vi.fn()
    const transform = createAutoCompact({
      models: {} as never,
      summaryModel: {} as never,
      contextWindow: 128_000,
      onCompacting
    } as never)

    const out = await transform(base as never, undefined as never)

    expect(onCompacting).not.toHaveBeenCalled()
    expect(out).toBe(base)
  })
})

/**
 * 摘要检查点。
 *
 * 这一段守的是一个**正在花钱**的缺陷，不是性能优化：pi 的 `transformContext`
 * 只把结果喂给这一次模型请求，**不写回** `agent.state.messages`；而 agent 每条
 * 用户消息重建一次。于是没有检查点时，一轮里调五次工具就重新调五次摘要模型，
 * 每次措辞还都不一样 —— Prompt Cache 也跟着一次都命中不了。
 */
describe('createAutoCompact —— 摘要检查点', () => {
  /** 逐条 JSON 的简易指纹。真实实现在 compactionCheckpoint.hashMessages */
  const hashMessages = (messages: AgentMessage[]): string =>
    `${messages.length}:${JSON.stringify(messages).length}`

  const withCheckpoint = (
    contextWindow: number,
    initial?: Parameters<typeof createAutoCompact>[0]['checkpoint'] extends infer T
      ? T extends { initial?: infer I }
        ? I
        : never
      : never
  ): { deps: Parameters<typeof createAutoCompact>[0]; saved: ReturnType<typeof vi.fn> } => {
    const saved = vi.fn(async () => undefined)
    return {
      deps: {
        ...deps(contextWindow),
        hashMessages,
        checkpoint: { ...(initial ? { initial } : {}), save: saved }
      },
      saved
    }
  }

  it('压过一次之后落一个检查点，带上切点和指纹', async () => {
    generateSummary.mockReset().mockResolvedValue({ ok: true, value: '摘要 A' })
    const { deps: d, saved } = withCheckpoint(8_000)
    const messages = longHistory()

    await createAutoCompact(d)(messages)

    expect(saved).toHaveBeenCalledTimes(1)
    const checkpoint = saved.mock.calls[0][0] as Record<string, unknown>
    expect(checkpoint.summary).toBe('摘要 A')
    expect(checkpoint.cutIndex).toBeGreaterThan(0)
    expect(checkpoint.contextEpoch).toBe(1)
    expect(checkpoint.sourceHash).toBe(
      hashMessages(messages.slice(0, checkpoint.cutIndex as number))
    )
  })

  /**
   * 一轮里模型会请求很多次（每调一次工具就再来一轮）。
   * 这一条是整个改动的要害：第二次请求必须直接复用，不能再调一次摘要模型。
   */
  it('同一轮里的后续请求复用摘要，不再调摘要模型', async () => {
    generateSummary.mockReset().mockResolvedValue({ ok: true, value: '摘要 A' })
    const { deps: d, saved } = withCheckpoint(8_000)
    const compact = createAutoCompact(d)
    const messages = longHistory()

    const first = await compact(messages)
    const second = await compact(messages)

    expect(generateSummary).toHaveBeenCalledTimes(1)
    expect(saved).toHaveBeenCalledTimes(1)
    // 两次拿到的上下文逐字节相同 —— 前缀稳定，缓存才可能命中
    expect(JSON.stringify(second)).toBe(JSON.stringify(first))
  })

  it('下一轮带着盘上的检查点起来时，直接投影，一次摘要都不调', async () => {
    generateSummary.mockReset()
    const messages = longHistory()
    const cutIndex = 4
    // 窗口要大到「投影之后就不必再压」—— 否则这一条测的是「又压了一次」，
    // 而不是「复用了检查点」
    const { deps: d } = withCheckpoint(200_000, {
      contextEpoch: 2,
      summary: '上一轮存下来的摘要',
      cutIndex,
      sourceHash: hashMessages(messages.slice(0, cutIndex)),
      createdAt: 0
    })

    const result = await createAutoCompact(d)(messages)

    expect(generateSummary).not.toHaveBeenCalled()
    expect(String((result[0] as { content: string }).content)).toContain('上一轮存下来的摘要')
    expect(result.length).toBe(messages.length - cutIndex + 1)
  })

  /**
   * 用户「重新生成」「编辑消息」「分支」都会改动早期历史。
   * 那时旧摘要描述的是一段已经不存在的对话 —— 拿去喂模型比不压更糟。
   */
  it('历史被改过（指纹对不上）时作废检查点，重新压一次', async () => {
    generateSummary.mockReset().mockResolvedValue({ ok: true, value: '新摘要' })
    const { deps: d } = withCheckpoint(8_000, {
      contextEpoch: 5,
      summary: '一段已经不存在的对话',
      cutIndex: 4,
      sourceHash: '对不上的指纹',
      createdAt: 0
    })

    const result = await createAutoCompact(d)(longHistory())

    expect(generateSummary).toHaveBeenCalledTimes(1)
    expect(String((result[0] as { content: string }).content)).toContain('新摘要')
    expect(String((result[0] as { content: string }).content)).not.toContain('已经不存在')
  })

  it('切点超出当前消息条数时同样作废 —— 会话被截短过', async () => {
    generateSummary.mockReset().mockResolvedValue({ ok: true, value: '新摘要' })
    const { deps: d } = withCheckpoint(8_000, {
      contextEpoch: 1,
      summary: '旧摘要',
      cutIndex: 9_999,
      sourceHash: 'x',
      createdAt: 0
    })

    await createAutoCompact(d)(longHistory())

    expect(generateSummary).toHaveBeenCalled()
  })

  // 再压一次就是新一代上下文，缓存键要跟着换（见 compactionCheckpoint.promptCacheKey）
  it('续写抛错时继续用已验证的检查点', async () => {
    generateSummary.mockReset().mockRejectedValue(new Error('连接中断'))
    const messages = longHistory()
    const { deps: d, saved } = withCheckpoint(8_000, {
      contextEpoch: 1,
      summary: '已经完成的任务',
      cutIndex: 2,
      sourceHash: hashMessages(messages.slice(0, 2)),
      createdAt: 0
    })
    const result = await createAutoCompact(d)(messages)
    expect(generateSummary).toHaveBeenCalledOnce()
    expect(result.slice(1)).toEqual(messages.slice(2))
    expect(saved).not.toHaveBeenCalled()
  })

  it('摘要反而更长时保留原历史', async () => {
    generateSummary.mockReset().mockResolvedValue({ ok: true, value: 'x'.repeat(400_000) })
    const messages = longHistory()
    const { deps: d, saved } = withCheckpoint(8_000)
    expect(await createAutoCompact(d)(messages)).toBe(messages)
    expect(saved).not.toHaveBeenCalled()
  })

  it('再压一次时代数 +1', async () => {
    generateSummary.mockReset().mockResolvedValue({ ok: true, value: 'S' })
    const messages = longHistory()
    const cutIndex = 2
    const { deps: d, saved } = withCheckpoint(8_000, {
      contextEpoch: 7,
      summary: '旧摘要',
      cutIndex,
      sourceHash: hashMessages(messages.slice(0, cutIndex)),
      createdAt: 0
    })

    // 窗口小到即便投影过也还得再压一次
    await createAutoCompact(d)(messages)

    expect((saved.mock.calls[0]?.[0] as Record<string, unknown>)?.contextEpoch).toBe(8)
  })

  /**
   * 迭代式摘要：再压时把上一份摘要一起喂进去更新，
   * 而不是对着已经压过的历史再概括一层。
   */
  it('再压时把上一份摘要交给摘要模型', async () => {
    generateSummary.mockReset().mockResolvedValue({ ok: true, value: 'S2' })
    const messages = longHistory()
    const cutIndex = 2
    const { deps: d } = withCheckpoint(8_000, {
      contextEpoch: 1,
      summary: '上一份摘要',
      cutIndex,
      sourceHash: hashMessages(messages.slice(0, cutIndex)),
      createdAt: 0
    })

    await createAutoCompact(d)(messages)

    // 第 7 个参数是 previousSummary（见 pi 的 generateSummary 签名）。
    // 不用 toHaveBeenCalledWith + expect.anything()：signal 那一位是 undefined，
    // anything() 不匹配 undefined，断言会因为一个和本条无关的原因红掉
    expect(generateSummary.mock.calls[0][6]).toBe('上一份摘要')
    expect(JSON.stringify(generateSummary.mock.calls[0][0])).not.toContain('上一份摘要')
  })

  // 没有落盘通道的场景（子 agent、调试入口）同样该在这一轮里复用
  it('没有落盘通道时也在内存里复用，不重复摘要', async () => {
    generateSummary.mockReset().mockResolvedValue({ ok: true, value: 'S' })
    const compact = createAutoCompact({ ...deps(8_000), hashMessages })
    const messages = longHistory()

    await compact(messages)
    await compact(messages)

    expect(generateSummary).toHaveBeenCalledTimes(1)
  })
})

describe('createAutoCompact —— 后台提前写摘要', () => {
  const hashMessages = (messages: AgentMessage[]): string =>
    `${messages.length}:${JSON.stringify(messages).length}`

  // longHistory ≈ 80K token：120K 窗口下是 67%，过了后台线没过压缩线；90K 窗口下过了压缩线
  const BELOW = 120_000
  const ABOVE = 90_000

  const keyed = (
    contextWindow: number,
    extra: Partial<Parameters<typeof createAutoCompact>[0]> = {}
  ): Parameters<typeof createAutoCompact>[0] => ({
    ...deps(contextWindow),
    hashMessages,
    precompactKey: 's1',
    ...extra
  })

  const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

  it('后台线在压缩线之前', () => {
    expect(precompactionThreshold(200_000)).toBe(120_000)
    expect(precompactionThreshold(200_000)).toBeLessThan(compactionThreshold(200_000))
    // 压缩线封顶在 40 万时，后台线要跟着提前，留出写摘要的时间
    expect(Math.round(precompactionThreshold(1_000_000))).toBe(282_353)
  })

  it('过了后台线：开始写摘要，但原样返回、不换上，只写一次', async () => {
    resetPrecompactionsForTest()
    generateSummary.mockReset().mockResolvedValue({ ok: true, value: '后台摘要' })
    const onCompacting = vi.fn()
    const compact = createAutoCompact(keyed(BELOW, { onCompacting }))
    const messages = longHistory()

    expect(await compact(messages)).toBe(messages)
    expect(await compact(messages)).toBe(messages)
    await flush()

    expect(generateSummary).toHaveBeenCalledTimes(1)
    expect(onCompacting).not.toHaveBeenCalled()
  })

  it('撞线时直接换上写好的那份，不当场再写，也不弹「正在压缩」', async () => {
    resetPrecompactionsForTest()
    generateSummary.mockReset().mockResolvedValue({ ok: true, value: '后台摘要' })
    const messages = longHistory()
    await createAutoCompact(keyed(BELOW))(messages)
    await flush()

    // agent 每条用户消息重建一次：换一个新的钩子，仍然拿得到那份摘要
    const save = vi.fn(async () => undefined)
    const onCompacting = vi.fn()
    const result = await createAutoCompact(keyed(ABOVE, { onCompacting, checkpoint: { save } }))(
      messages
    )

    expect(generateSummary).toHaveBeenCalledTimes(1)
    expect(onCompacting).not.toHaveBeenCalled()
    expect(save).toHaveBeenCalledTimes(1)
    expect(String((result[0] as { content: string }).content)).toContain('后台摘要')
  })

  it('后台写失败时日志里也有原因', async () => {
    resetPrecompactionsForTest()
    logInfo.mockReset()
    generateSummary.mockReset().mockRejectedValue(new Error('后台断网'))
    await createAutoCompact(keyed(BELOW))(longHistory())
    await vi.waitFor(() => expect(logInfo.mock.calls.join()).toContain('后台断网'))
  })

  it('撞线时还没写完：提示用户在等，等它写完换上', async () => {
    resetPrecompactionsForTest()
    let finish: (value: unknown) => void = () => undefined
    generateSummary.mockReset().mockReturnValue(new Promise((resolve) => (finish = resolve)))
    const messages = longHistory()
    await createAutoCompact(keyed(BELOW))(messages)

    const onCompacting = vi.fn()
    const pending = createAutoCompact(keyed(ABOVE, { onCompacting }))(messages)
    await flush()
    expect(onCompacting).toHaveBeenCalledTimes(1)

    finish({ ok: true, value: '晚到的摘要' })
    const result = await pending
    expect(generateSummary).toHaveBeenCalledTimes(1)
    expect(String((result[0] as { content: string }).content)).toContain('晚到的摘要')
  })

  it('历史被改过，写好的那份对不上：丢掉，当场重压', async () => {
    resetPrecompactionsForTest()
    generateSummary.mockReset().mockResolvedValue({ ok: true, value: '摘要' })
    await createAutoCompact(keyed(BELOW))(longHistory())
    await flush()

    // 长度要差不多，否则总量掉到压缩线以下，测的就不是这条路了
    const edited = [msg('user', 'y'.repeat(40_001)), ...longHistory().slice(1)]
    const result = await createAutoCompact(keyed(ABOVE))(edited)

    expect(generateSummary).toHaveBeenCalledTimes(2)
    expect(result.length).toBeLessThan(edited.length)
  })

  it('写摘要期间对话还在长：切点按开写那一刻算，新来的消息一条不丢', async () => {
    resetPrecompactionsForTest()
    let finish: (value: unknown) => void = () => undefined
    generateSummary.mockReset().mockReturnValue(new Promise((resolve) => (finish = resolve)))
    // pi 传进来的是活数组，摘要写着的时候循环照样往里 push
    const messages = longHistory()
    await createAutoCompact(keyed(BELOW))(messages)
    const arrived = [msg('assistant', '新来的一条'), msg('user', '又一条')]
    messages.push(...arrived)
    finish({ ok: true, value: '后台摘要' })
    await flush()

    const result = await createAutoCompact(keyed(ABOVE))(messages)

    expect(String((result[0] as { content: string }).content)).toContain('后台摘要')
    // 摘要之外留下来的，正好是开写时的尾巴加上后来的两条
    const kept = result.slice(1)
    expect(kept.slice(-2)).toEqual(arrived)
    const tailAtStart = splitAtRecentBudget(
      messages.slice(0, messages.length - arrived.length),
      UNREAL_BOX_COMPACTION.keepRecentTokens
    ).tail
    expect(kept.length).toBe(tailAtStart.length + arrived.length)
  })

  it('撞线时还没写完、用户点了停止：不干等，原样返回', async () => {
    resetPrecompactionsForTest()
    generateSummary.mockReset().mockReturnValue(new Promise(() => undefined))
    const messages = longHistory()
    await createAutoCompact(keyed(BELOW))(messages)

    const controller = new AbortController()
    const pending = createAutoCompact(keyed(ABOVE))(messages, controller.signal)
    controller.abort()

    expect(await pending).toBe(messages)
  })

  it('写好之后对话接着长：拿上一份摘要续写，撞线换上的是最新那份', async () => {
    resetPrecompactionsForTest()
    generateSummary
      .mockReset()
      .mockResolvedValueOnce({ ok: true, value: '第一份' })
      .mockResolvedValueOnce({ ok: true, value: '续写的' })
    // 200K 窗口：后台线 120K、压缩线 170K、续写步长 48K。13 条 × 10K = 130K
    const messages = Array.from({ length: 13 }, (_, i) =>
      bigMsg(i % 2 === 0 ? 'user' : 'assistant', 40_000)
    )
    await createAutoCompact(keyed(200_000))(messages)
    await flush()

    // 摘要外原来留 2 条（20K），再长 3 条就超过步长，还没到压缩线
    messages.push(...Array.from({ length: 3 }, () => bigMsg('assistant', 40_000)))
    await createAutoCompact(keyed(200_000))(messages)
    await flush()
    expect(generateSummary).toHaveBeenCalledTimes(2)
    expect(generateSummary.mock.calls[1][6]).toBe('第一份')

    // 换个窄窗口撞线：直接换上续写的那份，不当场再写
    const result = await createAutoCompact(keyed(180_000))(messages)
    expect(generateSummary).toHaveBeenCalledTimes(2)
    expect(String((result[0] as { content: string }).content)).toContain('续写的')
    expect(result.length).toBe(3)
  })

  it('续写失败：撞线时退回上一份，不当场重压', async () => {
    resetPrecompactionsForTest()
    generateSummary
      .mockReset()
      .mockResolvedValueOnce({ ok: true, value: '第一份' })
      .mockResolvedValueOnce({ ok: false })
    const messages = Array.from({ length: 13 }, (_, i) =>
      bigMsg(i % 2 === 0 ? 'user' : 'assistant', 40_000)
    )
    await createAutoCompact(keyed(200_000))(messages)
    await flush()
    messages.push(...Array.from({ length: 3 }, () => bigMsg('assistant', 40_000)))
    await createAutoCompact(keyed(200_000))(messages)
    await flush()

    // 换上第一份后剩 50K 原文，在 180K 窗口的后台线以下，不用再压
    const result = await createAutoCompact(keyed(180_000))(messages)
    expect(String((result[0] as { content: string }).content)).toContain('第一份')
    expect(result.length).toBe(6)
  })

  it('换上后仍在后台线以上：当场把剩下那段也压掉', async () => {
    resetPrecompactionsForTest()
    generateSummary
      .mockReset()
      .mockResolvedValueOnce({ ok: true, value: '旧的' })
      .mockResolvedValueOnce({ ok: true, value: '当场' })
    const messages = Array.from({ length: 13 }, (_, i) =>
      bigMsg(i % 2 === 0 ? 'user' : 'assistant', 40_000)
    )
    await createAutoCompact(keyed(200_000))(messages)
    await flush()

    // 一口气长了 9 条，没机会续写就撞线：换上旧的仍剩 110K 原文，超过 100K 窗口的后台线
    messages.push(...Array.from({ length: 9 }, () => bigMsg('assistant', 40_000)))
    const result = await createAutoCompact(keyed(100_000))(messages)
    expect(generateSummary).toHaveBeenCalledTimes(2)
    expect(String((result[0] as { content: string }).content)).toContain('当场')
    expect(result.length).toBe(3)
  })

  it('没给归属（子 agent）就不在后台写', async () => {
    resetPrecompactionsForTest()
    generateSummary.mockReset().mockResolvedValue({ ok: true, value: '摘要' })
    await createAutoCompact({ ...deps(BELOW), hashMessages })(longHistory())
    await flush()
    expect(generateSummary).not.toHaveBeenCalled()
  })
})

describe('createAutoCompact —— 超长补救的当场压缩', () => {
  it('远没到压缩线也照压，返回的视图带着 system 消息，后续请求接着用这份检查点', async () => {
    generateSummary.mockReset().mockResolvedValue({ ok: true, value: '摘要 O' })
    const saved = vi.fn(async () => undefined)
    const compact = createAutoCompact({
      ...deps(10_000_000),
      hashMessages: (messages) => `${messages.length}`,
      checkpoint: { save: saved }
    })
    const messages = [
      { role: 'system', content: '你是 GDBox', timestamp: 0 },
      ...longHistory()
    ] as unknown as AgentMessage[]

    // 估算远在线下：transform 原样交回
    expect(await compact(messages)).toBe(messages)
    expect(generateSummary).not.toHaveBeenCalled()

    const projected = await compact.compactForOverflow()

    expect(projected).toBeDefined()
    expect(projected![0]).toMatchObject({ role: 'system', content: '你是 GDBox' })
    expect(String((projected![1] as { content: string }).content)).toContain('摘要 O')
    expect(saved).toHaveBeenCalledTimes(1)
    // 下一次请求经 transform 直接投影到同一份，不再调摘要模型
    expect(JSON.stringify(await compact(messages))).toBe(JSON.stringify(projected))
    expect(generateSummary).toHaveBeenCalledTimes(1)
  })

  it('队员接活前压历史：不用先过 transform，压完的检查点后续请求直接用', async () => {
    generateSummary.mockReset().mockResolvedValue({ ok: true, value: '前几件活' })
    const saved = vi.fn(async () => undefined)
    const compact = createAutoCompact({
      ...deps(10_000_000),
      hashMessages: (messages) => `${messages.length}`,
      checkpoint: { save: saved }
    })
    const messages = longHistory()

    expect(await compact.compactHistory(messages)).toBe(true)
    expect(saved).toHaveBeenCalledTimes(1)

    messages.push(msg('user', '新的活'))
    const projected = await compact(messages)
    expect(String((projected[0] as { content: string }).content)).toContain('前几件活')
    expect(projected.at(-1)).toBe(messages.at(-1))
    expect(generateSummary).toHaveBeenCalledTimes(1)
  })

  it('队员接活：摘要外的原文没攒够两倍保留量就不重压，攒够了才压', async () => {
    generateSummary.mockReset().mockResolvedValue({ ok: true, value: '前几件活' })
    const saved = vi.fn(async () => undefined)
    const compact = createAutoCompact({
      ...deps(1_000_000),
      hashMessages: (messages) => `${messages.length}`,
      checkpoint: {
        initial: {
          contextEpoch: 1,
          summary: '前几件活',
          cutIndex: 2,
          sourceHash: '2',
          createdAt: 1
        },
        save: saved
      }
    })
    // 一条 1 万 token。前两条已在摘要里，后面 4 万：超过保留的 2.4 万，不到 4.8 万
    const messages = [0, 1, 2, 3, 4, 5].map((i) => bigMsg(i % 2 ? 'assistant' : 'user', 40_000))
    expect(await compact.compactHistory(messages)).toBe(false)
    expect(generateSummary).not.toHaveBeenCalled()

    messages.push(bigMsg('user', 40_000))
    expect(await compact.compactHistory(messages)).toBe(true)
    expect(saved).toHaveBeenCalledWith(expect.objectContaining({ contextEpoch: 2 }))
  })

  it('历史没超出保留的那段就不压', async () => {
    generateSummary.mockReset().mockResolvedValue({ ok: true, value: '摘要' })
    const compact = createAutoCompact(deps(10_000_000))
    expect(await compact.compactHistory([msg('user', '上一件活'), msg('assistant', '交了')])).toBe(
      false
    )
    expect(generateSummary).not.toHaveBeenCalled()
  })

  it('还没见过历史、或摘要失败时返回 undefined，交给调用方照常报错', async () => {
    generateSummary.mockReset().mockResolvedValue({ ok: false, error: new Error('厂商 500') })
    const compact = createAutoCompact(deps(10_000_000))

    expect(await compact.compactForOverflow()).toBeUndefined()
    await compact(longHistory())
    expect(await compact.compactForOverflow()).toBeUndefined()
    expect(generateSummary).toHaveBeenCalled()
  })
})
