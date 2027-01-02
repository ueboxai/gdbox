/**
 * 主进程自己的文案表。
 *
 * ## 为什么主进程需要一份
 *
 * 绝大多数文案都该走「主进程回错误码、渲染层查语言包」那条路（`ai/probe.ts` →
 * `AIProviders/probeCopy.ts` 是第一处落地）。但有两类东西**没有渲染层可以转交**：
 *
 * **一、操作系统画的控件**，渲染进程碰不到：
 *   - 托盘菜单与悬停提示（`Menu.buildFromTemplate` / `tray.setToolTip`）
 *   - 原生文件对话框（`dialog.showOpenDialog` / `showSaveDialog` 的标题兜底）
 *   - 启动失败的错误框（`dialog.showErrorBox` —— 那时窗口还没有）
 *
 * **二、要落盘的文案**，在写下去那一刻定稿：
 *   - 首次启动建的系统保管库名字与说明
 *
 * 第二类不是「没法交给渲染层」，而是**交过去也没用**：它写进数据库之后就不再
 * 更新，翻不翻都只会是首次启动时的那一种语言。放在这边至少能让首次启动的语言
 * 决定它，而不是永远中文。
 *
 * 表很小是有意的：能交给渲染层的就别写进来。
 *
 * ## 语言是**推**进来的，这个文件一个 import 都没有
 *
 * 语言的真源在 `appSettingsManager`，但这里不去读它 —— 反过来由它调
 * `setMainLanguage()` 推过来（启动时读完设置一次，用户改语言时再一次）。
 *
 * 方向反过来是被测试逼的，而那个报错指向一个真问题：`appSettingsManager`
 * 一路牵出 `services/config.ts`，那里在模块加载时就读 `app.isPackaged`。
 * 于是**任何**引了 `mt()` 的文件都会把整个 electron app 拖进自己的依赖图 ——
 * 十一个跟数据库有关的测试因此直接加载失败。一个文案表不该有这种引力。
 *
 * 没人推过就是中文。这也覆盖了启动失败那条路：那时候设置很可能正是读不出来
 * 的那个原因本身，而错误框还是得弹出来。
 */

type Lang = 'zh-CN' | 'zh-TW' | 'en-US'

