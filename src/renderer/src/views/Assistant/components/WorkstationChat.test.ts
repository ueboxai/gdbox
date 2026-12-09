import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, expect, it, vi } from 'vitest'

import type { WorkstationEvent } from '@core/shared/workstation'
import { workstationAPI } from '@renderer/api/workstation'
import WorkstationChat from './WorkstationChat.vue'

let push: ((events: WorkstationEvent[]) => void) | null = null

vi.mock('@renderer/api/workstation', () => ({
  workstationAPI: {
    state: vi.fn(),
    history: vi.fn(),
    send: vi.fn(),
    stop: vi.fn(),
    decide: vi.fn(),
    onEvents: vi.fn((handler: (events: WorkstationEvent[]) => void) => {
      push = handler
      return () => (push = null)
    })
  }
}))
vi.mock('vue-router', () => ({
  useRoute: () => ({ fullPath: '/dev-assistant?sid=ws-w1' }),
  useRouter: () => ({ push: vi.fn() })
}))
vi.mock('@renderer/hooks/useProjects', () => ({
  useProjects: () => ({ importByFilePath: vi.fn() })
}))
vi.mock('./MarkdownRenderer.vue', () => ({
  default: { props: ['content'], template: '<div class="md">{{ content }}</div>' }
}))

function ev(
  seq: number,
  kind: string,
  task: string,
  data: Record<string, unknown> = {}
): WorkstationEvent {
  return { seq, workstation: 'w1', task, kind, data, created: seq }
}

beforeEach(() => {
  setActivePinia(createPinia())
  vi.mocked(workstationAPI.state).mockResolvedValue({
    connected: true,
    serverUrl: 'https://ws',
    deviceName: 'pc',
    workstations: [],
    devices: []
  })
  vi.mocked(workstationAPI.send).mockResolvedValue({ ok: true, data: { id: 'x' } })
  vi.mocked(workstationAPI.stop).mockResolvedValue({ ok: true, data: { status: 'stopping' } })
  vi.mocked(workstationAPI.decide).mockResolvedValue({
    ok: true,
    data: { status: 'approved', first: true }
  })
})

async function open(events: WorkstationEvent[]): Promise<VueWrapper> {
  vi.mocked(workstationAPI.history).mockResolvedValue({ ok: true, data: { events, cursor: 0 } })
  const view = mount(WorkstationChat, { props: { workstationId: 'w1' } })
  await flushPromises()
  return view
}

it('shows the history, and a message sent while running steers the running task', async () => {
  const view = await open([
    ev(1, 'task.queued', 't1', { text: '做一个关卡' }),
    ev(2, 'task.started', 't1'),
    ev(3, 'task.progress', 't1', { kind: 'tool', tool: 'godot_check' })
  ])
  expect(view.text()).toContain('做一个关卡')
  expect(view.text()).toContain('godot_check')
  await view.get('textarea').setValue('背景换成夜晚')
  await view.get('textarea').trigger('keydown', { key: 'Enter' })
  await flushPromises()
  expect(workstationAPI.send).toHaveBeenCalledWith('w1', '背景换成夜晚', true)
  expect((view.get('textarea').element as HTMLTextAreaElement).value).toBe('')
  view.unmount()
})

it('live events append, and once the work is done a new message does not steer', async () => {
  const view = await open([ev(1, 'task.queued', 't1', { text: 'x' }), ev(2, 'task.started', 't1')])
  push?.([
    ev(3, 'task.done', 't1', { reply: '做好了' }),
    { ...ev(9, 'task.queued', 'o'), workstation: 'other' }
  ])
  await flushPromises()
  expect(view.find('.md').text()).toBe('做好了')
  await view.get('textarea').setValue('下一件')
  await view.get('textarea').trigger('keydown', { key: 'Enter' })
  await flushPromises()
  expect(workstationAPI.send).toHaveBeenLastCalledWith('w1', '下一件', false)
  view.unmount()
})

