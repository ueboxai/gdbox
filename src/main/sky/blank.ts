import type { SkyRect } from '../../shared/sky'

/**
 * 在画面里给字幕找一块空地方：没有文字和控件、颜色平整，不压着标记、鼠标和浮条。
 *
 * 文字和控件都是一堆边缘，所以数的是「这块里有多少像素和旁边差得明显」。
 */

export interface Picture {
  /** 每像素四个字节，前三个是颜色 */
  data: Uint8Array
  width: number
  height: number
}

/** 和旁边差这么多才算边缘。渐变和噪点到不了 */
const EDGE = 14
/** 挪到最远处的代价。空的地方差不多空时，留在原来附近 */
const TRAVEL = 0.04
const STEPS = 48

/** 坐标都是画面的比例（0~1）。`avoid` 里的一律不压；躲不开就回 undefined */
export function blankSpot(
  picture: Picture,
  size: { width: number; height: number },
  options: { near: { x: number; y: number }; avoid: SkyRect[]; within?: SkyRect }
): { x: number; y: number } | undefined {
  const { width, height } = picture
  const edges = sumEdges(picture)
  const within = options.within ?? { x: 0, y: 0, width: 1, height: 1 }
  const spanX = within.width - size.width
  const spanY = within.height - size.height
  if (spanX < 0 || spanY < 0) return undefined

  const busy = (x: number, y: number): number => {
    const x0 = Math.max(0, Math.floor(x * width))
    const y0 = Math.max(0, Math.floor(y * height))
    const x1 = Math.min(width, Math.ceil((x + size.width) * width))
    const y1 = Math.min(height, Math.ceil((y + size.height) * height))
    const row = width + 1
    const count =
      edges[y1 * row + x1] - edges[y0 * row + x1] - edges[y1 * row + x0] + edges[y0 * row + x0]
    return count / Math.max(1, (x1 - x0) * (y1 - y0))
  }

  let best: { x: number; y: number; cost: number } | undefined
  const consider = (x: number, y: number): void => {
    const hit = options.avoid.some(
      (rect) =>
        x < rect.x + rect.width &&
        y < rect.y + rect.height &&
        x + size.width > rect.x &&
        y + size.height > rect.y
    )
    if (hit) return
    const cost = busy(x, y) + TRAVEL * Math.hypot(x - options.near.x, y - options.near.y)
    if (!best || cost < best.cost) best = { x, y, cost }
  }
  // 原来的位置也比一比，不为了一点点差别挪来挪去
  consider(
    Math.max(within.x, Math.min(options.near.x, within.x + spanX)),
    Math.max(within.y, Math.min(options.near.y, within.y + spanY))
  )
  for (let row = 0; row <= STEPS; row++) {
    for (let column = 0; column <= STEPS; column++) {
      consider(within.x + (spanX * column) / STEPS, within.y + (spanY * row) / STEPS)
    }
  }
  return best && { x: best.x, y: best.y }
}

/** 每个角左上方一共有多少边缘像素，一块里的数量四次加减就出来 */
function sumEdges({ data, width, height }: Picture): Uint32Array {
  const light = new Uint8Array(width * height)
  for (let i = 0; i < light.length; i++) {
    light[i] = (data[i * 4] + data[i * 4 + 1] * 2 + data[i * 4 + 2]) >> 2
  }
  const row = width + 1
  const sums = new Uint32Array(row * (height + 1))
  for (let y = 0; y < height; y++) {
    let line = 0
    for (let x = 0; x < width; x++) {
      const at = y * width + x
      const across = x ? Math.abs(light[at] - light[at - 1]) : 0
      const down = y ? Math.abs(light[at] - light[at - width]) : 0
      if (across > EDGE || down > EDGE) line++
      sums[(y + 1) * row + x + 1] = sums[y * row + x + 1] + line
    }
  }
  return sums
}
