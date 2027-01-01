import { defineStore } from 'pinia'
import { computed, reactive, ref, watch } from 'vue'
import type { GenerationModel, GenerationTask, FrameMode } from '@core/shared/referenceGeneration'
import type { ReferenceKind, WorkspaceResult } from '@core/shared/referenceBoard'
import { referenceWorkspaceAPI } from '@renderer/api/referenceWorkspace'
import { useReferenceWorkspace } from './referenceWorkspace'

interface Generator {
  open: boolean
  running: boolean
  stopping: boolean
  progress: string
  issue?: string
  reason?: string
  retryId?: string
  taskId?: string
  added: string[]
  kind: ReferenceKind
  mode: FrameMode
  prompt: string
  ratio: string
  duration?: number | null
  models: Record<ReferenceKind, string>
  omit: string[]
}

export function modelKey(model: GenerationModel): string {
  return JSON.stringify([model.providerId, model.modelId])
}
export const useReferenceGeneration = defineStore('referenceGeneration', () => {
  const desk = useReferenceWorkspace()
  const panels = reactive(new Map<string, Generator>())
  const scope = computed(() =>
    desk.chat
      ? JSON.stringify([desk.chat.question.sessionId, desk.chat.question.toolCallId])
      : desk.active.id
  )
  watch(
    scope,
    (key) => {
      if (!panels.has(key))
        panels.set(key, {
          open: false,
          running: false,
          stopping: false,
          progress: '',
          added: [],
          kind: 'image',
          mode: 'reference',
          prompt: '',
          ratio: '',
          models: { image: '', video: '' },
          omit: []
        })
    },
    { immediate: true, flush: 'sync' }
  )
  const panel = computed(() => panels.get(scope.value)!)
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
  function open(mode?: 'first' | ReferenceKind): void {
    const state = panel.value
    state.open = true
    if (state.running) return
    if (mode) {
      state.kind = mode === 'first' ? 'video' : mode
      state.mode = mode === 'first' ? 'first' : 'reference'
      state.omit = []
      state.ratio = ''
      state.duration = undefined
    }
    void refresh()
  }

  async function start(
    input?: Omit<GenerationTask, 'id' | 'boardId' | 'sessionId'>
  ): Promise<void> {
    const state = panel.value
    if (state.running || (!input && !state.retryId)) return
    const q = desk.chat?.question
    if (q && !q.sessionId) {
      state.issue = 'expired'
      return
    }
    const target = desk.view
    const id = input ? crypto.randomUUID() : state.retryId!
    const task = input
      ? { ...input, id, boardId: q?.toolCallId ?? desk.active.id, sessionId: q?.sessionId }
      : undefined
    state.issue = undefined
    state.reason = undefined
    state.taskId = id
    state.running = true
    state.progress = ''
    state.added = []
    let off: (() => void) | undefined
    try {
      if (!q) {
        await desk.save()
        if (desk.saveError || desk.loadError) {
          state.issue = 'save'
          return
        }
      }
      if (state.stopping) {
        state.issue = 'stopped'
        return
      }
      off = referenceWorkspaceAPI.onProgress((update) => {
        if (update.id === id) state.progress = update.note
      })
      const result: WorkspaceResult = await referenceWorkspaceAPI.run(
        task
          ? { action: 'generate', task: JSON.parse(JSON.stringify(task)) }
          : { action: 'resumeGeneration', id }
      )
      state.issue = result.issue
      state.reason = result.reason
      state.retryId = result.resumable ? id : undefined
      for (const item of result.items ?? []) {
        if (target.items.some((i) => i.id === item.id)) continue
        if (target.items.length >= (q ? 16 : 300)) {
          state.issue = 'partial'
          break
        }
        target.items.unshift(item)
        state.added.push(item.id)
      }
      if (!state.added.length && !state.issue) state.issue = 'unsaved'
      if (state.added.length && !q) await desk.save()
      if (state.added.length && !state.issue) state.open = false
    } catch {
      state.issue = 'failed'
    } finally {
      off?.()
      state.running = false
      state.stopping = false
      state.progress = ''
      state.taskId = undefined
    }
  }
  async function stop(): Promise<void> {
    const state = panel.value
    if (!state.taskId || state.stopping || !state.running) return
    state.stopping = true
    try {
      await referenceWorkspaceAPI.run({ action: 'stopGeneration', id: state.taskId })
    } catch {
      state.stopping = false
      state.issue = 'failed'
    }
  }
  return { panel, models, loading, unavailable, refresh, start, stop, open }
})
