import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { defineComponent, h, nextTick } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import type { AgentQuestionItem } from '@core/shared/agentQuestion'
import type {
  ReferenceCandidate,
  WorkspaceRequest,
  WorkspaceResult
} from '@core/shared/referenceBoard'
import { useReferenceWorkspace } from '@renderer/store/modules/referenceWorkspace'
import BoardCanvas from './BoardCanvas.vue'

const api = vi.hoisted(() => ({
  run: vi.fn<(r: WorkspaceRequest) => Promise<WorkspaceResult>>(),
  onProgress: vi.fn(() => () => undefined),
  paths: vi.fn(() => [])
}))
vi.mock('@renderer/api/referenceWorkspace', () => ({ referenceWorkspaceAPI: api }))
vi.mock('./media', async (original) => ({
  ...(await original<typeof import('./media')>()),
  measureRatio: async () => 1.5
}))

const item = (id: string, extra: Partial<ReferenceCandidate> = {}): ReferenceCandidate => ({
  id,
  title: id,
  kind: 'image',
  origin: 'local',
  source: `C:/${id}.png`,
  ...extra
})
const composer = defineComponent({
  name: 'BoardComposer',
  setup: (_props, { expose }) => {
    expose({ focus: () => undefined, pickFiles: () => undefined })
    return () => h('div')
  }
})
let desk: ReturnType<typeof useReferenceWorkspace>
let wrapper: VueWrapper
beforeEach(async () => {
  setActivePinia(createPinia())
  api.run.mockReset().mockResolvedValue({})
  desk = useReferenceWorkspace()
  await desk.load()
  HTMLElement.prototype.setPointerCapture = () => undefined
})
afterEach(() => wrapper?.unmount())

async function show(question?: AgentQuestionItem): Promise<void> {
  wrapper = mount(BoardCanvas, {
    props: { web: false, incoming: false, question },
    attachTo: document.body,
    global: {
      mocks: { t: (k: string) => k },
      stubs: { BoardComposer: composer, BoardTile: true, AppDropdown: true }
    }
  })
  await flushPromises()
}
async function click(id?: string, keys = {}): Promise<void> {
  const target = wrapper.get(id ? `[data-tile="${id}"]` : '.stage')
  await target.trigger('pointerdown', { button: 0, buttons: 1, pointerId: 1, ...keys })
  await target.trigger('pointerup', { button: 0, pointerId: 1 })
}
async function move(id: string, by: number): Promise<void> {
  const target = wrapper.get(`[data-tile="${id}"]`)
  const at = { button: 0, buttons: 1, pointerId: 1, clientY: 0 }
  await target.trigger('pointerdown', { ...at, clientX: 0 })
  await target.trigger('pointermove', { ...at, clientX: by })
  await target.trigger('pointerup', { ...at, clientX: by })
}
const key = (name: string, extra = {}): void => {
  document.dispatchEvent(new KeyboardEvent('keydown', { key: name, ...extra }))
}
const receive = (list: ReferenceCandidate[]): number =>
  (wrapper.vm as unknown as { receive: (l: ReferenceCandidate[]) => number }).receive(list)
const picks = (): string[] => (desk.view.retained ?? []).map((pick) => pick.id)

