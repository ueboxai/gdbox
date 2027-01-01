import { ipcRenderer } from 'electron'
import { typedAlready, type VoiceOverlayState, type VoiceOverlayView } from '../shared/voiceOverlay'

const TYPE_MS = 30
/** 再长的一段也在这么多步里打完，不让人等字 */
const TYPE_STEPS = 80

/**
 * 一个字一个字显示。没轮到的字也排在里面，只是看不见：
 * 字幕框一开始就是整句的大小，位置定好之后不会边打边变。
 */
function typewriter(box: HTMLElement): (text: string) => void {
  const typed = document.createElement('span')
  const rest = document.createElement('span')
  rest.className = 'rest'
  let text = ''
  let count = 0
  let timer: ReturnType<typeof setInterval> | undefined
  const paint = (): void => {
    typed.textContent = text.slice(0, count)
    rest.textContent = text.slice(count)
    if (count < text.length) return
    clearInterval(timer)
    timer = undefined
  }
  return (next) => {
    if (next === text) return
    count = window.matchMedia('(prefers-reduced-motion: reduce)').matches
      ? next.length
      : typedAlready(text.slice(0, count), next)
    text = next
    // 空的时候里面什么都不留，样式靠 :empty 把框藏起来
    if (text) box.replaceChildren(typed, rest)
    else box.replaceChildren()
    const step = Math.max(1, Math.ceil((text.length - count) / TYPE_STEPS))
    clearInterval(timer)
    timer = setInterval(() => {
      count = Math.min(text.length, count + step)
      paint()
    }, TYPE_MS)
    paint()
  }
}

// 透明窗口只接受字幕和控制条状态，不暴露主窗口的文件、工程或 Agent 接口。
window.addEventListener('DOMContentLoaded', () => {
  const bar = window.location.hash === '#bar'
  const node = (id: string): HTMLElement => document.getElementById(id)!
  const type = typewriter(node('caption'))
  document.querySelector<HTMLElement>(bar ? 'nav' : 'main')!.hidden = false
  const buttons = ['mic', 'look', 'audio', 'stop', 'fold', 'close'] as const
  if (bar) {
    const grip = node('drag')
    let offset: { x: number; y: number } | undefined
    grip.addEventListener('pointerdown', (event) => {
      if (event.button !== 0 || !event.isPrimary) return
      grip.setPointerCapture(event.pointerId)
      offset = { x: event.clientX, y: event.clientY }
    })
    grip.addEventListener('pointermove', (event) => {
      if (offset && event.buttons === 1 && grip.hasPointerCapture(event.pointerId)) {
        ipcRenderer.send('desktop-voice:drag', offset.x, offset.y)
      }
    })
    grip.addEventListener('lostpointercapture', () => {
      offset = undefined
    })
    const input = node('type') as HTMLInputElement
    input.addEventListener('keydown', (event) => {
      // 输入法选字时的回车不算发送
      if (event.key !== 'Enter' || event.isComposing || !input.value.trim()) return
      ipcRenderer.send('desktop-voice:type', input.value.trim())
      input.value = ''
    })
    for (const id of buttons) {
      node(id).addEventListener('click', () => ipcRenderer.send('desktop-voice:click', id))
    }
  }
  ipcRenderer.on(
    'desktop-voice:draw',
    (_event, view: VoiceOverlayView, state?: VoiceOverlayState) => {
      if (!bar) {
        node('heard').textContent = view.heard
        type(view.caption)
        const shown = [node('heard'), node('caption')]
          .map((item) => item.getBoundingClientRect())
          .filter((rect) => rect.width)
        if (shown.length) {
          ipcRenderer.send(
            'desktop-voice:caption',
            Math.ceil(Math.max(...shown.map((rect) => rect.right))),
            Math.ceil(Math.max(...shown.map((rect) => rect.bottom)))
          )
        }
        return
      }
      if (!state) return
      const { compact, looking, phase } = state
      document.querySelector('nav')!.dataset.phase = phase
      node('drag').title = view.drag
      const labels = {
        mic: view.micHint,
        look: looking ? view.look : view.lookOff,
        audio: view.audio,
        stop: view.stop,
        fold: compact ? view.expand : view.collapse,
        close: view.close
      }
      for (const id of buttons) {
        node(id).title = labels[id]
        node(id).setAttribute('aria-label', labels[id])
        node(id).hidden = compact && id !== 'fold' && id !== 'mic'
      }
      node('mic-text').textContent = view.mic
      const input = node('type') as HTMLInputElement
      input.hidden = compact
      input.placeholder = view.typing
      input.setAttribute('aria-label', view.typing)
      node('fold').setAttribute('aria-expanded', String(!compact))
      node('look').setAttribute('aria-pressed', String(looking))
      node('mic').setAttribute('aria-pressed', String(view.listening))
      node('mic').style.setProperty('--input-level', String(view.inputLevel))
      node('audio').setAttribute('aria-pressed', String(view.speakingEnabled))
    }
  )
})
