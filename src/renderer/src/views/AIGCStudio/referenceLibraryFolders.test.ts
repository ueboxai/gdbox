import { describe, expect, it } from 'vitest'
import {
  filterReferenceLibraryAssets,
  referenceLibrarySubfolderPaths,
  type ReferenceLibraryFolder
} from './referenceLibraryFolders'

const folders: ReferenceLibraryFolder[] = [
  { folderKey: 'ref', path: '' },
  { folderKey: 'chars', path: '角色' },
  { folderKey: 'chars-reimported', path: '角色' },
  { folderKey: 'hero', path: '角色/主角' },
  { folderKey: 'chars2', path: '角色2' }
]

const assets = [
  { assetKey: 'root', folderKey: 'ref' },
  { assetKey: 'a', folderKey: 'chars' },
  { assetKey: 'b', folderKey: 'chars-reimported' },
  { assetKey: 'hero', folderKey: 'hero' },
  { assetKey: 'other', folderKey: 'chars2' }
]

describe('referenceLibrarySubfolderPaths', () => {
  it('不列根目录，同名的文件夹记录只列一次', () => {
    expect(referenceLibrarySubfolderPaths(folders)).toEqual(['角色', '角色/主角', '角色2'])
  })
})

describe('filterReferenceLibraryAssets', () => {
  it('没选子目录时是全部', () => {
    expect(filterReferenceLibraryAssets(assets, folders, '')).toBe(assets)
  })

  it('选中子目录看整棵子树，同名记录合在一起，不误配前缀相同的兄弟目录', () => {
    expect(
      filterReferenceLibraryAssets(assets, folders, '角色').map((asset) => asset.assetKey)
    ).toEqual(['a', 'b', 'hero'])
  })
})
