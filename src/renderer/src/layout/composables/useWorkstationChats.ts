import { onMounted, onUnmounted, ref, type Ref } from 'vue'

import type { WorkstationView } from '@core/shared/workstation'
import type { ChatSession } from '@renderer/store/modules/chatSessions'
import { workstationAPI } from '@renderer/api/workstation'

/** 工作台会话在对话列表里的 id 前缀：`ChatEntry` 按它打开工作台对话 */
export const WORKSTATION_CHAT_PREFIX = 'ws-'

export function workstationChatId(id: string): string {
  return WORKSTATION_CHAT_PREFIX + id
}

/** 工作台只投影到对话列表，服务器是唯一数据源，不造本地对话记录 */
export function workstationChats(list: readonly WorkstationView[]): ChatSession[] {
  return list.map((item) => ({
    id: workstationChatId(item.id),
    title: item.name,
    createdAt: item.created * 1000,
    updatedAt: item.created * 1000
  }))
}

/** 侧栏一直跟着服务器事件刷新工作台列表；没连服务器时是空的 */
export function useWorkstationChats(): { workstations: Ref<WorkstationView[]> } {
  const workstations = ref<WorkstationView[]>([])
  let generation = 0
  let timer: ReturnType<typeof setTimeout> | null = null
  async function refresh(): Promise<void> {
    const mine = ++generation
    try {
      const state = await workstationAPI.state()
      // 连不上时保留上一次的列表，不把会话从侧栏清掉
      if (mine === generation && !state.offline) workstations.value = state.workstations
    } catch {
      // 一次读取失败不清空列表
    }
  }
  function soon(): void {
    if (timer) clearTimeout(timer)
    timer = setTimeout(() => void refresh(), 400)
  }
  // 侧栏不能因为工作台出问题而整个挂掉：桥不在（独立窗口、测试环境）就不显示工作台
  let off = (): void => {}
  try {
    off = workstationAPI.onEvents(soon)
  } catch {
    // 没有工作台
  }
  onMounted(refresh)
  onUnmounted(() => {
    generation++
    if (timer) clearTimeout(timer)
    off()
  })
  return { workstations }
}
