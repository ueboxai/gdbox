import { expect, it } from 'vitest'
import { typedAlready } from './voiceOverlay'

it.each([
  ['', '你好', 0],
  ['你好', '你好，我是 Sky', 2],
  ['第一句', '第二句', 1],
  ['前面的\n留下的', '留下的\n新的', 3],
  ['打到一半的一', '打到一半的一句', 6]
])('「%s」换成「%s」：前 %i 个字不重打', (shown, next, count) => {
  expect(typedAlready(shown, next)).toBe(count)
})
