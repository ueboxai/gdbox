import { beforeEach, expect, it, vi } from 'vitest'

const fs = vi.hoisted(() => ({ realpath: vi.fn(), lstat: vi.fn() }))
vi.mock('node:fs/promises', () => fs)
const { isPlainFile, realMediaPath } = await import('./mediaPath')

beforeEach(() => vi.resetAllMocks())

it('映射的网络盘仍用盘符写法，别的取真实位置', async () => {
  fs.realpath.mockResolvedValueOnce('\\\\nas\\art\\a.png')
  expect(await realMediaPath('Z:\\a.png')).toMatch(/^Z:/)
  fs.realpath.mockResolvedValueOnce('D:\\real\\a.png')
  expect(await realMediaPath('C:\\link\\a.png')).toBe('D:\\real\\a.png')
})
it('本身是链接的、不存在的都不算文件', async () => {
  fs.lstat.mockResolvedValueOnce({ isFile: () => true })
  expect(await isPlainFile('a')).toBe(true)
  fs.lstat.mockResolvedValueOnce({ isFile: () => false })
  expect(await isPlainFile('a')).toBe(false)
  fs.lstat.mockRejectedValueOnce(new Error('ENOENT'))
  expect(await isPlainFile('a')).toBe(false)
})
