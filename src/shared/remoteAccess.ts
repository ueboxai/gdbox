/** 远程控制在主进程和渲染层之间共用的类型（#15） */

export type RemoteScope = 'read' | 'operate'

export interface RemoteDevice {
  id: string
  name: string
  scope: RemoteScope
  createdAt: number
  lastSeenAt: number
}

export interface RemotePairing {
  code: string
  scope: RemoteScope
  expiresAt: number
}

/**
 * 中转连接的状态。`noPlan`：用的是官方中转，但没连 Box Plan；`noSecret`：自建中转没填密钥；
 * `unauthorized`：中转不认这把 Key（套餐过期）；`conflict`：主机 id 被别的 Key 占着。
 */
export type RemoteRelayStatus =
  | 'off'
  | 'noPlan'
  | 'noSecret'
  | 'connecting'
  | 'online'
  | 'offline'
  | 'unauthorized'
  | 'conflict'
  | 'hostLimit'
  | 'quota'

export interface RemoteRelayState {
  enabled: boolean
  status: RemoteRelayStatus
  /** 自建中转的地址（`https://…`）；空 = 官方中转 */
  customUrl: string
  hasSecret: boolean
  /** 在线时给：手机打开的链接前半段，后面接 `&code=<配对码>` */
  linkBase?: string
  /** 中转给的档位：注册账号免费，订阅了 Box Plan 是 plan */
  tier?: RemoteTier
  /** 本月经中转用了多少流量、上限多少（字节） */
  used?: number
  limit?: number
  /** 免费档升级去哪 */
  upgradeUrl?: string
  /**
   * 官方中转用的 Box Plan 账号：连没连、有没有订阅、去哪买。按本机配置和缓存的清单，不发请求。
   * 订阅状态只在中转拒收时才读，没有缓存的清单时不给
   */
  account?: { connected: boolean; subscribed?: boolean; manageUrl?: string }
}

export type RemoteTier = 'free' | 'plan'

export interface RemoteAccessState {
  /** 局域网直连 */
  enabled: boolean
  running: boolean
  port: number
  /** 本机的局域网地址，设置页拼配对链接用 */
  addresses: string[]
  /** 启动失败的原因：`EADDRINUSE` / `EACCES` 或原始报错 */
  error?: string
  devices: RemoteDevice[]
  pairings: RemotePairing[]
  relay: RemoteRelayState
}

/** 对话的审批档位，和桌面输入框那个下拉同一组 */
export type RemoteApprovalMode = 'read-only' | 'ask' | 'auto-edit' | 'yolo'
export const REMOTE_APPROVAL_MODES: readonly RemoteApprovalMode[] = [
  'read-only',
  'ask',
  'auto-edit',
  'yolo'
]

export interface RemoteModelRef {
  providerId: string
  modelId: string
}

export interface RemoteProjectRef {
  name: string
  path?: string
}

/** 新对话、改设置时手机能带的几项。没带的保持原样 */
export interface RemoteChatSettingsPatch {
  model?: RemoteModelRef
  approvalMode?: RemoteApprovalMode
  thinkingLevel?: string
}

/** 不是盒子助手在跑时，是谁在跑。没有这一项就是盒子助手 */
export type RemoteHarness = 'codex'

/** `GET /rc/options`：手机上几个选择面板的选项 */
export interface RemoteOptions {
  models: Array<
    RemoteModelRef & {
      providerName: string
      name: string
      badge?: string
      harness?: RemoteHarness
    }
  >
  defaultModel: RemoteModelRef | null
  approvalModes: readonly RemoteApprovalMode[]
  defaultApprovalMode: RemoteApprovalMode
  projects: Array<RemoteProjectRef & { connected: boolean }>
  /** 开着的技能。手机上插 `$名字` 进消息，和桌面输入框一样；`label` 是按桌面语言给的显示名，没有就显示 `name` */
  skills?: Array<{ name: string; label?: string; description: string }>
}

/** `GET /rc/chats/:id/settings`：这条对话此刻生效的设置 */
export interface RemoteChatSettings {
  model: RemoteModelRef | null
  /**
   * 已有的对话只能换成同一个 `harness` 的模型：历史不在另一边。
   * `codex` 的对话不能重新生成、编辑重发和压缩。
   */
  harness?: RemoteHarness
  approvalMode: RemoteApprovalMode
  /** 思考档位是全局的（桌面上也是），`thinkingLevels` 是当前模型支持的几档，含 `auto` */
  thinkingLevel: string
  thinkingLevels: string[]
  project: RemoteProjectRef | null
  /** 上一轮报上来的上下文用量；还没跑过就是 null */
  contextUsage?: { tokens: number; contextWindow: number } | null
}

/** 手机传上来、已落到本机的一个文件 */
export interface RemoteAttachment {
  path: string
  name: string
  mime: string
  size: number
}

