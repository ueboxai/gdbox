/**
 * 远程控制的配对与设备会话（#15）。
 *
 * 配对码一次性、十分钟有效，只在内存里；用掉就换成设备令牌。令牌只存哈希，
 * 三十天没用过就失效，可以在设置里逐台吊销。
 *
 * 两档权限：`read` 只能看，`operate` 还能发消息、停止、审批、回答反问。
 */

import { createHash, randomBytes, randomInt, randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { dirname } from 'node:path'

import type { RemoteDevice, RemotePairing, RemoteScope } from '../../shared/remoteAccess'

export type { RemoteDevice, RemotePairing, RemoteScope }

interface StoredDevice extends RemoteDevice {
  tokenHash: string
}

export const PAIRING_TTL_MS = 10 * 60_000
export const DEVICE_IDLE_TTL_MS = 30 * 24 * 60 * 60_000
/** lastSeenAt 不必每次请求都写盘 */
const TOUCH_PERSIST_MS = 60 * 60_000

/** 去掉了 0/O、1/I/L 这类看错的字符 */
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'
const CODE_LENGTH = 8

function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex')
}

export function normalizePairingCode(raw: unknown): string {
  return String(raw ?? '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
}

export class RemoteAuth {
  private devices: StoredDevice[] = []
  private pairings: RemotePairing[] = []
  private loading: Promise<void> | null = null

  constructor(
    private readonly filePath: string,
    private readonly now: () => number = Date.now
  ) {}

  /**
   * 读盘只做一次，同时来的几个调用等同一次读完。
   * 不能先标「读过了」再去读：应用刚启动时手机的请求和推送一起到，后到的那个会拿空名单去验令牌，
   * 把配对好的手机判成未授权
   */
  load(): Promise<void> {
    return (this.loading ??= this.read())
  }

  private async read(): Promise<void> {
    try {
      const raw = JSON.parse(await fs.readFile(this.filePath, 'utf8')) as { devices?: unknown }
      this.devices = Array.isArray(raw.devices)
        ? (raw.devices as StoredDevice[]).filter(
            (item) =>
              typeof item?.id === 'string' &&
              typeof item.tokenHash === 'string' &&
              (item.scope === 'read' || item.scope === 'operate')
          )
        : []
    } catch {
      this.devices = []
    }
  }

  private async save(): Promise<void> {
    await fs.mkdir(dirname(this.filePath), { recursive: true })
    await fs.writeFile(this.filePath, JSON.stringify({ devices: this.devices }, null, 2), 'utf8')
  }

  private prune(): void {
    const now = this.now()
    this.pairings = this.pairings.filter((item) => item.expiresAt > now)
    this.devices = this.devices.filter((item) => now - item.lastSeenAt < DEVICE_IDLE_TTL_MS)
  }

  /** 新开一个配对码。旧的码不作废：两台手机可以同时在配 */
  createPairing(scope: RemoteScope): RemotePairing {
    this.prune()
    let code = ''
    for (let i = 0; i < CODE_LENGTH; i++) code += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]
    const pairing = { code, scope, expiresAt: this.now() + PAIRING_TTL_MS }
    this.pairings.push(pairing)
    return pairing
  }

  activePairings(): RemotePairing[] {
    this.prune()
    return [...this.pairings]
  }

  /** 用配对码换设备令牌。码不对、过期、用过都回 null */
  async pair(
    rawCode: unknown,
    rawName: unknown
  ): Promise<{ token: string; device: RemoteDevice } | null> {
    await this.load()
    this.prune()
    const code = normalizePairingCode(rawCode)
    const index = this.pairings.findIndex((item) => item.code === code)
    if (!code || index < 0) return null
    const [pairing] = this.pairings.splice(index, 1)

    const token = randomBytes(32).toString('base64url')
    const now = this.now()
    const device: StoredDevice = {
      id: randomUUID(),
      name:
        String(rawName ?? '')
          .trim()
          .slice(0, 60) || 'Device',
      scope: pairing.scope,
      createdAt: now,
      lastSeenAt: now,
      tokenHash: hashToken(token)
    }
    this.devices.push(device)
    await this.save()
    return { token, device: publicDevice(device) }
  }

  /** 认令牌。认得就顺手记一下最后使用时间 */
  async verify(token: unknown): Promise<RemoteDevice | null> {
    await this.load()
    if (typeof token !== 'string' || !token) return null
    this.prune()
    const hash = hashToken(token)
    const device = this.devices.find((item) => item.tokenHash === hash)
    if (!device) return null
    const now = this.now()
    const stale = now - device.lastSeenAt > TOUCH_PERSIST_MS
    device.lastSeenAt = now
    if (stale) await this.save().catch(() => undefined)
    return publicDevice(device)
  }

  async listDevices(): Promise<RemoteDevice[]> {
    await this.load()
    this.prune()
    return this.devices.map(publicDevice)
  }

  async revoke(id: string): Promise<boolean> {
    await this.load()
    const before = this.devices.length
    this.devices = this.devices.filter((item) => item.id !== id)
    if (this.devices.length === before) return false
    await this.save()
    return true
  }
}

function publicDevice(device: StoredDevice): RemoteDevice {
  const { id, name, scope, createdAt, lastSeenAt } = device
  return { id, name, scope, createdAt, lastSeenAt }
}
