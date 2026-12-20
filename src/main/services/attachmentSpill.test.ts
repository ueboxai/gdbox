/**
 * 守的是那次真机事故：一份 4MB 的会话历史被拖进输入框，全文拼进用户消息，
 * 一条消息超过 100 万 token 的窗口，这条对话从此每次重发都失败。
 *
 * 钉住的修法：太长的文档**只给路径**，而且给出的路径必须是模型真的读得了的东西。
 */

import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import {
  INLINE_DOCUMENT_MAX_TOKENS,
  fitDocumentForPrompt,
  saveAttachmentBuffer,
  sweepExpiredFiles
} from './attachmentSpill'

const root = path.join(os.tmpdir(), `ub-spill-test-${process.pid}`)
const spillDir = path.join(root, 'spill')

beforeAll(async () => {
  await fs.mkdir(root, { recursive: true })
})

afterAll(async () => {
  await fs.rm(root, { recursive: true, force: true })
})

/** 一份远超上限的中文文档：一个汉字算一个 token */
const longText = (lines: number): string =>
  Array.from({ length: lines }, (_, i) => `第 ${i + 1} 轮：继续改进默认界面系统的间距与配色`).join(
    '\n'
  )

describe('装得下的文档', () => {
  it('全文进对话，文件名那一行在前', async () => {
    const result = await fitDocumentForPrompt({
      filePath: path.join(root, 'short.md'),
      fileName: 'short.md',
      content: '# 策划案\n\n正文',
      dir: spillDir
    })

    expect(result).toEqual({
      success: true,
      text: '### 文件：short.md\n\n# 策划案\n\n正文',
      referenced: false
    })
  })

  it('按 token 而不是按字符判：英文文档字符数超过上限照样全文进对话', async () => {
    // 3.5 个字符约一个 token，上限的两倍字符数只有上限的六成 token
    const content = 'word '.repeat((INLINE_DOCUMENT_MAX_TOKENS * 2) / 5)
    expect(content.length).toBeGreaterThan(INLINE_DOCUMENT_MAX_TOKENS)

    const result = await fitDocumentForPrompt({
      filePath: path.join(root, 'english.md'),
      fileName: 'english.md',
      content,
      dir: spillDir
    })

    expect(result).toMatchObject({ success: true, referenced: false })
  })
})

