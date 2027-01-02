import { createI18n } from 'vue-i18n'
import zhCN from './locales/zh-CN'
import zhTW from './locales/zh-TW'
import enUS from './locales/en-US'
// 导入ant-design-vue语言包
import antdZhCN from 'ant-design-vue/es/locale/zh_CN'
import antdZhTW from 'ant-design-vue/es/locale/zh_TW'
import antdEnUS from 'ant-design-vue/es/locale/en_US'

const LOCALE_STORAGE_KEY = 'locale'

/** 用户是否已选择界面语言。 */
export const hasExplicitLocale = (): boolean => {
  return Boolean(localStorage.getItem(LOCALE_STORAGE_KEY))
}

/**
 * 启动时的初始语言。
 *
 * 只在用户已显式选过时读取；未选过一律先按中文渲染，
 * 但此时 LanguageGate 会挡在前面，用户看不到未选择状态下的业务界面。
 */
const getInitialLocale = (): string => {
  return localStorage.getItem(LOCALE_STORAGE_KEY) || 'zh-CN'
}

const i18n = createI18n({
  legacy: false,
  locale: getInitialLocale(),
  fallbackLocale: 'en-US',
  messages: {
    'zh-CN': zhCN,
    'zh-TW': zhTW,
    'en-US': enUS
  },
  // 禁用警告，避免控制台被刷屏
  missingWarn: false,
  fallbackWarn: false,
  warnHtmlMessage: false
})

export default i18n

// ant-design-vue语言包映射
export const antdLocaleMap = {
  'zh-CN': antdZhCN,
  'zh-TW': antdZhTW,
  'en-US': antdEnUS
}

/**
 * 切换界面语言。
 *
 * **同时推给主进程。** 托盘菜单与悬停提示、系统文件对话框、启动失败的错误框都是 Electron
 * 交给操作系统画的，渲染进程碰不到，它们的文案由主进程那张表出
 * （`main/i18n.ts`），而那张表的语言只来自 `appSettingsManager`。
 *
 * 推送原来写在调用方：设置页推了，**首次启动的语言门没推**。后果是新用户在语言门
 * 选了 English，整个首次运行期间托盘还是「显示窗口 / 最小化 / 退出」、原生选文件
 * 对话框的标题是中文 —— 而那恰恰是他最可能开托盘、最可能点「导入工程」的一次。
 * 挪进来之后，任何人调 setLocale 都不会再漏。
 */
export const setLocale = (locale: string) => {
  i18n.global.locale.value = locale as 'zh-CN' | 'zh-TW' | 'en-US'
  localStorage.setItem(LOCALE_STORAGE_KEY, locale)

  // 主进程那张表跟着走。失败不该拦住界面切语言 —— 最坏的结果是托盘暂时还是旧语言
  window.api?.appSettings
    ?.setLanguage?.(locale as 'zh-CN' | 'zh-TW' | 'en-US')
    .catch((error: Error) => {
      console.warn('[i18n] 语言没能推给主进程，托盘/原生对话框会暂时保持旧语言:', error)
    })

  // 设置ant-design-vue语言包
  const antdLocale = antdLocaleMap[locale as keyof typeof antdLocaleMap]
  if (antdLocale) {
    // ConfigProvider.config({
    //   locale: antdLocale
    // })
  }
}

/**
 * 跟着别的窗口切语言。返回取消监听的函数。
 *
 * 语言在设置页里切，而设置页只在主窗口。独立对话窗口不听的话会一直停在打开它那一刻
 * 的语言，直到关掉重开。只改这个窗口的界面，不写回、不推主进程 —— 那些切的那个窗口已经做了。
 */
export const followLocaleFromOtherWindows = (): (() => void) => {
  const onStorage = (event: StorageEvent): void => {
    if (event.key !== LOCALE_STORAGE_KEY || !event.newValue) return
    if (event.newValue !== 'zh-CN' && event.newValue !== 'zh-TW' && event.newValue !== 'en-US')
      return
    i18n.global.locale.value = event.newValue
  }
  window.addEventListener('storage', onStorage)
  return () => window.removeEventListener('storage', onStorage)
}

// 导出获取当前语言的方法
export const getLocale = () => {
  return i18n.global.locale.value
}

// 导出获取当前ant-design-vue语言包的方法
export const getCurrentAntdLocale = () => {
  const currentLocale = getLocale()
  return antdLocaleMap[currentLocale as keyof typeof antdLocaleMap] || antdZhCN
}

// 导出支持的语言列表
export const supportedLocales = [
  { value: 'zh-CN', label: '中文' },
  { value: 'zh-TW', label: '繁體中文' },
  { value: 'en-US', label: 'English' }
]
