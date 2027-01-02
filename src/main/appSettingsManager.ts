import { app } from 'electron'
import { join } from 'path'
import { readFileSync, writeFileSync, existsSync } from 'fs'
import { logger } from './services'
import { START_HIDDEN_ARG } from './startupVisibility'
import { projectComparisonKey } from './utils/projectPath'
import { setMainLanguage } from './i18n'
import { DEFAULT_GOAL_MAX_ROUNDS, normalizeGoalMaxRounds } from '../shared/goalRounds'
import { normalizeAutoCompactTokens, type AutoCompactTokens } from '../shared/autoCompact'
import { setAutoCompactSetting } from './agent-v3/core/autoCompactSetting'
import { normalizeSpeechTerms, type SpeechTerm } from '../shared/speechTerms'
import { DEFAULT_SKY_SETTINGS, normalizeSkySettings, type SkySettings } from '../shared/sky'
import { setSpeechTerms } from './ai/stt/speechCorrection'

/** 旧版开机自启的注册表值名，见 migrateLegacyLoginItem */
const LEGACY_LOGIN_ITEM_NAME = 'com.unreal.agent'

/**
 * Agent 浏览器窗口的显示方式。
 *
 * - `window`：独立窗口。看得最清楚，也最容易被用户接管，但它会抢焦点、
 *   盖在编辑器上面 —— 用户正在编辑器里干活时，这是一次打断。
 * - `embedded`：嵌在助手页面右侧分屏，对话和网页同屏看。**这是默认档**：
 *   一样看得见（安全前提不变），但不抢窗口。
 * - `hidden`：不显示。**这一档会削弱这套能力的核心安全性质** ——
 *   「用户能看到 agent 在操作什么」不再成立，只剩审批弹窗和台账。
 *   给的是明确知道自己在做什么的用户，不做默认。
 */
export type AgentBrowserMode = 'window' | 'embedded' | 'hidden'

/**
 * agent 能读写这台电脑上的哪些位置。
 *
 * - `project-only`：只剩导入盒子的工程和素材库。
 *   想把 agent 圈在工程这一摊里的用户自己去设置里选它。
 *   旧配置里存的是 `ue-only`，读的时候当成这一档（见 `loadSettings`）。
 * - `full`：除凭据、密钥、浏览器数据（见 `pathBoundary.ts`）之外，哪儿都能碰。
 *   **这是默认档。** 真实用法里「把 D:/素材 整理一下 / 导进来」「看一眼这份
 *   导出的 FBX」是常态而不是例外，默认收窄的结果是绝大多数人第一次用就撞墙，
 *   而挡下来的那件事本身完全正当。收窄这一层挡的从来不是恶意（shell 不受它
 *   限制，见 `accessScope.ts`），真正兜底的是黑名单加每步审批。
 *
 * 这一档存在应用设置里而不是 aiConfig store：判定发生在主进程的工具里，
 * 渲染层那个 store 主进程读不到。
 */
export type AgentFileAccessScope = 'project-only' | 'full'

/** 旧版本写进配置文件的键名和取值，读的时候换成现在的名字 */
interface LegacyAppSettings {
  autoEnableUnrealAgentLink?: boolean
  ualinkOptOutProjects?: string[]
}

/** 只有明确选了收窄档才收；旧值 `ue-only` 也算 */
function normalizeFileAccessScope(value: unknown): AgentFileAccessScope {
  return value === 'project-only' || value === 'ue-only' ? 'project-only' : 'full'
}

/**
 * 一轮跑完了要不要弹系统通知。
 *
 * - `unfocused`：**默认**。只有盒子不在前台时才提醒。用户正盯着屏幕看它干活，
 *   右下角再弹一条「完成了」是纯噪音。
 * - `always`：始终提醒。多显示器 / 盒子开在副屏时有用 —— 窗口「在前台」，
 *   但用户的眼睛不在那块屏上。
 * - `off`：不提醒。
 */
export type TurnCompleteNotification = 'off' | 'unfocused' | 'always'

/**
 * 应用设置接口
 */
