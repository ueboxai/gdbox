/**
 * AI 创作的「参考素材」库：根目录连同所有子目录里的图片（#16）。
 *
 * 只查根目录那一层时，用户按角色 / 场景分好的子文件夹在选择器里全看不到。
 */
import type Database from 'better-sqlite3'
import { getAssetDataByFolderKey, type AssetData } from './assetData'

const REFERENCE_IMAGE_EXTENSIONS = new Set(['jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp', 'svg', 'tga'])

export interface ReferenceLibraryFolder {
  folderKey: string
  /** 相对参考库根目录的路径，用 `/` 分隔；根目录自己是空串 */
  path: string
}

export interface ReferenceLibraryContents {
  folders: ReferenceLibraryFolder[]
  assets: AssetData[]
}

export function listReferenceLibraryImages(
  db: Database.Database,
  rootFolderKey: string
): ReferenceLibraryContents {
  const rows = db
    .prepare(
      `WITH RECURSIVE folder_tree(folderKey, path) AS (
         SELECT folderKey, '' FROM assetFolder WHERE folderKey = ? AND isDelete = 0
         UNION ALL
         SELECT af.folderKey,
                CASE WHEN ft.path = '' THEN af.folderName ELSE ft.path || '/' || af.folderName END
         FROM assetFolder af
         JOIN folder_tree ft ON af.fatherKey = ft.folderKey
         WHERE af.isDelete = 0
       )
       SELECT folderKey, path FROM folder_tree`
    )
    .all(rootFolderKey) as ReferenceLibraryFolder[]

  const folders = rows
    .slice()
    .sort((a, b) => a.path.localeCompare(b.path, undefined, { sensitivity: 'base' }))

  const assets = folders
    .flatMap((folder) => getAssetDataByFolderKey(db, folder.folderKey, 'modifiedTime', 'desc'))
    .filter((asset) => {
      const ext = String(asset.fileExtension || '')
        .trim()
        .toLowerCase()
        .replace(/^\./, '')
      return REFERENCE_IMAGE_EXTENSIONS.has(ext)
    })
    .sort((a, b) => String(b.updated_at || '').localeCompare(String(a.updated_at || '')))

  // 只留子树里有图的文件夹；中间层自己没图、孙目录有图的也要留，选它看的是整棵子树
  const pathByKey = new Map(folders.map((folder) => [folder.folderKey, folder.path]))
  const imagePaths = new Set(assets.map((asset) => pathByKey.get(asset.folderKey) ?? ''))
  return {
    folders: folders.filter(
      (folder) =>
        folder.path === '' ||
        [...imagePaths].some((p) => p === folder.path || p.startsWith(`${folder.path}/`))
    ),
    assets
  }
}
