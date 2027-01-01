import { spawn } from 'node:child_process'
import { join } from 'node:path'
import { getSharp } from '../../../utils/sharpLoader'

export type Anchor = { x: number; y: number; width: number; height: number; text: string }
type FrameSize = { width: number; height: number }

function matchesLabel(text: string, label: string): boolean {
  const clean = (s: string): string => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')
  const actual = clean(text)
  const expected = clean(label)
  if (!actual || !expected) return false
  if (actual.includes(expected) || (actual.length >= 2 && expected.includes(actual))) return true
  // A single OCR substitution is common on small text. A shared prefix alone is insufficient.
  return (
    expected.length >= 3 &&
    actual.length === expected.length &&
    [...expected].filter((c, i) => actual[i] !== c).length === 1
  )
}

/** One observation per agent. The model chooses labels, not coordinates copied from a resized image. */
export class SkyWindowLabels {
  private revision = 0
  private pid?: number
  private windowId?: number
  private anchors = new Map<string, Anchor>()
  private leftLabels = new Map<string, string>()

  /** Only a unique whole field is eligible for automatic pointing. */
  field(name: string): Anchor | undefined {
    const normalize = (s: string): string => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')
    const wanted = normalize(name)
    if (!wanted) return
    const all = [...this.anchors.values()]
    const exact = all.filter((a) => normalize(a.text) === wanted)
    if (exact.length) return exact.length === 1 ? exact[0] : undefined
    const near = all.filter((a) => {
      const actual = normalize(a.text)
      return (
        wanted.length >= 4 &&
        actual[0] === wanted[0] &&
        actual.length === wanted.length &&
        matchesLabel(actual, wanted)
      )
    })
    return near.length === 1 ? near[0] : undefined
  }

  reset(): void {
    this.revision++
    this.anchors.clear()
    this.leftLabels.clear()
  }

  observe(args: Record<string, unknown>, lines: string, frame?: FrameSize): string {
    this.reset()
    if (typeof args.pid !== 'number' || typeof args.window_id !== 'number') return ''
    this.pid = args.pid
    this.windowId = args.window_id
    const items: { x: number; y: number; ref: string; text: string }[] = []
    for (const line of lines.split(/\r?\n/)) {
      const match = /^(\d+),(\d+),(\d+),(\d+) (.+)$/.exec(line.trim())
      if (!match) continue
      const [x, y, width, height] = match.slice(1, 5).map(Number)
      if (Math.max(x, y, width, height) > 1000) continue
      const ref = 'L' + this.revision + '-' + (items.length + 1)
      this.anchors.set(ref, {
        text: match[5],
        x: x / 1000,
        y: y / 1000,
        width: width / 1000,
        height: height / 1000
      })
      items.push({ x, y, ref, text: match[5] })
    }
    // WinRT can return an entire column before its neighbour. Preserve field/value pairs.
    items.sort((a, b) => a.y - b.y || a.x - b.x)
    const rows: string[] = []
    let last: (typeof items)[number] | undefined
    for (const item of items) {
      let label = item.ref + ' ' + item.text
      if (frame && item.y >= 900) {
        const x = Math.round((item.x * frame.width) / 1000)
        const y = Math.round((item.y * frame.height) / 1000)
        label += ' [靠近底边 x=' + x + ' y=' + y + ']'
      }
      if (last && item.y - last.y <= 2 && Math.abs(item.x - last.x) <= 160) {
        rows[rows.length - 1] += ' | ' + label
        if (last.x < item.x) this.leftLabels.set(item.ref, last.text)
        else if (item.x < last.x) this.leftLabels.set(last.ref, item.text)
      } else {
        rows.push(label)
      }
      last = item
    }
    return rows.join('\n')
  }

  lookup(
    pid: number | undefined,
    windowId: number | undefined,
    ref: string,
    label?: string
  ): Anchor {
    const point = this.anchors.get(ref)
    if (pid !== this.pid || windowId !== this.windowId || !point) {
      throw new Error(
        'Unknown or stale label. Use the latest get_window_state for the same pid and window_id.'
      )
    }
    // A dropdown's ref points to its value. The supplied label can name the adjacent field.
    if (
      label &&
      !matchesLabel(point.text, label) &&
      !matchesLabel(this.leftLabels.get(ref) ?? '', label)
    ) {
      throw new Error(
        '编号 ' +
          ref +
          ' 实际读到「' +
          point.text +
          '」，与标签不符。请核对同一行的字段和值，必要时滚动面板后重新看图。'
      )
    }
    return point
  }
}

