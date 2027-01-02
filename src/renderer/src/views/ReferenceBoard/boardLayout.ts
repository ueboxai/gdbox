import type { ReferencePlace } from '@core/shared/referenceBoard'

/** 画布上一张图的常规高度、间距，都是画布单位 */
export const TILE = 220
export const GAP = 14
/** 一排大约多宽，和常见窗口的比例接近，「显示全部」时正好铺满 */
export const ROW = 1180

export interface Box {
  x: number
  y: number
  w: number
  h: number
}
export type Places = Record<string, ReferencePlace>
interface Shape {
  id: string
  ratio: number
}

export const heightOf = (place: ReferencePlace): number => place.w / place.ratio
export const boxOf = (place: ReferencePlace): Box => ({
  x: place.x,
  y: place.y,
  w: place.w,
  h: heightOf(place)
})

export function bounds(places: ReferencePlace[]): Box | undefined {
  if (!places.length) return
  const x = Math.min(...places.map((p) => p.x))
  const y = Math.min(...places.map((p) => p.y))
  return {
    x,
    y,
    w: Math.max(...places.map((p) => p.x + p.w)) - x,
    h: Math.max(...places.map((p) => p.y + heightOf(p))) - y
  }
}

/** 按原比例把每一行排满，最后一行不拉大 */
export function flow(
  shapes: Shape[],
  { x = 0, y = 0, width = ROW } = {}
): { places: Places; bottom: number } {
  const places: Places = {}
  let row: Shape[] = []
  let sum = 0
  let top = y
  const flush = (last: boolean): void => {
    if (!row.length) return
    const full = (width - GAP * (row.length - 1)) / sum
    const height = last ? Math.min(full, TILE) : full
    let left = x
    for (const { id, ratio } of row) {
      const w = ratio * height
      places[id] = { x: left, y: top, w, ratio }
      left += w + GAP
    }
    top += height + GAP
    row = []
    sum = 0
  }
  for (const shape of shapes) {
    row.push(shape)
    sum += shape.ratio
    if ((width - GAP * (row.length - 1)) / sum <= TILE) flush(false)
  }
  flush(true)
  return { places, bottom: top - GAP }
}

/** 按方向分组，一组一块，从上往下排 */
export function arrange(
  shapes: (Shape & { group?: string })[],
  { space = TILE / 4, ...origin }: { x?: number; y?: number; width?: number; space?: number } = {}
): { places: Places; bottom: number } {
  const groups = [...new Set(shapes.map((s) => s.group ?? ''))]
  const places: Places = {}
  let y = origin.y ?? 0
  let bottom = y
  for (const group of groups) {
    const block = flow(
      shapes.filter((s) => (s.group ?? '') === group),
      { ...origin, y }
    )
    Object.assign(places, block.places)
    bottom = block.bottom
    y = bottom + (groups.length > 1 ? space : GAP)
  }
  return { places, bottom }
}

/** 离目标位置最近、又不压住别的图的空位 */
export function spot(
  taken: ReferencePlace[],
  ratio: number,
  near: { x: number; y: number },
  w = TILE * ratio
): ReferencePlace {
  const h = w / ratio
  const free = (x: number, y: number): boolean =>
    !taken.some(
      (p) =>
        x < p.x + p.w + GAP - 1 &&
        x + w + GAP - 1 > p.x &&
        y < p.y + heightOf(p) + GAP - 1 &&
        y + h + GAP - 1 > p.y
    )
  const options = [near]
  for (const p of taken) {
    options.push(
      { x: p.x + p.w + GAP, y: p.y },
      { x: p.x, y: p.y + heightOf(p) + GAP },
      { x: p.x - w - GAP, y: p.y },
      { x: p.x, y: p.y - h - GAP },
      { x: p.x + p.w + GAP, y: near.y }
    )
  }
  const away = (p: { x: number; y: number }): number =>
    Math.hypot(p.x - near.x, (p.y - near.y) * 1.3)
  const best = options.filter((p) => free(p.x, p.y)).sort((a, b) => away(a) - away(b))[0] ?? near
  return { x: best.x, y: best.y, w, ratio }
}

/** 从左到右、从上到下的顺序。高度差不多的算同一行 */
export function readingOrder(a: ReferencePlace, b: ReferencePlace): number {
  return Math.round((a.y - b.y) / (TILE / 2)) || a.x - b.x
}
