import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import type { CreatorPlanState, CreatorPlanSummary } from '@core/shared/creatorPlan'
import PlanUsageChip from './PlanUsageChip.vue'

const routerPush = vi.hoisted(() => vi.fn())
vi.mock('vue-router', async (importOriginal) => {
  const actual = await importOriginal<typeof import('vue-router')>()
  return {
    ...actual,
    useRouter: () => ({ push: routerPush }),
    useRoute: () => ({ path: '/assistant' })
  }
})

function summary(overrides: Partial<CreatorPlanSummary> = {}): CreatorPlanSummary {
  return {
    tierName: 'Pro',
    status: 'active',
    interval: 'month',
    currentPeriodEnd: null,
    cancelAtPeriodEnd: false,
    quotaResetsAt: '2026-12-15T00:00:00Z',
    manageUrl: 'https://example.test/manage',
    cooldownEndsAt: null,
    quotas: [{ key: 'credits', limit: 100, used: 32 }],
    ...overrides
  }
}

function connected(s: CreatorPlanSummary): CreatorPlanState {
  return { connected: true, summary: s, managedRoles: [], error: null, deprecations: [] }
}

function stubState(state: CreatorPlanState): void {
  Object.assign(window.api, {
    creatorPlan: { state: vi.fn().mockResolvedValue({ ok: true, data: state }) }
  })
}

async function mountChip(): Promise<ReturnType<typeof mount>> {
  const wrapper = mount(PlanUsageChip)
  await flushPromises()
  return wrapper
}

beforeEach(() => {
  routerPush.mockReset()
})

describe('PlanUsageChip', () => {
  it('没连接套餐时不出现', async () => {
    stubState({ connected: false, summary: null, managedRoles: [], error: null, deprecations: [] })
    const wrapper = await mountChip()
    expect(wrapper.find('.plan-usage').exists()).toBe(false)
    expect(wrapper.emitted('visible')?.at(-1)).toEqual([false])
  })

  it('平时写明「已用」并在分隔线上画用量', async () => {
    stubState(connected(summary()))
    const wrapper = await mountChip()
    expect(wrapper.get('.plan-usage').text()).toBe('本月已用 32%')
    expect(wrapper.find('.plan-usage-meter').exists()).toBe(true)
    expect(wrapper.get('.plan-usage').classes()).not.toContain('warn')
    expect(wrapper.emitted('visible')?.at(-1)).toEqual([true])
  })

  it('用到 80% 换提醒色', async () => {
    stubState(connected(summary({ quotas: [{ key: 'credits', limit: 100, used: 85 }] })))
    const wrapper = await mountChip()
    expect(wrapper.get('.plan-usage').classes()).toContain('warn')
  })

  it('今天额度用完时写什么时候恢复，不画用量线', async () => {
    stubState(
      connected(
        summary({
          quotas: [
            {
              key: 'credits',
              limit: 100,
              used: 40,
              daily: { limit: 10, used: 10, resetsAt: '2026-12-03T00:00:00Z' }
            }
          ]
        })
      )
    )
    const wrapper = await mountChip()
    expect(wrapper.get('.plan-usage').text()).toContain('今日额度已用完')
    expect(wrapper.find('.plan-usage-meter').exists()).toBe(false)
    expect(wrapper.get('.plan-usage').classes()).toContain('warn')
  })

  it('续费失败时提醒更新付款方式', async () => {
    stubState(connected(summary({ status: 'past_due' })))
    const wrapper = await mountChip()
    expect(wrapper.get('.plan-usage').text()).toBe('续费失败，请更新付款方式')
  })

  it('点击去设置页的模型面板', async () => {
    stubState(connected(summary()))
    const wrapper = await mountChip()
    await wrapper.get('.plan-usage').trigger('click')
    expect(routerPush).toHaveBeenCalledWith({ path: '/preferences', query: { tab: 'models' } })
  })
})
