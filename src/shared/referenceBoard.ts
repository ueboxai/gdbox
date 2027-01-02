import type { GenerationRequest, GenerationResult } from './referenceGeneration'

/** One board rides the existing per-session question channel. Only opaque IDs travel back. */
export type ReferenceKind = 'image' | 'video'
export type ReferenceOrigin = 'web' | 'local' | 'aigc'

export interface ReferenceCandidate {
  id: string
  title: string
  kind: ReferenceKind
  origin: ReferenceOrigin
  /** Original page (web) or validated absolute file (local). Never use a page as a video src. */
  source: string
  /** Verified public video file for direct playback. Page URLs stay in source. */
  videoUrl?: string
  preview?: string
  author?: string
  analysis?: 'video' | 'frames'
  model?: string
  prompt?: string
  direction?: string
  reason?: string
  start?: number
  end?: number
  /** Address of the picture inside the page. Several pictures can share one source page. */
  image?: string
  /** 判定模型觉得是 AI 生成的。没判过和觉得不是都不写 */
  suspectAi?: boolean
  /** Generated items: the references used and the words typed, to start the next version from. */
  from?: string[]
  ask?: string
}

/** Where an item sits on the canvas. Height follows from the ratio. */
export interface ReferencePlace {
  x: number
  y: number
  w: number
  ratio: number
}

export interface ReferenceBoard {
  title: string
  items: ReferenceCandidate[]
  retained?: ReferencePick[]
  /** Restored from the approved version, editable before the next confirmation. */
  note?: string
  unavailable?: number
  layout?: Record<string, ReferencePlace>
}
/** What the user changes on a board, as opposed to its items. */
export type ReferenceDraft = Pick<ReferenceBoard, 'retained' | 'note' | 'layout'>

/** Two entries are the same reference. Videos picked at different moments are not. */
export function referenceKey(item: Omit<ReferenceCandidate, 'id'>): string {
  if (item.origin !== 'web') return item.source
  return item.kind === 'image'
    ? (item.preview ?? item.source)
    : item.source + '#' + (item.start ?? '')
}

/** 个人参考板最多几块，超过就整份存不了盘 */
export const REFERENCE_BOARDS_MAX = 100
/** 对话里确认参考时补充要求的长度。输入框只让写 1000 字，「图1」后面会补编号，所以收得更宽 */
export const REFERENCE_NOTE_MAX = 8000

/** Browser pages beside the board use their own session, apart from any conversation. */
export const REFERENCE_BROWSER = 'reference-board'
/** Tells the page which of its pictures are already on the board. */
export interface ReferenceMark {
  key: string
  id: string
}
export type ReferenceClip =
  | { type: 'add'; item: ReferenceCandidate }
  | { type: 'remove'; id: string }
  | { type: 'drag'; active: boolean }

/** Files every board accepts. Anything else would make the whole workspace unsavable. */
export function referenceFileKind(file: string): ReferenceKind | undefined {
  if (/\.(jpe?g|png|bmp|webp|gif|avif)$/i.test(file)) return 'image'
  if (/\.(mp4|m4v|webm|mov|ogv|mkv)$/i.test(file)) return 'video'
  return undefined
}

/** Personal boards are separate from project-specific, immutable Agent decisions. */
export interface ReferenceWorkspace {
  current: string
  boards: (ReferenceBoard & { id: string })[]
}

/** What to look for more of: a picture, optionally only part of it or one quality of it. */
export type SimilarItem = ReferenceCandidate & Partial<Pick<ReferencePick, 'region' | 'uses'>>

/** 自动收集时分出来的一类 */
export interface GatherGroup {
  name: string
  /** 这一类的图长什么样，给看图的模型分类用 */
  look: string
}
export interface GatherQuery {
  group: number
  query: string
  /** 只在这个站里搜 */
  site?: string
}
export interface GatherMust {
  need: string
  /** 哪几个方向不用满足。特写里看不到整条街，不能按整条街来要求 */
  skip: number[]
}
export interface GatherPlan {
  must: GatherMust[]
  groups: GatherGroup[]
  queries: GatherQuery[]
}

export type WorkspaceRequest =
  | GenerationRequest
  | { action: 'load' }
  | { action: 'save'; workspace: ReferenceWorkspace }
  | { action: 'import'; paths: string[] }
  | { action: 'search'; query: string; kind: ReferenceKind }
  | { action: 'similar'; items: SimilarItem[] }
  /** 同一个 run 反复规划，就是在补还差 need 张的那几类 */
  | { action: 'gatherPlan'; run: string; goal: string; items: SimilarItem[]; need: number[] }
  | {
      action: 'gather'
      run: string
      query: GatherQuery
      need: number[]
      have: ReferenceCandidate[]
    }
  | { action: 'gatherStop'; run: string }
  | { action: 'paste'; data: Uint8Array }
  | { action: 'marks'; marks: ReferenceMark[] }
  | { action: 'drop' }
  | { action: 'collect'; items: ReferenceCandidate[] }

export interface WorkspaceResult extends GenerationResult {
  workspace?: ReferenceWorkspace
  items?: ReferenceCandidate[]
  saved?: number
  skipped?: number
  links?: number
  /** The words a similar search was made with. */
  query?: string
  plan?: GatherPlan
  /** 这次看过多少张新图 */
  seen?: number
  /** 没有能看图的模型，图没核对过 */
  unchecked?: boolean
}

/** How many results one search puts on the canvas. */
export const REFERENCE_RESULTS = 24

export const referenceActions = [
  'confirm',
  'similar',
  'replace',
  'generate_image',
  'generate_video',
  'stop'
] as const
export type ReferenceAction = (typeof referenceActions)[number]
export const referenceUses = [
  'layout',
  'palette',
  'light',
  'shape',
  'texture',
  'camera',
  'timing'
] as const
export type ReferenceUse = (typeof referenceUses)[number]

export interface ReferencePick {
  id: string
  exclude: boolean
  uses: ReferenceUse[]
  note: string
  start?: number
  end?: number
  /** Percentages relative to the displayed picture, after correcting orientation. */
  region?: { x: number; y: number; width: number; height: number }
}

export interface ReferenceDecision {
  action: ReferenceAction
  /** Only the main process resolves this ID into an actual AIGC input path. */
  firstFrameId?: string
  picks: ReferencePick[]
  note: string
}

export function firstFrameCandidate(
  items: ReferenceCandidate[],
  picks: ReferencePick[]
): ReferenceCandidate | undefined {
  const chosen = picks.filter((p) => !p.exclude)
  if (chosen.length !== 1 || chosen[0].region) return
  return items.find((i) => i.id === chosen[0].id && i.kind === 'image' && i.origin !== 'web')
}

export function referenceLink(item: ReferenceCandidate, start = item.start): string {
  if (item.origin !== 'web') return ''
  try {
    const url = new URL(item.source)
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) return ''
    if (item.kind === 'video' && start !== undefined) {
      if (/(^|\.)(youtube\.com|youtu\.be|bilibili\.com)$/.test(url.hostname)) {
        url.searchParams.set('t', String(Math.floor(start)))
      } else if (/(^|\.)vimeo\.com$/.test(url.hostname)) {
        url.hash = 't=' + Math.floor(start) + 's'
      } else if (/\.(mp4|webm|mov)$/i.test(url.pathname)) {
        url.hash = 't=' + start
      }
    }
    return url.href
  } catch {
    return ''
  }
}
