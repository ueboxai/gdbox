<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { REFERENCE_BROWSER } from '@core/shared/referenceBoard'
import { agentBrowserAPI } from '@renderer/api/agentBrowser'
import { message } from '@renderer/utils/messageManager'
import AgentBrowserPane from '@renderer/views/Assistant/components/AgentBrowserPane.vue'
import { useSessionBrowser } from '@renderer/views/Assistant/composables/useSessionBrowser'

/** 参考板旁边的网页。只有用户打开它时才挂载，进参考板本身不联网 */
const props = defineProps<{
  /** 刚找过的词。点站点时直接在站内搜它 */
  query?: string
}>()
const emit = defineEmits<{ close: [] }>()
const { t } = useI18n()
const session = ref(REFERENCE_BROWSER)
const { url, navigation, group, find } = useSessionBrowser(session, ref(true), () =>
  message.error(t('assistant.browserPane.restoreFailed'))
)
const sites = computed(() => [
  ['Pinterest', 'https://www.pinterest.com', '/search/pins/?q=%s'],
  ['ArtStation', 'https://www.artstation.com', '/search?sort_by=relevance&query=%s'],
  ['Pixiv', 'https://www.pixiv.net', '/tags/%s/artworks'],
  [t('assistant.referenceBoard.sites.huaban'), 'https://huaban.com', '/search?q=%s'],
  [
    t('assistant.referenceBoard.sites.zcool'),
    'https://www.zcool.com.cn',
    '/search/content?word=%s'
  ],
  // 只能按片名、游戏名找
  ['Film Grab', 'https://film-grab.com'],
  ['Game UI Database', 'https://www.gameuidatabase.com'],
  ['Steam', 'https://store.steampowered.com', '/search/?term=%s'],
  // 枪名、标签都是英文
  ['IMFDB', 'https://www.imfdb.org'],
  ['Sakugabooru', 'https://www.sakugabooru.com/post'],
  ['Real Time VFX', 'https://realtimevfx.com'],
  [
    t('assistant.referenceBoard.sites.bilibili'),
    'https://search.bilibili.com',
    '/video?keyword=%s'
  ],
  ['YouTube', 'https://www.youtube.com', '/results?search_query=%s']
])
function visit([, home, search]: string[]): Promise<void> {
  return go(
    search && props.query
      ? home + search.replace('%s', () => encodeURIComponent(props.query!))
      : home
  )
}
async function go(address: string): Promise<void> {
  try {
    // 上次的网页先恢复完，再另开一页，不顶掉用户正在看的
    const state = await agentBrowserAPI.getState(REFERENCE_BROWSER, true).catch(() => undefined)
    if (state?.url && state.url !== 'about:blank')
      await agentBrowserAPI.tab(REFERENCE_BROWSER, { action: 'create' })
    await agentBrowserAPI.openUrl(REFERENCE_BROWSER, address)
  } catch {
    message.error(t('assistant.browserPane.navigationFailed'))
  }
}
defineExpose({ go })
</script>

<template>
  <AgentBrowserPane
    :session-id="session"
    :url="url"
    :navigation="navigation"
    :group="group"
    :find="find"
    attached
    open
    visible
    @close="emit('close')"
  >
    <template #blank>
      <div class="sites">
        <button v-for="site in sites" :key="site[1]" type="button" @click="visit(site)">
          {{ site[0] }}
        </button>
      </div>
    </template>
  </AgentBrowserPane>
</template>

<style scoped>
.sites {
  position: absolute;
  inset: 0;
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(9rem, 1fr));
  grid-auto-rows: var(--space-12);
  gap: var(--space-3);
  align-content: start;
  padding: var(--space-4);
  overflow: auto;
}
.sites button {
  border: 1px solid var(--color-border-subtle);
  border-radius: var(--radius-md);
  background: var(--color-bg-raised);
  color: var(--color-text-primary);
  font: inherit;
  font-weight: var(--font-weight-semibold);
  cursor: pointer;
}
.sites button:hover {
  background: var(--color-bg-soft-hover);
}
</style>
