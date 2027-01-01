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
  effective: () => number
}> {
  vi.resetModules()
  const { appSettingsManager } = await import('./appSettingsManager')
  const { getAutoCompactSetting } = await import('./agent-v3/core/autoCompactSetting')
  return { manager: appSettingsManager, effective: getAutoCompactSetting }
}

beforeEach(() => {
  disk.text = '{}'
})

describe('自动压缩阈值设置', () => {
  it('默认自动；改了当场生效，重启后还在', async () => {
    const { manager, effective } = await boot()
    expect(effective()).toBe(0)
    manager.setAgentAutoCompactTokens(500_000)
    expect(effective()).toBe(500_000)
    expect((await boot()).effective()).toBe(500_000)
  })

  it('配置文件被改坏了按自动', async () => {
    disk.text = '{"agentAutoCompactTokens":"很多"}'
    expect((await boot()).effective()).toBe(0)
  })
})