interface AppSettings {
  /** 开机自启 */
  autoLaunch: boolean
  /** 应用语言设置 */
  language: 'zh-CN' | 'zh-TW' | 'en-US'
  /**
   * Godot 编辑器可执行文件。空串表示自动查找（PATH、winget、scoop、Steam），
   * 见 `godot/locate.ts`。
   */
  godotPath: string
  /** 用户在首页「引擎版本」里手动加的 Godot 可执行文件（自动能找到的不在这里） */
  godotEngines: string[]
  /** 打开工程时自动装上并启用 GDBox Link 编辑器插件 */
  autoEnableEditorLink: boolean
  /**
   * 首次导入工程时「要不要装 GDBox Link」那一问，问过没有。只问一次，答完不再问。
   *
   * 老用户（升级前就有配置文件）一律算问过：他们一直是自动安装，没必要补问。
   */
  editorLinkInstallPromptShown: boolean
  /**
   * 明确拒绝安装 GDBox Link 的工程目录。
   *
   * 用户在工程上点过「移除 GDBox Link」就进这个名单。没有它的话，
   * 用户手动删掉插件、下次从盒子打开项目又会被装回去 —— 在用户眼里就是
   * 「这东西删不掉」。
   */
  editorLinkOptOutProjects: string[]
  /** Agent 浏览器怎么显示。见 `AgentBrowserMode` */
  agentBrowserMode: AgentBrowserMode
  /** agent 能读写哪些位置。见 `AgentFileAccessScope` */
  agentFileAccessScope: AgentFileAccessScope
  /**
   * 工具搜索：只常驻一小撮核心工具，其余由技能带组或 `search_tools` 按需取回。
   * 默认打开，每次启动 Agent 时读取。
   *
   * 2026-10-08 由默认关改为默认开。全量注入已经 230 个工具、约 12 万 token，占一次
   * 请求的大头；真机上 CodeBuddy hy4 带图时过了约 14 万 token 就多半被拒，长一点的
   * 会话光工具就把它顶到线上（见 `agent-v3/core/streamFn.ts` 里 `contextHasImages` 那段）
   */
  agentToolSearchEnabled: boolean
  /**
   * 用户在设置页亲手拨过工具搜索开关没有。
   *
   * 没有它分不清「默认值被顺手写进了文件」和「用户自己关的」：`saveSettings` 每次
   * 存的是整份设置，所以老用户磁盘上那个 `false` 多半只是当年的默认值。没拨过的
   * 跟着新默认走，拨过的听他的
   */
  agentToolSearchUserSet: boolean
  /**
   * 工具搜索的固定清单模式（默认开，没有设置页开关）。
   *
   * 开着时请求顶层的工具清单整场对话不变，其余工具经 `call_tool` 调用，换取 prompt
   * cache 不因加载工具整段失效。只在工具搜索打开时生效。见 `toolSearch.ts` 的 `fixed`。
   *
   * 2026-11-21 改为默认开（随 UEBox 6310750d 迁入）。UEBox 在 UE 真机上做的 A/B（同一个
   * 收集小游戏任务，Opus 5.5，各一跑）：验收项相同，按缓存价折算的成本低 13%，
   * 中途那次整段重写从 12.3 万 token 降到 2 万；请求顶层只剩十来个工具，
   * 「系统提示加工具定义」不再撞上游的固定部分上限。
   */
  agentToolListFixed: boolean
  /**
   * 自动断点续传：中转不稳时每 60 秒自动续跑，连续失败满 30 分钟才报错。
   * 默认打开，每次开跑时读取。见 `agent-v3/core/autoResume.ts`。
   */
  agentPersistentAutoResume: boolean
  /**
   * 目标模式（`/goal`）最多迭代几轮。每次开跑时读取，范围见 `shared/goalRounds.ts`。
   */
  agentGoalMaxRounds: number
  /** 上下文到多少 token 自动压缩，0 是「自动」。选项见 `shared/autoCompact.ts` */
  agentAutoCompactTokens: AutoCompactTokens
  /**
   * 全量模式下用户关掉的工具名。默认一个都没关。
   *
   * 记「关掉的」而不是「开着的」：以后每加一个工具，老用户的配置里没有它，
   * 于是它默认开着 —— 反过来存白名单的话，新工具对所有老用户都是静默消失的。
   */
  agentDisabledTools: string[]
  /**
   * 审批卡片上点过「以后都允许」的工具名。默认空。
   *
   * 按工具名记，覆盖的是工具声明的风险；逐次审批的工具和只读对话不受它影响
   * （判定在 `agent-v3/core/approval.ts`）。用户在「偏好设置 → AI」里能看到、能移除。
   */
  agentAlwaysAllowedTools: string[]
  /**
   * 工具搜索模式下，偏离内置常驻清单的那些工具。`true` = 强行常驻，`false` = 改成搜索加载。
   *
   * 同样只存**差量**：内置常驻清单会随实验结论调整（见 `toolSearch.ts` 的
   * `RESIDENT_TOOL_NAMES`），存全量的话，用户点过一次开关就永远停在那一版清单上。
   */
  agentResidentTools: Record<string, boolean>
  /** 一轮跑完要不要弹系统通知。见 `TurnCompleteNotification` */
  notifyTurnComplete: TurnCompleteNotification
  /** agent 卡在审批上时，窗口不在前台就弹一条通知 */
  notifyApprovalRequired: boolean
  /** agent 反问用户时，窗口不在前台就弹一条通知 */
  notifyQuestionRequired: boolean
  /**
   * 从盒子里打开工程之后，把主界面收进托盘。
   *
   * 默认关着。收进托盘之后窗口在任务栏里也不见了，不知道有托盘图标的人
   * 会以为盒子自己退出了 —— 这个代价只该由主动去开它的人承担。
   */
  hideWindowOnProjectLaunch: boolean
  /**
   * 编辑器崩溃后自动收拾现场：关掉崩溃报告窗口、备份未保存的自动存档、重新打开工程。
   * 见 `services/editorCrashWatch`。
   */
  autoRecoverEditorCrash: boolean
  /**
   * agent 搜素材时看不看别的保管库。默认关着：只搜当前活跃的那个库。
   *
   * 默认关的理由：搜到别的库的东西，导入、移动、删除照样得先切过去
   * （「读跨库，写不跨库」，见 `agent-v3/tools/adapted/asset/vaultScope.ts`），
   * 结果里混着一堆当下动不了的资产，比只看眼前这个库更让人迷糊。
   */
  assetCrossVaultSearch: boolean
  /**
   * Agent 浏览器能不能打开本机和局域网地址（localhost、192.168.x.x、*.local）。
   *
   * 默认关：浏览器打开的往往是不受信任的网页，网页里的链接和跳转能借 agent
   * 的手去访问路由器后台、本机服务（SSRF）。用户在本机起了开发服务器、
   * 想让 agent 看一眼时再打开。
   */
  agentBrowserAllowLocalNetwork: boolean
  /**
   * 允不允许 agent 操作电脑上的其他程序（`capabilities/computerUse`）。
   * 关掉后对话里不给这些工具。默认开：每个程序第一次动之前照样有审批。
   */
  agentComputerUseEnabled: boolean
  /**
   * 设置「模型」页用哪一套界面。`simple`：只填地址和密钥，其余自动；`advanced`：原来那套逐项可改的。
   * 默认精简：绝大多数用户只用盒子订阅或中转站，用不着逐项配置
   */
  modelConfigMode: 'simple' | 'advanced'
  /** 语音输入的纠错词表，用户自己加的那些 */
  speechTerms: SpeechTerm[]
  /** 语音输入自动纠正 Godot 术语（预置的那份，见 `ai/stt/godotTerms.ts`） */
  speechGodotTerms: boolean
  sky: SkySettings
}

