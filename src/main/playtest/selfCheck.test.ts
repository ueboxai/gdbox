// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ BrowserWindow: class {}, session: {} }))

import { contentBounds } from './selfCheck'

/** 宽 w 高 h 的 BGRA 图，中间 [x0,x1)×[y0,y1) 是亮的，四周黑 */
function picture(w: number, h: number, x0: number, x1: number, y0: number, y1: number): Buffer {
  const b = Buffer.alloc(w * h * 4)
  for (let y = y0; y < y1; y++)
    for (let x = x0; x < x1; x++) b.fill(200, (y * w + x) * 4, (y * w + x) * 4 + 3)
  return b
}

describe('封面去黑边', () => {
  it('裁掉四周的纯黑边', () => {
    const bounds = contentBounds(picture(64, 40, 8, 56, 4, 36), { width: 64, height: 40 })
    expect(bounds.y).toBe(4)
    expect(bounds.height).toBe(32)
    // 横向隔 4 个像素抽查，边界落在 4 的倍数上
    expect(bounds.x).toBeLessThanOrEqual(8)
    expect(bounds.x + bounds.width).toBeGreaterThanOrEqual(56)
  })

  it('整张都黑时原样返回', () => {
    expect(contentBounds(Buffer.alloc(16 * 8 * 4), { width: 16, height: 8 })).toEqual({
      x: 0,
      y: 0,
      width: 16,
      height: 8
    })
  })
})
