import { describe, expect, it, vi } from 'vitest'

import { DriverHost, driverEnv, type DriverSession } from './driver'

describe('DriverHost', () => {
  const binary = async (): Promise<{ path: string; version: string; pinned: boolean }> => ({
    path: 'cua-driver.exe',
    version: 'test',
    pinned: true
  })

  it('驱动死在半路：报错、不重试、补发抬起，下次调用重新拉起', async () => {
    const sessions: { closed: boolean }[] = []
    const connect = vi.fn(async (): Promise<DriverSession> => {
      const state = { closed: false }
      sessions.push(state)
      return {
        get closed() {
          return state.closed
        },
        call: vi.fn(async () => {
          if (sessions.length === 1) {
            state.closed = true
            throw new Error('Connection closed')
          }
          return { content: [{ type: 'text', text: 'ok' }] }
        }),
        close: async () => undefined
      }
    })
    const onCrash = vi.fn()
    const host = new DriverHost(binary, () => 'data', connect, onCrash)

    await expect(host.call('click', {})).rejects.toThrow('Connection closed')
    expect(onCrash).toHaveBeenCalledTimes(1)
    expect(connect).toHaveBeenCalledTimes(1)

    await expect(host.call('click', {})).resolves.toMatchObject({ content: [{ text: 'ok' }] })
    expect(connect).toHaveBeenCalledTimes(2)
  })

  it('工具自己报错不算崩溃', async () => {
    const onCrash = vi.fn()
    const host = new DriverHost(
      binary,
      () => 'data',
      async () => ({
        closed: false,
        call: async () => {
          throw new Error('bad args')
        },
        close: async () => undefined
      }),
      onCrash
    )
    await expect(host.call('click', {})).rejects.toThrow('bad args')
    expect(onCrash).not.toHaveBeenCalled()
  })
})

describe('driverEnv', () => {
  it('关掉遥测和查更新，数据目录挪走，不动 HOME', () => {
    const env = driverEnv('D:/data', { PATH: 'p', HOME: 'h', USERPROFILE: 'u' })
    expect(env).toMatchObject({
      PATH: 'p',
      HOME: 'h',
      USERPROFILE: 'u',
      DO_NOT_TRACK: '1',
      CUA_DRIVER_RS_UPDATE_CHECK: '0',
      CUA_DRIVER_RS_TELEMETRY_ENABLED: '0',
      CUA_DRIVER_RS_HOME: 'D:/data',
      CUA_DRIVER_HOME: 'D:/data'
    })
  })
})
