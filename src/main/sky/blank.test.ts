/** @vitest-environment node */
import { expect, it } from 'vitest'
import type { SkyRect } from '../../shared/sky'
import { blankSpot, type Picture } from './blank'

/** 一张灰底图，指定的几块里全是字 */
function picture(text: SkyRect[]): Picture {
  const [width, height] = [320, 180]
  const data = new Uint8Array(width * height * 4).fill(40)
  for (const rect of text) {
    for (let y = rect.y * height; y < (rect.y + rect.height) * height; y++) {
      for (let x = rect.x * width; x < (rect.x + rect.width) * width; x++) {
        if (x % 3 === 0) data.fill(220, (y * width + x) * 4, (y * width + x) * 4 + 3)
      }
    }
  }
  return { data, width, height }
}
const size = { width: 0.2, height: 0.2 }
const overlaps = (spot: { x: number; y: number }, rect: SkyRect): boolean =>
  spot.x < rect.x + rect.width - 0.01 &&
  spot.y < rect.y + rect.height - 0.01 &&
  spot.x + size.width > rect.x + 0.01 &&
  spot.y + size.height > rect.y + 0.01

it('右边全是字就挪到空的地方；原来那里空着就不动', () => {
  const right = { x: 0.5, y: 0, width: 0.5, height: 1 }
  const near = { x: 0.75, y: 0.4 }
  const spot = blankSpot(picture([right]), size, { near, avoid: [] })!
  expect(overlaps(spot, right)).toBe(false)
  // 只挪到够用的地方，不跑到最远的角落
  expect(spot.y).toBeCloseTo(0.4, 1)
  expect(spot.x).toBeGreaterThan(0.2)
  expect(blankSpot(picture([]), size, { near, avoid: [] })).toEqual(near)
})

it('不压着标记和鼠标；全被占满就说没有', () => {
  const mark = { x: 0.7, y: 0.35, width: 0.2, height: 0.1 }
  const spot = blankSpot(picture([]), size, { near: { x: 0.75, y: 0.4 }, avoid: [mark] })!
  expect(overlaps(spot, mark)).toBe(false)
  const all = { x: 0, y: 0, width: 1, height: 1 }
  expect(blankSpot(picture([]), size, { near: { x: 0, y: 0 }, avoid: [all] })).toBeUndefined()
})
