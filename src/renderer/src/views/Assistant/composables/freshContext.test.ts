import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { useChatSessionsStore, type ChatSession } from '@renderer/store/modules/chatSessions'
import { startFreshContext, type FreshContextDeps } from './freshContext'

vi.mock('@renderer/api/agentV3', () => ({
  agentV3API: { setSessionProject: vi.fn(() => Promise.resolve()) }
}))

function seed(session: Partial<ChatSession>): ReturnType<typeof useChatSessionsStore> {
  const store = useChatSessionsStore()
  store.sessions = [
    { id: 'old', title: '旧对话', createdAt: 0, updatedAt: 0, ...session }
  ] as unknown as typeof store.sessions
  return store
}

function deps(
  store: ReturnType<typeof useChatSessionsStore>,
  savedModel: FreshContextDeps['savedModel'] = () => Promise.resolve(null)
): FreshContextDeps {
  return { chatStore: store, savedModel, newChatSid: () => 'new', title: '未命名对话' }
}

beforeEach(() => {
  setActivePinia(createPinia())
})

describe('startFreshContext', () => {
  it('工程、知识库、模型、模式、权限照旧，历史和用量不带', async () => {
    const store = seed({
      project: { projectName: 'Ocean2', projectPath: 'D:/Ocean2' },
      boundNotebook: { notebookId: 'nb1', title: 'wiki' },
      model: { providerId: 'chatgpt', modelId: 'gpt-6.2-sol' },
      agentMode: true,
      agentSessionId: 'agent-old',
      contextUsage: { tokens: 36_000, contextWindow: 272_000 },
      agentHistory: [{ role: 'user', content: 'hi' }]
    })
    store.setPermissionMode('old', 'read-only')

    const sid = await startFreshContext('old', deps(store))

    expect(sid).toBe('new')
    const fresh = store.sessionById('new')!
    expect(fresh.project).toEqual({
      projectName: 'Ocean2',
      projectPath: 'D:/Ocean2',
      engineVersion: undefined
    })
    expect(fresh.boundNotebook).toEqual({ notebookId: 'nb1', title: 'wiki' })
    expect(fresh.model).toEqual({ providerId: 'chatgpt', modelId: 'gpt-6.2-sol' })
    expect(store.getAgentMode('new')).toBe(true)
    expect(store.getPermissionMode('new')).toBe('read-only')
    expect(fresh.agentSessionId).toBeUndefined()
    expect(fresh.contextUsage).toBeUndefined()
    expect(fresh.agentHistory).toBeUndefined()
    // 原对话原样留着
    expect(store.sessionById('old')?.agentSessionId).toBe('agent-old')
  })

  it('对话上没记模型时按主进程执行记录带过去', async () => {
    const store = seed({ agentSessionId: 'agent-old' })
    const savedModel = vi.fn(() => Promise.resolve({ providerId: 'p', modelId: 'm' }))

    await startFreshContext('old', deps(store, savedModel))

    expect(savedModel).toHaveBeenCalledWith('agent-old')
    expect(store.sessionById('new')?.model).toEqual({ providerId: 'p', modelId: 'm' })
  })

  it('明说不归属工程的对话，新对话也不归属', async () => {
    const store = seed({ project: null })
    await startFreshContext('old', deps(store))
    expect(store.sessionById('new')?.project).toBeNull()
  })

  it('从没定过工程的对话，新对话也留空，让第一条消息照常决定', async () => {
    const store = seed({})
    await startFreshContext('old', deps(store))
    expect(store.sessionById('new')?.project).toBeUndefined()
  })

  it('源对话不存在时什么都不建', async () => {
    const store = seed({})
    expect(await startFreshContext('missing', deps(store))).toBeNull()
    expect(store.sessionById('new')).toBeNull()
  })
})
