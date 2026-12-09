import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, expect, it, vi } from 'vitest'

import { workstationAPI } from '@renderer/api/workstation'
import WorkstationCreateModal from './WorkstationCreateModal.vue'

const push = vi.fn()

vi.mock('@renderer/api/workstation', () => ({
  workstationAPI: { state: vi.fn(), create: vi.fn(), send: vi.fn() }
}))
vi.mock('vue-router', () => ({ useRouter: () => ({ push }) }))
vi.mock('@renderer/components/AppModal.vue', () => ({
  default: { props: ['open'], template: '<div><slot /></div>' }
}))
vi.mock('@renderer/utils/messageManager', () => ({ message: { error: vi.fn() } }))

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(workstationAPI.state).mockResolvedValue({ connected: true } as never)
  vi.mocked(workstationAPI.create).mockResolvedValue({ ok: true, data: { id: 'w9' } } as never)
})

it('a first message the server refused stays in the form, and a retry only resends it', async () => {
  vi.mocked(workstationAPI.send)
    .mockResolvedValueOnce({ ok: false, error: 'badText' })
    .mockResolvedValueOnce({ ok: true, data: { id: 't1' } })
  const view = mount(WorkstationCreateModal, { props: { open: true } })
  await flushPromises()
  await view.get('#workstation-create-name').setValue('塔防')
  await view.get('#workstation-create-task').setValue('做一个塔防')

  await view.get('form').trigger('submit')
  await flushPromises()
  expect(view.emitted('update:open')).toBeUndefined()
  expect((view.get('#workstation-create-task').element as HTMLTextAreaElement).value).toBe(
    '做一个塔防'
  )

  await view.get('form').trigger('submit')
  await flushPromises()
  expect(workstationAPI.create).toHaveBeenCalledTimes(1)
  expect(workstationAPI.send).toHaveBeenLastCalledWith('w9', '做一个塔防', false)
  expect(view.emitted('update:open')).toEqual([[false]])
  expect(push).toHaveBeenCalledWith({ name: 'AssistantWelcome', query: { sid: 'ws-w9' } })
})
