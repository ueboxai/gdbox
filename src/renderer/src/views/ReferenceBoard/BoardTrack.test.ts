import { mount } from '@vue/test-utils'
import { expect, it } from 'vitest'
import BoardTrack from './BoardTrack.vue'

it('一次拖动只有第一下算新的一步，只点位置不算', async () => {
  const wrapper = mount(BoardTrack, {
    props: { duration: 10, start: 0, end: 10, now: 0 },
    global: { mocks: { t: (k: string) => k } }
  })
  const bar = wrapper.get('.track').element as HTMLElement
  bar.setPointerCapture = () => undefined
  bar.getBoundingClientRect = () => ({ left: 0, width: 100 }) as DOMRect
  const at = { button: 0, pointerId: 1 }
  await wrapper.get('.handle.end').trigger('pointerdown', { ...at, clientX: 100 })
  await wrapper.get('.track').trigger('pointermove', { ...at, clientX: 80 })
  await wrapper.get('.track').trigger('pointerup', { ...at, clientX: 70 })
  expect(wrapper.emitted('trim')?.map(([, , first]) => first)).toEqual([true, false, false])
  await wrapper.get('.track').trigger('pointerdown', { ...at, clientX: 50 })
  expect(wrapper.emitted('trim')).toHaveLength(3)
  expect(wrapper.emitted('seek')).toHaveLength(1)
})
