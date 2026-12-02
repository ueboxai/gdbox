/**
 * Box Plan 连上或断开时通知别的模块。远程控制的官方中转拿 Box Plan 的 Key 做认证，
 * 连上后要自己连中转、断开后要停，不能等用户再去点一次开关。
 */

type Listener = () => void

const listeners = new Set<Listener>()

export function onPlanConnectionChanged(listener: Listener): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function notifyPlanConnectionChanged(): void {
  for (const listener of listeners) listener()
}