/**
 * 默认设置值
 */
const DEFAULT_SETTINGS: AppSettings = {
  // 默认关：不问一声就登记开机启动、静默进托盘，用户嫌打扰，安全软件也按可疑处理。
  // 盒子是从项目里开 Godot 时才用得上，想常驻的人去设置页打开
  autoLaunch: false,
  language: 'zh-CN',
  godotPath: '',
  godotEngines: [],
  // 默认关：往用户工程里拷插件、改 project.godot，得先问一声。首次导入工程时弹窗问，
  // 用户点了安装才打开（见 `editorLinkInstallPromptShown`）
  autoEnableEditorLink: false,
  editorLinkInstallPromptShown: false,
  editorLinkOptOutProjects: [],
  // 默认嵌入助手：安全前提「用户看得见 agent 在操作什么」照样成立，
  // 但不会弹一个独立窗口盖在编辑器上面打断用户。默认值不该是把它藏起来的那一档
  agentBrowserMode: 'embedded',
  // 默认整台电脑。收窄档挡下的第一件事往往是「把 D:/素材 导进来」这种完全正当的
  // 需求，而这一层本来就挡不住 shell（见 accessScope.ts），兜底靠的是凭据黑名单
  // 加每步审批 —— 拿它当默认，换来的只是所有人第一次用都撞一次墙
  agentFileAccessScope: 'full',
  agentToolSearchEnabled: true,
  agentToolSearchUserSet: false,
  agentToolListFixed: true,
  // 默认开：它只在「这次失败重来可能就好」时才动手，关着的代价是任务半路停下等人点
  agentPersistentAutoResume: true,
  agentGoalMaxRounds: DEFAULT_GOAL_MAX_ROUNDS,
  agentAutoCompactTokens: 0,
  // 默认全部打开。设置页里那一长串开关，起手状态就该等于「什么都没设置过」
  agentDisabledTools: [],
  agentAlwaysAllowedTools: [],
  agentResidentTools: {},
  // 默认开着，但只在窗口不在前台时响。盒子干的是长活，用户派完就切回编辑器里
  // 接着做自己的事 —— 而审批**超时五分钟按拒绝算**，不提醒的话他回来只看到
  // 一句「这一步被拒绝了」，从头到尾没人问过他
  notifyTurnComplete: 'unfocused',
  notifyApprovalRequired: true,
  notifyQuestionRequired: true,
  // 默认不藏。用户开着盒子的窗口是他自己的决定，一次「打开工程」不该顺手收走它
  hideWindowOnProjectLaunch: false,
  // 默认开着。崩溃报告窗口不点就一直挡着，agent 那一轮活也就停在那儿；
  // 重开之前会把未保存的自动存档备份好，不替用户决定恢复不恢复
  autoRecoverEditorCrash: true,
  assetCrossVaultSearch: false,
  agentBrowserAllowLocalNetwork: false,
  agentComputerUseEnabled: true,
  modelConfigMode: 'simple',
  speechTerms: [],
  speechGodotTerms: true,
  sky: DEFAULT_SKY_SETTINGS
}

/** 只保留字符串项；不是数组就当空名单 */
function sanitizeToolNames(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((name): name is string => typeof name === 'string')
    : []
}

