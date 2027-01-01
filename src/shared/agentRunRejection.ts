/**
 * 主进程按码拒绝一次 Agent 请求时回的 `code`。渲染层拿它去语言包查文案，
 * `error` 原文只留给日志 —— 原文里带 `session <uuid>` 这类诊断信息，码对不上时
 * 渲染层会退回显示它。主进程回码处和渲染层的文案表都按这里的类型约束，
 * 两边写法不一致时类型检查报错。对应表在
 * `src/renderer/src/views/Assistant/composables/agentControlHandlers.ts`。
 */

/**
 * `agent-v3:execute` / `agent-v3:continue`：
 * - `SESSION_BUSY` 这条对话还有一轮在跑
 * - `MODEL_NOT_CONFIGURED` 没有可用的对话模型，界面据此挂「打开模型设置」
 * - `PROMPT_TOO_LARGE` 这条消息当前模型一次装不下，没有发出去也没有落进对话
 * - `CODEX_NOT_INSTALLED` 这条对话用 Codex 跑，而本机没有能用的 Codex
 * - `CODEX_COMMAND_UNSUPPORTED` 用 Codex 跑的对话里发了 `/goal`、`/team`、`/pm`
 */
export type AgentStartRejectionCode =
  | 'SESSION_BUSY'
  | 'MODEL_NOT_CONFIGURED'
  | 'PROMPT_TOO_LARGE'
  | 'CODEX_NOT_INSTALLED'
  | 'CODEX_COMMAND_UNSUPPORTED'

/**
 * `agent-v3:steer`：这一轮已经结束 / 插话抓的工程和正在跑的这一轮对不上 /
 * 这条插话当前模型一次装不下
 */
export type SteerRejectionCode = 'NOT_RUNNING' | 'PROJECT_MISMATCH' | 'PROMPT_TOO_LARGE'

/**
 * `agent-v3:steer` 按码被拒时随码带回的参数（目前只有 PROJECT_MISMATCH 用）。
 * 工程名是原值、可能为空串 —— 「另一个工程」的措辞归渲染层。
 * `runProject` 空串 = 这一轮没连着工程，渲染层据此换「未连接工程」那句。
 */
export interface SteerRejectionErrorParams {
  snapshotProject: string
  runProject: string
}
