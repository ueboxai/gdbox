import type {
  ReferenceCandidate,
  ReferenceKind,
  ReferencePick,
  ReferenceUse
} from '@core/shared/referenceBoard'
import { referenceInputIssue } from '@core/shared/referenceGeneration'

export interface Picked {
  item: ReferenceCandidate
  pick: ReferencePick
}
/** 「图1」「视频2」，由界面语言决定写法 */
export type TagName = (kind: ReferenceKind, index: number) => string

/** 图和视频各数各的：「图1 图2 视频1」 */
export function tagsOf(kinds: ReferenceKind[], name: TagName): string[] {
  const count = { image: 0, video: 0 }
  return kinds.map((kind) => name(kind, ++count[kind]))
}

/** 把输入框里写的编号换成另一种写法。一次换完，换进去的字不会再被换 */
export function replaceTags(text: string, from: string[], to: string[]): string {
  if (!from.length) return text
  const escaped = [...from]
    .sort((a, b) => b.length - a.length)
    .map((tag) => tag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  return text.replace(
    new RegExp(`(?:${escaped.join('|')})(?!\\d)`, 'g'),
    (tag) => to[from.indexOf(tag)] ?? tag
  )
}

/** 发不出去的素材（在线视频的选段等）只用它的标注 */
export function sendable({ item, pick }: Picked, kind: ReferenceKind): boolean {
  return !referenceInputIssue({ ...item, start: pick.start, end: pick.end }, kind)
}

export function generationPrompt(
  text: string,
  picked: Picked[],
  kind: ReferenceKind,
  name: TagName,
  useName: (use: ReferenceUse) => string
): { prompt: string; sent: Picked[] } {
  const sent = picked.filter((entry) => sendable(entry, kind))
  // 生图时视频取一帧当图片送，编号跟着图片走
  const sentTags = tagsOf(
    sent.map(({ item }) => (kind === 'image' ? 'image' : item.kind)),
    name
  )
  const typed = tagsOf(
    picked.map(({ item }) => item.kind),
    name
  )
  const actual = picked.map((entry) => {
    const index = sent.indexOf(entry)
    return index < 0 ? `「${entry.item.title}」` : sentTags[index]
  })
  const notes = picked.flatMap(({ pick }, index) => {
    const note = [...pick.uses.map(useName), pick.note.trim()].filter(Boolean).join(' ')
    return note ? [`${actual[index]} · ${note}`] : []
  })
  return {
    prompt: [replaceTags(text.trim(), typed, actual), ...notes].filter(Boolean).join('\n'),
    sent
  }
}
