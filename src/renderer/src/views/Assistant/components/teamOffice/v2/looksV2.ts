/**
 * 认得出模型的队员：照那家的看板娘画成 Q 版美少女 —— 大眼睛带睫毛、刘海和鬓发包着脸、
 * 各自的裙子和配件（耳朵、角、尾巴、帽子）。不画各家 logo。
 *
 * 坐标和 drawV2 里的人一致：朝右，x 0..12；头 y -1..9，身子 y 10..14，
 * 站着脚底 y 25，坐下 y 21。身后的东西（尾巴、翅膀、后头发）在小 x 那边。
 * 手臂还是 drawV2 的 arms() 画，袖子颜色取 `sleeve`，戴手套的手取 `glove`。
 *
 * 会动的部分都只看 `Pose.t`（秒）：同一个 t 画出来是同一帧。
 */

import type { ModelLook } from '../modelLook'
import { C } from './artV2'
import type { Body } from './drawV2'

type Paint = Body['P']
type Tone = [string, string, string]

interface Girl {
  /** 发色：[主色, 高光, 暗部] */
  hair: Tone
  cut: 'long' | 'twin' | 'side' | 'braid' | 'short' | 'bob'
  /** 卷发：后面的头发一缕一缕往外翻 */
  wavy?: boolean
  /** 渐变发：中段、发梢 */
  mid?: string
  tips?: string
  /** 挑染（双马尾上的几道） */
  streak?: string
  /** 呆毛 */
  ahoge?: boolean
  /** 瞳色：[远眼, 近眼]（异色瞳就两个不一样） */
  eyes: [string, string]
  /** 上衣 [亮, 中, 暗] */
  top: Tone
  /** 袖子 [亮, 中, 暗]，arms() 用 */
  sleeve: Tone
  /** 手套颜色。不戴就是肤色 */
  glove?: string
  /** 裙子 [主色, 暗部, 裙边] */
  skirt: Tone
  skirtLen: 'mini' | 'knee' | 'long' | 'pencil'
  /** 裙边下面再露一行衬裙的褶边：[亮, 暗]，一格亮一格暗 */
  hem?: [string, string]
  /** 裙子正面的一条拼片：[x, 宽, 颜色] */
  panel?: [number, number, string]
  /** 腿：[袜子 / 腿, 暗部] */
  legs: [string, string]
  /** 远的那条腿另一种颜色（不成对的袜子） */
  farLegs?: [string, string]
  /** 脚踝那几行另一种颜色（短袜、袜套） */
  socks?: string
  farSocks?: string
  shoe: string
  /** 厚底：鞋面往上挪一行，最下面一行是鞋底 */
  sole?: string
  /** 露腰：上衣只到 y 12 */
  crop?: boolean
  /** 身后：尾巴、翅膀 */
  back?: (P: Paint, g: Pose) => void
  /** 上衣、裙子上的装饰 */
  dress?: (P: Paint, g: Pose, skirtTop: number, skirtEnd: number) => void
  /** 头上的：耳朵、角、帽子、发卡 */
  head?: (H: Paint, g: Pose) => void
}

export interface Pose {
  seated: boolean
  /** 走路相位 0..3，不在走为 -1 */
  walk: number
  closed: boolean
  talking: boolean
  /** 头的偏移（探身、打瞌睡） */
  dx: number
  dy: number
  /** 秒。头发、尾巴、耳朵、翅膀跟着它动 */
  t: number
  /** 每个人错开一点，别一屋子人同一拍 */
  seed: number
}

const INK = '#2b1d1a'
const LASH = '#3a2630'
const WHITE = '#ffffff'
const GOLD = '#f2d06a'
const BLUSH = '#f29a9a'
const MOUTH = '#c47866'

/** 头发、裙摆跟着步子甩：-1 往后、1 往前。站着时隔几秒被风带一下 */
function swayOf(g: Pose): number {
  if (g.walk >= 0) return [-1, 0, 1, 0][g.walk]!
  return Math.sin(g.t * 1.3 + g.seed) > 0.86 ? -1 : 0
}

/** 尾巴摇：-1 / 0 / 1。睡着（闭眼低头）时不摇 */
function wagOf(g: Pose, speed: number): number {
  if (g.dy > 0) return 0
  return Math.round(Math.sin(g.t * speed + g.seed * 2))
}

/** 耳朵抖一下：隔几秒抖 0.2 秒 */
function twitching(g: Pose): boolean {
  return (g.t + g.seed * 1.7) % 4.3 < 0.2
}

/** 尾巴、翅膀：坐着时落到地面以下的不画 */
function parts(P: Paint, g: Pose, list: [number, number, number, number, string][]): void {
  const floor = g.seated ? 22 : 26
  for (const [x, y, w, h, color] of list) {
    const clipped = Math.min(h, floor - y)
    if (clipped > 0) P(x, y, w, clipped, color)
  }
}

/** 尖耳朵（猫 / 狐）。tall 多一格；抖的时候近的那只往下压一格 */
function ears(H: Paint, g: Pose, c: string, inner: string, tall: boolean): void {
  const up = tall ? 1 : 0
  H(1, -2, 4, 1, c)
  H(1, -3 - up, 3, 1 + up, c)
  H(1, -4 - up, 2, 1, c)
  H(1, -5 - up, 1, 1, c)
  H(2, -3 - up, 1, 1 + up, inner)
  const d = twitching(g) ? 1 : 0
  H(8, -2, 4, 1, c)
  H(9, -3 - up + d, 3, 1 + up, c)
  H(10, -4 - up + d, 2, 1, c)
  H(11, -5 - up + d, 1, 1, c)
  H(10, -3 - up + d, 1, 1 + up, inner)
}

/** 女仆头饰：一条白发带，上面一排小褶 */
function frill(H: Paint): void {
  H(3, -2, 7, 1, WHITE)
  for (const x of [3, 5, 7, 9]) H(x, -3, 1, 1, WHITE)
  H(2, -1, 1, 1, '#d8d8e4')
}

