import { join } from 'node:path'
import { BrowserWindow, app, net, utilityProcess } from 'electron'
import enginePath from './engineProcess?modulePath'
import { BuiltinSttEngine, type EngineChild } from './engine'
import { BuiltinSttModelStore } from './modelStore'

/** 内置语音识别：模型管理和识别引擎各一份，全应用共用 */

let models: BuiltinSttModelStore | null = null

export const builtinSttModels = {
  get store(): BuiltinSttModelStore {
    models ??= new BuiltinSttModelStore({
      root: join(app.getPath('userData'), 'voice-models'),
      // Electron 的 fetch 跟随系统代理，Node 自带的不跟
      fetch: (url, init) => net.fetch(url, init),
      onChange: (status) => {
        for (const window of BrowserWindow.getAllWindows()) {
          if (!window.isDestroyed()) window.webContents.send('builtin-stt:changed', status)
        }
      }
    })
    return models
  }
}

export const builtinSttEngine = new BuiltinSttEngine({
  spawn: () =>
    utilityProcess.fork(enginePath, [], {
      serviceName: 'speech-to-text'
    }) as unknown as EngineChild,
  models: () => builtinSttModels.store.models(),
  onLoadResult: (failed) => void builtinSttModels.store.setLoadError(failed)
})
