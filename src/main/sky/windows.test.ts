/** @vitest-environment node */
import { expect, it } from 'vitest'
import type { SkyWindow } from '../../shared/sky'
import { front, isBox, listed, showing, topAt } from './windows'

const window = (title: string, z: number, more: Partial<SkyWindow> = {}): SkyWindow => ({
  pid: z,
  windowId: z,
  app: `${title}.exe`,
  title,
  bounds: { x: 0, y: 0, width: 1000, height: 800 },
  minimized: false,
  visible: true,
  z,
  ...more
})
const titles = (list: SkyWindow[]): string[] => list.map((item) => item.title)

it('输入法状态条、驱动的透明层不算最前面的窗口', () => {
  const all = [
    window('编辑器', 3),
    window('便笺', 5, { minimized: true, bounds: { x: 0, y: 0, width: 0, height: 0 } }),
    window('驱动', 8, { app: 'cua-driver.exe' }),
    window('状态条', 9, { bounds: { x: 10, y: 10, width: 168, height: 40 } })
  ]
  expect(titles(front(all))).toEqual(['编辑器'])
  expect(titles(listed(all))).toEqual(['编辑器', '便笺'])
  expect(topAt(all, { x: 20, y: 20 })?.title).toBe('编辑器')
})

it('被整个盖住的窗口不算露着，露出一条边的算', () => {
  const all = [
    window('编辑器', 5),
    window('盖住的', 4, { bounds: { x: 100, y: 100, width: 500, height: 400 } }),
    window('露一边', 3, { bounds: { x: 600, y: 0, width: 800, height: 800 } }),
    window('没给顺序', 0, { z: null })
  ]
  expect(titles(showing(all))).toEqual(['编辑器', '露一边', '没给顺序'])
})

it('开发时盒子叫 electron，只认进程号', () => {
  expect(isBox({ pid: 1, exe: 'electron.exe' }, { pid: 2, app: 'electron.exe' })).toBe(false)
  expect(isBox({ pid: 1, exe: 'Unreal Box.exe' }, { pid: 2, app: 'Unreal Box.exe' })).toBe(true)
})
