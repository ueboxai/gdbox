/**
 * sculta_model：内置的参数化建模。模型写 Sculta-Pipe 源码，本机独立进程算出网格，回四视图和 GLB。
 *
 * - 源码、GLB 和清单按版本存在 `<工程>/.gdbox/sculta/<name>/r<N>/`，那里有 .gdignore，Godot 不会导入；
 *   没有工程时存「文档/GDBox/Sculta」。旧版本不覆盖，改尺寸是读出源码、改完再建一版。
 * - 不直接写进游戏资源：GLB 放进工程走 `import_to_project`，和其他素材同一条路。
 * - 引擎输出是米、Y 向上的 glTF，和 Godot 一致；源码里是厘米、Z 向上。回执两种尺寸都给。
 */

import { lstat, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { z } from 'zod'

import { ProjectAssets } from '../../../../godot/aigc/projectAssets'
import { getWorkingProjectPath } from '../../../core/projectTargetContext'
import { assertPathAllowed } from '../../builtin/pathBoundary'
import { defineTool, type UnrealAgentTool } from '../../defineTool'
import { projectPathInput, requireProjectDir } from '../shared'
import { buildMesh, digest, resourceRoot } from './engine'

const identifier = z
  .string()
  .regex(/^[A-Za-z][A-Za-z0-9_]{0,47}$/)
  .refine((s) => !/^(con|prn|aux|nul|com\d|lpt\d)$/i.test(s))
const input = z.object({
  action: z.enum(['list', 'read', 'build']),
  name: identifier
    .optional()
    .describe('模型名，字母开头，只用英文字母、数字、下划线，如 Grille。修改时保持不变'),
  project_path: projectPathInput
    .optional()
    .describe('Godot 工程目录（含 project.godot）。不给就用这条对话绑定的工程'),
  local: z
    .boolean()
    .optional()
    .describe('true = 用「文档」里的模型库，不用工程里的。没有工程时自动如此'),
  code: z
    .string()
    .trim()
    .min(1)
    .max(64000)
    .optional()
    .describe('完整的 Sculta-Pipe 源码，厘米，Z 向上。所有公开命名的零件合成一个网格'),
  base_revision: z
    .number()
    .int()
    .nonnegative()
    .optional()
    .describe('新模型给 0，修改时给 read 返回的 revision'),
  pivot: z
    .enum(['base', 'center', 'origin'])
    .optional()
    .describe('原点：base 底面中心（默认）、center 中心、origin 保留源码里的原点。修改时不给就沿用')
})
const manifest = z.object({
  pivot: z.enum(['base', 'center', 'origin']),
  meshHash: z.string(),
  sourceHash: z.string(),
  sizeCm: z.array(z.number()).length(3),
  triangles: z.number().int().positive(),
  materials: z.array(z.string())
})

/** 显式给的工程必须是真的；没给就用对话的工程，都没有是 undefined（存到「文档」） */
function projectRoot(explicit?: string): string | undefined {
  const dir = explicit?.trim() || getWorkingProjectPath()
  return dir ? requireProjectDir(dir) : undefined
}

async function check(path: string, kind: 'file' | 'directory', max = 0): Promise<void> {
  const entry = await lstat(path)
  if (
    entry.isSymbolicLink() ||
    (kind === 'file' ? !entry.isFile() || entry.size > max : !entry.isDirectory())
  ) {
    throw new Error('Unexpected Sculta path or size: ' + path)
  }
}

async function directory(
  project: string | undefined,
  name?: string,
  create = false
): Promise<string> {
  let path = project ?? (await import('electron')).app.getPath('documents')
  if (project && create) new ProjectAssets(project).metaPath()
  for (const segment of [
    ...(project ? ['.gdbox', 'sculta'] : ['GDBox', 'Sculta']),
    ...(name ? [name] : [])
  ]) {
    path = join(path, segment)
    const denied = assertPathAllowed(path, create ? 'write' : 'read')
    if (denied) throw new Error(denied)
    if (create)
      await mkdir(path).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'EEXIST') throw error
      })
    await check(path, 'directory')
  }
  return path
}

async function latest(path: string): Promise<number> {
  let n = 0
  for (const file of await readdir(path, { withFileTypes: true })) {
    if (file.isDirectory() && /^r[1-9]\d{0,8}$/.test(file.name))
      n = Math.max(n, Number(file.name.slice(1)))
  }
  return n
}

type Revision = z.infer<typeof manifest> & {
  name: string
  revision: number
  source_path: string
  model_path?: string
  code: string
  sourceChanged: boolean
}

