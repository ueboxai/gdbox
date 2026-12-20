import { describe, expect, it } from 'vitest'

import { combinedPlan, combinedStatus, relayLinkBase, type RelayEntry } from './relaySet'

const US = 'https://token.uebox.ai'
const CN = 'https://relay.ue5box.com'

function entry(
  origin: string,
  status: RelayEntry['status'],
  plan: RelayEntry['plan'] = null
): RelayEntry {
  return { origin, status, plan }
}

describe('同时连几台中转', () => {
  it('一台在线就算在线；都不在线先报要用户处理的', () => {
    expect(combinedStatus([entry(US, 'offline'), entry(CN, 'online')])).toBe('online')
    expect(combinedStatus([entry(US, 'offline'), entry(CN, 'unauthorized')])).toBe('unauthorized')
    expect(combinedStatus([entry(US, 'hostLimit'), entry(CN, 'offline')])).toBe('hostLimit')
    expect(combinedStatus([entry(US, 'connecting'), entry(CN, 'offline')])).toBe('connecting')
    expect(combinedStatus([entry(US, 'offline'), entry(CN, 'offline')])).toBe('offline')
  })

  it('流量显示快用完的那台', () => {
    expect(
      combinedPlan([
        entry(US, 'online', { tier: 'free', used: 100, limit: 1000 }),
        entry(CN, 'online', { tier: 'free', used: 900, limit: 1000 }),
        entry(CN, 'offline')
      ])
    ).toEqual({ tier: 'free', used: 900, limit: 1000 })
    expect(combinedPlan([entry(US, 'offline')])).toBeNull()
  })

  it('链接用第一台在线的中转，其余放进 relays；都不在线不给', () => {
    expect(relayLinkBase([entry(US, 'offline'), entry(CN, 'online')], 'host_1', 'KEY')).toBe(
      `${CN}/relay/h/host_1/#k=KEY&relays=${US}`
    )
    expect(relayLinkBase([entry(US, 'online')], 'host_1', 'KEY')).toBe(
      `${US}/relay/h/host_1/#k=KEY`
    )
    expect(relayLinkBase([entry(US, 'offline')], 'host_1', 'KEY')).toBeUndefined()
  })
})
