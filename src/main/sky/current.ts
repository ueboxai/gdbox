import { app } from 'electron'
import { join } from 'node:path'
import type { SkySession } from './session'
import { SkyStore } from './store'

/** 现在开着的 Sky。同一时间只有一个。只放状态，语音和窗口那边引它不会拉起一堆东西 */

/** 通话那边提供的嘴。没在通话时 Sky 只出字幕 */
export interface SkyVoicePort {
  speak: (text: string) => boolean
  hush: () => void
  running: () => number
  speaking: () => boolean
}

let voice: SkyVoicePort = {
  speak: () => false,
  hush: () => undefined,
  running: () => 0,
  speaking: () => false
}
let current: { session: SkySession; close: () => void } | undefined
let store: SkyStore | undefined

export function bindSkyVoice(port: SkyVoicePort): void {
  voice = port
}

export function skyVoice(): SkyVoicePort {
  return voice
}

export function currentSky(): SkySession | undefined {
  return current?.session
}

export function setCurrentSky(next: { session: SkySession; close: () => void }): void {
  current = next
}

export function closeSky(): void {
  const previous = current
  current = undefined
  previous?.close()
}

export function skyStore(): SkyStore {
  return (store ??= new SkyStore(join(app.getPath('userData'), 'sky')))
}
