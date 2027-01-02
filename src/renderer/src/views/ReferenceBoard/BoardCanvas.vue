<script setup lang="ts">
import {
  computed,
  nextTick,
  onBeforeUnmount,
  onMounted,
  reactive,
  ref,
  watch,
  type CSSProperties
} from 'vue'
import { useI18n } from 'vue-i18n'
import {
  PhArrowSquareOut,
  PhArrowsClockwise,
  PhArrowsHorizontal,
  PhArrowsOutSimple,
  PhCheck,
  PhCopy,
  PhCrop,
  PhCube,
  PhFilmStrip,
  PhFolderOpen,
  PhGlobe,
  PhImages,
  PhPause,
  PhPlay,
  PhProhibit,
  PhSpeakerHigh,
  PhSpeakerSlash,
  PhStar,
  PhTrash,
  PhX
} from '@phosphor-icons/vue'
import type { AgentQuestionItem } from '@core/shared/agentQuestion'
import {
  REFERENCE_NOTE_MAX,
  REFERENCE_RESULTS,
  referenceActions,
  referenceKey,
  referenceLink,
  referenceUses,
  type ReferenceAction,
  type ReferenceCandidate,
  type ReferenceDecision,
  type ReferenceKind,
  type ReferencePick,
  type ReferencePlace,
  type ReferenceUse
} from '@core/shared/referenceBoard'
import type { ReferencePlayer } from '@core/shared/referencePlayback'
import { referenceWorkspaceAPI } from '@renderer/api/referenceWorkspace'
import AppButton from '@renderer/components/AppButton.vue'
import AppDropdown from '@renderer/components/AppDropdown.vue'
import AppMenu from '@renderer/components/AppMenu.vue'
import AppMenuDivider from '@renderer/components/AppMenuDivider.vue'
import AppMenuItem from '@renderer/components/AppMenuItem.vue'
import AppSegmented from '@renderer/components/AppSegmented.vue'
import { useReferenceFind } from '@renderer/store/modules/referenceFind'
import { GATHER_SHARE, useReferenceGather } from '@renderer/store/modules/referenceGather'
import {
  useReferenceGeneration,
  type GenerationInput,
  type GenerationJob
} from '@renderer/store/modules/referenceGeneration'
import {
  BOARD_LIMIT,
  CHAT_BOARD_LIMIT,
  useReferenceWorkspace
} from '@renderer/store/modules/referenceWorkspace'
import BoardComposer, { type BoardMode } from './BoardComposer.vue'
import BoardTile from './BoardTile.vue'
import BoardTrack from './BoardTrack.vue'
import {
  GAP,
  ROW,
  TILE,
  arrange,
  bounds,
  boxOf,
  flow,
  heightOf,
  readingOrder,
  spot,
  type Box,
  type Places
} from './boardLayout'
import { clock, measureRatio, playerOf, withScheme } from './media'
import { replaceTags, tagsOf, type Picked } from './referencePrompt'
import { useBoardCamera, type Camera, type Point } from './useBoardCamera'
import { useBoardCompare } from './useBoardCompare'

const props = defineProps<{
  question?: AgentQuestionItem
  /** 旁边开着网页 */
  web: boolean
  /** 正从旁边的网页往这里拖 */
  incoming: boolean
}>()
const emit = defineEmits<{
  web: [address?: string]
  source: [url: string]
  assets: []
  models: []
  answer: [decision: ReferenceDecision]
  agent: [decision: ReferenceDecision, tags: string[]]
  collect: [items: ReferenceCandidate[]]
  copy: [items: ReferenceCandidate[]]
  say: [text: string, undo?: () => void]
}>()

const { t } = useI18n()
const key = 'assistant.referenceBoard.'
const desk = useReferenceWorkspace()
const generation = useReferenceGeneration()
const find = useReferenceFind()
const gather = useReferenceGather()
// 换一块参考板会重建这个组件，编号在它的一生里不变
const boardKey = desk.key
const chat = !!desk.chat
const board = computed(() => desk.view)
const layout = computed<Places>(() => board.value.layout ?? {})
const jobs = computed(() => generation.current)

const stage = ref<HTMLElement>()
const bottom = ref<HTMLElement>()
const composer = ref<InstanceType<typeof BoardComposer>>()
const foot = ref(150)
const { cam, size, flying, center, fly, fit, reveal, zoomAt, at, toScreen } = useBoardCamera(
  stage,
  foot
)

// ---- 选择 ----
const answered = ref(false)
const locked = computed(() => !!props.question?.action || answered.value)
const previous = computed<ReferenceDecision | undefined>(() => {
  const raw = props.question?.answers?.[0]
  if (!raw) return
  try {
    const value = JSON.parse(raw)
    if (referenceActions.includes(value?.action) && Array.isArray(value.picks)) return value
  } catch {
    // 取消的、旧版的文字回答都不是一份选择
  }
  return undefined
})
const picks = computed<ReferencePick[]>(() => previous.value?.picks ?? board.value.retained ?? [])
const group = computed(() => find.current)
const collecting = computed(() => gather.current)
const items = computed(() => new Map(board.value.items.map((item) => [item.id, item])))
/** 搜到、还没留下的 */
const found = computed(() => {
  if (!group.value) return []
  const keys = new Set(board.value.items.map(referenceKey))
  return group.value.items.filter((item) => !keys.has(referenceKey(item)))
})
const foundIds = computed(() => new Set(found.value.map((item) => item.id)))
const resultIds = computed(() => new Set(group.value?.items.map((item) => item.id)))
function itemOf(id?: string): ReferenceCandidate | undefined {
  return id ? (items.value.get(id) ?? found.value.find((item) => item.id === id)) : undefined
}
function pickOf(id?: string): ReferencePick | undefined {
  return picks.value.find((pick) => pick.id === id)
}
const picked = computed<Picked[]>(() =>
  picks.value.flatMap((pick) => {
    const item = items.value.get(pick.id)
    return item && !pick.exclude ? [{ item, pick }] : []
  })
)
const pickedIds = computed(() => picked.value.map(({ pick }) => pick.id))
const tags = computed(() =>
  tagsOf(
    picked.value.map(({ item }) => item.kind),
    (kind, n) => t(key + 'tag.' + kind, { n })
  )
)
/** 只选了一种时，图上只标数字 */
const badges = computed(() => {
  const mixed = new Set(picked.value.map(({ item }) => item.kind)).size > 1
  return new Map(pickedIds.value.map((id, n) => [id, mixed ? tags.value[n] : String(n + 1)]))
})
/** 只选了一张时就是它 */
const active = computed(() => (pickedIds.value.length === 1 ? pickedIds.value[0] : undefined))
const hovered = ref<string>()
const hinted = ref<string>()
/** 取消选择时把标注留着，再选回来还在 */
const parked = new Map<string, ReferencePick>()

function setPicks(retained: ReferencePick[]): void {
  desk.edit({ retained }, boardKey)
}
function blank(id: string): ReferencePick {
  const item = items.value.get(id)
  return (
    parked.get(id) ?? {
      id,
      exclude: false,
      uses: [],
      note: '',
      start: item?.start,
      end: item?.end
    }
  )
}
/** 改一张的标注。没选中的顺带加进选择 */
function pick(id: string, patch: Partial<ReferencePick> = {}): void {
  if (locked.value) return
  if (foundIds.value.has(id)) keep([id])
  if (!items.value.has(id)) return
  const list = [...picks.value]
  const index = list.findIndex((p) => p.id === id)
  const base = list[index] ?? blank(id)
  const next = { ...base, ...patch, exclude: patch.exclude ?? false }
  if (index >= 0 && base.exclude === next.exclude) list[index] = next
  else {
    if (index >= 0) list.splice(index, 1)
    list.push(next)
  }
  setPicks(list)
}
/** 选中的就是这几张，先后就是编号。搜到的选中就算留下 */
function choose(ids: string[]): boolean {
  const now = pickedIds.value
  if (locked.value || (ids.length === now.length && ids.every((id, n) => id === now[n])))
    return false
  snap()
  keep(ids)
  const next = ids.filter((id) => items.value.has(id))
  const rest = picks.value.filter((p) => !next.includes(p.id))
  for (const p of rest) if (!p.exclude) parked.set(p.id, p)
  setPicks([
    ...next.map((id) => {
      const old = pickOf(id)
      return old && !old.exclude ? old : blank(id)
    }),
    ...rest.filter((p) => p.exclude)
  ])
  hinted.value = undefined
  return true
}
/** 加选、减选 */
function toggle(id: string): void {
  const now = pickedIds.value
  choose(now.includes(id) ? now.filter((i) => i !== id) : [...now, id])
}
/** 全选、反选只管参考板上的，搜到还没留下的不算 */
function inOrder(): string[] {
  return tiles.value
    .filter((tile) => !tile.found && !pickOf(tile.item.id)?.exclude)
    .sort((a, b) => readingOrder(a.place, b.place))
    .map((tile) => tile.item.id)
}
function invert(): void {
  choose(inOrder().filter((id) => !pickedIds.value.includes(id)))
}
function toggleUse(ids: string[], use: ReferenceUse): void {
  const all = ids.every((id) => pickOf(id)?.uses.includes(use))
  snap()
  for (const id of ids) {
    const uses = (pickOf(id)?.uses ?? blank(id).uses).filter((u) => u !== use)
    pick(id, { uses: all ? uses : [...uses, use] })
  }
}

// ---- 撤销 ----
interface Snapshot {
  items: ReferenceCandidate[]
  retained: ReferencePick[]
  layout: Places
}
const past: Snapshot[] = []
function snap(): void {
  past.push({
    items: [...board.value.items],
    retained: [...picks.value],
    layout: { ...layout.value }
  })
  if (past.length > 60) past.shift()
}
/** 不该跟着撤销消失的图，补进这一步的记录。记录里可能已经有了 */
function retain(entry: Snapshot, list: ReferenceCandidate[], places: Places): void {
  const own = new Set(entry.items.map((item) => item.id))
  entry.items.push(...list.filter((item) => !own.has(item.id)))
  for (const { id } of list) if (places[id]) entry.layout[id] = places[id]
}
function undo(): void {
  const last = past.pop()
  if (!last || locked.value) return
  settle()
  // 退到开始收集之前，就是不要这次收集了
  if (last === mark) gather.clear(boardKey)
  if (!chat) desk.active.items = last.items
  desk.edit({ retained: last.retained, layout: last.layout }, boardKey)
  if (focus.value && !itemOf(focus.value)) leaveFocus()
  if (compare.value?.ids.some((id) => !itemOf(id))) endCompare()
}

