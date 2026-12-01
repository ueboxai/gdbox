/**
 * 远程控制（#15）。
 *
 * 设置页的几个调用都是用户点一下发一次、拿回整份状态，主进程不会抛业务错误
 * （端口被占写在状态的 `error` 里），所以不走 unwrapResult。
 */

import type {
  RemoteAccessState,
  RemoteCommandMessage,
  RemoteScope
} from '@core/shared/remoteAccess'

export const remoteAPI = {
  state(): Promise<RemoteAccessState> {
    return window.api.remote.state()
  },
  setEnabled(enabled: boolean, port?: number): Promise<RemoteAccessState> {
    return window.api.remote.setEnabled(enabled, port)
  },
  setRelay(options: {
    enabled: boolean
    url?: string
    secret?: string
  }): Promise<RemoteAccessState> {
    return window.api.remote.setRelay(options)
  },
  createPairing(scope: RemoteScope): Promise<RemoteAccessState> {
    return window.api.remote.createPairing(scope)
  },
  revokeDevice(id: string): Promise<RemoteAccessState> {
    return window.api.remote.revokeDevice(id)
  },
  onCommand(handler: (command: RemoteCommandMessage) => void): () => void {
    return window.api.remote.onCommand(handler)
  },
  reply(id: string, ok: boolean, error?: string, data?: unknown): void {
    window.api.remote.reply({
      id,
      ok,
      ...(error ? { error } : {}),
      ...(data !== undefined ? { data } : {})
    })
  },
  /** 用浏览器打开 Rebox 的项目页 */
  openAppPage(url: string): Promise<unknown> {
    return window.api.shell.openExternal(url)
  }
}
