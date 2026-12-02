/**
 * 远程控制面板要知道官方中转用的 Box Plan 账号是什么情况，才给对下一步（连接、购买、开启）。
 * 只读本机：设置里有没有 Box Plan 来源（不解密 Key）、缓存的清单里订阅状态，不发请求。
 */

import { isPlanProvider, planHasQuota } from '../../shared/creatorPlan'
import type { RemoteRelayState } from '../../shared/remoteAccess'
import { readPlanState } from '../ai/creatorPlan/planState'
import { readSettings } from '../ai/store'

/**
 * `withSubscription`：要不要读订阅状态。只有中转拒收时才用得上，平时不读文件。
 * 没有缓存的清单时不报订阅状态（不知道就别说没订阅）。读不了回 undefined，不拖累面板。
 */
export async function relayAccount(
  withSubscription: boolean
): Promise<RemoteRelayState['account']> {
  try {
    const connected = (await readSettings()).providers.some((p) => isPlanProvider(p.id))
    if (!connected || !withSubscription) return { connected }
    const { manifest } = await readPlanState()
    if (!manifest) return { connected }
    return {
      connected,
      subscribed: planHasQuota(manifest.plan.status),
      ...(manifest.plan.manage_url ? { manageUrl: manifest.plan.manage_url } : {})
    }
  } catch (error) {
    console.warn('[Remote] 读不到 Box Plan 连接状态:', error)
    return undefined
  }
}
