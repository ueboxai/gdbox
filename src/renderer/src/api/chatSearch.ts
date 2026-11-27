import type { ChatSearchSessionResult } from '../../../shared/chatSearch'
import { unwrapResult } from '@renderer/common/utils'

export const chatSearchAPI = {
  async search(query: string): Promise<ChatSearchSessionResult[]> {
    return unwrapResult(await window.api.chatHistory.search(query))
  }
}
