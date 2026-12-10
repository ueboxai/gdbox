/* eslint-disable @typescript-eslint/explicit-function-return-type -- Plain JavaScript executed directly by Workers. */
// 《GDBox 试玩发布规范》：作者第一次发布前在 GDBox 里同意，服务端记下谁同意了哪一版。
// 改了条文就改 RULES_VERSION，所有人下次发布前要重新同意。页面在 <PLAY_DOMAIN>/rules。

export const RULES_VERSION = '2026-12-10'

const SECTIONS = [
  ['适用范围', ['用 GDBox「发布试玩」把游戏发布到 gdbox.app 时，适用本规范。']],
  [
    '你可以发布的内容',
    [
      '只能发布你有权发布的作品。以下内容不得发布：',
      '违反法律法规的内容；色情、赌博、暴力恐怖内容；',
      '侵犯他人著作权、商标、肖像或隐私的内容；',
      '诈骗、钓鱼页面，恶意代码、挖矿脚本；',
      '未告知玩家就收集其个人信息的程序。'
    ]
  ],
  [
    '链接和访问',
    ['拿到链接的人都能打开试玩。不想公开的内容不要发布成试玩。换链接后旧链接立即失效。']
  ],
  [
    '违规处理',
    [
      '收到举报或发现违规时，我们可以不经通知下架试玩，作者在 GDBox 里能看到下架原因。',
      '严重或多次违规的，可以停止该账号的发布功能。'
    ]
  ],
  [
    '保留期限',
    [
      '每个试玩保留最近 5 个版本。',
      '套餐到期后，最近一次发布的试玩照常可以访问；其余停止访问，7 天后删除。',
      '删除后无法恢复。'
    ]
  ],
  ['数据', ['我们只记录每个试玩被打开的次数，不记录玩家身份。游戏自身收集的数据由作者负责。']],
  ['责任', ['试玩内容由发布者负责。服务按现状提供，可能因维护或故障中断。']],
  ['变更', ['规范更新后，再次发布前需要重新同意。']]
]

const escape = (text) =>
  String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

export function rulesHtml(env) {
  const report = env.REPORT_EMAIL
    ? `<h2>举报</h2><p><a href="mailto:${escape(env.REPORT_EMAIL)}">${escape(env.REPORT_EMAIL)}</a></p>`
    : ''
  return (
    '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width">' +
    '<title>GDBox 试玩发布规范</title>' +
    '<body style="font:16px/1.7 system-ui;margin:3em auto;max-width:40em;padding:0 1em">' +
    `<h1>GDBox 试玩发布规范</h1><p>版本 ${RULES_VERSION}</p>` +
    SECTIONS.map(
      ([title, lines]) => `<h2>${title}</h2>` + lines.map((l) => `<p>${escape(l)}</p>`).join('')
    ).join('') +
    report +
    '</body>'
  )
}
