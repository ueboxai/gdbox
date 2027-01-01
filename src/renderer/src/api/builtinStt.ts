import type { BuiltinSttStatus, UseModelFolderResult } from '@core/shared/builtinStt'

/** 内置语音识别的模型管理。识别本身走 `window.api.speechToText`，和其他识别服务一样 */
export const builtinSttAPI = {
  status(): Promise<BuiltinSttStatus> {
    return window.api.builtinStt.status()
  },
  /** 开始下载就返回，进度走 `onChanged` */
  download(): Promise<void> {
    return window.api.builtinStt.download()
  },
  cancel(): Promise<void> {
    return window.api.builtinStt.cancel()
  },
  useFolder(): Promise<UseModelFolderResult> {
    return window.api.builtinStt.useFolder()
  },
  remove(): Promise<void> {
    return window.api.builtinStt.remove()
  },
  onChanged(handler: (status: BuiltinSttStatus) => void): () => void {
    return window.api.builtinStt.onChanged(handler)
  }
}
