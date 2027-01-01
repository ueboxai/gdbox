import { PACK_FILES } from '../src/main/sqliteDataBase/services/visualPackFiles.ts'

/** 在读本地大文件和访问存储之前核对整份清单。返回应用内的规范路径。 */
export function validateAssetSearchManifest(files) {
  if (!Array.isArray(files) || !files.length || files.length !== PACK_FILES.length)
    throw new Error('安装包文件数量与 visualPackFiles.ts 不一致')
  const expected = new Map(PACK_FILES.map((file) => [file.path, file]))
  for (const file of files) {
    const spec = expected.get(file?.path)
    if (!spec || spec.size !== file.size || spec.sha256 !== file.sha256)
      throw new Error(`安装包文件不匹配或重复：${file?.path}`)
    expected.delete(file.path)
  }
  return [...PACK_FILES].sort((a, b) => a.size - b.size)
}
