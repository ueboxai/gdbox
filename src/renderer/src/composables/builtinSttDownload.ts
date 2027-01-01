import i18n from '@renderer/i18n'
import { builtinSttAPI } from '@renderer/api/builtinStt'
import { confirmDialog } from '@renderer/utils/dialog'
import { message } from '@renderer/utils/messageManager'
import type { BuiltinSttStatus } from '@core/shared/builtinStt'

const NOTICE_KEY = 'builtin-stt-download'
const t = i18n.global.t

/** 还要下载多少。上次没下完的已经扣掉了 */
export function remainingSize(status: BuiltinSttStatus): string {
  const megabytes = (status.totalBytes - status.receivedBytes) / 1024 / 1024
  return `${Math.max(1, Math.round(megabytes))} MB`
}

export function downloadPercent(status: BuiltinSttStatus): number {
  return status.totalBytes ? Math.floor((status.receivedBytes / status.totalBytes) * 100) : 0
}

/** 正等着下载结束好给提示。几个输入框都可能点过麦克风，只提示一次 */
let watching: (() => void) | null = null

function announceWhenDone(): void {
  if (watching) return
  watching = builtinSttAPI.onChanged((status) => {
    if (status.state === 'downloading') return
    watching?.()
    watching = null
    if (status.state === 'ready') {
      message.success({ key: NOTICE_KEY, content: t('builtinStt.downloaded') })
    } else if (status.error) {
      message.error({ key: NOTICE_KEY, content: t(`builtinStt.error.${status.error}`) })
    }
  })
}

/**
 * 点了麦克风，但还没有能用的语音识别：问一句要不要下载内置的。
 *
 * 模型其实已经在（比如下载过、后来在设置里取消了选择）就直接选上，回 true 表示可以接着听写。
 */
export async function offerBuiltinStt(): Promise<boolean> {
  const status = await builtinSttAPI.status()
  if (status.state === 'ready') {
    await builtinSttAPI.download()
    return true
  }
  if (status.state === 'downloading') {
    announceWhenDone()
    message.info({
      key: NOTICE_KEY,
      content: t('builtinStt.downloadingPercent', { percent: downloadPercent(status) })
    })
    return false
  }
  confirmDialog({
    title: t('builtinStt.offer', { size: remainingSize(status) }),
    okText: t('builtinStt.download'),
    cancelText: t('builtinStt.cancel'),
    onOk: async () => {
      announceWhenDone()
      await builtinSttAPI.download()
    }
  })
  return false
}