export const LOOKS: Record<ModelLook, Girl> = {
  // 橙色长发、鬓边一朵橙花配黑缎带、奶白披肩、黑束腰、奶白长裙压橙黑两色拼片、白短靴
  claude: {
    hair: ['#e8752a', '#f9a763', '#b4531a'],
    cut: 'long',
    eyes: ['#c98a3a', '#c98a3a'],
    top: ['#fffaf0', '#f3e8d4', '#d8c6a6'],
    sleeve: ['#fffaf0', '#f3e8d4', '#d8c6a6'],
    skirt: ['#f3e8d4', '#d8c6a6', '#241c20'],
    skirtLen: 'long',
    hem: ['#fffaf0', '#e4d6ba'],
    panel: [7, 2, '#e8752a'],
    legs: ['#f3ece0', '#d8ccb6'],
    shoe: '#f3ece0',
    dress: (P, g, top, end) => {
      // 披肩搭在肩上，胸前黑领巾
      P(2, 10, 9, 2, '#fffaf0')
      P(2, 11, 2, 1, '#d8c6a6')
      P(3, 12, 1, 1, '#e8752a')
      P(6, 10, 2, 1, '#e8752a')
      P(6, 11, 2, 2, INK)
      // 黑束腰 + 一粒金扣
      P(4, 13, 5, 2, '#241c20')
      P(7, 13, 1, 1, GOLD)
      if (!g.seated) {
        // 后摆翻出黑里子，腰间垂一条黑缎带
        P(1, top + 4, 3, end - top - 6, '#241c20')
        P(2, top + 5, 1, 1, '#e8752a')
        P(9, top + 1, 1, 4, '#241c20')
        P(9, top + 5, 1, 1, GOLD)
      }
    },
    head: (H) => {
      // 橙花：四瓣一芯
      H(9, -2, 2, 1, '#f9a763')
      H(8, -1, 4, 1, '#f08a3a')
      H(9, 0, 2, 1, '#f9a763')
      H(9, -1, 2, 1, GOLD)
      // 黑缎带和米色流苏
      H(11, 1, 1, 3, INK)
      H(12, 2, 1, 2, INK)
      H(11, 4, 1, 2, '#f3e8d4')
    }
  },
  // 白色长卷发、淡紫龙角、龙翼龙尾、无袖白长裙高开衩、白高跟
  gpt: {
    hair: ['#ecebf6', '#ffffff', '#b9b3d6'],
    cut: 'long',
    wavy: true,
    ahoge: true,
    eyes: ['#8a7ad8', '#8a7ad8'],
    top: ['#ffffff', '#f4f2fa', '#cdc8e0'],
    sleeve: ['#ffffff', '#f4f2fa', '#cdc8e0'],
    skirt: ['#f4f2fa', '#cdc8e0', '#ffffff'],
    skirtLen: 'long',
    hem: ['#ffffff', '#d6d0ec'],
    legs: [C.skinA, C.skinAShade],
    shoe: '#e2def2',
    back: (P, g) => {
      const w = '#cfc4f0'
      const lite = '#e2dbf8'
      const bone = '#9a8fd0'
      // 龙翼：翼骨从肩后斜上去，翼膜三片往下垂。扇的时候整片上下一格
      const f = g.dy > 0 ? 1 : Math.round(Math.sin(g.t * 2.2 + g.seed))
      const y = 6 + f
      parts(P, g, [
        [-4, y, 5, 1, bone],
        [-5, y + 1, 1, 1, bone],
        [-5, y + 1, 6, 2, w],
        [-5, y + 3, 5, 2, w],
        [-4, y + 5, 4, 2, w],
        [-3, y + 7, 2, 1, w],
        [-3, y + 1, 1, 6, bone],
        [-1, y + 1, 1, 5, bone],
        [-5, y + 2, 2, 1, lite],
        [-2, y + 2, 1, 3, lite]
      ])
      // 龙尾：粗粗的一条拖到地上，尾尖往上卷
      const t = '#e2def2'
      const wag = g.seated ? 0 : wagOf(g, 1.6)
      const top = g.seated ? 13 : 17
      parts(P, g, [
        [1, top, 2, 3, t],
        [-1, top + 2, 3, 3, t],
        [-3 + wag, top + 4, 3, 3, t],
        [-5 + wag, top + 6, 3, 2, t],
        [-6 + Math.max(wag, 0), top + 5, 1, 2, t],
        [-1, top + 2, 1, 1, bone],
        [-3 + wag, top + 4, 1, 1, bone],
        [-5 + wag, top + 6, 1, 1, bone],
        [0, top + 4, 1, 1, WHITE],
        [-2 + wag, top + 6, 1, 1, WHITE]
      ])
    },
    dress: (P, g, top, end) => {
      // 立领、胸前一串扣、腰间一朵绳结
      P(5, 10, 3, 1, '#cdc8e0')
      P(7, 11, 1, 2, '#b9b3d6')
      P(4, 14, 5, 1, '#cdc8e0')
      P(8, 14, 1, 1, '#a79bd6')
      // 开衩露一截腿
      if (!g.seated && g.walk < 0) {
        P(7, top + 4, 2, end - top - 5, C.skinA)
        P(7, top + 4, 1, end - top - 5, C.skinAShade)
      }
    },
    head: (H) => {
      // 一对往上弯的龙角：根粗尖细
      const hc = '#c3b6ec'
      const hs = '#8f82c6'
      H(2, -2, 2, 2, hc)
      H(1, -4, 2, 2, hc)
      H(2, -6, 1, 2, hc)
      H(2, -1, 2, 1, hs)
      H(1, -3, 2, 1, hs)
      H(9, -2, 2, 2, hc)
      H(10, -4, 2, 2, hc)
      H(10, -6, 1, 2, hc)
      H(9, -1, 2, 1, hs)
      H(10, -3, 2, 1, hs)
      // 鬓边的白色绳结花
      H(10, 2, 2, 2, WHITE)
      H(10, 3, 1, 1, '#b9b3d6')
    }
  },
  // 蓝紫渐变长卷发、猫耳猫尾、四芒星发卡、异色瞳、露腰短上衣配紫腰封、白袜套、厚底鞋
  gemini: {
    hair: ['#5b63d8', '#8f8cf0', '#3c41a8'],
    cut: 'long',
    wavy: true,
    ahoge: true,
    mid: '#8a6ae0',
    tips: '#d58ae8',
    eyes: ['#d8506e', '#e8b830'],
    top: ['#5a50b0', '#2a2458', '#1c1840'],
    sleeve: ['#ffffff', '#f0eefa', '#2a2458'],
    skirt: ['#2a2458', '#1c1840', '#ffffff'],
    skirtLen: 'mini',
    crop: true,
    legs: [C.skinA, C.skinAShade],
    socks: '#f6f4fc',
    shoe: '#2a2458',
    sole: '#8aa6f4',
    back: (P, g) => {
      // 毛茸茸的猫尾：蓝到紫，尾尖往上翘
      const wag = g.seated ? 0 : wagOf(g, 3)
      const top = g.seated ? 12 : 15
      parts(P, g, [
        [1, top + 1, 2, 2, '#5b63d8'],
        [-1, top + 2, 3, 2, '#5b63d8'],
        [-3, top, 3, 4, '#6f68dc'],
        [-4 + wag, top - 3, 3, 4, '#8a6ae0'],
        [-4 + wag, top - 5, 2, 2, '#b07ae4'],
        [-3 + wag, top - 6, 2, 1, '#d58ae8'],
        [-3, top + 1, 1, 2, '#8f8cf0']
      ])
    },
    dress: (P, g) => {
      // 胸前白色菱形、紫腰封、一颗四芒星
      P(6, 10, 2, 2, WHITE)
      P(3, 12, 7, 1, '#8a5ae0')
      P(7, 12, 1, 1, '#9fe0f0')
      if (!g.seated) {
        // 裙子侧面垂下的长飘带
        P(3, 16, 1, 5, '#2a2458')
        P(3, 21, 1, 1, GOLD)
        P(10, 16, 1, 4, '#2a2458')
        P(10, 20, 1, 1, '#9fe0f0')
      }
    },
    head: (H, g) => {
      ears(H, g, '#5b63d8', '#f2a6c8', false)
      // 丸子头：耳朵后面各一个
      H(-1, 0, 2, 2, '#5b63d8')
      H(-1, 0, 1, 1, '#8f8cf0')
      // 四芒星发卡
      H(10, 0, 1, 3, '#9fe0f0')
      H(9, 1, 3, 1, GOLD)
      H(10, 1, 1, 1, WHITE)
    }
  },
  // 金色长卷双马尾扎黑蝴蝶结、头侧一对小蝙蝠翼、黑金小皇冠、红里子立领、黑色哥特长裙金边红衬裙、黑丝高跟
  grok: {
    hair: ['#f0c650', '#fbe6a0', '#c8942a'],
    cut: 'twin',
    wavy: true,
    ahoge: true,
    tips: '#fbe6a0',
    eyes: ['#3a7ad8', '#3a7ad8'],
    top: ['#4a3a40', '#241c20', '#140e12'],
    sleeve: ['#4a3a40', '#241c20', '#140e12'],
    skirt: ['#241c20', '#140e12', '#c8a050'],
    skirtLen: 'long',
    hem: ['#4a444c', '#2e2a32'],
    legs: ['#4a3430', '#34241f'],
    shoe: '#140e12',
    dress: (P, g, top, end) => {
      // 立领：外黑里红，领口一个黑蝴蝶结
      P(3, 9, 2, 2, '#241c20')
      P(4, 10, 2, 1, '#b8263a')
      P(8, 9, 2, 2, '#241c20')
      P(8, 10, 1, 1, '#b8263a')
      P(6, 10, 2, 1, INK)
      // 露肩：胸口一道白蕾丝，下面是黑胸衣
      P(4, 11, 5, 1, C.skinA)
      P(4, 12, 5, 1, WHITE)
      // 腰上的金环和金链
      P(4, 14, 5, 1, '#c8a050')
      P(7, 13, 1, 1, GOLD)
      if (!g.seated) {
        // 前短后长：前面掀开露出红衬裙和腿
        P(6, top + 4, 5, end - top - 6, '#b8263a')
        P(6, top + 4, 1, end - top - 6, '#8a1c2c')
        P(7, top + 5, 3, end - top - 5, '#4a3430')
        P(7, top + 5, 1, end - top - 5, '#34241f')
        // 裙面上的金环挂饰和金线花纹
        P(4, top + 2, 1, 2, GOLD)
        P(2, end - 4, 2, 1, '#c8a050')
        P(10, top + 1, 1, 3, '#c8a050')
      }
    },
    head: (H, g) => {
      // 黑金小皇冠，中间一颗红宝石
      H(4, -3, 5, 1, '#241c20')
      H(4, -4, 1, 1, GOLD)
      H(6, -4, 1, 1, GOLD)
      H(8, -4, 1, 1, GOLD)
      H(4, -3, 5, 1, '#c8a050')
      H(6, -3, 1, 1, '#c02a3c')
      // 扎马尾的黑蝴蝶结
      H(-2, -1, 3, 2, INK)
      H(-1, -2, 1, 1, INK)
      H(11, -1, 3, 2, INK)
      H(12, -2, 1, 1, INK)
      // 头侧的小蝙蝠翼：抖的时候近的那只收一格
      const d = twitching(g) ? 1 : 0
      H(-3, 1, 2, 1, '#4a2a44')
      H(-4, 2, 3, 1, '#4a2a44')
      H(-4, 3, 1, 1, '#4a2a44')
      H(-2, 3, 1, 1, '#4a2a44')
      H(13, 1 + d, 2, 1, '#4a2a44')
      H(13, 2 + d, 3 - d, 1, '#4a2a44')
      H(13, 3 + d, 1, 1, '#4a2a44')
      // 小虎牙
      if (g.talking) H(8, 8, 1, 1, WHITE)
    }
  },
  // 蓝色长卷发发梢泛青、女仆头饰、鲸鳍耳、藏青女仆裙配白围裙、白裤袜、鲸尾
  deepseek: {
    hair: ['#2f5aa8', '#5a86d6', '#1e3c78'],
    cut: 'long',
    wavy: true,
    ahoge: true,
    mid: '#3f7ac8',
    tips: '#6ab8e8',
    eyes: ['#3a8ad8', '#3a8ad8'],
    top: ['#3a4684', '#232c52', '#161c38'],
    sleeve: ['#3a4684', '#232c52', '#161c38'],
    skirt: ['#232c52', '#161c38', '#c8a868'],
    skirtLen: 'long',
    hem: [WHITE, '#d0d4ea'],
    panel: [5, 5, '#4a6ac0'],
    legs: ['#f6f6fa', '#d8d8e4'],
    shoe: '#1c2448',
    back: (P, g) => {
      // 鲸尾：从裙子后面伸出来往上翘，尾鳍分两叉。慢慢地摆
      const t = '#2a3564'
      const lite = '#4a5a94'
      const wag = g.seated ? 0 : wagOf(g, 1.4)
      const top = g.seated ? 12 : 17
      parts(P, g, [
        [1, top + 2, 2, 3, t],
        [-1, top + 1, 3, 3, t],
        [-3, top - 1 + wag, 3, 3, t],
        [-5, top - 3 + wag, 3, 2, t],
        [-6, top - 4 + wag, 2, 1, t],
        [-3, top - 3 + wag, 2, 1, t],
        [-2, top - 4 + wag, 1, 1, t],
        [-1, top + 1, 2, 1, lite],
        [-3, top - 1 + wag, 2, 1, lite]
      ])
    },
    dress: (P, g, top, end) => {
      // 白领子 + 黑领结 + 胸前一片白 + 肩上的荷叶边
      P(4, 10, 5, 1, WHITE)
      P(6, 11, 2, 1, INK)
      P(7, 11, 1, 1, '#3aa0d8')
      P(6, 12, 3, 1, '#f8f6f0')
      P(2, 10, 2, 1, WHITE)
      // 白围裙：腰上系着，下摆一圈荷叶边；背后一个大蝴蝶结
      P(5, 13, 5, 2, '#f8f6f0')
      P(2, 13, 2, 2, WHITE)
      P(1, 14, 1, 2, WHITE)
      if (!g.seated) {
        P(5, top, 5, 4, '#f8f6f0')
        P(4, top + 1, 1, 3, WHITE)
        P(5, top + 4, 5, 1, WHITE)
        P(7, top + 2, 1, 1, '#2a3564')
        // 裙摆两侧的小金蝴蝶结
        P(2, end - 4, 1, 1, '#c8a868')
      } else {
        P(5, top, 6, 1, '#f8f6f0')
      }
    },
    head: (H, g) => {
      frill(H)
      // 鲸鳍耳：从鬓边往后平伸，底下一道白。抖的时候往下耷拉一格
      const d = twitching(g) ? 1 : 0
      H(-2, 3 + d, 4, 1, '#232c52')
      H(-3, 4 + d, 4, 1, '#232c52')
      H(-2, 5 + d, 3, 1, '#e8eaf6')
      // 鬓边的小蓝蝴蝶结和白发带
      H(1, 2, 2, 1, '#3aa0d8')
      H(11, 1, 1, 2, '#3aa0d8')
      H(12, 2, 1, 3, WHITE)
    }
  },
  // 蓝紫长卷发加一条搭在胸前的麻花辫、歪戴的小圆帽、白旗袍配藏青披帛、蓝裙白褶边、白手套
  qwen: {
    hair: ['#6f86e6', '#a3b4f6', '#4a5cc0'],
    cut: 'braid',
    wavy: true,
    eyes: ['#6a6ad8', '#6a6ad8'],
    top: ['#ffffff', '#eef0fa', '#c8cce8'],
    sleeve: ['#3a3a84', '#2a2a66', '#1c1c4a'],
    glove: WHITE,
    skirt: ['#5a70d0', '#3a4cb0', '#d8c48a'],
    skirtLen: 'long',
    hem: [WHITE, '#c8cce8'],
    panel: [5, 4, '#f4f4fc'],
    legs: [C.skinA, C.skinAShade],
    shoe: '#2a2a66',
    dress: (P, g, top, end) => {
      // 立领盘扣、金项饰
      P(5, 10, 3, 1, WHITE)
      P(6, 11, 1, 1, GOLD)
      P(7, 12, 1, 1, '#6f86e6')
      // 蓝腰带，前面打一个大蝴蝶结
      P(4, 14, 5, 1, '#6f86e6')
      P(8, 13, 2, 3, '#8ea0f4')
      P(9, 14, 1, 1, WHITE)
      // 披帛：搭在后背和臂弯，金色回纹边
      P(1, 11, 3, g.seated ? 5 : 9, '#2a2a66')
      P(2, 10, 2, 1, '#2a2a66')
      P(1, 11, 1, g.seated ? 5 : 9, '#1c1c4a')
      if (!g.seated) {
        P(1, 20, 3, 1, '#d8c48a')
        // 腰间垂下的蓝流苏
        P(9, top + 1, 1, 3, '#d8c48a')
        P(9, top + 4, 1, 2, '#8ea0f4')
        P(4, end - 3, 1, 1, '#d8c48a')
      }
    },
    head: (H) => {
      // 小圆帽歪戴在前额一侧：藏青帽身、白褶边、垂一条蓝流苏
      H(6, -4, 4, 1, '#2a2a66')
      H(5, -3, 6, 2, '#2a2a66')
      H(6, -4, 2, 1, '#3a3a84')
      H(5, -1, 7, 1, WHITE)
      H(11, -2, 1, 1, WHITE)
      H(8, -3, 1, 1, GOLD)
      H(12, 0, 1, 3, '#8ea0f4')
      // 耳后的麻花盘发
      H(1, 1, 2, 1, '#a3b4f6')
    }
  },
  // 银白长卷发发梢泛蓝、女仆头饰、月牙和三棱镜发卡、星空披风、藏青束腰、白裙、白裤袜
  kimi: {
    hair: ['#e4e4f2', '#ffffff', '#b0b2cc'],
    cut: 'long',
    wavy: true,
    tips: '#b8cef0',
    eyes: ['#8c94c8', '#8c94c8'],
    top: ['#ffffff', '#f0f0f6', '#c8c8d8'],
    sleeve: ['#ffffff', '#f0f0f6', '#c8c8d8'],
    skirt: ['#f6f6fa', '#d8d8e4', '#2a2c5a'],
    skirtLen: 'long',
    hem: [WHITE, '#d0d0e0'],
    legs: ['#f6f6fa', '#d8d8e4'],
    shoe: '#1c1e44',
    dress: (P, g, top, end) => {
      // 高领荷叶边、藏青领结
      P(5, 10, 3, 1, WHITE)
      P(6, 11, 2, 1, '#2a2c5a')
      // 藏青束腰，两粒银扣
      P(4, 12, 5, 3, '#2a2c5a')
      P(6, 12, 1, 1, '#d8d8e4')
      P(6, 14, 1, 1, '#d8d8e4')
      // 星空披风：从肩上披到身后，金边，上面几颗星
      const fall = g.seated ? 6 : 11
      P(1, 10, 3, fall, '#2a2c5a')
      P(0, 12, 1, fall - 3, '#2a2c5a')
      P(1, 10, 1, fall, '#1c1e44')
      P(9, 10, 2, 3, '#2a2c5a')
      P(2, 13, 1, 1, GOLD)
      P(10, 11, 1, 1, GOLD)
      if (!g.seated) {
        P(1, 17, 1, 1, WHITE)
        P(2, 19, 1, 1, GOLD)
        P(0, 21, 4, 1, '#d8c48a')
        // 腰上挂的长笛和一段彩虹
        P(9, top, 1, 6, '#c8c8d8')
        P(8, top + 2, 1, 1, '#e8606a')
        P(8, top + 3, 1, 1, GOLD)
        P(8, top + 4, 1, 1, '#5a9ae0')
        // 琴键裙边
        for (let x = 4; x < 11; x += 2) P(x, end - 2, 1, 1, WHITE)
      }
    },
    head: (H) => {
      frill(H)
      // 月牙
      H(9, -3, 2, 1, '#d8d8e4')
      H(10, -2, 1, 1, '#d8d8e4')
      // 三棱镜：黑三角，折出一道彩虹
      H(10, -1, 1, 1, INK)
      H(9, 0, 3, 1, INK)
      H(12, -1, 1, 1, '#e8606a')
      H(13, -1, 1, 1, GOLD)
      H(12, 0, 1, 1, '#5ac878')
      H(13, 0, 1, 1, '#5a9ae0')
      // 藏青蝴蝶结
      H(11, 1, 2, 2, '#2a2c5a')
      H(12, 3, 1, 2, '#c8c8d8')
    }
  },
  // 黑色长直发、狐耳狐尾、推到额头上的眼罩、白衬衫黑束腰、黑白长裙灰褶边、白短靴
  glm: {
    hair: ['#1e1a24', '#3c3646', '#100e14'],
    cut: 'long',
    eyes: ['#5a5868', '#5a5868'],
    top: ['#ffffff', '#f0f0f4', '#c8c8d0'],
    sleeve: ['#ffffff', '#f0f0f4', '#c8c8d0'],
    skirt: ['#26222c', '#16141a', '#c8c8d0'],
    skirtLen: 'long',
    hem: ['#8a8698', '#5a5666'],
    panel: [6, 3, '#f4f4f6'],
    legs: ['#f4f4f6', '#d0d0d8'],
    shoe: '#f4f4f6',
    back: (P, g) => {
      // 大狐尾：黑的，尾尖一大截白，蓬蓬地垂在身后
      const t = '#26222c'
      const fur = '#3c3646'
      const tip = '#f0eef4'
      const wag = g.seated ? 0 : wagOf(g, 2)
      const top = g.seated ? 10 : 13
      parts(P, g, [
        [1, top, 2, 3, t],
        [-1, top + 1, 3, 4, t],
        [-3, top + 2, 4, 5, t],
        [-5 + wag, top + 4, 4, 4, t],
        [-5 + wag, top + 8, 5, 2, tip],
        [-4 + wag, top + 10, 4, 1, tip],
        [-3 + wag, top + 11, 2, 1, tip],
        [-6 + Math.max(wag, 0), top + 6, 1, 3, t],
        [-2, top + 3, 1, 3, fur],
        [-4 + wag, top + 5, 1, 2, fur],
        [-4 + wag, top + 7, 1, 1, tip]
      ])
    },
    dress: (P, g, top, end) => {
      // 黑领结、胸前荷叶边、黑束腰和银链
      P(5, 10, 4, 1, INK)
      P(6, 11, 2, 1, '#3a5a9a')
      P(7, 12, 1, 1, '#c8c8d0')
      P(4, 13, 5, 2, '#16141a')
      P(8, 14, 1, 1, '#c8c8d0')
      // 泡泡袖口的黑边
      P(2, 12, 2, 1, '#16141a')
      if (!g.seated) {
        // 白拼片上的黑十字纹、腰间垂下的蓝流苏
        P(7, end - 5, 1, 2, INK)
        P(6, end - 4, 3, 1, INK)
        P(9, top + 1, 1, 4, '#16141a')
        P(9, top + 5, 1, 1, '#3a5a9a')
      }
    },
    head: (H, g) => {
      ears(H, g, '#26222c', '#f0eef4', true)
      // 推到额头上的眼罩：黑底白褶边，画着闭着的眼
      H(3, 0, 7, 2, '#16141a')
      H(3, -1, 7, 1, WHITE)
      H(4, 1, 2, 1, '#8a8698')
      H(7, 1, 2, 1, '#8a8698')
      // 鬓边的银铃
      H(11, 2, 1, 2, INK)
      H(11, 4, 1, 2, '#c8c8d0')
      H(11, 4, 1, 1, WHITE)
    }
  },
  // 橙色短卷发发梢泛粉、奶白报童帽配粉帽带和蝴蝶结、奶白长外套粉里子、粉色挂绳、格子铅笔裙开衩、白短袜、粉白球鞋
  minimax: {
    hair: ['#f08a5a', '#fbb890', '#c8603a'],
    cut: 'short',
    wavy: true,
    tips: '#f47a9a',
    eyes: ['#e0505a', '#e0505a'],
    top: ['#ffffff', '#f8f4f0', '#dcd4cc'],
    sleeve: ['#fffaf2', '#f2e8da', '#f2889c'],
    skirt: ['#c8a888', '#a88868', '#a88868'],
    skirtLen: 'pencil',
    legs: [C.skinA, C.skinAShade],
    socks: WHITE,
    shoe: '#fffaf2',
    sole: '#f2889c',
    back: (P, g) => {
      // 外套后摆：奶白面、粉里子，走起来往后飘
      if (g.seated) return
      const s = swayOf(g)
      parts(P, g, [
        [1, 15, 2, 5, '#f2e8da'],
        [0 + s, 17, 2, 4, '#f2e8da'],
        [0 + s, 20, 2, 1, '#f2889c'],
        [1, 15, 1, 5, '#d6c8b4']
      ])
    },
    dress: (P, g, top, end) => {
      // 奶白外套敞着：后背和前襟各一片，中间露白衬衫
      P(2, 10, 3, 5, '#f2e8da')
      P(2, 10, 1, 5, '#d6c8b4')
      P(9, 10, 1, 5, '#fffaf2')
      // 翻领上一道粉边
      P(5, 10, 1, 2, '#f2889c')
      // 黑颈圈、粉挂绳挂着工牌
      P(6, 10, 2, 1, INK)
      P(7, 11, 1, 2, '#f2889c')
      P(7, 13, 2, 1, WHITE)
      // 粉腰带和金扣
      P(4, 14, 5, 1, '#f2889c')
      P(6, 14, 1, 1, GOLD)
      if (!g.seated) {
        // 格子：横竖各几道深线
        for (let y = top + 2; y < end - 1; y += 2) P(4, y, 6, 1, '#b89878')
        P(6, top + 1, 1, end - top - 2, '#b89878')
        // 侧面开衩露出粉衬里
        P(8, top + 3, 1, end - top - 3, '#f2889c')
        P(9, top + 3, 1, end - top - 3, '#5a3a34')
        // 袜口一圈粉
        P(4, 22, 2, 1, '#f2889c')
        P(7, 22, 2, 1, '#f2889c')
      }
    },
    head: (H) => {
      // 报童帽：鼓鼓的帽身往后塌，前面一截帽檐，粉帽带上一个蝴蝶结
      const cream = '#f6f0e8'
      const shade = '#dcd0c0'
      H(3, -5, 6, 1, cream)
      H(1, -4, 10, 2, cream)
      H(0, -2, 12, 1, cream)
      H(1, -4, 2, 2, shade)
      H(0, -2, 2, 1, shade)
      H(1, -1, 11, 1, '#f2889c')
      H(9, 0, 4, 1, cream)
      H(12, 0, 2, 1, shade)
      H(1, -1, 2, 2, '#e0607a')
      H(0, 0, 1, 1, '#e0607a')
      // 翘出帽子的几缕头发
      H(-1, 1, 1, 1, '#f08a5a')
      H(12, -3, 1, 1, '#f08a5a')
      // 粉色耳坠
      H(2, 7, 1, 2, '#f2889c')
    }
  },
  // 银白长双马尾带橙色挑染、白兜帽上一对兔耳、橙色机能外套、黑百褶裙、一黑一白过膝袜、橙白球鞋
  mimo: {
    hair: ['#e6e2e0', '#ffffff', '#b8b0ac'],
    cut: 'twin',
    wavy: true,
    ahoge: true,
    streak: '#f07a1e',
    eyes: ['#f08a1e', '#f08a1e'],
    top: ['#ffffff', '#f4f2f0', '#d0ccc8'],
    sleeve: ['#f89a4a', '#f07a1e', '#c05a10'],
    skirt: ['#2a2628', '#1a1618', '#2a2628'],
    skirtLen: 'mini',
    panel: [7, 2, '#f4f2f0'],
    legs: ['#2a2628', '#1a1618'],
    farLegs: ['#f4f2f0', '#d0ccc8'],
    shoe: '#f07a1e',
    sole: WHITE,
    dress: (P, g) => {
      // 敞开的橙外套：后背和前襟是橙的，中间露白卫衣和两根橙抽绳
      P(3, 10, 3, 5, '#f07a1e')
      P(3, 10, 1, 5, '#c05a10')
      P(8, 10, 2, 5, '#f07a1e')
      P(8, 11, 1, 3, '#f89a4a')
      P(6, 11, 1, 2, '#f07a1e')
      // 机能背带和下摆的黑白条
      P(4, 11, 1, 3, '#2a2628')
      P(3, 14, 3, 1, '#2a2628')
      P(9, 14, 1, 1, '#2a2628')
      // 兜帽堆在后颈
      P(2, 9, 3, 2, WHITE)
      P(2, 10, 2, 1, '#d0ccc8')
      if (!g.seated) {
        // 过膝袜口的橙圈
        P(4, 20, 2, 1, '#f07a1e')
        P(7, 20, 2, 1, '#f07a1e')
      }
    },
    head: (H, g) => {
      // 白兜帽罩着头顶，上面一对兔耳：白边橙芯。抖的时候近的那只折一下
      H(3, -3, 7, 1, WHITE)
      H(2, -2, 9, 1, WHITE)
      H(1, -1, 3, 2, WHITE)
      H(1, -1, 1, 3, '#d0ccc8')
      H(2, -6, 2, 3, WHITE)
      H(1, -7, 2, 2, WHITE)
      H(2, -6, 1, 3, '#f07a1e')
      const d = twitching(g) ? 1 : 0
      H(8, -6 + d, 2, 3 - d, WHITE)
      H(9, -7 + d, 2, 2, WHITE)
      H(9, -6 + d, 1, 3 - d, '#f07a1e')
      H(8, -3, 2, 1, '#2a2628')
      // 刘海上的橙色 X 发卡
      H(8, 2, 1, 1, '#f07a1e')
      H(10, 2, 1, 1, '#f07a1e')
      H(9, 3, 1, 1, '#f07a1e')
      // 扎马尾的橙黑缎带
      H(0, 1, 1, 3, '#f07a1e')
      H(-1, 2, 1, 2, '#2a2628')
    }
  },
  // 紫色头发发梢泛青、高高的侧马尾套一个青色发圈、白色露腰短上衣、白百褶短裙罩青纱、不成对的袜子、白球鞋
  doubao: {
    hair: ['#8a5ae0', '#b08af4', '#6038b8'],
    cut: 'side',
    wavy: true,
    mid: '#6a8ae8',
    tips: '#5ac8f0',
    eyes: ['#7a5ae0', '#7a5ae0'],
    top: ['#ffffff', '#f4f4fc', '#d0d0e8'],
    sleeve: ['#ffffff', '#f4f4fc', '#8a5ae0'],
    skirt: ['#f8f8fe', '#d8d8f0', '#7ae0e8'],
    skirtLen: 'mini',
    crop: true,
    legs: [C.skinA, C.skinAShade],
    socks: WHITE,
    farSocks: '#8a5ae0',
    shoe: WHITE,
    sole: '#6038b8',
    back: (P, g) => {
      // 腰后垂下的两条长飘带：一条青、一条紫，跟着步子甩
      if (g.seated) return
      const s = swayOf(g)
      parts(P, g, [
        [2, 15, 1, 3, '#7ae0e8'],
        [1 + s, 18, 2, 3, '#7ae0e8'],
        [0 + s, 21, 2, 2, '#5ac8f0'],
        [0 + s, 23, 1, 1, '#5ac8f0'],
        [10, 16, 1, 3, '#8a5ae0'],
        [11 + s, 19, 1, 3, '#8a5ae0'],
        [11 + s, 22, 1, 1, '#b08af4']
      ])
    },
    dress: (P, g) => {
      // 藏青立领、胸前的工牌挂绳、上衣的蓝紫下摆
      P(5, 10, 3, 1, '#3a34b8')
      P(7, 11, 1, 1, '#5ac8f0')
      P(7, 12, 1, 1, WHITE)
      P(3, 12, 7, 1, '#8a5ae0')
      // 藏青腰带，腰上挂着录音机
      P(3, 15, 7, 1, '#3a34b8')
      P(6, 15, 1, 1, GOLD)
      if (!g.seated) {
        P(8, 16, 1, 2, '#4a4a58')
        P(8, 18, 1, 1, '#3a34b8')
        // 近腿的袜口一圈青
        P(7, 22, 2, 1, '#5ac8f0')
      }
    },
    head: (H) => {
      // 青色发圈套在马尾根上
      H(0, -2, 2, 1, '#5ac8f0')
      H(-1, -1, 1, 2, '#5ac8f0')
      H(1, -1, 1, 1, '#3aa0d8')
    }
  }
}

