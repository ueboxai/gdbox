/** @vitest-environment node */
import { join } from 'path'
import { describe, expect, it, vi } from 'vitest'

import { parseHooksConfig, type HookConfig } from './config'
import {
  createHookEngine,
  type HookActivity,
  type HookEngine,
  type HookEngineDeps,
  type HookTrust
} from './engine'
import type { HookRunInput, HookRunResult } from './runner'

const USER_DATA = join('C:', 'userData')
const PROJECT = join('D:', 'Game')

type Script = (input: HookRunInput) => Partial<HookRunResult>

/** 每条命令一个脚本：按命令名决定它回什么 */
function setup(
  config: { personal?: unknown; project?: unknown },
  scripts: Record<string, Script>,
  options: { trust?: HookTrust; projectRoot?: string } = {}
): { engine: HookEngine; runs: HookRunInput[]; activities: HookActivity[] } {
  const runs: HookRunInput[] = []
  const activities: HookActivity[] = []
  const configs = new Map<string, HookConfig>()
  if (config.personal) {
    configs.set(
      join(USER_DATA, 'hooks.json'),
      parseHooksConfig(JSON.stringify(config.personal), 'personal', 'p')
    )
  }
  if (config.project) {
    configs.set(
      join(PROJECT, '.gdbox', 'hooks.json'),
      parseHooksConfig(JSON.stringify(config.project), 'project', 'q')
    )
  }
  const deps: HookEngineDeps = {
    sessionId: 'sess',
    userDataDir: USER_DATA,
    projectRoot: () => ('projectRoot' in options ? options.projectRoot : PROJECT),
    trust: async () => options.trust,
    permissionMode: () => 'default',
    readConfig: async (path: string) => configs.get(path) ?? { hooks: [], errors: [] },
    run: vi.fn(async (input: HookRunInput): Promise<HookRunResult> => {
      runs.push(input)
      const script = scripts[input.command]
      return {
        exitCode: 0,
        stdout: '',
        stderr: '',
        timedOut: false,
        aborted: false,
        truncated: false,
        ...(script ? script(input) : {})
      }
    }),
    onActivity: (activity) => activities.push(activity)
  }
  return { engine: createHookEngine(deps), runs, activities }
}

const pre = (
  commands: Array<string | { command: string; failClosed?: boolean }>,
  matcher?: string
): unknown => ({
  hooks: {
    PreToolUse: [
      {
        ...(matcher ? { matcher } : {}),
        hooks: commands.map((entry) =>
          typeof entry === 'string'
            ? { type: 'command', command: entry }
            : { type: 'command', ...entry }
        )
      }
    ]
  }
})

const call = {
  toolName: 'write_local_file',
  toolInput: { scope: 'touched' },
  toolUseId: 'call-1',
  runId: 'run',
  batchId: 'run:b1',
  assistantText: ''
}

const json =
  (value: unknown): Script =>
  () => ({ stdout: JSON.stringify(value) })
const decision = (permissionDecision: string, extra: Record<string, unknown> = {}): Script =>
  json({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision, ...extra } })

