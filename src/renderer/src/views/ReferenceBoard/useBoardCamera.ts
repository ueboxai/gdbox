import { computed, onBeforeUnmount, ref, type ComputedRef, type Ref } from 'vue'
import type { Box } from './boardLayout'

export interface Camera {
  x: number
  y: number
  s: number
}
export interface Point {
  /** 相对画布左上角的像素 */
  sx: number
  sy: number
  /** 画布坐标 */
  x: number
  y: number
}
interface FitOptions {
  max?: number
  /** 图下面还要留给工具条的高度 */
  low?: number
  animate?: boolean
}

const EDGE = 24
/** 顶部一排按钮的高度 */
const TOP = 58
const FLY_MS = 430

/** 画布的镜头：缩放、平移、飞到某处 */
export function useBoardCamera(
  stage: Ref<HTMLElement | undefined>,
  foot: Ref<number>
): {
  cam: Ref<Camera>
  size: Ref<{ w: number; h: number }>
  flying: Ref<boolean>
  center: ComputedRef<{ x: number; y: number }>
  fly: (next: Camera, animate?: boolean) => void
  fit: (box: Box, options?: FitOptions) => void
  reveal: (box: Box) => void
  zoomAt: (event: WheelEvent) => void
  at: (event: MouseEvent) => Point
  toScreen: (box: Box) => Box
} {
  const cam = ref<Camera>({ x: 0, y: 0, s: 1 })
  const size = ref({ w: 1000, h: 700 })
  const flying = ref(false)
  let timer: ReturnType<typeof setTimeout> | undefined

  function fly(next: Camera, animate = true): void {
    clearTimeout(timer)
    flying.value = animate
    cam.value = next
    if (animate) timer = setTimeout(() => (flying.value = false), FLY_MS)
  }
  function fit(box: Box, { max = 1.4, low = 0, animate = true }: FitOptions = {}): void {
    const width = Math.max(80, size.value.w - EDGE * 2)
    const height = Math.max(80, size.value.h - TOP - foot.value - low)
    const s = Math.min(width / box.w, height / box.h, max)
    fly(
      {
        s,
        x: EDGE + (width - box.w * s) / 2 - box.x * s,
        y: TOP + (height - box.h * s) / 2 - box.y * s
      },
      animate
    )
  }
  const toScreen = (box: Box): Box => ({
    x: box.x * cam.value.s + cam.value.x,
    y: box.y * cam.value.s + cam.value.y,
    w: box.w * cam.value.s,
    h: box.h * cam.value.s
  })
  /** 只挪到刚好看全，不改缩放 */
  function reveal(box: Box): void {
    const r = toScreen(box)
    const right = size.value.w - EDGE
    const bottom = size.value.h - foot.value - 48
    if (r.w > right - EDGE || r.h > bottom - TOP) return fit(box, { low: 48 })
    const dx = r.x < EDGE ? EDGE - r.x : r.x + r.w > right ? right - r.x - r.w : 0
    const dy = r.y < TOP ? TOP - r.y : r.y + r.h > bottom ? bottom - r.y - r.h : 0
    if (dx || dy) fly({ s: cam.value.s, x: cam.value.x + dx, y: cam.value.y + dy })
  }
  function at(event: MouseEvent): Point {
    const box = stage.value!.getBoundingClientRect()
    const sx = event.clientX - box.left
    const sy = event.clientY - box.top
    return {
      sx,
      sy,
      x: (sx - cam.value.x) / cam.value.s,
      y: (sy - cam.value.y) / cam.value.s
    }
  }
  /** 鼠标指着哪里就往哪里放大。触控板双指捏合时浏览器给的是 ctrl + 滚轮 */
  function zoomAt(event: WheelEvent): void {
    const { sx, sy } = at(event)
    const rate = event.ctrlKey ? 0.01 : 0.0014
    const s = Math.max(0.05, Math.min(8, cam.value.s * Math.exp(-event.deltaY * rate)))
    const k = s / cam.value.s
    fly({ s, x: sx - (sx - cam.value.x) * k, y: sy - (sy - cam.value.y) * k }, false)
  }
  const center = computed(() => ({
    x: (size.value.w / 2 - cam.value.x) / cam.value.s,
    y: ((size.value.h - foot.value) / 2 - cam.value.y) / cam.value.s
  }))
  onBeforeUnmount(() => clearTimeout(timer))
  return { cam, size, flying, center, fly, fit, reveal, zoomAt, at, toScreen }
}
