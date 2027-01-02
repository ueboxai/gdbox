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

type Language = 'zh-CN' | 'zh-TW' | 'en'

const languageOf = (uiLanguage: string | undefined): Language => {
  const v = uiLanguage?.toLowerCase()
  if (v?.startsWith('en')) return 'en'
  if (v === 'zh-tw' || v === 'zh-hant') return 'zh-TW'
  return 'zh-CN'
}

/** 时间线上那一行。拦下和出错用 warning，其余 info */
export function hookActivityNotice(
  activity: HookActivity,
  uiLanguage?: string
): { message: string; level: 'info' | 'warning' } {
  const lang = languageOf(uiLanguage)
  // 会话类事件没有工具：拦下的是这条消息，补的话是给这一轮的
  const tool =
    activity.toolName ??
    (lang === 'en' ? 'this message' : lang === 'zh-TW' ? '這條訊息' : '这条消息')
  const detail = activity.detail
    ? lang === 'en'
      ? `: ${activity.detail}`
      : `：${activity.detail}`
    : ''
  const who = `Hook ${activity.label}`
  const texts: Record<Language, Record<HookActivity['kind'], string>> = {
    'zh-CN': {
      allow: `${who} 批准了 ${tool}${detail}`,
      deny: `${who} 拦下了 ${tool}${detail}`,
      ask: `${who} 要求确认 ${tool}${detail}`,
      updated: `${who} 改了 ${tool} 的参数${detail}`,
      context: activity.toolName
        ? `${who} 在 ${tool} 之后补了一句${detail}`
        : `${who} 补了一段说明${detail}`,
      continue: `${who} 要求继续${detail}`,
      error: `${who} 出错${detail}`
    },
    'zh-TW': {
      allow: `${who} 核准了 ${tool}${detail}`,
      deny: `${who} 攔下了 ${tool}${detail}`,
      ask: `${who} 要求確認 ${tool}${detail}`,
      updated: `${who} 改了 ${tool} 的參數${detail}`,
      context: activity.toolName
        ? `${who} 在 ${tool} 之後補了一句${detail}`
        : `${who} 補了一段說明${detail}`,
      continue: `${who} 要求繼續${detail}`,
      error: `${who} 出錯${detail}`
    },
    en: {
      allow: `${who} approved ${tool}${detail}`,
      deny: `${who} blocked ${tool}${detail}`,
      ask: `${who} requires confirmation for ${tool}${detail}`,
      updated: `${who} changed the arguments of ${tool}${detail}`,
      context: activity.toolName
        ? `${who} added a note after ${tool}${detail}`
        : `${who} added a note${detail}`,
      continue: `${who} asked to keep going${detail}`,
      error: `${who} failed${detail}`
    }
  }
  const text = texts[lang][activity.kind]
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
  const tw = languageOf(uiLanguage) === 'zh-TW'
  return async (projectRoot, commands) => {
    if (sender.isDestroyed()) return undefined
    const window = BrowserWindow.fromWebContents(sender)
    const options = {
      type: 'question' as const,
      title: 'Hook',
      message: en
        ? `Trust the hooks of this project? (${commands.length})`
        : tw
          ? `信任這個專案的 hook 嗎？（${commands.length} 個）`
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
