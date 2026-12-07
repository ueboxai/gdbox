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

watch(
  () => props.open,
  async (open) => {
    if (!open) return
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
    const created = await workstationAPI.create(name.value.trim())
    if (!created.ok) {
      message.error(errorText(created.error))
      return
    }
    const sent = await workstationAPI.send(created.data.id, task.value.trim(), false)
    if (!sent.ok) message.error(errorText(sent.error))
    emit('update:open', false)
    name.value = ''
    task.value = ''
    void router.push({ name: 'AssistantWelcome', query: { sid: `ws-${created.data.id}` } })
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
