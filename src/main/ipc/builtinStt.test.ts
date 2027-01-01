/** @vitest-environment node */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const handlers = vi.hoisted(() => new Map<string, (event?: unknown) => unknown>())
const store = vi.hoisted(() => ({ status: vi.fn(), download: vi.fn(), useFolder: vi.fn() }))
const updateSettings = vi.hoisted(() => vi.fn())

vi.mock('electron', () => ({
  BrowserWindow: { fromWebContents: () => null },
  dialog: { showOpenDialog: async () => ({ canceled: false, filePaths: ['D:/models'] }) },
  ipcMain: {
    handle: (channel: string, handler: (event?: unknown) => unknown) =>
      handlers.set(channel, handler)
  }
}))
vi.mock('../ai/store', () => ({ updateSettings }))
vi.mock('../ai/stt/builtin', () => ({ builtinSttEngine: {}, builtinSttModels: { store } }))

const { registerBuiltinSttIPC } = await import('./builtinStt')
registerBuiltinSttIPC()

/** 选上内置识别之后的设置；没动过回 undefined */
function selected(roles: object = {}): unknown {
  return updateSettings.mock.calls[0]?.[0]({ roles }).roles.stt
}

beforeEach(() => vi.clearAllMocks())

describe('下载后设为语音识别模型', () => {
  it('下完才选上；下载期间不动设置', async () => {
    let finish = (): void => undefined
    store.download.mockReturnValue(new Promise<void>((resolve) => (finish = resolve)))
    store.status.mockResolvedValue({ state: 'ready' })

    await handlers.get('builtin-stt:download')!()
    expect(updateSettings).not.toHaveBeenCalled()
    finish()
    await vi.waitFor(() => expect(updateSettings).toHaveBeenCalledOnce())
    expect(selected()).toBeDefined()
    expect(selected({ stt: 'mine' })).toBe('mine')
  })

  it('取消、失败，或指定的文件夹里还缺模型：不选', async () => {
    store.download.mockResolvedValue(undefined)
    store.useFolder.mockResolvedValue(true)
    store.status.mockResolvedValue({ state: 'missing' })

    await handlers.get('builtin-stt:download')!()
    await vi.waitFor(() => expect(store.status).toHaveBeenCalled())
    await handlers.get('builtin-stt:use-folder')!({})
    expect(updateSettings).not.toHaveBeenCalled()
  })
})
