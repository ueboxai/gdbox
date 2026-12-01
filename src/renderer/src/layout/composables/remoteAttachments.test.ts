import { describe, expect, it, vi } from 'vitest'

import type { RemoteAttachment } from '@core/shared/remoteAccess'

vi.mock('@renderer/api/remote', () => ({ remoteAPI: {} }))
vi.mock('@renderer/utils/imageUpload', () => ({}))

const { prepareTurn } = await import('./remoteAttachments')
type Readers = Parameters<typeof prepareTurn>[2]

const file = (name: string, mime = 'application/octet-stream'): RemoteAttachment => ({
  path: `D:/u/${name}`,
  name,
  mime,
  size: 10
})

function readers(overrides: Partial<Readers> = {}): Readers {
  return {
    image: vi.fn(async (f) => `data:image/jpeg;base64,${f.name}`),
    document: vi.fn(async (f) => ({ text: `### 文件：${f.name}` })),
    pathOnly: (f) => `路径：${f.path}`,
    ...overrides
  }
}

describe('prepareTurn', () => {
  it('只有文字：原样，不带附件上下文', async () => {
    expect(await prepareTurn('hi', [], readers())).toEqual({ content: 'hi' })
  })

  it('图内联、文档和表格解析成正文、音视频只给路径、别的格式给路径', async () => {
    const r = readers()
    const turn = await prepareTurn(
      '看看',
      [
        file('a.png', 'image/png'),
        file('说明.pdf'),
        file('数值.xlsx'),
        file('clip.mp4', 'video/mp4'),
        file('pack.zip')
      ],
      r
    )
    expect(turn.content).toEqual([
      { type: 'text', text: '看看' },
      { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,a.png', detail: 'auto' } }
    ])
    expect(turn.context).toBe(
      ['### 文件：说明.pdf', '### 文件：数值.xlsx', '路径：D:/u/pack.zip'].join('\n\n---\n\n')
    )
    expect(turn.mediaFiles).toEqual([
      { filePath: 'D:/u/clip.mp4', fileName: 'clip.mp4', kind: 'video' }
    ])
    expect(turn.files).toEqual([
      { fileName: '说明.pdf', kind: 'document' },
      { fileName: '数值.xlsx', kind: 'excel' },
      { fileName: 'clip.mp4', kind: 'video' },
      { fileName: 'pack.zip', kind: 'document' }
    ])
  })

  it('解析不了、图读不了：退回只给路径，话照发', async () => {
    const turn = await prepareTurn(
      '',
      [file('坏.docx'), file('b.webp', 'image/webp')],
      readers({ document: vi.fn(async () => null), image: vi.fn(async () => null) })
    )
    expect(turn.content).toBe('')
    expect(turn.context).toBe('路径：D:/u/坏.docx\n\n---\n\n路径：D:/u/b.webp')
  })
})
