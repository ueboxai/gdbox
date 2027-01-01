import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ChatMessage } from '@renderer/store/modules/chatMessages'
import { useChatSessionsStore } from '@renderer/store/modules/chatSessions'
import { fileReviewKey } from '../../composables/useFileReview'
import { paneWidths } from '../../composables/usePaneResize'
import ActivityPanel from './ActivityPanel.vue'

const { getSettings } = vi.hoisted(() => ({ getSettings: vi.fn() }))
vi.mock('@renderer/api/mcp', () => ({ mcpClientAPI: { getSettings } }))
vi.mock('vue-router', () => ({ useRouter: () => ({}) }))

const path = 'D:/Project/Source/Interaction.cpp'
const fileChange = { path, before: 'a', after: 'b', created: false }

function reply(count = 1): ChatMessage {
  const changes = Array.from({ length: count }, (_, i) => ({
    toolName: 'blueprint_add_variable',
    target: `/Game/BP_Door${i}`,
    risk: 'mutating',
    reversible: true,
    failed: i === 0
  }))
  const images = Array.from({ length: count }, (_, i) => `D:/Out/Door${i}.png`)
  const tool = (toolName: string, result: unknown): object => ({
    type: 'tool-result',
    data: { toolName, result }
  })
  return {
    id: 'a',
    role: 'assistant',
    content: '',
    agentProcess: [
      tool('update_plan', { items: [{ content: '改蓝图', status: 'in_progress' }] }),
      tool('edit_file', { fileChange }),
      tool('generate_image', { success: true, image_paths: images })
    ],
    responseMetadata: {
      changes: [
        ...changes,
        { toolName: 'edit_file', target: path, risk: 'mutating', failed: false }
      ]
    }
  } as unknown as ChatMessage
}

function panel(messages: ChatMessage[], review = vi.fn()): ReturnType<typeof mount> {
  return mount(ActivityPanel, {
    props: { chatSid: 'one', messages, running: true },
    global: { stubs: { SessionProjectChip: true }, provide: { [fileReviewKey as symbol]: review } }
  })
}

beforeEach(() => {
  const store = useChatSessionsStore()
  store.sessions = ['one', 'two'].map((id) => ({
    id,
    title: '',
    createdAt: 0,
    updatedAt: 0
  })) as typeof store.sessions
  for (const id of ['one', 'two']) {
    store.setContextUsage(id, { tokens: 20_000, contextWindow: 100_000 })
  }
  getSettings.mockReset().mockResolvedValue({
    statuses: [{ id: 'blender', connected: true, toolCount: 26 }]
  })
})

describe('ActivityPanel', () => {
  it('计划后先显示上下文，再列改动、产出和连接，文件仍可打开审阅', async () => {
    const review = vi.fn()
    const wrapper = panel([reply()], review)
    await flushPromises()
    expect(wrapper.findAll('.block-title').map((h) => h.text())).toEqual([
      '项目',
      '计划',
      '上下文',
      '改动',
      '产出',
      '连接'
    ])
    expect(wrapper.get('.plan-icon').classes()).toContain('icon-spin')
    expect(wrapper.get('.failure').text()).toBe('未生效')
    expect(wrapper.get('.added').text()).toBe('+1')
    expect(wrapper.get('.removed').text()).toBe('−1')
    await wrapper.get('button.line[title="D:/Project/Source/Interaction.cpp"]').trigger('click')
    expect(review).toHaveBeenCalledWith([fileChange], path)
    expect(wrapper.text()).toContain('26 个工具')
  })

  it('没有计划和产出时上下文紧跟项目，连接读取失败不影响摘要', async () => {
    getSettings.mockRejectedValueOnce(new Error('offline'))
    const wrapper = panel([])
    await flushPromises()
    expect(wrapper.findAll('.block-title').map((h) => h.text())).toEqual(['项目', '上下文'])
    expect(wrapper.get('.percent').text()).toBe('20.0%')
  })

  it('长清单各自展开，提示折叠的失败步骤，切换对话后恢复摘要', async () => {
    const wrapper = panel([reply(7)])
    expect(wrapper.findAll('.line.clickable')).toHaveLength(6)
    expect(wrapper.text()).not.toContain('BP_Door0')
    expect(wrapper.text()).not.toContain('Door0.png')
    expect(wrapper.get('.block-head .failure').text()).toBe('1 步失败')
    const [changes, outputs] = wrapper.findAll('.block-head button')
    await changes.trigger('click')
    expect(wrapper.text()).toContain('BP_Door0')
    expect(wrapper.text()).toContain('未生效')
    expect(wrapper.text()).not.toContain('Door0.png')
    await outputs.trigger('click')
    expect(wrapper.text()).toContain('Door0.png')
    await changes.trigger('click')
    expect(wrapper.text()).not.toContain('BP_Door0')
    await wrapper.get('.details-toggle').trigger('click')
    expect(wrapper.find('.breakdown').exists()).toBe(true)
    await wrapper.setProps({ chatSid: 'two' })
    expect(wrapper.find('.breakdown').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('Door0.png')
  })
  it('固定时可以拖宽，给聊天区留够 480，重新打开后宽度还在；悬浮时不能拖', async () => {
    paneWidths.value = {}
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe = vi.fn()
        disconnect = vi.fn()
      }
    )
    const rect = vi
      .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
      .mockReturnValue(new DOMRect(0, 0, 1500, 800))
    const pointer = (target: EventTarget, type: string, x: number): void => {
      target.dispatchEvent(
        new PointerEvent(type, { bubbles: true, clientX: x, pointerId: 1, button: 0 })
      )
    }
    const open = async (): Promise<ReturnType<typeof mount>> => {
      const wrapper = panel([])
      await wrapper.setProps({ embeddedWidth: 600 })
      return wrapper
    }
    const width = (wrapper: ReturnType<typeof mount>): string =>
      (wrapper.element as HTMLElement).style.width

    const first = await open()
    expect(width(first)).toBe('300px')
    pointer(first.get('[role="separator"]').element, 'pointerdown', 600)
    pointer(document, 'pointermove', 0)
    await first.vm.$nextTick()
    expect(width(first)).toBe('420px')
    pointer(document, 'pointermove', 540)
    pointer(document, 'pointerup', 540)
    expect(first.emitted('resizing')).toEqual([[true], [false]])
    first.unmount()

    const second = await open()
    expect(width(second)).toBe('360px')
    await second.setProps({ floating: true })
    expect(width(second)).toBe('')
    expect(second.find('[role="separator"]').exists()).toBe(false)
    second.unmount()
    rect.mockRestore()
    vi.unstubAllGlobals()
    paneWidths.value = {}
  })
})
