/** @vitest-environment node */
import { expect, it } from 'vitest'
import { DEFAULT_SKY_SETTINGS, normalizeSkySettings } from './sky'

it('旧配置缺项或值不认识时用默认值，认得的保留', () => {
  expect(normalizeSkySettings(undefined)).toEqual(DEFAULT_SKY_SETTINGS)
  expect(normalizeSkySettings({ micMode: 'hold', speed: '光速', showInRecording: 1 })).toEqual({
    ...DEFAULT_SKY_SETTINGS,
    micMode: 'hold'
  })
  const lookModel = { providerId: 'p', modelId: 'm' }
  expect(normalizeSkySettings({ lookModel, workModel: { providerId: 'p' } })).toMatchObject({
    lookModel,
    workModel: null
  })
})