// ---- 图放在哪 ----
interface Tile {
  item: ReferenceCandidate
  place: ReferencePlace
  found: boolean
}
const tiles = computed<Tile[]>(() => [
  ...board.value.items.flatMap((item) => {
    const place = layout.value[item.id]
    return place ? [{ item, place, found: false }] : []
  }),
  ...found.value.flatMap((item) => {
    const place = group.value?.places[item.id]
    return place ? [{ item, place, found: true }] : []
  })
])
const taken = computed(() => [
  ...tiles.value.map((tile) => tile.place),
  ...jobs.value.map((job) => job.place),
  ...(collecting.value?.waiting ?? [])
])
function placeOf(id?: string): ReferencePlace | undefined {
  return id ? (layout.value[id] ?? group.value?.places[id]) : undefined
}
const fresh = reactive(new Set<string>())
const settling = ref(false)
let settleTimer: ReturnType<typeof setTimeout> | undefined
function settle(): void {
  settling.value = true
  clearTimeout(settleTimer)
  settleTimer = setTimeout(() => (settling.value = false), 440)
}
function everything(): Box | undefined {
  return bounds(taken.value)
}
function fitAll(animate = true): void {
  const box = everything()
  if (box) fit(box, { animate })
  else fly({ x: 0, y: 0, s: 1 }, false)
}
/** 一块内容排多宽，铺开后最贴近窗口的比例 */
function blockWidth(ratios: number[]): number {
  const area = ratios.reduce((sum, ratio) => sum + ratio, 0) * TILE * TILE
  const aspect = size.value.w / Math.max(200, size.value.h - foot.value - 58)
  return Math.max(TILE * 2, Math.sqrt(area * aspect))
}

let alive = true
/** 下一批加进来的东西放在哪附近。没指定就放在眼前 */
let anchor: { x: number; y: number } | undefined
const missing = computed(() => {
  const gathered = new Set(collecting.value?.ids)
  return board.value.items.filter((item) => !layout.value[item.id] && !gathered.has(item.id))
})
let measuring = false
async function measure(list: ReferenceCandidate[]): Promise<{ id: string; ratio: number }[]> {
  const result: { id: string; ratio: number }[] = []
  for (let i = 0; i < list.length; i += 12) {
    const part = list.slice(i, i + 12)
    const ratios = await Promise.all(part.map(measureRatio))
    result.push(...part.map(({ id }, n) => ({ id, ratio: ratios[n] })))
  }
  return result
}
async function placeMissing(): Promise<void> {
  if (measuring) return
  measuring = true
  try {
    while (alive && missing.value.length) {
      const shapes = await measure(missing.value)
      if (!alive) return
      const near = anchor
      anchor = undefined
      const waiting = new Set(missing.value.map((item) => item.id))
      const list = shapes.filter((shape) => waiting.has(shape.id))
      const first = !taken.value.length
      if (first) {
        const grouped = list.map((s) => ({ ...s, group: items.value.get(s.id)?.direction }))
        desk.place(arrange(grouped).places, boardKey)
        await nextTick()
        fitAll(false)
      } else if (list.length > 6) {
        const box = everything()!
        const block = flow(list, { x: box.x, y: box.y + box.h + GAP, width: Math.max(ROW, box.w) })
        desk.place(block.places, boardKey)
        list.forEach(({ id }) => fresh.add(id))
        if (!focus.value && !compare.value) fit(bounds(Object.values(block.places))!)
      } else {
        const places: Places = {}
        const used = [...taken.value]
        for (const { id, ratio } of list) {
          const from = near ?? center.value
          const place = spot(used, ratio, {
            x: from.x - (TILE * ratio) / 2,
            y: from.y - TILE / 2
          })
          used.push(place)
          places[id] = place
          fresh.add(id)
        }
        desk.place(places, boardKey)
        // 正放大看图或对比时，镜头不跟着新来的走
        const box = bounds(Object.values(places))
        if (box && !focus.value && !compare.value) reveal(box)
      }
    }
  } finally {
    measuring = false
  }
}
watch(missing, () => void placeMissing(), { immediate: true })

/** 生成结果、量不出来的图，真正显示出来以后按实际比例改正 */
function onRatio(id: string, natural: number): void {
  const place = layout.value[id]
  const ratio = Math.max(0.2, Math.min(6, natural))
  if (!place || !Number.isFinite(ratio) || Math.abs(ratio / place.ratio - 1) < 0.03) return
  const w = heightOf(place) * ratio
  const others = tiles.value.filter((tile) => tile.item.id !== id).map((tile) => tile.place)
  desk.place({ [id]: spot(others, ratio, place, w) }, boardKey)
}
function tidy(): void {
  snap()
  leaveFocus(false)
  if (compare.value) endCompare(false)
  settle()
  const list = tiles.value
    .filter((tile) => !tile.found)
    .sort((a, b) => readingOrder(a.place, b.place))
    .map(({ item, place }) => ({
      id: item.id,
      ratio: place.ratio,
      group: item.direction
    }))
  const width = chat ? ROW : blockWidth(list.map((s) => s.ratio))
  const { places, bottom: end } = arrange(list, { width, space: TILE / 2 })
  desk.place(places, boardKey)
  if (group.value && Object.keys(group.value.places).length) {
    group.value.origin = { x: 0, y: end + TILE / 2 }
    layOut(group.value.items.filter((item) => foundIds.value.has(item.id)))
  }
  void nextTick(() => fitAll())
}

// ---- 加进来 ----
function receive(list: ReferenceCandidate[], near?: { x: number; y: number }): number {
  if (chat) return 0
  snap()
  anchor = near
  const added = desk.addItems(list)
  if (!added.length) {
    past.pop()
    const full = desk.active.items.length >= BOARD_LIMIT
    if (list.length) emit('say', t(key + (full ? 'creator.errors.full' : 'already')))
  }
  return added.length
}
function discard(ids: string[]): void {
  const list = ids.filter((id) => items.value.has(id))
  if (!list.length || chat) return
  snap()
  if (focus.value && list.includes(focus.value)) leaveFocus()
  if (compare.value) endCompare()
  desk.edit({ retained: picks.value.filter((p) => !list.includes(p.id)) }, boardKey)
  desk.active.items = desk.active.items.filter((item) => !list.includes(item.id))
  const step = past.at(-1)
  emit('say', t(key + 'removed', { count: list.length }), () => {
    // 已经按 Ctrl+Z 找回来了
    if (!step || !past.includes(step)) return
    if (past.at(-1) === step) return undo()
    // 中间又做了别的：只把移出的放回来，后来做的不动
    snap()
    desk.active.items = [
      ...desk.active.items,
      ...step.items.filter((item) => list.includes(item.id) && !items.value.has(item.id))
    ]
  })
}
async function addFiles(files: File[], near?: { x: number; y: number }): Promise<void> {
  if (chat || !files.length) return
  const paths = referenceWorkspaceAPI.paths(files)
  const pictures = files.filter(
    (file) => file.type.startsWith('image/') && !referenceWorkspaceAPI.paths([file]).length
  )
  snap()
  const step = past.at(-1)!
  anchor = near
  const target = desk.active
  let count = 0
  const arrive = (added: ReferenceCandidate[]): void => {
    count += added.length
    // 等待期间做的别的操作撤销时，新加的图不跟着消失
    for (const entry of past.slice(past.indexOf(step) + 1)) retain(entry, added, layout.value)
  }
  try {
    if (paths.length) arrive(await desk.importFiles(paths))
    desk.skipped = 0
    // 截图和网页上复制的图没有文件，先存一份
    for (const picture of pictures) {
      const data = new Uint8Array(await picture.arrayBuffer())
      const { items: saved = [] } = await referenceWorkspaceAPI.run({ action: 'paste', data })
      arrive(desk.addItems(saved, target))
    }
    if (count < files.length) emit('say', t(key + 'skipped', { count: files.length - count }))
  } catch {
    emit('say', t(key + 'importError'))
  }
  const index = past.indexOf(step)
  if (!count && index >= 0) past.splice(index, 1)
}
async function onDrop(event: DragEvent): Promise<void> {
  if (chat) return
  const near = at(event)
  if (props.incoming) {
    try {
      const { items: dropped = [] } = await referenceWorkspaceAPI.run({ action: 'drop' })
      if (!dropped.length) emit('say', t(key + 'clipError'))
      receive(dropped, near)
    } catch {
      emit('say', t(key + 'clipError'))
    }
    return
  }
  await addFiles([...(event.dataTransfer?.files ?? [])], near)
}
function onPaste(event: ClipboardEvent): void {
  const files = [...(event.clipboardData?.files ?? [])]
  if (!files.length || otherField(event.target) || chat) return
  // 表格软件复制的文字会附带一张截图，在输入框里粘贴要的是文字
  if (ownInput(event.target) && event.clipboardData?.getData('text/plain')) return
  event.preventDefault()
  void addFiles(files)
}

