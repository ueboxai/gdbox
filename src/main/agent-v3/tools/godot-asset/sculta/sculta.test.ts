// @vitest-environment node
import { existsSync } from 'node:fs'
import { mkdtemp, rm, writeFile, readdir, readFile, rename } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, afterEach, it, expect, vi } from 'vitest'
import { createScultaModelTool } from './index'
import { digest } from './engine'

const context = vi.hoisted(() => ({ project: '', documents: '', working: '', build: vi.fn() }))
vi.mock('node:fs/promises', async (original) => {
  const fs = await original<typeof import('node:fs/promises')>()
  return { ...fs, rename: vi.fn(fs.rename) }
})
vi.mock('../../../core/projectTargetContext', () => ({
  getWorkingProjectPath: () => context.working || undefined
}))
vi.mock('electron', () => ({
  app: { getAppPath: () => process.cwd(), getPath: () => context.documents }
}))
vi.mock('./engine', async (original) => ({
  ...(await original<typeof import('./engine')>()),
  buildMesh: context.build
}))

const tool = createScultaModelTool()
type Result = ReturnType<typeof tool.execute>
const model = (args: Record<string, unknown>): Result => tool.execute('build', args as never)
const textOf = async (result: Result): Promise<string> => JSON.stringify((await result).content)
const input = { action: 'build', name: 'Door', code: 'door=box(100,20,220)' }
let dir: string

beforeEach(async () => {
  context.project = await mkdtemp(join(tmpdir(), 'sculta-test-'))
  context.documents = await mkdtemp(join(tmpdir(), 'sculta-docs-'))
  await writeFile(join(context.project, 'project.godot'), 'config_version=5\n')
  context.working = context.project
  dir = join(context.project, '.gdbox', 'sculta', 'Door')
  context.build
    .mockReset()
    .mockImplementation(async (_root: string, stage: string, name: string) => {
      await writeFile(join(stage, name + '.glb'), 'test')
      return {
        geometry: {
          sizeCm: [99.5, 20, 220],
          triangles: 12,
          materials: ['Frame'],
          meshHash: digest('test')
        },
        report: 'ok',
        png: Buffer.from('png')
      }
    })
})
afterEach(async () => {
  vi.mocked(rename).mockClear()
  await rm(context.project, { recursive: true, force: true })
  await rm(context.documents, { recursive: true, force: true })
})

it.runIf(process.platform === 'win32')('目录短暂被占用时只重试改名，不重新建模', async () => {
  vi.mocked(rename).mockRejectedValueOnce(
    Object.assign(new Error('directory in use'), { code: 'EPERM' })
  )
  expect((await model(input)).details).toMatchObject({ revision: 1 })
  expect(rename).toHaveBeenCalledTimes(2)
  expect(context.build).toHaveBeenCalledTimes(1)
})

it('存进工程的 .gdbox（Godot 不导入），旧版本保留，修改要带上最新 revision', async () => {
  const first = await model(input)
  expect(first.details).toMatchObject({ revision: 1, model_path: join(dir, 'r1', 'Door.glb') })
  expect(existsSync(join(context.project, '.gdbox', '.gdignore'))).toBe(true)
  await expect(model(input)).rejects.toThrow(/revision/)
  await model({ ...input, code: 'door=box(120,20,220)', base_revision: 1 })
  expect(await readFile(join(dir, 'r1', 'Door.sculta'), 'utf8')).toBe('units("cm")\n' + input.code)
  expect((await model({ action: 'read', name: 'Door' })).details).toMatchObject({
    revision: 2,
    code: 'units("cm")\ndoor=box(120,20,220)'
  })
  expect(await textOf(model({ action: 'list' }))).toContain('Door')
})

it('尺寸取自建出来的网格，另给 Godot 的米制尺寸；只有更新时才提示覆盖', async () => {
  const first = await model(input)
  // 源码写的是 100，网格量出来是 99.5：回执跟着网格走
  expect(first.details).toMatchObject({
    sizeCm: [99.5, 20, 220],
    size_m: [0.995, 2.2, 0.2]
  })
  const firstText = JSON.stringify(first.content)
  expect(firstText).toContain('import_to_project')
  expect(firstText).not.toContain('overwrite')
  expect(await textOf(model({ ...input, base_revision: 1 }))).toContain('overwrite=true')
})

it('没有工程或 local=true 时存到「文档」，和工程里的分开', async () => {
  const path = join(context.documents, 'GDBox', 'Sculta', 'Door', 'r1', 'Door.glb')
  expect((await model({ ...input, local: true })).details).toMatchObject({
    local: true,
    model_path: path
  })
  expect(await textOf(model({ action: 'list' }))).not.toContain('Door')
  context.working = ''
  expect((await model({ action: 'read', name: 'Door' })).details).toMatchObject({
    model_path: path
  })
})

it('拒绝越界的名字和不是 Godot 工程的目录；建模失败不留半成品', async () => {
  await expect(model({ ...input, name: '../Box' })).rejects.toThrow()
  await expect(model({ ...input, project_path: context.documents })).rejects.toThrow(
    /project\.godot/
  )
  context.build.mockRejectedValueOnce(new Error('bad geometry'))
  await expect(model(input)).rejects.toThrow('bad geometry')
  expect(await readdir(dir)).toEqual([])
})

it('GLB 或源码被改过：read 说要重建，不拿旧预览当结果', async () => {
  await model(input)
  await writeFile(join(dir, 'r1', 'Door.glb'), 'changed')
  const read = await model({ action: 'read', name: 'Door' })
  expect(read.details).toBeUndefined()
  expect(JSON.stringify(read.content)).toContain('\\"rebuild\\":true')
})

it('列出和读取是只读，建模才算写入', () => {
  const riskFor = tool.unrealBox.riskFor!
  expect(riskFor({ action: 'list' })).toBe('safe')
  expect(riskFor({ action: 'read' })).toBe('safe')
  expect(riskFor({ action: 'build' })).toBe('mutating')
})