describe('自动收集', () => {
  const groups = [
    { name: '远景', look: '' },
    { name: '特写', look: '' }
  ]
  const plan = { must: [], groups, queries: [0, 1].map((group) => ({ group, query: 'q' + group })) }
  const web = (id: string, direction: string): ReferenceCandidate => ({
    ...item(id, { source: 'https://example.com/' + id, origin: 'web' }),
    id: id.padEnd(36, '0'),
    direction
  })
  let batch = 0
  let hold: Promise<void> | undefined
  beforeEach(() => {
    batch = 0
    hold = undefined
    api.run.mockImplementation(async (request: WorkspaceRequest) => {
      if (request.action === 'gatherPlan') return { plan, query: request.goal }
      if (request.action !== 'gather') return {}
      const name = groups[request.query.group].name
      const start = batch
      batch += 8
      if (request.query.group) await hold
      return { seen: 30, items: Array.from({ length: 8 }, (_, n) => web('g' + (start + n), name)) }
    })
  })
  const directions = (): number[] =>
    groups.map(({ name }) => desk.active.items.filter((i) => i.direction === name).length)
  const begin = async (): Promise<void> => {
    wrapper.getComponent(composer).vm.$emit('gather', '雨夜')
    await flushPromises()
  }

  it('收来的图按方向排在原有内容下面，撤销一次全部退回', async () => {
    desk.active.items = [item('a')]
    await show()
    await begin()
    await flushPromises()
    expect(directions()).toEqual([8, 8])
    const places = desk.active.layout!
    const old = places.a
    expect(
      desk.active.items.slice(1).every(({ id }) => places[id].y > old.y + old.w / old.ratio)
    ).toBe(true)
    expect(wrapper.findAll('.label.name').map((l) => l.text())).toEqual(['远景', '特写'])
    expect(wrapper.findAll('.tile.wait')).toHaveLength(0)
    await wrapper.findAll('.label.name')[1].trigger('click')
    expect(picks()).toHaveLength(8)
    key('z', { ctrlKey: true })
    key('z', { ctrlKey: true })
    expect(desk.active.items.map((i) => i.id)).toEqual(['a'])
    await nextTick()
    expect(wrapper.find('.results').exists()).toBe(false)
  })
  it('收集期间做的别的操作单独撤销，收来的图还在', async () => {
    desk.active.items = [item('a')]
    await show()
    let go!: () => void
    hold = new Promise((resolve) => (go = resolve))
    await begin()
    expect(wrapper.findAll('.tile.wait')).toHaveLength(8)
    await click('a')
    go()
    await flushPromises()
    await flushPromises()
    key('z', { ctrlKey: true })
    expect(picks()).toEqual([])
    expect(directions()).toEqual([8, 8])
    expect(desk.active.items.every(({ id }) => desk.active.layout?.[id])).toBe(true)
  })
  it('放大看图时收来的图，撤销后不会变成两份', async () => {
    desk.active.items = [item('a')]
    await show()
    let go!: () => void
    hold = new Promise((resolve) => (go = resolve))
    await begin()
    await click('a')
    key('f')
    go()
    await flushPromises()
    await flushPromises()
    // 特写已经在板上、还没排。这时的操作记下的快照里已经有它们
    expect(directions()).toEqual([8, 8])
    key('f')
    await click()
    await flushPromises()
    await flushPromises()
    key('z', { ctrlKey: true })
    const ids = desk.active.items.map((i) => i.id)
    expect(ids).toHaveLength(17)
    expect(new Set(ids).size).toBe(17)
  })
  it('放大看图时从网页收一张再撤销，期间自动收来的图还在', async () => {
    desk.active.items = [item('a')]
    await show()
    let go!: () => void
    hold = new Promise((resolve) => (go = resolve))
    await begin()
    await click('a')
    key('f')
    await flushPromises()
    receive([web('mine', '')])
    go()
    await flushPromises()
    await flushPromises()
    key('z', { ctrlKey: true })
    await flushPromises()
    expect(desk.active.items.some((i) => i.title === 'mine')).toBe(false)
    expect(directions()).toEqual([8, 8])
  })
  it('拖进别的组就改归那一组，拖到外面就不归组，能撤销', async () => {
    await show()
    await begin()
    await flushPromises()
    const [far, near] = groups.map(
      ({ name }) => desk.active.items.find((i) => i.direction === name)!
    )
    const places = desk.active.layout!
    const drag = async (id: string, dx: number, dy: number): Promise<void> => {
      const target = wrapper.get(`[data-tile="${id}"]`)
      const at = { button: 0, buttons: 1, pointerId: 1 }
      const s = Number(/scale\(([\d.]+)/.exec(wrapper.get('.world').attributes('style')!)![1])
      await target.trigger('pointerdown', { ...at, clientX: 0, clientY: 0 })
      await target.trigger('pointermove', { ...at, clientX: dx * s, clientY: dy * s })
      await target.trigger('pointerup', { ...at, clientX: dx * s, clientY: dy * s })
    }
    await drag(far.id, 0, places[near.id].y - places[far.id].y)
    expect(directions()).toEqual([7, 9])
    await drag(far.id, 0, 5000)
    expect(directions()).toEqual([7, 8])
    key('z', { ctrlKey: true })
    expect(directions()).toEqual([7, 9])
  })
})

describe('自己的参考板', () => {
  it('网页上收来的图已经有了或装不下，说明原因', async () => {
    const web = item('a', { source: 'https://example.com/a', origin: 'web', preview: 'C:/a.jpg' })
    desk.active.items = [web]
    await show()
    expect(receive([{ ...web, id: 'b' }])).toBe(0)
    expect(wrapper.emitted('say')?.at(-1)?.[0]).toContain('已在参考板')
    desk.active.items = Array.from({ length: 300 }, (_, n) => item('i' + n))
    expect(receive([web])).toBe(0)
    expect(wrapper.emitted('say')?.at(-1)?.[0]).toContain('已满')
    expect(desk.active.items).toHaveLength(300)
  })
  it('导入时点选了别的图，撤销只取消选择，导入的图还在', async () => {
    desk.active.items = [item('a')]
    await show()
    let done!: (value: WorkspaceResult) => void
    api.run.mockImplementation(async (request) =>
      request.action === 'paste' ? new Promise((resolve) => (done = resolve)) : {}
    )
    const event = new Event('paste', { bubbles: true, cancelable: true })
    const files = [new File(['x'], 'image.png', { type: 'image/png' })]
    Object.assign(event, { clipboardData: { files, getData: () => '' } })
    document.dispatchEvent(event)
    await vi.waitFor(() => expect(done).toBeTruthy())
    await click('a')
    done({ items: [item('new')] })
    await flushPromises()
    expect(desk.active.items).toHaveLength(2)
    key('z', { ctrlKey: true })
    expect(picks()).toEqual([])
    expect(desk.active.items).toHaveLength(2)
    key('z', { ctrlKey: true })
    expect(desk.active.items.map((i) => i.id)).toEqual(['a'])
  })
  it('粘贴的图都没加进来，不会吃掉别的撤销步骤', async () => {
    desk.active.items = [item('a'), item('b')]
    await show()
    let done!: (value: WorkspaceResult) => void
    api.run.mockImplementation(async (request) =>
      request.action === 'paste' ? new Promise((resolve) => (done = resolve)) : {}
    )
    const event = new Event('paste', { bubbles: true, cancelable: true })
    const files = [new File(['x'], 'image.png', { type: 'image/png' })]
    Object.assign(event, { clipboardData: { files, getData: () => '' } })
    document.dispatchEvent(event)
    await vi.waitFor(() => expect(done).toBeTruthy())
    await click('a')
    await click('b', { ctrlKey: true })
    done({ items: [] })
    await flushPromises()
    key('z', { ctrlKey: true })
    expect(picks()).toEqual(['a'])
  })
  it('视频链接没加成，链接还在输入框里', async () => {
    await show()
    api.run.mockImplementation(async (request) => {
      if (request.action === 'search') throw new Error('offline')
      return {}
    })
    const url = 'https://www.bilibili.com/video/BV14L41147JS'
    wrapper.getComponent(composer).vm.$emit('link', url)
    await flushPromises()
    expect(desk.active.note).toBe(url)
    expect(wrapper.emitted('say')).toHaveLength(1)
  })
  it('调整所选的顺序能单独撤销', async () => {
    desk.active.items = [item('a'), item('b')]
    await show()
    await click('a')
    await click('b', { ctrlKey: true })
    wrapper.getComponent(composer).vm.$emit('move', 0, 1)
    expect(picks()).toEqual(['b', 'a'])
    key('z', { ctrlKey: true })
    expect(picks()).toEqual(['a', 'b'])
  })
  it('在输入框里粘贴表格文字不会变成加图', async () => {
    await show()
    const bar = wrapper.getComponent(composer).element as HTMLElement
    const box = document.createElement('textarea')
    bar.append(box)
    const paste = (text: string): Event => {
      const event = new Event('paste', { bubbles: true, cancelable: true })
      const files = [new File(['x'], 'image.png', { type: 'image/png' })]
      Object.assign(event, { clipboardData: { files, getData: () => text } })
      box.dispatchEvent(event)
      return event
    }
    expect(paste('单元格').defaultPrevented).toBe(false)
    expect(paste('').defaultPrevented).toBe(true)
    await flushPromises()
  })
  it('没有位置的图自动排好，互不重叠', async () => {
    desk.active.items = ['a', 'b', 'c'].map((id) => item(id))
    await show()
    expect(Object.keys(desk.active.layout ?? {}).sort()).toEqual(['a', 'b', 'c'])
    expect(wrapper.findAll('[data-tile]')).toHaveLength(3)
  })
  it('单击只选这一张，Shift 和 Ctrl 加减，点空白取消；标注在重新选回来时还在', async () => {
    desk.active.items = [item('a'), item('b'), item('c')]
    await show()
    await click('a')
    await click('b')
    expect(picks()).toEqual(['b'])
    await click('b')
    expect(picks()).toEqual(['b'])
    await click('a', { shiftKey: true })
    await click('c', { ctrlKey: true })
    expect(picks()).toEqual(['b', 'a', 'c'])
    await click('a', { ctrlKey: true })
    expect(picks()).toEqual(['b', 'c'])
    desk.edit({
      retained: desk.active.retained?.map((p) => (p.id === 'b' ? { ...p, uses: ['light'] } : p))
    })
    await click()
    expect(picks()).toEqual([])
    key('z', { ctrlKey: true })
    expect(picks()).toEqual(['b', 'c'])
    await click('a')
    await click('b')
    expect(desk.active.retained?.[0]).toMatchObject({ id: 'b', uses: ['light'] })
  })
  it('拖动已选中的整组一起走，选择不变；拖没选中的就改选它，一次撤销全还原', async () => {
    desk.active.items = [item('a'), item('b'), item('c')]
    await show()
    const before = { ...desk.active.layout }
    const moved = (): string[] =>
      Object.keys(before).filter((id) => desk.active.layout?.[id].x !== before[id].x)
    await click('a')
    await click('b', { shiftKey: true })
    await move('a', 90)
    expect(moved()).toEqual(['a', 'b'])
    expect(picks()).toEqual(['a', 'b'])
    key('z', { ctrlKey: true })
    expect(moved()).toEqual([])
    await move('c', 90)
    expect(moved()).toEqual(['c'])
    expect(picks()).toEqual(['c'])
    key('z', { ctrlKey: true })
    expect(moved()).toEqual([])
    expect(picks()).toEqual(['a', 'b'])
  })
  it('全选、反选不带上排除的和还没留下的', async () => {
    desk.active.items = ['a', 'b', 'c', 'd'].map((id) => item(id))
    desk.edit({ retained: [{ id: 'd', exclude: true, uses: [], note: '' }] })
    await show()
    const chosen = (): string[] =>
      (desk.active.retained ?? []).filter((p) => !p.exclude).map((p) => p.id)
    await click('a')
    key('A', { ctrlKey: true, shiftKey: true })
    expect(chosen()).toEqual(['b', 'c'])
    key('a', { ctrlKey: true })
    expect(chosen()).toEqual(['a', 'b', 'c'])
    expect(desk.active.retained?.find((p) => p.exclude)?.id).toBe('d')
    key('Escape')
    expect(chosen()).toEqual([])
  })
  it('F 放大所选，再按一次回来', async () => {
    desk.active.items = [item('a'), item('b')]
    await show()
    await click('b')
    key('f')
    await flushPromises()
    expect(wrapper.get('[data-tile="b"]').classes()).toContain('top')
    key('f')
    await flushPromises()
    expect(wrapper.get('[data-tile="b"]').classes()).not.toContain('top')
  })
  it('删掉的图能撤销；撤销过后，提示上的「撤销」不再多退一步', async () => {
    desk.active.items = [item('a'), item('b')]
    await show()
    await click('a')
    key('Delete')
    await flushPromises()
    expect(desk.active.items.map((i) => i.id)).toEqual(['b'])
    const [, undo] = wrapper.emitted('say')!.at(-1) as [string, () => void]
    key('z', { ctrlKey: true })
    await flushPromises()
    expect(desk.active.items.map((i) => i.id)).toEqual(['a', 'b'])
    expect(picks()).toEqual(['a'])
    undo()
    expect(desk.active.items).toHaveLength(2)
    // 移出后又点了别的，提示上的「撤销」仍然能找回来
    key('Delete')
    await flushPromises()
    const [, again] = wrapper.emitted('say')!.at(-1) as [string, () => void]
    await click('b')
    again()
    expect(desk.active.items.map((i) => i.id).sort()).toEqual(['a', 'b'])
    expect(picks()).toEqual(['b'])
  })
  it('搜到的图先铺在画布上，点一下才算参考板的内容', async () => {
    desk.active.items = [item('a')]
    await show()
    const found = item(crypto.randomUUID(), { origin: 'web', source: 'https://example.com/1' })
    api.run.mockResolvedValue({ items: [found] })
    wrapper.getComponent(composer).vm.$emit('find', '机甲', 'image')
    await flushPromises()
    await vi.waitFor(() => expect(wrapper.findAll('[data-tile]')).toHaveLength(2))
    expect(desk.active.items).toHaveLength(1)
    await click(found.id)
    expect(desk.active.items.map((i) => i.id)).toEqual(['a', found.id])
    expect(desk.active.layout?.[found.id]).toBeDefined()
    expect(picks()).toEqual([found.id])
    // 撤销就放回搜索结果里
    key('z', { ctrlKey: true })
    expect(desk.active.items).toHaveLength(1)
  })
})

it('撤销记录满了以后，双击看搜到的图也不会留下它', async () => {
  desk.active.items = [item('a'), item('b')]
  await show()
  const found = item(crypto.randomUUID(), { origin: 'web', source: 'https://example.com/1' })
  api.run.mockResolvedValue({ items: [found] })
  wrapper.getComponent(composer).vm.$emit('find', '机甲', 'image')
  await flushPromises()
  await vi.waitFor(() => expect(wrapper.findAll('[data-tile]')).toHaveLength(3))
  for (let n = 0; n < 70; n++) await click(n % 2 ? 'a' : 'b')
  await new Promise((resolve) => setTimeout(resolve, 460))
  await click(found.id)
  await click(found.id)
  await wrapper.get('.stage').trigger('dblclick')
  expect(desk.active.items.map((i) => i.id)).toEqual(['a', 'b'])
  expect(wrapper.get(`[data-tile="${found.id}"]`).classes()).toContain('top')
})

describe('对话里等着确认的参考', () => {
  const ask = (extra: Partial<AgentQuestionItem> = {}): AgentQuestionItem => ({
    sessionId: 's',
    toolCallId: 'call',
    questions: [
      {
        header: '',
        question: '',
        options: [],
        multiSelect: true,
        referenceBoard: { title: '机库', items: [item('I1'), item('I2')] }
      }
    ],
    ...extra
  })
  it('确认时带上选择，要求里的「图1」补上对话认得的编号，并且只答一次', async () => {
    desk.openQuestion(ask())
    await show(ask())
    await click('I2')
    desk.edit({ note: '照图1 的光' })
    await flushPromises()
    const box = wrapper.getComponent(composer)
    box.vm.$emit('decide', 'confirm')
    box.vm.$emit('decide', 'confirm')
    expect(wrapper.emitted('answer')).toHaveLength(1)
    const [decision] = wrapper.emitted('answer')![0] as [{ picks: unknown[]; note: string }]
    expect(decision).toMatchObject({ action: 'confirm', picks: [{ id: 'I2' }] })
    expect(decision.note).toBe('照图1（I2） 的光')
  })
  it('答过的只能看，点图不会改选择', async () => {
    const answered = ask({
      action: 'accept',
      answers: [JSON.stringify({ action: 'confirm', note: '', picks: [{ id: 'I1', uses: [] }] })]
    } as Partial<AgentQuestionItem>)
    desk.openQuestion(answered)
    await show(answered)
    await click('I2')
    expect(wrapper.findAll('.tile.on')).toHaveLength(1)
    expect(wrapper.findComponent(composer).exists()).toBe(false)
    key('Delete')
    expect(wrapper.findAll('[data-tile]')).toHaveLength(2)
  })
})
