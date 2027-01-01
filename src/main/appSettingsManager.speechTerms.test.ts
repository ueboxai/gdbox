/** @vitest-environment node */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const disk = vi.hoisted(() => ({ text: '{}' }))
vi.mock('electron', () => ({ app: { getPath: () => '/test-settings' } }))
vi.mock('./services', () => ({ logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() } }))
vi.mock('fs', () => ({
  existsSync: () => true,
  readFileSync: () => disk.text,
  writeFileSync: (_path: string, text: string) => {
    disk.text = text
  }
}))

async function boot(): Promise<{
  manager: (typeof import('./appSettingsManager'))['appSettingsManager']
  correct: (text: string) => string
}> {
  vi.resetModules()
  const { appSettingsManager } = await import('./appSettingsManager')
  const { correctSpeech } = await import('./ai/stt/speechCorrection')
  return { manager: appSettingsManager, correct: correctSpeech }
}

beforeEach(() => {
  disk.text = '{}'
})

describe('语音输入纠错词表', () => {
  it('Godot 术语默认就管用；关掉、加词都当场生效，重启后还在', async () => {
    const { manager, correct } = await boot()
    expect(correct('gd script')).toBe('GDScript')
    manager.setSpeechCorrection({ godotTerms: false })
    manager.setSpeechCorrection({ terms: [{ term: '李雷', heard: ['里雷', ' '] }] })
    expect(correct('gd script 里雷')).toBe('gd script 李雷')

    const restarted = await boot()
    expect(restarted.correct('gd script 里雷')).toBe('gd script 李雷')
    expect(restarted.manager.getSettings().speechTerms).toEqual([{ term: '李雷', heard: ['里雷'] }])
  })

  it('配置文件被改坏了也能启动，坏的那几条丢掉', async () => {
    disk.text = JSON.stringify({
      speechTerms: [null, 3, { term: 5 }, { term: ' ' }, { term: 'A', heard: 'x' }]
    })
    const { manager } = await boot()
    expect(manager.getSettings().speechTerms).toEqual([{ term: 'A', heard: [] }])
    disk.text = '{"speechTerms":{"a":1}}'
    expect((await boot()).manager.getSettings().speechTerms).toEqual([])
  })
})