describe('太长的文档', () => {
  it('纯文本：只给原文件路径，正文一个字不进对话，也不另存副本', async () => {
    const content = longText(8000)
    const filePath = path.join(root, '会话历史.md')
    await fs.writeFile(filePath, content, 'utf8')

    const result = await fitDocumentForPrompt({
      filePath,
      fileName: '会话历史.md',
      content,
      dir: spillDir
    })

    if (!result.success) throw new Error(result.error)
    expect(result.referenced).toBe(true)
    expect(result.text).toContain('### 文件：会话历史.md')
    expect(result.text).toContain(`原文件：${filePath}`)
    expect(result.text).toContain('8000 行')
    expect(result.text).not.toContain('第 4000 轮')
    expect(result.text).not.toContain('解析出的文本：')
    // 说明本身必须短 —— 它每轮都跟着历史重发
    expect(result.text.length).toBeLessThan(1000)
    await expect(fs.access(spillDir)).rejects.toThrow()
  })

  it('带 BOM 的纯文本也认得出是同一份，不另存', async () => {
    const content = longText(8000)
    const filePath = path.join(root, 'bom.txt')
    await fs.writeFile(
      filePath,
      Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(content)])
    )

    const result = await fitDocumentForPrompt({
      filePath,
      fileName: 'bom.txt',
      content,
      dir: spillDir
    })

    if (!result.success) throw new Error(result.error)
    expect(result.text).not.toContain('解析出的文本：')
  })

  it('PDF 这类容器：解析出的文本落盘，路径给模型，落盘内容就是解析结果', async () => {
    const content = longText(8000)
    const filePath = path.join(root, '案子.pdf')
    await fs.writeFile(filePath, Buffer.from([0x25, 0x50, 0x44, 0x46, 0x00, 0x01]))

    const result = await fitDocumentForPrompt({
      filePath,
      fileName: '案子.pdf',
      content,
      dir: spillDir
    })

    if (!result.success) throw new Error(result.error)
    expect(result.referenced).toBe(true)
    expect(result.text).toContain(`原文件：${filePath}`)
    const textPath = /解析出的文本：(.+)/.exec(result.text)?.[1] ?? ''
    expect(path.dirname(textPath)).toBe(spillDir)
    expect(await fs.readFile(textPath, 'utf8')).toBe(content)
    // 让模型去读的是解析出的文本，不是它读不了的 PDF
    expect(result.text).toContain(`在 ${textPath} 里定位`)
  })

  it('同一份内容再来一次，路径不变、不堆副本', async () => {
    const content = longText(8000)
    const filePath = path.join(root, '案子.pdf')
    const before = await fs.readdir(spillDir)

    const result = await fitDocumentForPrompt({
      filePath,
      fileName: '案子.pdf',
      content,
      dir: spillDir
    })

    expect(result.success).toBe(true)
    expect(await fs.readdir(spillDir)).toEqual(before)
  })

  it('文本存不下来就如实报错，不把全文塞回对话', async () => {
    // 拿一个已存在的文件当目录用，mkdir 必然失败
    const blocker = path.join(root, 'blocker')
    await fs.writeFile(blocker, 'x')

    const result = await fitDocumentForPrompt({
      filePath: path.join(root, '不存在.pdf'),
      fileName: '不存在.pdf',
      content: longText(8000),
      dir: path.join(blocker, 'sub')
    })

    expect(result.success).toBe(false)
    if (result.success) return
    expect(result.error).toContain('不存在.pdf')
    expect(result.error).toContain('临时目录')
  })
})

describe('没有路径的文件落盘', () => {
  it('扩展名保留（解析器按它认格式），内容原样', async () => {
    const dir = path.join(root, 'buffers')
    const saved = await saveAttachmentBuffer('报告.docx', new Uint8Array([1, 2, 3]), dir)

    expect(path.dirname(saved)).toBe(dir)
    expect(path.extname(saved)).toBe('.docx')
    expect([...(await fs.readFile(saved))]).toEqual([1, 2, 3])
  })

  it('文件名里带路径也写不到目录外面', async () => {
    const dir = path.join(root, 'buffers')
    const saved = await saveAttachmentBuffer('..\\..\\evil/../x.md', new Uint8Array([1]), dir)

    expect(path.dirname(saved)).toBe(dir)
    expect(path.basename(saved).endsWith('-x.md')).toBe(true)
  })

  it('同一份内容再存一次：刷新修改时间，清理不会把刚交出去的路径删掉', async () => {
    const dir = path.join(root, 'reuse')
    const first = await saveAttachmentBuffer('旧报告.md', new Uint8Array([7, 8]), dir)
    const eightDaysAgo = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000)
    await fs.utimes(first, eightDaysAgo, eightDaysAgo)

    const again = await saveAttachmentBuffer('旧报告.md', new Uint8Array([7, 8]), dir)
    await sweepExpiredFiles(dir)

    expect(again).toBe(first)
    expect([...(await fs.readFile(again))]).toEqual([7, 8])
  })
})

describe('过期清理', () => {
  it('只删过期的；目录不存在也不抛', async () => {
    const dir = path.join(root, 'sweep')
    await fs.mkdir(dir, { recursive: true })
    const old = path.join(dir, 'old.md')
    const fresh = path.join(dir, 'fresh.md')
    await fs.writeFile(old, 'a')
    await fs.writeFile(fresh, 'b')
    const tenDaysAgo = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000)
    await fs.utimes(old, tenDaysAgo, tenDaysAgo)

    await sweepExpiredFiles(dir)

    expect(await fs.readdir(dir)).toEqual(['fresh.md'])
    await expect(sweepExpiredFiles(path.join(root, 'nope'))).resolves.toBeUndefined()
  })
})
