import type { IpcMainInvokeEvent } from 'electron'
import { z } from 'zod'
import {
  isReferenceFrame,
  type FrameCommand,
  type FrameState
} from '../../shared/referencePlayback'

const command = z
  .object({
    name: z.string().regex(/^gdbox-reference-[a-f0-9-]{36}$/),
    action: z.enum(['read', 'seek', 'play', 'pause']),
    time: z.number().finite().min(0).max(604800).optional(),
    muted: z.boolean().optional()
  })
  .strict()
const state = z.object({
  currentTime: z.number().finite().min(0),
  duration: z.number().finite().positive().max(604800),
  paused: z.boolean(),
  seeking: z.boolean(),
  ended: z.boolean(),
  readyState: z.number().int().min(0).max(4),
  muted: z.boolean()
})

// This self-contained function runs inside an official embedded player. Never
// return remote markup, stream URLs or session data. Only standard media controls.
function controlVideo(input: Omit<FrameCommand, 'name'>): FrameState | null {
  const video = document.querySelector('video')
  if (!video || !Number.isFinite(video.duration) || video.duration <= 0) return null
  if (input.muted !== undefined) video.muted = input.muted
  if (input.action === 'pause') video.pause()
  if (input.time !== undefined) video.currentTime = Math.min(input.time, video.duration)
  if (input.action === 'play') void video.play().catch(() => {})
  return {
    currentTime: video.currentTime,
    duration: video.duration,
    paused: video.paused,
    ended: video.ended,
    seeking: video.seeking,
    readyState: video.readyState,
    muted: video.muted
  }
}

type Reply = { success: true; data: FrameState | null } | { success: false; error: string }

export async function controlReferenceFrame(
  event: IpcMainInvokeEvent,
  raw: unknown
): Promise<Reply> {
  const input = command.safeParse(raw)
  if (!input.success || event.senderFrame !== event.sender.mainFrame)
    return { success: false, error: 'Invalid player request' }
  try {
    const { name, ...op } = input.data
    const frame = event.sender.mainFrame.frames.find((f) => f.name === name)
    // Navigation to a named frame happens asynchronously, including when changing comparison sides.
    if (!frame || frame.isDestroyed() || frame.url === 'about:blank' || !frame.url)
      return { success: true, data: null }
    if (!isReferenceFrame(frame.url)) return { success: false, error: 'Unsupported player' }
    const sample = await frame.executeJavaScript(
      '(' + controlVideo.toString() + ')(' + JSON.stringify(op) + ')'
    )
    if (sample === null) return { success: true, data: null }
    return { success: true, data: state.parse(sample) }
  } catch {
    return { success: false, error: 'Player unavailable' }
  }
}
