<script setup lang="ts">
/**
 * 「AI 助手」页里的 Hook 分区：个人 hook 的清单、打开个人配置、表过态的工程和撤销。
 *
 * 不在这里增删改 hook：它们是用户写在 hooks.json 里的东西，盘上那份是唯一真相源，
 * 界面只给「打开它」。工程 hook 跟着仓库走，这里只列信任记录，让用户能反悔。
 * 设计见 docs/Hook设计-2026-12-03.md 第 7 节。
 */
import { onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'

import AppButton from '@renderer/components/AppButton.vue'
import { hooksAPI, type HookListItem, type HookProjectTrust } from '@renderer/api/hooks'
import { message } from '@renderer/utils/messageManager'

const { t } = useI18n()

const hooks = ref<HookListItem[]>([])
const errors = ref<string[]>([])
const projects = ref<HookProjectTrust[]>([])

async function load(): Promise<void> {
  try {
    const overview = await hooksAPI.overview()
    hooks.value = overview.hooks
    errors.value = overview.errors
    projects.value = overview.projects
  } catch (error) {
    console.error('读取 hook 配置失败:', error)
  }
}

async function openPersonal(): Promise<void> {
  const result = await hooksAPI.openPersonal()
  if (!result.success)
    message.error(t('profile.ai.hooks.openFailed', { error: result.error ?? '' }))
  // 文件可能是刚建的，或者用户改完回来了：重读一次
  await load()
}

async function forget(projectRoot: string): Promise<void> {
  const result = await hooksAPI.forgetTrust(projectRoot)
  if (!result.success) {
    console.error('撤销工程 hook 信任失败:', result.error)
    return
  }
  projects.value = projects.value.filter((item) => item.projectRoot !== projectRoot)
}

onMounted(load)
</script>

<template>
  <section class="settings-section">
    <h4 class="section-title">{{ $t('profile.ai.hooks.title') }}</h4>
    <div class="hooks-body">
      <ul v-if="hooks.length" class="hook-list">
        <li v-for="(hook, index) in hooks" :key="index" class="hook-item">
          <span class="hook-event">{{ hook.event }}</span>
          <span v-if="hook.matcher" class="hook-matcher">{{ hook.matcher }}</span>
          <code class="hook-command">{{ hook.command }}</code>
        </li>
      </ul>
      <ul v-if="errors.length" class="hook-errors">
        <li v-for="error in errors" :key="error">{{ error }}</li>
      </ul>
      <div>
        <AppButton variant="soft" size="small" @click="openPersonal">
          {{ $t('profile.ai.hooks.openPersonal') }}
        </AppButton>
      </div>

      <template v-if="projects.length">
        <div class="hook-subtitle">{{ $t('profile.ai.hooks.projects') }}</div>
        <ul class="hook-list">
          <li v-for="project in projects" :key="project.projectRoot" class="hook-item">
            <code class="hook-command">{{ project.projectRoot }}</code>
            <span class="hook-trust" :class="`is-${project.trust}`">
              {{
                project.trust === 'trusted'
                  ? $t('profile.ai.hooks.trusted')
                  : $t('profile.ai.hooks.denied')
              }}
            </span>
            <AppButton
              variant="text"
              size="small"
              :aria-label="$t('profile.ai.hooks.forgetLabel', { name: project.projectRoot })"
              @click="forget(project.projectRoot)"
            >
              {{ $t('profile.ai.hooks.forget') }}
            </AppButton>
          </li>
        </ul>
      </template>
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

.hooks-body {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}

.hook-subtitle {
  margin-top: var(--space-2);
  font-size: var(--font-size-sm);
  color: var(--color-text-primary);
}

.hook-list,
.hook-errors {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
  margin: 0;
  padding: 0;
  list-style: none;
}

.hook-item {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  padding: var(--space-1) var(--space-3);
  border-radius: var(--radius-md);
  background: var(--color-bg-surface-hover);
  font-size: var(--font-size-sm);
  color: var(--color-text-primary);
}

.hook-event {
  flex-shrink: 0;
}

.hook-matcher {
  flex-shrink: 0;
  color: var(--color-text-muted);
}

.hook-command {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-family: var(--font-family-mono);
  color: var(--color-text-secondary);
}

.hook-trust {
  flex-shrink: 0;
  color: var(--color-text-muted);

  &.is-denied {
    color: var(--color-warning-text);
  }
}

.hook-errors li {
  font-size: var(--font-size-sm);
  color: var(--color-danger-text);
}
</style>
