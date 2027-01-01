import { expect, it } from 'vitest'

import { newestCodex } from './codexBinary'

const versions: Record<string, string> = {
  old: 'codex-cli 0.98.0',
  newest: 'codex-cli 0.171.0',
  middle: 'codex-cli 0.120.4'
}

const probe = async (file: string): Promise<string> => {
  if (!versions[file]) throw new Error('cannot start')
  return versions[file]
}

it('装了好几个时用最新的，按数字比而不是按字母', async () => {
  expect(await newestCodex(async () => ['old', 'newest', 'broken', 'middle'], probe)).toBe('newest')
})

it('一个都起不来就是没装', async () => {
  expect(await newestCodex(async () => ['broken'], probe)).toBeNull()
  expect(await newestCodex(async () => [], probe)).toBeNull()
})