/** 主进程自己拥有的那些字符串。键名按归属分组，别往里塞渲染层能显示的东西 */
const STRINGS: Record<Lang, Record<string, string>> = {
  'zh-CN': {
    'tray.tooltip': 'GODOT BOX',
    // 操作电脑时屏幕顶部那条提示（透明置顶窗口，渲染层不在场）
    'computerUse.banner': 'GDBox 正在操作电脑 · 按 Esc 停止',
    'tray.open': '打开 GODOT BOX',
    // 和侧边栏按钮同一个叫法（渲染层 `menu.newChat`）
    'tray.newChat': '新对话',
    'tray.recentChats': '最近对话',
    'tray.untitledChat': '未命名对话',
    'tray.recentProjects': '最近项目',
    'tray.running': '{name}（运行中）',
    // 点了到插件连上来之间的那几十秒：还点不得，但得告诉用户它没在装死
    'tray.launching': '{name}（启动中）',
    'tray.quit': '退出',
    // 数的是 Agent session 的操作：AI 轮次和分叉 / 截断 / 压缩这类历史操作都算，
    // 但不是全部后台任务 —— 别让用户以为连导入也算
    'tray.quitConfirm': 'AI 仍有 {count} 项操作正在进行，退出将中断这些操作。',
    'tray.quitConfirmOk': '仍然退出',
    // 安装更新撞上 session 操作没收摊：同一个框，按钮说清楚是重启装包
    'tray.updateConfirmOk': '仍然重启安装',
    'tray.quitConfirmCancel': '取消',
    'tray.openFailedTitle': '无法打开项目',
    'tray.openFailedBody': '{name}：{error}',
    'tray.openFailedMissing': '「{name}」的项目文件不存在',
    'tray.alreadyRunningTitle': '项目已打开',
    'tray.alreadyRunningBody': '「{name}」已在 Godot 编辑器中打开',
    'tray.pluginFailedTitle': '项目已打开，AI 连接失败',
    'tray.pluginFailedBody': 'GDBox Link 插件安装失败，点击查看原因',

    'startup.failedTitle': 'GODOT BOX 启动失败',
    // {reason} 是原始异常，{logDir} 是日志目录 —— 这两样是用户唯一能拿去求助的东西
    'startup.failedBody':
      '启动时发生错误，应用无法继续运行。\n\n原因：{reason}\n\n日志目录：{logDir}',

    /*
     * 系统文件对话框的标题。
     *
     * 这些是**兜底**：调用方传了 title 就用调用方的（`...options` 排在后面）。
     * 但兜底照样会显示出来，而对话框是操作系统画的，渲染层碰不到 —— 所以在这边翻。
     */
    'dialog.open': '选择文件或文件夹',
    'dialog.save': '保存文件',
    'dialog.exportPdf': '导出 PDF',
    'dialog.exportRecording': '导出录制视频',
    'dialog.pickLegacyDb': '选择旧版数据库文件',

    /*
     * 首次启动时建的两个系统保管库。
     *
     * 名字和说明会**落进数据库**，在创建那一刻定稿、之后不跟着语言变 ——
     * 这和文件名是一个道理：英文用户初始化出来的库就该是英文名。
     */
    'vault.defaultDesc': '系统默认创建的保管库',
    'vault.aigcDesc': '系统级 AI 创作资产保管库',

    // Spotlight 里「把这句话发给 AI」那一条
    'spotlight.askAi': '与 AI 对话：{query}',
    'spotlight.askAiDesc': '发送此消息给 AI 助手',

    'codex.historyLost': 'Codex 中已没有此对话的记录，本轮从头开始',
    'codex.stopUnconfirmed':
      '未能确认 Codex 已停止，任务可能还在运行。请先检查执行结果，避免重复提交。',

    // 内嵌浏览器网页里的右键菜单（原生菜单，渲染层画不了）
    'browser.openLinkInNewTab': '在新标签页中打开链接',
    'browser.openLinkInSystemBrowser': '在默认浏览器中打开链接',
    'browser.copyLink': '复制链接地址',
    'browser.openImageInNewTab': '在新标签页中打开图片',
    'browser.copyImage': '复制图片',
    'browser.copyImageAddress': '复制图片地址',
    'browser.undo': '撤销',
    'browser.redo': '重做',
    'browser.cut': '剪切',
    'browser.copy': '复制',
    'browser.paste': '粘贴',
    'browser.selectAll': '全选',
    'browser.searchFor': '用必应搜索「{text}」',
    'browser.back': '后退',
    'browser.forward': '前进',
    'browser.reload': '重新加载',
    'browser.copyPageUrl': '复制网址',
    'browser.openInSystemBrowser': '在默认浏览器中打开',
    'browser.newTabRight': '在右侧打开新标签页',
    'browser.duplicateTab': '复制标签页',
    'browser.muteTab': '将标签页静音',
    'browser.unmuteTab': '取消标签页静音',
    'browser.closeTab': '关闭',
    'browser.closeOtherTabs': '关闭其他标签页',
    'browser.closeTabsToRight': '关闭右侧标签页',
    'browser.closeAllTabs': '关闭所有标签页',

    // Sky 自己说出口的几句。平时的话由模型按用户的语言说
    'sky.failed': '试了几次没做成：{reason}',
    'sky.computerDisabled': '电脑查看与操作已关闭，请先在设置中开启后再启动 Sky。',
    'sky.unconfirmed': '编辑器操作结果待确认。请先检查实际改动。',
    'sky.stuck': '试了几次，界面没有反应，已经停下。',
    'sky.tooLong': '步骤太多，先停在这里，请看看现在的结果对不对。',
    'sky.watchLost': '一直判断不了「{condition}」，已经停止盯着。',
    'sky.noModel': '还没有可用的对话模型，请在「设置 → 模型」里添加一个。',
    'sky.modelGone': '这个模型的服务商已经删除，请重新打开 Sky。',
    'sky.sttDown': '语音识别服务没有启动。请启动它，或在「设置 → 模型」里下载盒子自带的语音识别。',
    'sky.sttFallback': '语音识别服务没有启动，已改用盒子自带的识别。',
    'sky.noReply': '模型一直没有回应，请再说一次。',
    'sky.notReady': 'Sky 还没有准备好。',
    'sky.noStt':
      '还没有语音识别。请在「设置 → 模型」里下载盒子自带的识别模型，或选择一个语音识别服务。'
  },
  'zh-TW': {
    'tray.tooltip': 'GODOT BOX',
    'computerUse.banner': 'GDBox 正在操作電腦 · 按 Esc 停止',
    'tray.open': '開啟 GODOT BOX',
    'tray.newChat': '新對話',
    'tray.recentChats': '最近對話',
    'tray.untitledChat': '未命名對話',
    'tray.recentProjects': '最近專案',
    'tray.running': '{name}（執行中）',
    'tray.launching': '{name}（啟動中）',
    'tray.quit': '退出',
    'tray.quitConfirm': 'AI 仍有 {count} 項操作正在進行，退出將中斷這些操作。',
    'tray.quitConfirmOk': '仍然退出',
    'tray.updateConfirmOk': '仍然重啟安裝',
    'tray.quitConfirmCancel': '取消',
    'tray.openFailedTitle': '無法開啟專案',
    'tray.openFailedBody': '{name}：{error}',
    'tray.openFailedMissing': '「{name}」的專案檔案不存在',
    'tray.alreadyRunningTitle': '專案已開啟',
    'tray.alreadyRunningBody': '「{name}」已在 Godot 編輯器中開啟',
    'tray.pluginFailedTitle': '專案已開啟，AI 連線失敗',
    'tray.pluginFailedBody': 'GDBox Link 外掛安裝失敗，點選檢視原因',
    'startup.failedTitle': 'GODOT BOX 啟動失敗',
    'startup.failedBody':
      '啟動時發生錯誤，應用無法繼續執行。\n\n原因：{reason}\n\n日誌目錄：{logDir}',
    'dialog.open': '選擇檔案或資料夾',
    'dialog.save': '儲存檔案',
    'dialog.exportPdf': '匯出 PDF',
    'dialog.exportRecording': '匯出錄製影片',
    'dialog.pickLegacyDb': '選擇舊版資料庫檔案',
    'vault.defaultDesc': '系統預設建立的保管庫',
    'vault.aigcDesc': '系統級 AI 創作資產保管庫',
    'spotlight.askAi': '與 AI 對話：{query}',
    'spotlight.askAiDesc': '傳送此訊息給 AI 助手',
    'browser.openLinkInNewTab': '在新標籤頁中開啟連結',
    'browser.openLinkInSystemBrowser': '在預設瀏覽器中開啟連結',
    'browser.copyLink': '複製連結地址',
    'browser.openImageInNewTab': '在新標籤頁中開啟圖片',
    'browser.copyImage': '複製圖片',
    'browser.copyImageAddress': '複製圖片地址',
    'browser.undo': '復原',
    'browser.redo': '重做',
    'browser.cut': '剪下',
    'browser.copy': '複製',
    'browser.paste': '貼上',
    'browser.selectAll': '全選',
    'browser.searchFor': '用必應搜尋「{text}」',
    'browser.back': '後退',
    'browser.forward': '前進',
    'browser.reload': '重新載入',
    'browser.copyPageUrl': '複製網址',
    'browser.openInSystemBrowser': '在預設瀏覽器中開啟',
    'browser.newTabRight': '在右側開啟新標籤頁',
    'browser.duplicateTab': '複製標籤頁',
    'browser.muteTab': '將標籤頁靜音',
    'browser.unmuteTab': '取消標籤頁靜音',
    'browser.closeTab': '關閉',
    'browser.closeOtherTabs': '關閉其他標籤頁',
    'browser.closeTabsToRight': '關閉右側標籤頁',
    'browser.closeAllTabs': '關閉所有標籤頁'
  },
  'en-US': {
    'tray.tooltip': 'GODOT BOX',
    'computerUse.banner': 'GDBox is controlling the computer · Press Esc to stop',
    'tray.open': 'Open GODOT BOX',
    'tray.newChat': 'New chat',
    'tray.recentChats': 'Recent chats',
    'tray.untitledChat': 'Untitled chat',
    'tray.recentProjects': 'Recent projects',
    'tray.running': '{name} (running)',
    'tray.launching': '{name} (starting)',
    'tray.quit': 'Quit',
    'tray.quitConfirm':
      'The AI still has {count} operation(s) in progress — quitting will interrupt them.',
    'tray.quitConfirmOk': 'Quit anyway',
    'tray.updateConfirmOk': 'Restart and install anyway',
    'tray.quitConfirmCancel': 'Cancel',
    'tray.openFailedTitle': 'Could not open project',
    'tray.openFailedBody': '{name}: {error}',
    'tray.openFailedMissing': 'The project file for "{name}" no longer exists',
    'tray.alreadyRunningTitle': 'Project already open',
    'tray.alreadyRunningBody': '"{name}" is already open in the Godot editor',
    'tray.pluginFailedTitle': 'Project opened, but the AI could not connect',
    'tray.pluginFailedBody': 'The GDBox Link plugin failed to install. Click to view details.',

    'startup.failedTitle': 'GODOT BOX failed to start',
    'startup.failedBody':
      'An error occurred during startup and the app cannot continue.\n\nReason: {reason}\n\nLog directory: {logDir}',

    'dialog.open': 'Choose files or folders',
    'dialog.save': 'Save file',
    'dialog.exportPdf': 'Export PDF',
    'dialog.exportRecording': 'Export recording',
    'dialog.pickLegacyDb': 'Choose the legacy database file',

    'vault.defaultDesc': 'Vault created by GDBox',
    'vault.aigcDesc': 'System vault for AI-generated assets',

    'spotlight.askAi': 'Ask the AI: {query}',
    'spotlight.askAiDesc': 'Send this message to the AI assistant',

    'codex.historyLost': 'Codex no longer has this chat. This turn starts from scratch',
    'codex.stopUnconfirmed':
      'Codex may still be running. Check the result before submitting again.',

    'sky.failed': 'It did not work after a few tries: {reason}',
    'sky.computerDisabled': 'Enable computer viewing and control in Settings before starting Sky.',
    'sky.unconfirmed': 'The editor action is unconfirmed. Check what changed before continuing.',
    'sky.stuck': 'The interface did not respond after a few tries, so I stopped.',
    'sky.tooLong': 'This took too many steps, so I stopped here. Please check the result so far.',
    'sky.watchLost': 'I could not tell whether "{condition}" happened, so I stopped watching.',
    'sky.noModel': 'No chat model is available. Add one in Settings → Models.',
    'sky.modelGone': 'The provider for this model was removed. Please reopen Sky.',
    'sky.sttDown':
      'The speech recognition service is not running. Start it, or download the built-in speech recognition in Settings → Models.',
    'sky.sttFallback':
      'The speech recognition service is not running. Using the built-in recognition instead.',
    'sky.noReply': 'The model did not respond. Please say it again.',
    'sky.notReady': 'Sky is not ready yet.',
    'sky.noStt':
      'No speech recognition is available. Download the built-in model or choose a speech recognition service in Settings → Models.',

    'browser.openLinkInNewTab': 'Open link in new tab',
    'browser.openLinkInSystemBrowser': 'Open link in default browser',
    'browser.copyLink': 'Copy link address',
    'browser.openImageInNewTab': 'Open image in new tab',
    'browser.copyImage': 'Copy image',
    'browser.copyImageAddress': 'Copy image address',
    'browser.undo': 'Undo',
    'browser.redo': 'Redo',
    'browser.cut': 'Cut',
    'browser.copy': 'Copy',
    'browser.paste': 'Paste',
    'browser.selectAll': 'Select all',
    'browser.searchFor': 'Search Bing for "{text}"',
    'browser.back': 'Back',
    'browser.forward': 'Forward',
    'browser.reload': 'Reload',
    'browser.copyPageUrl': 'Copy page address',
    'browser.openInSystemBrowser': 'Open in default browser',
    'browser.newTabRight': 'New tab to the right',
    'browser.duplicateTab': 'Duplicate',
    'browser.muteTab': 'Mute tab',
    'browser.unmuteTab': 'Unmute tab',
    'browser.closeTab': 'Close',
    'browser.closeOtherTabs': 'Close other tabs',
    'browser.closeTabsToRight': 'Close tabs to the right',
    'browser.closeAllTabs': 'Close all tabs'
  }
}

