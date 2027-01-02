import type { ReferenceBoard, ReferenceDecision } from '@core/shared/referenceBoard'
import { generateChatSessionId } from '@renderer/common/chatRoute'

// Keep file paths and user notes out of routes, tab history and auto-send parameters.
let pending: { sid: string; text: string } | undefined

type Translate = (key: string, values?: Record<string, unknown>) => string
const key = 'assistant.referenceBoard.'
function clock(seconds: number): string {
  const rest = Math.round((seconds % 60) * 10) / 10
  return Math.floor(seconds / 60) + (rest < 10 ? ':0' : ':') + rest
}

/** 一项参考一行，用户在输入框里看得懂，也改得动 */
function describe(
  board: ReferenceBoard,
  picks: ReferenceDecision['picks'],
  tags: string[],
  t: Translate
): string[] {
  const names = [...tags]
  return picks.flatMap((pick) => {
    const item = board.items.find((i) => i.id === pick.id)
    if (!item) return []
    const name = pick.exclude ? t(key + 'prompt.exclude') : (names.shift() ?? item.title)
    const { region, start, end } = pick
    const notes = [
      ...pick.uses.map((use) => t(key + 'uses.' + use)),
      pick.note.trim(),
      region &&
        t(key + 'prompt.region', {
          x: Math.round(region.x),
          y: Math.round(region.y),
          width: Math.round(region.width),
          height: Math.round(region.height)
        }),
      start || end != null
        ? clock(start ?? 0) + ' – ' + (end == null ? t(key + 'prompt.toEnd') : clock(end))
        : ''
    ].filter(Boolean)
    // 网上的图给本地那一份，只给网页地址对方看不到画面
    const picture = item.origin === 'web' && item.kind === 'image' ? item.preview : undefined
    return [
      t(key + (notes.length ? 'prompt.noted' : 'prompt.item'), {
        name,
        notes: notes.join(t(key + 'prompt.comma')),
        path: picture ?? item.source
      }) + (picture ? ' ' + t(key + 'prompt.from', { url: item.source }) : '')
    ]
  })
}

/** tags 和 picks 里没排除的逐个对应：「图1」「视频1」，要求里就是这么称呼它们的 */
export function prepareReferenceDraft(
  board: ReferenceBoard,
  decision: Pick<ReferenceDecision, 'note' | 'picks'>,
  tags: string[],
  t: Translate
): string {
  const sid = generateChatSessionId()
  const text = [
    decision.note.trim() || t(key + 'prompt.confirm'),
    '',
    ...describe(board, decision.picks, tags, t)
  ].join('\n')
  pending = { sid, text }
  return sid
}
export function takeReferenceDraft(sid: string): string | undefined {
  if (pending?.sid !== sid) return
  const text = pending.text
  pending = undefined
  return text
}
