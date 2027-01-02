import { defineStore } from 'pinia'
import { computed, ref, shallowRef, watch } from 'vue'
import type { AgentQuestionItem } from '@core/shared/agentQuestion'
import {
  REFERENCE_BOARDS_MAX,
  referenceFileKind,
  referenceKey,
  type ReferenceBoard,
  type ReferenceCandidate,
  type ReferenceDraft,
  type ReferencePlace,
  type ReferenceWorkspace
} from '@core/shared/referenceBoard'
import { referenceWorkspaceAPI } from '@renderer/api/referenceWorkspace'

/** 拖动、打字都会改到参考板，攒一小会儿再写盘 */
const SAVE_DELAY = 300
export const BOARD_LIMIT = 300
export const CHAT_BOARD_LIMIT = 16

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
  const pendingDrafts = shallowRef(new Map<string, ReferenceDraft>())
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
  let timer: ReturnType<typeof setTimeout> | undefined

  function saveSoon(): void {
    dirty = true
    clearTimeout(timer)
    timer = setTimeout(() => void save(), SAVE_DELAY)
  }
  function save(): Promise<void> {
    clearTimeout(timer)
    timer = undefined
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
      if (!loading.value && !loadError.value) saveSoon()
    },
    { deep: true }
  )
  window.addEventListener('beforeunload', () => {
    // 上一次还没存完也直接发，页面一关就等不到它接着存了。主进程按先后写
    if (!dirty || loading.value || loadError.value) return
    const snapshot = JSON.parse(JSON.stringify(workspace.value))
    void referenceWorkspaceAPI.run({ action: 'save', workspace: snapshot }).catch(() => undefined)
  })
  function select(id: string): void {
    chat.value = undefined
    if (workspace.value.boards.some((b) => b.id === id)) workspace.value.current = id
  }
  function create(): string {
    const board = newBoard()
    workspace.value.boards.unshift(board)
    select(board.id)
    return board.id
  }
  /** 删掉一块。至少留一块空的，返回的函数用来撤销，放不回去时回 false */
  function drop(id: string): (() => boolean) | undefined {
    const { boards } = workspace.value
    const index = boards.findIndex((b) => b.id === id)
    if (index < 0) return
    const [removed] = boards.splice(index, 1)
    const spare = boards.length ? undefined : newBoard()
    if (spare) boards.push(spare)
    if (workspace.value.current === id) workspace.value.current = boards[0].id
    return () => {
      const list = workspace.value.boards
      if (spare && list.length === 1 && list[0].id === spare.id && !list[0].items.length)
        list.splice(0, 1)
      if (list.length >= REFERENCE_BOARDS_MAX) {
        // 删掉以后新建的那块还空着，就让出位置
        const blank = list.findIndex((b) => !b.items.length && !b.title && !b.note)
        if (blank < 0) return false
        list.splice(blank, 1)
      }
      list.splice(Math.min(index, list.length), 0, removed)
      select(removed.id)
      return true
    }
  }
  /** 加进来的那几项。重复的、装不下的不算 */
  function addItems(items: ReferenceCandidate[], target = active.value): ReferenceCandidate[] {
    const seen = new Set(target.items.map(referenceKey))
    const ids = new Set(target.items.map((i) => i.id))
    const added: ReferenceCandidate[] = []
    for (const item of items) {
      const key = referenceKey(item)
      if (seen.has(key) || target.items.length >= BOARD_LIMIT) continue
      // 存不了的不收，不然重启就没了
      if (item.origin !== 'web' && referenceFileKind(item.source) !== item.kind) continue
      seen.add(key)
      // 搜到的图留下来还是原来那一张，画布上不用重画；对话里的短编号换成自己的
      const own = item.id.length === 36 && !ids.has(item.id)
      const entry = { ...item, id: own ? item.id : crypto.randomUUID() }
      ids.add(entry.id)
      target.items.push(entry)
      added.push(entry)
    }
    return added
  }
  function add(items: ReferenceCandidate[], target = active.value): number {
    return addItems(items, target).length
  }
  /** 回这次加进来的那几项 */
  async function importFiles(
    paths: string[],
    generated?: { model?: string }
  ): Promise<ReferenceCandidate[]> {
    await load()
    if (loadError.value || !paths.length) return []
    const target = active.value
    const result = await referenceWorkspaceAPI.run({ action: 'import', paths: paths.slice(0, 300) })
    const items = result.items ?? []
    if (generated)
      for (const item of items) {
        item.origin = 'aigc'
        item.model = generated.model
      }
    const added = addItems(items, target)
    skipped.value = paths.length - added.length
    select(target.id)
    return added
  }
  const key = computed(() => chat.value?.question.toolCallId ?? active.value.id)
  /** 改选择、要求和位置。不是正在看的那一块也能改（生成完成时用户可能已经切走） */
  function edit(patch: ReferenceDraft, board = key.value): void {
    const own = workspace.value.boards.find((b) => b.id === board)
    if (own) Object.assign(own, patch)
    else
      pendingDrafts.value = new Map(pendingDrafts.value).set(board, {
        ...pendingDrafts.value.get(board),
        ...patch
      })
  }
  function place(places: Record<string, ReferencePlace>, board = key.value): void {
    const own = workspace.value.boards.find((b) => b.id === board)
    const layout = own ? own.layout : pendingDrafts.value.get(board)?.layout
    edit({ layout: { ...layout, ...places } }, board)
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
    key,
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
    drop,
    add,
    addItems,
    importFiles,
    edit,
    place,
    openQuestion
  }
})
