import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const read = (file: string): string =>
  readFileSync(resolve(process.cwd(), 'src/renderer/src/views/Assistant', file), 'utf8')

const welcome = read('Welcome.vue')
const chatLog = read('components/ChatLog.vue')

/** 取出某个选择器那一段规则体，没有就返回空串 */
function rule(source: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return source.match(new RegExp(`(?:^|\\n)${escaped}\\s*{([^}]*)}`))?.[1] ?? ''
}

/*
 * 2026-12-13 用户反馈：对话页滚动时，最后几条消息钻到输入框下面，文字和输入框叠在一起。
 * 原因是消息区 `position: absolute; inset: 0` 铺满整页、输入框浮在它上面，
 * 只靠实测输入框高度换算出的留白把最后一条消息顶上去。
 * 现在消息区和输入框在同一个 flex 列里排队，消息区在输入框上方结束。
 */
describe('对话页布局', () => {
  it('消息区占掉输入框上方的剩余高度，不再铺满整页', () => {
    const area = rule(welcome, '.chat-log-area')
    expect(area).toMatch(/flex:\s*1 1 0/)
    expect(area).toMatch(/min-height:\s*0/)
    expect(area).not.toMatch(/position:\s*absolute/)
    expect(area).not.toMatch(/inset:/)
  })

  it('输入框那一层在消息区后面，排在文档流里，不浮在上面', () => {
    const areaAt = welcome.indexOf('class="chat-log-area"')
    const composerAt = welcome.indexOf('class="composer-section chat-composer-sticky"')
    expect(areaAt).toBeGreaterThan(-1)
    expect(composerAt).toBeGreaterThan(areaAt)

    const composer = rule(welcome, '.chat-composer-sticky')
    expect(composer).toMatch(/flex:\s*none/)
    expect(composer).not.toMatch(/position:\s*(absolute|fixed|sticky)/)
  })

  it('不再按输入框高度给消息区留白', () => {
    expect(welcome).not.toContain('--composer-height')
    expect(welcome).not.toContain('--chat-log-bottom-gap')
    expect(chatLog).not.toContain('--chat-log-bottom-gap')
  })

  it('「滚动到底部」按钮贴着消息区底边，不再加输入框高度', () => {
    expect(rule(welcome, '.new-msg-toast')).toMatch(/bottom:\s*19px/)
  })
})
