import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { BuiltinSttStatus } from '@core/shared/builtinStt'

const mocks = vi.hoisted(() => ({
  status: vi.fn(),
  download: vi.fn(async () => undefined),
  changed: [] as Array<(status: unknown) => void>,
  confirm: vi.fn(),
  message: { info: vi.fn(), success: vi.fn(), error: vi.fn() }
}))
vi.mock('@renderer/api/builtinStt', () => ({
  builtinSttAPI: {
    status: mocks.status,
    download: mocks.download,
    onChanged: (handler: (status: unknown) => void) => {
      mocks.changed.push(handler)
      return () => mocks.changed.splice(mocks.changed.indexOf(handler), 1)
    }
  }
}))
vi.mock('@renderer/utils/dialog', () => ({ confirmDialog: mocks.confirm }))
vi.mock('@renderer/utils/messageManager', () => ({ message: mocks.message }))

import { offerBuiltinStt } from './builtinSttDownload'

const MB = 1024 * 1024
const status = (over: Partial<BuiltinSttStatus>): BuiltinSttStatus => ({
  state: 'missing',
  totalBytes: 200 * MB,
  receivedBytes: 0,
  ...over
})
const push = (over: Partial<BuiltinSttStatus>): void =>
  [...mocks.changed].forEach((handler) => handler(status(over)))

beforeEach(() => vi.clearAllMocks())

describe('offerBuiltinStt', () => {
  it('没下载：先问，写明还要下多少；同意才下，下完说一声', async () => {
    mocks.status.mockResolvedValue(status({ receivedBytes: 50 * MB }))
    expect(await offerBuiltinStt()).toBe(false)
    expect(mocks.download).not.toHaveBeenCalled()
    const dialog = mocks.confirm.mock.calls[0][0]
    expect(dialog.title).toContain('150 MB')

    await dialog.onOk()
    expect(mocks.download).toHaveBeenCalledOnce()
    push({ state: 'downloading' })
    expect(mocks.message.success).not.toHaveBeenCalled()
    push({ state: 'ready' })
    expect(mocks.message.success).toHaveBeenCalledOnce()
    expect(mocks.changed).toHaveLength(0)
  })

  it('正在下载：说进度，不重复问；失败了把原因说出来', async () => {
    mocks.status.mockResolvedValue(status({ state: 'downloading', receivedBytes: 86 * MB }))
    expect(await offerBuiltinStt()).toBe(false)
    expect(mocks.confirm).not.toHaveBeenCalled()
    expect(mocks.message.info.mock.calls[0][0].content).toContain('43%')
    push({ state: 'missing', error: 'disk' })
    expect(mocks.message.error).toHaveBeenCalledOnce()
  })

  it('模型已经在：选上就能用，不问', async () => {
    mocks.status.mockResolvedValue(status({ state: 'ready' }))
    expect(await offerBuiltinStt()).toBe(true)
    expect(mocks.download).toHaveBeenCalledOnce()
    expect(mocks.confirm).not.toHaveBeenCalled()
  })
})
