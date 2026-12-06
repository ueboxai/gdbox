import Database from 'better-sqlite3'
import { describe, expect, it } from 'vitest'
import { listReferenceLibraryImages } from './aigcReferenceLibrary'
import { createAssetData, deleteAssetData, initAssetDataModel } from './assetData'
import { createAssetFolder, initAssetFolderModel } from './assetFolder'

function seed(): Database.Database {
  const db = new Database(':memory:')
  initAssetDataModel(db)
  initAssetFolderModel(db)
  db.prepare(
    `INSERT INTO assetFolder (folderKey, fatherKey, type, folderName, fullPath, pathArray, depth, ancestorKeys, isDelete)
     VALUES ('ref', NULL, 'folder', '参考素材', '/', '[]', 0, '[]', 0)`
  ).run()
  createAssetFolder(db, {
    folderKey: 'chars',
    fatherKey: 'ref',
    type: 'folder',
    folderName: '角色'
  })
  createAssetFolder(db, {
    folderKey: 'hero',
    fatherKey: 'chars',
    type: 'folder',
    folderName: '主角'
  })
  createAssetFolder(db, { folderKey: 'empty', fatherKey: 'ref', type: 'folder', folderName: '空' })
  return db
}

function addAsset(db: Database.Database, assetKey: string, folderKey: string, ext: string): void {
  createAssetData(db, {
    assetKey,
    assetName: assetKey,
    folderKey,
    fileExtension: ext,
    filePath: `${assetKey}.${ext}`
  } as Parameters<typeof createAssetData>[1])
}

describe('listReferenceLibraryImages', () => {
  it('包含所有子目录里的图片，并给出相对路径', () => {
    const db = seed()
    addAsset(db, 'root.png', 'ref', 'png')
    addAsset(db, 'hero.jpg', 'hero', 'jpg')
    addAsset(db, 'notes.txt', 'chars', 'txt')

    const result = listReferenceLibraryImages(db, 'ref')

    expect(result.assets.map((a) => a.assetKey).sort()).toEqual(['hero.jpg', 'root.png'])
    // 「角色」自己没图但孙目录有，要留；「空」整棵子树没图，不列
    expect(result.folders).toEqual([
      { folderKey: 'ref', path: '' },
      { folderKey: 'chars', path: '角色' },
      { folderKey: 'hero', path: '角色/主角' }
    ])
  })

  it('跳过已删除的资产', () => {
    const db = seed()
    addAsset(db, 'gone.png', 'hero', 'png')
    deleteAssetData(db, 'gone.png')

    expect(listReferenceLibraryImages(db, 'ref').assets).toEqual([])
  })

  it('同一秒导入的图按名字排，顺序稳定', () => {
    const db = seed()
    addAsset(db, 'b.png', 'hero', 'png')
    addAsset(db, 'a.png', 'ref', 'png')
    db.prepare("UPDATE assetData SET updated_at = '2026-12-01 10:00:00'").run()

    expect(listReferenceLibraryImages(db, 'ref').assets.map((a) => a.assetKey)).toEqual([
      'a.png',
      'b.png'
    ])
  })

  it('fatherKey 绕成环也能返回，图片不重复', () => {
    const db = seed()
    addAsset(db, 'hero.png', 'hero', 'png')
    // 参考素材 → 角色 → 主角 → 参考素材 → …
    db.prepare("UPDATE assetFolder SET fatherKey = 'hero' WHERE folderKey = 'ref'").run()

    const result = listReferenceLibraryImages(db, 'ref')
    expect(result.assets.map((a) => a.assetKey)).toEqual(['hero.png'])
    expect(result.folders.map((f) => f.folderKey)).toEqual(['ref', 'chars', 'hero'])
  })
})