/** 只保留 `工具名 → 布尔` 这种项，其余丢掉 */
function sanitizeResidentTools(value: unknown): Record<string, boolean> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  const result: Record<string, boolean> = {}
  for (const [name, resident] of Object.entries(value as Record<string, unknown>)) {
    if (typeof resident === 'boolean') result[name] = resident
  }
  return result
}

/**
 * 应用设置管理器
 * 负责持久化存储用户的应用设置
 */
class AppSettingsManager {
  private configPath: string
  private settings: AppSettings

  constructor() {
    this.configPath = join(app.getPath('userData'), 'app-settings.json')
    this.settings = this.loadSettings()
    // 主进程那几句（托盘菜单与悬停提示、原生对话框标题）跟着这份设置走。
    // 方向是这边推过去的：`i18n.ts` 一个 import 都不能有，理由见那个文件的头。
    setMainLanguage(this.settings.language)
    this.applySpeechTerms()
    setAutoCompactSetting(this.settings.agentAutoCompactTokens)
  }

  /** 词表也是推过去的，识别那边不读设置 */
  private applySpeechTerms(): void {
    setSpeechTerms(this.settings.speechTerms, this.settings.speechGodotTerms)
  }

  /**
   * 加载设置
   */
  private loadSettings(): AppSettings {
    try {
      if (existsSync(this.configPath)) {
        const data = readFileSync(this.configPath, 'utf8')
        const savedSettings = JSON.parse(data) as Partial<AppSettings> & LegacyAppSettings

        // 只保留当前仍支持的设置项，旧版本遗留字段不会继续透传或写回。
        const mergedSettings = { ...DEFAULT_SETTINGS, ...savedSettings }
        return {
          autoLaunch: mergedSettings.autoLaunch,
          language: mergedSettings.language,
          godotPath: mergedSettings.godotPath,
          godotEngines: Array.isArray(mergedSettings.godotEngines)
            ? mergedSettings.godotEngines.filter((p): p is string => typeof p === 'string')
            : [],
          // 新键没写过就沿用旧键（autoEnableUnrealAgentLink / ualinkOptOutProjects），
          // 老用户关掉的自动安装、拒绝过的工程不会因为改名又被装回去
          autoEnableEditorLink:
            savedSettings.autoEnableEditorLink ??
            savedSettings.autoEnableUnrealAgentLink ??
            // 老配置里两个键都没写的，按当时的默认（开）算，别让升级悄悄把它关掉
            true,
          // 有配置文件就是老用户：没写这个字段说明是升级上来的，不再补问
          editorLinkInstallPromptShown: savedSettings.editorLinkInstallPromptShown !== false,
          editorLinkOptOutProjects:
            savedSettings.editorLinkOptOutProjects ??
            savedSettings.ualinkOptOutProjects ??
            DEFAULT_SETTINGS.editorLinkOptOutProjects,
          agentBrowserMode: mergedSettings.agentBrowserMode,
          agentFileAccessScope: normalizeFileAccessScope(mergedSettings.agentFileAccessScope),
          // 没拨过的跟着新默认走（见 `agentToolSearchUserSet`）。例外：在全量模式下关过工具的
          // 老用户留在全量模式 —— 搜索模式不认那份名单，切过去等于把他关掉的工具又放出来
          agentToolSearchEnabled:
            savedSettings.agentToolSearchUserSet === true
              ? savedSettings.agentToolSearchEnabled === true
              : sanitizeToolNames(mergedSettings.agentDisabledTools).length > 0
                ? savedSettings.agentToolSearchEnabled === true
                : DEFAULT_SETTINGS.agentToolSearchEnabled,
          agentToolSearchUserSet: savedSettings.agentToolSearchUserSet === true,
          // 不读磁盘上的值：这个字段从没有过开关，老文件里的 `false` 只是当年的默认值被整份存了下来
          agentToolListFixed: DEFAULT_SETTINGS.agentToolListFixed,
          // 只有用户明确关掉才算关：旧配置里没有这个字段的，跟着默认走
          agentPersistentAutoResume: mergedSettings.agentPersistentAutoResume !== false,
          // 手改坏的配置（字符串、负数、9999）夹回范围，不让它变成零轮或者跑一整夜
          agentGoalMaxRounds: normalizeGoalMaxRounds(mergedSettings.agentGoalMaxRounds),
          agentAutoCompactTokens: normalizeAutoCompactTokens(mergedSettings.agentAutoCompactTokens),
          // 配置文件被手改坏（写成对象、混进数字）时退回「什么都没关」。
          // 这两份名单只会让模型少拿到工具，读坏了宁可全给，不能让人对着一个
          // 空空如也的助手查半天
          agentDisabledTools: sanitizeToolNames(mergedSettings.agentDisabledTools),
          agentAlwaysAllowedTools: sanitizeToolNames(mergedSettings.agentAlwaysAllowedTools),
          agentResidentTools: sanitizeResidentTools(mergedSettings.agentResidentTools),
          notifyTurnComplete: mergedSettings.notifyTurnComplete,
          notifyApprovalRequired: mergedSettings.notifyApprovalRequired,
          notifyQuestionRequired: mergedSettings.notifyQuestionRequired,
          hideWindowOnProjectLaunch: mergedSettings.hideWindowOnProjectLaunch,
          autoRecoverEditorCrash: mergedSettings.autoRecoverEditorCrash,
          assetCrossVaultSearch: mergedSettings.assetCrossVaultSearch === true,
          // 放宽访问的开关，只有明确写着 true 才算开
          agentBrowserAllowLocalNetwork: mergedSettings.agentBrowserAllowLocalNetwork === true,
          // 只有明确关掉才算关：旧配置里没有这个字段的，跟着默认走
          agentComputerUseEnabled: mergedSettings.agentComputerUseEnabled !== false,
          modelConfigMode: mergedSettings.modelConfigMode === 'advanced' ? 'advanced' : 'simple',
          sky: normalizeSkySettings(mergedSettings.sky),
          speechTerms: normalizeSpeechTerms(mergedSettings.speechTerms),
          speechGodotTerms: mergedSettings.speechGodotTerms !== false
        }
      }
    } catch (error) {
      logger.warn('加载应用设置失败:', error)
    }

    return { ...DEFAULT_SETTINGS }
  }

