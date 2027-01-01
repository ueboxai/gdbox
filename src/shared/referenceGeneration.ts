import type { ReferenceCandidate, ReferenceKind, ReferencePick } from './referenceBoard'
import { referenceMedia } from './referencePlayback'

export interface GenerationModel {
  kind: ReferenceKind
  providerId: string
  modelId: string
  label: string
  preferred: boolean
  ratios: readonly string[]
  maxImages: number
  maxVideos: number
  frames: 0 | 1 | 2
  minSeconds?: number
  maxSeconds?: number
}
export type GenerationInput = Pick<ReferencePick, 'id' | 'start' | 'end' | 'region'>
export type FrameMode = 'reference' | 'first' | 'pair'
export interface GenerationTask {
  id: string
  boardId: string
  sessionId?: string
  kind: ReferenceKind
  providerId: string
  modelId: string
  prompt: string
  refs: GenerationInput[]
  mode: FrameMode
  ratio?: string
  duration?: number
}
export type GenerationRequest =
  | { action: 'generationModels' }
  | { action: 'generate'; task: GenerationTask }
  | { action: 'stopGeneration' | 'resumeGeneration'; id: string }
export interface GenerationProgress {
  id: string
  note: string
}
export interface GenerationResult {
  models?: GenerationModel[]
  issue?: string
  reason?: string
  resumable?: boolean
}
export function referenceInputIssue(
  item: ReferenceCandidate,
  kind: ReferenceKind
): string | undefined {
  if (item.kind === 'image')
    return item.origin === 'web' && !item.preview ? 'missingPreview' : undefined
  if (item.origin === 'web') {
    if (
      referenceMedia(item)?.kind !== 'direct' ||
      kind === 'image' ||
      item.start != null ||
      item.end != null
    )
      return 'webClip'
  }
  return undefined
}
export function generationIssue(
  model: GenerationModel,
  refs: ReferenceCandidate[],
  mode: FrameMode
): string | undefined {
  for (const item of refs) {
    const issue = referenceInputIssue(item, model.kind)
    if (issue) return issue
    if (item.end != null && item.end <= (item.start ?? 0)) return 'invalidClip'
  }
  const videos = model.kind === 'video' ? refs.filter((i) => i.kind === 'video').length : 0
  if (mode !== 'reference') {
    const required = mode === 'first' ? 1 : 2
    if (model.frames < required || videos || refs.length !== required) return 'frameCount'
  } else if (refs.length - videos > model.maxImages) return 'imageCount'
  if (videos > model.maxVideos) return 'videoCount'
  return undefined
}
