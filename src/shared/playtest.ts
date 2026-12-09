/**
 * 发布试玩：主进程和界面共用的形状。服务端协议见 apps/playtest-host/README.md。
 */

export type PlaytestStatus = 'live' | 'empty' | 'suspended' | 'taken_down'

export interface PlaytestVersion {
  id: string
  published_at: number
  bytes: number
  live: boolean
}

export interface PlaytestGame {
  id: string
  project_key: string
  title: string
  url: string
  status: PlaytestStatus
  live_version: string | null
  published_at: number | null
  delete_after: number | null
  takedown_reason: string | null
  versions: PlaytestVersion[]
}

export interface PlaytestOverview {
  tier: 'free' | 'paid'
  paid_until: number | null
  limits: { games: number; bytes: number }
  games: PlaytestGame[]
}

/** 打开发布弹窗时要的：连没连 Box Plan、额度、这个项目已有的试玩 */
export type PlaytestProjectState =
  | { connected: false }
  | {
      connected: true
      tier: 'free' | 'paid'
      limits: { games: number; bytes: number }
      /** 没停的试玩个数，含这个项目的 */
      activeGames: number
      game: PlaytestGame | null
    }

export type PlaytestStage = 'template' | 'export' | 'check' | 'upload' | 'publish'

export interface PlaytestProgress {
  projectPath: string
  stage: PlaytestStage
  /** 下载模板、上传时有：已完成 / 总字节 */
  done?: number
  total?: number
}

/**
 * 失败的原因。`code` 给界面挑文案；`detail` 带上额度、Godot 报错这些要原样给人看的东西。
 * 不认识的 code（服务端以后加的）界面按「发布失败」加原文显示。
 */
export interface PlaytestFailure {
  code:
    | 'not_connected'
    | 'unauthorized'
    | 'unreachable'
    | 'no_godot'
    | 'godot_too_old'
    | 'csharp'
    | 'gdextension'
    | 'template_unavailable'
    | 'export_failed'
    | 'check_failed'
    | 'games_limit'
    | 'too_large'
    | 'suspended'
    | 'taken_down'
    | 'busy'
    | 'cancelled'
    | string
  detail?: {
    limit?: number
    bytes?: number
    lines?: string[]
    reason?: string
    delete_after?: number
    message?: string
  }
}

export type PlaytestResult<T> = { ok: true; data: T } | { ok: false; error: PlaytestFailure }
