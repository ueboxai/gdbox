// @vitest-environment node
import { mkdtemp, rm, writeFile, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { it, expect } from 'vitest'
import { Document, NodeIO, getBounds } from '@gltf-transform/core'
import { consumedHelpers, makeStaticMesh } from './engine'

it('认出并进别的零件后还会单独导出的零件', () => {
  expect(
    consumedHelpers(
      "OK [5.98ms] parts=4 unit=cm\nnote: scene includes 3 consumed helper(s) [boards, legs, rails]; prefix with '_' or del() to omit"
    )
  ).toEqual(['boards', 'legs', 'rails'])
  expect(consumedHelpers('OK [0.07ms] parts=2 unit=cm')).toEqual([])
})

it('bakes repeated nodes exactly once, combines them and places the pivot at bottom centre', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sculta-geometry-'))
  try {
    const io = new NodeIO()
    const doc = new Document()
    const scene = doc.createScene()
    const buffer = doc.createBuffer()
    const position = doc
      .createAccessor()
      .setType('VEC3')
      .setBuffer(buffer)
      .setArray(new Float32Array([0, 0, 0, 1, 0, 0, 0, 2, 3]))
    const mat = doc.createMaterial('Metal')
    const mesh = doc
      .createMesh()
      .addPrimitive(doc.createPrimitive().setAttribute('POSITION', position).setMaterial(mat))
    scene.addChild(doc.createNode().setMesh(mesh).setTranslation([3, 4, 5]))
    scene.addChild(doc.createNode().setMesh(mesh).setTranslation([6, 4, 5]))
    await writeFile(join(dir, 'scene.glb'), await io.writeBinary(doc))
    const result = await makeStaticMesh(dir, 'scene', 'base')
    expect(result).toMatchObject({ sizeCm: [400, 300, 200], triangles: 2, materials: ['Metal'] })
    const loaded = (await io.readBinary(await readFile(join(dir, 'scene.glb')))).getRoot()
    expect(loaded.listMeshes()).toHaveLength(1)
    expect(loaded.listMeshes()[0].listPrimitives()).toHaveLength(2)
    expect(getBounds(loaded.listScenes()[0])).toEqual({ min: [-2, 0, -1.5], max: [2, 2, 1.5] })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
