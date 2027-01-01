import type { SkyPhase } from './sky'

export type VoiceOverlayCommand = 'mic' | 'audio' | 'close' | 'hold-start' | 'hold-end'
export interface VoiceOverlayView {
  mic: string
  micHint: string
  inputLevel: number
  audio: string
  stop: string
  close: string
  drag: string
  collapse: string
  expand: string
  listening: boolean
  speakingEnabled: boolean
  caption: string
  heard: string
  look: string
  lookOff: string
  /** 输入框里的提示 */
  typing: string
}

/** 浮条上由主进程自己知道的那几样 */
export interface VoiceOverlayState {
  compact: boolean
  /** 正在看屏幕 */
  looking: boolean
  phase: SkyPhase
}

type Rect = { x: number; y: number; width: number; height: number }

export function voiceOverlayBounds(
  area: Rect,
  compact = false,
  position?: Pick<Rect, 'x' | 'y'>
): { bar: Rect; captions: Rect } {
  const barWidth = compact ? 146 : 480
  const barHeight = 48
  const width = Math.min(480, Math.round(area.width * 0.36))
  const left = position?.x ?? area.x + Math.round((area.width - barWidth) / 2)
  const top = position?.y ?? area.y + 4
  return {
    bar: {
      x: Math.max(area.x, Math.min(left, area.x + area.width - barWidth)),
      y: Math.max(area.y, Math.min(top, area.y + area.height - barHeight)),
      width: barWidth,
      height: barHeight
    },
    captions: {
      x: area.x + area.width - width - 24,
      y: area.y + Math.round(area.height * 0.43),
      width,
      height: Math.min(380, Math.round(area.height * 0.5))
    }
  }
}

/** 换成新字幕时，开头有几个字已经打出来过，不用再打一遍。上一句可能原样留在第一行 */
export function typedAlready(shown: string, next: string): number {
  const last = shown.split('\n').at(-1) ?? ''
  if (last && next.startsWith(`${last}\n`)) return last.length
  let same = 0
  while (same < shown.length && shown[same] === next[same]) same++
  return same
}
