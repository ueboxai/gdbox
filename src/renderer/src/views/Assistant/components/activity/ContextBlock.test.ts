import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { useChatSessionsStore } from '@renderer/store/modules/chatSessions'
import type { ContextComposition } from '@core/shared/contextComposition'
import ContextBlock from './ContextBlock.vue'

const push = vi.fn()
vi.mock('vue-router', () => ({ useRouter: () => ({ push }) }))

const settings = vi.hoisted(() => ({
  getAutoCompactTokens: vi.fn(),
  setAutoCompactTokens: vi.fn()
}))
vi.mock('@renderer/api/appSettings', () => ({ appSettingsAPI: settings }))
const messageError = vi.hoisted(() => vi.fn())
vi.mock('@renderer/utils/messageManager', () => ({
  message: { error: messageError, warning: vi.fn(), success: vi.fn() }
}))

const composition: ContextComposition = {
  shares: { messages: 0.25, toolResults: 0.15, builtinTools: 0.5, system: 0.1 },
  deferred: { builtin: 0, mcp: 0 },
  lists: {
    builtin: [{ category: 'godot', tools: 38, share: 0.3 }],
    mcp: [],
    skills: [],
    injected: []
  }
}

function seed(tokens = 200_000, withComposition = true): void {
  const store = useChatSessionsStore()
  store.sessions = [
    { id: 'chat-1', title: '', createdAt: 0, updatedAt: 0 }
  ] as unknown as typeof store.sessions
  store.setContextUsage('chat-1', { tokens, contextWindow: 1_000_000, compactAt: 400_000 })
  if (withComposition) store.setContextComposition('chat-1', composition)
}

function mountBlock(props: Record<string, unknown> = {}): ReturnType<typeof mount> {
  return mount(ContextBlock, { props: { chatSid: 'chat-1', ...props } })
}

function button(
  wrapper: ReturnType<typeof mount>,
  text: string
): ReturnType<ReturnType<typeof mount>['find']> {
  return wrapper.findAll('button').find((b) => b.text() === text)!
}

beforeEach(() => {
  setActivePinia(createPinia())
  push.mockClear()
  messageError.mockClear()
  settings.getAutoCompactTokens.mockReset().mockResolvedValue(0)
  settings.setAutoCompactTokens.mockReset().mockResolvedValue(undefined)
})