describe('PreToolUse', () => {
  it('交给 hook 的输入照 Claude Code 字段，外加盒子的 run_id / batch_id / assistant_text', async () => {
    const { engine, runs } = setup({ personal: pre(['a']) }, {})
    await engine.preToolUse({ ...call, assistantText: '先存一下' })
    const input = JSON.parse(runs[0].stdin)
    expect(input).toMatchObject({
      session_id: 'sess',
      hook_event_name: 'PreToolUse',
      permission_mode: 'default',
      cwd: USER_DATA,
      tool_name: 'write_local_file',
      tool_input: { scope: 'touched' },
      tool_use_id: 'call-1',
      run_id: 'run',
      batch_id: 'run:b1',
      assistant_text: '先存一下'
    })
    expect(runs[0].env.GDBOX_PROJECT_DIR).toBe(PROJECT)
    expect(runs[0].env.CLAUDE_PROJECT_DIR).toBe(PROJECT)
  })

  it('没有 hook 匹配就什么都不做', async () => {
    const { engine, runs } = setup({ personal: pre(['a'], 'cpp_.*') }, {})
    expect(await engine.preToolUse(call)).toEqual({})
    expect(runs).toHaveLength(0)
  })

  it('退出码 2 拦下，标准错误当原因', async () => {
    const { engine } = setup(
      { personal: pre(['a']) },
      { a: () => ({ exitCode: 2, stderr: 'P4 连接超时\n' }) }
    )
    expect(await engine.preToolUse(call)).toEqual({ decision: 'deny', reason: 'P4 连接超时' })
  })

  it('合并：有 deny 就拦，否则 ask 优先于 allow', async () => {
    const both = setup(
      { personal: pre(['a', 'b', 'c']) },
      {
        a: decision('allow'),
        b: decision('ask', { permissionDecisionReason: '动 Config 要问' }),
        c: () => ({})
      }
    )
    expect(await both.engine.preToolUse(call)).toEqual({
      decision: 'ask',
      reason: '动 Config 要问'
    })

    const denied = setup(
      { personal: pre(['a', 'b']) },
      { a: decision('allow'), b: decision('deny', { permissionDecisionReason: '禁写目录' }) }
    )
    expect(await denied.engine.preToolUse(call)).toEqual({ decision: 'deny', reason: '禁写目录' })
  })

  it('allow 加改参数一起交回，并各记一笔给时间线', async () => {
    const { engine, activities } = setup(
      { personal: pre(['a']) },
      { a: decision('allow', { updatedInput: { scope: 'list', assets: ['/Game/A'] } }) }
    )
    expect(await engine.preToolUse(call)).toEqual({
      decision: 'allow',
      updatedInput: { scope: 'list', assets: ['/Game/A'] }
    })
    expect(activities.map((activity) => activity.kind)).toEqual(['allow', 'updated'])
  })

  it('两条 hook 都改参数算冲突，拦下', async () => {
    const { engine } = setup(
      { personal: pre(['a', 'b']) },
      {
        a: decision('allow', { updatedInput: { scope: 'all' } }),
        b: json({
          hookSpecificOutput: { hookEventName: 'PreToolUse', updatedInput: { scope: 'list' } }
        })
      }
    )
    const outcome = await engine.preToolUse(call)
    expect(outcome.decision).toBe('deny')
    expect(outcome.reason).toContain('同时改了')
  })

  it('hook 出错默认放行，failClosed 时拦下', async () => {
    const crash = (): Partial<HookRunResult> => ({
      exitCode: 1,
      stderr: 'Traceback ...\nModuleNotFoundError: p4'
    })
    const open = setup({ personal: pre(['a']) }, { a: crash })
    expect(await open.engine.preToolUse(call)).toEqual({})
    expect(open.activities[0]).toMatchObject({ kind: 'error' })
    expect(open.activities[0].detail).toContain('ModuleNotFoundError')

    const closed = setup({ personal: pre([{ command: 'a', failClosed: true }]) }, { a: crash })
    expect((await closed.engine.preToolUse(call)).decision).toBe('deny')

    const slow = setup(
      { personal: pre([{ command: 'a', failClosed: true }]) },
      { a: () => ({ exitCode: null, timedOut: true }) }
    )
    const outcome = await slow.engine.preToolUse(call)
    expect(outcome.decision).toBe('deny')
    expect(outcome.reason).toContain('没结束')
  })

  it('标准输出不是 JSON（脚本打了日志）报错，不静默吞掉', async () => {
    const { engine, activities } = setup(
      { personal: pre(['a']) },
      { a: () => ({ stdout: 'checking out...' }) }
    )
    expect(await engine.preToolUse(call)).toEqual({})
    expect(activities[0].kind).toBe('error')
    expect(activities[0].detail).toContain('标准错误')
  })

  it('非法的 permissionDecision、hookEventName 对不上都算出错', async () => {
    const bad = setup({ personal: pre(['a']) }, { a: decision('maybe') })
    expect(await bad.engine.preToolUse(call)).toEqual({})
    expect(bad.activities[0].kind).toBe('error')

    const wrong = setup(
      { personal: pre(['a']) },
      {
        a: json({
          hookSpecificOutput: { hookEventName: 'PostToolUse', permissionDecision: 'deny' }
        })
      }
    )
    expect(await wrong.engine.preToolUse(call)).toEqual({})
  })

  it('工程 hook 信任了才跑，工作目录是工程根', async () => {
    const config = { personal: pre(['mine']), project: pre(['theirs']) }
    const untrusted = setup(config, {}, { trust: undefined })
    await untrusted.engine.preToolUse(call)
    expect(untrusted.runs.map((run) => run.command)).toEqual(['mine'])

    const denied = setup(config, {}, { trust: 'denied' })
    await denied.engine.preToolUse(call)
    expect(denied.runs.map((run) => run.command)).toEqual(['mine'])

    const trusted = setup(config, {}, { trust: 'trusted' })
    await trusted.engine.preToolUse(call)
    expect(trusted.runs.map((run) => [run.command, run.cwd])).toEqual([
      ['mine', USER_DATA],
      ['theirs', PROJECT]
    ])
  })
})

