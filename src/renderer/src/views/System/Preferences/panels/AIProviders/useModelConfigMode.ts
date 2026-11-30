/**
 * 设置「模型」页用精简还是高级界面。存在应用设置里（不是 localStorage）：
 * 页头的切换和页面内容读的是同一份，跨窗口、重启都在。
 */
import { ref, type Ref } from 'vue'
import { appSettingsAPI, type ModelConfigMode } from '@renderer/api/appSettings'

const mode = ref<ModelConfigMode>('simple')
/** 读回来之前不画页面：否则高级用户每次进来都会先闪一下精简界面 */
const ready = ref(false)
let loading: Promise<void> | null = null

export function useModelConfigMode(): {
  mode: Ref<ModelConfigMode>
  ready: Ref<boolean>
  setMode: (next: ModelConfigMode) => void
} {
  if (!loading) {
    loading = appSettingsAPI
      .getModelConfigMode()
      .then((value) => {
        mode.value = value
      })
      .catch(() => {
        /* 读不到就用默认的精简界面 */
      })
      .finally(() => {
        ready.value = true
      })
  }
  function setMode(next: ModelConfigMode): void {
    mode.value = next
    void appSettingsAPI.setModelConfigMode(next).catch(() => {
      /* 存不上只影响下次打开时的默认，这次照样切过去 */
    })
  }
  return { mode, ready, setMode }
}
