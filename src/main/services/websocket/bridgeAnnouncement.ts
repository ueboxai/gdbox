/**
 * 把编辑器连接实际用的端口告诉 GDBox Link 插件。
 *
 * 默认端口被别的程序占用时盒子会换一个空闲端口，插件每次重连前读这个文件找过来
 * （插件侧是 `gdbox_link.gd` 的 `_announced_port`，路径和字段两边必须一致）。文件放在当前系统账号
 * 自己的目录里：多个账号同时开着盒子时，编辑器只会找到自己账号的那个。
 */
import { promises as fs } from 'node:fs'
import { createConnection } from 'node:net'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

interface BridgeAnnouncement {
  port: number
  /** 盒子崩溃时来不及删文件，靠它认出哪份已经作废 */
  pid: number
}

export function bridgeAnnouncementPath(): string {
  return join(homedir(), '.gdbox', 'bridge.json')
}

async function read(file: string): Promise<BridgeAnnouncement | null> {
  try {
    const data = JSON.parse(await fs.readFile(file, 'utf8')) as Partial<BridgeAnnouncement>
    const { port, pid } = data
    if (!Number.isInteger(port) || !Number.isInteger(pid)) return null
    return port! > 0 && port! <= 65535 && pid! > 0 ? { port: port!, pid: pid! } : null
  } catch {
    return null
  }
}

function processExists(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    // 以管理员身份运行的盒子没有权限探测，但进程确实在
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

function accepts(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = createConnection({ host: '127.0.0.1', port })
    const done = (open: boolean): void => {
      socket.destroy()
      resolve(open)
    }
    socket.setTimeout(1000, () => done(false))
    socket.once('connect', () => done(true))
    socket.once('error', () => done(false))
  })
}

/**
 * 这个账号下是不是已经有另一个盒子在接编辑器。
 *
 * 进程号可能被系统分给了别的程序，所以还要端口真的有人在听才算。
 */
export async function anotherBoxIsServing(file: string): Promise<boolean> {
  const current = await read(file)
  if (!current || current.pid === process.pid || !processExists(current.pid)) return false
  return accepts(current.port)
}

export async function announceBridge(file: string, port: number): Promise<void> {
  await fs.mkdir(dirname(file), { recursive: true })
  await fs.writeFile(file, JSON.stringify({ port, pid: process.pid }), 'utf8')
}

/** 只删自己写的那份：文件可能已经归后来启动的盒子了 */
export async function withdrawBridge(file: string): Promise<void> {
  if ((await read(file))?.pid === process.pid) await fs.rm(file, { force: true })
}
