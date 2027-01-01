import type { SkyLine } from './lines'

/**
 * 短指令：不问模型，直接变成指令行。
 *
 * 只认**整句就是这个意思**的说法。「往下滚，找到碰撞」里还有别的事，交给模型；
 * 认错一句比慢一秒糟得多。
 */

export type Instant = { kind: 'stop' } | { kind: 'lines'; lines: SkyLine[] }

const FILLER =
  /^(?:嗯|呃|那个|好的?|行|麻烦|请|帮我|给我|你|please)+|(?:一下子?|吧|啊|呀|了|哈|谢谢|please)+$/g

function normalize(text: string): string {
  let out = text.toLowerCase().replace(/[\p{P}\p{S}\s]+/gu, '')
  // 「帮我保存一下吧」两头都要剥，剥到不变为止
  for (let last = ''; last !== out; ) {
    last = out
    out = out.replace(FILLER, '')
  }
  return out
}

const press = (chord: string): SkyLine[] => [{ do: 'press', chord }]
/** 撤的是 Godot 里的操作。最前面的可能是别的程序，切不过去就不按 */
const undo = (): SkyLine[] => [{ do: 'focus', app: 'Godot' }, ...press('ctrl+z')]
const scroll = (direction: 'up' | 'down', pages: number): SkyLine[] => [
  { do: 'scroll', direction, pages }
]

const LINES: [RegExp, () => SkyLine[]][] = [
  [/^(?:往|向)?下(?:滚动?|翻)(?:一?页|点|一点)?$|^scrolldown$/, () => scroll('down', 1)],
  [/^(?:往|向)?上(?:滚动?|翻)(?:一?页|点|一点)?$|^scrollup$/, () => scroll('up', 1)],
  [/^保存$|^存盘$|^save$/, () => press('ctrl+s')],
  [/^全部保存$|^保存全部$|^saveall$/, () => [{ do: 'godot', tool: 'editor_save_all', args: {} }]],
  [/^撤销$|^撤回$|^撤回刚才(?:那|这)一?步$|^undo$/, undo],
  [/^擦掉$|^清掉$|^清除标记$|^把?(?:标记|圈)(?:都)?(?:擦|清)掉$|^clear$/, () => [{ do: 'erase' }]]
]

const STOP =
  /^(?:停|停下|停下来|停止|停手|别动|别做|别弄|不要做|算|取消|等等|等一等|先停|先停下|stop|cancel|wait)$/

export function instant(text: string): Instant | undefined {
  // 「算了」去掉语气词后剩「算」，「停一下」剩「停」
  const said = normalize(text)
  if (STOP.test(said)) return { kind: 'stop' }
  const hit = LINES.find(([pattern]) => pattern.test(said))
  return hit && { kind: 'lines', lines: hit[1]() }
}
