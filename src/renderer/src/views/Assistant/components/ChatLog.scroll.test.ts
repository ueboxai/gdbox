import { describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'

import ChatLog from './ChatLog.vue'

function mountLog(): ReturnType<typeof mount> {
  return mount(ChatLog, {
    props: { messages: [] },
    global: {
      stubs: {
        AIBubble: true,
        UserBubble: true,
        SensitiveActionConfirm: true
      }
    }
  })
}

describe('ChatLog scroll behavior', () => {
  it('uses instant scrolling for streaming updates', () => {
    const wrapper = mountLog()
    const scrollTo = vi.fn()
    const scroller = wrapper.find('.chat-log').element as HTMLElement
    Object.defineProperty(scroller, 'scrollTo', { value: scrollTo, configurable: true })
    ;(
      wrapper.vm as unknown as { scrollToBottom: (options: { behavior: 'auto' }) => void }
    ).scrollToBottom({ behavior: 'auto' })

    expect(scrollTo).toHaveBeenCalledWith({ top: 0, behavior: 'auto' })
  })

  it('keeps smooth scrolling for an explicit user action', () => {
    const wrapper = mountLog()
    const scrollTo = vi.fn()
    const scroller = wrapper.find('.chat-log').element as HTMLElement
    Object.defineProperty(scroller, 'scrollTo', { value: scrollTo, configurable: true })
    ;(wrapper.vm as unknown as { scrollToBottom: () => void }).scrollToBottom()

    expect(scrollTo).toHaveBeenCalledWith({ top: 0, behavior: 'smooth' })
  })
})

describe('ChatLog 切走再切回来的位置', () => {
  type AnchorApi = {
    captureScrollAnchor: () => { messageId: string; offset: number } | null
    restoreScrollAnchor: (anchor: { messageId: string; offset: number }) => boolean
  }

  /** 视口上沿在 y=100；每条消息给一个可改的上下沿 */
  function mountWithLayout(rects: Record<string, { top: number; bottom: number }>): {
    api: AnchorApi
    getScrollTop: () => number
    scroller: HTMLElement
  } {
    const wrapper = mount(ChatLog, {
      props: {
        messages: Object.keys(rects).map((id) => ({ id, role: 'user' as const, content: id }))
      },
      global: { stubs: { AIBubble: true, UserBubble: true } }
    })
    const scroller = wrapper.find('.chat-log').element as HTMLElement
    let scrollTop = 500
    Object.defineProperty(scroller, 'scrollTop', {
      configurable: true,
      get: () => scrollTop,
      set: (v: number) => {
        scrollTop = v
      }
    })
    scroller.getBoundingClientRect = () => ({ top: 100, bottom: 700 }) as DOMRect
    for (const el of scroller.querySelectorAll<HTMLElement>('[data-message-id]')) {
      el.getBoundingClientRect = () => rects[el.dataset.messageId!] as DOMRect
    }
    return { api: wrapper.vm as unknown as AnchorApi, getScrollTop: () => scrollTop, scroller }
  }

  it('记下视口里最靠上的那条消息，完全滚出视口的不算', () => {
    const { api } = mountWithLayout({
      gone: { top: 20, bottom: 90 },
      partial: { top: 80, bottom: 200 },
      below: { top: 200, bottom: 300 }
    })
    expect(api.captureScrollAnchor()).toEqual({ messageId: 'partial', offset: -20 })
  })

  it('停在底部时不记', () => {
    const { api, scroller } = mountWithLayout({ a: { top: 100, bottom: 200 } })
    scroller.scrollTop = 0
    expect(api.captureScrollAnchor()).toBeNull()
  })

  it('把锚点消息挪回原来的位置（翻转布局：scrollTop 变大内容往下走）', () => {
    const { api, getScrollTop } = mountWithLayout({ a: { top: 150, bottom: 300 } })
    expect(api.restoreScrollAnchor({ messageId: 'a', offset: -20 })).toBe(true)
    expect(getScrollTop()).toBe(430)
  })

  it('锚点消息已经不在了就交回给调用方', () => {
    const { api, getScrollTop } = mountWithLayout({ a: { top: 150, bottom: 300 } })
    expect(api.restoreScrollAnchor({ messageId: 'deleted', offset: 0 })).toBe(false)
    expect(getScrollTop()).toBe(500)
  })
})
