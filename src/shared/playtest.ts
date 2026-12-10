/**
 * 发布试玩：主进程和界面共用的形状。服务端协议见 apps/playtest-host/README.md。
 */

/** paused：作者下架（链接打不开、版本留着、仍占名额）；suspended：套餐到期被停；taken_down：被运营下架 */
export type PlaytestStatus = 'live' | 'empty' | 'paused' | 'suspended' | 'taken_down'

export interface PlaytestVersion {
  id: string
  published_at: number
  bytes: number
  /** 版本号，取项目设置 application/config/version；没设就是 null */
  label?: string | null
  /** 作者写的更新说明 */
  note?: string | null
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
  /** 游戏包被加载的次数（打开一次算一次）。旧服务端没有这一项 */
  plays?: { total: number; last_7_days: number }
  /** 当前版本是否已给大陆玩家加速（国内镜像）。没配镜像或旧服务端没有这一项 */
  mirror?: 'on' | 'off' | null
  versions: PlaytestVersion[]
}

export interface PlaytestOverview {
  tier: 'free' | 'paid'
  paid_until: number | null
  limits: { games: number; bytes: number }
  /** 《试玩发布规范》：当前版本、页面地址、这个账号同意了没有。旧服务端没有这一项 */
  rules?: PlaytestRules
  games: PlaytestGame[]
}

export interface PlaytestRules {
  version: string
  url: string
  accepted: boolean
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
      rules: PlaytestRules | null
      game: PlaytestGame | null
      /** 项目设置里的版本号，发布时当版本号用 */
      projectVersion: string | null
      /** 用来导出的 Godot 版本（`godot --version`）；没找到 Godot 为 null */
      godotVersion: string | null
    }

/** mirror：发布后传国内镜像，给大陆玩家加速；失败不影响发布 */
export type PlaytestStage = 'template' | 'export' | 'check' | 'upload' | 'publish' | 'mirror'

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
    | 'rate_limited'
    | 'rules_required'
    | 'cancelled'
    | string
  detail?: {
    limit?: number
    bytes?: number
    lines?: string[]
    reason?: string
    delete_after?: number
    message?: string
    retry_after?: number
    url?: string
    version?: string
  }
}

export type PlaytestResult<T> = { ok: true; data: T } | { ok: false; error: PlaytestFailure }
