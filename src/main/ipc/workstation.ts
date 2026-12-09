/**
 * 云端工作台 IPC。
 *
 * 设置页的操作回整份状态（见 shared/workstation.ts），对话里的操作回 `{ ok, data | error }`，
 * 都不抛错。连着服务器时主进程一直跟着服务器的事件，有事件就推 `workstation:events`
 * 给所有窗口（空数组表示连接状态变了，该重新读一遍）——侧栏状态和打开的工作台对话靠它更新。
 */

import { app, BrowserWindow, ipcMain } from 'electron'

import type {
  WorkstationEvent,
  WorkstationPermission,
  WorkstationState
} from '../../shared/workstation'
import { join } from 'node:path'

import { fileDeps, WorkstationClient } from '../workstation/client'
import { ProjectSync } from '../workstation/sync'

let client: WorkstationClient | null = null
let following: AbortController | null = null
let lastConnected: boolean | null = null
let sync: ProjectSync | null = null

function projects(): ProjectSync {
  sync ??= new ProjectSync(
    workstations(),
    join(app.getPath('userData'), 'workstation-projects.json')
  )
  return sync
}

function workstations(): WorkstationClient {
  client ??= new WorkstationClient(fileDeps(app.getPath('userData')))
  return client
}

function broadcast(events: WorkstationEvent[]): void {
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) window.webContents.send('workstation:events', events)
  }
}

let eventQueue: Promise<void> = Promise.resolve()

/** 跟到的事件先在主进程过一遍：别的设备删了工作台，本机项目上的关联一起去掉 */
async function onEvents(events: WorkstationEvent[]): Promise<void> {
  for (const event of events) {
    if (event.kind === 'workstation.deleted') await projects().unlinkWorkstation(event.workstation)
  }
  broadcast(events)
}

/**
 * 连着就跟事件，断开就停。每次连接状态可能变了之后调一次。
 * 连上或断开时推一个空批次：侧栏和打开着的工作台对话据此重新读一遍。
 */
function syncFollowing(connected: boolean): void {
  if (lastConnected !== null && lastConnected !== connected) broadcast([])
  lastConnected = connected
  if (!connected) {
    following?.abort()
    following = null
    return
  }
  if (following) return
  const controller = new AbortController()
  following = controller
  void workstations()
    .follow((events) => {
      // 排队处理，推给界面的顺序和服务器给的一样
      eventQueue = eventQueue.then(() => onEvents(events).catch(() => broadcast(events)))
    }, controller.signal)
    .finally(() => {
      if (following === controller) following = null
    })
}

export function registerWorkstationIPC(): void {
  const withState = async <T extends WorkstationState>(run: Promise<T>): Promise<T> => {
    const state = await run
    syncFollowing(state.connected)
    // 断线期间别的设备删掉的工作台，事件跟不到：拿到完整列表时补一遍
    if (state.connected && !state.offline && !state.error) {
      await projects()
        .forgetMissing(state.workstations.map((w) => w.id))
        .catch(() => undefined)
    }
    return state
  }
  ipcMain.handle('workstation:state', () => withState(workstations().state()))
  ipcMain.handle('workstation:connect', (_event, serverUrl: unknown, invite: unknown) =>
    withState(workstations().connect(String(serverUrl ?? ''), String(invite ?? '')))
  )
  ipcMain.handle('workstation:disconnect', () => withState(workstations().disconnect()))
  ipcMain.handle('workstation:set-permission', (_event, id: unknown, permission: unknown) =>
    workstations().setPermission(String(id), permission as WorkstationPermission)
  )
  ipcMain.handle('workstation:remove', async (_event, id: unknown) => {
    const state = await workstations().remove(String(id))
    // 删成功了（列表里没有它了），本机项目上的关联一起去掉
    if (!state.error && !state.workstations.some((w) => w.id === String(id))) {
      await projects().unlinkWorkstation(String(id))
    }
    return state
  })
  ipcMain.handle('workstation:revoke-device', (_event, id: unknown) =>
    workstations().revokeDevice(String(id))
  )
  ipcMain.handle('workstation:history', (_event, id: unknown, before: unknown) =>
    workstations().history(String(id), typeof before === 'number' ? before : undefined)
  )
  ipcMain.handle('workstation:send', (_event, id: unknown, text: unknown, steer: unknown) =>
    workstations().send(String(id), String(text ?? ''), steer === true)
  )
  ipcMain.handle('workstation:stop', (_event, task: unknown) => workstations().stop(String(task)))
  ipcMain.handle('workstation:create', (_event, name: unknown) =>
    workstations().create(String(name ?? '').trim(), false)
  )
  ipcMain.handle('workstation:links', () => projects().links())
  ipcMain.handle('workstation:hand-over', (_event, projectPath: unknown, allowSecrets: unknown) =>
    projects().handOver(String(projectPath), { allowSecrets: allowSecrets === true })
  )
  ipcMain.handle('workstation:upload', (_event, projectPath: unknown, allowSecrets: unknown) =>
    projects().upload(String(projectPath), { allowSecrets: allowSecrets === true })
  )
  ipcMain.handle('workstation:merge', (_event, projectPath: unknown) =>
    projects().mergeChanges(String(projectPath))
  )
  ipcMain.handle('workstation:download', (_event, id: unknown, parentDir: unknown, name: unknown) =>
    projects().download(String(id), String(parentDir), String(name ?? 'project'))
  )
  ipcMain.handle('workstation:decide', (_event, approval: unknown, verdict: unknown) =>
    workstations().decide(
      String(approval),
      verdict === 'always' || verdict === 'approve' ? verdict : 'reject'
    )
  )
}
