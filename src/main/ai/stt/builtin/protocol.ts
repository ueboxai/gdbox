import type { ReadyModels } from './modelStore'
import type { TranscriberEvent } from './transcriber'

/** 主进程和识别进程之间的消息。`id` 是第几路识别，收掉之后迟到的消息靠它丢弃 */
export type EngineRequest =
  | { type: 'load'; models: ReadyModels }
  | { type: 'start'; id: number }
  | { type: 'audio'; id: number; pcm: Uint8Array }
  | { type: 'finish'; id: number }
  | { type: 'drop'; id: number }

export type EngineResponse =
  | { type: 'loaded' }
  | { type: 'load-failed'; message: string }
  | { type: 'event'; id: number; event: TranscriberEvent }
  | { type: 'finished'; id: number }
  | { type: 'failed'; id: number; message: string }
