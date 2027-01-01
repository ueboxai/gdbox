import { defineStore } from 'pinia'
import { computed, ref, shallowRef, watch } from 'vue'
import type { AgentQuestionItem } from '@core/shared/agentQuestion'
import {
  referenceFileKind,
  type ReferenceBoard,
  type ReferenceCandidate,
  type ReferenceWorkspace,
  type ReferencePick
} from '@core/shared/referenceBoard'
import { referenceWorkspaceAPI } from '@renderer/api/referenceWorkspace'

function newBoard(): ReferenceBoard & { id: string } {
  return { id: crypto.randomUUID(), title: '', items: [] }
}
export const useReferenceWorkspace = defineStore('referenceWorkspace', () => {
  const first = newBoard()
  const workspace = ref<ReferenceWorkspace>({ current: first.id, boards: [first] })
  const active = computed(
    () => workspace.value.boards.find((b) => b.id === workspace.value.current)!
  )
  const chat = shallowRef<{ question: AgentQuestionItem; sid?: string }>()
  const pendingDrafts = shallowRef(new Map<string, Pick<ReferenceBoard, 'retained' | 'note'>>())
  const loading = ref(true)
  const loadError = ref(false)
  const saveError = ref(false)
  const saving = ref(false)
  const skipped = ref(0)
  let init: Promise<void> | undefined
  let dirty = false
  /** 上次存盘有几项存不了。没变就不再提示，否则每改一下都提示一遍 */
  let unsaved = 0
  let writing: Promise<void> | undefined

  function save(): Promise<void> {
    dirty = true
    if (writing) return writing
    if (loading.value || loadError.value) return Promise.resolve()
    writing = persist()
    return writing
  }
  async function persist(): Promise<void> {
    saving.value = true
    saveError.value = false
    try {
      while (dirty) {
        dirty = false
        const snapshot = JSON.parse(JSON.stringify(workspace.value))
        const { skipped: lost = 0 } = await referenceWorkspaceAPI.run({
          action: 'save',
          workspace: snapshot
        })
        if (lost > unsaved) skipped.value = lost
        unsaved = lost
      }
    } catch {
      saveError.value = true
    } finally {
      writing = undefined
      saving.value = false
    }
  }
  function load(): Promise<void> {
    if (init) return init
    loadError.value = false
    loading.value = true
    init = referenceWorkspaceAPI
      .run({ action: 'load' })
      .then(({ workspace: state, skipped: lost = 0 }) => {
        if (state) workspace.value = state
        skipped.value = lost
      })
      .catch(() => {
        loadError.value = true
        init = undefined
      })
      .finally(() => {
        loading.value = false
      })
    return init
  }
  watch(
    workspace,
    () => {
      if (!loading.value && !loadError.value) void save()
    },
    { deep: true }
  )
  function select(id: string): void {
    chat.value = undefined
    if (workspace.value.boards.some((b) => b.id === id)) workspace.value.current = id
  }
  function create(): void {
    const board = newBoard()
    workspace.value.boards.unshift(board)
    select(board.id)
  }
  function add(items: ReferenceCandidate[], target = active.value): number {
    const seen = new Set(target.items.map((i) => i.source))
    let count = 0
    for (const item of items) {
      if (seen.has(item.source) || target.items.length >= 300) continue
      // 存不了的不收，不然重启就没了
      if (item.origin !== 'web' && referenceFileKind(item.source) !== item.kind) continue
      seen.add(item.source)
      const entry = { ...item, id: crypto.randomUUID() }
      target.items.push(entry)
      count++
    }
    return count
  }
  async function importFiles(paths: string[], generated?: { model?: string }): Promise<number> {
    await load()
    if (loadError.value || !paths.length) return 0
    const target = active.value
    const result = await referenceWorkspaceAPI.run({ action: 'import', paths: paths.slice(0, 300) })
    const items = result.items ?? []
    if (generated)
      for (const item of items) {
        item.origin = 'aigc'
        item.model = generated.model
      }
    const count = add(items, target)
    skipped.value = paths.length - count
    select(target.id)
    return count
  }
  function edit(picks: ReferencePick[], note: string): void {
    const draft = { retained: JSON.parse(JSON.stringify(picks)), note }
    if (chat.value) {
      pendingDrafts.value = new Map(pendingDrafts.value).set(chat.value.question.toolCallId, draft)
    } else {
      Object.assign(active.value, draft)
    }
  }
  function openQuestion(question: AgentQuestionItem, sid?: string): void {
    chat.value = { question, sid }
  }
  const view = computed(() => {
    const q = chat.value?.question
    const original = q?.questions[0]?.referenceBoard
    if (!original || !q) return active.value
    return { ...original, ...pendingDrafts.value.get(q.toolCallId) }
  })
  return {
    workspace,
    active,
    view,
    chat,
    loading,
    loadError,
    saveError,
    saving,
    skipped,
    load,
    save,
    create,
    select,
    add,
    importFiles,
    edit,
    openQuestion
  }
})