// ---- 找到的图 ----
const skeleton = computed(() => {
  if (!group.value || group.value.state === 'failed' || Object.keys(group.value.places).length)
    return []
  const shapes = [1.78, 0.67, 1.5, 1, 1.78, 0.75, 1.33, 1.5]
  const count = group.value.kind === 'video' ? 8 : REFERENCE_RESULTS
  const list = Array.from({ length: count }, (_, n) => ({
    id: String(n),
    ratio: group.value!.kind === 'video' ? 16 / 9 : shapes[n % shapes.length]
  }))
  const width = blockWidth(list.map((s) => s.ratio))
  return Object.values(flow(list, { ...group.value.origin, width }).places)
})
/** 结果这一块左上角的标题 */
const heading = computed(() => {
  const places = Object.values(group.value?.places ?? {})
  return group.value && bounds(places.length ? places : skeleton.value)
})
/** 用户自己动过镜头，就不再带他飞 */
let steered = false
let before: Camera | undefined
function layOut(list: ReferenceCandidate[], ratios?: Map<string, number>): void {
  if (!group.value) return
  const shapes = list.map(({ id }) => ({
    id,
    ratio: ratios?.get(id) ?? group.value!.places[id]?.ratio ?? 1
  }))
  const width = blockWidth(shapes.map((s) => s.ratio))
  group.value.places = flow(shapes, { ...group.value.origin, width }).places
}
function toHeading(): void {
  const box = heading.value
  const room = TILE / 4
  if (box && !steered) fit({ ...box, y: box.y - room, h: box.h + room })
}
watch(
  () => [group.value, group.value?.state] as const,
  async ([current, state]) => {
    if (!current) return
    if (state === 'failed') {
      const issue = current.issue && ['noVision', 'noPicture'].includes(current.issue)
      emit('say', t(key + (issue ? current.issue : 'searchError')))
      find.clear(boardKey)
      if (!steered && before) fly(before)
      return
    }
    if (state !== 'ready' || Object.keys(current.places).length) return
    const list = found.value
    const ratios = new Map((await measure(list)).map(({ id, ratio }) => [id, ratio]))
    if (!alive || group.value !== current) return
    if (!list.length) {
      emit('say', t(key + 'allKept'))
      find.clear(boardKey)
      return
    }
    list.forEach(({ id }) => fresh.add(id))
    layOut(list, ratios)
    await nextTick()
    toHeading()
  },
  { immediate: true }
)
function search(request: Parameters<typeof find.find>[0]): void {
  remember()
  leaveFocus(false)
  if (compare.value) endCompare(false)
  find.clear(boardKey)
  before = { ...cam.value }
  steered = false
  const box = everything()
  void find.find(request, box ? { x: box.x, y: box.y + box.h + TILE / 2 } : { x: 0, y: 0 })
  void nextTick(toHeading)
}
function searchSimilar(): void {
  search({
    similar: picked.value
      .slice(0, 16)
      .map(({ item, pick: { region, uses } }) => ({ ...item, region, uses }))
  })
}
/** 留下来，变成参考板自己的内容。位置不动 */
function keep(ids: string[]): void {
  const current = group.value
  if (!current || chat) return
  const list = found.value.filter((item) => ids.includes(item.id))
  if (!list.length) return
  desk.place(Object.fromEntries(list.map(({ id }) => [id, current.places[id]])), boardKey)
  const added = desk.addItems(list)
  if (added.length < list.length) emit('say', t(key + 'creator.errors.full'))
  if (added.length && !desk.active.title) desk.active.title = current.query.slice(0, 120)
}
function keepAll(): void {
  snap()
  keep(found.value.map((item) => item.id))
}
function clearFound(): void {
  find.clear(boardKey)
  if (focus.value && !itemOf(focus.value)) leaveFocus()
}

async function addLink(address: string): Promise<void> {
  const url = withScheme(address)
  // 视频页直接收进来；别的网页里有很多张图，打开让人自己挑
  const video = { id: '', title: '', origin: 'web', kind: 'video', source: url } as const
  text.value = ''
  if (!playerOf(video)) {
    emit('web', url)
    return
  }
  linking.value = true
  try {
    const { items: list = [] } = await referenceWorkspaceAPI.run({
      action: 'search',
      query: url,
      kind: 'video'
    })
    if (!list.length) throw new Error()
    receive(list)
  } catch {
    emit('say', t(key + 'searchError'))
    // 放回去好重试。这期间又写了别的就不动
    if (!text.value) text.value = address
  } finally {
    linking.value = false
  }
}
const linking = ref(false)

// ---- 放大看、选片段 ----
const focus = ref<string>()
let back: Camera | undefined
const players = new Map<string, ReferencePlayer>()
const durations = reactive<Record<string, number>>({})
const now = ref(0)
/** 关掉一次，接着看的几个也不出声 */
const muted = ref(false)
const focusItem = computed(() => itemOf(focus.value))
function rangeOf(id: string): { start: number; end?: number } {
  const source = pickOf(id) ?? itemOf(id)
  return { start: source?.start ?? 0, end: source?.end }
}
const range = computed(() => {
  const id = focus.value
  if (!id) return { start: 0, end: 0 }
  const { start, end } = rangeOf(id)
  const duration = durations[id] ?? 0
  return { start: Math.min(start, duration), end: Math.min(end ?? duration, duration) }
})
function zoomTo(id: string): void {
  const place = placeOf(id)
  if (!place) return
  if (compare.value) endCompare(false)
  if (!focus.value) back = { ...cam.value }
  focus.value = id
  fit(boxOf(place), { max: 6, low: itemOf(id)?.kind === 'video' ? 92 : 50 })
}
function leaveFocus(animate = true): void {
  if (!focus.value) return
  focus.value = undefined
  if (animate && back) fly(back)
}
function stepFocus(step: number): void {
  const list = [...tiles.value].sort((a, b) => readingOrder(a.place, b.place))
  const index = list.findIndex((tile) => tile.item.id === focus.value)
  zoomTo(list[(index + step + list.length) % list.length].item.id)
}
function startFocused(id: string): void {
  const player = players.get(id)
  if (!player) return
  player.currentTime = rangeOf(id).start
  void player.play().catch(() => undefined)
}
watch(focus, (id, old) => {
  const last = old && players.get(old)
  if (last) {
    last.pause()
    last.currentTime = 0
  }
  now.value = id ? rangeOf(id).start : 0
  if (id) startFocused(id)
})
function onPlayer(id: string, player?: ReferencePlayer): void {
  if (!player) {
    players.delete(id)
    return
  }
  players.set(id, player)
  if (Number.isFinite(player.duration)) durations[id] = player.duration
  if (focus.value === id) startFocused(id)
  else if (compare.value?.ids.includes(id)) player.currentTime = rangeOf(id).start
}
function onTick(id: string): void {
  const player = players.get(id)
  if (player && focus.value === id) {
    now.value = player.currentTime
    const { start, end } = range.value
    if (
      !player.paused &&
      !player.seeking &&
      end > start &&
      (now.value >= end || now.value < start - 0.3)
    )
      player.currentTime = start
  }
  if (compare.value) pair.tick(id)
}
function togglePlay(): void {
  const player = focus.value ? players.get(focus.value) : undefined
  if (!player) return
  if (player.paused) void player.play().catch(() => emit('say', t(key + 'playError')))
  else player.pause()
}
function seek(seconds: number): void {
  const player = focus.value ? players.get(focus.value) : undefined
  now.value = seconds
  if (player) player.currentTime = seconds
}
function trim(field: 'start' | 'end', seconds: number, first: boolean): void {
  const id = focus.value
  if (!id || locked.value) return
  if (first) snap()
  // 拉到头就是没截，整段照常能发给模型
  const edge = field === 'start' ? seconds <= 0.05 : seconds >= (durations[id] ?? 0) - 0.05
  pick(id, { [field]: edge ? undefined : seconds })
  seek(seconds)
}
function clipOf(item: ReferenceCandidate): string {
  const { start, end } = rangeOf(item.id)
  const duration = durations[item.id]
  if (!start && end == null) return duration ? clock(duration) : ''
  return clock(start) + ((end ?? duration) ? ' – ' + clock(end ?? duration) : '')
}

// ---- 对比：两张凑到一起，看完各回原位 ----
interface Comparison {
  ids: [string, string]
  stack: boolean
  cut: number
  places: Places
}
const compare = ref<Comparison>()
const compared = computed(() => compare.value?.ids.flatMap((id) => itemOf(id) ?? []) ?? [])
const pair = useBoardCompare(
  computed(() =>
    compared.value.filter((item) => item.kind === 'video').map(({ id }) => ({ id, ...rangeOf(id) }))
  ),
  players,
  durations
)
const comparedBox = computed(() => {
  const box = compare.value && bounds(Object.values(compare.value.places))
  return box && toScreen(box)
})
const views = ['side', 'stack'] as const
function startCompare(): void {
  const [a, b] = pickedIds.value.slice(-2)
  if (!a || !b) return
  if (!focus.value) back = { ...cam.value }
  leaveFocus(false)
  compare.value = { ids: [a, b], stack: false, cut: 0.5, places: {} }
  arrangeCompare(false)
}
function arrangeCompare(stack: boolean): void {
  const current = compare.value
  const [a, b] = current?.ids.map(placeOf) ?? []
  if (!current || !a || !b) return
  settle()
  const h = TILE * 2
  const { x, y } = a
  const wide = Math.max(a.ratio, b.ratio)
  current.stack = stack
  current.places = stack
    ? {
        [current.ids[0]]: { x, y, w: wide * h, ratio: wide },
        [current.ids[1]]: { x, y, w: wide * h, ratio: wide }
      }
    : {
        [current.ids[0]]: { x, y, w: a.ratio * h, ratio: a.ratio },
        [current.ids[1]]: { x: x + a.ratio * h + GAP, y, w: b.ratio * h, ratio: b.ratio }
      }
  fit(bounds(Object.values(current.places))!, { max: 6, low: 50 })
}
function endCompare(animate = true): void {
  if (!compare.value) return
  pair.reset()
  for (const { id } of compared.value) {
    const player = players.get(id)
    if (player) player.currentTime = 0
  }
  settle()
  compare.value = undefined
  if (animate && back) fly(back)
}
function wipe(point: Point): void {
  const box = comparedBox.value
  if (box && compare.value) compare.value.cut = Math.max(0, Math.min(1, (point.sx - box.x) / box.w))
}

