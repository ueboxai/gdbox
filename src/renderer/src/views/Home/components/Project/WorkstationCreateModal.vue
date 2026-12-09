<script setup lang="ts">
/**
 * 在工作台上新建：起个名字、说要做什么，服务器上建一个空项目，AI 从头开发。
 * 建好直接打开这个工作台的对话。没连服务器时先带去设置页连接。
 */
import { ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'

import { workstationAPI } from '@renderer/api/workstation'
import AppButton from '@renderer/components/AppButton.vue'
import AppModal from '@renderer/components/AppModal.vue'
import { message } from '@renderer/utils/messageManager'

const props = defineProps<{ open: boolean }>()
const emit = defineEmits<{ (e: 'update:open', value: boolean): void }>()
const { t, te } = useI18n()
const router = useRouter()

const name = ref('')
const task = ref('')
const busy = ref(false)
/** 工作台建好了、第一句没发出去：再点就只重发这一句，不再建一个 */
let created: string | null = null

watch(
  () => props.open,
  async (open) => {
    if (!open) {
      created = null
      return
    }
    const state = await workstationAPI.state()
    if (!state.connected) {
      emit('update:open', false)
      void router.push({ path: '/preferences', query: { tab: 'workstation' } })
    }
  }
)

function errorText(code: string): string {
  const key = `profile.workstation.errors.${code}`
  return te(key) ? t(key) : code
}

async function create(): Promise<void> {
  if (busy.value || !name.value.trim() || !task.value.trim()) return
  busy.value = true
  try {
    if (!created) {
      const made = await workstationAPI.create(name.value.trim())
      if (!made.ok) {
        message.error(errorText(made.error))
        return
      }
      created = made.data.id
    }
    // 没发出去就留在这里，写好的要求不丢，改了再发
    const sent = await workstationAPI.send(created, task.value.trim(), false)
    if (!sent.ok) {
      message.error(errorText(sent.error))
      return
    }
    const id = created
    emit('update:open', false)
    name.value = ''
    task.value = ''
    void router.push({ name: 'AssistantWelcome', query: { sid: `ws-${id}` } })
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <AppModal
    :open="open"
    :title="t('workstationProject.create.title')"
    :width="520"
    hide-footer
    @update:open="(v: boolean) => emit('update:open', v)"
  >
    <form class="create-form" @submit.prevent="create">
      <label class="field-label" for="workstation-create-name">
        {{ t('workstationProject.create.name') }}
      </label>
      <input id="workstation-create-name" v-model="name" class="text-input" maxlength="80" />
      <label class="field-label" for="workstation-create-task">
        {{ t('workstationProject.create.task') }}
      </label>
      <textarea
        id="workstation-create-task"
        v-model="task"
        class="text-input"
        rows="4"
        :placeholder="t('workstationProject.create.placeholder')"
      />
      <div class="actions">
        <AppButton
          variant="primary"
          :disabled="busy || !name.trim() || !task.trim()"
          @click="create"
        >
          {{ t('workstationProject.create.submit') }}
        </AppButton>
      </div>
    </form>
  </AppModal>
</template>

<style scoped>
.create-form {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}

.field-label {
  font-size: var(--font-size-sm);
  color: var(--color-text-primary);
}

.text-input {
  width: 100%;
  padding: var(--space-2) var(--space-3);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
  background: var(--color-bg-sunken);
  color: var(--color-text-primary);
  font-family: inherit;
  font-size: var(--font-size-sm);
  resize: vertical;
}

.actions {
  display: flex;
  justify-content: flex-end;
  margin-top: var(--space-3);
}
</style>