/** `mt` 的签名 —— 托盘各模块注入翻译函数时共用这一个类型 */
export type MainTranslator = (key: string, params?: Record<string, string | number>) => string

/**
 * 取一句主进程文案。
 *
 * 查不到就原样返回 key —— 比返回空串好：界面上冒出个 `tray.open` 至少看得出
 * 是漏配了，空白则会被当成布局出了问题。
 */
export function mt(key: string, params?: Record<string, string | number>): string {
  const template = STRINGS[current][key] ?? STRINGS['zh-CN'][key] ?? key
  if (!params) return template
  return template.replace(/\{(\w+)\}/g, (whole, name: string) =>
    name in params ? String(params[name]) : whole
  )
}

/** 当前语言。没人推过就是中文 */
let current: Lang = 'zh-CN'

/**
 * 告诉主进程现在是什么语言。
 *
 * `appSettingsManager` 在两个时刻调它：启动读完设置、用户改了语言。
 * 认不出的值当中文处理 —— 设置文件是可以被手改坏的。
 */
export function setMainLanguage(language: string): void {
  const next: Lang = language === 'en-US' ? 'en-US' : language === 'zh-TW' ? 'zh-TW' : 'zh-CN'
  if (next === current) return
  current = next
  notifyLanguageChanged()
}

/**
 * 当前界面语言。
 *
 * 原先只是为了可测才导出的，现在有产品路径在用：agent 的系统提示词要拿它当
 * 回复语言的兜底（见 `createAgent.ts` 的 `uiLanguage`）。所以这里是唯一真相 ——
 * 别在别处再读一遍设置文件，`appSettingsManager` 已经在启动和用户改语言时推过来了。
 */
export function currentMainLanguage(): Lang {
  return current
}

/**
 * 语言变了要重画的东西登记在这里。
 *
 * 托盘菜单和悬停提示是一次性交给操作系统的，语言换了它们不会自己变 —— 用户在设置里
 * 切成英文，托盘却一直是中文，直到下次启动。
 */
const listeners = new Set<() => void>()

export function onLanguageChanged(listener: () => void): void {
  listeners.add(listener)
}

function notifyLanguageChanged(): void {
  for (const listener of listeners) {
    try {
      listener()
    } catch (error) {
      // 一个订阅者炸了不该拖累别的（也不该拖累那次语言设置本身）
      console.warn('[i18n] 语言变更回调失败:', error)
    }
  }
}

/** 导出仅为可测 */
export const MAIN_STRINGS = STRINGS
