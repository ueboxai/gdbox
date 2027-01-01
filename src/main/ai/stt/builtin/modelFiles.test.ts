/** @vitest-environment node */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { findModels, modelExists } from './modelFiles'

let root: string
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'stt-models-'))
})
afterEach(() => rm(root, { recursive: true, force: true }))

/** 只有末尾自带信息那一段是真格式的 ONNX */
function onnx(metadata: Record<string, string>): Buffer {
  const field = (tag: number, text: string): Buffer =>
    Buffer.concat([Buffer.from([tag, Buffer.byteLength(text)]), Buffer.from(text)])
  return Buffer.concat([
    Buffer.alloc(2000, 7),
    ...Object.entries(metadata).map(([key, value]) => {
      const entry = Buffer.concat([field(0x0a, key), field(0x12, value)])
      return Buffer.concat([Buffer.from([0x72, entry.length]), entry])
    })
  ])
}

const SENSE = onnx({ model_type: 'sense_voice_ctc', version: '2' })
const CTC = onnx({
  model_type: 'zipformer2',
  comment: 'streaming ctc zipformer2',
  decode_chunk_len: '64'
})
const ENCODER = onnx({
  model_type: 'zipformer2',
  comment: 'streaming zipformer2',
  decode_chunk_len: '32'
})
const OFFLINE = onnx({ model_type: 'zipformer2', comment: 'non-streaming zipformer2' })

async function put(folder: string, files: Record<string, Buffer | string>): Promise<string> {
  const path = join(root, folder)
  await mkdir(path, { recursive: true })
  for (const [name, content] of Object.entries(files)) await writeFile(join(path, name), content)
  return path
}

describe('findModels', () => {
  it('不看文件名，按模型自带的信息认出两种模型，子文件夹里的也找得到', async () => {
    const a = await put('下载/流式', { 'whatever.onnx': CTC, 'tokens.txt': 'a' })
    const b = await put('下载/sense', { 'model.onnx': SENSE, 'tokens.txt': 'b' })
    expect(await findModels(root)).toEqual({
      streaming: { kind: 'ctc', model: join(a, 'whatever.onnx'), tokens: join(a, 'tokens.txt') },
      final: { model: join(b, 'model.onnx'), tokens: join(b, 'tokens.txt') }
    })
  })

  it('三件套的流式模型：量化过的优先', async () => {
    const dir = await put('zipformer', {
      'encoder.onnx': ENCODER,
      'encoder.int8.onnx': ENCODER,
      'decoder.onnx': 'd',
      'joiner.onnx': 'j',
      'joiner.int8.onnx': 'j',
      'tokens.txt': 't'
    })
    expect((await findModels(root)).streaming).toEqual({
      kind: 'transducer',
      encoder: join(dir, 'encoder.int8.onnx'),
      decoder: join(dir, 'decoder.onnx'),
      joiner: join(dir, 'joiner.int8.onnx'),
      tokens: join(dir, 'tokens.txt')
    })
  })

  it('不能边说边出字的、缺词表的、三件套不全的都不算', async () => {
    await put('offline', { 'model.onnx': OFFLINE, 'tokens.txt': 't' })
    await put('no-tokens', { 'model.onnx': SENSE })
    await put('half', { 'encoder.onnx': ENCODER, 'tokens.txt': 't' })
    await put('junk', { 'model.onnx': '', 'tokens.txt': 't' })
    expect(await findModels(root)).toEqual({})
    expect(await findModels(join(root, 'nowhere'))).toEqual({})
  })
})

describe('modelExists', () => {
  it('少一个文件就不算在', async () => {
    const dir = await put('m', { 'model.onnx': SENSE, 'tokens.txt': 't' })
    const model = { model: join(dir, 'model.onnx'), tokens: join(dir, 'tokens.txt') }
    expect(await modelExists(model)).toBe(true)
    await rm(model.tokens)
    expect(await modelExists(model)).toBe(false)
  })
})
