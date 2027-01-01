/** @vitest-environment node */
import { describe, expect, it, vi, type Mock } from 'vitest'
import {
  SAMPLE_RATE,
  Transcriber,
  pcm16ToFloat,
  type FinalResult,
  type StreamingRecognizer,
  type TranscriberEvent
} from './transcriber'

/** 每送进来一段就按剧本吐字、判断说没说完 */
function setup(
  script: Array<{ text: string; end?: boolean }>,
  transcribe: (samples: Float32Array) => FinalResult = () => ({ text: '定稿。', tags: [] })
): {
  transcriber: Transcriber<object>
  events: TranscriberEvent[]
  transcribe: Mock<(samples: Float32Array) => FinalResult>
  streaming: StreamingRecognizer<object>
} {
  let step = -1
  const events: TranscriberEvent[] = []
  const streaming: StreamingRecognizer<object> = {
    createStream: () => ({}),
    acceptWaveform: () => {
      step = Math.min(step + 1, script.length - 1)
    },
    isReady: () => false,
    decode: () => undefined,
    text: () => script[step].text,
    isEndpoint: () => script[step].end === true,
    reset: vi.fn()
  }
  const spy = vi.fn(transcribe)
  const transcriber = new Transcriber(streaming, spy, (event) => events.push(event))
  return { transcriber, events, transcribe: spy, streaming }
}

const chunk = (seconds = 0.2): Float32Array => new Float32Array(SAMPLE_RATE * seconds)

describe('Transcriber', () => {
  it('边说边出字，说完一句用整句重新识别的结果定稿', () => {
    const { transcriber, events, transcribe, streaming } = setup([
      { text: '打开' },
      { text: '打开' },
      { text: '打开关卡', end: true }
    ])
    for (let i = 0; i < 3; i += 1) transcriber.accept(chunk())
    expect(events).toEqual([
      { type: 'partial', text: '打开' },
      { type: 'partial', text: '打开关卡' },
      { type: 'final', text: '定稿。', tags: [] }
    ])
    expect(transcribe.mock.calls[0][0]).toHaveLength(SAMPLE_RATE * 0.6)
    expect(streaming.reset).toHaveBeenCalledTimes(1)
  })

  it('流式模型不认识的英文先占位，不把 <unk> 显示出来', () => {
    const { transcriber, events } = setup([
      { text: '关掉<unk> <unk> 的碰撞' },
      { text: 'unk> <unk>' }
    ])
    transcriber.accept(chunk())
    transcriber.accept(chunk())
    expect(events).toEqual([
      { type: 'partial', text: '关掉…的碰撞' },
      { type: 'partial', text: '…' }
    ])
  })

  it('一直没说话：不送去识别，但留着最后半秒，免得丢掉开口那个字', () => {
    const { transcriber, events, transcribe } = setup([
      { text: '', end: true },
      { text: '好', end: true }
    ])
    transcriber.accept(chunk(2))
    expect(transcribe).not.toHaveBeenCalled()
    transcriber.accept(chunk(1))
    expect(transcribe.mock.calls[0][0]).toHaveLength(SAMPLE_RATE * 1.5)
    expect(events.at(-1)?.type).toBe('final')
  })

  it('松手时最后那个字还没出来，也能定稿', () => {
    const { transcriber, events } = setup([{ text: '' }, { text: '好' }])
    transcriber.accept(chunk())
    transcriber.finish()
    expect(events).toEqual([
      { type: 'partial', text: '好' },
      { type: 'final', text: '定稿。', tags: [] }
    ])
  })

  it('整句重新识别没认出字：有流式结果就用它，只有占位就说没听清', () => {
    const empty = (): FinalResult => ({ text: '。', tags: [] })
    const kept = setup([{ text: '好的', end: true }], empty)
    kept.transcriber.accept(chunk())
    expect(kept.events.at(-1)).toEqual({ type: 'final', text: '好的', tags: [] })
    const lost = setup([{ text: '<unk>', end: true }], empty)
    lost.transcriber.accept(chunk())
    expect(lost.events.at(-1)).toEqual({ type: 'unclear' })
  })
})

describe('pcm16ToFloat', () => {
  it('数据不从偶数位置开始也能读', () => {
    const bytes = new Uint8Array([9, 0x00, 0x40, 0x00, 0x80])
    expect([...pcm16ToFloat(bytes.subarray(1))]).toEqual([0.5, -1])
  })
})
