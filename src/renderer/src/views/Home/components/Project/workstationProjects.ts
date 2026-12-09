/**
 * 我的项目 ↔ 云端工作台：右键菜单里的「交给工作台」那几项，和工作台对话里的「下载到本机」。
 *
 * 同步本身在主进程（`main/workstation/sync.ts`）；这里只负责问一下状态、把结果说给人听。
 */

import { ref } from 'vue'

import { workstationAPI } from '@renderer/api/workstation'

export type WorkstationLinkState = 'off' | 'unlinked' | 'linked'

export function pathKey(path: string): string {
  return path.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
}

const links = ref<Array<{ projectPath: string; workstation: string }>>([])
const connected = ref(false)

export async function refreshWorkstationProjects(): Promise<void> {
  try {
    const [state, list] = await Promise.all([workstationAPI.state(), workstationAPI.links()])
    connected.value = state.connected
    links.value = list
  } catch {
    connected.value = false
  }
}

export function workstationOfProject(projectPath: string | null | undefined): string | null {
  if (!projectPath) return null
  const key = pathKey(projectPath)
  return links.value.find((l) => pathKey(l.projectPath) === key)?.workstation ?? null
}

export function projectOfWorkstation(workstation: string): string | null {
  return links.value.find((l) => l.workstation === workstation)?.projectPath ?? null
}

/** 右键菜单该给哪一组：没连服务器不给；连了按有没有交给工作台给 */
export function linkState(projectPath: string | null | undefined): WorkstationLinkState {
  if (!connected.value || !projectPath) return 'off'
  return workstationOfProject(projectPath) ? 'linked' : 'unlinked'
}

/** 同步失败时给人看的话。不认识的（服务器或 git 的原话）原样显示 */
export function syncErrorMessage(
  code: string,
  t: (key: string, params?: Record<string, unknown>) => string
): string {
  if (code.startsWith('insideAnotherRepo:')) {
    return t('workstationProject.errors.insideAnotherRepo', {
      top: code.slice('insideAnotherRepo:'.length)
    })
  }
  const key = syncErrorKey(code)
  return key ? t(key) : code
}

/** 错误码 → 给人看的话的 i18n 键；不认识的返回空串 */
export function syncErrorKey(code: string): string {
  const known: Record<string, string> = {
    gitMissing: 'workstationProject.errors.gitMissing',
    notLinked: 'workstationProject.errors.notLinked',
    mainDiverged: 'workstationProject.errors.mainDiverged',
    badFolderName: 'workstationProject.errors.badFolderName',
    gitBusy: 'workstationProject.errors.gitBusy',
    loggedOut: 'profile.workstation.errors.loggedOut',
    unreachable: 'profile.workstation.errors.unreachable'
  }
  return known[code] ?? ''
}
