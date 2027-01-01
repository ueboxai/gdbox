<script setup lang="ts">
/** 语音输入的纠错词表 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import AppButton from '@renderer/components/AppButton.vue'
import AppSwitch from '@renderer/components/AppSwitch.vue'
import { appSettingsAPI } from '@renderer/api/appSettings'
import { message } from '@renderer/utils/messageManager'

/** 编辑中的一行。听错的写法在输入框里是一段用逗号隔开的文字，存的时候才拆开 */
interface Row {
  id: number
  term: string
  heard: string
}

const { t } = useI18n()
const list = ref<HTMLElement | null>(null)
const rows = ref<Row[]>([])
const godotTerms = ref(true)
const loaded = ref(false)
let nextId = 1

onMounted(async () => {
  const saved = await appSettingsAPI.getSpeechCorrection()
  rows.value = saved.terms.map(({ term, heard }) => ({
    id: nextId++,
    term,
    heard: heard.join('，')
  }))
  godotTerms.value = saved.godotTerms
  loaded.value = true
})

async function save(change: () => Promise<void>): Promise<boolean> {
  try {
    await change()
    return true
  } catch {
    message.error(t('profile.voice.terms.saveFailed'))
    return false
  }
}

/** 没填正确写法的行还没写完，先不存 */
function saveRows(): Promise<boolean> {
  return save(() =>
    appSettingsAPI.setSpeechTerms(
      rows.value.map(({ term, heard }) => ({ term, heard: heard.split(/[,，、;；]/) }))
    )
  )
}

/** 输入框改过、还没存。敲一个字存一次的话，设置文件一直在写 */
let dirty = false
const markDirty = (): void => {
  dirty = true
}
function saveEdits(): void {
  if (!dirty) return
  dirty = false
  void saveRows()
}
onBeforeUnmount(saveEdits)

async function add(): Promise<void> {
  rows.value.push({ id: nextId++, term: '', heard: '' })
  await nextTick()
  list.value?.querySelector<HTMLInputElement>('li:last-child input')?.focus()
}

function remove(id: number): void {
  rows.value = rows.value.filter((row) => row.id !== id)
  void saveRows()
}

const godot = computed({
  get: () => godotTerms.value,
  set: async (enabled: boolean) => {
    godotTerms.value = enabled
    if (!(await save(() => appSettingsAPI.setSpeechGodotTerms(enabled)))) {
      godotTerms.value = !enabled
    }
  }
})
</script>

<template>
  <section class="settings-section">
    <h4 class="section-title">{{ $t('profile.voice.terms.title') }}</h4>
    <div class="preset-row">
      <span>{{ $t('profile.voice.terms.godot') }}</span>
      <AppSwitch
        v-model:checked="godot"
        :disabled="!loaded"
        :aria-label="$t('profile.voice.terms.godot')"
      />
    </div>
    <ul v-if="rows.length" ref="list" class="terms">
      <li v-for="row in rows" :key="row.id" class="term">
        <a-input
          v-model:value="row.term"
          class="correct"
          :placeholder="$t('profile.voice.terms.correct')"
          :aria-label="$t('profile.voice.terms.correct')"
          @change="markDirty"
          @blur="saveEdits"
          @press-enter="saveEdits"
        />
        <a-input
          v-model:value="row.heard"
          class="heard"
          :placeholder="$t('profile.voice.terms.heard')"
          :aria-label="$t('profile.voice.terms.heard')"
          @change="markDirty"
          @blur="saveEdits"
          @press-enter="saveEdits"
        />
        <AppButton
          variant="text"
          size="small"
          :aria-label="$t('profile.voice.terms.removeLabel', { term: row.term })"
          @click="remove(row.id)"
        >
          {{ $t('profile.voice.terms.remove') }}
        </AppButton>
      </li>
    </ul>
    <div>
      <AppButton variant="soft" :disabled="!loaded" data-testid="add-term" @click="add">
        {{ $t('profile.voice.terms.add') }}
      </AppButton>
    </div>
  </section>
</template>

<style scoped lang="less">
.settings-section {
  display: flex;
  flex-direction: column;
  gap: var(--space-6);
}

.section-title {
  margin: 0;
  padding-bottom: var(--space-2);
  border-bottom: 1px solid var(--color-border-subtle);
  font-size: var(--font-size-sm);
  font-weight: var(--font-weight-medium);
  color: var(--color-text-primary);
  letter-spacing: 0.02em;
}

.preset-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-4);
  font-size: var(--font-size-sm);
  color: var(--color-text-primary);
}

.terms {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  margin: 0;
  padding: 0;
  list-style: none;
}

.term {
  display: flex;
  align-items: center;
  gap: var(--space-2);
}

.correct {
  flex: 1;
}

.heard {
  flex: 2;
}
</style>
