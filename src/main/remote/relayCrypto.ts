/**
 * 经中转的帧怎么加密（#15）。手机页面里的 WebCrypto 是同一套：
 * AES-256-GCM，12 字节随机 IV，附加数据是主机 id，
 * 帧 = base64url(IV ‖ 密文 ‖ 16 字节 tag)。
 *
 * 密钥在配对链接的 `#` 后面，浏览器不会把它发给中转。
 */

import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'

const IV_BYTES = 12
const TAG_BYTES = 16

export function generateRelayKey(): string {
  return randomBytes(32).toString('base64url')
}

export function sealFrame(key: Buffer, hostId: string, message: unknown): string {
  const iv = randomBytes(IV_BYTES)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  cipher.setAAD(Buffer.from(hostId))
  const body = Buffer.concat([cipher.update(JSON.stringify(message), 'utf8'), cipher.final()])
  return Buffer.concat([iv, body, cipher.getAuthTag()]).toString('base64url')
}

/** 解不开（密钥不对、被改过、格式不对）回 null */
export function openFrame(key: Buffer, hostId: string, frame: string): unknown {
  try {
    const raw = Buffer.from(frame, 'base64url')
    if (raw.length <= IV_BYTES + TAG_BYTES) return null
    const decipher = createDecipheriv('aes-256-gcm', key, raw.subarray(0, IV_BYTES))
    decipher.setAAD(Buffer.from(hostId))
    decipher.setAuthTag(raw.subarray(raw.length - TAG_BYTES))
    const text = Buffer.concat([
      decipher.update(raw.subarray(IV_BYTES, raw.length - TAG_BYTES)),
      decipher.final()
    ]).toString('utf8')
    return JSON.parse(text)
  } catch {
    return null
  }
}
