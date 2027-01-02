import { defineStore } from 'pinia'
import { computed, reactive, shallowRef } from 'vue'
import type {
  GatherGroup,
  GatherQuery,
  ReferenceBoard,
  ReferenceCandidate,
  ReferencePlace,
  SimilarItem
} from '@core/shared/referenceBoard'
import { referenceWorkspaceAPI } from '@renderer/api/referenceWorkspace'
import { BOARD_LIMIT, useReferenceWorkspace } from './referenceWorkspace'

/** 每个方向一次收几张，正好排一行 */
export const GATHER_SHARE = 8
/** 搜是一个一个来的，同时进行的是看图和取图 */
const WORKERS = 3
const ROUNDS = 3

export interface GatherRun {
  id: string
  goal: string
  state: 'planning' | 'searching' | 'done'
  groups: GatherGroup[]
  /** 每个方向要收到多少张 */
  share: number
  seen: number
  ids: string[]
  /** 合要求、当时名额已满的。下一轮先用它们 */
  spare: ReferenceCandidate[]
  /** 还空着的位置，收到一张少一个 */
  waiting: (ReferencePlace & { group: string })[]
  /** 从哪里开始排、排多宽 */
  origin?: { x: number; y: number; width: number }
  /** 上次排在哪。和现在对不上就是用户挪过，不再动它 */
  placed: Record<string, ReferencePlace>
  /** 停下又继续时，认得出哪一次才是现在的 */
  turn: number
}

/** 自动收集：定方向、搜、筛、归类，没收够就换词再来。离开页面也接着跑 */
export const useReferenceGather = defineStore('referenceGather', () => {
  const desk = useReferenceWorkspace()
  const runs = reactive(new Map<string, GatherRun>())
  const current = computed(() => runs.get(desk.key))
  const running = computed(() => !!current.value && current.value.state !== 'done')
  /** 刚收进来的一批。画布拿去改撤销记录 */
  const arrived = shallowRef<{ board: string; items: ReferenceCandidate[] }>()
  const trouble = shallowRef<{ board: string; issue: string }>()

  function boardOf(key: string): (ReferenceBoard & { id: string }) | undefined {
    return desk.workspace.boards.find((board) => board.id === key)
  }
  function keptOf(key: string, run: GatherRun): ReferenceCandidate[] {
    const ids = new Set(run.ids)
    return boardOf(key)?.items.filter((item) => ids.has(item.id)) ?? []
  }
  /** 每个方向还差几张。用户删掉的会补回来 */
  function needOf(key: string, run: GatherRun): number[] {
    const kept = keptOf(key, run)
    return run.groups.map(({ name }) =>
      Math.max(0, run.share - kept.filter((item) => item.direction === name).length)
    )
  }

  async function drive(key: string, run: GatherRun, similar: SimilarItem[] = []): Promise<void> {
    const turn = ++run.turn
    const over = (): boolean =>
      runs.get(key) !== run || run.turn !== turn || run.state === 'done' || !boardOf(key)
    const before = run.ids.length
    let issue: string | undefined
    let unchecked = false
    try {
      for (let round = 0; round < ROUNDS && !over(); round++) {
        take(key, run, run.spare.splice(0))
        const need = needOf(key, run)
        if (run.groups.length && !need.some(Boolean)) break
        const answer = await referenceWorkspaceAPI.run({
          action: 'gatherPlan',
          run: run.id,
          goal: run.goal,
          items: round ? [] : JSON.parse(JSON.stringify(similar)),
          need
        })
        if (over()) return
        if (!answer.plan) {
          issue = answer.issue ?? 'failed'
          break
        }
        run.goal = answer.query || run.goal
        run.groups = answer.plan.groups
        run.state = 'searching'
        const count = run.ids.length
        const queue = [...answer.plan.queries]
        let failures = 0
        await Promise.all(
          Array.from({ length: WORKERS }, async () => {
            while (queue.length && !over()) {
              try {
                unchecked = (await step(key, run, queue.shift()!, over)) || unchecked
              } catch {
                failures++
              }
            }
          })
        )
        if (over()) return
        if (failures && failures === answer.plan.queries.length) {
          issue = 'failed'
          break
        }
        // 换了词还是一张都没有，再换也一样
        if (round && run.ids.length === count) break
        if ((boardOf(key)?.items.length ?? 0) >= BOARD_LIMIT) {
          issue = 'full'
          break
        }
      }
    } catch {
      issue = 'failed'
    }
    if (over()) return
    run.state = 'done'
    if (!issue && run.ids.length === before) issue = 'nothing'
    if (!issue && unchecked) issue = 'unchecked'
    if (issue) trouble.value = { board: key, issue }
    if (!run.ids.length) runs.delete(key)
  }
  async function step(
    key: string,
    run: GatherRun,
    query: GatherQuery,
    over: () => boolean
  ): Promise<boolean> {
    const need = needOf(key, run)
    if (!need[query.group]) return false
    const {
      items = [],
      seen = 0,
      unchecked
    } = await referenceWorkspaceAPI.run({
      action: 'gather',
      run: run.id,
      query: { ...query },
      need,
      have: JSON.parse(JSON.stringify(boardOf(key)?.items ?? []))
    })
    // 停下前已经挑好的留着，再收集时先用
    if (over()) {
      run.spare.push(...items)
      return false
    }
    run.seen += seen
    take(key, run, items)
    return !!unchecked
  }
  /** 放到板上。几次搜索同时进行，名额以现在的为准，多出来的留着 */
  function take(key: string, run: GatherRun, items: ReferenceCandidate[]): void {
    const board = boardOf(key)
    if (!board || !items.length) return
    const left = needOf(key, run)
    const fits = new Set(
      items.filter((item) => left[run.groups.findIndex((g) => g.name === item.direction)]-- > 0)
    )
    run.spare.push(...items.filter((item) => !fits.has(item)))
    const added = desk.addItems([...fits], board)
    if (!board.title) board.title = run.goal.slice(0, 120)
    if (added.length) {
      run.ids.push(...added.map((item) => item.id))
      arrived.value = { board: key, items: added }
    }
  }

  function start(goal: string, similar: SimilarItem[] = [], key = desk.key): Promise<void> {
    clear(key)
    runs.set(key, {
      id: crypto.randomUUID(),
      goal,
      state: 'planning',
      groups: [],
      share: GATHER_SHARE,
      seen: 0,
      ids: [],
      spare: [],
      waiting: [],
      placed: {},
      turn: 0
    })
    return drive(key, runs.get(key)!, similar)
  }
  /** 方向不变，每个方向再要几张 */
  function more(key = desk.key): Promise<void> {
    const run = runs.get(key)
    if (!run || run.state !== 'done') return Promise.resolve()
    const counts = needOf(key, run).map((need) => run.share - need)
    run.share = Math.max(...counts) + GATHER_SHARE / 2
    run.state = 'searching'
    return drive(key, run)
  }
  /** 停在这里，已经留下的不动 */
  function stop(key = desk.key): void {
    const run = runs.get(key)
    if (!run || run.state === 'done') return
    run.state = 'done'
    void referenceWorkspaceAPI.run({ action: 'gatherStop', run: run.id }).catch(() => undefined)
    if (!run.ids.length) runs.delete(key)
  }
  function clear(key = desk.key): void {
    stop(key)
    runs.delete(key)
  }
  return { runs, current, running, arrived, trouble, keptOf, start, more, stop, clear }
})
