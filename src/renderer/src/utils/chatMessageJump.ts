import { ref } from 'vue'

/**
 * 「打开这个对话并滚到这条消息」。
 *
 * 搜索框只管导航，对话页挂载、消息读出来之后才能滚，所以先记在这里，
 * 由对话页（`Welcome.vue`）对上 sid 后取走。
 */
export const pendingMessageJump = ref<{ sid: string; messageId: string } | null>(null)

export function requestMessageJump(sid: string, messageId: string): void {
  pendingMessageJump.value = { sid, messageId }
}
