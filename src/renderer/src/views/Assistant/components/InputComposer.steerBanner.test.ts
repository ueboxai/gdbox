import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const inputComposerSource = readFileSync(
  resolve(process.cwd(), 'src/renderer/src/views/Assistant/components/InputComposer.vue'),
  'utf8'
)

describe('InputComposer running state', () => {
  it('drops the banner and the labelled queue button', () => {
    expect(inputComposerSource).not.toContain('assistantInputComposer.steerBanner')
    expect(inputComposerSource).not.toContain('steer-banner')
    expect(inputComposerSource).not.toContain('steer-btn')
  })

  it('keeps the stop button while running and adds send once there is something to send', () => {
    // 运行中和等待停止确认时都保留停止键。点击与收尾行为见 InputComposer.stopAndIme.test.ts。
    expect(inputComposerSource).toContain('v-if="props.isGenerating || props.stopPending"')
    expect(inputComposerSource).toContain('@click="handleStop"')
    expect(inputComposerSource).toContain(
      'v-if="!props.isGenerating || (isAgentMode && !isSendDisabled)"'
    )
    expect(inputComposerSource).toContain('@click="handlePrimaryAction"')
  })
})
