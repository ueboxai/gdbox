import { describe, expect, it, vi } from 'vitest'

vi.mock('../../i18n', () => ({ mt: (key: string) => key }))

import { buildTabMenu, type TabMenuActions } from './pageMenu'

function actions(overrides: Partial<TabMenuActions> = {}): TabMenuActions {
  return {
    url: 'https://suno.com/create',
    muted: false,
    hasOthers: true,
    hasRight: true,
    newTabRight: vi.fn(),
    reload: vi.fn(),
    duplicate: vi.fn(),
    copyText: vi.fn(),
    openExternal: vi.fn(),
    toggleMute: vi.fn(),
    close: vi.fn(),
    closeOthers: vi.fn(),
    closeRight: vi.fn(),
    closeAll: vi.fn(),
    ...overrides
  }
}

type TabMenu = ReturnType<typeof buildTabMenu>
const item = (menu: TabMenu, label: string): TabMenu[number] | undefined =>
  menu.find((entry) => entry.label === label)

describe('buildTabMenu', () => {
  it('网页标签各项都可用，静音项跟着当前状态', () => {
    const menu = buildTabMenu(actions({ muted: true }))
    expect(item(menu, 'browser.unmuteTab')).toBeTruthy()
    expect(item(menu, 'browser.muteTab')).toBeUndefined()
    expect(menu.filter((entry) => entry.enabled === false)).toEqual([])
  })

  it('空白页不能复制标签和网址，只有一个标签时关不了别的', () => {
    const menu = buildTabMenu(actions({ url: 'about:blank', hasOthers: false, hasRight: false }))
    for (const label of [
      'browser.duplicateTab',
      'browser.copyPageUrl',
      'browser.openInSystemBrowser',
      'browser.closeOtherTabs',
      'browser.closeTabsToRight'
    ]) {
      expect(item(menu, label)?.enabled).toBe(false)
    }
  })

  it('本机文件可复制网址，但不能复制标签或拿系统浏览器打开', () => {
    const copyText = vi.fn()
    const menu = buildTabMenu(actions({ url: 'file:///C:/a.pdf', copyText }))
    expect(item(menu, 'browser.duplicateTab')?.enabled).toBe(false)
    expect(item(menu, 'browser.openInSystemBrowser')?.enabled).toBe(false)
    ;(item(menu, 'browser.copyPageUrl')?.click as () => void)()
    expect(copyText).toHaveBeenCalledWith('file:///C:/a.pdf')
  })
})