/** 从哪一行起换成中段色、发梢色 */
function gradient(a: Girl, y: number, end: number): string {
  if (a.tips && y >= end - 2) return a.tips
  if (a.mid && y >= end - 6) return a.mid
  return a.hair[0]
}

/** 一缕头发：从 y0 画到 y1，左边缘按 `left(y)` 走，右边缘固定。下半截跟着 sway 甩 */
function strand(
  a: Girl,
  H: Paint,
  left: (y: number) => number,
  right: number,
  y0: number,
  y1: number,
  sway: number
): void {
  const [, hi, sh] = a.hair
  for (let y = y0; y <= y1; y++) {
    // 越往下甩得越开
    const s = y > y0 + 12 ? sway : y > y0 + 8 ? Math.sign(sway) * Math.min(1, Math.abs(sway)) : 0
    const x = left(y) + (y > y0 + 8 ? s : 0)
    const w = right - x + 1
    if (w <= 0) continue
    const color = gradient(a, y, y1)
    H(x, y, w, 1, color)
    // 外缘一格暗部；渐变段不压暗，留着亮色
    if (color === a.hair[0]) H(x, y, 1, 1, sh)
    if (color === a.hair[0] && y % 5 === 3 && w > 2) H(x + 1, y, 1, 1, hi)
  }
}

