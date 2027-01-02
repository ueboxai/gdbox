import { expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import type { ReferenceCandidate } from '@core/shared/referenceBoard'
import BoardTile from './BoardTile.vue'

const item: ReferenceCandidate = {
  id: 'a',
  title: 'A',
  kind: 'video',
  origin: 'web',
  source: 'https://www.bilibili.com/video/BV14L41147JS'
}
it('疑似 AI 生成的图有标记，别的没有', async () => {
  const wrapper = mount(BoardTile, {
    props: { item: { ...item, kind: 'image', suspectAi: true } },
    global: { mocks: { t: (k: string) => k } }
  })
  expect(wrapper.text()).toContain('suspectAi')
  await wrapper.setProps({ item: { ...item, kind: 'image' } })
  expect(wrapper.text()).not.toContain('suspectAi')
})
it('没连上的在线视频，重新放大会再连一次', async () => {
  const frame = { name: 'ReferenceFrame', template: '<i class="frame" />', emits: ['failed'] }
  const wrapper = mount(BoardTile, {
    props: { item, live: 'focus' },
    global: { mocks: { t: (k: string) => k }, stubs: { ReferenceFrame: frame } }
  })
  await wrapper.getComponent(frame).vm.$emit('failed')
  expect(wrapper.find('.frame').exists()).toBe(false)
  expect(wrapper.emitted('broken')).toHaveLength(1)
  await wrapper.setProps({ live: undefined })
  await wrapper.setProps({ live: 'focus' })
  expect(wrapper.find('.frame').exists()).toBe(true)
})