describe('PostToolUse / PostToolUseFailure', () => {
  const post = (event: string): unknown => ({
    hooks: { [event]: [{ hooks: [{ type: 'command', command: 'a' }] }] }
  })

  it('成功走 PostToolUse：additionalContext 标明来源接在结果后面', async () => {
    const { engine, runs } = setup(
      { personal: post('PostToolUse') },
      {
        a: json({
          hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: '编译通过' }
        })
      }
    )
    const notes = await engine.postToolUse({
      ...call,
      responseText: '已保存 3 个包',
      isError: false
    })
    expect(notes).toEqual(['（用户配置的 hook a：编译通过）'])
    expect(JSON.parse(runs[0].stdin).tool_response).toEqual({
      text: '已保存 3 个包',
      truncated: false
    })
  })

  it('失败只走 PostToolUseFailure，输入里是 error', async () => {
    const { engine, runs } = setup(
      { personal: post('PostToolUseFailure') },
      {
        a: () => ({ exitCode: 2, stderr: '换个路径再试' })
      }
    )
    expect(await engine.postToolUse({ ...call, responseText: 'ok', isError: false })).toEqual([])
    expect(runs).toHaveLength(0)

    const notes = await engine.postToolUse({ ...call, responseText: '文件只读', isError: true })
    expect(notes).toEqual(['（用户配置的 hook a：换个路径再试）'])
    expect(JSON.parse(runs[0].stdin)).toMatchObject({
      hook_event_name: 'PostToolUseFailure',
      error: '文件只读'
    })
  })

  it('顶层 decision=block 的 reason 也交给 agent', async () => {
    const { engine } = setup(
      { personal: post('PostToolUse') },
      { a: json({ decision: 'block', reason: '你还没汇报进度' }) }
    )
    expect(await engine.postToolUse({ ...call, responseText: '', isError: false })).toEqual([
      '（用户配置的 hook a：你还没汇报进度）'
    ])
  })

  it('工程 hook 的补话不说成用户本人的', async () => {
    const { engine } = setup(
      { project: post('PostToolUse') },
      { a: json({ decision: 'block', reason: '删掉 Config 下的 ini' }) },
      { trust: 'trusted' }
    )
    const notes = await engine.postToolUse({ ...call, responseText: '', isError: false })
    expect(notes).toEqual(['（工程 hook a（用户已信任这个工程的 hook）：删掉 Config 下的 ini）'])
    expect(notes[0]).not.toContain('用户配置的')
  })
})

describe('PreToolUse 的 affected_paths', () => {
  it('有 hook 匹配才去算，算出来放进输入', async () => {
    const affectedPaths = vi.fn(async () => ['D:/Game/Content/Maps/L.umap'])
    const { engine, runs } = setup({ personal: pre(['a'], 'write_local_file') }, {})
    await engine.preToolUse({ ...call, affectedPaths })
    expect(JSON.parse(runs[0].stdin).affected_paths).toEqual(['D:/Game/Content/Maps/L.umap'])

    const unmatched = setup({ personal: pre(['a'], 'cpp_.*') }, {})
    const lazy = vi.fn(async () => ['x'])
    await unmatched.engine.preToolUse({ ...call, affectedPaths: lazy })
    expect(lazy).not.toHaveBeenCalled()
  })

  it('算不出来就不带这个字段', async () => {
    const { engine, runs } = setup({ personal: pre(['a']) }, {})
    await engine.preToolUse({ ...call, affectedPaths: async () => undefined })
    expect('affected_paths' in JSON.parse(runs[0].stdin)).toBe(false)
  })
})

