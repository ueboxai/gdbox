import {
  computed,
  inject,
  provide,
  reactive,
  watch,
  type ComputedRef,
  type InjectionKey,
  type Ref
} from 'vue'

import type { AgentProcessItem } from '../components/AgentProcessLog.types'
import { buildSubtaskView, type SubtaskLane } from '../components/agentSubtasks'

export type OpenSubtask = (lane: Pick<SubtaskLane, 'id' | 'title'>) => void
const openSubtaskKey: InjectionKey<OpenSubtask> = Symbol('open-subtask')

/** 点一路子任务时在右侧面板打开它。没有右侧面板的地方（小窗）是 undefined */
export function useOpenSubtask(): OpenSubtask | undefined {
  return inject(openSubtaskKey, undefined)
}

export interface SubtaskTab {
  /** `SubtaskLane.id` */
  id: string
  title: string
  running: boolean
}

interface SubtaskTabState {
  tabs: Array<{ id: string; title: string }>
  /** 子任务在面板最前面 */
  active: boolean
  current: string | null
}

/** 按对话各记各的。放在模块里的理由同 `useTeamTab`：页面实例会换，页签不能跟着没 */
const sessions = reactive(new Map<string, SubtaskTabState>())

interface SubtaskSource {
  agentProcess?: AgentProcessItem[]
  status?: string
}

function findLane(messages: ReadonlyArray<SubtaskSource>, id: string): SubtaskLane | undefined {
  for (let i = messages.length - 1; i >= 0; i--) {
    const items = messages[i].agentProcess
    // 先对派出时刻再整条解析：长对话里一条条都解析一遍太贵
    if (!items?.some((item) => item.type === 'tool-call' && id.endsWith(`@${item.timestamp}`))) {
      continue
    }
    const lane = buildSubtaskView(items, messages[i].status === 'done').lanes.find(
      (candidate) => candidate.id === id
    )
    if (lane) return lane
  }
  return undefined
}

/**
 * 右侧面板里的子任务页签，一路一个。
 *
 * 点开的那个在最前面，直到用户点别的页签，或者新打开一次审查；
 * 面板里没有别的东西时，剩下的子任务页签自己到前面。
 */
export function useSubtaskTabs(
  sid: Readonly<Ref<string>>,
  messages: Readonly<Ref<ReadonlyArray<SubtaskSource>>>,
  review: Readonly<Ref<object | undefined>>,
  /** 面板里还有别的页签（审查、团队、网页） */
  hasOthers: () => boolean
): {
  tabs: ComputedRef<SubtaskTab[]>
  /** 在前面的那一路 */
  activeId: ComputedRef<string | null>
  lane: ComputedRef<SubtaskLane | undefined>
  /** 用户点了子任务，它该盖住别的页签 */
  picked: ComputedRef<boolean>
  open: OpenSubtask
  close: (id: string) => void
  blur: () => void
} {
  const state = computed(() => sessions.get(sid.value))
  const lanes = computed(
    () =>
      new Map((state.value?.tabs ?? []).map((tab) => [tab.id, findLane(messages.value, tab.id)]))
  )
  // 那条消息删了、重新生成了，页签跟着消失
  const tabs = computed(() =>
    (state.value?.tabs ?? []).flatMap((tab) => {
      const lane = lanes.value.get(tab.id)
      return lane
        ? [{ id: tab.id, title: lane.title || tab.title, running: lane.status === 'running' }]
        : []
    })
  )
  const picked = computed(() => !!state.value?.active && tabs.value.length > 0)
  const activeId = computed(() => {
    if (tabs.value.length === 0 || (!picked.value && hasOthers())) return null
    return (tabs.value.find((tab) => tab.id === state.value?.current) ?? tabs.value.at(-1))!.id
  })

  function blur(): void {
    if (state.value) state.value.active = false
  }

  watch([sid, review], ([id, next], [previousId, previous]) => {
    if (id === previousId && next && next !== previous) blur()
  })

  return {
    tabs,
    activeId,
    lane: computed(() => (activeId.value ? lanes.value.get(activeId.value) : undefined)),
    picked,
    open: ({ id, title }) => {
      const current = sessions.get(sid.value)
      if (!current) {
        sessions.set(sid.value, { tabs: [{ id, title }], active: true, current: id })
        return
      }
      if (!current.tabs.some((tab) => tab.id === id)) current.tabs.push({ id, title })
      current.active = true
      current.current = id
    },
    close: (id) => {
      const current = sessions.get(sid.value)
      if (!current) return
      current.tabs = current.tabs.filter((tab) => tab.id !== id)
      if (current.tabs.length === 0) sessions.delete(sid.value)
    },
    blur
  }
}

export function provideOpenSubtask(open: OpenSubtask): void {
  provide(openSubtaskKey, open)
}
