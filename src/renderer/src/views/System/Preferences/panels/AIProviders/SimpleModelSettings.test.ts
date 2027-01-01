/** @vitest-environment jsdom */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { defineComponent, h } from 'vue'
import SimpleModelSettings from './SimpleModelSettings.vue'
import { applyRolePatch, type RoleBindingsPatch, type SettingsView } from '@core/shared/aiProvider'

const SelectStub = defineComponent({
  name: 'ASelect',
  props: { value: String, disabled: Boolean, placeholder: String, ariaLabel: String },
  emits: ['change'],
  setup(props, { slots }) {
    return () =>
      h(
        'div',
        { class: 'role-select', 'data-value': props.value, 'data-disabled': props.disabled },
        slots.default?.()
      )
  }
})

const stubs = {
  'a-select': SelectStub,
  'a-select-opt-group': { props: ['label'], template: '<div class="group"><slot /></div>' },
  'a-select-option': {
    props: ['value', 'label', 'disabled'],
    template: '<div class="option" :data-value="value" :data-disabled="disabled">{{ label }}</div>'
  },
  'a-skeleton': { template: '<div />' },
  'a-skeleton-button': { template: '<div />' },
  CreatorPlanCard: { template: '<div />' },
  SimpleAddProviderModal: {
    props: ['open', 'state'],
    template: '<div class="add" :data-open="open" />'
  },
  SimpleProviderModal: {
    props: ['group', 'state', 'checkups'],
    template: '<div class="provider" :data-group="group?.key" />'
  },
  AppModal: { template: '<div />' }
}

function settingsWith(roles: SettingsView['roles'] = {}): SettingsView {
  return {
    configured: true,
    encryptionAvailable: true,
    path: 'models.json',
    providers: [
      {
        id: 'relay-api-relay-cn',
        displayName: 'api.relay.cn',
        kind: 'chat',
        protocol: 'openai-completions',
        baseUrl: 'https://api.relay.cn/v1',
        models: [{ id: 'glm-5' }, { id: 'tiny' }],
        apiKey: { kind: 'literal', hasKey: true }
      },
      {
        id: 'relay-api-relay-cn-claude',
        displayName: 'api.relay.cn · Anthropic',
        kind: 'chat',
        protocol: 'anthropic-messages',
        baseUrl: 'https://api.relay.cn',
        models: [{ id: 'claude-opus-5-5', displayName: 'Claude Opus 5.5' }],
        apiKey: { kind: 'literal', hasKey: true }
      }
    ],
    roles
  } as SettingsView
}

let current: SettingsView
const setRoles = vi.fn(async (patch: RoleBindingsPatch) => {
  current = { ...current, roles: applyRolePatch(current.roles, patch) }
  return { ok: true, data: current }
})
const checkup = vi.fn()
const localStatus = vi.fn(async (): Promise<Record<string, boolean>> => ({}))

beforeEach(() => {
  current = settingsWith({
    chat: { providerId: 'relay-api-relay-cn-claude', modelId: 'claude-opus-5-5' }
  })
  setRoles.mockClear()
  checkup.mockReset()
  window.api = {
    aiProvider: {
      getSettings: vi.fn(async () => current),
      catalog: vi.fn(async () => []),
      setRoles,
      checkup,
      localStatus,
      checkups: vi.fn(async () => [
        { providerId: 'relay-api-relay-cn', modelId: 'tiny', at: 1, reachable: true, tools: 'fail' }
      ]),
      linkPreview: vi.fn(async () => null),
      linkDismiss: vi.fn(async () => {}),
      onLink: vi.fn(() => () => {})
    }
  } as unknown as typeof window.api
})

async function mountPage(): Promise<ReturnType<typeof mount>> {
  const wrapper = mount(SimpleModelSettings, { global: { stubs } })
  await flushPromises()
  return wrapper
}

/** 第一行是主模型 */
function chatSelect(wrapper: ReturnType<typeof mount>): {
  vm: { $emit: (event: string, value: string) => void }
} {
  return wrapper.findAllComponents(SelectStub)[0]
}

