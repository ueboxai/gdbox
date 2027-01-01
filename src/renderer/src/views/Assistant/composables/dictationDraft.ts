/**
 * 把听写的字写进草稿：中间结果就地改写，定稿后往后接。
 *
 * 用户随时可能边说边改草稿，所以不记「整段草稿该长什么样」，只记自己写进去的那一小段在哪；
 * 草稿被动过，就按光标重新找位置，用户改的字一个不动。
 */

const WORD_END = /[A-Za-z0-9,.!?;:)]$/
const WORD_START = /^[A-Za-z0-9(]/

/** 两段之间要不要空格：两头都是西文才要，中文接中文不加 */
function glue(before: string, text: string): string {
  return WORD_END.test(before) && WORD_START.test(text) ? ' ' : ''
}

export interface DictationDraft {
  /** 写进一段识别结果，回写完之后光标该在的位置 */
  write: (text: string, final: boolean) => number
  /** 这一轮结束。还没定稿的字留在草稿里，不再改写它 */
  reset: () => void
}

export function createDictationDraft(options: {
  read: () => string
  save: (value: string) => void
  /** 光标位置。拿不到就写在末尾 */
  caret: () => number | null
}): DictationDraft {
  /** 还没定稿、写在草稿里的那一段（带前面补的空格） */
  let interim = ''
  /** `interim` 的起点；没有未定稿的字时，是下一句该接的位置 */
  let position = 0
  /** 上一次写完的草稿。和现在的对不上，说明用户动过 */
  let lastSaved: string | null = null

  function locate(draft: string): number {
    if (lastSaved === draft) return position
    if (interim) {
      // 草稿被改过：挑离原位最近的那一处。整段都被删了就当用户不要它了
      const after = draft.indexOf(interim, position)
      const before = draft.lastIndexOf(interim, position)
      if (after >= 0 || before >= 0) {
        if (after < 0) return before
        if (before < 0) return after
        return after - position < position - before ? after : before
      }
      interim = ''
    }
    return Math.min(options.caret() ?? draft.length, draft.length)
  }

  return {
    write(text, final) {
      const draft = options.read()
      const start = locate(draft)
      const before = draft.slice(0, start)
      const after = draft.slice(start + interim.length)
      const segment = glue(before, text) + text
      const next = before + segment + glue(segment, after) + after
      const end = start + segment.length
      interim = final ? '' : segment
      position = final ? end : start
      options.save(next)
      lastSaved = next
      return end
    },
    reset() {
      interim = ''
      lastSaved = null
    }
  }
}