// ---- 画布上的手势 ----
interface Drag {
  type: 'pan' | 'tiles' | 'box' | 'region' | 'wipe' | 'compare'
  from: Point
  hit?: string
  /** 按住 Shift 或 Ctrl：在原来的选择上加减 */
  adding: boolean
  /** 按下时已经加选了这一张，松手别再减掉 */
  fresh: boolean
  moved: boolean
  right: boolean
  cam: Camera
  ids: string[]
}
const drag = ref<Drag>()
const offset = ref({ x: 0, y: 0 })
const marquee = ref<Box>()
const drawing = ref<ReferencePick['region']>()
const panning = ref(false)
const space = ref(false)
/** 没有 id 就是点在空白处 */
const menu = ref<{ id?: string; x: number; y: number }>()
/** 双击的第一下也会被当成单击。只是想放大看搜到的图，不该顺手留下 */
let first: { at: number; step?: Snapshot; found: boolean } = { at: 0, found: false }

let lastHit: string | undefined

function down(event: PointerEvent): void {
  if ((event.target as HTMLElement).closest('button')) return
  const from = at(event)
  const hit = (event.target as HTMLElement).closest<HTMLElement>('[data-tile]')?.dataset.tile
  lastHit = hit
  stage.value?.setPointerCapture(event.pointerId)
  menu.value = undefined
  const time = Date.now()
  if (time - first.at > 450)
    first = { at: time, step: past.at(-1), found: !!hit && foundIds.value.has(hit) }
  const adding = event.shiftKey || event.ctrlKey || event.metaKey
  const base = {
    from,
    hit,
    adding,
    fresh: false,
    moved: false,
    right: event.button === 2,
    cam: { ...cam.value }
  }
  const start = (type: Drag['type'], ids: string[] = []): void => {
    drag.value = { ...base, type, ids }
  }
  if (event.button || space.value) {
    panning.value = true
    start('pan')
  } else if (compare.value?.stack) {
    start('wipe')
    wipe(from)
  } else if (compare.value) start('compare')
  else if (focus.value) start('region')
  else if (hit) {
    // 没选中的按下就选中，接着拖就是拖它；已选中的等松手再定，好让人整组拖走
    const off = !!pickOf(hit)?.exclude
    const selected = pickedIds.value.includes(hit)
    if (!selected && !off) choose(adding ? [...pickedIds.value, hit] : [hit])
    start('tiles', locked.value || off ? [hit] : pickedIds.value)
    drag.value!.fresh = !selected
  } else start('box')
}
function move(event: PointerEvent): void {
  const d = drag.value
  if (!d) return
  // 在窗口外松开时收不到松手，回来别还黏着
  if (!event.buttons) return up(event)
  const point = at(event)
  const dx = point.sx - d.from.sx
  const dy = point.sy - d.from.sy
  if (!d.moved && Math.hypot(dx, dy) < 5) return
  d.moved = true
  if (d.type === 'pan') {
    steered = true
    fly({ ...d.cam, x: d.cam.x + dx, y: d.cam.y + dy }, false)
  } else if (d.type === 'wipe') wipe(point)
  else if (d.type === 'tiles') offset.value = { x: dx / cam.value.s, y: dy / cam.value.s }
  else if (d.type === 'box')
    marquee.value = {
      x: Math.min(point.x, d.from.x),
      y: Math.min(point.y, d.from.y),
      w: Math.abs(point.x - d.from.x),
      h: Math.abs(point.y - d.from.y)
    }
  else if (d.type === 'region' && d.hit === focus.value && focusItem.value?.kind === 'image') {
    const place = placeOf(d.hit)
    if (!place || locked.value) return
    const part = (value: number, origin: number, length: number): number =>
      Math.max(0, Math.min(100, ((value - origin) / length) * 100))
    const xs = [d.from.x, point.x].map((v) => part(v, place.x, place.w))
    const ys = [d.from.y, point.y].map((v) => part(v, place.y, heightOf(place)))
    drawing.value = {
      x: Math.min(...xs),
      y: Math.min(...ys),
      width: Math.abs(xs[0] - xs[1]),
      height: Math.abs(ys[0] - ys[1])
    }
  }
}
function up(event: PointerEvent): void {
  const d = drag.value
  const box = marquee.value
  const region = drawing.value
  drag.value = undefined
  panning.value = false
  marquee.value = undefined
  drawing.value = undefined
  if (!d || event.type === 'pointercancel') {
    offset.value = { x: 0, y: 0 }
    return
  }
  if (d.moved) {
    if (d.type === 'tiles') drop(d.ids, d.fresh)
    else if (d.type === 'box' && box) select(box, d.adding)
    else if (region && region.width > 1 && region.height > 1 && focus.value) {
      snap()
      pick(focus.value, { region })
    }
    return
  }
  if (d.type === 'pan') {
    if (!d.right || compare.value || focus.value || empty.value) return
    // 右键没选中的那张，先改选它，菜单里的操作才不会落到别的图上
    if (d.hit && !foundIds.value.has(d.hit) && !pickedIds.value.includes(d.hit) && !pickOf(d.hit))
      choose([d.hit])
    menu.value = { id: d.hit, x: event.clientX, y: event.clientY }
  } else if (d.type === 'compare') {
    if (!d.hit || !compare.value?.ids.includes(d.hit)) endCompare()
  } else if (d.type === 'region') {
    if (!d.hit) leaveFocus()
    else if (d.hit !== focus.value) zoomTo(d.hit)
    else if (focusItem.value?.kind === 'video') togglePlay()
  } else if (d.type === 'tiles' && d.hit) {
    if (d.fresh) return
    if (d.adding) toggle(d.hit)
    else choose([d.hit])
  } else if (!d.adding) choose([])
}
function drop(ids: string[], fresh: boolean): void {
  const { x, y } = offset.value
  offset.value = { x: 0, y: 0 }
  // 按下时刚选中的已经记过一步，选中加拖动算一次撤销
  if (!fresh || pickOf(ids[0])?.exclude) snap()
  const moved: Places = {}
  for (const id of ids) {
    const place = placeOf(id)
    if (place) moved[id] = { ...place, x: place.x + x, y: place.y + y }
  }
  keep(ids)
  regroup(moved)
  desk.place(moved, boardKey)
}
/** 框到的图 */
function inside(box: Box): string[] {
  return tiles.value
    .filter(
      ({ item, place }) =>
        !pickOf(item.id)?.exclude &&
        place.x < box.x + box.w &&
        place.x + place.w > box.x &&
        place.y < box.y + box.h &&
        place.y + heightOf(place) > box.y
    )
    .sort((a, b) => readingOrder(a.place, b.place))
    .map((tile) => tile.item.id)
}
function select(box: Box, adding: boolean): void {
  const hits = inside(box)
  choose(adding ? [...new Set([...pickedIds.value, ...hits])] : hits)
}
/** 还没松手，先让人看到会选中哪些 */
const catching = computed(() =>
  marquee.value && !locked.value ? new Set(inside(marquee.value)) : undefined
)
function lit(id: string): boolean {
  if (!catching.value) return badges.value.has(id)
  return catching.value.has(id) || (!!drag.value?.adding && badges.value.has(id))
}
/** 聚焦到所选：一张就放大看，几张就一起看全，没选就看全部 */
function focusSelection(): void {
  if (focus.value) return leaveFocus()
  if (active.value) return zoomTo(active.value)
  const box = bounds(pickedIds.value.flatMap((id) => placeOf(id) ?? []))
  if (box) fit(box, { max: 6, low: 50 })
  else fitAll()
}
function onDouble(event: MouseEvent): void {
  if (compare.value || (event.target as HTMLElement).closest('button')) return
  if (focus.value) {
    if (focusItem.value?.kind === 'image') leaveFocus()
    return
  }
  // 指针被画布捕获后，双击事件的目标永远是画布自己
  const id = lastHit
  if (!id) return
  const { step, found: loose } = first
  if (loose && (!step || past.includes(step))) while (past.length && past.at(-1) !== step) undo()
  zoomTo(id)
}
function onWheel(event: WheelEvent): void {
  steered = true
  zoomAt(event)
}

