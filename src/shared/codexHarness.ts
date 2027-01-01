/**
 * 用本机安装的 Codex 跑一条对话。
 *
 * 模型选择里多出来的那一组来自 Codex 自己报的清单，不在「模型」设置里，
 * 所以来源 id 是固定的，不对应任何一条服务商记录。名字带 CLI 是为了和设置里
 * 那个「Codex」来源（用 ChatGPT 订阅跑盒子自己的助手）分开。
 */
export const CODEX_HARNESS_PROVIDER_ID = 'codex-cli'
export const CODEX_HARNESS_NAME = 'Codex CLI'

export interface CodexHarnessModel {
  id: string
  name: string
  description?: string
  /** 支持的思考档位，Codex 的原名 */
  efforts: string[]
  defaultEffort: string
}

export function isCodexHarness(model: { providerId: string } | null | undefined): boolean {
  return model?.providerId === CODEX_HARNESS_PROVIDER_ID
}
