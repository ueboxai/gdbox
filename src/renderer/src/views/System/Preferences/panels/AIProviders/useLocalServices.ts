import { onActivated, onMounted, onUnmounted, ref, watch, type Ref } from 'vue'
import { aiProviderAPI } from '@renderer/api/aiProvider'

/**
 * 本机服务起没起来，按服务商 id。不在本机的查不到。
 *
 * 配置变了、回到这一页、窗口重新拿到焦点时各查一次：用户多半是切出去启动了服务再回来看。
 */
export function useLocalServices(providers: Ref<readonly unknown[]>): Ref<Record<string, boolean>> {
  const status = ref<Record<string, boolean>>({})

  async function refresh(): Promise<void> {
    try {
      status.value = (await aiProviderAPI.localStatus()) ?? {}
    } catch {
      status.value = {}
    }
  }
  const onFocus = (): void => void refresh()

  watch(providers, onFocus)
  onMounted(() => {
    void refresh()
    window.addEventListener('focus', onFocus)
  })
  onActivated(onFocus)
  onUnmounted(() => window.removeEventListener('focus', onFocus))

  return status
}