// ---- 自动收集：一个方向一行，没收到的先空着 ----
/** 开始收集前的那一步。撤到这里，收来的一起撤掉 */
let mark: Snapshot | undefined
const ratios = new Map<string, number>()
/** 正放大看、对比或拖着图时先不排，免得图从眼前跑掉 */
const busy = computed(() => !!focus.value || !!compare.value || !!drag.value?.moved)
function startGather(goal: string): void {
  remember()
  leaveFocus(false)
  if (compare.value) endCompare(false)
  clearFound()
  gather.clear(boardKey)
  snap()
  mark = past.at(-1)
  before = { ...cam.value }
  steered = false
  const similar = picked.value
    .slice(0, 16)
    .map(({ item, pick: { region, uses } }) => ({ ...item, region, uses }))
  const box = everything()
  void gather.start(goal, similar)
  collecting.value!.origin = {
    x: box?.x ?? 0,
    y: box ? box.y + box.h + TILE : 0,
    // 够一个方向排成一行
    width: GATHER_SHARE * 1.5 * TILE
  }
}
function gatherMore(): void {
  const run = collecting.value
  if (!run) return
  snap()
  mark = past.at(-1)
  steered = false
  // 用户挪过、整理过的也一起重排，同一个方向才能还在一行
  const members = gather.keptOf(boardKey, run).filter((item) => layout.value[item.id])
  run.placed = Object.fromEntries(members.map(({ id }) => [id, layout.value[id]]))
  const own = bounds(Object.values(run.placed))
  const rest = bounds(
    tiles.value.filter((tile) => !run.placed[tile.item.id]).map((tile) => tile.place)
  )
  const width = run.origin?.width ?? ROW
  // 往下会长出新的一行，下面有别的东西就整块挪到最下面
  const clear = own && (!rest || rest.y + rest.h <= own.y)
  const box = everything()
  run.origin = clear
    ? { x: own.x, y: own.y, width }
    : { x: box?.x ?? 0, y: box ? box.y + box.h + TILE : 0, width }
  void gather.more()
}
let laying = false
let stale = false
async function layGathered(): Promise<void> {
  stale = true
  if (laying) return
  laying = true
  try {
    while (stale && alive) {
      stale = false
      const run = collecting.value
      if (!run?.origin || busy.value) return
      const members = gather.keptOf(boardKey, run)
      const added = members.filter((item) => !layout.value[item.id])
      for (const { id, ratio } of await measure(added.filter((item) => !ratios.has(item.id))))
        ratios.set(id, ratio)
      if (!alive || collecting.value !== run) return
      if (busy.value) return
      const list = members.filter(({ id }) => {
        const now = layout.value[id]
        const old = run.placed[id]
        if (!now) return ratios.has(id)
        return old && old.x === now.x && old.y === now.y && old.w === now.w
      })
      const names = run.groups.length ? run.groups.map((g) => g.name) : ['1', '2', '3', '4']
      const shapes = names.flatMap((group) => {
        const own = list.filter((item) => item.direction === group)
        const count = members.filter((item) => item.direction === group).length
        const empty = run.state === 'done' ? 0 : Math.max(0, run.share - count)
        return [
          ...own.map(({ id }) => ({
            id,
            ratio: layout.value[id]?.ratio ?? ratios.get(id) ?? 1,
            group
          })),
          ...Array.from({ length: empty }, (_, n) => ({
            id: `wait:${group}:${n}`,
            ratio: 1.4,
            group
          }))
        ]
      })
      const { places } = arrange(shapes, { ...run.origin, space: TILE / 2 })
      run.waiting = shapes.flatMap(({ id, group }) =>
        id.startsWith('wait:') ? [{ ...places[id], group }] : []
      )
      const placed = Object.fromEntries(list.map(({ id }) => [id, places[id]]))
      if (list.some(({ id }) => layout.value[id])) settle()
      run.placed = placed
      desk.place(placed, boardKey)
      const arrived = added.filter((item) => placed[item.id])
      arrived.forEach(({ id }) => fresh.add(id))
      // 收集期间做的别的操作撤销时，收来的图不跟着消失
      for (const entry of past.slice(mark ? past.indexOf(mark) + 1 : 0)) {
        retain(entry, arrived, placed)
        Object.assign(entry.layout, placed)
      }
    }
  } finally {
    laying = false
  }
}
// 排版要等放大、对比、拖动结束，撤销不等：图一到就记进这期间的每一步
watch(
  () => gather.arrived,
  (batch) => {
    if (batch?.board !== boardKey) return
    for (const entry of past.slice(mark ? past.indexOf(mark) + 1 : 0))
      retain(entry, batch.items, layout.value)
  },
  { flush: 'sync' }
)
function toGathered(): void {
  const run = collecting.value
  const box = bounds([...(run?.waiting ?? []), ...Object.values(run?.placed ?? {})])
  const room = TILE / 2
  if (box && !steered && !busy.value) fit({ ...box, y: box.y - room, h: box.h + room })
}
watch(
  () => [collecting.value?.ids.length, busy.value],
  () => void layGathered()
)
watch(
  () => [collecting.value, collecting.value?.origin, collecting.value?.state],
  async () => {
    await layGathered()
    await nextTick()
    if (alive) toGathered()
  },
  { immediate: true }
)
watch(
  () => gather.trouble,
  (trouble) => {
    if (trouble?.board !== boardKey) return
    const { issue } = trouble
    const name = issue === 'full' ? 'creator.errors.full' : 'gather.' + issue
    emit('say', t(key + (['noVision', 'noPicture'].includes(issue) ? issue : name)))
    if (!collecting.value && !steered && before) fly(before)
  }
)
/** 标题跟着这次收来的第一张图走 */
const collectHeading = computed(() => {
  const run = collecting.value
  if (!run) return
  const ids = new Set(run.ids)
  const places = [
    ...run.waiting,
    ...tiles.value.filter((tile) => ids.has(tile.item.id)).map((tile) => tile.place)
  ]
  return places.sort(readingOrder)[0]
})
const collectCount = computed(() => {
  const run = collecting.value
  return run ? gather.keptOf(boardKey, run).length : 0
})
/** 拖进哪一组就归哪一组，拖出来就不归了；整组一起拖不算 */
function regroup(moved: Places): void {
  if (chat) return
  const areas = new Map<string, ReferencePlace[]>()
  for (const { item, place, found: loose } of tiles.value)
    if (item.direction && !loose && !moved[item.id])
      areas.set(item.direction, [...(areas.get(item.direction) ?? []), place])
  const boxes = [...areas].map(([name, places]) => ({ name, box: bounds(places)! }))
  const edge = TILE / 4
  desk.active.items = desk.active.items.map((item) => {
    const place = moved[item.id]
    if (!place || (item.direction && !areas.has(item.direction))) return item
    const x = place.x + place.w / 2
    const y = place.y + heightOf(place) / 2
    const direction = boxes.find(
      ({ box }) =>
        x > box.x - edge && x < box.x + box.w + edge && y > box.y - edge && y < box.y + box.h + edge
    )?.name
    return direction === item.direction ? item : { ...item, direction }
  })
}
// ---- 跟着图走的小条 ----
const bar = computed(() => {
  if (compare.value || locked.value || marquee.value) return
  const ids = focus.value ? [focus.value] : pickedIds.value
  const list = ids.flatMap((id) => itemOf(id) ?? [])
  const area = bounds(ids.flatMap((id) => placeOf(id) ?? []))
  const box = area && toScreen(area)
  // 图已经挪出画面，条子不能孤零零留在边上
  if (!list.length || !box || box.y + box.h < 56 || box.y > size.value.h) return
  return { ids, item: list[0], single: list.length === 1, items: list, box }
})
const barUses = computed(() =>
  referenceUses.filter(
    (use) =>
      !['camera', 'timing'].includes(use) || bar.value?.items.every((item) => item.kind === 'video')
  )
)
const hasUse = (use: ReferenceUse): boolean =>
  !!bar.value?.ids.every((id) => pickOf(id)?.uses.includes(use))
function floatAt(box: Box, low = 0): CSSProperties {
  const half = Math.min(250, size.value.w / 2)
  return {
    left: Math.max(half, Math.min(size.value.w - half, box.x + box.w / 2)) + 'px',
    top: Math.max(56, Math.min(box.y + box.h + 8 + low, size.value.h - foot.value - 34)) + 'px'
  }
}
const trackStyle = computed<CSSProperties>(() => {
  const box = bar.value?.box
  return box ? { left: box.x + 'px', width: box.w + 'px', top: box.y + box.h + 8 + 'px' } : {}
})
const canReuse = (item: ReferenceCandidate): boolean =>
  item.origin === 'aigc' && (item.ask ?? item.prompt) != null
/** 看着结果时，标出它是从哪几张来的 */
const origins = computed(() => {
  if (focus.value || compare.value) return []
  return [hovered.value, active.value].map(itemOf).find((item) => item?.from?.length)?.from ?? []
})
/** 分了组的，每组第一张图上面写名字。点名字就选中这一组 */
const labels = computed(() => {
  const groups = new Map<string, { ids: string[]; places: ReferencePlace[] }>()
  const groupOf = (name: string): { ids: string[]; places: ReferencePlace[] } => {
    const entry = groups.get(name) ?? { ids: [], places: [] }
    groups.set(name, entry)
    return entry
  }
  for (const { item, place } of [...tiles.value].sort((a, b) => readingOrder(a.place, b.place))) {
    if (!item.direction) continue
    const entry = groupOf(item.direction)
    entry.ids.push(item.id)
    entry.places.push(place)
  }
  if (collecting.value?.groups.length)
    for (const place of collecting.value.waiting) groupOf(place.group).places.push(place)
  return [...groups].map(([name, { ids, places }]) => {
    const { x, y } = [...places].sort(readingOrder)[0]
    return { name, ids, x, y }
  })
})
function styleOf(place: ReferencePlace, id?: string): CSSProperties {
  const current = (id && compare.value?.places[id]) || place
  const lifted =
    id && drag.value?.type === 'tiles' && drag.value.moved && drag.value.ids.includes(id)
  return {
    left: current.x + (lifted ? offset.value.x : 0) + 'px',
    top: current.y + (lifted ? offset.value.y : 0) + 'px',
    width: current.w + 'px',
    height: heightOf(current) + 'px',
    clipPath:
      compare.value?.stack && compare.value.ids[1] === id
        ? `inset(0 0 0 ${compare.value.cut * 100}%)`
        : undefined
  }
}
function dimmed(id: string): boolean {
  if (compare.value) return !compare.value.ids.includes(id)
  if (focus.value) return focus.value !== id
  return !!hinted.value && hinted.value !== id
}
function live(id: string): 'focus' | 'compare' | undefined {
  if (focus.value === id) return 'focus'
  return compare.value?.ids.includes(id) ? 'compare' : undefined
}
const grid = computed(() => {
  const step = 28 * cam.value.s * 2 ** Math.max(0, Math.ceil(-Math.log2(cam.value.s) - 0.4))
  return {
    backgroundPosition: `${cam.value.x}px ${cam.value.y}px`,
    backgroundSize: `${step}px ${step}px`
  }
})

// ---- 右键菜单 ----
const menuItem = computed(() => itemOf(menu.value?.id))
const menuOpen = computed({
  get: () => !!menu.value && (!menu.value.id || !!menuItem.value),
  set: (open) => {
    if (!open) menu.value = undefined
  }
})
/** 点在选中的图上，就对所有选中的图生效 */
function targets(id: string): string[] {
  return pickedIds.value.includes(id) ? pickedIds.value : [id]
}
const targetItems = (id: string): ReferenceCandidate[] =>
  targets(id).flatMap((entry) => itemOf(entry) ?? [])
function exclude(id: string): void {
  const off = pickOf(id)?.exclude
  snap()
  for (const entry of targets(id))
    if (off) setPicks(picks.value.filter((p) => p.id !== entry))
    else pick(entry, { exclude: true })
}
function openSource(item: ReferenceCandidate): void {
  const url = referenceLink(item, rangeOf(item.id).start || undefined)
  if (url) emit('source', url)
}