describe('SimpleModelSettings', () => {
  it('同一个中转站拆出来的来源合成一张卡片', async () => {
    const wrapper = await mountPage()
    const cards = wrapper.findAll('[data-group-key]')
    expect(cards.map((card) => card.attributes('data-group-key'))).toEqual(['relay:api.relay.cn'])
    expect(cards[0].text()).toContain('3')
  })

  it('本机服务没启动就标在卡片上，切出去启动了再回来就消掉', async () => {
    localStatus.mockResolvedValueOnce({ 'relay-api-relay-cn': false })
    localStatus.mockResolvedValueOnce({ 'relay-api-relay-cn': false })
    const wrapper = await mountPage()
    expect(wrapper.get('.source-key.warn').text()).toBe('服务未启动')

    localStatus.mockResolvedValue({ 'relay-api-relay-cn': true })
    window.dispatchEvent(new Event('focus'))
    await flushPromises()
    expect(wrapper.find('.source-key.warn').exists()).toBe(false)
  })

  it('默认只列主模型、生图、嵌入，其余收在「其他用途」里', async () => {
    const wrapper = await mountPage()
    expect(wrapper.findAll('[data-role]').map((row) => row.attributes('data-role'))).toEqual([
      'chat',
      'image',
      'embedding'
    ])
    await wrapper.find('.fold-head').trigger('click')
    expect(wrapper.findAll('[data-role]').length).toBeGreaterThan(3)
  })

  it('测过不会调工具的模型在主模型下拉里置灰', async () => {
    const wrapper = await mountPage()
    const tiny = wrapper.find('[data-role="chat"] .option[data-value="relay-api-relay-cn::tiny"]')
    expect(tiny.attributes('data-disabled')).toBe('true')
  })

  it('换主模型：测通了才换', async () => {
    checkup.mockResolvedValue({ ok: true, data: { at: 1, reachable: true, tools: 'ok' } })
    const wrapper = await mountPage()

    chatSelect(wrapper).vm.$emit('change', 'relay-api-relay-cn::glm-5')
    await flushPromises()

    expect(checkup).toHaveBeenCalledWith('relay-api-relay-cn', 'glm-5', false)
    expect(current.roles.chat).toEqual({ providerId: 'relay-api-relay-cn', modelId: 'glm-5' })
  })

  it('换主模型：不会调工具就不换，并说明原因', async () => {
    checkup.mockResolvedValue({ ok: true, data: { at: 1, reachable: true, tools: 'fail' } })
    const wrapper = await mountPage()

    chatSelect(wrapper).vm.$emit('change', 'relay-api-relay-cn::glm-5')
    await flushPromises()

    expect(setRoles).not.toHaveBeenCalled()
    expect(current.roles.chat?.modelId).toBe('claude-opus-5-5')
    expect(wrapper.find('[data-role="chat"] .role-status.error').exists()).toBe(true)
  })

  it('换主模型：连不通也不换', async () => {
    checkup.mockResolvedValue({
      ok: true,
      data: { at: 1, reachable: false, tools: 'fail', failure: { code: 'unauthorized' } }
    })
    const wrapper = await mountPage()

    chatSelect(wrapper).vm.$emit('change', 'relay-api-relay-cn::glm-5')
    await flushPromises()

    expect(setRoles).not.toHaveBeenCalled()
    expect(wrapper.find('[data-role="chat"] .role-status.error').exists()).toBe(true)
  })

  it('中转站有多个视频型号且尚未绑定时展开视频选择，保留单张卡片', async () => {
    const wrapper = await mountPage()
    const id = 'relay-api-relay-cn-video'
    current = {
      ...current,
      providers: [
        ...current.providers,
        {
          ...current.providers[0],
          id,
          kind: 'video',
          videoApi: 'relay-video',
          models: [{ id: 'muse-video-2' }, { id: 'kling-4.5-preview' }]
        }
      ]
    }
    wrapper.getComponent(stubs.SimpleAddProviderModal).vm.$emit('added', [id])
    await flushPromises()
    expect(wrapper.findAll('[data-group-key]')).toHaveLength(1)
    const video = wrapper.get('[data-role="video"]')
    expect(video.findAll('.option').map((item) => item.attributes('data-value'))).toEqual([
      id + '::muse-video-2',
      id + '::kling-4.5-preview'
    ])
    expect(setRoles).not.toHaveBeenCalled()
    video.getComponent(SelectStub).vm.$emit('change', id + '::kling-4.5-preview')
    await flushPromises()
    expect(current.roles.video).toEqual({ providerId: id, modelId: 'kling-4.5-preview' })
    expect(checkup).not.toHaveBeenCalled()
  })

  it('点卡片打开这个服务商', async () => {
    const wrapper = await mountPage()
    await wrapper.find('[data-group-key]').trigger('click')
    expect(wrapper.find('.provider').attributes('data-group')).toBe('relay:api.relay.cn')
  })
})
