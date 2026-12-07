import { mkdtemp, readFile, rm, writeFile } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { LEARNED_TTL_MS, loadModelLearned } from './modelLearned'

const KEY = { providerId: 'p', modelId: 'm', baseUrl: 'https://relay.example' }

let dir: string
let file: string
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'model-learned-'))
  file = join(dir, 'model-learned.json')
})
afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

/** 写盘在后台做，等它落下来 */
async function saved(): Promise<unknown> {
  for (let i = 0; i < 50; i++) {
    try {
      return JSON.parse(await readFile(file, 'utf8'))
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
  }
  throw new Error('没写盘')
}

describe('loadModelLearned', () => {
  it('记一笔，重新打开还在', async () => {
    const store = await loadModelLearned(file)
    store.note(KEY, { rejectedLevels: ['max'] })
    await saved()

    const reopened = await loadModelLearned(file)
    expect(reopened.get(KEY)).toEqual({ rejectedLevels: ['max'] })
  })

  it('两笔合并：格式和被拒的档位各记各的', () => {
    return loadModelLearned(null).then((store) => {
      store.note(KEY, { rejectedLevels: ['max'] })
      store.note(KEY, { thinkingFormat: 'budget' })
      store.note(KEY, { rejectedLevels: ['xhigh', 'max'] })
      expect(store.get(KEY)).toEqual({ thinkingFormat: 'budget', rejectedLevels: ['max', 'xhigh'] })
    })
  })

  it('换了地址就不算数，并且从头记', async () => {
    const store = await loadModelLearned(null)
    store.note(KEY, { rejectedLevels: ['max'] })
    const moved = { ...KEY, baseUrl: 'https://other.example' }

    expect(store.get(moved)).toBeUndefined()
    store.note(moved, { thinkingFormat: 'adaptive' })
    expect(store.get(moved)).toEqual({ thinkingFormat: 'adaptive' })
  })

  it('旧规则（被拒一次就记）下记的不算数', async () => {
    await writeFile(
      file,
      JSON.stringify([{ ...KEY, at: Date.now(), rejectedLevels: ['medium', 'low', 'minimal'] }])
    )
    const store = await loadModelLearned(file)
    expect(store.get(KEY)).toBeUndefined()

    store.note(KEY, { rejectedLevels: ['max'] })
    expect(store.get(KEY)).toEqual({ rejectedLevels: ['max'] })
    // 等新的一笔落盘，否则 afterEach 删目录时撞上后台写盘
    await expect
      .poll(() => readFile(file, 'utf8').then((text) => text.includes('"rule"')))
      .toBe(true)
    expect((await loadModelLearned(file)).get(KEY)).toEqual({ rejectedLevels: ['max'] })
  })

  it('过期后回到用户想要的值重新试', async () => {
    let now = 1_000
    const store = await loadModelLearned(null, () => now)
    store.note(KEY, { rejectedLevels: ['max'] })

    now += LEARNED_TTL_MS - 1
    expect(store.get(KEY)).toBeDefined()
    now += 1
    expect(store.get(KEY)).toBeUndefined()
  })

  it('这几个来源的结论作废，别的不动', async () => {
    const store = await loadModelLearned(null)
    store.note(KEY, { rejectedLevels: ['max'] })
    store.note({ ...KEY, providerId: 'q' }, { rejectedLevels: ['max'] })

    await store.forgetProviders(['p'])

    expect(store.get(KEY)).toBeUndefined()
    expect(store.get({ ...KEY, providerId: 'q' })).toBeDefined()
  })

  it('文件坏了当作什么都没记过', async () => {
    const store = await loadModelLearned(join(dir, 'missing.json'))
    expect(store.get(KEY)).toBeUndefined()
  })
})