/** 卷发的外缘：一缕一缕往外翻，四行一个来回 */
const CURL = [0, 1, 1, 0]

/** 身后垂下来的头发：先画，身子盖住 */
function backHair(a: Girl, H: Paint, g: Pose): void {
  const [c, hi, sh] = a.hair
  const sway = swayOf(g)
  const curl = (y: number): number => (a.wavy ? CURL[y % 4]! : 0)
  switch (a.cut) {
    case 'long':
    case 'braid': {
      // 坐着时发梢搭在椅面上，不往下垂那么长
      const end = g.seated ? 17 : a.wavy ? 20 : 19
      strand(
        a,
        H,
        (y) => (y < 3 ? 0 : y < 6 ? -1 : y < end - 1 ? -1 - curl(y) : -1),
        2,
        1,
        end,
        sway
      )
      break
    }
    case 'twin': {
      // 后面这条马尾：从耳后甩出去，往下垂
      const end = a.wavy ? 17 : 14
      H(-1, 0, 2, 2, c)
      strand(a, H, (y) => (y < 4 ? -3 : -4 - curl(y)), -1, 2, end - 1, sway)
      H(-3 + sway, end, 2, 1, c)
      H(-2, 3, 1, 6, hi)
      if (a.streak) {
        H(-3, 6, 1, 4, a.streak)
        H(-2 + sway, end - 3, 1, 3, a.streak)
      }
      // 后脑勺的短发
      H(0, 2, 3, 7, c)
      H(0, 5, 1, 4, sh)
      break
    }
    case 'side': {
      // 后脑勺是齐颈短发，发梢带一点渐变色
      H(0, 2, 3, 7, c)
      H(0, 5, 1, 4, sh)
      if (a.tips) H(0, 8, 3, 1, a.tips)
      // 高高扎起的侧马尾：从头顶后面甩出去，卷着垂到腰
      const end = g.seated ? 13 : 15
      H(-1, -2, 2, 2, c)
      strand(a, H, (y) => (y < 1 ? -2 : y < 3 ? -3 : -4 - curl(y)), -1, -1, end - 1, sway)
      H(-3 + sway, end, 2, 1, gradient(a, end, end))
      H(-2, 1, 1, 4, hi)
      break
    }
    case 'short':
      H(0, 2, 3, 8, c)
      H(-1, 5, 1, 4, c)
      H(0, 6, 1, 3, sh)
      // 发梢往外翘，带渐变色
      if (a.tips) {
        H(-1, 8, 2, 1, a.tips)
        H(0, 9, 3, 1, a.tips)
        H(-2, 9, 1, 1, a.tips)
      }
      break
    case 'bob':
      H(0, 2, 3, 8, c)
      H(0, 5, 1, 4, sh)
      break
  }
}

