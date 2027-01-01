import { computed, onBeforeUnmount, ref, watch, type Ref, type ComputedRef } from 'vue'

const PANE_WIDTHS_KEY = 'assistant-pane-widths'

type PaneName = 'browser' | 'activity'
type PaneWidths = Partial<Record<PaneName, number>>

interface PaneRange {
  min: number
  max: number
  /** 没拖过时的宽度 */
  fallback: number
}

function readWidths(): PaneWidths {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(PANE_WIDTHS_KEY) ?? '{}')
    if (!stored || typeof stored !== 'object') return {}
    return Object.fromEntries(
      Object.entries(stored).filter(([, value]) => Number.isFinite(value) && value > 0)
    )
  } catch {
    return {}
  }
}

/**
 * 助手页各栏拖出来的宽度，所有对话共用一份。
 *
 * 必须是模块级：换对话会重建面板，而几个对话标签页又各自 keep-alive 着，
 * 每个面板自己记的话，切过去看到的就是旧宽度。
 */
export const paneWidths = ref<PaneWidths>(readWidths())

function saveWidths(): void {
  try {
    localStorage.setItem(PANE_WIDTHS_KEY, JSON.stringify(paneWidths.value))
  } catch {
    // 存不下就只在这次运行里生效
  }
}

interface PaneResize {
  width: ComputedRef<number | undefined>
  minWidth: ComputedRef<number>
  maxWidth: ComputedRef<number>
  dragging: Ref<boolean>
  start: (event: PointerEvent) => void
  finish: () => void
  reset: () => void
  keydown: (event: KeyboardEvent) => void
}

/**
 * 靠右的一栏，拖左边线调宽度，向左拖变宽。
 *
 * 存的是用户拖出来的宽度，显示时再按 `range` 收进当前窗口放得下的范围：
 * 窗口临时变窄不会改掉存下来的值，变宽后恢复。
 */
export function usePaneResize(
  name: PaneName,
  pane: Ref<HTMLElement | null>,
  enabled: ComputedRef<boolean>,
  range: (available: number) => PaneRange
): PaneResize {
  const available = ref(0)
  const requested = computed({
    get: () => paneWidths.value[name],
    set: (value) => {
      paneWidths.value = { ...paneWidths.value, [name]: value }
    }
  })
  const dragging = ref(false)
  const limits = computed(() => range(available.value))
  const minWidth = computed(() => limits.value.min)
  const maxWidth = computed(() => limits.value.max)
  const clamp = (value: number): number =>
    Math.round(Math.max(minWidth.value, Math.min(maxWidth.value, value)))
  const width = computed(() =>
    available.value > 0 ? clamp(requested.value ?? limits.value.fallback) : undefined
  )
  let observer: ResizeObserver | null = null
  let pointerId: number | null = null
  let startX = 0
  let startWidth = 0
  let originalWidth: number | undefined
  let originalCursor = ''
  let originalSelection = ''

  function move(event: PointerEvent): void {
    if (event.pointerId !== pointerId) return
    requested.value = clamp(startWidth + startX - event.clientX)
  }

  function finish(): void {
    if (!dragging.value) return
    document.removeEventListener('pointermove', move)
    document.removeEventListener('pointerup', end)
    document.removeEventListener('pointercancel', end)
    document.removeEventListener('keydown', cancel)
    window.removeEventListener('blur', finish)
    document.body.style.cursor = originalCursor
    document.body.style.userSelect = originalSelection
    pointerId = null
    dragging.value = false
    saveWidths()
  }

  function end(event: PointerEvent): void {
    if (event.pointerId === pointerId) finish()
  }

  function cancel(event: KeyboardEvent): void {
    if (event.key !== 'Escape') return
    event.preventDefault()
    requested.value = originalWidth
    finish()
  }

  function start(event: PointerEvent): void {
    if (!enabled.value || event.button !== 0 || dragging.value || width.value === undefined) return
    event.preventDefault()
    startX = event.clientX
    startWidth = width.value
    originalWidth = requested.value
    pointerId = event.pointerId
    originalCursor = document.body.style.cursor
    originalSelection = document.body.style.userSelect
    document.body.style.cursor = 'col-resize'
    document.body.style.userSelect = 'none'
    dragging.value = true
    document.addEventListener('pointermove', move)
    document.addEventListener('pointerup', end)
    document.addEventListener('pointercancel', end)
    document.addEventListener('keydown', cancel)
    window.addEventListener('blur', finish)
  }

  function reset(): void {
    finish()
    requested.value = undefined
    saveWidths()
  }

  function keydown(event: KeyboardEvent): void {
    if (!enabled.value || dragging.value || width.value === undefined) return
    const values: Partial<Record<string, number>> = {
      ArrowLeft: width.value + 24,
      ArrowRight: width.value - 24,
      Home: minWidth.value,
      End: maxWidth.value
    }
    const next = values[event.key]
    if (next === undefined) return
    event.preventDefault()
    requested.value = clamp(next)
    saveWidths()
  }

  watch(
    pane,
    (element) => {
      observer?.disconnect()
      const parent = element?.parentElement
      if (!parent) return
      const measure = (): void => {
        available.value = parent.getBoundingClientRect().width
      }
      observer = new ResizeObserver(measure)
      observer.observe(parent)
      measure()
    },
    { flush: 'post' }
  )

  watch(
    enabled,
    (value) => {
      if (!value) finish()
    },
    { flush: 'sync' }
  )
  onBeforeUnmount(() => {
    finish()
    observer?.disconnect()
  })

  return { width, minWidth, maxWidth, dragging, start, finish, reset, keydown }
}
