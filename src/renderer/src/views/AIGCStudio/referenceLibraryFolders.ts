/** 参考库选择器的子目录筛选（#16）。路径相对参考库根目录，用 `/` 分隔，根目录是空串。 */

export interface ReferenceLibraryFolder {
  folderKey: string
  path: string
}

/**
 * 筛选按钮要列的子目录路径。
 * 同一个父目录下可能有两条同名的文件夹记录（重新导入过），磁盘上是同一个目录，只列一次。
 */
export function referenceLibrarySubfolderPaths(folders: ReferenceLibraryFolder[]): string[] {
  return [...new Set(folders.map((folder) => folder.path).filter((path) => path !== ''))]
}

/** 选中某个子目录时看它整棵子树；空串是整个参考库 */
export function filterReferenceLibraryAssets<T extends { folderKey: string }>(
  assets: T[],
  folders: ReferenceLibraryFolder[],
  selectedPath: string
): T[] {
  if (!selectedPath) return assets
  const pathByKey = new Map(folders.map((folder) => [folder.folderKey, folder.path]))
  return assets.filter((asset) => {
    const path = pathByKey.get(asset.folderKey) ?? ''
    return path === selectedPath || path.startsWith(`${selectedPath}/`)
  })
}