  /**
   * 保存设置
   */
  saveSettings(settings: Partial<AppSettings>): void {
    try {
      this.settings = { ...this.settings, ...settings }
      writeFileSync(this.configPath, JSON.stringify(this.settings, null, 2))
      logger.info('应用设置已保存:', this.settings)
    } catch (error) {
      logger.error('保存应用设置失败:', error)
    }
  }

  /**
   * 获取当前设置
   */
  getSettings(): AppSettings {
    return { ...this.settings }
  }

  /** 先落盘再更新内存，保存失败时让设置页显示错误并保留原值。 */
  setAgentToolSearchEnabled(enabled: boolean): void {
    const next = { ...this.settings, agentToolSearchEnabled: enabled, agentToolSearchUserSet: true }
    writeFileSync(this.configPath, JSON.stringify(next, null, 2))
    this.settings = next
  }

  /** 同上：先落盘再更新内存 */
  setAssetCrossVaultSearch(enabled: boolean): void {
    const next = { ...this.settings, assetCrossVaultSearch: enabled }
    writeFileSync(this.configPath, JSON.stringify(next, null, 2))
    this.settings = next
  }

  /** 同上：先落盘再更新内存 */
  setAgentBrowserAllowLocalNetwork(enabled: boolean): void {
    const next = { ...this.settings, agentBrowserAllowLocalNetwork: enabled }
    writeFileSync(this.configPath, JSON.stringify(next, null, 2))
    this.settings = next
  }

  /** Agent 浏览器能不能访问本机和局域网地址。只认 true（见字段注释） */
  getAgentBrowserAllowLocalNetwork(): boolean {
    return this.settings.agentBrowserAllowLocalNetwork === true
  }

  /** 同上：先落盘再更新内存 */
  setAgentComputerUseEnabled(enabled: boolean): void {
    const next = { ...this.settings, agentComputerUseEnabled: enabled }
    writeFileSync(this.configPath, JSON.stringify(next, null, 2))
    this.settings = next
    if (!enabled) this.revokeSky?.()
  }

  private revokeSky?: () => void

  onSkyAccessRevoked(close: () => void): () => void {
    this.revokeSky = close
    return () => {
      if (this.revokeSky === close) this.revokeSky = undefined
    }
  }

  /** 允不允许操作电脑。只认 false 才算关（见字段注释） */
  getAgentComputerUseEnabled(): boolean {
    return this.settings.agentComputerUseEnabled !== false
  }

  getSkySettings(): SkySettings {
    return this.settings.sky
  }

  /** 同上：先落盘再更新内存。下次打开 Sky 生效 */
  setSkySettings(change: Partial<SkySettings>): void {
    const next = {
      ...this.settings,
      sky: normalizeSkySettings({ ...this.settings.sky, ...change })
    }
    writeFileSync(this.configPath, JSON.stringify(next, null, 2))
    const restricted = this.settings.sky.scope === 'screen' && next.sky.scope === 'editor'
    this.settings = next
    if (restricted) this.revokeSky?.()
  }

  setModelConfigMode(mode: 'simple' | 'advanced'): void {
    this.saveSettings({ modelConfigMode: mode })
  }

  /** 同上：先落盘再更新内存。下一次开始语音输入时就用新的词表 */
  setSpeechCorrection(change: { terms?: SpeechTerm[]; godotTerms?: boolean }): void {
    const next = {
      ...this.settings,
      ...(change.terms ? { speechTerms: normalizeSpeechTerms(change.terms) } : {}),
      ...(change.godotTerms === undefined ? {} : { speechGodotTerms: change.godotTerms })
    }
    writeFileSync(this.configPath, JSON.stringify(next, null, 2))
    this.settings = next
    this.applySpeechTerms()
  }

