/** @vitest-environment jsdom */
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { modelSwitchBlocker } from './modelSwitchCheck'

const checkup = vi.fn()

beforeEach(() => {
  checkup.mockReset()
  window.api = { aiProvider: { checkup } } as unknown as typeof window.api
})

const fresh = (data: Record<string, unknown>): unknown => ({
  ok: true,
  data: { at: Date.now() + 60_000, ...data }
})

describe('modelSwitchBlocker', () => {
  it('能调工具：放行', async () => {
    checkup.mockResolvedValue(fresh({ reachable: true, tools: 'ok' }))
    await expect(modelSwitchBlocker('p', 'm', 'GLM-5')).resolves.toBeNull()
    expect(checkup).toHaveBeenCalledTimes(1)
  })

  it('不会调工具：拦下，说明不能作为主模型', async () => {
    checkup.mockResolvedValue(fresh({ reachable: true, tools: 'fail' }))
    const reason = await modelSwitchBlocker('p', 'm', 'tiny')
    expect(reason).toContain('tiny')
    expect(reason).not.toBeNull()
  })

  it('连不通：拦下并带上原因；「模型不存在」不带那句指向导入模型的文案', async () => {
    checkup.mockResolvedValue(
      fresh({ reachable: false, tools: 'fail', failure: { code: 'unauthorized' } })
    )
    const withReason = await modelSwitchBlocker('p', 'm', 'GLM-5')

    checkup.mockResolvedValue(
      fresh({ reachable: false, tools: 'fail', failure: { code: 'modelNotFound' } })
    )
    const bare = await modelSwitchBlocker('p', 'm', 'GLM-5')

    expect(withReason).toContain('GLM-5')
    expect(bare).toContain('GLM-5')
    expect((withReason as string).length).toBeGreaterThan((bare as string).length)
  })

  it('之前没过的旧结论：重测一次，过了就放行', async () => {
    checkup
      .mockResolvedValueOnce({ ok: true, data: { at: 1, reachable: false, tools: 'fail' } })
      .mockResolvedValueOnce(fresh({ reachable: true, tools: 'ok' }))

    await expect(modelSwitchBlocker('p', 'm', 'GLM-5')).resolves.toBeNull()
    expect(checkup).toHaveBeenLastCalledWith('p', 'm', true)
  })

  it('之前过了的旧结论：直接用，不重测', async () => {
    checkup.mockResolvedValue({ ok: true, data: { at: 1, reachable: true, tools: 'ok' } })
    await expect(modelSwitchBlocker('p', 'm', 'GLM-5')).resolves.toBeNull()
    expect(checkup).toHaveBeenCalledTimes(1)
  })

  it('请求本身出错：拦下', async () => {
    checkup.mockRejectedValue(new Error('IPC 断了'))
    await expect(modelSwitchBlocker('p', 'm', 'GLM-5')).resolves.toBe('IPC 断了')
  })
})
