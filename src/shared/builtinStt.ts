/** 内置语音识别：盒子自带引擎，只需要下载一次模型。主进程和界面共用的约定 */

/**
 * 和内置浏览器检索一样不用添加：不进服务商列表，「语音识别」角色直接就能选它，
 * 角色绑定指向它时不要求 providers 里有这一条。
 */
export const BUILTIN_STT_PROVIDER_ID = 'builtin-stt'

/** 目录里那一条的地址。识别那边按地址选适配器，它不是一个能访问的网址 */
export const BUILTIN_STT_BASE_URL = 'builtin:stt'

export const BUILTIN_STT_MODEL_ID = 'zipformer-sensevoice'

/**
 * - `network`：几个下载源都连不上，或者中途断了
 * - `disk`：磁盘空间不够
 * - `checksum`：下载到的文件和预期不一致
 * - `write`：文件写不进去
 * - `load`：文件都在，但引擎加载不了
 */
export type BuiltinSttError = 'network' | 'disk' | 'checksum' | 'write' | 'load'

export interface BuiltinSttStatus {
  state: 'missing' | 'downloading' | 'ready'
  /** 需要下载的总字节数。用户的文件夹里已经有的那部分不算 */
  totalBytes: number
  /** 已经下好的字节数，含上次没下完的 */
  receivedBytes: number
  /** 用的是用户自己指定的模型文件夹时，它的路径 */
  folder?: string
  error?: BuiltinSttError
}

export type UseModelFolderResult =
  | { ok: true; status: BuiltinSttStatus }
  /** 用户没选文件夹就关了窗口，或者文件夹里没有能用的模型 */
  | { ok: false; reason: 'canceled' | 'no-model' }