  /** 同上：先落盘再更新内存 */
  setAgentPersistentAutoResume(enabled: boolean): void {
    const next = { ...this.settings, agentPersistentAutoResume: enabled }
    writeFileSync(this.configPath, JSON.stringify(next, null, 2))
    this.settings = next
  }

  /** 同上：先落盘再更新内存。越界的值夹回范围再存 */
  setAgentGoalMaxRounds(rounds: number): void {
    const next = { ...this.settings, agentGoalMaxRounds: normalizeGoalMaxRounds(rounds) }
    writeFileSync(this.configPath, JSON.stringify(next, null, 2))
    this.settings = next
  }

  /** 同上：先落盘再更新内存。正在跑的对话下一次请求就按新阈值算 */
  setAgentAutoCompactTokens(tokens: number): void {
    const next = { ...this.settings, agentAutoCompactTokens: normalizeAutoCompactTokens(tokens) }
    writeFileSync(this.configPath, JSON.stringify(next, null, 2))
    this.settings = next
    setAutoCompactSetting(next.agentAutoCompactTokens)
  }

  /**
   * 全量模式下关掉的那些工具。同样先落盘 —— 用户看到开关弹回去，
   * 好过看到它停在新位置而下一轮那个工具照常出现。
   */
  setAgentDisabledTools(names: string[]): void {
    const next = { ...this.settings, agentDisabledTools: sanitizeToolNames(names) }
    writeFileSync(this.configPath, JSON.stringify(next, null, 2))
    this.settings = next
  }

  /** 「以后都允许」的名单整份替换（设置页移除一项时用）。先落盘再更新内存 */
  setAgentAlwaysAllowedTools(names: string[]): void {
    const next = {
      ...this.settings,
      agentAlwaysAllowedTools: [...new Set(sanitizeToolNames(names))]
    }
    writeFileSync(this.configPath, JSON.stringify(next, null, 2))
    this.settings = next
  }

  /** 审批卡片上点了「以后都允许」。已在名单里就不重写文件 */
  addAgentAlwaysAllowedTool(name: string): void {
    const current = this.getAgentAlwaysAllowedTools()
    if (current.includes(name)) return
    this.setAgentAlwaysAllowedTools([...current, name])
  }

  getAgentAlwaysAllowedTools(): string[] {
    return this.settings.agentAlwaysAllowedTools ?? []
  }

  /** 工具搜索模式下偏离内置常驻清单的那些 */
  setAgentResidentTools(overrides: Record<string, boolean>): void {
    const next = { ...this.settings, agentResidentTools: sanitizeResidentTools(overrides) }
    writeFileSync(this.configPath, JSON.stringify(next, null, 2))
    this.settings = next
  }

  /**
   * 设置开机自启
   * 使用 Electron 的 setLoginItemSettings API
   */
  private applyAutoLaunchSetting(enabled: boolean, persist: boolean): boolean {
    try {
      // Windows 下使用 args 参数添加 --hidden 标志
      // 因为 Electron 的 wasOpenedAtLogin 只在 macOS 下可靠
      // 注意：在 Windows 上，需要同时指定 path 和 args 才能正确设置带参数的启动命令
      const args = enabled ? [START_HIDDEN_ARG] : []

      if (process.platform === 'win32') {
        // Windows: 需要显式指定 path 才能让 args 生效
        app.setLoginItemSettings({
          openAtLogin: enabled,
          path: process.execPath,
          args
        })
      } else {
        // macOS/Linux
        app.setLoginItemSettings({
          openAtLogin: enabled,
          args
        })
      }

      if (persist) {
        this.saveSettings({ autoLaunch: enabled })
      }
      logger.info(
        `开机自启已${enabled ? '启用' : '禁用'}，启动参数: ${args.join(' ')}, 路径: ${process.execPath}`
      )
      return true
    } catch (error) {
      logger.error('设置开机自启失败:', error)
      return false
    }
  }

  setAutoLaunch(enabled: boolean): boolean {
    return this.applyAutoLaunchSetting(enabled, true)
  }

  /**
   * 启动时对一次开机自启：系统里的状态就是真相，只把它读回设置文件，**不往回写**。
   *
   * 以前每次启动都重写一遍：Windows 上这一写会顺手删掉任务管理器 / 360 记的
   * 「已禁用」（StartupApproved），用户关一次、下次开机又回来 —— 关不掉，
   * 而「自己把被禁的启动项改回来」正是安全软件按病毒处理的那种行为。
   */
  /**
   * 把旧版用 `com.unreal.agent`（虚幻盒子的 AppUserModelId）登记的开机自启挪到现在的值名下。
   *
   * 只认指向本程序的那一条：同名值也可能是虚幻盒子自己的，不能动。
   * 用户在任务管理器里禁用过的，删掉旧的就算完，不在新名字下重新打开。
   */
  migrateLegacyLoginItem(): void {
    if (process.platform !== 'win32') return
    try {
      const legacy = app
        .getLoginItemSettings({ path: process.execPath, args: [START_HIDDEN_ARG] })
        .launchItems.find(
          (item) =>
            item.name === LEGACY_LOGIN_ITEM_NAME &&
            item.scope === 'user' &&
            item.path.toLowerCase() === process.execPath.toLowerCase()
        )
      if (!legacy) return
      app.setLoginItemSettings({
        openAtLogin: false,
        path: process.execPath,
        name: LEGACY_LOGIN_ITEM_NAME
      })
      if (legacy.enabled) this.applyAutoLaunchSetting(true, true)
      logger.info(
        `旧的开机自启项 ${LEGACY_LOGIN_ITEM_NAME} 已迁移（${legacy.enabled ? '启用' : '已禁用，未保留'}）`
      )
    } catch (error) {
      logger.error('迁移旧的开机自启项失败:', error)
    }
  }

