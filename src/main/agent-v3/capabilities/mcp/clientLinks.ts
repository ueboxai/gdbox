/**
 * 盒子自己拉起的 MCP 客户端（Codex）和聊天窗口里那条对话的对应关系。
 *
 * 客户端的请求头在打开对话时就定死了，之后用户给对话换工程、关掉「允许编辑器截图」都改不了它。
 * 所以头里只放一个编号，真正的设置记在这里，每次调用工具时现查。
 */

import { randomUUID } from 'node:crypto'

/**
 * 盒子的对外 MCP 在客户端配置里的名字。
 *
 * 写进用户配置的那条和盒子自己开 Codex 对话时带的那条必须同名：同名才会盖住用户配置里的，
 * 不同名两条一起生效，没带编号、不走盒子审批的那条就绕过去了。
 */
export const BOX_MCP_SERVER = 'godot-box'

/** 编号放在这个请求头里，只在初始化请求上读 */
export const CLIENT_LINK_HEADER = 'x-unreal-box-link'

/** 那条对话此刻的设置 */
export interface ClientLinkState {
  sessionId?: string
  /** 对话归属的工程。没归属就不给，由会话里的 `open_project` 或唯一的连接决定 */
  projectPath?: string
  editorScreenshotEnabled?: boolean
}

const links = new Map<string, ClientLinkState>()

export function openClientLink(): string {
  const id = randomUUID()
  links.set(id, {})
  return id
}

export function updateClientLink(id: string, state: ClientLinkState): void {
  links.set(id, state)
}

export function clientLinkState(id: string | undefined): ClientLinkState | undefined {
  return id ? links.get(id) : undefined
}

export function closeClientLink(id: string): void {
  links.delete(id)
}
