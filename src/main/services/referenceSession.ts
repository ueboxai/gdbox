import type { ReferenceBoard, ReferenceCandidate } from '../../shared/referenceBoard'

interface PendingBoard {
  board: ReferenceBoard
  register: (item: Omit<ReferenceCandidate, 'id'>) => ReferenceCandidate
}
// Hold only the board that is actually waiting for a user. A renderer cannot
// introduce file paths into an Agent decision by inventing a new candidate ID.
const pending = new Map<string, PendingBoard>()
export function pendingReferenceBoard(sessionId: string, callId: string): PendingBoard | undefined {
  return pending.get(JSON.stringify([sessionId, callId]))
}
export function registerPendingBoard(
  sessionId: string,
  callId: string,
  entry: PendingBoard
): () => void {
  const key = JSON.stringify([sessionId, callId])
  pending.set(key, entry)
  return () => {
    if (pending.get(key) === entry) pending.delete(key)
  }
}