describe('ContextBlock', () => {
  it('第一次请求之前没有数，整块不出现', () => {
    const store = useChatSessionsStore()
    store.sessions = [
      { id: 'chat-1', title: '', createdAt: 0, updatedAt: 0 }
    ] as unknown as typeof store.sessions
    expect(mountBlock().find('.context-block').exists()).toBe(false)
  })

  it('默认只显示用量、两组小计和距自动压缩的余量，展开明细后组内按大小排', async () => {
    seed()
    const wrapper = mountBlock()
    expect(wrapper.get('.percent').text()).toBe('20.0%')
    expect(wrapper.get('.used-line').text()).toContain('200k / 1M')
    expect(wrapper.get('.summary').text()).toContain('对话内容80k')
    expect(wrapper.get('.summary').text()).toContain('固定内容120k')
    expect(wrapper.get('.remaining').text()).toContain('距自动压缩200k')
    expect(wrapper.find('.breakdown').exists()).toBe(false)
    expect(wrapper.findAll('.bar .seg')).toHaveLength(4)
    const toggle = wrapper.get('.details-toggle')
    expect(toggle.attributes('aria-expanded')).toBe('false')
    await toggle.trigger('click')
    expect(toggle.attributes('aria-expanded')).toBe('true')
    const heads = wrapper.findAll('.group-head').map((h) => h.text())
    expect(heads[0]).toContain('对话内容')
    expect(heads[0]).toContain('80k')
    expect(heads[1]).toContain('固定内容')
    expect(heads[1]).toContain('120k')
    const names = wrapper.findAll('.row:not(.group-head):not(.dim) .name').map((n) => n.text())
    expect(names).toEqual(['消息', '工具结果', '内置工具', '系统提示词'])
    await wrapper.get('.row:not(.group-head)').trigger('mouseenter')
    expect(wrapper.find('.bar .hot').exists()).toBe(true)
    await toggle.trigger('click')
    expect(wrapper.find('.breakdown').exists()).toBe(false)
    expect(wrapper.find('.bar.focus').exists()).toBe(false)
  })

  it('压缩缓冲区和可用空间按压缩线算', async () => {
    seed()
    const wrapper = mountBlock()
    await wrapper.get('.details-toggle').trigger('click')
    const dims = wrapper.findAll('.row.dim').map((r) => r.text())
    expect(dims[0]).toContain('压缩缓冲区')
    expect(dims[0]).toContain('600k')
    expect(dims[1]).toContain('可用空间')
    expect(dims[1]).toContain('200k')
  })

  it('离自动压缩还剩窗口的 5% 时提醒，超过压缩线后不再显示负余量', async () => {
    seed(349_999)
    const wrapper = mountBlock()
    const store = useChatSessionsStore()
    expect(wrapper.find('.high').exists()).toBe(false)
    store.setContextUsage('chat-1', {
      tokens: 350_000,
      contextWindow: 1_000_000,
      compactAt: 400_000
    })
    await wrapper.vm.$nextTick()
    expect(wrapper.get('.remaining').text()).toContain('距自动压缩仅剩50k')
    store.setContextUsage('chat-1', { tokens: 900_000, contextWindow: 1_000_000 })
    await wrapper.vm.$nextTick()
    expect(wrapper.get('.remaining').text()).toBe('已达自动压缩阈值')
    expect(wrapper.get('.bar .buffer').attributes('style')).toContain('10%')
  })

  async function pickThreshold(wrapper: ReturnType<typeof mount>, label: string): Promise<void> {
    await wrapper.get('.threshold button').trigger('click')
    await flushPromises()
    const items = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
    expect(items.map((item) => item.textContent?.trim())).toEqual([
      '自动',
      '100万',
      '50万',
      '40万',
      '30万'
    ])
    items.find((item) => item.textContent?.trim() === label)!.click()
    await flushPromises()
  }

  it('改自动压缩阈值：保存后余量当场按新阈值算', async () => {
    seed()
    const wrapper = mountBlock()
    await flushPromises()
    expect(wrapper.get('.threshold button').text()).toBe('自动')
    await pickThreshold(wrapper, '50万')
    expect(settings.setAutoCompactTokens).toHaveBeenCalledWith(500_000)
    expect(wrapper.get('.threshold button').text()).toBe('50万')
    expect(wrapper.get('.remaining').text()).toContain('距自动压缩300k')
    wrapper.unmount()
  })

  it('阈值没存上时提示，选项和余量不变', async () => {
    settings.setAutoCompactTokens.mockRejectedValue(new Error('disk full'))
    seed()
    const wrapper = mountBlock()
    await flushPromises()
    await pickThreshold(wrapper, '30万')
    expect(messageError).toHaveBeenCalledWith('自动压缩阈值保存失败')
    expect(wrapper.get('.threshold button').text()).toBe('自动')
    expect(wrapper.get('.remaining').text()).toContain('距自动压缩200k')
    wrapper.unmount()
  })

  it('小窗口按主进程较早的压缩线提醒，不等到 80%', () => {
    seed()
    useChatSessionsStore().setContextUsage('chat-1', {
      tokens: 15_000,
      contextWindow: 32_000,
      compactAt: 16_000
    })
    const wrapper = mountBlock()
    expect(wrapper.get('.remaining').text()).toContain('距自动压缩仅剩1.0k')
  })

  it('按需加载的工具不计入摘要，展开说明后与已用量分开显示', async () => {
    seed()
    useChatSessionsStore().setContextComposition('chat-1', {
      ...composition,
      deferred: { builtin: 39000, mcp: 4300 }
    })
    const wrapper = mountBlock()
    expect(wrapper.text()).not.toContain('39k')
    await wrapper.get('.details-toggle').trigger('click')
    expect(wrapper.text()).toContain('未计入当前用量')
    expect(wrapper.text()).toContain('39k')
    expect(wrapper.text()).toContain('4.3k')
    expect(wrapper.get('.used-line').text()).toContain('200k / 1M')
  })

  it('还没有比例时只画总数，不出两组', async () => {
    seed(200_000, false)
    const wrapper = mountBlock()
    expect(wrapper.text()).not.toContain('对话内容')
    expect(wrapper.text()).not.toContain('固定内容')
    await wrapper.get('.details-toggle').trigger('click')
    expect(wrapper.find('.group-head').exists()).toBe(false)
    expect(wrapper.find('.used-plain').exists()).toBe(true)
  })

  // 下面几条是原来「⋯」菜单的规则，挪过来一条没改
  it('跑着的时候压缩、新开对话不能点，侧边提问能点', () => {
    seed()
    const wrapper = mountBlock({ running: true, freshable: true })
    expect(button(wrapper, '压缩').attributes('disabled')).toBeDefined()
    expect(button(wrapper, '新开对话').attributes('disabled')).toBeDefined()
    expect(button(wrapper, '侧边提问').attributes('disabled')).toBeUndefined()
  })

  it('嵌在别的页面里（不可新开对话）时没有「新开对话」', () => {
    seed()
    expect(
      mountBlock()
        .findAll('button')
        .some((b) => b.text() === '新开对话')
    ).toBe(false)
  })

  it('点新开对话、侧边提问发出对应事件', async () => {
    seed()
    const wrapper = mountBlock({ freshable: true })
    await button(wrapper, '新开对话').trigger('click')
    await button(wrapper, '侧边提问').trigger('click')
    expect(wrapper.emitted('fresh-context')).toHaveLength(1)
    expect(wrapper.emitted('side-question')).toHaveLength(1)
  })

  it('内置工具清单按分类列，末尾的「工具设置」跳到设置页工具', async () => {
    seed()
    const wrapper = mountBlock()
    await wrapper.get('.details-toggle').trigger('click')
    await wrapper
      .findAll('.list-head')
      .find((h) => h.text().includes('内置工具'))!
      .trigger('click')
    expect(wrapper.text()).toContain('项目与运行')
    await button(wrapper, '工具设置').trigger('click')
    expect(push).toHaveBeenCalledWith({ path: '/preferences', query: { tab: 'tools' } })
  })

  it('Codex 的对话不给压缩、侧边提问和构成，也不说离自动压缩还有多远', async () => {
    seed(200_000, false)
    useChatSessionsStore().setModel('chat-1', { providerId: 'codex-cli', modelId: 'gpt-x' })
    const wrapper = mountBlock({ freshable: true })
    expect(wrapper.findAll('button').map((b) => b.text())).toEqual(['新开对话'])
    expect(wrapper.get('.remaining').text()).toContain('可用空间')
    await flushPromises()
    expect(wrapper.text()).not.toContain('自动压缩')
  })
})