// Fixed Windows Runtime adapter. Only the already authorized image is piped in.
// No desktop access, model-provided command, file path, or text is evaluated here.
const OCR = `
$ErrorActionPreference='Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$null=[Windows.Storage.Streams.InMemoryRandomAccessStream,Windows.Storage.Streams,ContentType=WindowsRuntime]
$null=[Windows.Graphics.Imaging.BitmapDecoder,Windows.Graphics.Imaging,ContentType=WindowsRuntime]
$null=[Windows.Media.Ocr.OcrEngine,Windows.Media.Ocr,ContentType=WindowsRuntime]
$null=[Windows.Globalization.Language,Windows.Globalization,ContentType=WindowsRuntime]
$async=([System.WindowsRuntimeSystemExtensions].GetMethods()|Where-Object {$_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -like 'IAsyncOperation?1'})[0]
function Wait-SkyOperation($operation,$type) {
  $task=$async.MakeGenericMethod($type).Invoke($null,@($operation))
  $task.GetAwaiter().GetResult()
}
$reader=[Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage([Windows.Globalization.Language]::new('zh-Hans'))
if(!$reader){$reader=[Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()}
if(!$reader){exit 1}
$stream=[Windows.Storage.Streams.InMemoryRandomAccessStream]::new()
$out=[System.IO.WindowsRuntimeStreamExtensions]::AsStreamForWrite($stream)
[Console]::OpenStandardInput().CopyTo($out)
$out.Flush()
$stream.Seek(0)
$decoder=Wait-SkyOperation ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
$bitmap=Wait-SkyOperation ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
$result=Wait-SkyOperation ($reader.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
$w=$bitmap.PixelWidth
$h=$bitmap.PixelHeight
foreach($line in $result.Lines) {
  $words=@($line.Words)
  if(!$words.Count){continue}
  $r=$words[0].BoundingRect
  $end=$words[$words.Count-1].BoundingRect
  $x=[math]::Round(500*($r.X+$end.X+$end.Width)/$w)
  $y=[math]::Round(500*($r.Y+$end.Y+$end.Height)/$h)
  $width=[math]::Round(1000*($end.X+$end.Width-$r.X)/$w)
  $height=[math]::Round(1000*$r.Height/$h)
  [Console]::WriteLine("$x,$y,$width,$height "+(($words|ForEach-Object {$_.Text}) -join ''))
}
`

export async function skyWindowText(
  data: string,
  signal?: AbortSignal,
  column?: { left: number; width: number }
): Promise<(FrameSize & { lines: string }) | ''> {
  if (process.platform !== 'win32' || signal?.aborted || !process.env.SystemRoot) return ''
  try {
    const sharp = await getSharp()
    const source = sharp(Buffer.from(data, 'base64'))
    const { width, height } = await source.metadata()
    if (!width || !height) return ''
    if (column) source.extract({ ...column, top: 0, height })
    const bytes = await source
      .resize({ width: Math.min((column?.width ?? width) * 2, 5400), height: 4800, fit: 'inside' })
      .greyscale()
      .negate()
      .linear(1.5, -65)
      .png({ compressionLevel: 1 })
      .toBuffer()
    const exe = join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe')
    const child = spawn(exe, ['-NoProfile', '-NonInteractive', '-Command', OCR], {
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'ignore'],
      timeout: 4500,
      signal
    })
    const lines = await new Promise<string>((resolve) => {
      let result = ''
      child.stdout.setEncoding('utf8')
      child.stdout.on('data', (chunk: string) => {
        if (result.length < 12000) result += chunk
      })
      child.stdin.on('error', () => resolve(''))
      child.once('error', () => resolve(''))
      child.once('close', (code) => resolve(code === 0 ? result.trim().slice(0, 12000) : ''))
      child.stdin.end(bytes)
    })
    if (!column) return { lines, width, height }
    const mapped = lines.replace(/^(\d+),(\d+),(\d+),/gm, (_, x, y, w) => {
      const center = Math.round((column.left * 1000 + Number(x) * column.width) / width)
      return [center, y, Math.round((Number(w) * column.width) / width), ''].join(',')
    })
    return { lines: mapped, width, height }
  } catch {
    return ''
  }
}
