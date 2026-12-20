/**
 * 远程控制的本机服务听在哪（#15）。
 *
 * 局域网开着听 0.0.0.0，只开中转时只听本机。用户要的端口绑不上（被别的程序占了、
 * 落进 Windows 的保留端口段）时，中转开着就改听本机的一个随机端口：手机经中转进来不看端口号，
 * 不该被一个端口卡死。局域网那边照旧报错，端口是写在配对链接里的，不能悄悄换。
 */

import { createHash } from 'node:crypto'

import { MAX_LINK_ADDRESSES, rankLanAddresses } from '../../shared/remoteAccess'

export interface ListenTarget {
  start(port: number, host: string): Promise<void>
}

export interface ListenResult {
  /** 实际听着的地址；空串是没起来 */
  host: '' | '0.0.0.0' | '127.0.0.1'
  /** 要给设置页看的原因：`EADDRINUSE` / `EACCES` 或原始报错。只开中转且换端口成功时没有 */
  error?: string
}

/** 局域网直连真的在听（开了局域网、端口也绑上了） */
export function lanListening(host: string): boolean {
  return host === '0.0.0.0'
}

/**
 * 设置页上的「运行中」。开了局域网就看局域网那个端口绑上没有：
 * 绑不上时可能只剩给中转用的本机端口，那不算局域网在跑。
 */
export function remoteRunning(lanWanted: boolean, host: string): boolean {
  return lanWanted ? lanListening(host) : host !== ''
}

/** 手机现在能直连的地址（`地址:端口`），和配对链接里带的是同一批 */
export function lanEndpointsOf(
  host: string,
  port: number | null | undefined,
  addresses: string[]
): string[] {
  if (!lanListening(host) || !port) return []
  return rankLanAddresses(addresses)
    .slice(0, MAX_LINK_ADDRESSES)
    .map((address) => `${address}:${port}`)
}

/**
 * 给手机认电脑用的标识：从主机 id 算出来，重启不变，又不泄露主机 id 本身
 * （知道主机 id 就能去中转上占这台电脑的手机名额）。
 */
export function instanceIdOf(hostId: string): string {
  return createHash('sha256').update(`rebox-instance:${hostId}`).digest('base64url').slice(0, 16)
}

/**
 * 现在起着的这个服务还合不合用，不合用要重起。
 * 上次有地方没起来（error）也算不合用：占着端口的程序可能已经退了，再试一遍。
 * [port] 比的是用户要的端口，实际听的可能是换过的随机端口。
 */
export function listenUpToDate(
  current: { host: string; port: number; error?: string },
  want: { host: string; port: number }
): boolean {
  return (
    current.host !== '' &&
    current.host === want.host &&
    current.port === want.port &&
    !current.error
  )
}

export async function listenWithFallback(
  target: ListenTarget,
  options: { port: number; lan: boolean; relay: boolean }
): Promise<ListenResult> {
  const want = options.lan ? '0.0.0.0' : '127.0.0.1'
  try {
    await target.start(options.port, want)
    return { host: want }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    const reason = code === 'EADDRINUSE' || code === 'EACCES' ? code : String(error)
    if (!options.relay) return { host: '', error: reason }
    try {
      await target.start(0, '127.0.0.1')
      return { host: '127.0.0.1', ...(options.lan ? { error: reason } : {}) }
    } catch {
      return { host: '', error: reason }
    }
  }
}
