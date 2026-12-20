import { describe, expect, it } from 'vitest'

import {
  instanceIdOf,
  lanEndpointsOf,
  listenUpToDate,
  listenWithFallback,
  remoteRunning,
  type ListenTarget
} from './remoteListen'

/** 假服务：[blocked] 里的端口绑不上，记下每次试的是哪 */
function target(
  blocked: number[],
  code = 'EADDRINUSE'
): ListenTarget & { tried: Array<[number, string]> } {
  const tried: Array<[number, string]> = []
  return {
    tried,
    start: async (port: number, host: string): Promise<void> => {
      tried.push([port, host])
      if (blocked.includes(port)) throw Object.assign(new Error('listen'), { code })
    }
  }
}

describe('本机服务听在哪', () => {
  it('端口绑得上：局域网听 0.0.0.0，只开中转听本机', async () => {
    expect(await listenWithFallback(target([]), { port: 17880, lan: true, relay: false })).toEqual({
      host: '0.0.0.0'
    })
    expect(await listenWithFallback(target([]), { port: 17880, lan: false, relay: true })).toEqual({
      host: '127.0.0.1'
    })
  })

  it('只开中转时端口被占：换本机随机端口，不报错', async () => {
    const t = target([17880])
    expect(await listenWithFallback(t, { port: 17880, lan: false, relay: true })).toEqual({
      host: '127.0.0.1'
    })
    expect(t.tried).toEqual([
      [17880, '127.0.0.1'],
      [0, '127.0.0.1']
    ])
  })

  it('局域网和中转都开、端口绑不上：中转照常用，局域网的原因报给设置页', async () => {
    expect(
      await listenWithFallback(target([17880], 'EACCES'), { port: 17880, lan: true, relay: true })
    ).toEqual({ host: '127.0.0.1', error: 'EACCES' })
  })

  it('只开局域网、端口绑不上：不换端口，报原因', async () => {
    const t = target([17880])
    expect(await listenWithFallback(t, { port: 17880, lan: true, relay: false })).toEqual({
      host: '',
      error: 'EADDRINUSE'
    })
    expect(t.tried).toHaveLength(1)
  })
})

describe('本机服务报给设置页和手机的状态', () => {
  it('运行中：开了局域网就看局域网端口绑上没有，只剩给中转用的本机端口不算', () => {
    expect(remoteRunning(true, '0.0.0.0')).toBe(true)
    expect(remoteRunning(true, '127.0.0.1')).toBe(false)
    expect(remoteRunning(true, '')).toBe(false)
    expect(remoteRunning(false, '127.0.0.1')).toBe(true)
    expect(remoteRunning(false, '')).toBe(false)
  })

  it('能直连的地址：局域网在听才报，带上实际端口，最多三个、家用网段在前', () => {
    const addresses = ['172.20.0.3', '10.0.0.8', '192.168.1.5', '192.168.56.1']
    expect(lanEndpointsOf('0.0.0.0', 17880, addresses)[0]).toMatch(/^192\.168\.\d+\.\d+:17880$/)
    expect(lanEndpointsOf('0.0.0.0', 17880, addresses)).toHaveLength(3)
    // 只听本机（端口绑不上、只开了中转）或服务没起来：一个都不报，免得手机去连连不上的地址
    expect(lanEndpointsOf('127.0.0.1', 51234, addresses)).toEqual([])
    expect(lanEndpointsOf('', undefined, addresses)).toEqual([])
    expect(lanEndpointsOf('0.0.0.0', null, addresses)).toEqual([])
  })

  it('电脑标识：同一个主机 id 每次算出来一样，不同的不一样，看不出主机 id', () => {
    const a = instanceIdOf('host_abcdefghijklmnopqrstuvwxyz')
    expect(a).toBe(instanceIdOf('host_abcdefghijklmnopqrstuvwxyz'))
    expect(a).not.toBe(instanceIdOf('host_zyxwvutsrqponmlkjihgfedcba'))
    expect(a).toMatch(/^[A-Za-z0-9_-]{16}$/)
    expect('host_abcdefghijklmnopqrstuvwxyz').not.toContain(a)
  })

  it('要不要重起：地址或端口变了、上次有地方没起来、还没起过，都要', () => {
    const want = { host: '0.0.0.0', port: 17880 }
    expect(listenUpToDate({ host: '0.0.0.0', port: 17880 }, want)).toBe(true)
    expect(listenUpToDate({ host: '127.0.0.1', port: 17880 }, want)).toBe(false)
    expect(listenUpToDate({ host: '0.0.0.0', port: 17881 }, want)).toBe(false)
    expect(listenUpToDate({ host: '0.0.0.0', port: 17880, error: 'EADDRINUSE' }, want)).toBe(false)
    expect(listenUpToDate({ host: '', port: 0 }, { host: '', port: 17880 })).toBe(false)
    // 只开中转、换到了随机端口：比的是用户要的端口，不会每次同步都重起
    expect(
      listenUpToDate({ host: '127.0.0.1', port: 17880 }, { host: '127.0.0.1', port: 17880 })
    ).toBe(true)
  })
})
