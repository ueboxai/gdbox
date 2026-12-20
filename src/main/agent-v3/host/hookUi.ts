/**
 * hook 在界面上的两处露面：时间线上的一行、工程 hook 的信任确认。
 *
 * 时间线那行走现成的 `agent-v3:notice`：渲染层把它画成步骤组里的一条，并随对话记录落盘，
 * 刷新、重开盒子都还在（设计稿第 7 节要求的「不只是一次性推送」）。
 *
 * 信任确认用系统对话框，不走审批卡片：它问的不是「这次调用行不行」，而是「这个工程的
 * 代码能不能在你电脑上跑」，一个工程一辈子问一次，不需要卡片那套排队、超时和重发。
 */

import { BrowserWindow, dialog, type WebContents } from 'electron'

import type { HookActivity } from '../capabilities/hooks/engine'

type Language = 'zh' | 'en'

const languageOf = (uiLanguage: string | undefined): Language =>
  uiLanguage?.toLowerCase().startsWith('en') ? 'en' : 'zh'

/** 时间线上那一行。拦下和出错用 warning，其余 info */
export function hookActivityNotice(
  activity: HookActivity,
  uiLanguage?: string
): { message: string; level: 'info' | 'warning' } {
  const en = languageOf(uiLanguage) === 'en'
  // 会话类事件没有工具：拦下的是这条消息，补的话是给这一轮的
  const tool = activity.toolName ?? (en ? 'this message' : '这条消息')
  const detail = activity.detail ? (en ? `: ${activity.detail}` : `：${activity.detail}`) : ''
  const who = `Hook ${activity.label}`
  const text = {
    allow: en ? `${who} approved ${tool}${detail}` : `${who} 批准了 ${tool}${detail}`,
    deny: en ? `${who} blocked ${tool}${detail}` : `${who} 拦下了 ${tool}${detail}`,
    ask: en
      ? `${who} requires confirmation for ${tool}${detail}`
      : `${who} 要求确认 ${tool}${detail}`,
    updated: en
      ? `${who} changed the arguments of ${tool}${detail}`
      : `${who} 改了 ${tool} 的参数${detail}`,
    context: activity.toolName
      ? en
        ? `${who} added a note after ${tool}${detail}`
        : `${who} 在 ${tool} 之后补了一句${detail}`
      : en
        ? `${who} added a note${detail}`
        : `${who} 补了一段说明${detail}`,
    continue: en ? `${who} asked to keep going${detail}` : `${who} 要求继续${detail}`,
    error: en ? `${who} failed${detail}` : `${who} 出错${detail}`
  }[activity.kind]
  return {
    message: text,
    level: activity.kind === 'deny' || activity.kind === 'error' ? 'warning' : 'info'
  }
}

/**
 * 问用户信不信任这个工程的 hook。窗口已经关了就不问，按没表态处理（hook 不跑，下次再问）。
 */
export function createHookTrustConfirmer(
  sender: WebContents,
  uiLanguage?: string
): (projectRoot: string, commands: readonly string[]) => Promise<boolean | undefined> {
  const en = languageOf(uiLanguage) === 'en'
  return async (projectRoot, commands) => {
    if (sender.isDestroyed()) return undefined
    const window = BrowserWindow.fromWebContents(sender)
    const options = {
      type: 'question' as const,
      title: 'Hook',
      message: en
        ? `Trust the hooks of this project? (${commands.length})`
        : `信任这个项目的 hook 吗？（${commands.length} 个）`,
      detail: [projectRoot, '', ...commands].join('\n'),
      buttons: en ? ['Trust', 'Don’t trust'] : ['信任', '不信任'],
      defaultId: 1,
      cancelId: 1,
      noLink: true
    }
    const { response } = window
      ? await dialog.showMessageBox(window, options)
      : await dialog.showMessageBox(options)
    return response === 0
  }
}
