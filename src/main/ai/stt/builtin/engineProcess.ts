/**
 * 识别引擎，跑在单独的进程里。
 *
 * 两个原因：加载要一两秒、每次解码几十到几百毫秒，都是同步的，放在主进程里窗口会卡；
 * 而且这是原生代码，模型文件有问题时可能直接崩掉，单独一个进程只会丢掉这一次识别。
 */
import type { OnlineStream } from 'sherpa-onnx-node'
import type { ReadyModels } from './modelStore'
import type { EngineRequest, EngineResponse } from './protocol'
import {
  SAMPLE_RATE,
  Transcriber,
  pcm16ToFloat,
  type FinalResult,
  type StreamingRecognizer
} from './transcriber'

const FEATURES = { sampleRate: SAMPLE_RATE, featureDim: 80 }
/** 用户多半同时开着Godot 编辑器，别把 CPU 占满。两个线程已经比说话快二三十倍 */
const NUM_THREADS = 2

interface Engine {
  streaming: StreamingRecognizer<OnlineStream>
  transcribe: (samples: Float32Array) => FinalResult
}

let engine: Engine | null = null
// 听写收尾与下一路实时语音可能短暂重叠，每路有自己的流和待定稿音频。
const sessions = new Map<number, Transcriber<OnlineStream>>()

const send = (message: EngineResponse): void => process.parentPort.postMessage(message)
const describe = (error: unknown): string =>
  // sherpa 把整份配置都拼进了报错，只留第一行
  (error instanceof Error ? error.message : String(error)).split('\n')[0]

async function load({ streaming, final }: ReadyModels): Promise<Engine> {
  // 用到才加载：原生库在这台电脑上装不进来时，要走「加载失败」报出去，而不是进程直接退掉
  const { OfflineRecognizer, OnlineRecognizer } = (await import('sherpa-onnx-node')).default
  const loadingFinal = OfflineRecognizer.createAsync({
    featConfig: FEATURES,
    modelConfig: {
      senseVoice: { model: final.model, language: 'auto', useInverseTextNormalization: 1 },
      tokens: final.tokens,
      numThreads: NUM_THREADS,
      provider: 'cpu'
    }
  })
  // 下面那行要是先抛了，这个失败没人接会变成未处理的拒绝
  loadingFinal.catch(() => undefined)
  const online = new OnlineRecognizer({
    featConfig: FEATURES,
    modelConfig: {
      ...(streaming.kind === 'ctc'
        ? { zipformer2Ctc: { model: streaming.model } }
        : {
            transducer: {
              encoder: streaming.encoder,
              decoder: streaming.decoder,
              joiner: streaming.joiner
            }
          }),
      tokens: streaming.tokens,
      numThreads: NUM_THREADS,
      provider: 'cpu'
    },
    decodingMethod: 'greedy_search',
    enableEndpoint: true,
    // 没开口时 2.4 秒清一次；说过话之后停 0.8 秒算说完一句（和整段转写那一路一样）；
    // 一直不停顿就 20 秒定稿一次，再长 SenseVoice 会变慢
    rule1MinTrailingSilence: 2.4,
    rule2MinTrailingSilence: 0.8,
    rule3MinUtteranceLength: 20
  })
  const offline = await loadingFinal
  return {
    streaming: {
      createStream: () => online.createStream(),
      acceptWaveform: (stream, samples) =>
        stream.acceptWaveform({ samples, sampleRate: SAMPLE_RATE }),
      isReady: (stream) => online.isReady(stream),
      decode: (stream) => online.decode(stream),
      text: (stream) => online.getResult(stream).text,
      isEndpoint: (stream) => online.isEndpoint(stream),
      reset: (stream) => online.reset(stream)
    },
    transcribe: (samples) => {
      const stream = offline.createStream()
      stream.acceptWaveform({ samples, sampleRate: SAMPLE_RATE })
      offline.decode(stream)
      const { text, lang, emotion, event } = offline.getResult(stream)
      return {
        text: text.trim(),
        tags: [lang, emotion, event].flatMap((tag) => tag?.match(/[^<|>]+/) ?? [])
      }
    }
  }
}

async function handle(message: EngineRequest): Promise<void> {
  if (message.type === 'load') {
    try {
      engine = await load(message.models)
      send({ type: 'loaded' })
    } catch (error) {
      send({ type: 'load-failed', message: describe(error) })
    }
    return
  }
  const { id } = message
  try {
    if (message.type === 'start') {
      if (!engine) throw new Error('引擎还没有加载')
      sessions.set(
        id,
        new Transcriber(engine.streaming, engine.transcribe, (event) =>
          send({ type: 'event', id, event })
        )
      )
      return
    }
    const transcriber = sessions.get(id)
    if (!transcriber) return
    if (message.type === 'audio') transcriber.accept(pcm16ToFloat(message.pcm))
    if (message.type === 'finish') {
      transcriber.finish()
      send({ type: 'finished', id })
    }
    if (message.type !== 'audio') sessions.delete(id)
  } catch (error) {
    sessions.delete(id)
    send({ type: 'failed', id, message: describe(error) })
  }
}

// 单测里会被间接引入，那时没有父进程
process.parentPort?.on('message', ({ data }) => void handle(data as EngineRequest))
