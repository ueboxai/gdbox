/**
 * 设置页「Hook」分区的渲染层 API。
 *
 * 列表是读取类，拿不到就没法画，失败照常抛（`overview`）。
 * 「打开配置」「撤销信任」是用户点一下发一次的动作，调用方要自己报各自的失败，
 * 所以回 `{ success, error? }` 而不是抛（AGENTS.md 硬规则 5 允许的那种写法）。
 */

export interface HookListItem {
  event: string
  matcher?: string
  command: string
}

export interface HookProjectTrust {
  projectRoot: string
  trust: 'trusted' | 'denied'
}

export interface HooksOverview {
  personalPath: string
  hooks: HookListItem[]
  /** 个人 hooks.json 里写错的地方，一条一句 */
  errors: string[]
  projects: HookProjectTrust[]
}

export const hooksAPI = {
  overview(): Promise<HooksOverview> {
    return window.api.hooks.overview()
  },

  openPersonal(): Promise<{ success: boolean; error?: string }> {
    return window.api.hooks.openPersonal()
  },

  forgetTrust(projectRoot: string): Promise<{ success: boolean; error?: string }> {
    return window.api.hooks.forgetTrust(projectRoot)
  }
}
