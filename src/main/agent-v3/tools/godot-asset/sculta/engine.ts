import { createHash } from 'node:crypto'
import { readFile, stat, writeFile, unlink } from 'node:fs/promises'
import { join } from 'node:path'

export function resourceRoot(): Promise<string> {
  return import('electron').then(({ app }) =>
    join(app.isPackaged ? process.resourcesPath : join(app.getAppPath(), 'resources'), 'sculta')
  )
}

export function digest(data: Buffer | string): string {
  return createHash('sha256').update(data).digest('hex')
}

/**
 * 已经并进别的零件、却还会单独再导出一遍的零件名。
 *
 * 引擎只在报告末尾记一句 note，照样算成功；而这里把所有零件合成一个网格，结果就是没上材质的
 * 毛坯叠在成品外面。真机上模型没看见那句 note，把一个发白的货架当成做好了。
 */
export function consumedHelpers(notes: string): string[] {
  const names = /consumed helper\(s\) \[([^\]]+)\]/.exec(notes)?.[1]
  return names ? names.split(',').map((name) => name.trim()) : []
}

// Each build gets a clean scene. The agent can supply Sculta-Pipe, never MCP
// method names, host paths, export types or executable arguments.
async function evaluate(
  root: string,
  dir: string,
  code: string,
  signal?: AbortSignal
): Promise<string> {
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js')
  const { StdioClientTransport } = await import('@modelcontextprotocol/sdk/client/stdio.js')
  const os = process.platform === 'win32' ? 'win' : process.platform === 'darwin' ? 'mac' : 'linux'
  const platform = os + '-' + process.arch
  const manifest = JSON.parse(await readFile(join(root, 'manifest.json'), 'utf8'))
  const pin = manifest.platforms[platform]
  const command = join(root, platform, os === 'win' ? 'sculta-mcp.exe' : 'sculta-mcp')
  // macOS signing can change the binary after the build-time digest check.
  if (!pin || (os !== 'mac' && digest(await readFile(command)) !== pin.sha256)) {
    throw new Error('Sculta binary missing or invalid: ' + platform)
  }
  const client = new Client({ name: 'GDBox', version: '1' })
  const transport = new StdioClientTransport({
    command,
    args: ['--root', dir],
    cwd: dir,
    stderr: 'ignore'
  })
  try {
    signal?.throwIfAborted()
    await client.connect(transport, { timeout: 10000, signal })
    if (client.getServerVersion()?.version !== manifest.version)
      throw new Error('Unexpected Sculta version')
    const result = await client.callTool(
      {
        name: 'eval',
        arguments: {
          code,
          strict: true,
          scene: true,
          out: ['scene.glb', 'preview.png'],
          view: 'quad',
          size: 768
        }
      },
      undefined,
      { timeout: 60000, signal }
    )
    const notes = Array.isArray(result.content)
      ? result.content
          .filter((item) => item.type === 'text')
          .map((item) => item.text)
          .join('\n')
      : ''
    if (result.isError || !notes.startsWith('OK') || /\bWT=(?!ok)|\bNM=[1-9]/.test(notes)) {
      throw new Error(notes.slice(0, 3000) || 'Sculta did not confirm mesh integrity')
    }
    const helpers = consumedHelpers(notes)
    if (helpers.length) {
      throw new Error(
        `${helpers.join('、')} 已经并进别的零件，又会各自再导出一遍，和成品重叠，没有保存。` +
          `把名字改成 ${helpers.map((name) => '_' + name).join('、')}（引用的地方一起改）再 build。`
      )
    }
    return notes.slice(0, 2000)
  } finally {
    await client.close()
  }
}

export type Pivot = 'base' | 'center' | 'origin'
interface Geometry {
  sizeCm: number[]
  triangles: number
  materials: string[]
  meshHash: string
}

// One node with one mesh: Godot then imports a single MeshInstance3D whose origin
// is the requested pivot. Preserve every material and instance.
export async function makeStaticMesh(dir: string, name: string, pivot: Pivot): Promise<Geometry> {
  const { NodeIO, getBounds, Logger } = await import('@gltf-transform/core')
  const { ALL_EXTENSIONS } = await import('@gltf-transform/extensions')
  const { transformPrimitive, prune } = await import('@gltf-transform/functions')
  const io = new NodeIO().registerExtensions(ALL_EXTENSIONS)
  const file = join(dir, 'scene.glb')
  if ((await stat(file)).size > 64 * 1024 * 1024) throw new Error('Sculta GLB exceeds 64 MiB')
  const doc = await io.readBinary(await readFile(file))
  doc.setLogger(new Logger(Logger.Verbosity.ERROR))
  const root = doc.getRoot()
  const scene = root.getDefaultScene() ?? root.listScenes()[0]
  if (!scene) throw new Error('Empty Sculta scene')
  const mesh = doc.createMesh(name)
  let triangles = 0
  const nodes = root.listNodes()
  const { min, max } = getBounds(scene)
  const sizeCm = [0, 2, 1].map((i) => Math.round((max[i] - min[i]) * 100000) / 1000)
  if (!sizeCm.every((n) => Number.isFinite(n) && n > 0))
    throw new Error('Empty or invalid Sculta bounds')
  scene.traverse((node) => {
    for (const source of node.getMesh()?.listPrimitives() ?? []) {
      const count =
        source.getIndices()?.getCount() ?? source.getAttribute('POSITION')?.getCount() ?? 0
      triangles += count / 3
      if (source.getMode() !== 4 || count % 3 || triangles > 500000)
        throw new Error('Expected triangles, limit 500000 per asset')
      const part = source.clone()
      for (const attr of part.listSemantics()) {
        const a = part.getAttribute(attr)!
        part.setAttribute(attr, a.clone().setArray(a.getArray()!.slice()))
      }
      const indices = part.getIndices()
      if (indices) part.setIndices(indices.clone().setArray(indices.getArray()!.slice()))
      const matrix = node.getWorldMatrix()
      if (pivot !== 'origin') {
        for (let i = 0; i < 3; i++)
          matrix[12 + i] -= pivot === 'base' && i === 1 ? min[i] : (min[i] + max[i]) / 2
      }
      transformPrimitive(part, matrix)
      mesh.addPrimitive(part)
    }
  })
  if (!triangles) throw new Error('No Sculta triangles')
  for (const n of nodes) n.dispose()
  scene.addChild(doc.createNode(name).setMesh(mesh))
  await doc.transform(prune({ keepAttributes: true }))
  const bytes = await io.writeBinary(doc)
  // The user may also name their mesh Scene on a case-insensitive volume.
  await unlink(file)
  await writeFile(join(dir, name + '.glb'), bytes, { flag: 'wx' })
  return {
    sizeCm,
    triangles,
    materials: root.listMaterials().map((m) => m.getName()),
    meshHash: digest(Buffer.from(bytes))
  }
}

export async function buildMesh(
  root: string,
  dir: string,
  name: string,
  code: string,
  pivot: Pivot,
  signal?: AbortSignal
): Promise<{ geometry: Geometry; report: string; png: Buffer }> {
  const report = await evaluate(root, dir, code, signal)
  signal?.throwIfAborted()
  const geometry = await makeStaticMesh(dir, name, pivot)
  const png = await readFile(join(dir, 'preview.png'))
  if (png.toString('ascii', 1, 4) !== 'PNG') throw new Error('Sculta preview missing')
  return { geometry, report, png }
}
