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
}

export interface ReferenceBoard {
  title: string
  items: ReferenceCandidate[]
  retained?: ReferencePick[]
  /** Restored from the approved version, editable before the next confirmation. */
  note?: string
  unavailable?: number
}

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

export type WorkspaceRequest =
  | GenerationRequest
  | { action: 'load' }
  | { action: 'save'; workspace: ReferenceWorkspace }
  | { action: 'import'; paths: string[] }
  | { action: 'search'; query: string; kind: ReferenceKind }
  | { action: 'collect'; items: ReferenceCandidate[] }

export interface WorkspaceResult extends GenerationResult {
  workspace?: ReferenceWorkspace
  items?: ReferenceCandidate[]
  saved?: number
  skipped?: number
  links?: number
}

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
