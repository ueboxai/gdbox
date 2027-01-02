import { execFile } from 'node:child_process'
import { mkdtemp, readFile, realpath, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, extname, join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { randomUUID } from 'node:crypto'
import type { WebContents } from 'electron'
import { z } from 'zod'
import type {
  ReferenceCandidate,
  ReferenceWorkspace,
  WorkspaceResult
} from '../../shared/referenceBoard'
import {
  generationIssue,
  type GenerationModel,
  type GenerationTask
} from '../../shared/referenceGeneration'
import { referenceMedia } from '../../shared/referencePlayback'
import { relayImageSpec } from '../../shared/relayImageModels'
import { relayImageExtensions, relayVideoSpec } from '../ai/relayVideoModels'
import { readSettings } from '../ai/store'
import { listImageModels, pickImageModel } from '../agent-v3/tools/aigc/imageModels'
import { listVideoModels, pickVideoModel } from '../agent-v3/tools/aigc/videoModels'
import { assertPathAllowed } from '../agent-v3/tools/builtin/pathBoundary'
import { pendingReferenceBoard } from '../services/referenceSession'
import { isPlainFile } from '../utils/mediaPath'
import { getSharp } from '../utils/sharpLoader'
import { findFFmpeg } from '../services/ffmpegPath'

const label = z.string().trim().min(1).max(512)
const seconds = z.number().finite().min(0).max(604800)
const percent = z.number().finite().min(0).max(100)
const id = z.string().uuid()
const request = z.discriminatedUnion('action', [
  z.object({ action: z.literal('generationModels') }),
  z.object({ action: z.literal('stopGeneration'), id }),
  z.object({ action: z.literal('resumeGeneration'), id }),
  z.object({
    action: z.literal('generate'),
    task: z
      .object({
        id,
        boardId: label,
        sessionId: label.optional(),
        providerId: label,
        modelId: label,
        kind: z.enum(['image', 'video']),
        mode: z.enum(['reference', 'first', 'pair']),
        ratio: label.optional(),
        duration: z.number().int().min(1).max(60).optional(),
        prompt: z.string().trim().min(1).max(4000),
        refs: z
          .array(
            z
              .object({
                id: label,
                start: seconds.optional(),
                end: seconds.optional(),
                region: z
                  .object({ x: percent, y: percent, width: percent, height: percent })
                  .optional()
              })
              .strict()
          )
          .max(32)
      })
      .strict()
  })
])

const commonRatios = ['16:9', '9:16', '1:1', '4:3', '3:4']
async function listModels(): Promise<GenerationModel[]> {
  const settings = await readSettings()
  const images = listImageModels(settings)
  const videos = listVideoModels(settings)
  const models: GenerationModel[] = []
  for (const kind of ['image', 'video'] as const) {
    const binding = settings.roles[kind]
    for (const { providerId, modelId, label } of kind === 'image' ? images : videos) {
      const provider = settings.providers.find((p) => p.id === providerId)
      const model = provider?.models.find((m) => m.id === modelId)
      if (!model || !provider) continue
      // Check the exact provider-qualified selector used by the existing tool as well.
      const requested = providerId + ':' + modelId
      const hit =
        kind === 'image'
          ? pickImageModel(images, requested, settings.roles.image)
          : pickVideoModel(videos, requested, settings.roles.video?.providerId)
      if (hit?.providerId !== providerId || hit.modelId !== modelId) continue
      const base = {
        kind,
        providerId,
        modelId,
        label,
        preferred: binding?.providerId === providerId && binding.modelId === modelId
      }
      if (kind === 'image') {
        const spec = model.imageApi === 'relay-images' ? relayImageSpec(modelId) : undefined
        const single =
          model.imageApi === 'minimax-images' || model.imageApi === 'siliconflow-images'
        if (model.imageApi === 'relay-images' && !spec) continue
        models.push({
          ...base,
          ratios: spec?.ratios ?? model.imageAspectRatios ?? commonRatios,
          maxImages: spec?.maxReferences ?? (single ? 1 : 32),
          frames: 0,
          maxVideos: 0
        })
      } else {
        const api = provider.videoApi
        if (!api) continue
        const spec = api === 'relay-video' ? relayVideoSpec(modelId) : undefined
        if (api === 'relay-video' && !spec) continue
        const kling = api === 'kling-video'
        models.push({
          ...base,
          ratios: spec ? (spec.ratios ?? []) : kling ? ['16:9', '9:16', '1:1'] : commonRatios,
          maxImages: spec ? (spec.refs ?? 0) : kling ? 0 : 32,
          frames: spec ? (!spec.frames ? 0 : spec.frames === 'first' ? 1 : 2) : 2,
          maxVideos: spec ? (spec.videos ?? 0) : kling || api === 'minimax-video' ? 0 : 10,
          minSeconds: spec?.min ?? (kling ? 3 : 1),
          maxSeconds: spec?.max ?? (kling ? 45 : 60)
        })
      }
    }
  }
  return models
}

class InputError extends Error {}
async function localFile(path: string): Promise<string> {
  if (!(await isPlainFile(path)) || assertPathAllowed(path)) throw new InputError('missingFile')
  const real = await realpath(path).catch(() => undefined)
  if (!real || assertPathAllowed(real)) throw new InputError('missingFile')
  return resolve(path)
}

/** 本机文件按用户设的「文件访问范围」核对。用户在这次对话里附上的图不受限 */
async function checkScope(path: string, sessionId?: string): Promise<void> {
  const { assertInAccessScope } = await import('../agent-v3/tools/builtin/accessScope')
  if (!(await assertInAccessScope(path))) return
  const { isSessionAttachment } = await import('../agent-v3/core/promptAttachments')
  if (!(await isSessionAttachment(sessionId, path))) throw new InputError('scope')
}

async function prepare(
  entry: ReferenceCandidate,
  task: GenerationTask,
  index: number,
  dir: string,
  /** 模型直接收的图片格式，别的先转成 PNG */
  formats: string[],
  signal: AbortSignal
): Promise<{ kind: 'image' | 'video'; path: string }> {
  const { region, start, end } = task.refs[index]
  if (entry.kind === 'image') {
    const path = await localFile(entry.origin === 'web' ? (entry.preview ?? '') : entry.source)
    // 网图存在参考板自己的目录里，不用查
    if (task.kind === 'video' && entry.origin !== 'web') await checkScope(path, task.sessionId)
    const sharp = await getSharp()
    // 直接给路径的话，sharp 会一直占着 WebP 原文件，用户删不掉
    const input = sharp(await readFile(path), { limitInputPixels: 80_000_000 })
    const info = await input.metadata().catch(() => undefined)
    if (
      !info?.width ||
      !info.height ||
      !['jpeg', 'png', 'webp', 'gif', 'heif', 'bmp'].includes(info.format)
    )
      throw new InputError('missingFile')
    if (
      !region &&
      formats.includes('.' + info.format) &&
      formats.includes(extname(path).toLowerCase())
    )
      return { kind: 'image', path }
    const target = join(dir, index + '.png')
    const pipeline = input.rotate()
    if (region) {
      if (
        !region.width ||
        !region.height ||
        region.x + region.width > 100 ||
        region.y + region.height > 100
      )
        throw new InputError('invalidCrop')
      const rotate = (info.orientation ?? 0) >= 5
      const width = rotate ? info.height : info.width
      const height = rotate ? info.width : info.height
      pipeline.extract({
        left: Math.floor((width * region.x) / 100),
        top: Math.floor((height * region.y) / 100),
        width: Math.max(1, Math.floor((width * region.width) / 100)),
        height: Math.max(1, Math.floor((height * region.height) / 100))
      })
    }
    await pipeline.png().toFile(target)
    return { kind: 'image', path: target }
  }
  if (entry.origin === 'web') {
    const media = referenceMedia(entry)
    if (media?.kind !== 'direct' || task.kind !== 'video' || start != null || end != null)
      throw new InputError('webClip')
    return { kind: 'video', path: media.url }
  }
  const file = await localFile(entry.source)
  await checkScope(file, task.sessionId)
  const frame = task.kind === 'image'
  if (!frame && start == null && end == null && /\.(mp4|mov)$/i.test(file))
    return { kind: 'video', path: file }
  const ffmpeg = await findFFmpeg()
  if (!ffmpeg) throw new InputError('ffmpeg')
  const target = join(dir, index + (frame ? '.png' : '.mp4'))
  const args = [
    '-nostdin',
    '-loglevel',
    'error',
    '-protocol_whitelist',
    'file',
    '-format_whitelist',
    'mov,matroska,webm,ogg',
    '-ss',
    String(start ?? 0),
    '-i',
    file,
    '-map',
    '0:v:0',
    '-map_metadata',
    '-1',
    '-an',
    ...(frame
      ? ['-frames:v', '1']
      : [
          '-c:v',
          'libx264',
          '-pix_fmt',
          'yuv420p',
          '-vf',
          'scale=trunc(iw/2)*2:trunc(ih/2)*2',
          '-preset',
          'fast',
          ...(end != null ? ['-t', String(end - (start ?? 0))] : [])
        ]),
    target
  ]
  try {
    await promisify(execFile)(ffmpeg, args, { signal, windowsHide: true, timeout: 120000 })
    if (!(await stat(target)).size) throw new Error()
  } catch {
    throw new InputError('invalidClip')
  }
  return { kind: task.kind, path: target }
}

type Sender = Pick<WebContents, 'id' | 'send' | 'isDestroyed'>
type Retry = { task: GenerationTask; token: string }
const recoveries = new Map<string, Retry>()
const running = new Map<string, { key: string; controller: AbortController }>()
/** 提交后查不到、等太久：任务多半还在跑，稍后能取 */
const WAITING = [
  'VideoInterruptedError',
  'VideoTimeoutError',
  'PlanTaskInterruptedError',
  'PlanTaskTimeoutError'
]
/** 任务已经有了结论，再取也没有结果 */
function settled(error: unknown): boolean {
  if (!(error instanceof Error)) return false
  return (
    ['VideoJobFailedError', 'PlanTaskFailedError'].includes(error.name) ||
    (error.name === 'PlanTaskCancelledError' && (error as { settled?: boolean }).settled === true)
  )
}
/** 工具的报错是写给模型的，界面上只用它的种类和最初的原因 */
function explain(error: unknown): { issue: string; reason?: string } {
  if (error instanceof InputError) return { issue: error.message }
  const origin = error instanceof Error && error.cause instanceof Error ? error.cause : error
  if (!(origin instanceof Error)) return { issue: 'failed' }
  if (WAITING.includes(origin.name)) return { issue: 'waiting' }
  if (origin.name === 'ReferenceImageError') return { issue: 'missingFile' }
  const { issue = 'failed' } = origin as { issue?: string }
  return ['failed', 'rejected'].includes(issue)
    ? { issue, reason: readable(origin.message) }
    : { issue }
}
const readable = (value: string): string =>
  value
    .replace(/https?:\/\/\S+/gi, '[URL]')
    .replace(/(?:Bearer\s+|sk-)[\w.-]+/gi, '***')
    .slice(0, 600)

export async function handleGeneration(
  sender: Sender,
  raw: unknown,
  load: () => Promise<ReferenceWorkspace | undefined>
): Promise<WorkspaceResult> {
  const data = request.parse(raw)
  if (data.action === 'generationModels') return { models: await listModels() }
  const jobKey = sender.id + ':' + (data.action === 'generate' ? data.task.id : data.id)
  if (data.action === 'stopGeneration') {
    running.get(jobKey)?.controller.abort()
    return {}
  }
  const resume = data.action === 'resumeGeneration' ? recoveries.get(jobKey) : undefined
  const task = data.action === 'generate' ? data.task : resume?.task
  if (!task) return { issue: 'expired' }
  const key = JSON.stringify([task.sessionId, task.boardId])
  if (running.has(jobKey) || [...running.values()].some((job) => job.key === key))
    return { issue: 'busy', resumable: recoveries.has(jobKey) }
  const controller = new AbortController()
  const signal = controller.signal
  running.set(jobKey, { key, controller })
  let dir: string | undefined
  const onProgress = (status: string): void => {
    const note = /\d+(?:\.\d+)?%/.exec(status)?.[0]
    if (note && !sender.isDestroyed() && !signal.aborted)
      sender.send('agent-v3:reference-progress', { id: task.id, note })
  }
  try {
    const pending = task.sessionId ? pendingReferenceBoard(task.sessionId, task.boardId) : undefined
    const board = task.sessionId
      ? pending?.board
      : (await load())?.boards.find((b) => b.id === task.boardId)
    if (!board) return { issue: 'expired' }
    const limit = pending ? 16 : 300
    if (board.items.length >= limit) return { issue: 'full', resumable: recoveries.has(jobKey) }
    const selector = task.providerId + ':' + task.modelId
    let paths: string[] = []
    let modelLabel = selector
    let partial = false
    let videoParams: Record<string, unknown> | undefined
    const checked = new Set<string>()
    if (!resume) {
      const model = (await listModels()).find(
        (m) =>
          m.kind === task.kind && m.providerId === task.providerId && m.modelId === task.modelId
      )
      if (
        !model ||
        (task.ratio && !model.ratios.includes(task.ratio)) ||
        (task.duration != null &&
          (task.kind !== 'video' ||
            task.duration < (model.minSeconds ?? 1) ||
            task.duration > (model.maxSeconds ?? 60)))
      )
        return { issue: 'settings' }
      modelLabel = model.label
      const refs = task.refs.map((ref) => {
        const found = board.items.find((i) => i.id === ref.id)
        if (!found) throw new InputError('missingFile')
        return { ...found, start: ref.start, end: ref.end }
      })
      const problem = generationIssue(model, refs, task.mode)
      if (problem) return { issue: problem }
      if (refs.length > 0) dir = await mkdtemp(join(tmpdir(), 'gdbox-refs-'))
      const provider = (await readSettings()).providers.find((p) => p.id === task.providerId)
      const formats = relayImageExtensions(
        provider?.videoApi === 'relay-video' ? task.modelId : undefined
      )
      const inputs: Awaited<ReturnType<typeof prepare>>[] = []
      for (const [index, entry] of refs.entries()) {
        signal.throwIfAborted()
        const input = await prepare(entry, task, index, dir!, formats, signal)
        checked.add(input.path)
        inputs.push(input)
      }
      signal.throwIfAborted()
      const images = inputs.filter((i) => i.kind === 'image').map((i) => i.path)
      if (task.kind === 'image') {
        const { createGenerateImageTool } = await import('../agent-v3/tools/aigc/generateImage')
        const result = await createGenerateImageTool().execute(
          task.id,
          {
            prompt: task.prompt,
            model: selector,
            reference_images: images,
            count: 1,
            aspect_ratio: task.ratio
          },
          signal
        )
        paths = result.details.image_paths
        partial = !!result.details.save_error || result.details.count > paths.length
      } else {
        videoParams = {
          model: selector,
          prompt: task.prompt,
          ratio: task.ratio,
          duration: task.duration,
          reference_images: images.map((path, i) => ({
            path,
            role: task.mode === 'reference' ? 'reference' : i === 0 ? 'first_frame' : 'last_frame'
          })),
          reference_videos: inputs.filter((i) => i.kind === 'video').map((i) => i.path)
        }
      }
    }
    if (task.kind === 'video') {
      const { createGenerateVideoTool } = await import('../agent-v3/tools/aigc/generateVideo')
      const result = await createGenerateVideoTool({
        onSubmitted: (token) => {
          recoveries.set(jobKey, { task, token })
          if (recoveries.size > 100) recoveries.delete(recoveries.keys().next().value!)
        },
        onProgress,
        checked
      }).execute(task.id, resume ? { resume_job_id: resume.token } : videoParams, signal)
      if (result.details.video_path) paths = [result.details.video_path]
      else recoveries.set(jobKey, { task, token: result.details.job_id })
    }
    const items: ReferenceCandidate[] = []
    for (const path of paths) {
      const info = await stat(path).catch(() => undefined)
      if (!info?.isFile() || !info.size) {
        partial = true
        continue
      }
      const generated = {
        origin: 'aigc' as const,
        kind: task.kind,
        model: modelLabel,
        source: path,
        title: basename(path),
        prompt: task.prompt
      }
      if (pending) {
        if (pendingReferenceBoard(task.sessionId!, task.boardId) !== pending)
          return { issue: 'expired' }
        if (board.items.length >= limit) {
          partial = true
          break
        }
        const registered = pending.register(generated)
        if (!board.items.some((i) => i.id === registered.id)) board.items.push(registered)
        items.push(registered)
      } else items.push({ ...generated, id: randomUUID() })
    }
    if (!items.length) return { issue: 'unsaved', resumable: recoveries.has(jobKey) }
    recoveries.delete(jobKey)
    return { items, issue: partial ? 'partial' : undefined }
  } catch (err) {
    if (settled(err instanceof Error ? err.cause : undefined)) recoveries.delete(jobKey)
    return {
      ...(signal.aborted ? { issue: 'stopped' } : explain(err)),
      resumable: recoveries.has(jobKey)
    }
  } finally {
    running.delete(jobKey)
    if (dir) await rm(dir, { recursive: true, force: true }).catch(() => undefined)
  }
}
