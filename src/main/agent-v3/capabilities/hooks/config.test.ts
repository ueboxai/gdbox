/** @vitest-environment node */
import { mkdtemp, rm, writeFile } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, describe, expect, it } from 'vitest'

import {
  DEFAULT_HOOK_TIMEOUT_MS,
  type HookConfig,
  createHookConfigReader,
  hookLabel,
  parseHooksConfig,
  projectRootOf
} from './config'

const parse = (value: unknown): HookConfig =>
  parseHooksConfig(JSON.stringify(value), 'personal', 'hooks.json')

describe('parseHooksConfig', () => {
  it('读 Claude Code 结构，盒子默认 60 秒，failClosed 默认关', () => {
    const { hooks, errors } = parse({
      hooks: {
        PreToolUse: [
          {
            matcher: 'write_local_file|editor_.*',
            hooks: [
              {
                type: 'command',
                command: 'python .gdbox/hooks/git_lfs_lock.py',
                timeout: 30,
                failClosed: true
              }
            ]
          }
        ],
        PostToolUse: [{ hooks: [{ type: 'command', command: 'notify.bat' }] }]
      }
    })
    expect(errors).toEqual([])
    expect(hooks).toHaveLength(2)
    expect(hooks[0]).toMatchObject({
      event: 'PreToolUse',
      timeoutMs: 30_000,
      failClosed: true,
      label: 'git_lfs_lock',
      origin: 'personal'
    })
    expect(hooks[1]).toMatchObject({ timeoutMs: DEFAULT_HOOK_TIMEOUT_MS, failClosed: false })
    expect(hooks[1].matcher).toBeUndefined()
  })

  it('matcher 锚定整段：editor_play 不顺带认 editor_play_scene', () => {
    const { hooks } = parse({
      hooks: {
        PreToolUse: [{ matcher: 'editor_play', hooks: [{ type: 'command', command: 'x' }] }]
      }
    })
    expect(hooks[0].matcher?.test('editor_play')).toBe(true)
    expect(hooks[0].matcher?.test('editor_play_scene')).toBe(false)
  })

  it('* 和空 matcher 都是全部；会话类事件忽略 matcher', () => {
    const { hooks } = parse({
      hooks: {
        PostToolUse: [{ matcher: '*', hooks: [{ type: 'command', command: 'a' }] }],
        Stop: [{ matcher: 'whatever', hooks: [{ type: 'command', command: 'b' }] }]
      }
    })
    expect(hooks.every((hook) => hook.matcher === undefined)).toBe(true)
  })

  it('写错的部分逐条报出来，其余照常生效', () => {
    const { hooks, errors } = parse({
      hooks: {
        BeforeEverything: [],
        PreToolUse: [
          { matcher: '(', hooks: [{ type: 'command', command: 'x' }] },
          {
            hooks: [
              { type: 'prompt', prompt: 'x' },
              { type: 'command', command: '  ' }
            ]
          },
          { hooks: [{ type: 'command', command: 'ok.py' }] }
        ]
      }
    })
    expect(hooks.map((hook) => hook.command)).toEqual(['ok.py'])
    expect(errors).toHaveLength(4)
  })

  it('不是 JSON、没有 hooks 对象都给一句话', () => {
    expect(parseHooksConfig('{', 'personal', 'p').errors[0]).toContain('不是合法的 JSON')
    expect(parse({}).errors[0]).toContain('"hooks"')
  })

  it('带 BOM 的文件也能读（记事本存的）', () => {
    const text = String.fromCharCode(0xfeff) + JSON.stringify({ hooks: {} })
    expect(parseHooksConfig(text, 'personal', 'p').errors).toEqual([])
  })
})

describe('hookLabel', () => {
  it.each([
    ['python .gdbox/hooks/git_lfs_lock.py', 'git_lfs_lock'],
    ['"C:\\Program Files\\Tools\\notify.exe" --done', 'notify'],
    ['node D:/scripts/compile-check.mjs --fast', 'compile-check'],
    ['echo hi', 'echo hi']
  ])('%s → %s', (command, label) => {
    expect(hookLabel(command)).toBe(label)
  })
})

describe('projectRootOf', () => {
  it('project.godot 路径取所在目录，盘根不认', () => {
    expect(projectRootOf(join('D:', 'Game', 'project.godot'))).toBe(join('D:', 'Game'))
    expect(projectRootOf(join('D:', 'work', 'myproject.godot'))).toBe(
      join('D:', 'work', 'myproject.godot')
    )
    expect(projectRootOf(undefined)).toBeUndefined()
  })
})

describe('createHookConfigReader', () => {
  let dir: string | undefined
  afterEach(async () => {
    if (dir) await rm(dir, { recursive: true, force: true })
  })

  it('文件改了下一次就读到新的；没有文件是空配置', async () => {
    dir = await mkdtemp(join(tmpdir(), 'hooks-config-'))
    const path = join(dir, 'hooks.json')
    const read = createHookConfigReader()
    expect((await read(path, 'personal')).hooks).toEqual([])

    await writeFile(
      path,
      JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 'a' }] }] } })
    )
    expect((await read(path, 'personal')).hooks).toHaveLength(1)

    await writeFile(
      path,
      JSON.stringify({
        hooks: {
          Stop: [
            {
              hooks: [
                { type: 'command', command: 'a' },
                { type: 'command', command: 'bb' }
              ]
            }
          ]
        }
      })
    )
    expect((await read(path, 'personal')).hooks).toHaveLength(2)
  })
})