it('what the user typed while a message was being sent is not cleared', async () => {
  const view = await open([])
  let answer: (value: { ok: true; data: { id: string } }) => void = () => undefined
  vi.mocked(workstationAPI.send).mockReturnValue(new Promise((r) => (answer = r)))
  await view.get('textarea').setValue('第一句')
  await view.get('textarea').trigger('keydown', { key: 'Enter' })
  await view.get('textarea').setValue('第二句写到一半')
  answer({ ok: true, data: { id: 't1' } })
  await flushPromises()
  expect((view.get('textarea').element as HTMLTextAreaElement).value).toBe('第二句写到一半')
  view.unmount()
})

it('answers a pending approval and stops the running task', async () => {
  const view = await open([
    ev(1, 'task.queued', 't1', { text: 'x' }),
    ev(2, 'task.started', 't1'),
    ev(3, 'approval.requested', 't1', {
      approval: 'a1',
      tool: 'publish_web',
      summary: 'p',
      detail: { args: '{}' },
      allowAlways: false
    })
  ])
  const buttons = view.findAll('.approval .app-button')
  expect(buttons).toHaveLength(2)
  await buttons[0].trigger('click')
  expect(workstationAPI.decide).toHaveBeenCalledWith('a1', 'approve')
  await view.findAll('.composer .app-button')[0].trigger('click')
  expect(workstationAPI.stop).toHaveBeenCalledWith('t1')
  view.unmount()
})

it('when signed out there is no composer', async () => {
  vi.mocked(workstationAPI.history).mockResolvedValue({ ok: false, error: 'loggedOut' })
  const view = mount(WorkstationChat, { props: { workstationId: 'w1' } })
  await flushPromises()
  expect(view.find('textarea').exists()).toBe(false)
  view.unmount()
})

it('an event pushed while the history is loading is kept', async () => {
  type History = Awaited<ReturnType<typeof workstationAPI.history>>
  let resolve!: (value: History) => void
  vi.mocked(workstationAPI.history).mockReturnValue(new Promise<History>((r) => (resolve = r)))
  const view = mount(WorkstationChat, { props: { workstationId: 'w1' } })
  await flushPromises()
  push?.([ev(5, 'task.queued', 't2', { text: '刚发的一句' })])
  resolve({
    ok: true,
    data: { events: [ev(1, 'task.queued', 't1', { text: '旧的一句' })], cursor: 1 }
  })
  await flushPromises()
  expect(view.text()).toContain('旧的一句')
  expect(view.text()).toContain('刚发的一句')
  view.unmount()
})

it('a stopped task lists the commits it kept', async () => {
  const view = await open([
    ev(1, 'task.queued', 't1', { text: '做一个关卡' }),
    ev(2, 'task.started', 't1'),
    ev(3, 'task.stopped', 't1', { reply: '', kept: ['abc123'], external: ['发布了试玩'] })
  ])
  expect(view.text()).toContain('abc123')
  expect(view.text()).toContain('发布了试玩')
  view.unmount()
})

it('a full first page offers earlier messages, and they load in front', async () => {
  const page = Array.from({ length: 500 }, (_, i) =>
    ev(i + 501, 'task.progress', 't9', { kind: 'tool', tool: `step${i}` })
  )
  const view = await open([ev(500, 'task.queued', 't9', { text: '长任务' }), ...page.slice(1)])
  vi.mocked(workstationAPI.history).mockResolvedValue({
    ok: true,
    data: { events: [ev(10, 'task.queued', 't0', { text: '最早的一句' })], cursor: 10 }
  })
  await view.get('.older').trigger('click')
  await flushPromises()
  expect(workstationAPI.history).toHaveBeenLastCalledWith('w1', 500)
  expect(view.text()).toContain('最早的一句')
  expect(view.find('.older').exists()).toBe(false)
  view.unmount()
})
