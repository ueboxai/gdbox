import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { DEVICE_IDLE_TTL_MS, PAIRING_TTL_MS, RemoteAuth } from './remoteAuth'

let dir: string
let now: number
const clock = (): number => now

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'remote-auth-'))
  now = 1_000_000
})

afterEach(() => rmSync(dir, { recursive: true, force: true }))

describe('RemoteAuth', () => {
  it('配对码只能用一次，换出的令牌认得出、带着配对时的权限', async () => {
    const auth = new RemoteAuth(join(dir, 'devices.json'), clock)
    const { code } = auth.createPairing('operate')

    const paired = await auth.pair(code.toLowerCase(), 'iPhone')
    expect(paired?.device).toMatchObject({ name: 'iPhone', scope: 'operate' })
    expect(await auth.pair(code, 'again')).toBeNull()
    expect(await auth.verify(paired!.token)).toMatchObject({ scope: 'operate' })
    expect(await auth.verify('wrong')).toBeNull()
  })

  it('配对码十分钟后失效', async () => {
    const auth = new RemoteAuth(join(dir, 'devices.json'), clock)
    const { code } = auth.createPairing('read')
    now += PAIRING_TTL_MS + 1
    expect(await auth.pair(code, 'x')).toBeNull()
  })

  it('盘上只存令牌的哈希，重开后照样认得', async () => {
    const file = join(dir, 'devices.json')
    const first = new RemoteAuth(file, clock)
    const paired = await first.pair(first.createPairing('read').code, 'Android')

    expect(readFileSync(file, 'utf8')).not.toContain(paired!.token)
    expect(await new RemoteAuth(file, clock).verify(paired!.token)).toMatchObject({
      name: 'Android'
    })
  })

  it('应用刚启动时同时来的几次校验等同一次读盘，后到的不会拿空名单把手机判成未授权', async () => {
    const file = join(dir, 'devices.json')
    const first = new RemoteAuth(file, clock)
    const paired = await first.pair(first.createPairing('read').code, 'Android')

    const restarted = new RemoteAuth(file, clock)
    const seen = await Promise.all([
      restarted.verify(paired!.token),
      restarted.verify(paired!.token),
      restarted.listDevices()
    ])
    expect(seen[0]).toMatchObject({ name: 'Android' })
    expect(seen[1]).toMatchObject({ name: 'Android' })
    expect(seen[2]).toHaveLength(1)
  })

  it('吊销之后不认；三十天没用过的自动失效', async () => {
    const auth = new RemoteAuth(join(dir, 'devices.json'), clock)
    const a = await auth.pair(auth.createPairing('read').code, 'A')
    const b = await auth.pair(auth.createPairing('read').code, 'B')

    expect(await auth.revoke(a!.device.id)).toBe(true)
    expect(await auth.verify(a!.token)).toBeNull()

    now += DEVICE_IDLE_TTL_MS + 1
    expect(await auth.verify(b!.token)).toBeNull()
    expect(await auth.listDevices()).toEqual([])
  })
})
