/** `sherpa-onnx-node` 不带类型声明，这里只写识别进程用到的那几样 */
declare module 'sherpa-onnx-node' {
  interface Waveform {
    samples: Float32Array
    sampleRate: number
  }
  export interface OnlineStream {
    acceptWaveform(wave: Waveform): void
  }
  interface OfflineStream {
    acceptWaveform(wave: Waveform): void
  }
  interface OnlineRecognizer {
    createStream(): OnlineStream
    isReady(stream: OnlineStream): boolean
    decode(stream: OnlineStream): void
    isEndpoint(stream: OnlineStream): boolean
    reset(stream: OnlineStream): void
    getResult(stream: OnlineStream): { text: string }
  }
  interface OfflineRecognizer {
    createStream(): OfflineStream
    decode(stream: OfflineStream): void
    getResult(stream: OfflineStream): {
      text: string
      lang?: string
      emotion?: string
      event?: string
    }
  }
  const sherpa: {
    OnlineRecognizer: new (config: Record<string, unknown>) => OnlineRecognizer
    OfflineRecognizer: {
      createAsync(config: Record<string, unknown>): Promise<OfflineRecognizer>
    }
  }
  export default sherpa
}
