/**
 * 云端工作台：设置页、工作台对话、项目同步。
 *
 * 每个调用都是用户点一下发一次；主进程不抛业务错误，失败写在返回值的 `error` 里
 * （连不上、邀请码不对、登录失效、没装 Git、合并有冲突），调用方各自给出说法，所以不走 unwrapResult。
 */

import type {
  WorkstationEvent,
  WorkstationPermission,
  WorkstationResult,
  WorkstationState,
  WorkstationView
} from '@core/shared/workstation'

/**
 * 官方服务器和自建部署文档还没有，正式包里先不露入口（设置页那一项、「在工作台上新建」），
 * 只在开发环境显示。入口都藏了就连不上服务器，对话列表和项目右键菜单自然不出现。
 */
export const WORKSTATION_ENTRY_VISIBLE = import.meta.env.DEV

export const workstationAPI = {
  state(): Promise<WorkstationState> {
    return window.api.workstation.state()
  },
  connect(serverUrl: string, invite: string): Promise<WorkstationState> {
    return window.api.workstation.connect(serverUrl, invite)
  },
  disconnect(): Promise<WorkstationState> {
    return window.api.workstation.disconnect()
  },
  setPermission(id: string, permission: WorkstationPermission): Promise<WorkstationState> {
    return window.api.workstation.setPermission(id, permission)
  },
  remove(id: string): Promise<WorkstationState> {
    return window.api.workstation.remove(id)
  },
  revokeDevice(id: string): Promise<WorkstationState> {
    return window.api.workstation.revokeDevice(id)
  },
  history(
    id: string,
    before?: number
  ): Promise<WorkstationResult<{ events: WorkstationEvent[]; cursor: number }>> {
    return window.api.workstation.history(id, before)
  },
  send(id: string, text: string, steer: boolean): Promise<WorkstationResult<{ id: string }>> {
    return window.api.workstation.send(id, text, steer)
  },
  stop(task: string): Promise<WorkstationResult<{ status: string }>> {
    return window.api.workstation.stop(task)
  },
  create(name: string): Promise<WorkstationResult<WorkstationView>> {
    return window.api.workstation.create(name)
  },
  links(): Promise<Array<{ projectPath: string; workstation: string }>> {
    return window.api.workstation.links()
  },
  handOver(
    projectPath: string,
    allowSecrets = false
  ): Promise<WorkstationResult<{ workstation: string }>> {
    return window.api.workstation.handOver(projectPath, allowSecrets)
  },
  upload(
    projectPath: string,
    allowSecrets = false
  ): Promise<WorkstationResult<{ workstation: string }>> {
    return window.api.workstation.upload(projectPath, allowSecrets)
  },
  merge(projectPath: string): Promise<WorkstationResult<{ merged: boolean; conflicts: string[] }>> {
    return window.api.workstation.merge(projectPath)
  },
  download(
    id: string,
    parentDir: string,
    name: string
  ): Promise<WorkstationResult<{ path: string }>> {
    return window.api.workstation.download(id, parentDir, name)
  },
  decide(
    approval: string,
    verdict: 'approve' | 'always' | 'reject'
  ): Promise<WorkstationResult<{ status: string; first: boolean }>> {
    return window.api.workstation.decide(approval, verdict)
  },
  onEvents(handler: (events: WorkstationEvent[]) => void): () => void {
    return window.api.workstation.onEvents(handler)
  }
}
