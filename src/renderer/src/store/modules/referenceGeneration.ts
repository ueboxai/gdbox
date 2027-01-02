import { defineStore } from 'pinia'
import { computed, reactive, ref, shallowRef } from 'vue'
import type { FrameMode, GenerationModel, GenerationTask } from '@core/shared/referenceGeneration'
import type {
  ReferenceCandidate,
  ReferenceKind,
  ReferencePlace,
  WorkspaceResult
} from '@core/shared/referenceBoard'
import { referenceWorkspaceAPI } from '@renderer/api/referenceWorkspace'
import { BOARD_LIMIT, CHAT_BOARD_LIMIT, useReferenceWorkspace } from './referenceWorkspace'

export type GenerationInput = Omit<GenerationTask, 'id' | 'boardId' | 'sessionId'>

/** 画布上占着位置、等结果的一项 */
export interface GenerationJob {
  id: string
  board: string
  input: GenerationInput
  sessionId?: string
  place: ReferencePlace
  /** 用了哪几张、输入框里写的原话，「改一版」时还原 */
  from: string[]
  ask: string
  state: 'queued' | 'running' | 'failed'
  stopping: boolean
  progress: string
  issue?: string
  reason?: string
  /** 视频已提交、没取到结果，可以不花钱再取一次 */
  resumable: boolean
  /** 已经生成好、参考板满了放不下的那几张。重试时直接放，不再提交 */
  ready?: ReferenceCandidate[]
}

interface Settings {
  model: string
  ratio: string
  duration?: number | null
  frame: FrameMode
}

export function modelKey(model: Pick<GenerationModel, 'providerId' | 'modelId'>): string {
  return JSON.stringify([model.providerId, model.modelId])
}

export const useReferenceGeneration = defineStore('referenceGeneration', () => {
  const desk = useReferenceWorkspace()
  const settings = reactive<Record<ReferenceKind, Settings>>({
    image: { model: '', ratio: '', frame: 'reference' },
    video: { model: '', ratio: '', frame: 'reference' }
  })
  const jobs = ref<GenerationJob[]>([])
  const current = computed(() => jobs.value.filter((job) => job.board === desk.key))
  // 对话里的参考板排队时用户可能已经切走，先记住结果放到哪
  const chatItems = new Map<string, ReferenceCandidate[]>()
  /** 刚生成好的。画布据此把结果夹进空着的输入框 */
  const finished = shallowRef<{ board: string; items: ReferenceCandidate[] }>()

  const models = ref<GenerationModel[]>([])
  const loading = ref(false)
  const unavailable = ref(false)
  async function refresh(): Promise<void> {
    if (loading.value) return
    loading.value = true
    unavailable.value = false
    try {
      models.value = (await referenceWorkspaceAPI.run({ action: 'generationModels' })).models ?? []
    } catch {
      unavailable.value = true
      models.value = []
    } finally {
      loading.value = false
    }
  }

  function start(
    input: GenerationInput,
    { place, ask, from }: { place: ReferencePlace; ask: string; from: string[] }
  ): string {
    const job: GenerationJob = {
      id: crypto.randomUUID(),
      board: desk.key,
      sessionId: desk.chat?.question.sessionId,
      input: JSON.parse(JSON.stringify(input)),
      place,
      from,
      ask,
      state: 'queued',
      stopping: false,
      progress: '',
      resumable: false
    }
    if (desk.chat) chatItems.set(job.id, desk.view.items)
    jobs.value.push(job)
    pump(job.board)
    return job.id
  }
  /** 一块参考板一次只跑一个，后面的排队 */
  function pump(board: string): void {
    const list = jobs.value.filter((job) => job.board === board)
    if (list.some((job) => job.state === 'running')) return
    const next = list.find((job) => job.state === 'queued')
    if (next) void run(next)
  }
  function remove(id: string): void {
    jobs.value = jobs.value.filter((job) => job.id !== id)
    chatItems.delete(id)
  }
  function retry(job: GenerationJob): void {
    job.state = 'queued'
    job.issue = undefined
    job.reason = undefined
    pump(job.board)
  }

  async function run(job: GenerationJob): Promise<void> {
    const personal = desk.workspace.boards.find((b) => b.id === job.board)
    // 每次用的时候再取：等结果期间用户拖动、删除、撤销，都会换成新的一份
    const listed = (): ReferenceCandidate[] | undefined => personal?.items ?? chatItems.get(job.id)
    job.state = 'running'
    job.progress = ''
    const fail = (issue: string, reason?: string): void => {
      job.state = 'failed'
      job.issue = issue
      job.reason = reason
    }
    let off: (() => void) | undefined
    try {
      if (!listed() || (!personal && !job.sessionId)) return fail('expired')
      if (personal) {
        // 主进程按存盘的内容取素材
        await desk.save()
        if (desk.saveError || desk.loadError) return fail('save')
      }
      if (job.stopping) return fail('stopped')
      off = referenceWorkspaceAPI.onProgress((update) => {
        if (update.id === job.id) job.progress = update.note
      })
      const resume = job.resumable
      const result: WorkspaceResult = job.ready
        ? { items: job.ready }
        : await referenceWorkspaceAPI.run(
            resume
              ? { action: 'resumeGeneration', id: job.id }
              : {
                  action: 'generate',
                  task: JSON.parse(
                    JSON.stringify({
                      ...job.input,
                      id: job.id,
                      boardId: job.board,
                      sessionId: job.sessionId
                    })
                  )
                }
          )
      job.resumable = !!result.resumable
      const items = listed()!
      const limit = personal ? BOARD_LIMIT : CHAT_BOARD_LIMIT
      const added: ReferenceCandidate[] = []
      const places: Record<string, ReferencePlace> = {}
      for (const item of result.items ?? []) {
        const entry = { ...item, from: job.from, ask: job.ask }
        const index = items.findIndex((i) => i.id === item.id)
        if (index < 0 && items.length >= limit) break
        // 对话里的参考板由主进程登记，这边可能已经有了
        if (index < 0) items.push(entry)
        else items[index] = entry
        places[item.id] = {
          ...job.place,
          y: job.place.y + added.length * (job.place.w / job.place.ratio + 14)
        }
        added.push(entry)
      }
      if (!added.length && result.items?.length) {
        job.ready = result.items
        return fail('full')
      }
      if (!added.length) return fail(result.issue ?? 'unsaved', result.reason)
      desk.place(places, job.board)
      const rest = result.items!.slice(added.length)
      if (rest.length || result.issue === 'partial') {
        // 有几张没放上来。占位挪到放好的下面，留着告诉用户
        const { x, y, w, ratio } = job.place
        job.place = { x, y: y + added.length * (w / ratio + 14), w, ratio }
        job.ready = rest.length ? rest : undefined
        fail(rest.length ? 'full' : 'partial')
      } else remove(job.id)
      // 先告诉画布再存盘，存盘那一会儿按撤销也不会带走结果
      finished.value = { board: job.board, items: added }
      if (personal) await desk.save()
    } catch {
      fail('failed')
    } finally {
      off?.()
      job.stopping = false
      job.progress = ''
      pump(job.board)
    }
  }
  async function stop(job: GenerationJob): Promise<void> {
    if (job.state !== 'running') return remove(job.id)
    if (job.stopping) return
    job.stopping = true
    try {
      await referenceWorkspaceAPI.run({ action: 'stopGeneration', id: job.id })
    } catch {
      job.stopping = false
    }
  }
  return {
    settings,
    jobs,
    current,
    finished,
    models,
    loading,
    unavailable,
    refresh,
    start,
    stop,
    retry,
    remove
  }
})
