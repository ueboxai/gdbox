import { defineStore } from 'pinia'
import { computed, reactive } from 'vue'
import type {
  ReferenceCandidate,
  ReferenceKind,
  ReferencePlace,
  SimilarItem
} from '@core/shared/referenceBoard'
import { referenceWorkspaceAPI } from '@renderer/api/referenceWorkspace'
import { useReferenceWorkspace } from './referenceWorkspace'

/** 一次搜索的结果。铺在画布上，留下的才算参考板的内容 */
export interface FoundGroup {
  query: string
  kind: ReferenceKind
  state: 'loading' | 'ready' | 'failed'
  issue?: string
  items: ReferenceCandidate[]
  places: Record<string, ReferencePlace>
  /** 结果从哪里开始往下排 */
  origin: { x: number; y: number }
}

/** 切换参考板、离开页面再回来，没看完的结果还在 */
export const useReferenceFind = defineStore('referenceFind', () => {
  const desk = useReferenceWorkspace()
  const groups = reactive(new Map<string, FoundGroup>())
  const current = computed(() => groups.get(desk.key))
  /** 结果清掉以后还记得，打开网页时接着搜 */
  const queries = reactive(new Map<string, string>())
  const lastQuery = computed(() => queries.get(desk.key))

  async function find(
    request: { query: string; kind: ReferenceKind } | { similar: SimilarItem[] },
    origin: FoundGroup['origin']
  ): Promise<void> {
    const board = desk.key
    groups.set(board, {
      query: 'query' in request ? request.query : '',
      kind: 'kind' in request ? request.kind : 'image',
      state: 'loading',
      items: [],
      places: {},
      origin
    })
    const group = groups.get(board)!
    const stale = (): boolean => groups.get(board) !== group
    try {
      if ('similar' in request) {
        const seen = await referenceWorkspaceAPI.run({
          action: 'similar',
          items: JSON.parse(JSON.stringify(request.similar))
        })
        if (stale()) return
        if (!seen.query) {
          group.state = 'failed'
          group.issue = seen.issue ?? 'failed'
          return
        }
        group.query = seen.query
      }
      queries.set(board, group.query)
      const { items = [] } = await referenceWorkspaceAPI.run({
        action: 'search',
        query: group.query,
        kind: group.kind
      })
      if (stale()) return
      group.items = items
      group.state = items.length ? 'ready' : 'failed'
    } catch {
      if (stale()) return
      group.state = 'failed'
    }
  }
  function clear(board = desk.key): void {
    groups.delete(board)
  }
  return { groups, current, lastQuery, find, clear }
})
