import { onBeforeUnmount, onMounted, ref, type Ref } from 'vue'

/** 活动面板的默认宽度，悬浮时恒为这个宽度 */
export const ACTIVITY_PANEL_WIDTH = 300
/** 固定成一列时最窄能拖到多少 */
export const ACTIVITY_PANEL_MIN_WIDTH = 240
/** 聊天区最少留这么宽，再窄消息和输入框就不好用了 */
export const CHAT_MIN_WIDTH = 480

/**
 * 固定成一列还是悬浮：对话区（聊天 + 面板 + 内嵌页面那一整行）扣掉内嵌页面和面板，
 * 聊天区还剩不少于 480 就固定，不然悬浮。纯函数，方便测。
 *
 * 面板自己的状态不参与判断（用户拖过也恒按 300 算），否则固定 → 聊天区变窄 → 悬浮 →
 * 聊天区变宽 → 固定，会来回抖。
 */
export function shouldFloat(shellWidth: number, embeddedWidth: number): boolean {
  if (shellWidth <= 0) return false
  return shellWidth - embeddedWidth - ACTIVITY_PANEL_WIDTH < CHAT_MIN_WIDTH
}

/**
 * 盯着对话区和右侧内嵌页面的宽度，算面板该不该悬浮、悬浮时离右边多远。
 *
 * 内嵌页面（浏览器 / 改动审阅 / 团队）是 `.agent-browser-pane`，会被用户拖宽拖窄、
 * 会出现消失，所以除了 ResizeObserver 还要盯子节点的增删。
 */
export function useActivityLayout(shell: Ref<HTMLElement | null>): {
  floating: Ref<boolean>
  embeddedWidth: Ref<number>
} {
  const floating = ref(false)
  const embeddedWidth = ref(0)
  let resizeObserver: ResizeObserver | undefined
  let mutationObserver: MutationObserver | undefined
  let observedPane: Element | null = null

  function measure(): void {
    const el = shell.value
    if (!el) return
    const pane = el.querySelector(':scope > .agent-browser-pane')
    if (pane !== observedPane) {
      if (observedPane) resizeObserver?.unobserve(observedPane)
      if (pane) resizeObserver?.observe(pane)
      observedPane = pane
    }
    embeddedWidth.value = pane ? pane.getBoundingClientRect().width : 0
    floating.value = shouldFloat(el.getBoundingClientRect().width, embeddedWidth.value)
  }

  onMounted(() => {
    const el = shell.value
    if (!el || typeof ResizeObserver === 'undefined') return
    resizeObserver = new ResizeObserver(() => measure())
    resizeObserver.observe(el)
    mutationObserver = new MutationObserver(() => measure())
    mutationObserver.observe(el, { childList: true })
    measure()
  })

  onBeforeUnmount(() => {
    resizeObserver?.disconnect()
    mutationObserver?.disconnect()
  })

  return { floating, embeddedWidth }
}