/** 头顶、刘海、鬓发：画在脸上面 */
function frontHair(a: Girl, H: Paint, g: Pose): void {
  const [c, hi, sh] = a.hair
  H(3, -2, 7, 1, c)
  H(2, -1, 9, 1, c)
  H(1, 0, 11, 3, c)
  // 天使环
  H(4, -1, 3, 1, hi)
  H(3, 0, 2, 1, hi)
  H(8, 0, 2, 1, hi)
  // 耳后那一侧的鬓发
  H(1, 3, 2, 6, c)
  H(1, 3, 1, 6, sh)
  if (a.ahoge) {
    // 呆毛：走路时跟着一颠一颠
    const bob = g.walk === 1 || g.walk === 3 ? 1 : 0
    H(6, -3 + bob, 1, 1, c)
    H(7, -4 + bob, 2, 1, c)
    H(8, -3 + bob, 1, 1, hi)
  }
  if (a.cut === 'bob') {
    // 齐刘海 + 齐耳
    H(2, 3, 9, 1, c)
    H(10, 4, 2, 6, c)
    H(2, 9, 1, 1, c)
    return
  }
  // 碎刘海：三缕，眼睛那两格露出来
  H(2, 3, 2, 1, c)
  H(6, 3, 2, 1, c)
  H(10, 3, 1, 1, c)
  H(7, 4, 1, 1, c)
  // 脸前那一侧的鬓发，长发的垂到下巴下面，发梢带渐变色
  const long = a.cut !== 'short'
  const lockEnd = long ? 10 : 8
  H(11, 2, 1, lockEnd - 1, c)
  H(10, 6, 1, long ? 4 : 2, c)
  if (long && (a.tips || a.mid)) {
    H(11, lockEnd - 1, 1, 2, a.tips ?? a.mid!)
    H(10, 9, 1, 1, a.tips ?? a.mid!)
  }
  if (a.cut === 'twin') {
    // 前面这条马尾
    const sway = swayOf(g)
    const end = a.wavy ? 15 : 13
    H(11, 0, 2, 2, c)
    for (let y = 2; y < end; y++) {
      const s = y > 9 ? sway : 0
      const out = a.wavy ? CURL[(y + 2) % 4]! : 0
      H(12 + s, y, 2 + out, 1, c)
      H(13 + s + out, y, 1, 1, sh)
    }
    H(12 + sway, end, 2, 2, c)
    H(12, 3, 1, 6, hi)
    if (a.streak) {
      H(13, 5, 1, 4, a.streak)
      H(12 + sway, end - 2, 1, 3, a.streak)
      H(11, 6, 1, 3, a.streak)
    }
  }
  if (a.cut === 'braid') {
    // 麻花辫搭在胸前：一节亮一节暗，辫梢系一个蝴蝶结
    // 坐着时辫梢搭在腿上，短一截
    const end = g.seated ? 14 : 17
    H(10, 9, 2, end - 9, c)
    for (let y = 9; y < end; y += 2) H(10, y, 2, 1, hi)
    for (let y = 10; y < end; y += 2) H(11, y, 1, 1, sh)
    H(9, end, 4, 1, '#8ea0f4')
    H(10, end + 1, 2, 1, c)
  }
}

