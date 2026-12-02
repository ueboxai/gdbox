import { describe, expect, it, vi } from 'vitest'

import { ComputerActivity, ESCAPE_ACCELERATORS, sendsEscape, type ActivityDeps } from './activity'

function setup(): {
  activity: ComputerActivity
  deps: ActivityDeps
  running: Set<string>
  changed: () => void
  pressEscape: () => void
} {
  const running = new Set<string>()
  let listener: (() => void) | undefined
  let onPress: (() => void) | undefined
  const deps: ActivityDeps = {
    showOverlay: vi.fn(),
    hideOverlay: vi.fn(),
    registerEscape: vi.fn((cb: () => void) => {
      onPress = cb
      return true
    }),
    unregisterEscape: vi.fn(() => {
      onPress = undefined
    }),
    isRunning: (id) => running.has(id),
    onRunsChanged: (cb) => {
      listener = cb
      return () => {
        listener = undefined
      }
    },
    stop: vi.fn()
  }
  return {
    activity: new ComputerActivity(deps),
    deps,
    running,
    changed: () => listener?.(),
    pressEscape: () => onPress?.()
  }
}

describe('操作电脑的屏幕提示与 Esc', () => {
  it('第一次动手时出现，这一轮跑完时撤掉', () => {
    const { activity, deps, running, changed } = setup()
    running.add('s1')
    activity.begin('s1')()
    activity.begin('s1')()
    expect(deps.showOverlay).toHaveBeenCalledTimes(1)
    expect(deps.registerEscape).toHaveBeenCalledTimes(1)

    changed()
    expect(deps.hideOverlay).not.toHaveBeenCalled()

    running.delete('s1')
    changed()
    expect(deps.hideOverlay).toHaveBeenCalledTimes(1)
    expect(deps.unregisterEscape).toHaveBeenCalledTimes(1)
    expect(activity.active).toBe(false)
  })

  it('按 Esc 停掉所有在操作电脑的对话，提示撤掉', () => {
    const { activity, deps, running, pressEscape } = setup()
    running.add('s1').add('s2')
    activity.begin('s1')()
    activity.begin('s2')()
    pressEscape()
    expect(deps.stop).toHaveBeenCalledWith('s1')
    expect(deps.stop).toHaveBeenCalledWith('s2')
    expect(deps.hideOverlay).toHaveBeenCalledTimes(1)
    expect(activity.active).toBe(false)
  })

  it('模型自己发 Esc 的那次调用期间放开快捷键，结束后再挂上', () => {
    const { activity, deps, running } = setup()
    running.add('s1')
    activity.begin('s1')()
    const done = activity.begin('s1', { sendsEscape: true })
    expect(deps.unregisterEscape).toHaveBeenCalledTimes(1)
    done()
    done()
    expect(deps.registerEscape).toHaveBeenCalledTimes(2)
  })

  it('按住修饰键时按 Esc 也能急停（游戏里按住 Shift 跑步）', () => {
    for (const modifier of ['Shift', 'Control', 'Alt']) {
      expect(ESCAPE_ACCELERATORS).toContain(`${modifier}+Escape`)
    }
    expect(ESCAPE_ACCELERATORS).not.toContain('Control+Shift+Escape')
  })

  it('认得出要按 Esc 的参数', () => {
    expect(sendsEscape({ key: 'escape' })).toBe(true)
    expect(sendsEscape({ keys: ['shift', 'Esc'] })).toBe(true)
    expect(sendsEscape({ steps: [{ press_key: { key: 'escape' } }] })).toBe(true)
    expect(sendsEscape({ key: 'return', text: 'press escape to quit' })).toBe(false)
  })
})
