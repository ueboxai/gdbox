import type { ReferenceBoard, ReferenceDecision } from '@core/shared/referenceBoard'
import { generateChatSessionId } from '@renderer/common/chatRoute'

// Keep file paths and user notes out of routes, tab history and auto-send parameters.
let pending: { sid: string; text: string } | undefined
export function prepareReferenceDraft(
  instruction: string,
  board: ReferenceBoard,
  decision?: ReferenceDecision
): string {
  const sid = generateChatSessionId()
  const references = decision?.picks.flatMap((pick) => {
    const item = board.items.find((i) => i.id === pick.id)
    return item ? [{ kind: item.kind, source: item.source, ...pick }] : []
  })
  const text = decision
    ? [
        instruction,
        JSON.stringify({ title: board.title, note: decision.note, references }, null, 2)
      ].join('\n')
    : instruction
  pending = { sid, text }
  return sid
}
export function takeReferenceDraft(sid: string): string | undefined {
  if (pending?.sid !== sid) return
  const text = pending.text
  pending = undefined
  return text
}
