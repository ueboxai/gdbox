/**
 * 每条对话上次看到哪儿。
 *
 * 助手页不是 keep-alive 的：切到别的对话或别的标签页，页面实例就销毁了，
 * 存在实例里的滚动位置跟着没了，切回来只能停在最底下。所以放在模块里，跨实例留着。
 *
 * 记的是「视口顶上那条消息 + 它离视口顶多远」，不是 scrollTop：切走期间
 * 这条对话可能还在后台流式输出，底下长出新内容，按 scrollTop 恢复会错位。
 */
export interface ChatScrollAnchor {
  messageId: string
  /** 这条消息的上沿到滚动视口上沿的距离（px），在视口上方为负 */
  offset: number
}

const anchors = new Map<string, ChatScrollAnchor>()

/** 停在最底下时传 null：回来照常在底部 */
export function rememberChatScroll(sid: string, anchor: ChatScrollAnchor | null): void {
  if (!sid) return
  if (anchor) anchors.set(sid, anchor)
  else anchors.delete(sid)
}

export function recallChatScroll(sid: string): ChatScrollAnchor | null {
  return anchors.get(sid) ?? null
}