// ---- 输入框 ----
const text = computed({
  get: () => previous.value?.note ?? board.value.note ?? '',
  set: (note) => desk.edit({ note }, boardKey)
})
const mode = ref<BoardMode>(chat ? 'agent' : 'find')
const full = computed(
  () => board.value.items.length + jobs.value.length >= (chat ? CHAT_BOARD_LIMIT : BOARD_LIMIT)
)
const history: { text: string; ids: string[]; mode: BoardMode }[] = []
function remember(): void {
  history.push({ text: text.value, ids: [...pickedIds.value], mode: mode.value })
}
function restore(entry: { text: string; ids: string[]; mode: BoardMode }): void {
  choose(entry.ids.filter((id) => items.value.has(id)))
  mode.value = entry.mode
  text.value = entry.text
  void nextTick(() => composer.value?.focus())
}
function recall(): void {
  const last = history.at(-1)
  if (last) restore(last)
}
function reuse(item: ReferenceCandidate): void {
  leaveFocus()
  restore({ text: item.ask ?? item.prompt ?? '', ids: item.from ?? [], mode: item.kind })
}
function moveChip(from: number, to: number): void {
  if (locked.value) return
  snap()
  const list = picked.value.map(({ pick: entry }) => entry)
  const [entry] = list.splice(from, 1)
  list.splice(to, 0, entry)
  setPicks([...list, ...picks.value.filter((p) => p.exclude)])
}
function generate(input: GenerationInput, ratio?: number): void {
  remember()
  leaveFocus()
  if (compare.value) endCompare()
  // 结果长在参考图旁边
  const sources = pickedIds.value.flatMap((id) => layout.value[id] ?? [])
  const shape = ratio ?? sources[0]?.ratio ?? 16 / 9
  const box = bounds(sources)
  const near = box
    ? { x: box.x + box.w + GAP, y: sources.at(-1)!.y }
    : { x: center.value.x - (TILE * shape) / 2, y: center.value.y - TILE / 2 }
  const place = spot(taken.value, shape, near)
  generation.start(input, { place, ask: text.value.trim(), from: [...pickedIds.value] })
  text.value = ''
  choose([])
  // 输入框收起一行后再算位置
  setTimeout(() => alive && reveal(boxOf(place)), 60)
}
function jobText(job: GenerationJob): string {
  if (job.state === 'queued') return t(key + 'job.queued')
  if (job.state === 'failed')
    return [t(key + 'creator.errors.' + job.issue), job.reason].filter(Boolean).join(' ')
  return [t(key + 'job.' + job.input.kind), job.progress].filter(Boolean).join(' ')
}
watch(
  () => generation.finished,
  (done) => {
    if (done?.board !== boardKey) return
    // 撤销以前的操作不该把刚生成的图也撤掉
    for (const entry of past) retain(entry, done.items, layout.value)
    done.items.forEach(({ id }) => fresh.add(id))
    // 输入框空着就把结果选上，接着说一句就能改下一版
    if (text.value || picked.value.length || focus.value || compare.value || locked.value) return
    const [{ id }] = done.items
    choose([id])
    const place = layout.value[id]
    if (place) reveal(boxOf(place))
  }
)
function decide(action: ReferenceAction): void {
  if (!props.question || locked.value) return
  if (action !== 'stop' && jobs.value.some((job) => job.state === 'running')) {
    emit('say', t(key + 'creator.errors.busy'))
    return
  }
  // 对话那边只认编号，把「图1」写成「图1（I3）」
  const named = tags.value.map((tag, n) => `${tag}（${pickedIds.value[n]}）`)
  const note = replaceTags(text.value.trim(), tags.value, named).slice(0, REFERENCE_NOTE_MAX)
  answered.value = true
  emit('answer', { action, note, picks: action === 'stop' ? [] : picks.value })
}
function toAgent(): void {
  emit('agent', { action: 'confirm', note: text.value.trim(), picks: picks.value }, tags.value)
}

// ---- 键盘：输入框空着时，这些键归画布 ----
function ownInput(target: EventTarget | null): boolean {
  return target instanceof HTMLTextAreaElement && !!bottom.value?.contains(target)
}
function otherField(target: EventTarget | null): boolean {
  return (
    !ownInput(target) &&
    target instanceof HTMLElement &&
    !!target.closest('input,textarea,select,[contenteditable],[role="combobox"]')
  )
}
function onKey(event: KeyboardEvent): void {
  if (event.isComposing || event.defaultPrevented || otherField(event.target)) return
  const typing = ownInput(event.target) && !!text.value
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') {
    if (typing || event.shiftKey) return
    event.preventDefault()
    undo()
    return
  }
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'a') {
    if (typing || focus.value || compare.value) return
    event.preventDefault()
    if (event.shiftKey) invert()
    else choose(inOrder())
    return
  }
  if (event.ctrlKey || event.metaKey || event.altKey) return
  if (event.key === 'Escape') {
    if (menu.value) menu.value = undefined
    else if (compare.value) endCompare()
    else if (focus.value) leaveFocus()
    else if (ownInput(event.target) && !pickedIds.value.length) stage.value?.focus()
    else choose([])
    return
  }
  if (typing) return
  if (event.key === 'Delete') discard(focus.value ? [focus.value] : pickedIds.value)
  else if (event.key === ' ' && !(event.target as HTMLElement).closest?.('button')) {
    event.preventDefault()
    space.value = true
  } else if (ownInput(event.target)) {
    // 字母和回车留给输入框
  } else if (event.key.toLowerCase() === 'f') {
    event.preventDefault()
    if (!compare.value) focusSelection()
  } else if (event.key === 'Home') {
    leaveFocus(false)
    endCompare(false)
    fitAll()
  } else if (event.key === 'Enter' && event.target === stage.value) {
    event.preventDefault()
    composer.value?.focus()
  } else if (focus.value && ['ArrowLeft', 'ArrowRight'].includes(event.key)) {
    event.preventDefault()
    stepFocus(event.key === 'ArrowLeft' ? -1 : 1)
  }
}
function onKeyUp(event: KeyboardEvent): void {
  if (event.key === ' ') space.value = false
}
const clearSpace = (): void => {
  space.value = false
}

let observer: ResizeObserver | undefined
function resize(): void {
  if (stage.value) size.value = { w: stage.value.clientWidth, h: stage.value.clientHeight }
  if (bottom.value) foot.value = bottom.value.offsetHeight + 30
}
onMounted(() => {
  observer = new ResizeObserver(resize)
  observer.observe(stage.value!)
  if (bottom.value) observer.observe(bottom.value)
  resize()
  fitAll(false)
  composer.value?.focus()
  document.addEventListener('keydown', onKey)
  document.addEventListener('keyup', onKeyUp)
  document.addEventListener('paste', onPaste)
  window.addEventListener('blur', clearSpace)
  if (board.value.unavailable)
    emit('say', t(key + 'unavailable', { count: board.value.unavailable }))
})
// 旁边的网页一开一关，画布宽度变一大截，重新看全
watch(
  () => props.web,
  () => {
    leaveFocus(false)
    if (compare.value) endCompare(false)
    // 先让输入框按新宽度折好行，再量画布还剩多大
    void nextTick(() =>
      requestAnimationFrame(() => {
        if (!alive) return
        resize()
        fitAll()
      })
    )
  }
)
onBeforeUnmount(() => {
  alive = false
  observer?.disconnect()
  clearTimeout(settleTimer)
  document.removeEventListener('keydown', onKey)
  document.removeEventListener('keyup', onKeyUp)
  document.removeEventListener('paste', onPaste)
  window.removeEventListener('blur', clearSpace)
})
const empty = computed(
  () => !board.value.items.length && !jobs.value.length && !group.value && !collecting.value
)
defineExpose({ receive, discard })
</script>