  ensureAutoLaunchSetting(): boolean {
    const actual = this.getAutoLaunchStatus()
    if (actual !== this.settings.autoLaunch) {
      this.saveSettings({ autoLaunch: actual })
    }
    return true
  }

  /**
   * 获取开机自启状态
   * 从系统获取实际状态
   */
  getAutoLaunchStatus(): boolean {
    try {
      if (process.platform === 'win32') {
        // 登记时带了 --hidden，查的时候不带，openAtLogin 永远是 false（设置页一直显示「关」）。
        // executableWillLaunchAtLogin 不比参数，并且认任务管理器 / 360 里的「已禁用」
        return app.getLoginItemSettings({ path: process.execPath, args: [START_HIDDEN_ARG] })
          .executableWillLaunchAtLogin
      }
      return app.getLoginItemSettings().openAtLogin
    } catch (error) {
      logger.error('获取开机自启状态失败:', error)
      return this.settings.autoLaunch
    }
  }

  /**
   * 设置 Agent 浏览器的显示方式。
   *
   * 改了要通知服务把当前窗口收掉 —— 否则用户切到「嵌入」之后，
   * 眼前还杵着一个独立窗口，而设置页显示的是另一回事。
   */
  setAgentBrowserMode(mode: AgentBrowserMode): void {
    this.saveSettings({ agentBrowserMode: mode })
    logger.info(`Agent 浏览器显示方式已设置为: ${mode}`)
  }

  /** 获取 Agent 浏览器的显示方式 */
  getAgentBrowserMode(): AgentBrowserMode {
    return this.settings.agentBrowserMode ?? 'embedded'
  }

  /** 设置 agent 的文件访问范围 */
  setAgentFileAccessScope(scope: AgentFileAccessScope): void {
    this.saveSettings({ agentFileAccessScope: scope })
    logger.info(`Agent 文件访问范围已设置为: ${scope}`)
  }

  /**
   * 获取 agent 的文件访问范围。
   *
   * 只认 `project-only`（和旧值 `ue-only`），其余一律当默认档（`full`）。收窄是用户
   * **主动选出来**的一档，所以只有明确写着它才收 —— 字段缺失、
   * 配置文件损坏、写进去一个不认识的值，都当没选过。
   *
   * 注意这和界面的兜底必须一字不差地一致（见 `ProfileAI.vue`），否则会出现
   * 最糟的错位：界面高亮着一档，实际生效的是另一档。
   */
  getAgentFileAccessScope(): AgentFileAccessScope {
    return normalizeFileAccessScope(this.settings.agentFileAccessScope)
  }

  /** 设置「一轮跑完弹不弹通知」 */
  setNotifyTurnComplete(mode: TurnCompleteNotification): void {
    this.saveSettings({ notifyTurnComplete: mode })
    logger.info(`轮次完成通知已设置为: ${mode}`)
  }

  /**
   * 读「一轮跑完弹不弹通知」。
   *
   * 只认三个字面量，其余（配置文件损坏、旧版本没这个字段）一律回默认档。
   * 这里兜底成 `unfocused` 而不是 `off`：读不出来时宁可多响一声，
   * 也好过用户以为自己开着、结果一条通知都没等到。
   */
  getNotifyTurnComplete(): TurnCompleteNotification {
    const value = this.settings.notifyTurnComplete
    return value === 'off' || value === 'always' ? value : 'unfocused'
  }

  /** 设置「需要审批时提醒」 */
  setNotifyApprovalRequired(enabled: boolean): void {
    this.saveSettings({ notifyApprovalRequired: enabled })
    logger.info(`权限通知已${enabled ? '启用' : '禁用'}`)
  }

  /** 读「需要审批时提醒」。缺值按开着算，理由同 `getNotifyTurnComplete` */
  getNotifyApprovalRequired(): boolean {
    return this.settings.notifyApprovalRequired !== false
  }

  /** 设置「需要回答时提醒」 */
  setNotifyQuestionRequired(enabled: boolean): void {
    this.saveSettings({ notifyQuestionRequired: enabled })
    logger.info(`问题通知已${enabled ? '启用' : '禁用'}`)
  }

