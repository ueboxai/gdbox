import { ipcRenderer } from 'electron'
import {
  HEARD_ID,
  typedAlready,
  type CaptionSpot,
  type VoiceOverlayState,
  type VoiceOverlayView
} from '../shared/voiceOverlay'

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
    box.replaceChildren(typed, rest)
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
  const boxes = new Map<number, { box: HTMLElement; type: (text: string) => void }>()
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
  // 量好大小、主进程找好位置之前先不露出来
  ipcRenderer.on('desktop-voice:place', (_event, spots: CaptionSpot[]) => {
    for (const [id, { box }] of boxes) {
      const spot = spots.find((item) => item.id === id)
      box.classList.toggle('placed', !!spot)
      if (!spot) continue
      box.style.left = `${spot.x}px`
      box.style.top = `${spot.y}px`
    }
  })
  ipcRenderer.on(
    'desktop-voice:draw',
    (_event, view: VoiceOverlayView, state?: VoiceOverlayState) => {
      if (!bar) {
        for (const [id, { box }] of boxes) {
          if (view.captions.some((item) => item.id === id)) continue
          box.remove()
          boxes.delete(id)
        }
        const sizes = view.captions.map(({ id, text }) => {
          let shown = boxes.get(id)
          if (!shown) {
            const box = document.createElement('p')
            box.classList.toggle('heard', id === HEARD_ID)
            node('captions').append(box)
            shown = {
              box,
              type: id === HEARD_ID ? (next) => void (box.textContent = next) : typewriter(box)
            }
            boxes.set(id, shown)
          }
          shown.type(text)
          return { id, width: shown.box.offsetWidth + 1, height: shown.box.offsetHeight + 1 }
        })
        ipcRenderer.send('desktop-voice:caption', sizes)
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
