import { describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'

import enUS from '@renderer/i18n/locales/en-US'
import zhCN from '@renderer/i18n/locales/zh-CN'

import {
  createAgentControlHandlers,
  describeStartupError,
  describeSteerRejection,
  draftAfterTooLarge,
  isAgentNetworkError,
  startupErrorActionButtons
} from './agentControlHandlers'
import { AGENT_RESUME_ACTION, OPEN_MODEL_SETTINGS_ACTION } from './agentHandlerShared'
import type { AgentModeHandlersDeps } from './agentHandlerShared'

vi.mock('@renderer/utils/messageManager', () => ({
  message: { error: vi.fn(), warning: vi.fn() }
}))

describe('Agent 错误分类', () => {
  it('没有错误码的 Connection error 也识别为网络问题', () => {
    expect(isAgentNetworkError({ message: 'Connection error.' })).toBe(true)
  })

  it('不把普通执行错误误判成网络问题', () => {
    expect(isAgentNetworkError({ message: 'Tool arguments are invalid' })).toBe(false)
  })
})

/**
 * 启动失败（`agent-v3:execute` 直接回 `success: false`）这条路不经过 `getErrorInfo`，
 * 原来是把主进程那句诊断原文原样显示在对话里 —— 于是用户读到
 *
 *     错误: 会话 3f2a8c1e-… 正在执行中。要改方向请用 agent-v3:steer。
 *
 * 一个 uuid 加一个 IPC 通道名，而界面上「改方向」就是在输入框里继续打字。
 */
describe('describeStartupError', () => {
  /*
   * 用真语言包，不用假 t。
   *
   * 这条文案是从表里查出来的（`STARTUP_ERROR_COPY`），不是字面量 `t('...')`，
   * 所以「渲染层用到的 key 两侧都存在」那道门禁（`usedKeyCoverage.test.ts`）
   * 扫不到它 —— 漏配就得在这里被抓住，否则界面上会直接显示 key。
   */
  const t = (key: string): string => {
    const value = key
      .split('.')
      .reduce<unknown>(
        (node, part) => (node as Record<string, unknown> | undefined)?.[part],
        zhCN as unknown
      )
    return typeof value === 'string' ? value : key
  }

  it('认识的码查文案，主进程那句原文不外露', () => {
    const text = describeStartupError(
      { message: '会话 3f2a8c1e-0000 正在执行中', code: 'SESSION_BUSY' },
      t,
      '兜底'
    )
    // 查到的是真文案，不是 key
    expect(text).not.toBe('assistant.agentMode.sessionBusy')
    expect(text).toContain('仍有一轮任务在运行')
    expect(text).not.toContain('3f2a8c1e')
    expect(text).not.toContain('agent-v3')
  })

  /*
   * 两侧都要配上。`criticalPathCoverage` 只守顶层块对齐和「英文包里别混中文」，
   * 单个 key 缺一侧它看不见 —— 缺了的后果是英文用户在这里读到一句中文。
   */
  it('中英两侧都配了文案', () => {
    expect(typeof zhCN.assistant.agentMode.sessionBusy).toBe('string')
    expect(typeof enUS.assistant.agentMode.sessionBusy).toBe('string')
  })

  it('没配模型：文案指向「偏好设置 → 模型」，并挂「打开模型设置」按钮', () => {
    const error = { message: '尚无可用的 AI 模型', code: 'MODEL_NOT_CONFIGURED' }
    expect(describeStartupError(error, t, '兜底')).toContain('偏好设置 → 模型')
    expect(typeof enUS.assistant.agentMode.modelNotConfigured).toBe('string')
    expect(startupErrorActionButtons(error, t)).toEqual([
      { label: '打开模型设置', action: OPEN_MODEL_SETTINGS_ACTION }
    ])
    expect(startupErrorActionButtons({ code: 'SESSION_BUSY' }, t)).toBeUndefined()
  })

  it('消息太长：说明没发出去和怎么办，token 数那句原文不外露', () => {
    const error = {
      message: '这条消息约 1260000 token，超过当前模型一条消息的上限 883616 token，没有发送。',
      code: 'PROMPT_TOO_LARGE'
    }
    const text = describeStartupError(error, t, '兜底')
    expect(text).toContain('未发送')
    expect(text).toContain('附件')
    expect(text).not.toContain('1260000')
    expect(typeof enUS.assistant.agentMode.promptTooLarge).toBe('string')
    expect(startupErrorActionButtons(error, t)).toBeUndefined()
  })

  it('不认识的码退回原文 —— 难看但不丢信息', () => {
    expect(describeStartupError({ message: '磁盘写满了', code: 'WHATEVER' }, t, '兜底')).toBe(
      '磁盘写满了'
    )
  })

  it('文案没配上时也退回原文，不显示 key', () => {
    const noCopy = (key: string): string => key
    expect(
      describeStartupError({ message: '会话正在执行中', code: 'SESSION_BUSY' }, noCopy, '兜底')
    ).toBe('会话正在执行中')
  })

  it('什么都没有时用兜底', () => {
    expect(describeStartupError(undefined, t, '兜底')).toBe('兜底')
    expect(describeStartupError({}, t, '兜底')).toBe('兜底')
  })
})

/**
 * 插话被按码拒绝：同一句拒绝在两条入口下结局不同 ——
 * 输入框那条内容放回了输入框（`restored`），排队那条留在队列里照发
 * （`queued`）。一律「插话失败」会把留在队列里那条说成丢了。
 */
describe('draftAfterTooLarge', () => {
  it('取最后一条用户气泡的文字，接在输入框已有的字前面', () => {
    const messages = [
      { role: 'user', content: '旧的一句' },
      { role: 'assistant', content: '回复' },
      { role: 'user', content: [{ type: 'text', text: '很长的日志' }, { type: 'image_url' }] },
      { role: 'assistant', content: '错误：太长' }
    ]
    expect(draftAfterTooLarge(messages, '')).toBe('很长的日志')
    expect(draftAfterTooLarge(messages, '刚打的字')).toBe('很长的日志\n\n刚打的字')
  })

  it('只发了图、没有文字时不动输入框', () => {
    expect(draftAfterTooLarge([{ role: 'user', content: [{ type: 'image_url' }] }], 'x')).toBe(
      undefined
    )
  })
})

describe('describeSteerRejection', () => {
  /*
   * 同 describeStartupError：文案是从表里查的，`usedKeyCoverage` 扫不到
   * 动态 key，用真语言包验，漏配在这里红，不会在界面上显示 key。
   */
  const t = (key: string, params?: Record<string, unknown>): string => {
    const value = key
      .split('.')
      .reduce<unknown>(
        (node, part) => (node as Record<string, unknown> | undefined)?.[part],
        zhCN as unknown
      )
    const text = typeof value === 'string' ? value : key
    return text.replace(/\{(\w+)\}/g, (_match, name: string) =>
      params?.[name] === undefined ? `{${name}}` : String(params[name])
    )
  }

  it('表里每个码两侧都真的配了文案', () => {
    const keys = [
      'assistantInputComposer.steerTurnEndedRestored',
      'assistantInputComposer.steerTurnEndedQueued',
      'assistantInputComposer.steerProjectMismatchRestored',
      'assistantInputComposer.steerProjectMismatchQueued',
      'assistantInputComposer.steerNoProjectRestored',
      'assistantInputComposer.steerNoProjectQueued',
      'assistantInputComposer.steerTooLargeRestored',
      'assistantInputComposer.steerTooLargeQueued',
      'assistantInputComposer.steerOtherProject'
    ]
    for (const key of keys) {
      for (const pack of [zhCN, enUS]) {
        const value = key
          .split('.')
          .reduce<unknown>(
            (node, part) => (node as Record<string, unknown> | undefined)?.[part],
            pack as unknown
          )
        expect(typeof value, `${key} 缺配`).toBe('string')
      }
    }
  })

  it('NOT_RUNNING + 放回输入框：说内容放回去了，不说失败', () => {
    const text = describeSteerRejection({ code: 'NOT_RUNNING' }, 'restored', t)
    expect(text).toContain('放回输入框')
    expect(text).not.toContain('失败')
  })

  it('NOT_RUNNING + 留在队列：说会按排队顺序发出', () => {
    const text = describeSteerRejection({ code: 'NOT_RUNNING' }, 'queued', t)
    expect(text).toContain('排队顺序')
    expect(text).not.toContain('失败')
  })

  /** 消息太长被拒：留在队列里的那条之后还会再被拒一次，不能说「会按排队顺序发出」 */
  it('PROMPT_TOO_LARGE 两条路各说各的，都说明是长度超限', () => {
    const restored = describeSteerRejection({ code: 'PROMPT_TOO_LARGE' }, 'restored', t)
    expect(restored).toContain('长度')
    expect(restored).toContain('放回输入框')

    const queued = describeSteerRejection({ code: 'PROMPT_TOO_LARGE' }, 'queued', t)
    expect(queued).toContain('长度')
    expect(queued).toContain('队列')
    expect(queued).not.toContain('排队顺序发出')
  })

  it('PROJECT_MISMATCH 两条路各说各的，工程名拼进去', () => {
    const result = {
      code: 'PROJECT_MISMATCH',
      errorParams: { snapshotProject: 'GameA', runProject: 'GameB' }
    }

    const restored = describeSteerRejection(result, 'restored', t)
    expect(restored).toContain('GameA')
    expect(restored).toContain('GameB')
    expect(restored).toContain('放回输入框')

    const queued = describeSteerRejection(result, 'queued', t)
    expect(queued).toContain('GameA')
    expect(queued).toContain('GameB')
    expect(queued).not.toContain('放回输入框')
  })

  it('插话抓的工程名是空串时代入「另一个工程」，不把空引号丢给用户', () => {
    const text = describeSteerRejection(
      {
        code: 'PROJECT_MISMATCH',
        errorParams: { snapshotProject: '', runProject: 'GameB' }
      },
      'restored',
      t
    )
    expect(text).toContain('另一个项目')
    expect(text).toContain('GameB')
    expect(text).not.toContain('「」')
  })

  /*
   * runProject 空串 = 这一轮没连着工程（归属的工程没开，或纯对话开跑时
   * 什么都没连），不是「在另一个工程上」—— 主进程按原值回空串，
   * 措辞归渲染层。
   */
  it('这一轮没连着工程时说「未连接工程」，不是「另一个工程」', () => {
    const result = {
      code: 'PROJECT_MISMATCH',
      errorParams: { snapshotProject: 'GameA', runProject: '' }
    }

    const restored = describeSteerRejection(result, 'restored', t)
    expect(restored).toContain('GameA')
    expect(restored).toContain('未连接项目')
    expect(restored).toContain('放回输入框')
    expect(restored).not.toContain('另一个项目')

    const queued = describeSteerRejection(result, 'queued', t)
    expect(queued).toContain('GameA')
    expect(queued).toContain('未连接项目')
    expect(queued).not.toContain('放回输入框')
    expect(queued).not.toContain('另一个项目')
  })

  it('不认识的码、没文案时都返回 undefined —— 调用方退回 steerFailed', () => {
    const noCopy = (key: string): string => key

    expect(describeSteerRejection({ code: 'WHATEVER' }, 'restored', t)).toBeUndefined()
    expect(describeSteerRejection({}, 'restored', t)).toBeUndefined()
    expect(describeSteerRejection(null, 'queued', t)).toBeUndefined()
    expect(describeSteerRejection({ code: 'NOT_RUNNING' }, 'restored', noCopy)).toBeUndefined()
  })
})

/**
 * 余额不足、密钥无效：不改配置必然再错。气泡上不挂「接着跑」，挂「打开模型设置」。
 */
describe('鉴权 / 余额错误的去处', () => {
  const markStopPending = vi.fn()
  function run(error: Record<string, unknown>): Array<{ label: string; action: string }> {
    const replaceTyping = vi.fn()
    const deps = {
      sid: ref('chat-1'),
      chatMsgStore: {
        getMessages: () => [{ id: 'typing-1', role: 'assistant', content: '', status: 'typing' }],
        replaceTyping
      },
      currentAgentProcess: ref([]),
      currentSessionId: ref(''),
      currentAgentController: ref(null),
      currentText: ref(''),
      agentStreamStore: {
        getChatSidByAgentSession: () => 'chat-1',
        getStreamByAgentSession: () => ({ currentTypingId: 'typing-1' }),
        getTypingId: () => 'typing-1',
        markStopPending,
        cleanupStream: vi.fn()
      },
      t: (key: string) => key,
      clearWikiRagState: vi.fn()
    } as unknown as AgentModeHandlersDeps
    void createAgentControlHandlers(deps).handleAgentError(null, {
      sessionId: 'engine-1',
      message: 'x',
      ...error
    } as never)
    return replaceTyping.mock.calls[0][4].actionButtons
  }

  it('401：挂「打开模型设置」', () => {
    expect(run({ statusCode: 401 })).toEqual([
      { label: 'assistant.agentMode.openModelSettings', action: OPEN_MODEL_SETTINGS_ACTION }
    ])
  })

  it('余额不足：挂「打开模型设置」', () => {
    expect(run({ statusCode: 402 })).toEqual([
      { label: 'assistant.agentMode.openModelSettings', action: OPEN_MODEL_SETTINGS_ACTION }
    ])
  })

  it('停止未确认时保留重试停止入口，不提供续跑', () => {
    expect(run({ code: 'CODEX_STOP_UNCONFIRMED' })).toBeUndefined()
    expect(markStopPending).toHaveBeenCalledWith('engine-1')
  })

  it('服务暂时不可用：仍是「接着跑」', () => {
    expect(run({ statusCode: 503 })[0].action).toBe(AGENT_RESUME_ACTION)
  })

  it('按钮文案两侧都配了', () => {
    expect(zhCN.assistant.agentMode.openModelSettings).toBe('打开模型设置')
    expect(typeof enUS.assistant.agentMode.openModelSettings).toBe('string')
  })
})
