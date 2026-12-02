/** @vitest-environment node */
import { beforeEach, expect, it, vi } from 'vitest'

const store = vi.hoisted(() => ({ readSettings: vi.fn() }))
const planState = vi.hoisted(() => ({ readPlanState: vi.fn() }))
vi.mock('../ai/store', () => store)
vi.mock('../ai/creatorPlan/planState', () => planState)

import { relayAccount } from './relayAccount'

const withPlan = { providers: [{ id: 'creator-plan' }] }
const manifest = (
  status: string
): { manifest: { plan: { status: string; manage_url: string } } } => ({
  manifest: { plan: { status, manage_url: 'https://plan.example/plans' } }
})

beforeEach(() => {
  vi.clearAllMocks()
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

it('没连 Box Plan：connected false，不读清单', async () => {
  store.readSettings.mockResolvedValue({ providers: [{ id: 'mine' }] })
  expect(await relayAccount(true)).toEqual({ connected: false })
  expect(planState.readPlanState).not.toHaveBeenCalled()
})

it('连着、平时不读订阅状态', async () => {
  store.readSettings.mockResolvedValue(withPlan)
  expect(await relayAccount(false)).toEqual({ connected: true })
  expect(planState.readPlanState).not.toHaveBeenCalled()
})

it('中转拒收时读缓存的清单：有订阅、没订阅都带上购买地址', async () => {
  store.readSettings.mockResolvedValue(withPlan)
  planState.readPlanState.mockResolvedValueOnce(manifest('active'))
  expect(await relayAccount(true)).toEqual({
    connected: true,
    subscribed: true,
    manageUrl: 'https://plan.example/plans'
  })
  planState.readPlanState.mockResolvedValueOnce(manifest('none'))
  expect(await relayAccount(true)).toMatchObject({ subscribed: false })
})

it('没有缓存的清单：不报订阅状态，免得给付费用户显示「购买」', async () => {
  store.readSettings.mockResolvedValue(withPlan)
  planState.readPlanState.mockResolvedValue({ manifest: null })
  expect(await relayAccount(true)).toEqual({ connected: true })
})

it('读不了配置：回 undefined，不让远程控制面板跟着报错', async () => {
  store.readSettings.mockRejectedValue(new Error('broken models.json'))
  expect(await relayAccount(true)).toBeUndefined()
})