/** 手机端要渲染层代办的操作。`chatId` 是对话 id（ChatSession.id），不是内核 session id */
export type RemoteCommand =
  /** 新开一条对话并发出第一句。`chatId` 由主进程生成 */
  | {
      type: 'new'
      chatId: string
      text: string
      settings?: RemoteChatSettingsPatch
      project?: RemoteProjectRef
      attachments?: RemoteAttachment[]
    }
  | { type: 'options' }
  | { type: 'getSettings'; chatId: string }
  | { type: 'setSettings'; chatId: string; settings: RemoteChatSettingsPatch }
  | { type: 'rename'; chatId: string; title: string }
  | { type: 'pin'; chatId: string; pinned: boolean }
  | { type: 'archive'; chatId: string; archived: boolean }
  | { type: 'delete'; chatId: string }
  | { type: 'compact'; chatId: string }
  | { type: 'regenerate'; chatId: string; messageId: string }
  | { type: 'edit'; chatId: string; messageId: string; text: string }
  | { type: 'send'; chatId: string; text: string; attachments?: RemoteAttachment[] }
  | { type: 'stop'; chatId: string }
  | {
      type: 'approval'
      chatId: string
      toolCallId: string
      verdict: 'approve' | 'always' | 'reject'
    }
  | {
      type: 'question'
      chatId: string
      toolCallId: string
      /** `hold`：手机上有人开始答了，撤掉自动作答的倒计时 */
      action: 'accept' | 'decline' | 'cancel' | 'hold'
      answers?: string[]
    }

export type RemoteCommandMessage = RemoteCommand & { id: string }

export interface RemoteCommandResult {
  ok: boolean
  error?: string
  /** 查询类命令（options、getSettings）的结果 */
  data?: unknown
}

/** Rebox 的项目页，面板上「获取 Rebox」打开它 */
export const REBOX_APP_URL = 'https://github.com/ueboxai/box-remote-app'

function ipv4(address: string): number[] | null {
  const parts = address.split('.').map(Number)
  return parts.length === 4 && parts.every((n) => Number.isInteger(n) && n >= 0 && n <= 255)
    ? parts
    : null
}

/**
 * 局域网地址按「手机最可能连得到」排序，去掉肯定连不到的：链路本地 169.254/16、
 * 代理软件的 TUN 网段 198.18/15。家用和办公网常见的 192.168 在前，其次 10、172.16~31。
 */
/**
 * 虚拟网卡（VMware、VirtualBox、Hyper-V / WSL、Docker）只通本机里的虚拟机，手机连不上。
 * 带进配对链接只会把二维码撑密，手机扫不出来。
 */
const VIRTUAL_ADAPTER = /vmware|virtualbox|vbox|vethernet|hyper-v|wsl|docker|loopback/i

export function isVirtualAdapter(name: string): boolean {
  return VIRTUAL_ADAPTER.test(name)
}

/** 配对链接里最多带几个局域网地址：排在前面的家用网段基本就是那一个 */
export const MAX_LINK_ADDRESSES = 3

export function rankLanAddresses(addresses: string[]): string[] {
  const score = (parts: number[]): number => {
    const [a, b] = parts
    if (a === 192 && b === 168) return 0
    if (a === 10) return 1
    if (a === 172 && b >= 16 && b <= 31) return 2
    return 3
  }
  return addresses
    .map((address) => ({ address, parts: ipv4(address) }))
    .filter(({ parts }) => {
      if (!parts) return false
      const [a, b] = parts
      return a !== 127 && !(a === 169 && b === 254) && !(a === 198 && (b === 18 || b === 19))
    })
    .sort((x, y) => score(x.parts!) - score(y.parts!))
    .map(({ address }) => address)
}

/**
 * 拼配对链接（Rebox 协议第 2 节）。一条链接同时带局域网和中转：
 * - 中转在线：`<中转链接>#k=…&code=…&lan=地址:端口,…`
 * - 只有局域网：`http://第一个地址:端口/?code=…&lan=其余地址:端口,…`
 *
 * 手机先并行试所有局域网地址，都不通再走中转。两条路都没有时回 null。
 */
export function buildPairingLink(state: RemoteAccessState, code: string): string | null {
  const lan =
    state.running && state.enabled
      ? state.addresses.slice(0, MAX_LINK_ADDRESSES).map((a) => `${a}:${state.port}`)
      : []
  if (state.relay.linkBase) {
    return `${state.relay.linkBase}&code=${code}${lan.length ? `&lan=${lan.join(',')}` : ''}`
  }
  if (lan.length === 0) return null
  const [first, ...rest] = lan
  return `http://${first}/?code=${code}${rest.length ? `&lan=${rest.join(',')}` : ''}`
}
