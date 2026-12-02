/**
 * 操作电脑时的屏幕提示：每块屏幕四边一圈细光晕，主屏顶部居中一条提示「按 Esc 停止」。
 *
 * 不用一整块覆盖全屏的透明窗口：驱动在前台模式下点击前会先确认落点上是不是目标窗口，
 * 盖得越少越不碍事。所以光晕是四条贴边的窄窗口，
 * 提示条是顶部居中的一小块，都点击穿透、不抢焦点、不进任务栏，截图和录屏里也看不到
 * （`setContentProtection`），不会出现在模型拿到的画面里。
 */

import { BrowserWindow, screen, type Rectangle } from 'electron'

import { mt } from '../../../i18n'

/** 贴边条窗口的厚度。Windows 不让顶层窗口比约 32×39 更小，所以窗口厚一些、只画靠外的那 4 像素 */
const STRIP = 40
const LINE = 4
const GLOW = 'rgba(64, 156, 255, 0.85)'
/** 提示条在主屏顶部居中，离工作区上沿 `top` */
const PILL = { width: 420, height: 40, top: 8 }

function page(body: string, style: string): string {
  const html = `<!doctype html><html><head><meta charset="utf-8"><style>
html,body{margin:0;height:100%;overflow:hidden;background:transparent;user-select:none}
${style}
</style></head><body>${body}</body></html>`
  return `data:text/html;charset=utf-8,${encodeURIComponent(html)}`
}

type Side = 'top' | 'bottom' | 'left' | 'right'

function edgePage(side: Side): string {
  const horizontal = side === 'top' || side === 'bottom'
  return page(
    '<div></div>',
    `div{position:absolute;${side}:0;${horizontal ? `left:0;right:0;height:${LINE}px` : `top:0;bottom:0;width:${LINE}px`};
background:${GLOW};box-shadow:0 0 12px ${GLOW}}`
  )
}

function pillPage(text: string): string {
  const safe = text.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]!)
  return page(
    `<div>${safe}</div>`,
    // 用 flex 居中，不用 line-height：微软雅黑字身上方留白多，按行高居中文字会偏上。
    // 底色不透明，免得下面窗口的按钮透上来
    `body{display:flex;align-items:center;justify-content:center}
div{display:flex;align-items:center;box-sizing:border-box;height:32px;padding:0 16px;border-radius:16px;
background:rgb(24,26,32);color:#fff;font:13px/1 "Segoe UI","Microsoft YaHei UI",sans-serif;
box-shadow:inset 0 0 0 1px ${GLOW};white-space:nowrap}`
  )
}

function makeWindow(bounds: Rectangle, url: string): BrowserWindow {
  const win = new BrowserWindow({
    ...bounds,
    show: false,
    frame: false,
    transparent: true,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    focusable: false,
    skipTaskbar: true,
    hasShadow: false,
    // 没有它 Windows 按带边框窗口的最小尺寸算，4 像素的贴边条会被撑成 32×39
    thickFrame: false,
    enableLargerThanScreen: true,
    alwaysOnTop: true,
    webPreferences: { sandbox: true, contextIsolation: true, javascript: false }
  })
  // 构造时的尺寸会被工作区裁掉（底边贴着任务栏的那条），建好再按原样设一次
  win.setBounds(bounds)
  win.setAlwaysOnTop(true, 'screen-saver')
  win.setIgnoreMouseEvents(true)
  win.setContentProtection(true)
  void win.loadURL(url)
  return win
}

export class ComputerOverlay {
  private windows: BrowserWindow[] = []

  show(): void {
    if (this.windows.length) return
    const primary = screen.getPrimaryDisplay()
    for (const display of screen.getAllDisplays()) {
      const { x, y, width, height } = display.bounds
      const edges: [Side, Rectangle][] = [
        ['top', { x, y, width, height: STRIP }],
        ['bottom', { x, y: y + height - STRIP, width, height: STRIP }],
        ['left', { x, y, width: STRIP, height }],
        ['right', { x: x + width - STRIP, y, width: STRIP, height }]
      ]
      for (const [side, rect] of edges) this.windows.push(makeWindow(rect, edgePage(side)))
      if (display.id === primary.id) {
        const area = display.workArea
        this.windows.push(
          makeWindow(
            {
              x: Math.round(area.x + (area.width - PILL.width) / 2),
              y: area.y + PILL.top,
              width: PILL.width,
              height: PILL.height
            },
            pillPage(mt('computerUse.banner'))
          )
        )
      }
    }
    for (const win of this.windows) win.showInactive()
  }

  hide(): void {
    for (const win of this.windows) if (!win.isDestroyed()) win.destroy()
    this.windows = []
  }
}
