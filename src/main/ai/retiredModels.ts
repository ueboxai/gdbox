/**
 * 官方下线的型号 → 接替它的型号。
 *
 * 和 migrateImageApi 同一个原因：models.json 里的模型清单是添加 Provider 那一刻从目录拷的
 * 快照，目录换了型号，磁盘上那份不跟着变。下线之后，还选着旧型号的用户每次调用都是一句
 * 「模型不存在」，界面上没有线索告诉他该去换。
 *
 * 只改官方地址下的：中转站的模型名由中转站自己映射，我们不替它猜。
 */
const RETIRED_ARK_MODELS: ReadonlyMap<string, string> = new Map([
  // 5.0 lite 方舟已标即将下线；同一代里接替它的是 pro
  ['doubao-seedream-5-0-260128', 'doubao-seedream-5-0-pro-260628']
])

/**
 * 只收 OpenCode Go（包月）的。Zen 按量计费，免费型号换成收费的等于替用户花钱。
 * beam-free 不收：剩下的 beam-contributor 会拿对话去训练，得用户自己选。
 */
const RETIRED_OPENCODE_GO_MODELS: ReadonlyMap<string, string> = new Map([
  // 官方 410 报错原文：Use step-5 instead
  ['hungerg-free', 'step-5'],
  // 下面两个是同款的正式版
  ['step-5-preview', 'step-5'],
  ['hy4-flash-free', 'hy4-flash']
])

export function migrateRetiredModel(modelId: string, baseUrl: string): string {
  const table = isArkHost(baseUrl)
    ? RETIRED_ARK_MODELS
    : isOpenCodeGo(baseUrl)
      ? RETIRED_OPENCODE_GO_MODELS
      : undefined
  return table?.get(modelId) ?? modelId
}

/** Go 和 Zen 同一个主机，靠路径分：/zen/go/v1 与 /zen/v1 */
function isOpenCodeGo(baseUrl: string): boolean {
  try {
    const url = new URL(baseUrl)
    return url.hostname === 'opencode.ai' && /^\/zen\/go(\/|$)/.test(url.pathname)
  } catch {
    return false
  }
}

/** 按主机名认方舟官方地址。只看整串会把路径里带 volces.com 的中转站也算进来 */
function isArkHost(baseUrl: string): boolean {
  try {
    return /(^|\.)(volces|volcengine)\.com$/i.test(new URL(baseUrl).hostname)
  } catch {
    return false
  }
}
