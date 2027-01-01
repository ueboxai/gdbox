/** 语音输入的纠错词表：主进程按它改识别结果，设置页编辑它 */

export interface SpeechTerm {
  /** 正确写法 */
  term: string
  /** 语音识别会把它听成什么。空着也有用：大小写、空格和重复的词尾照样会改对 */
  heard: string[]
}

const MAX_TERMS = 1000
const MAX_LENGTH = 100

const clean = (value: unknown): string =>
  typeof value === 'string' ? value.trim().slice(0, MAX_LENGTH) : ''

/** 去掉空的、写坏的。配置文件可能被手改过，设置页交上来的也走这里 */
export function normalizeSpeechTerms(value: unknown): SpeechTerm[] {
  if (!Array.isArray(value)) return []
  return value.slice(0, MAX_TERMS).flatMap((item) => {
    const term = clean(item?.term)
    if (!term) return []
    const heard: unknown[] = Array.isArray(item.heard) ? item.heard : []
    return [{ term, heard: [...new Set(heard.map(clean).filter(Boolean))] }]
  })
}
