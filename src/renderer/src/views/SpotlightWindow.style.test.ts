import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const source = readFileSync(
  resolve(process.cwd(), 'src/renderer/src/views/SpotlightWindow.vue'),
  'utf8'
)

describe('SpotlightWindow theme styles', () => {
  it('paints the panel with the current theme surface', () => {
    expect(source).toMatch(/\.spotlight-container\s*{[^}]*background:\s*var\(--color-bg-surface\)/s)
  })
})

/*
 * 听写这一路的几处时序。这个页面没有能挂起来跑的测试骨架（依赖 IPC、Web Audio、
 * 全局热键），先钉住源码里那几处「改回去就会出事」的写法。
 */
describe('SpotlightWindow 听写时序', () => {
  const slice = (from: string, to: string): string =>
    source.slice(source.indexOf(from), source.indexOf(to, source.indexOf(from)))

  // 「没听清」「出错」的提示会盖住倒计时那句话：倒计时不停，前半句会在用户重说时自己发出去
  it('没听清 / 出错时停掉自动提交的倒计时', () => {
    expect(slice('onUnheard:', 'onError:')).toContain('clearSubmitCountdown()')
    expect(slice('onError:', 'onClosed:')).toContain('clearSubmitCountdown()')
  })

  // 松手之后在等终稿：终稿到了不能再点一个倒计时（那一路自己会发，会发两遍）
  it('收尾期间不起自动提交的倒计时', () => {
    expect(slice('function startSubmitCountdown', '\n}\n')).toContain(
      "dictation.state.value === 'finishing'"
    )
  })
})

describe('SpotlightWindow 松手发送', () => {
  it('最后一句没收到就留在框里，不发前半句', () => {
    const body = source.slice(source.indexOf('async function submitHeld'))
    const fn = body.slice(0, body.indexOf('\n}\n'))
    expect(fn).toContain('const complete = await dictation.finish()')
    expect(fn.indexOf('if (!complete) return')).toBeGreaterThan(-1)
    expect(fn.indexOf('if (!complete) return')).toBeLessThan(fn.indexOf('spotlightAPI.execute'))
  })
})

describe('SpotlightWindow 输入法', () => {
  // 回车由 textarea 自己的 @keydown.enter 处理，判断要放在那里，外层那个拦不住它
  it('textarea 上的回车处理先让过输入法选字', () => {
    expect(source).toContain('@keydown.enter.exact="handleEnter"')
    const body = source.slice(source.indexOf('function handleEnter('))
    const fn = body.slice(0, body.indexOf('\n}\n'))
    expect(fn.indexOf('event.isComposing || event.keyCode === 229')).toBeGreaterThan(-1)
    expect(fn.indexOf('event.isComposing')).toBeLessThan(fn.indexOf('executeSelected()'))
  })
})
