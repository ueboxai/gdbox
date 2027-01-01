/** 桌面端和插件构建脚本共用。新版 Epic 启动器按安装 ID 追加记录。 */
interface Installation {
  installationId: string
  artifactId: string
  dir: string
  version: string
}

export function launcherEngines(raw: string): { engines: Installation[]; ok: boolean } {
  const latest = new Map<string, Installation>()
  let ok = true
  for (const line of raw.split(/\r?\n/)) {
    if (!line.trim()) continue
    try {
      const entry = JSON.parse(line.trim()) as Installation | null
      if (entry?.installationId) latest.set(entry.installationId, entry)
    } catch {
      // 日志末行可能只写了一半。保留其余记录，但不能把本次读取当成完整快照。
      ok = false
    }
  }
  const engines = [...latest.values()].filter(
    ({ artifactId, dir, version }) =>
      /^UE_\d+\.\d+$/.test(artifactId) &&
      typeof dir === 'string' &&
      !!dir &&
      typeof version === 'string' &&
      !!version
  )
  return { engines, ok }
}
