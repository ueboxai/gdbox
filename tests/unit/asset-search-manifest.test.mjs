/** @vitest-environment node */
import { expect, it } from 'vitest'
import { PACK_FILES } from '../../src/main/sqliteDataBase/services/visualPackFiles'
import { validateAssetSearchManifest } from '../../scripts/asset-search-manifest.mjs'

it('只接受路径、大小、摘要全部一一对应的图像搜索包', () => {
  expect(validateAssetSearchManifest([...PACK_FILES].reverse())).toHaveLength(PACK_FILES.length)
  const [first, ...rest] = PACK_FILES
  for (const bad of [
    [],
    rest,
    [...PACK_FILES, first],
    [rest[0], ...rest],
    [{ ...first, path: 'wrong' }, ...rest],
    [{ ...first, size: first.size + 1 }, ...rest],
    [{ ...first, sha256: rest[0].sha256 }, ...rest]
  ])
    expect(() => validateAssetSearchManifest(bad)).toThrow()
})
