import { expect, it } from 'vitest'
import { isAddress } from './media'

it.each([
  'artstation.com',
  'www.zcool.com.cn/work/1',
  'b23.tv/abc',
  'youtu.be/abc?t=3',
  'https://example.test/a',
  'http://a.b'
])('%s 是网址', (text) => expect(isAddress(text)).toBe(true))

it.each(['S.T.A.L.K.E.R', 'No.6', 'ue5.4', 'node.js', '1.5', '机甲', 'site:artstation.com mecha'])(
  '%s 是要找的词',
  (text) => expect(isAddress(text)).toBe(false)
)
