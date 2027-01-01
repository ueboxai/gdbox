/**
 * 边说边出字、停顿后定稿。只管流程，识别器从外面传进来（真的在 `engineProcess.ts` 里建）。
 *
 * 一句话先由流式模型逐步出字；它判断这一句说完了，就把这一句的录音整段交给 SenseVoice
 * 重新识别，用那份带标点的结果定稿。
 */

export const SAMPLE_RATE = 16_000

/** sherpa-onnx 流式识别器里用到的几样 */
export interface StreamingRecognizer<Stream> {
  createStream: () => Stream
  acceptWaveform: (stream: Stream, samples: Float32Array) => void
  isReady: (stream: Stream) => boolean
  decode: (stream: Stream) => void
  text: (stream: Stream) => string
  isEndpoint: (stream: Stream) => boolean
  reset: (stream: Stream) => void
}

export interface FinalResult {
  text: string
  /** 语种、情绪、事件。通话那边拿它帮着分辨杂音 */
  tags: string[]
}

export type TranscriberEvent =
  | { type: 'partial'; text: string }
  | { type: 'final'; text: string; tags: string[] }
  /** 听到了声音，但两个模型都没认出字 */
  | { type: 'unclear' }

/** 没说话的时候也留着最后这半秒：开口的那个字常常在流式模型出字之前就开始了 */
const LEAD_IN_SAMPLES = SAMPLE_RATE / 2
/** 流式模型要再听到一小段才会吐出最后一个字，收尾时补一秒静音 */
const TAIL_SAMPLES = SAMPLE_RATE

/** 小号流式模型的词表里没有英文，遇到就出 `<unk>`。先占个位，定稿时会换成真正的词 */
function readable(text: string): string {
  return text
    .replace(/(?:<?unk>\s*)+/gi, '…')
    .replace(/\s+/g, ' ')
    .trim()
}

const hasWords = (text: string): boolean => /[\p{L}\p{N}]/u.test(text)

function concat(chunks: Float32Array[]): Float32Array {
  const out = new Float32Array(chunks.reduce((sum, chunk) => sum + chunk.length, 0))
  let at = 0
  for (const chunk of chunks) {
    out.set(chunk, at)
    at += chunk.length
  }
  return out
}

export function pcm16ToFloat(bytes: Uint8Array): Float32Array {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const out = new Float32Array(bytes.byteLength >> 1)
  for (let i = 0; i < out.length; i += 1) out[i] = view.getInt16(i * 2, true) / 32768
  return out
}

export class Transcriber<Stream> {
  private readonly stream: Stream
  /** 这一句到目前为止的录音 */
  private segment: Float32Array[] = []
  private shown = ''

  constructor(
    private readonly streaming: StreamingRecognizer<Stream>,
    private readonly transcribe: (samples: Float32Array) => FinalResult,
    private readonly emit: (event: TranscriberEvent) => void
  ) {
    this.stream = streaming.createStream()
  }

  accept(samples: Float32Array): void {
    this.segment.push(samples)
    this.advance(samples)
    if (!this.streaming.isEndpoint(this.stream)) return
    this.settle()
    this.streaming.reset(this.stream)
  }

  /** 音频到此为止，把还没定稿的那一句定下来 */
  finish(): void {
    this.advance(new Float32Array(TAIL_SAMPLES))
    this.settle()
  }

  private advance(samples: Float32Array): void {
    const { streaming, stream } = this
    streaming.acceptWaveform(stream, samples)
    while (streaming.isReady(stream)) streaming.decode(stream)
    const text = readable(streaming.text(stream))
    if (!text || text === this.shown) return
    this.shown = text
    this.emit({ type: 'partial', text })
  }

  private settle(): void {
    const samples = concat(this.segment)
    const heard = this.shown
    this.shown = ''
    if (!heard) {
      // 一直没人说话
      this.segment = [samples.slice(-LEAD_IN_SAMPLES)]
      return
    }
    this.segment = []
    const { text, tags } = this.transcribe(samples)
    if (hasWords(text)) this.emit({ type: 'final', text, tags })
    else if (hasWords(heard)) this.emit({ type: 'final', text: heard, tags })
    else this.emit({ type: 'unclear' })
  }
}
