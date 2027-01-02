import { expect, it } from 'vitest'
import { createI18n } from 'vue-i18n'
import type { ReferenceCandidate, ReferencePick } from '@core/shared/referenceBoard'
import zhCN from '@renderer/i18n/locales/zh-CN'
import { prepareReferenceDraft, takeReferenceDraft } from './referenceDraft'

const { t } = createI18n({ legacy: false, locale: 'zh-CN', messages: { 'zh-CN': zhCN } }).global
const translate = t as unknown as (key: string, values?: Record<string, unknown>) => string
const items: ReferenceCandidate[] = [
  {
    id: 'a',
    title: 'A',
    kind: 'image',
    origin: 'web',
    source: 'https://example.com/a',
    preview: 'C:/previews/a.jpg'
  },
  { id: 'b', title: 'B', kind: 'video', origin: 'local', source: 'C:/b.mp4' },
  { id: 'c', title: 'C', kind: 'image', origin: 'local', source: 'C:/c.png' }
]
const pick = (id: string, extra: Partial<ReferencePick> = {}): ReferencePick => ({
  id,
  exclude: false,
  note: '',
  uses: [],
  ...extra
})

it('一项参考一行：网上的图给本地文件，标注、选段、排除都写明白', () => {
  const region = { x: 24.6, y: 30, width: 45, height: 45.2 }
  const sid = prepareReferenceDraft(
    { title: '机库', items },
    {
      note: '按 图1 的光影搭关卡',
      picks: [
        pick('a', { uses: ['light'], region }),
        pick('c', { exclude: true }),
        pick('b', { start: 2, end: 65.5, note: '只要运镜' })
      ]
    },
    ['图1', '视频1'],
    translate
  )
  expect(takeReferenceDraft('another')).toBeUndefined()
  expect(takeReferenceDraft(sid)).toBe(
    [
      '按 图1 的光影搭关卡',
      '',
      '图1（光影，只看框选部分，左 25% 上 30% 宽 45% 高 45%）：C:/previews/a.jpg 出处 https://example.com/a',
      '不要：C:/c.png',
      '视频1（只要运镜，0:02 – 1:05.5）：C:/b.mp4'
    ].join('\n')
  )
  expect(takeReferenceDraft(sid)).toBeUndefined()
})
it('没写要求时补一句默认的', () => {
  const sid = prepareReferenceDraft(
    { title: '', items },
    { note: ' ', picks: [pick('c')] },
    ['图1'],
    translate
  )
  expect(takeReferenceDraft(sid)).toMatch(/^请根据以下参考.*\n\n图1：C:\/c\.png$/)
})