<template>
  <div class="canvas" @dragenter.prevent @dragover.prevent @drop.prevent.stop="onDrop">
    <div
      ref="stage"
      class="stage"
      :class="{
        pan: panning || space,
        draw: focusItem?.kind === 'image' && !locked,
        wipe: compare?.stack,
        incoming
      }"
      :style="grid"
      tabindex="-1"
      @mousedown.prevent="stage?.focus({ preventScroll: true })"
      @pointerdown="down"
      @pointermove="move"
      @pointerup="up"
      @pointercancel="up"
      @wheel.prevent="onWheel"
      @dblclick="onDouble"
      @contextmenu.prevent
    >
      <div
        class="world"
        :class="{ flying }"
        :style="{
          transform: `translate(${cam.x}px, ${cam.y}px) scale(${cam.s})`,
          '--k': 1 / cam.s
        }"
      >
        <button
          v-for="label in labels"
          :key="label.name"
          type="button"
          class="label name"
          :class="{ dim: focus || compare }"
          :disabled="locked || !!focus || !!compare"
          :style="{ left: label.x + 'px', top: label.y + 'px' }"
          @click="choose(label.ids)"
        >
          {{ label.name }}
        </button>
        <div
          v-if="collecting && collectHeading"
          class="label results gather"
          :class="{ dim: focus || compare }"
          :style="{ left: collectHeading.x + 'px', top: collectHeading.y + 'px' }"
        >
          <b v-if="collecting.goal">{{ collecting.goal }}</b>
          <span role="status">{{
            collecting.state === 'planning'
              ? t(key + 'gather.planning')
              : t(key + 'gather.count', { seen: collecting.seen, kept: collectCount })
          }}</span>
          <template v-if="!gather.running">
            <AppButton variant="soft" size="small" :disabled="full" @click="gatherMore">{{
              t(key + 'gather.more')
            }}</AppButton>
            <AppButton
              variant="soft"
              size="small"
              :aria-label="t(key + 'gather.close')"
              :title="t(key + 'gather.close')"
              @click="gather.clear()"
            >
              <template #icon><PhX /></template>
            </AppButton>
          </template>
        </div>
        <div
          v-for="(place, n) in collecting?.waiting"
          :key="'w' + n"
          class="tile wait"
          :class="{ dim: focus || compare }"
          :style="styleOf(place)"
        />
        <div
          v-if="group && heading"
          class="label results"
          :class="{ dim: focus || compare }"
          :style="{ left: heading.x + 'px', top: heading.y + 'px' }"
        >
          <b>{{ group.query || t(key + 'looking') }}</b>
          <template v-if="!skeleton.length">
            <span>{{ found.length }}</span>
            <AppButton variant="soft" size="small" @click="emit('web', group.query)">
              <template #icon><PhGlobe /></template>{{ t(key + 'web') }}
            </AppButton>
            <AppButton v-if="found.length" variant="soft" size="small" @click="keepAll">{{
              t(key + 'keepAll')
            }}</AppButton>
          </template>
          <AppButton variant="soft" size="small" @click="clearFound">{{
            t(key + 'clearFound')
          }}</AppButton>
        </div>
        <div
          v-for="(place, n) in skeleton"
          :key="'s' + n"
          class="tile wait"
          :style="styleOf(place)"
        />
        <div
          v-for="{ item, place, found: loose } in tiles"
          :key="item.id"
          class="tile"
          :data-tile="item.id"
          :class="{
            on: lit(item.id),
            excluded: pickOf(item.id)?.exclude,
            dim: dimmed(item.id),
            lift: drag?.moved && drag.ids.includes(item.id),
            settle: settling,
            fresh: fresh.has(item.id),
            loose,
            origin: origins.includes(item.id),
            top: live(item.id),
            stacked: compare?.stack
          }"
          :style="styleOf(place, item.id)"
          @mouseenter="hovered = item.id"
          @mouseleave="hovered = undefined"
          @animationend.self="fresh.delete(item.id)"
        >
          <BoardTile
            :item="item"
            :badge="lit(item.id) ? badges.get(item.id) : undefined"
            :excluded="pickOf(item.id)?.exclude"
            :kept="!loose && resultIds.has(item.id)"
            :region="(focus === item.id && drawing) || pickOf(item.id)?.region"
            :clip="clipOf(item)"
            :live="live(item.id)"
            :still="!!focus || !!compare"
            :muted="muted"
            :pickable="!locked && !focus && !compare && !marquee"
            @toggle="toggle(item.id)"
            @player="onPlayer"
            @tick="onTick"
            @ratio="onRatio"
            @update:muted="live(item.id) === 'focus' && (muted = $event)"
            @broken="live(item.id) && emit('say', t(key + 'playError'))"
          />
        </div>
        <div
          v-for="job in jobs"
          :key="job.id"
          class="tile"
          :class="{
            wait: job.state !== 'failed',
            failed: job.state === 'failed',
            dim: focus || compare
          }"
          :style="styleOf(job.place)"
        >
          <div class="job" :style="{ width: job.place.w * cam.s - 16 + 'px' }">
            <span :role="job.state === 'failed' ? 'alert' : 'status'" :title="jobText(job)">{{
              jobText(job)
            }}</span>
            <div>
              <AppButton
                v-if="job.state === 'failed' && !['expired', 'partial'].includes(job.issue!)"
                size="small"
                variant="soft"
                @click="generation.retry(job)"
                >{{ t(key + (job.resumable ? 'job.resume' : 'retry')) }}</AppButton
              >
              <AppButton
                size="small"
                variant="soft"
                :loading="job.stopping"
                @click="generation.stop(job)"
                >{{
                  t(
                    key +
                      (job.state === 'running'
                        ? 'job.stop'
                        : job.state === 'queued'
                          ? 'job.cancel'
                          : 'job.remove')
                  )
                }}</AppButton
              >
            </div>
          </div>
        </div>
        <div
          v-if="marquee"
          class="marquee"
          :style="{
            left: marquee.x + 'px',
            top: marquee.y + 'px',
            width: marquee.w + 'px',
            height: marquee.h + 'px'
          }"
        />
      </div>
      <div
        v-if="compare?.stack && comparedBox"
        class="seam"
        :style="{
          left: comparedBox.x + comparedBox.w * compare.cut + 'px',
          top: comparedBox.y + 'px',
          height: comparedBox.h + 'px'
        }"
      >
        <span><PhArrowsHorizontal weight="bold" /></span>
      </div>
    </div>

    <div class="corner">
      <template v-if="!empty">
        <AppButton v-if="!web && !chat" variant="soft" @click="emit('web')">
          <template #icon><PhGlobe /></template>{{ t(key + 'web') }}
        </AppButton>
        <AppButton variant="soft" :disabled="gather.running" @click="tidy">{{
          t(key + 'tidy')
        }}</AppButton>
        <AppButton
          variant="soft"
          class="zoom"
          :title="t(key + 'showAll')"
          :aria-label="t(key + 'showAll')"
          @click="
            () => {
              leaveFocus(false)
              endCompare(false)
              fitAll()
            }
          "
          >{{ Math.round(cam.s * 100) }}%</AppButton
        >
      </template>
    </div>

    <div v-if="empty" class="hello">
      <PhImages />
      <strong>{{ t(key + 'dropHere') }}</strong>
      <div>
        <AppButton v-if="!web" variant="soft" @click="emit('web')">
          <template #icon><PhGlobe /></template>{{ t(key + 'web') }}
        </AppButton>
        <AppButton variant="soft" @click="emit('assets')">
          <template #icon><PhCube /></template>{{ t(key + 'assets') }}
        </AppButton>
        <AppButton variant="soft" @click="composer?.pickFiles()">
          <template #icon><PhFolderOpen /></template>{{ t(key + 'files') }}
        </AppButton>
      </div>
    </div>

    <div
      v-if="compare && comparedBox"
      class="float"
      :class="{ hide: flying }"
      :style="floatAt(comparedBox)"
    >
      <template v-if="compared.some((item) => item.kind === 'video')">
        <AppButton
          variant="text"
          size="small"
          :disabled="!pair.span.value"
          :aria-label="t(key + (pair.playing.value ? 'pause' : 'playClips'))"
          @click="pair.toggle"
        >
          <template #icon
            ><PhPause v-if="pair.playing.value" weight="fill" /><PhPlay v-else weight="fill"
          /></template>
        </AppButton>
        <input
          type="range"
          min="0"
          :max="pair.span.value"
          step="0.05"
          :value="pair.elapsed.value"
          :aria-label="t(key + 'timeline')"
          @input="pair.seek(Number(($event.target as HTMLInputElement).value))"
        />
        <span v-if="pair.failed.value" role="alert">{{ t(key + 'playError') }}</span>
      </template>
      <AppSegmented
        v-else
        :model-value="compare.stack ? 'stack' : 'side'"
        :options="views"
        :aria-label="t(key + 'compare')"
        @update:model-value="arrangeCompare($event === 'stack')"
      >
        <template #default="{ option }">{{ t(key + option) }}</template>
      </AppSegmented>
      <AppButton
        variant="text"
        size="small"
        :aria-label="t(key + 'endCompare')"
        :title="t(key + 'endCompare')"
        @click="endCompare()"
      >
        <template #icon><PhX /></template>
      </AppButton>
    </div>
    <template v-else-if="bar">
      <BoardTrack
        v-if="focus && bar.item.kind === 'video' && durations[bar.item.id] && !flying"
        :style="trackStyle"
        :duration="durations[bar.item.id]"
        :start="range.start"
        :end="range.end"
        :now="now"
        @seek="seek"
        @trim="trim"
      />
      <div
        class="float"
        :class="{ hide: flying || drag?.moved }"
        :style="floatAt(bar.box, focus && bar.item.kind === 'video' ? 44 : 0)"
      >
        <template v-if="foundIds.has(bar.item.id)">
          <AppButton variant="text" size="small" @click="keep([bar.item.id])">
            <template #icon><PhCheck /></template>{{ t(key + 'keep') }}
          </AppButton>
        </template>
        <template v-else>
          <AppButton
            v-for="use in barUses"
            :key="use"
            size="small"
            :variant="hasUse(use) ? 'primary' : 'text'"
            :aria-pressed="hasUse(use)"
            @click="toggleUse(bar.ids, use)"
            >{{ t(key + 'uses.' + use) }}</AppButton
          >
          <AppButton
            v-if="focus && pickOf(bar.item.id)?.region"
            variant="text"
            size="small"
            @click="pick(bar.item.id, { region: undefined })"
            >{{ t(key + 'clear') }}</AppButton
          >
          <AppButton
            v-else-if="!focus && bar.single"
            variant="text"
            size="small"
            @click="zoomTo(bar.item.id)"
          >
            <template #icon
              ><PhFilmStrip v-if="bar.item.kind === 'video'" /><PhCrop v-else
            /></template>
            {{ t(key + (bar.item.kind === 'video' ? 'cut' : 'crop')) }}
          </AppButton>
          <AppButton
            v-if="bar.single && canReuse(bar.item)"
            variant="text"
            size="small"
            @click="reuse(bar.item)"
          >
            <template #icon><PhArrowsClockwise /></template>{{ t(key + 'again') }}
          </AppButton>
        </template>
        <AppButton
          v-if="focus && bar.item.kind === 'video'"
          variant="text"
          size="small"
          :aria-label="t(key + (muted ? 'unmute' : 'mute'))"
          :title="t(key + (muted ? 'unmute' : 'mute'))"
          @click="muted = !muted"
        >
          <template #icon><PhSpeakerSlash v-if="muted" /><PhSpeakerHigh v-else /></template>
        </AppButton>
      </div>
    </template>

    <div ref="bottom" class="bottom">
      <div v-if="locked" class="status" role="status">
        {{ t(key + 'status.' + (previous?.action ?? 'confirm')) }}
      </div>
      <BoardComposer
        v-else
        ref="composer"
        v-model:text="text"
        v-model:mode="mode"
        :picked="picked"
        :tags="tags"
        :chat="chat"
        :finding="group?.state === 'loading' || linking"
        :gathering="gather.running"
        :full="full"
        @find="(query: string, kind: ReferenceKind) => search({ query, kind })"
        @similar="searchSimilar"
        @gather="startGather"
        @ungather="gather.stop()"
        @link="addLink"
        @generate="generate"
        @decide="decide"
        @agent="toAgent"
        @models="emit('models')"
        @web="emit('web')"
        @assets="emit('assets')"
        @files="addFiles([...$event])"
        @compare="startCompare"
        @unpick="toggle"
        @hover="hinted = $event"
        @move="moveChip"
        @recall="recall"
      />
    </div>

    <AppDropdown v-model:open="menuOpen" :trigger="[]" :anchor-point="menu">
      <span />
      <template #overlay>
        <AppMenu v-if="menuItem">
          <AppMenuItem v-if="foundIds.has(menuItem.id)" @click="choose([menuItem.id])">
            <template #icon><PhCheck /></template>{{ t(key + 'keep') }}
          </AppMenuItem>
          <AppMenuItem @click="zoomTo(menuItem.id)">
            <template #icon><PhArrowsOutSimple /></template>{{ t(key + 'enlarge') }}<kbd>F</kbd>
          </AppMenuItem>
          <AppMenuItem v-if="!locked && !foundIds.has(menuItem.id)" @click="exclude(menuItem.id)">
            <template #icon><PhProhibit /></template>
            {{ t(key + (pickOf(menuItem.id)?.exclude ? 'include' : 'exclude')) }}
          </AppMenuItem>
          <AppMenuItem v-if="menuItem.origin === 'web'" @click="openSource(menuItem)">
            <template #icon><PhArrowSquareOut /></template>{{ t(key + 'source') }}
          </AppMenuItem>
          <AppMenuItem @click="emit('collect', targetItems(menuItem.id))">
            <template #icon><PhStar /></template>{{ t(key + 'collectOne') }}
          </AppMenuItem>
          <AppMenuItem v-if="chat" @click="emit('copy', targetItems(menuItem.id))">
            <template #icon><PhCopy /></template>{{ t(key + 'copy') }}
          </AppMenuItem>
          <template v-if="!chat && !foundIds.has(menuItem.id)">
            <AppMenuDivider />
            <AppMenuItem danger @click="discard(targets(menuItem.id))">
              <template #icon><PhTrash /></template>{{ t(key + 'remove') }}<kbd>Delete</kbd>
            </AppMenuItem>
          </template>
        </AppMenu>
        <AppMenu v-else>
          <template v-if="!locked">
            <AppMenuItem @click="choose(inOrder())"
              >{{ t(key + 'selectAll') }}<kbd>Ctrl+A</kbd></AppMenuItem
            >
            <AppMenuItem @click="invert"
              >{{ t(key + 'invert') }}<kbd>Ctrl+Shift+A</kbd></AppMenuItem
            >
            <AppMenuItem v-if="pickedIds.length" @click="choose([])"
              >{{ t(key + 'selectNone') }}<kbd>Esc</kbd></AppMenuItem
            >
            <AppMenuDivider />
          </template>
          <AppMenuItem v-if="pickedIds.length" @click="focusSelection"
            >{{ t(key + 'focusPicked') }}<kbd>F</kbd></AppMenuItem
          >
          <AppMenuItem @click="fitAll()">{{ t(key + 'showAll') }}<kbd>Home</kbd></AppMenuItem>
          <AppMenuItem :disabled="gather.running" @click="tidy">{{ t(key + 'tidy') }}</AppMenuItem>
        </AppMenu>
      </template>
    </AppDropdown>
  </div>
