import type { SpeechTerm } from '../../../shared/speechTerms'
import { GODOT_TERMS } from './godotTerms'

/**
 * 按词表改语音识别的结果。
 *
 * 只换**写在词表里的**，不按「听起来像」去猜：猜错一次就改坏一句正常的话，用户还不知道是谁改的。
 * 英文按整词比（`agra` 不会动 `paragraph`），中文没有词边界，按字比。长的优先，换过的不再换第二遍。
 *
 * 听错的写法要原样对上。正确写法不用列出每一种变化，这几样自动算同一个：
 * - 大小写和空格：`gamemode`、`game mode` 都是 `GameMode`
 * - 重复的词尾：SenseVoice 会把英文念重（`begingin play`、`sequencecer`），去掉重复的那截
 *   正好是词表里的词才换，所以 `singing` 这种本来就重复的词不受影响
 *
 * 全小写的词条是普通单词，不把隔开的两个词并成它：`act or wait` 不是 `actor wait`。
 */

const WORD = /[A-Za-z0-9+#]+/y
/** 整个跳过时连撇号后面那截一起跳：`we're tracing` 里的 `re` 不是单独的词 */
const WHOLE_WORD = /[A-Za-z0-9+#]+(?:['’][A-Za-z]+)*/y
const isWordChar = (char: string | undefined): boolean => !!char && /[A-Za-z0-9+#]/.test(char)
/** 只动 ASCII：`toLowerCase` 会让个别字符变长，位置就对不上了 */
const lower = (text: string): string => text.replace(/[A-Z]/g, (char) => char.toLowerCase())
const isLatin = (text: string): boolean => /^[A-Za-z0-9+#]+(?:[ -][A-Za-z0-9+#]+)*$/.test(text)
const spaced = (text: string): string => lower(text).replace(/-/g, ' ')
const joined = (text: string): string => lower(text).replace(/[ -]/g, '')

function withoutRepeats(key: string): string {
  let current = key
  for (;;) {
    const next = current.replace(/([a-z]{2,})\1/g, '$1')
    if (next === current) return current
    current = next
  }
}

export type SpeechCorrector = (text: string) => string

export function createSpeechCorrector(terms: readonly SpeechTerm[]): SpeechCorrector {
  /** 听错的英文写法 → 正确写法。空格也要对上：`re tracing` 是听错了，`retracing` 是正常单词 */
  const misheard = new Map<string, string>()
  /** 正确写法去掉空格 → 正确写法 */
  const latin = new Map<string, string>()
  /** 正确写法再去掉重复 → 正确写法 */
  const deduped = new Map<string, string>()
  /** 带中文的写法 → 正确写法 */
  const mixed = new Map<string, string>()
  let maxWords = 1

  // 后面的盖住前面的：用户自己加的排在预置后面
  for (const { term, heard } of terms) {
    for (const form of [term, ...heard]) {
      if (!isLatin(form)) {
        mixed.set(lower(form), term)
        continue
      }
      if (form === term) latin.set(joined(form), term)
      else misheard.set(spaced(form), term)
      maxWords = Math.max(maxWords, form.split(/[ -]/).length)
    }
    if (isLatin(term)) deduped.set(withoutRepeats(joined(term)), term)
  }
  const mixedForms = [...mixed.keys()].sort((a, b) => b.length - a.length)

  /** 从 `start` 这个词开始，最多往后并几个词能对上词表 */
  function matchLatin(text: string, start: number): { end: number; term: string } | null {
    const ends: number[] = []
    let at = start
    while (ends.length < maxWords) {
      WORD.lastIndex = at
      const word = WORD.exec(text)
      if (!word) break
      ends.push(at + word[0].length)
      at = ends[ends.length - 1]
      if (text[at] !== ' ' && text[at] !== '-') break
      at += 1
    }
    for (const end of ends.reverse()) {
      const form = text.slice(start, end)
      const key = joined(form)
      const wrong = misheard.get(spaced(form))
      if (wrong) return { end, term: wrong }
      const term = latin.get(key) ?? deduped.get(withoutRepeats(key))
      const merged = /[ -]/.test(form) && term === key
      if (term && !merged) return { end, term }
    }
    return null
  }

  function matchMixed(folded: string, start: number): { end: number; term: string } | null {
    for (const form of mixedForms) {
      if (!folded.startsWith(form, start)) continue
      const end = start + form.length
      // 夹着英文的写法（「c加加」），英文那一头不能是别的单词的一部分
      if (isWordChar(form[0]) && isWordChar(folded[start - 1])) continue
      if (isWordChar(form[form.length - 1]) && isWordChar(folded[end])) continue
      return { end, term: mixed.get(form)! }
    }
    return null
  }

  return (text) => {
    const folded = lower(text)
    let out = ''
    let at = 0
    while (at < text.length) {
      const wordStart = isWordChar(text[at])
      const hit = matchMixed(folded, at) ?? (wordStart ? matchLatin(text, at) : null)
      if (hit) {
        const original = text.slice(at, hit.end)
        // 全小写的词条是普通单词，句首大写之类的不用动
        out += lower(original) === hit.term ? original : hit.term
        at = hit.end
        continue
      }
      // 没对上就整个词跳过去，不能从词中间开始比
      WHOLE_WORD.lastIndex = at
      const skipped = wordStart ? WHOLE_WORD.exec(text)![0] : text[at]
      out += skipped
      at += skipped.length
    }
    return out
  }
}

let corrector: SpeechCorrector = (text) => text

/**
 * 换一份词表。应用设置读出来、改动时推过来 —— 这里不去读设置，免得识别这条线
 * 一加载就把整个设置管理拖进来。
 */
export function setSpeechTerms(terms: readonly SpeechTerm[], withGodotTerms: boolean): void {
  corrector = createSpeechCorrector([...(withGodotTerms ? GODOT_TERMS : []), ...terms])
}

/** 按当前词表改一段识别结果 */
export function correctSpeech(text: string): string {
  return corrector(text)
}
