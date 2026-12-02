/** @vitest-environment jsdom */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { ref } from 'vue'
import SimpleAddProviderModal from './SimpleAddProviderModal.vue'
import type { CatalogEntry, ProviderView } from '@core/shared/aiProvider'
import type { AiProvidersState } from './useAiProviders'

function entry(id: string, group: CatalogEntry['group']): CatalogEntry {
  return { id, displayName: id, kind: 'chat', group, models: [] } as unknown as CatalogEntry
}

const catalog = [
  entry('ollama', 'local'),
  {
    ...entry('chatgpt', 'subscription'),
    supportsOAuth: true,
    requiresApiKey: true
  } as CatalogEntry,
  entry('deepseek', 'cn'),
  entry('kimi-code', 'subscription')
]

let deviceListener: ((prompt: { userCode: string; verificationUri: string }) => void) | null
beforeEach(() => {
  deviceListener = null
  window.api = {
    aiProvider: {
      onOAuthDeviceCode: vi.fn((cb) => {
        deviceListener = cb
        return () => {}
      })
    }
  } as unknown as typeof window.api
})

/** 登录一直等着浏览器那边，直到 cancelOAuth 才以「已取消」返回 */
function loginState(): {
  authorizing: ReturnType<typeof ref<boolean>>
  cancelOAuth: ReturnType<typeof vi.fn>
  oauthLogin: ReturnType<typeof vi.fn>
  startCreate: ReturnType<typeof vi.fn>
  draft: ReturnType<typeof ref>
} {
  const authorizing = ref(false)
  let release: ((value: { ok: false; cancelled: true }) => void) | null = null
  return {
    authorizing,
    draft: ref({ id: 'chatgpt', models: [] }),
    startCreate: vi.fn(),
    oauthLogin: vi.fn(() => {
      authorizing.value = true
      return new Promise((resolve) => (release = resolve))
    }),
    cancelOAuth: vi.fn(async () => {
      authorizing.value = false
      release?.({ ok: false, cancelled: true })
    })
  }
}

function mountModal(
  providers: Partial<ProviderView>[] = [],
  extra: Record<string, unknown> = {}
): ReturnType<typeof mount> {
  const state = {
    catalog: ref(catalog),
    providers: ref(providers),
    authorizing: ref(false),
    ...extra
  } as unknown as AiProvidersState
  return mount(SimpleAddProviderModal, {
    props: { open: true, state },
    global: {
      stubs: {
        AppModal: {
          emits: ['cancel'],
          template:
            '<div><button class="modal-x" @click="$emit(`cancel`)" /><slot name="title" /><slot /></div>'
        },
        AppButton: {
          props: ['disabled', 'htmlType'],
          template: '<button :type="htmlType || \'button\'" :disabled="disabled"><slot /></button>'
        }
      }
    }
  })
}

describe('SimpleAddProviderModal', () => {
  it('Box Plan、中转站在最上面，订阅服务排在官方分区的第一组', () => {
    const wrapper = mountModal()
    const rows = wrapper.findAll('[data-testid]').map((el) => el.attributes('data-testid'))
    expect(rows.slice(0, 2)).toEqual(['pick-plan', 'pick-relay'])
    const sections = wrapper.findAll('[data-section]').map((el) => el.attributes('data-section'))
    expect(sections).toEqual(['subscription', 'local', 'cn'])
    const ids = wrapper.findAll('[data-entry-id]').map((el) => el.attributes('data-entry-id'))
    expect(ids.slice(0, 2)).toEqual(['chatgpt', 'kimi-code'])
  })

  it('点 Box Plan 交回设置页去连接', async () => {
    const wrapper = mountModal()
    await wrapper.find('[data-testid="pick-plan"]').trigger('click')
    expect(wrapper.emitted('plan')).toHaveLength(1)
  })

  it('已经连了 Box Plan 就不再列', () => {
    const wrapper = mountModal([{ id: 'creator-plan' }])
    expect(wrapper.find('[data-testid="pick-plan"]').exists()).toBe(false)
  })

  it('等浏览器登录时能取消、能关弹窗，设备码会显示出来', async () => {
    const login = loginState()
    const wrapper = mountModal([], login)
    await wrapper.find('[data-entry-id="chatgpt"]').trigger('click')
    await wrapper.find('form').trigger('submit')
    await flushPromises()
    expect(login.oauthLogin).toHaveBeenCalled()

    deviceListener?.({ userCode: 'ABCD-1234', verificationUri: 'https://auth.example.com' })
    await flushPromises()
    expect(wrapper.find('.device-code').text()).toBe('ABCD-1234')

    await wrapper.find('[data-testid="cancel-login"]').trigger('click')
    await flushPromises()
    expect(login.cancelOAuth).toHaveBeenCalledTimes(1)
    expect(wrapper.find('.device').exists()).toBe(false)
    expect(wrapper.find('[data-testid="cancel-login"]').exists()).toBe(false)
    expect(wrapper.find('.error').exists()).toBe(false)
  })

  it('登录中点关闭：放弃登录并关掉弹窗', async () => {
    const login = loginState()
    const wrapper = mountModal([], login)
    await wrapper.find('[data-entry-id="chatgpt"]').trigger('click')
    await wrapper.find('form').trigger('submit')
    await flushPromises()

    await wrapper.find('.modal-x').trigger('click')
    await flushPromises()
    expect(login.cancelOAuth).toHaveBeenCalled()
    expect(wrapper.emitted('update:open')?.[0]).toEqual([false])
  })
})
