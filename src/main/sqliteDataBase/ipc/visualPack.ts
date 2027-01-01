import { rmSync, writeFileSync } from 'node:fs'
import { BrowserWindow, app, ipcMain, net } from 'electron'
import type { VisualPackAction } from '../../../shared/visualPack'
import { readAppMetadata } from '../../services/updater/updateFeed'
import { getDatabaseManager, getVaultDatabase } from '../index'
import { discoveryStatus, resumeDiscovery } from '../services/assetDiscoveryJobs'
import {
  verifyVisualPack,
  stopVisualEncoder,
  visualPackRoot,
  visualRemovedFile
} from '../services/visualEncoder'
import { VisualPack } from '../services/visualPack'
import { PACK_VERSION } from '../services/visualPackFiles'

/** 下载地址和更新镜像一样写在 package.json 里，自己编译的版本也会带上；删掉那一项就没有安装入口 */
function packSources(): string[] {
  if (process.platform !== 'win32' || process.arch !== 'x64') return []
  // 环境变量整体盖过打包进去的，换服务器或上传前在本机验证用
  const sources: unknown =
    process.env.UEBOX_ASSET_SEARCH_SOURCES?.split(',') ??
    readAppMetadata(app.getAppPath())?.assetSearchSources
  if (!Array.isArray(sources)) return []
  return sources
    .filter((url): url is string => typeof url === 'string' && /^\s*https?:\/\//i.test(url))
    .map((url) => `${url.trim().replace(/\/+$/, '')}/${PACK_VERSION}`)
}

/** 装的时候开着的那个资产库。装好时用户可能已经切走，切走就不动 */
function setVisual(vaultId: string, action: 'enable' | 'disable'): void {
  const vault = getDatabaseManager().getVaultManager().getCurrentVault()
  if (!vault || vault.id !== vaultId || vault.vaultType === 'network') return
  try {
    if (action === 'enable') resumeDiscovery(getVaultDatabase(), vaultId)
    else discoveryStatus(getVaultDatabase(), action)
  } catch (error) {
    // 库正在切换。安装本身没有问题，下次打开这个库再启用
    console.warn('[图像搜索] 切换索引状态失败:', error)
  }
}

/** 等启动那一阵忙完，再接着下上次没下完的 */
const RESUME_DELAY_MS = 10_000

/** 图像搜索的一键安装。只有用户点了安装才联网；没下完就退出的，下次启动接着下 */
export function registerVisualPackIPC(): void {
  const pack = new VisualPack({
    root: visualPackRoot,
    sources: packSources(),
    // Electron 的 fetch 跟随系统代理，Node 自带的不跟
    fetch: (url, init) => net.fetch(url, init),
    onChange: (status) => {
      for (const window of BrowserWindow.getAllWindows()) {
        if (!window.isDestroyed()) window.webContents.send('visual-pack:changed', status)
      }
    },
    verify: verifyVisualPack,
    // 装好就给点安装的那个库开始索引图片，不用再点一次启用
    onInstalled: (vaultId) => {
      rmSync(visualRemovedFile, { force: true })
      setVisual(vaultId, 'enable')
    }
  })
  setTimeout(() => void pack.resume(), RESUME_DELAY_MS).unref()

  ipcMain.handle(
    'db:assetSearch:visualPack',
    async (_event, vaultId: string, action: VisualPackAction) => {
      try {
        if (action === 'install') {
          // 进度走 visual-pack:changed
          void pack.install(vaultId || undefined)
        } else if (action === 'cancel') await pack.cancel()
        else if (action === 'switch') pack.switchSource()
        else if (action === 'remove') {
          // 只是删掉没下完的文件时，不动索引
          if (pack.installed()) {
            setVisual(vaultId, 'disable')
            writeFileSync(visualRemovedFile, '')
            // 先关模型进程：Windows 上正被占用的文件删不掉
            stopVisualEncoder()
          }
          await pack.remove()
        }
        return { success: true, data: await pack.status() }
      } catch (error) {
        return { success: false, error: (error as Error).message }
      }
    }
  )
}
