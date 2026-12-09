/**
 * 方舟下线的型号 → 接替它的型号。
 *
 * 和 migrateImageApi 同一个原因：models.json 里的模型清单是添加 Provider 那一刻从目录拷的
 * 快照，目录换了型号，磁盘上那份不跟着变。下线之后，还选着旧型号的用户每次生图都是一句
 * 「模型不存在」，界面上没有线索告诉他该去换。
 *
 * 只改方舟官方地址下的：中转站的模型名由中转站自己映射，我们不替它猜。
 */
const RETIRED_ARK_MODELS: ReadonlyMap<string, string> = new Map([
  // 5.0 lite 方舟已标即将下线；同一代里接替它的是 pro
  ['doubao-seedream-5-0-260128', 'doubao-seedream-5-0-pro-260628']
])

export function migrateRetiredModel(modelId: string, baseUrl: string): string {
  const target = RETIRED_ARK_MODELS.get(modelId)
  return target && isArkHost(baseUrl) ? target : modelId
}

/** 按主机名认方舟官方地址。只看整串会把路径里带 volces.com 的中转站也算进来 */
function isArkHost(baseUrl: string): boolean {
  try {
    return /(^|\.)(volces|volcengine)\.com$/i.test(new URL(baseUrl).hostname)
  } catch {
    return false
  }
}