function face(a: Girl, H: Paint, b: Body, g: Pose): void {
  const skin = b.skin
  H(3, 1, 7, 1, skin)
  H(2, 2, 9, 6, skin)
  H(3, 8, 7, 1, skin)
  H(4, 9, 5, 1, skin)
  H(2, 2, 1, 6, b.skinShade)
  H(4, 9, 1, 1, b.skinShade)
  if (g.closed) {
    // 闭眼：弯弯的一道，眼角往下带一格
    H(4, 5, 2, 1, LASH)
    H(3, 6, 1, 1, LASH)
    H(8, 5, 2, 1, LASH)
    H(10, 6, 1, 1, LASH)
  } else {
    // 大眼睛：上睫毛（近眼外角翘一格）、高光、瞳色两行，下面一行浅一点
    H(4, 4, 2, 1, LASH)
    H(8, 4, 3, 1, LASH)
    H(4, 5, 1, 1, WHITE)
    H(5, 5, 1, 1, a.eyes[0])
    H(8, 5, 1, 1, WHITE)
    H(9, 5, 1, 1, a.eyes[1])
    H(4, 6, 2, 1, a.eyes[0])
    H(8, 6, 2, 1, a.eyes[1])
  }
  H(3, 7, 1, 1, BLUSH)
  H(9, 7, 1, 1, BLUSH)
  if (g.talking) H(7, 7, 1, 2, '#c8505a')
  else H(7, 8, 1, 1, MOUTH)
}

