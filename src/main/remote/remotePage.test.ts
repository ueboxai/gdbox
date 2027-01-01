import { describe, expect, it } from 'vitest'

import { REMOTE_PAGE_HTML } from './remotePage'

describe('远程控制页面', () => {
  it('内联脚本能解析（整页是字符串，改坏了不会有编译错误）', () => {
    const script = /<script>([\s\S]*)<\/script>/.exec(REMOTE_PAGE_HTML)?.[1] ?? ''
    expect(script.length).toBeGreaterThan(1000)
    expect(() => new Function(script)).not.toThrow()
  })

  it('参考板的提问只说去电脑上选，不给提交和跳过；普通提问照给', () => {
    const script = /<script>([\s\S]*)<\/script>/.exec(REMOTE_PAGE_HTML)?.[1] ?? ''
    const source = /function questionCard\(item\) \{[\s\S]*?\n {2}\}\n/.exec(script)?.[0] ?? ''
    type Node = { text?: string; children: Node[]; appendChild: (child: Node) => void }
    const el = (_tag: string, attrs: { text?: string } | null, kids: Node[] = []): Node => {
      const children = [...kids]
      return { text: attrs?.text, children, appendChild: (child) => void children.push(child) }
    }
    const labels = { question: '问', submit: '提交', skip: '跳过', onComputer: '去电脑' }
    const card = new Function('el', 'state', 'T', 'act', `${source}; return questionCard`)(
      el,
      { scope: 'operate' },
      labels,
      () => undefined
    ) as (item: unknown) => Node
    const texts = (node: Node): (string | undefined)[] => [
      node.text,
      ...node.children.flatMap(texts)
    ]
    const ask = (extra: object): (string | undefined)[] =>
      texts(card({ toolCallId: 'q', questions: [{ question: '选哪个', options: [], ...extra }] }))

    expect(ask({ referenceBoard: { title: '参考', items: [] } })).toContain('去电脑')
    expect(ask({ referenceBoard: { title: '参考', items: [] } })).not.toContain('提交')
    expect(ask({ referenceBoard: { title: '参考', items: [] } })).not.toContain('跳过')
    expect(ask({})).toEqual(expect.arrayContaining(['提交', '跳过']))
    expect(ask({})).not.toContain('去电脑')
  })

  it('认得中转路径，局域网路径不当中转', () => {
    const script = /<script>([\s\S]*)<\/script>/.exec(REMOTE_PAGE_HTML)?.[1] ?? ''
    const pattern = /var relayMatch = (\/.*\/)\.exec/.exec(script)?.[1] ?? ''
    const regex = new Function(`return ${pattern}`)() as RegExp
    expect(regex.exec('/relay/h/host_abcdefghijklmnopqrstuvwxyz/')?.[1]).toBe(
      'host_abcdefghijklmnopqrstuvwxyz'
    )
    expect(regex.exec('/')).toBeNull()
  })
})
