import { describe, expect, it, vi } from 'vitest'

vi.mock('@renderer/api/agentV3', () => ({ agentV3API: {} }))
vi.mock('@renderer/views/Assistant/composables/appAgentRunner', () => ({
  appExecuteAgent: vi.fn()
}))

const { createRewind } = await import('./remoteRewind')
type Deps = Parameters<typeof createRewind>[0]

function deps(busy = false): Deps & { calls: string[] } {
  const calls: string[] = []
  const messages = [
    { id: 'u1', role: 'user', content: '第一句' },
    { id: 'a1', role: 'assistant', content: '回一' },
    {
      id: 'u2',
      role: 'user',
      content: [
        { type: 'text', text: '第二句' },
        { type: 'image_url', image_url: { url: 'data:x' } }
      ]
    },
    { id: 'a2', role: 'assistant', content: '回二' }
  ]
  return {
    calls,
    messages: () => messages as never,
    isBusy: () => busy,
    agentSessionId: () => 'agent-1',
    deleteFrom: (_, index) => calls.push(`delete:${index}`),
    pushUser: (_, content) => calls.push(`push:${JSON.stringify(content)}`),
    truncate: vi.fn(async (_id: string, keep: number) => {
      calls.push(`truncate:${keep}`)
      return { success: true }
    }),
    run: (_, content) => calls.push(`run:${JSON.stringify(content)}`)
  }
}

describe('createRewind', () => {
  it('重新生成：删掉这条回复及之后、截回到它前面那句、原话重发', async () => {
    const d = deps()
    expect(await createRewind(d).regenerate('chat', 'a1')).toBeNull()
    expect(d.calls).toEqual(['delete:1', 'truncate:0', 'run:"第一句"'])
  })

  it('编辑后重发：连这句一起删，换上新文字、留着原来的图', async () => {
    const d = deps()
    expect(await createRewind(d).edit('chat', 'u2', '改过的')).toBeNull()
    const content = JSON.stringify([
      { type: 'text', text: '改过的' },
      { type: 'image_url', image_url: { url: 'data:x' } }
    ])
    expect(d.calls).toEqual(['delete:2', 'truncate:1', `push:${content}`, `run:${content}`])
  })

  it('跑着的时候不做；对不上角色的不做', async () => {
    expect(await createRewind(deps(true)).regenerate('chat', 'a1')).toBe('busy')
    expect(await createRewind(deps()).regenerate('chat', 'u1')).toBe('notFound')
    expect(await createRewind(deps()).edit('chat', 'a1', 'x')).toBe('notFound')
  })
})
