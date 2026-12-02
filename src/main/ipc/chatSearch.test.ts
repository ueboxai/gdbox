import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync, utimesSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { ChatSearchIndex, searchableMessagesOf, snippetAround } from './chatSearch'

let dir: string

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'chat-search-'))
})

afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

function writeSession(sid: string, messages: unknown[]): { sid: string; path: string } {
  const path = join(dir, `${sid}.json`)
  writeFileSync(path, JSON.stringify({ sid, messages }), 'utf8')
  return { sid, path }
}

describe('searchableMessagesOf', () => {
  it('只取用户和助手的文字，跳过工具进度和音视频引用', () => {
    const messages = searchableMessagesOf(
      JSON.stringify({
        messages: [
          {
            id: 'u1',
            role: 'user',
            content: [
              { type: 'text', text: '做一个跳跃' },
              { type: 'text', text: '[[uebox-media path="C:/a.mp4"]]' },
              { type: 'image_url', url: 'x' }
            ]
          },
          { id: 'a1', role: 'assistant', content: '好的', agentProcess: [{ text: '隐藏' }] },
          { id: 's1', role: 'system', content: '系统' },
          { id: 'a2', role: 'assistant', content: '   ' }
        ]
      })
    )
    expect(messages.map((m) => [m.id, m.text])).toEqual([
      ['u1', '做一个跳跃'],
      ['a1', '好的']
    ])
  })
})

describe('snippetAround', () => {
  const pick = (hit: { snippet: string; matchStart: number; matchLength: number }): string =>
    hit.snippet.slice(hit.matchStart, hit.matchStart + hit.matchLength)

  it('前面有句子开头就从句子开头起，压掉换行，命中位置对得上', () => {
    const text = `${'前'.repeat(40)}。

这个蓝图  编译
${'后'.repeat(200)}`
    const hit = snippetAround(text, text.indexOf('蓝图'), 2)
    expect(hit.snippet.startsWith('这个蓝图 编译')).toBe(true)
    expect(hit.snippet.endsWith('…')).toBe(true)
    expect(pick(hit)).toBe('蓝图')
  })

  it('找不到句子开头就从词边界起，不切半个单词', () => {
    const text = `${'word '.repeat(20)}Niagara tail`
    const hit = snippetAround(text, text.indexOf('Niagara'), 7)
    expect(hit.snippet.startsWith('…word ')).toBe(true)
    expect(pick(hit)).toBe('Niagara')
  })

  it('去掉 Markdown 符号，链接只留文字', () => {
    const text = '用 **`blueprint_apply_graph`** 写入，见 [文档](https://x.y) | 表格'
    const hit = snippetAround(text, text.indexOf('写入'), 2)
    expect(hit.snippet).toBe('用 blueprint_apply_graph 写入，见 文档 表格')
    expect(pick(hit)).toBe('写入')
  })

  it('去掉列表符号', () => {
    const text = '- 第一条\n2. 第二条 写入'
    const hit = snippetAround(text, text.indexOf('写入'), 2)
    expect(hit.snippet).toBe('第二条 写入')
  })
})

describe('ChatSearchIndex', () => {
  it('不分大小写，按对话汇总命中数，每个对话最多带三条', async () => {
    const a = writeSession(
      'a',
      Array.from({ length: 5 }, (_, i) => ({ id: `m${i}`, role: 'user', content: `Niagara ${i}` }))
    )
    const b = writeSession('b', [{ id: 'x', role: 'assistant', content: '用 niagara 做粒子' }])
    const c = writeSession('c', [{ id: 'y', role: 'user', content: '材质' }])

    const results = await new ChatSearchIndex().search([a, b, c], 'NIAGARA')

    expect(results.map((r) => [r.sid, r.hitCount, r.hits.length])).toEqual([
      ['a', 5, 3],
      ['b', 1, 1]
    ])
    expect(results[1].hits[0]).toMatchObject({ messageId: 'x', role: 'assistant' })
  })

  it('文件改过就重读，没改用缓存；文件没了不报错', async () => {
    const index = new ChatSearchIndex()
    const a = writeSession('a', [{ id: 'm', role: 'user', content: '旧的' }])
    expect(await index.search([a], '新的')).toEqual([])

    writeSession('a', [{ id: 'm', role: 'user', content: '新的内容' }])
    utimesSync(a.path, new Date(), new Date(Date.now() + 5000))
    expect((await index.search([a], '新的')).map((r) => r.sid)).toEqual(['a'])

    rmSync(a.path)
    expect(await index.search([a], '新的')).toEqual([])
  })

  it('空关键词和坏文件返回空', async () => {
    const path = join(dir, 'bad.json')
    writeFileSync(path, '{"messages": [', 'utf8')
    const index = new ChatSearchIndex()
    expect(await index.search([{ sid: 'bad', path }], '  ')).toEqual([])
    expect(await index.search([{ sid: 'bad', path }], '任何')).toEqual([])
  })
})