export function girl(look: ModelLook, b: Body, g: Pose): void {
  const a = LOOKS[look]
  const P = b.P
  const H: Paint = (x, y, w, h, color) => P(x + g.dx, y + g.dy, w, h, color)

  a.back?.(P, g)
  backHair(a, H, g)

  // 裙子和腿
  const [sk, skShade, trim] = a.skirt
  const [leg, legShade] = a.legs
  const [farLeg, farLegShade] = a.farLegs ?? [legShade, legShade]
  let skirtEnd: number
  if (g.seated) {
    // 坐着：大腿平伸（裙子盖着），小腿垂下
    const drape = { mini: 0, knee: 2, pencil: 2, long: 4 }[a.skirtLen]
    P(3, 15, 9, 2, sk)
    P(3, 16, 9, 1, skShade)
    if (a.panel) P(6, 15, 4, 1, a.panel[2])
    P(9, 17, 2, 4, leg)
    P(9, 17, 1, 4, legShade)
    if (a.socks) P(9, 19, 2, 2, a.socks)
    if (drape) {
      P(9, 17, 3, drape, sk)
      if (a.panel) P(10, 17, 1, drape, a.panel[2])
      P(9, 16 + drape, 3, 1, a.hem?.[0] ?? trim)
    }
    if (a.sole) {
      P(9, 20, 3, 1, a.shoe)
      P(9, 21, 3, 1, a.sole)
    } else {
      P(9, 21, 3, 1, a.shoe)
    }
    skirtEnd = 17
  } else {
    const rows = { mini: 5, knee: 6, pencil: 6, long: 9 }[a.skirtLen]
    skirtEnd = 15 + rows
    // 腿：走路时一前一后，中间两拍并拢
    const walk = g.walk
    const legsAt: [number, number] =
      walk === 0 || walk === 2 ? (walk === 0 ? [3, 8] : [8, 3]) : walk < 0 ? [4, 7] : [5, 6]
    const shoeTop = a.sole ? 24 : 25
    for (const [i, x] of legsAt.entries()) {
      const far = i === 0
      P(x, skirtEnd, 2, shoeTop - skirtEnd, far ? farLeg : leg)
      if (!far) P(x, skirtEnd, 1, shoeTop - skirtEnd, legShade)
      else if (a.farLegs) P(x, skirtEnd, 1, shoeTop - skirtEnd, farLegShade)
      const socks = far ? (a.farSocks ?? a.socks) : a.socks
      if (socks) P(x, 22, 2, shoeTop - 22, socks)
      // 近的那只鞋尖往前多一格
      P(x, shoeTop, far ? 2 : 3, 1, a.shoe)
      if (a.sole) P(x, 25, far ? 2 : 3, 1, a.sole)
    }
    // 裙子：上窄下宽，走起来裙摆往后带
    const sway = walk === 0 ? -1 : walk === 2 ? 1 : 0
    const hemRows = a.hem ? 1 : 0
    const last = skirtEnd - 1
    if (a.skirtLen === 'pencil') {
      P(3, 15, 7, rows, sk)
      P(3, 15, 2, rows, skShade)
      P(3, last, 7, 1, trim)
    } else {
      // 每一行的左边缘和宽度：腰 7 格，往下一路放开
      const flare = a.skirtLen === 'mini' ? [3, 2, 2, 1, 1] : [3, 2, 2, 1, 1, 1, 0, 0, 0]
      for (let i = 0; i < rows; i++) {
        const y = 15 + i
        const edge = flare[i] ?? 0
        const s = i >= 3 ? sway : 0
        const x = edge + s
        const w = 13 - edge * 2 - (edge === 0 ? 1 : 0)
        const isHem = hemRows && y === last
        const isTrim = y === last - hemRows
        P(x, y, w, 1, isHem ? a.hem![0] : isTrim ? trim : sk)
        if (!isHem && !isTrim) {
          P(x, y, 2, 1, skShade)
          if (a.panel && i > 0) P(a.panel[0] + s, y, a.panel[1], 1, a.panel[2])
          // 百褶：隔一格一道暗线
          if (a.skirtLen === 'mini' && i > 0)
            for (let px = x + 3; px < x + w; px += 3) P(px, y, 1, 1, skShade)
        }
        // 褶边那一行是一格亮一格暗的小波浪
        if (isHem) for (let px = x + 1; px < x + w; px += 2) P(px, y, 1, 1, a.hem![1])
      }
    }
  }

  // 上衣：肩到腰，腰收一格
  const [hi, mid, lo] = a.top
  const rows = a.crop ? 3 : 4
  P(3, 10, 7, rows, mid)
  P(3, 10, 2, rows, lo)
  P(8, 11, 1, 2, hi)
  if (a.crop) {
    P(4, 13, 5, 2, b.skin)
    P(4, 13, 1, 2, b.skinShade)
  } else {
    P(4, 14, 5, 1, mid)
  }
  a.dress?.(P, g, 15, skirtEnd)

  face(a, H, b, g)
  frontHair(a, H, g)
  a.head?.(H, g)
}
