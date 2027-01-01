import { open, readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'

/**
 * 内置语音识别用哪些模型文件，以及怎么认出用户电脑上已有的。
 *
 * 两个模型各管一段：流式 Zipformer2 边说边出字，SenseVoice 在停顿后把整句重新识别一遍。
 * 流式那个选 26MB 的小号：加载 1.5 秒；大号准一些，但要加载 8 秒，而它出的字最后都会被
 * SenseVoice 的定稿换掉。
 */

export type StreamingModel =
  | { kind: 'ctc'; model: string; tokens: string }
  | { kind: 'transducer'; encoder: string; decoder: string; joiner: string; tokens: string }

export interface FinalModel {
  model: string
  tokens: string
}

export type ModelPart = 'streaming' | 'final'

export interface ModelFile {
  part: ModelPart
  /** 存到模型目录下的哪里 */
  path: string
  size: number
  sha256: string
  /** 同一份文件的几个下载地址，谁先应答用谁。都锁了版本，内容由 sha256 把关 */
  urls: string[]
}

const HF = 'huggingface.co'
const HF_MIRROR = 'hf-mirror.com'
const STREAMING_PATH =
  'csukuangfj/sherpa-onnx-streaming-zipformer-small-ctc-zh-int8-2025-04-01/resolve/763e4e5169ede1a08c65ee03b20ee6adb797ad0a'
const FINAL_PATH =
  'csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/resolve/2365baeacb507f821a0c8120fcee3d484dba7a07'

/** 国内连不上 Hugging Face，ModelScope 上的同一份文件排第一 */
const streamingUrls = (name: string): string[] => [
  `https://modelscope.cn/models/liaowenbin/sherpa-onnx-streaming-zipformer-small-ctc-zh-int8/resolve/00586b6a5e7e409fd55d7c669e7539fba0248db2/${name}`,
  `https://${HF}/${STREAMING_PATH}/${name}`,
  `https://${HF_MIRROR}/${STREAMING_PATH}/${name}`
]
const finalUrls = (name: string): string[] => [
  `https://modelscope.cn/models/pengzhendong/sherpa-onnx-sense-voice-zh-en-ja-ko-yue/resolve/73eca47697f980daa3d16112404174b6b950b514/${name}`,
  `https://${HF}/${FINAL_PATH}/${name}`,
  `https://${HF_MIRROR}/${FINAL_PATH}/${name}`
]

export const MODEL_FILES: readonly ModelFile[] = [
  {
    part: 'streaming',
    path: 'streaming/tokens.txt',
    size: 13366,
    sha256: '6fed8c6c248516f38e7faa19404b57413e8ce259f1cbc1fa4aebc86eac32fdfd',
    urls: streamingUrls('tokens.txt')
  },
  {
    part: 'streaming',
    path: 'streaming/model.int8.onnx',
    size: 26342340,
    sha256: '68c9c943840f7d9cf3e8a4970ba50f404feb5277f611fa82b7e72267786fa84a',
    urls: streamingUrls('model.int8.onnx')
  },
  {
    part: 'final',
    path: 'final/tokens.txt',
    size: 315894,
    sha256: 'f449eb28dc567533d7fa59be34e2abca8784f771850c78a47fb731a31429a1dc',
    urls: finalUrls('tokens.txt')
  },
  {
    part: 'final',
    path: 'final/model.int8.onnx',
    size: 239233841,
    sha256: 'c71f0ce00bec95b07744e116345e33d8cbbe08cef896382cf907bf4b51a2cd51',
    urls: finalUrls('model.int8.onnx')
  }
]

/** 自己下载的那一份，在模型目录里的位置 */
export const downloadedStreaming = (root: string): StreamingModel => ({
  kind: 'ctc',
  model: join(root, 'streaming', 'model.int8.onnx'),
  tokens: join(root, 'streaming', 'tokens.txt')
})
export const downloadedFinal = (root: string): FinalModel => ({
  model: join(root, 'final', 'model.int8.onnx'),
  tokens: join(root, 'final', 'tokens.txt')
})

/** ONNX 把自带信息写在文件末尾。SenseVoice 的里面有一千多个归一化系数，留足 */
const METADATA_TAIL_BYTES = 256 * 1024

/**
 * 从文件末尾读 ONNX 自带信息里的一项。
 *
 * 每一项是 protobuf 的「键、值」两个字符串：0x0a 长度 键 0x12 长度 值。我们要的几项值都不到
 * 128 字节，长度就是一个字节。
 */
function metadataValue(tail: Buffer, key: string): string | null {
  const needle = Buffer.concat([
    Buffer.from([0x0a, key.length]),
    Buffer.from(key),
    Buffer.from([0x12])
  ])
  const at = tail.lastIndexOf(needle)
  if (at < 0) return null
  const start = at + needle.length + 1
  return tail.toString('utf8', start, start + tail[start - 1])
}

type OnnxKind = 'sense-voice' | 'streaming-ctc' | 'streaming-encoder'

/** 按模型自带的信息认，不看文件名：同一个模型，各家下载下来的名字都不一样 */
async function identify(path: string): Promise<OnnxKind | null> {
  const file = await open(path, 'r')
  try {
    const { size } = await file.stat()
    const length = Math.min(size, METADATA_TAIL_BYTES)
    const tail = Buffer.alloc(length)
    await file.read(tail, 0, length, size - length)
    const type = metadataValue(tail, 'model_type')
    if (type === 'sense_voice_ctc') return 'sense-voice'
    // 流式的才有「每次解码几帧」；没有的是整段识别用的 Zipformer
    if (!type?.startsWith('zipformer') || !metadataValue(tail, 'decode_chunk_len')) return null
    return /\bctc\b/i.test(metadataValue(tail, 'comment') ?? '')
      ? 'streaming-ctc'
      : 'streaming-encoder'
  } finally {
    await file.close()
  }
}

export interface FoundModels {
  streaming?: StreamingModel
  final?: FinalModel
}

/** 往下找几层。常见的放法是「总目录 / 模型目录 / 文件」 */
const SCAN_DEPTH = 3

/** 在用户指定的文件夹里找能用的模型。量化过的排前面：小得多，效果差不了多少 */
export async function findModels(folder: string, depth = SCAN_DEPTH): Promise<FoundModels> {
  const entries = await readdir(folder, { withFileTypes: true }).catch(() => [])
  const names = entries.filter((entry) => !entry.isDirectory()).map((entry) => entry.name)
  const found: FoundModels = {}

  if (names.includes('tokens.txt')) {
    const tokens = join(folder, 'tokens.txt')
    const onnx = names
      .filter((name) => name.endsWith('.onnx'))
      .sort((a, b) => Number(b.includes('int8')) - Number(a.includes('int8')))
    for (const name of onnx) {
      if (found.streaming && found.final) break
      const model = join(folder, name)
      const kind = await identify(model).catch(() => null)
      if (kind === 'sense-voice') found.final ??= { model, tokens }
      if (kind === 'streaming-ctc') found.streaming ??= { kind: 'ctc', model, tokens }
      if (kind === 'streaming-encoder' && !found.streaming) {
        const decoder = onnx.find((other) => other.startsWith('decoder'))
        const joiner = onnx.find((other) => other.startsWith('joiner'))
        if (decoder && joiner) {
          found.streaming = {
            kind: 'transducer',
            encoder: model,
            decoder: join(folder, decoder),
            joiner: join(folder, joiner),
            tokens
          }
        }
      }
    }
  }

  if (depth > 0) {
    for (const entry of entries) {
      if (found.streaming && found.final) break
      if (!entry.isDirectory() || entry.name === 'node_modules') continue
      const inner = await findModels(join(folder, entry.name), depth - 1)
      found.streaming ??= inner.streaming
      found.final ??= inner.final
    }
  }
  return found
}

/** 一个模型的文件是不是都还在 */
export async function modelExists(model: StreamingModel | FinalModel): Promise<boolean> {
  const paths = Object.entries(model).flatMap(([key, path]) => (key === 'kind' ? [] : [path]))
  const checks = paths.map((path) =>
    stat(path).then(
      (info) => info.isFile() && info.size > 0,
      () => false
    )
  )
  return (await Promise.all(checks)).every(Boolean)
}
