import { BrowserWindow, dialog, ipcMain } from 'electron'
import {
  BUILTIN_STT_MODEL_ID,
  BUILTIN_STT_PROVIDER_ID,
  type UseModelFolderResult
} from '../../shared/builtinStt'
import { updateSettings } from '../ai/store'
import { builtinSttEngine, builtinSttModels } from '../ai/stt/builtin'

/**
 * 下载或指定模型就是为了用它，不用再去「默认模型」里选一遍；已经选了别家的不动。
 * 模型齐了才选：下载取消或失败时先选上，别处会当它能用，不再换用其他识别服务
 */
async function selectIfUnset(): Promise<void> {
  if ((await builtinSttModels.store.status()).state !== 'ready') return
  await updateSettings((current) =>
    current.roles.stt
      ? current
      : {
          ...current,
          roles: {
            ...current.roles,
            stt: { providerId: BUILTIN_STT_PROVIDER_ID, modelId: BUILTIN_STT_MODEL_ID }
          }
        }
  )
}

/** 内置语音识别的模型管理。识别本身走 `stt:*`，和其他识别服务一样 */
export function registerBuiltinSttIPC(): void {
  const { store } = builtinSttModels

  ipcMain.handle('builtin-stt:status', () => store.status())

  // 下载要好几分钟，不让界面等着；进度走 onChange
  ipcMain.handle('builtin-stt:download', () => {
    void store
      .download()
      .then(selectIfUnset)
      .catch((error: unknown) => console.warn('[内置语音识别] 下载后设为默认失败:', error))
  })

  ipcMain.handle('builtin-stt:cancel', () => store.cancel())

  ipcMain.handle('builtin-stt:use-folder', async (event): Promise<UseModelFolderResult> => {
    const window = BrowserWindow.fromWebContents(event.sender)
    const options = { properties: ['openDirectory' as const] }
    const picked = window
      ? await dialog.showOpenDialog(window, options)
      : await dialog.showOpenDialog(options)
    if (picked.canceled || !picked.filePaths[0]) return { ok: false, reason: 'canceled' }
    if (!(await store.useFolder(picked.filePaths[0]))) return { ok: false, reason: 'no-model' }
    await selectIfUnset()
    return { ok: true, status: await store.status() }
  })

  ipcMain.handle('builtin-stt:remove', async () => {
    // 先关引擎：Windows 上正被占用的模型文件删不掉
    builtinSttEngine.shutdown()
    await store.remove()
  })
}