</template>

<style scoped>
.canvas {
  position: absolute;
  inset: 0;
  overflow: hidden;
}
.stage {
  position: absolute;
  inset: 0;
  overflow: hidden;
  outline: none;
  touch-action: none;
  user-select: none;
  background-image: radial-gradient(circle, var(--color-border-subtle) 1px, transparent 1.2px);
}
.stage.pan {
  cursor: grab;
}
.stage.wipe {
  cursor: ew-resize;
}
.stage.incoming {
  box-shadow: inset 0 0 0 2px var(--color-border-focus);
}
.world {
  position: absolute;
  top: 0;
  left: 0;
  width: 0;
  height: 0;
  transform-origin: 0 0;
}
.world.flying {
  transition: transform 0.42s cubic-bezier(0.22, 0.8, 0.24, 1);
}
.tile {
  position: absolute;
  border-radius: calc(var(--radius-sm) * var(--k));
  background: var(--color-bg-sunken);
  transition:
    opacity 0.25s,
    box-shadow 0.15s;
}
.tile.settle {
  transition:
    left 0.42s cubic-bezier(0.22, 0.8, 0.24, 1),
    top 0.42s cubic-bezier(0.22, 0.8, 0.24, 1),
    width 0.42s cubic-bezier(0.22, 0.8, 0.24, 1),
    height 0.42s cubic-bezier(0.22, 0.8, 0.24, 1),
    opacity 0.25s;
}
.tile:hover {
  box-shadow: 0 0 0 calc(2px * var(--k)) var(--color-border-strong);
}
.tile.on {
  box-shadow: 0 0 0 calc(3px * var(--k)) var(--color-text-primary);
}
.tile.origin {
  outline: calc(2px * var(--k)) dashed var(--color-text-secondary);
  outline-offset: calc(3px * var(--k));
}
.tile.excluded :deep(.media) {
  filter: grayscale(1) brightness(0.4);
}
.tile.dim,
.label.dim {
  opacity: 0.1;
}
.tile.top {
  z-index: 5;
}
.tile.stacked :deep(img),
.tile.stacked :deep(video) {
  object-fit: contain;
}
.tile.lift {
  z-index: 9;
  cursor: grabbing;
  box-shadow:
    0 0 0 calc(3px * var(--k)) var(--color-text-primary),
    0 calc(14px * var(--k)) calc(34px * var(--k)) var(--shadow-color);
}
.stage.draw .tile.top {
  cursor: crosshair;
}
.tile.fresh {
  animation: grow 0.4s cubic-bezier(0.2, 0.9, 0.3, 1.1);
}
@keyframes grow {
  from {
    opacity: 0.2;
    transform: scale(0.94);
  }
}
.tile.wait {
  background: linear-gradient(
      100deg,
      color-mix(in srgb, var(--color-bg-surface-hover) 45%, transparent) 30%,
      var(--color-bg-surface-hover) 50%,
      color-mix(in srgb, var(--color-bg-surface-hover) 45%, transparent) 70%
    )
    0 0 / 300% 100%;
  animation: shimmer 1.6s linear infinite;
}
@keyframes shimmer {
  from {
    background-position: 100% 0;
  }
  to {
    background-position: -50% 0;
  }
}
.tile.failed {
  background: var(--color-bg-surface);
}
.job {
  position: absolute;
  top: 50%;
  left: 50%;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--space-2);
  min-width: 11rem;
  transform: translate(-50%, -50%) scale(var(--k));
  color: var(--color-text-secondary);
  font-size: var(--font-size-sm);
  text-align: center;
  overflow-wrap: anywhere;
}
.job > span {
  display: -webkit-box;
  overflow: hidden;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 5;
}
.job > div {
  display: flex;
  gap: var(--space-2);
}
.job [role='alert'] {
  color: var(--color-danger-text);
}
.label {
  position: absolute;
  padding-bottom: var(--space-2);
  transform: translateY(-100%) scale(var(--k));
  transform-origin: 0 100%;
  font-weight: var(--font-weight-semibold);
  white-space: nowrap;
}
.label.name {
  padding-inline: 0;
  border: 0;
  background: none;
  color: inherit;
  font: inherit;
  font-weight: var(--font-weight-semibold);
  cursor: pointer;
}
.label.name:disabled {
  cursor: default;
}
.label.name:hover:enabled {
  text-decoration: underline;
  text-underline-offset: 0.25em;
}
.results.gather {
  padding-bottom: var(--space-9);
}
.results {
  display: flex;
  align-items: center;
  gap: var(--space-2);
}
.results b {
  max-width: 24rem;
  overflow: hidden;
  text-overflow: ellipsis;
}
.results span {
  color: var(--color-text-secondary);
}
.marquee {
  position: absolute;
  border: calc(1px * var(--k)) solid var(--color-text-primary);
  background: color-mix(in srgb, var(--color-text-primary) 8%, transparent);
  pointer-events: none;
}
.seam {
  position: absolute;
  width: 2px;
  margin-left: -1px;
  background: var(--color-text-on-solid);
  pointer-events: none;
}
.seam span {
  position: absolute;
  top: 50%;
  left: 50%;
  display: grid;
  place-items: center;
  width: var(--space-8);
  height: var(--space-8);
  border-radius: var(--radius-full);
  background: var(--color-bg-inverse);
  color: var(--color-text-inverse);
  transform: translate(-50%, -50%);
}
.corner {
  position: absolute;
  top: var(--space-3);
  right: var(--space-4);
  display: flex;
  gap: var(--space-2);
}
.zoom {
  min-width: 4rem;
  font-variant-numeric: tabular-nums;
}
.hello {
  position: absolute;
  inset: 32% 0 auto;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--space-4);
  font-size: var(--font-size-md);
  pointer-events: none;
}
.hello > svg {
  font-size: var(--space-9);
  color: var(--color-text-muted);
}
.hello > div {
  display: flex;
  gap: var(--space-2);
  pointer-events: auto;
}
.float {
  position: absolute;
  display: flex;
  align-items: center;
  gap: 2px;
  padding: var(--space-1);
  border: 1px solid var(--color-border-subtle);
  border-radius: var(--radius-xl);
  background: var(--color-bg-raised);
  box-shadow: var(--shadow-menu);
  white-space: nowrap;
  transform: translateX(-50%);
  transition: opacity 0.15s;
}
.float.hide {
  opacity: 0;
  pointer-events: none;
}
.float input {
  width: 15rem;
  accent-color: var(--color-text-primary);
}
.float [role='alert'] {
  color: var(--color-danger-text);
}
.bottom {
  position: absolute;
  bottom: var(--space-4);
  left: 50%;
  width: min(52rem, calc(100% - var(--space-8)));
  transform: translateX(-50%);
}
.status {
  width: fit-content;
  margin: 0 auto;
  padding: var(--space-2) var(--space-4);
  border-radius: var(--radius-full);
  background: var(--color-bg-raised);
  box-shadow: var(--shadow-menu);
}
@media (prefers-reduced-motion: reduce) {
  .tile,
  .tile.settle,
  .world.flying,
  .float {
    animation: none;
    transition: none;
  }
}
kbd {
  margin-left: auto;
  padding-left: var(--space-6);
  color: var(--color-text-muted);
  font: inherit;
  font-size: var(--font-size-xs);
}
</style>
