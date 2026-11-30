import { describe, expect, it } from 'vitest'
import { PROVIDER_CATALOG } from './catalog'
import { RELAY_PREFERRED } from './relayConnect'

/**
 * 推荐顺序是手写的。目录换代（同步 models.dev、下线旧型号）时它不会自己跟着变，
 * 写错一个 ID 就静悄悄地永远挑不中。这里卡住：清单里每个 ID 都得在内置目录的对应用途里。
 */
describe('RELAY_PREFERRED', () => {
  it.each(['chat', 'image', 'embedding'] as const)('%s 的推荐模型都在内置目录里', (use) => {
    const known = new Set(
      PROVIDER_CATALOG.filter((entry) => entry.kind === use).flatMap((entry) =>
        entry.models.map((model) => model.id)
      )
    )
    expect(RELAY_PREFERRED[use].filter((id) => !known.has(id))).toEqual([])
  })
})
