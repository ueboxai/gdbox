/** 图像搜索的安装包：模型和运行环境，用户点了才下载 */

/**
 * - `network`：几条线路都连不上，或者中途断了
 * - `disk`：磁盘空间不够
 * - `checksum`：下载到的文件和预期不一致
 * - `write`：文件写不进去，或者解压失败
 * - `load`：装好了，但模型运行不了
 */
export type VisualPackError = 'network' | 'disk' | 'checksum' | 'write' | 'load'

export interface VisualPackStatus {
  /** `unsupported`：这个系统没有安装包，或者这一版没配下载地址 */
  state: 'unsupported' | 'missing' | 'downloading' | 'installing' | 'ready'
  /** 安装包的总字节数 */
  totalBytes: number
  /** 已经下好的字节数，含上次没下完的 */
  receivedBytes: number
  /** 下载速度，字节每秒 */
  speed?: number
  /** 有没有别的线路可换 */
  canSwitch?: boolean
  error?: VisualPackError
}

export type VisualPackAction = 'status' | 'install' | 'cancel' | 'switch' | 'remove'
