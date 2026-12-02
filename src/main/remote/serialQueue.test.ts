import { expect, it } from 'vitest'

import { createSerialQueue } from './serialQueue'

it('一次只跑一个，按排队顺序；前一个失败不挡后面的', async () => {
  const serially = createSerialQueue()
  const log: string[] = []
  const step =
    (name: string, ms: number, fail = false) =>
    async (): Promise<void> => {
      log.push(`${name}:start`)
      await new Promise((resolve) => setTimeout(resolve, ms))
      log.push(`${name}:end`)
      if (fail) throw new Error(name)
    }

  const a = serially(step('a', 20, true))
  const b = serially(step('b', 1))
  await expect(a).rejects.toThrow('a')
  await b

  expect(log).toEqual(['a:start', 'a:end', 'b:start', 'b:end'])
})
