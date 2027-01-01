/** @vitest-environment node */
import { expect, it, vi } from 'vitest'

let projects: object[] = []
vi.mock('../services/project', () => ({
  projectManager: { getInteractiveProjects: () => projects }
}))
vi.mock('../agent-v3/tools/registry', () => ({
  buildAllTools: () => [
    {
      name: 'editor_select',
      unrealBox: { risk: 'mutating' },
      execute: async () => ({ content: [{ type: 'text', text: '选中了' }] })
    },
    { name: 'godot_create_scene', unrealBox: { risk: 'mutating' } }
  ]
}))
const callRequest = vi.fn()
vi.mock('../services', () => ({
  serviceManager: { getWebSocketService: () => ({ callRequest }) }
}))

const { describeFocus, finished, SkyTools } = await import('./tools')

const a = { connectionId: 'a', projectPath: 'H:/A', projectName: 'A', connectedAt: 1 }
const b = { connectionId: 'b', projectPath: 'H:/B', projectName: 'B', connectedAt: 2 }

it('只给一句话一步的工具，改项目内容的不给；没连着就一个都不给', async () => {
  const tools = new SkyTools()
  await tools.load([])
  expect(tools.usage()).toEqual([])
  expect(tools.risk('godot_create_scene', {})).toBeUndefined()
  projects = [a]
  expect(tools.usage().map((tool) => tool.name)).toEqual(['editor_select'])
  projects = []
})

it('现场信息写出打开的场景、选中的节点和文件', () => {
  expect(
    describeFocus({
      editedScene: { path: 'res://main.tscn' },
      selectedNodes: [{ name: 'Body', class: 'Sprite2D', path: 'Player/Body' }],
      selectedNodeCount: 7,
      fileSystem: { selectedFiles: [{ path: 'res://hero.png' }] }
    } as never)
  ).toEqual([
    '正开着场景 res://main.tscn',
    '选中节点 Player/Body（Sprite2D） 等 7 个',
    '文件面板里选中 res://hero.png'
  ])
})

it('聊天绑定 A 后，B 后连接也不能接管，断开只能重连 A', async () => {
  projects = [b, a]
  const tools = new SkyTools('h:\\A')
  expect(new SkyTools().target()).toBeUndefined()
  expect(tools.target()?.connectionId).toBe('a')
  await tools.focus()
  expect(callRequest).toHaveBeenLastCalledWith(
    'editor.get_focus_context',
    {},
    'a',
    1500,
    undefined,
    true
  )
  projects = [b]
  expect(tools.target()).toBeUndefined()
  expect(callRequest).toHaveBeenCalledOnce()
  projects = [b, { ...a, connectionId: 'a2' }]
  expect(tools.target()?.connectionId).toBe('a2')
  projects = []
})

it('同时开着两个工程又没指定：说清楚开着哪几个，不说没连着', async () => {
  projects = [a, b]
  const tools = new SkyTools()
  await expect(tools.focus()).resolves.toContain('同时开着 2 个项目（A、B）')
  projects = []
  await expect(tools.focus()).resolves.toBe('没有连着的 Godot 项目')
})

it('改动有一件没办成就算没做完，只是读取的不受影响', () => {
  expect(finished('mutating', '改了 1 个节点')).toBe(true)
  expect(finished('mutating', '⚠️ 部分完成：1 项成功 / 1 项失败。')).toBe(false)
  expect(finished('destructive', '⚠️ 点名的 1 个目标在场景里没找到')).toBe(false)
  expect(finished('safe', '⚠️ 结果只列了前 50 个')).toBe(true)
})

it('编辑器卡一下断开了：等它连回来再执行；从没连过就直接说', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  const signal = new AbortController().signal
  const tools = new SkyTools()
  await tools.load([])
  await expect(tools.run('editor_select', {}, signal)).resolves.toMatchObject({ ok: false })
  projects = [{ connectionId: 'c', projectPath: 'H:/A', projectName: 'A', connectedAt: 1 }]
  tools.target()
  const [back] = projects
  projects = []
  setTimeout(() => (projects = [back]), 300)
  await expect(tools.run('editor_select', {}, signal)).resolves.toMatchObject({
    ok: true,
    detail: '选中了'
  })
  vi.useRealTimers()
})
