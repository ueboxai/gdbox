import { describe, expect, it } from 'vitest'
import { GAP, ROW, TILE, arrange, bounds, flow, heightOf, readingOrder, spot } from './boardLayout'
import type { ReferencePlace } from '@core/shared/referenceBoard'

const shapes = (...ratios: number[]): { id: string; ratio: number }[] =>
  ratios.map((ratio, n) => ({ id: String(n), ratio }))
const overlaps = (a: ReferencePlace, b: ReferencePlace): boolean =>
  a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + heightOf(b) && a.y + heightOf(a) > b.y
function expectApart(places: ReferencePlace[]): void {
  places.forEach((a, n) =>
    places.slice(n + 1).forEach((b) => expect(overlaps(a, b), JSON.stringify([a, b])).toBe(false))
  )
}

describe('排版', () => {
  it('每一行排满同样宽，原比例不变，最后一行不拉大', () => {
    const { places } = flow(shapes(1.78, 0.67, 1.5, 1, 1.78, 0.75, 1.33, 1.5, 1))
    const list = Object.values(places)
    expectApart(list)
    const rows = Map.groupBy(list, (p) => p.y)
    const widths = [...rows.values()].map((row) => bounds(row)!.w)
    for (const width of widths.slice(0, -1)) expect(width).toBeCloseTo(ROW)
    expect(Math.max(...list.map(heightOf))).toBeLessThanOrEqual(TILE + 0.01)
  })
  it('按方向分组，组和组之间留得比组内宽', () => {
    const list = shapes(1, 1, 1).map((s, n) => ({ ...s, group: n < 2 ? '日出' : '黄昏' }))
    const { places } = arrange(list)
    expect(places[0].y).toBe(places[1].y)
    expect(places[2].y - places[0].y - heightOf(places[0])).toBeGreaterThan(GAP)
  })
  it('没有内容时没有范围', () => expect(bounds([])).toBeUndefined())
})

describe('找空位', () => {
  it('目标位置空着就用它', () => {
    expect(spot([], 1, { x: 5, y: 6 })).toEqual({ x: 5, y: 6, w: TILE, ratio: 1 })
  })
  it('被占了就挨着放，连放多张也不重叠', () => {
    const taken: ReferencePlace[] = []
    for (const ratio of [1, 1.78, 0.6, 1.5, 1, 2.4, 0.5])
      taken.push(spot(taken, ratio, { x: 0, y: 0 }))
    expectApart(taken)
    expect(bounds(taken)!.w).toBeLessThan(ROW * 1.5)
  })
})

it('从左到右、从上到下读，高度差一点算同一行', () => {
  const at = (x: number, y: number): ReferencePlace => ({ x, y, w: 200, ratio: 1 })
  const list = [at(300, 10), at(0, 400), at(0, 0)]
  expect(list.sort(readingOrder)).toEqual([at(0, 0), at(300, 10), at(0, 400)])
})