  /** 读「需要回答时提醒」。缺值按开着算 */
  getNotifyQuestionRequired(): boolean {
    return this.settings.notifyQuestionRequired !== false
  }

  /** 设置「打开工程后隐藏主界面」 */
  setHideWindowOnProjectLaunch(enabled: boolean): void {
    this.saveSettings({ hideWindowOnProjectLaunch: enabled })
    logger.info(`打开工程后隐藏主界面已${enabled ? '启用' : '禁用'}`)
  }

  /**
   * 读「打开工程后隐藏主界面」。
   *
   * 只认 `true`。缺值（旧配置文件、文件损坏）一律按关着算 —— 界面还在，
   * 用户至多多点一下最小化；反过来兜底成开，他会突然找不到盒子的窗口。
   */
  getHideWindowOnProjectLaunch(): boolean {
    return this.settings.hideWindowOnProjectLaunch === true
  }

  /** 设置「编辑器崩溃后自动重开」 */
  setAutoRecoverEditorCrash(enabled: boolean): void {
    this.saveSettings({ autoRecoverEditorCrash: enabled })
    logger.info(`编辑器崩溃后自动重开已${enabled ? '启用' : '禁用'}`)
  }

  /** 读「编辑器崩溃后自动重开」。缺值按开着算 */
  getAutoRecoverEditorCrash(): boolean {
    return this.settings.autoRecoverEditorCrash !== false
  }

  /**
   * 设置应用语言
   */
  setLanguage(language: 'zh-CN' | 'zh-TW' | 'en-US'): void {
    this.saveSettings({ language })
    // 托盘菜单与悬停提示要当场重建，而不是等下次启动才变成新语言
    setMainLanguage(language)
    logger.info(`应用语言已设置为: ${language}`)
  }

  /**
   * 获取应用语言设置
   */
  getLanguage(): 'zh-CN' | 'zh-TW' | 'en-US' {
    return this.settings.language
  }

  getGodotPath(): string {
    return this.settings.godotPath
  }

  setGodotPath(path: string): void {
    this.saveSettings({ godotPath: path.trim() })
  }

  getGodotEngines(): string[] {
    return [...this.settings.godotEngines]
  }

  setGodotEngines(paths: string[]): void {
    this.saveSettings({ godotEngines: [...new Set(paths)] })
  }

  /**
   * 设置打开工程时自动启用 GDBox Link 插件
   */
  setAutoEnableEditorLink(enabled: boolean): void {
    this.saveSettings({ autoEnableEditorLink: enabled })
    logger.info(`打开工程时自动启用 GDBox Link 插件已${enabled ? '启用' : '禁用'}`)
  }

  /**
   * 获取打开工程时自动启用 GDBox Link 插件设置
   */
  getAutoEnableEditorLink(): boolean {
    return this.settings.autoEnableEditorLink
  }

  /** 首次导入时的安装询问是否已经问过 */
  getEditorLinkInstallPromptShown(): boolean {
    return this.settings.editorLinkInstallPromptShown
  }

  setEditorLinkInstallPromptShown(shown: boolean): void {
    this.saveSettings({ editorLinkInstallPromptShown: shown })
  }

  /**
   * 用户主动打开工程、或 agent 建了工程时，该不该把 GDBox Link 装上。
   *
   * 自动安装开着就装；关着但还没问过（新装的盒子、工程是 agent 建的所以没走导入那一问）也装 ——
   * 用户从没说过不要，而不装 agent 就碰不到编辑器。只有用户答过「不装」才算关。
   */
  shouldInstallEditorLink(projectDir: string): boolean {
    if (this.isEditorLinkOptedOut(projectDir)) return false
    return this.settings.autoEnableEditorLink || !this.settings.editorLinkInstallPromptShown
  }

  /**
   * 这个工程是否明确拒绝过 GDBox Link
   */
  isEditorLinkOptedOut(projectDir: string): boolean {
    if (!projectDir) return false
    const target = projectComparisonKey(projectDir)
    return (this.settings.editorLinkOptOutProjects || []).some(
      (item) => projectComparisonKey(item) === target
    )
  }

  /**
   * 记住/撤销「这个工程不要装 GDBox Link」
   *
   * @param projectDir 工程目录
   * @param optOut true = 不再自动安装；false = 恢复自动安装
   */
  setEditorLinkOptOut(projectDir: string, optOut: boolean): void {
    if (!projectDir) return
    const target = projectComparisonKey(projectDir)
    const current = this.settings.editorLinkOptOutProjects || []
    const without = current.filter((item) => projectComparisonKey(item) !== target)

    // 已经是想要的状态就不写盘，省得每次打开项目都刷一遍配置文件
    if (optOut && without.length === current.length) {
      this.saveSettings({ editorLinkOptOutProjects: [...without, projectDir] })
    } else if (!optOut && without.length !== current.length) {
      this.saveSettings({ editorLinkOptOutProjects: without })
    }

    logger.info(`GDBox Link ${optOut ? '已加入' : '已移出'}项目黑名单: ${projectDir}`)
  }
}

export const appSettingsManager = new AppSettingsManager()
