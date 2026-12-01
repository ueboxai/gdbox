import { describe, expect, it } from 'vitest'

import { buildPairingLink, rankLanAddresses, type RemoteAccessState } from './remoteAccess'

function state(patch: Partial<RemoteAccessState> = {}): RemoteAccessState {
  return {
    enabled: true,
    running: true,
    port: 17880,
    addresses: ['192.168.31.88', '10.0.0.5'],
    devices: [],
    pairings: [],
    relay: { enabled: false, status: 'off', customUrl: '', hasSecret: false },
    ...patch
  }
}

describe('rankLanAddresses', () => {
  it('家用网段排前面，代理 TUN 和链路本地地址去掉', () => {
    expect(
      rankLanAddresses(['198.18.0.1', '172.19.32.1', '10.1.2.3', '169.254.1.1', '192.168.31.88'])
    ).toEqual(['192.168.31.88', '10.1.2.3', '172.19.32.1'])
  })
})

describe('buildPairingLink', () => {
  it('只有局域网：第一个地址做链接，其余放进 lan', () => {
    expect(buildPairingLink(state(), 'ABCD2345')).toBe(
      'http://192.168.31.88:17880/?code=ABCD2345&lan=10.0.0.5:17880'
    )
  })

  it('中转在线：用中转链接，局域网地址全放进 # 后面的 lan', () => {
    const link = buildPairingLink(
      state({
        relay: {
          enabled: true,
          status: 'online',
          customUrl: '',
          hasSecret: false,
          linkBase: 'https://relay.example.com/relay/h/abc/#k=KEY'
        }
      }),
      'ABCD2345'
    )
    expect(link).toBe(
      'https://relay.example.com/relay/h/abc/#k=KEY&code=ABCD2345&lan=192.168.31.88:17880,10.0.0.5:17880'
    )
  })

  it('局域网关着也没中转：没有链接', () => {
    expect(
      buildPairingLink(state({ enabled: false, running: false, addresses: [] }), 'X')
    ).toBeNull()
  })
})
