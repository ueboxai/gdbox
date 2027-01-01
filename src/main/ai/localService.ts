import { connect } from 'node:net'

/**
 * 本机服务（SenseVoice、Kokoro、Ollama……）起没起来。
 *
 * 只看端口通不通，不发请求：设置页一打开就要把每一家都看一遍，真去识别一句、
 * 跑一次对话会把模型加载进显存。端口通了但接口不对的，由「测试连接」去说。
 */

/** Windows 上连一个没人听的本机端口要重试两秒才报拒绝，而有人听的几毫秒就通，不用等满 */
const CONNECT_TIMEOUT_MS = 600

/** 地址指向这台电脑时回主机和端口，否则回 null */
export function localServiceOf(baseUrl: string): { host: string; port: number } | null {
  let url: URL
  try {
    url = new URL(baseUrl.trim())
  } catch {
    return null
  }
  if (!/^https?:$/.test(url.protocol)) return null
  const host = url.hostname.replace(/^\[|\]$/g, '')
  if (host !== 'localhost' && host !== '::1' && !/^127(\.\d{1,3}){3}$/.test(host)) return null
  return { host, port: Number(url.port) || (url.protocol === 'https:' ? 443 : 80) }
}

export function isLocalServiceUp(service: { host: string; port: number }): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect(service)
    const done = (up: boolean): void => {
      clearTimeout(timer)
      socket.destroy()
      resolve(up)
    }
    const timer = setTimeout(() => done(false), CONNECT_TIMEOUT_MS)
    socket.once('connect', () => done(true))
    socket.once('error', () => done(false))
  })
}

/** 每个本机服务起没起来。不在本机的不出现在结果里 */
export async function localServiceStatus(
  providers: ReadonlyArray<{ id: string; baseUrl: string }>
): Promise<Record<string, boolean>> {
  const checks = providers.flatMap(({ id, baseUrl }) => {
    const service = localServiceOf(baseUrl)
    return service ? [isLocalServiceUp(service).then((up) => [id, up] as const)] : []
  })
  return Object.fromEntries(await Promise.all(checks))
}