async function readRevision(path: string, name: string, revision: number): Promise<Revision> {
  const dir = join(path, 'r' + revision)
  await check(dir, 'directory')
  const source = join(dir, name + '.sculta')
  const model = join(dir, name + '.glb')
  const record = join(dir, 'manifest.json')
  await check(record, 'file', 1024 * 1024)
  await check(source, 'file', 256000)
  const info = manifest.parse(JSON.parse(await readFile(record, 'utf8')))
  const code = await readFile(source, 'utf8')
  // The editable source remains usable even when an export was removed.
  let valid = false
  try {
    await check(model, 'file', 128 * 1024 * 1024)
    valid = digest(await readFile(model)) === info.meshHash
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
  return {
    name,
    revision,
    ...info,
    source_path: source,
    model_path: valid ? model : undefined,
    code,
    sourceChanged: digest(code) !== info.sourceHash
  }
}

const modelTool = defineTool({
  name: 'sculta_model',
  namespace: 'godot.asset',
  input,
  risk: 'mutating',
  riskFor: ({ action }) => (action === 'build' ? 'mutating' : 'safe'),
  concurrency: 'sequential',
  description:
    '内置参数化 3D 建模，在本机运行，不花额度：机械零件、道具、门窗、格栅、建筑构件，倒角、开孔、改尺寸，出 GLB。' +
    '先读技能 sculta-modeling 再写源码。list 列出模型；read 读源码和 revision；build 用完整源码建一个新版本，旧版本保留。' +
    '例：plate=box(120,60,8) | bevel("all",1,3) | cut(cyl(10,12)) | unwrap()。' +
    '回执附四视图和实际尺寸，用户能在对话里转着看。放进工程把 model_path 交给 import_to_project。' +
    '有机造型、角色、照着图片做模型用 generate_3d_model。',
  async execute(args, { signal }) {
    const project = args.local ? undefined : projectRoot(args.project_path)
    const local = !project
    const { action, name } = args
    if (action === 'list') {
      const models: { name: string; revision: number }[] = []
      try {
        const dir = await directory(project)
        for (const file of await readdir(dir, { withFileTypes: true })) {
          if (!file.isDirectory() || !identifier.safeParse(file.name).success) continue
          const revision = await latest(join(dir, file.name))
          if (revision) models.push({ name: file.name, revision })
        }
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e
      }
      return { text: JSON.stringify({ local, models }) }
    }
    if (!name) throw new Error('name required')
    const path = await directory(project, name, action === 'build')
    const current = await latest(path)
    if (action === 'read') {
      if (!current) throw new Error('Model not found')
      const info = await readRevision(path, name, current)
      const rebuild = !info.model_path || info.sourceChanged
      return {
        text: JSON.stringify({ local, ...info, rebuild }),
        details: rebuild ? undefined : info
      }
    }
    if (!args.code || current !== (args.base_revision ?? 0))
      throw new Error(
        'Provide code and current base_revision. Read the model before editing. Current revision: ' +
          current
      )
    // Persist the units too: standalone Sculta defaults to metres.
    const code = /^units\s*\(/.test(args.code) ? args.code : 'units("cm")\n' + args.code
    const pivot = args.pivot ?? (current ? (await readRevision(path, name, current)).pivot : 'base')
    const revision = current + 1
    const stage = await mkdtemp(join(path, '.build-'))
    try {
      const { geometry, report, png } = await buildMesh(
        await resourceRoot(),
        stage,
        name,
        code,
        pivot,
        signal
      )
      const metadata = { ...geometry, sourceHash: digest(code), pivot }
      await writeFile(join(stage, name + '.sculta'), code, { flag: 'wx' })
      await writeFile(join(stage, 'manifest.json'), JSON.stringify(metadata, null, 2), {
        flag: 'wx'
      })
      signal?.throwIfAborted()
      // A non-empty revision directory cannot be replaced by a concurrent rename.
      const target = join(path, 'r' + revision)
      // On Windows the just-closed child can briefly hold its working directory open.
      for (let attempt = 0; ; attempt++) {
        try {
          await rename(stage, target)
          break
        } catch (error) {
          if (
            process.platform !== 'win32' ||
            (error as NodeJS.ErrnoException).code !== 'EPERM' ||
            attempt >= 4 ||
            (await latest(path)) !== current
          )
            throw error
          await delay(50 * 2 ** attempt, undefined, { signal })
        }
      }
      const { code: savedCode, ...info } = await readRevision(path, name, revision)
      if (!info.model_path) throw new Error('GLB verification failed. Read the latest revision.')
      if (savedCode !== code)
        throw new Error('Source changed during build. Read the latest revision.')
      const [x, y, z] = info.sizeCm
      const details = {
        success: true,
        local,
        ...info,
        // Godot 里的尺寸：米，Y 向上
        size_m: [x, z, y].map((n) => n / 100)
      }
      return {
        details,
        text:
          JSON.stringify(details) +
          '\n' +
          report +
          '\n单块实心板上的独立贯穿孔，g 应等于通孔总数；孔连到一起时，检查刀具宽度是否小于孔距。' +
          '预览已显示给用户，符合要求就不要再试建。\n' +
          `放进工程：import_to_project(files=["${info.model_path.replaceAll('\\', '/')}"], destination="res://models"` +
          `${current ? ', overwrite=true' : ''})。`,
        images: [{ data: png, mimeType: 'image/png' }]
      }
    } finally {
      await rm(stage, { recursive: true, force: true, maxRetries: 3 })
    }
  }
})

export function createScultaModelTool(): UnrealAgentTool<unknown> {
  return modelTool as unknown as UnrealAgentTool<unknown>
}
