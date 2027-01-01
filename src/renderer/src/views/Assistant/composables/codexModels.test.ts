import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const codexModels = vi.hoisted(() => vi.fn())
vi.mock('@renderer/api/agentV3', () => ({ agentV3API: { codexModels } }))

import { useAIConfigStore } from '@renderer/store/modules/aiConfig'
import { useChatMessagesStore } from '@renderer/store/modules/chatMessages'
import { useChatSessionsStore } from '@renderer/store/modules/chatSessions'

import { bindRememberedCodex, chatModelOf, loadCodexModels } from './codexModels'

const listed = (...ids: string[]): Promise<void> => {
  codexModels.mockResolvedValue(
    ids.map((id) => ({ id, name: id, efforts: [], defaultEffort: 'low' }))
  )
  return loadCodexModels()
}

beforeEach(async () => {
  setActivePinia(createPinia())
  await listed('gpt-a', 'gpt-b')
  useAIConfigStore().setNewChatCodexModel('gpt-b')
})

describe('新对话沿用上次选的 Codex', () => {
  it('没开聊的对话用它，发送时记到对话上；没选过就不管', () => {
    const chats = useChatSessionsStore()
    chats.ensureSession('new', '对话')
    expect(chatModelOf('new')).toEqual({ providerId: 'codex-cli', modelId: 'gpt-b' })
    bindRememberedCodex('new')
    expect(chats.getModel('new')?.modelId).toBe('gpt-b')

    useAIConfigStore().setNewChatCodexModel(undefined)
    expect(chatModelOf(undefined)).toBeUndefined()
  })

  it('已经绑了模型、已经聊过的对话不受影响', () => {
    const chats = useChatSessionsStore()
    chats.ensureSession('bound', '对话')
    chats.setModel('bound', { providerId: 'openai', modelId: 'x' })
    bindRememberedCodex('bound')
    expect(chats.getModel('bound')?.providerId).toBe('openai')

    chats.ensureSession('old', '对话')
    useChatMessagesStore().pushUser('old', 'hi')
    expect(chatModelOf('old')).toBeUndefined()
  })

  it('那个模型下架了用清单第一个；Codex 不能用了就回到盒子的默认', async () => {
    await listed('gpt-a')
    expect(chatModelOf(undefined)?.modelId).toBe('gpt-a')
    await listed()
    expect(chatModelOf(undefined)).toBeUndefined()
  })
})