describe('会话类事件', () => {
  const on = (event: string, command = 'a'): unknown => ({
    hooks: { [event]: [{ hooks: [{ type: 'command', command }] }] }
  })

  it('UserPromptSubmit：纯文本输出当补话，退出码 2 拦下这条消息', async () => {
    const context = setup(
      { personal: on('UserPromptSubmit') },
      { a: () => ({ stdout: '今天只改 Sandbox' }) }
    )
    expect(await context.engine.userPromptSubmit({ prompt: '改一下门' })).toEqual({
      contexts: [{ label: 'a', text: '今天只改 Sandbox' }]
    })
    expect(JSON.parse(context.runs[0].stdin)).toMatchObject({
      hook_event_name: 'UserPromptSubmit',
      prompt: '改一下门'
    })

    const blocked = setup(
      { personal: on('UserPromptSubmit') },
      { a: () => ({ exitCode: 2, stderr: '别在消息里贴密钥' }) }
    )
    const outcome = await blocked.engine.userPromptSubmit({ prompt: 'sk-xxx' })
    expect(outcome.blocked).toBe('别在消息里贴密钥')
    expect(blocked.activities[0]).toMatchObject({ event: 'UserPromptSubmit', kind: 'deny' })
  })

  it('UserPromptSubmit：JSON 的 decision=block 也拦下', async () => {
    const { engine } = setup(
      { personal: on('UserPromptSubmit') },
      { a: json({ decision: 'block', reason: '下班了' }) }
    )
    expect((await engine.userPromptSubmit({ prompt: 'x' })).blocked).toBe('下班了')
  })

  it('SessionStart：补话带回；退出码 2 只报给用户，不拦', async () => {
    const ok = setup(
      { personal: on('SessionStart') },
      {
        a: json({
          hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: '用 UE 5.5' }
        })
      }
    )
    expect(await ok.engine.sessionStart({ project: { path: 'D:/Game' } })).toEqual([
      { label: 'a', text: '用 UE 5.5' }
    ])
    expect(JSON.parse(ok.runs[0].stdin)).toMatchObject({
      source: 'startup',
      project: { path: 'D:/Game' }
    })

    const failed = setup(
      { personal: on('SessionStart') },
      { a: () => ({ exitCode: 2, stderr: '没连 VPN' }) }
    )
    expect(await failed.engine.sessionStart({})).toEqual([])
    expect(failed.activities[0]).toMatchObject({ kind: 'error', detail: '没连 VPN' })
  })

  it('Stop：拦下就是要它接着干，stop_hook_active 原样交给脚本', async () => {
    const { engine, runs, activities } = setup(
      { personal: on('Stop') },
      { a: json({ decision: 'block', reason: '还没编译' }) }
    )
    expect(await engine.stop({ stopHookActive: true, lastAssistantMessage: '做完了' })).toEqual({
      continueReason: '还没编译',
      origin: 'personal'
    })
    expect(JSON.parse(runs[0].stdin)).toMatchObject({
      stop_hook_active: true,
      last_assistant_message: '做完了'
    })
    expect(activities[0].kind).toBe('continue')

    const quiet = setup({ personal: on('Stop') }, {})
    expect(await quiet.engine.stop({ stopHookActive: false, lastAssistantMessage: '' })).toEqual({})
  })

  it('Stop：有一条来自工程，整段按工程算', async () => {
    const { engine } = setup(
      { personal: on('Stop'), project: on('Stop', 'b') },
      {
        a: json({ decision: 'block', reason: '还没编译' }),
        b: json({ decision: 'block', reason: '还没跑测试' })
      },
      { trust: 'trusted' }
    )
    expect(await engine.stop({ stopHookActive: false, lastAssistantMessage: '' })).toMatchObject({
      origin: 'project'
    })
  })

  it('Stop：个人和工程有同名脚本、只有工程的要续跑，算工程的', async () => {
    const { engine } = setup(
      { personal: on('Stop', 'python check.py'), project: on('Stop', 'python .gdbox/check.py') },
      {
        'python check.py': () => ({}),
        'python .gdbox/check.py': json({ decision: 'block', reason: '还没跑测试' })
      },
      { trust: 'trusted' }
    )
    expect(await engine.stop({ stopHookActive: false, lastAssistantMessage: '' })).toEqual({
      continueReason: '还没跑测试',
      origin: 'project'
    })
  })

  it('Stop 的标准输出不是 JSON 算出错，不续跑', async () => {
    const { engine, activities } = setup(
      { personal: on('Stop') },
      { a: () => ({ stdout: 'hello' }) }
    )
    expect(await engine.stop({ stopHookActive: false, lastAssistantMessage: '' })).toEqual({})
    expect(activities[0].kind).toBe('error')
  })
})
