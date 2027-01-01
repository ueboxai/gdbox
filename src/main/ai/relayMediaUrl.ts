import { isPrivateAddress } from '../services/agentBrowser/urlPolicy'

/** 图片和视频中转的输入、输出均使用公网地址，不向素材站点发探测请求。 */
export function isPublicMediaUrl(value: unknown): value is string {
  if (typeof value !== 'string' || !/^https?:\/\//i.test(value)) return false
  try {
    const url = new URL(value)
    return !url.username && !url.password && !isPrivateAddress(url.hostname.replace(/\.$/, ''))
  } catch {
    return false
  }
}
