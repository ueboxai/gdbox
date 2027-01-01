// @vitest-environment node
import { describe, it, expect, afterEach } from 'vitest'
import Database from 'better-sqlite3'
import { load as loadVectors } from 'sqlite-vec'
import { applyVaultSchema } from '../vaultSchema'
import { namesField, parseAssetQuery } from '../../../shared/assetDiscovery'
import { measureModel } from '../services/assetMeasurements'
import { initDiscoveryIndex, nextFiles, storeEvidence } from './assetDiscoveryIndex'
import { rankDiscovery, type DiscoveryPage } from './assetDiscovery'
import { initAssetSearchIndexModel, syncAssetSearchIndex } from './assetSearchIndex'

let db: Database.Database
afterEach(() => db?.close())
function add(key: string, name: string): void {
  db.prepare("INSERT INTO assetData(assetKey,assetName,folderKey) VALUES(?,?,'root')").run(
    key,
    name
  )
}
function init(): void {
  db = new Database(':memory:')
  applyVaultSchema(db)
  db.exec("INSERT INTO assetFolder(folderKey,folderName,type) VALUES('root','Test','folder')")
  add('old', '路灯')
  initDiscoveryIndex(db)
  add('exact', '路灯')
  add('missing', '路灯')
  add('wrong', '灯头')
  add('large', '路灯')
  const heights: Record<string, number> = { old: 302, exact: 300, wrong: 300, large: 422 }
  const rows = nextFiles(db, 20)
  storeEvidence(
    db,
    rows,
    rows.map((row) => ({ facts: { zCm: heights[row.assetKey], triangles: 396 } })),
    new Map(),
    false
  )
}
describe('local asset discovery', () => {
  it.each([
    ['找出3米高的路灯', '路灯', 'zCm', 'near', 300],
    ['不超过三米的路灯', '路灯', 'zCm', '<=', 300],
    ['宽度小于300毫米的门', '门', 'xCm', '<', 30],
    ['height >= 2.5m', '', 'zCm', '>=', 250],
    ['三角面数低于一万的椅子', '椅子', 'triangles', '<', 10000],
    ['椅子，三角形少于5k', '椅子', 'triangles', '<', 5000],
    ['3个材质槽', '', 'materials', '=', 3],
    ['4K贴图', '贴图', 'pixels', '=', 4096],
    ['未开启Nanite的石头', '石头', 'nanite', '=', 0]
  ])('parses %s', (query, text, field, op, value) => {
    expect(parseAssetQuery(String(query))).toMatchObject({
      text,
      constraints: [{ field, op, value }]
    })
  })
  it.each(['一面墙', '两面墙', '3面镜子', '地面2'])('「%s」里的「面」不当面数', (query) => {
    expect(parseAssetQuery(query)).toMatchObject({ text: query, constraints: [] })
  })
  it.each([
    ['5000面的椅子', '=', 5000],
    ['1万面的椅子', '=', 10000],
    ['低于50面的椅子', '<', 50]
  ])('「%s」仍按面数找', (query, op, value) => {
    expect(parseAssetQuery(query).constraints).toMatchObject([{ field: 'triangles', op, value }])
  })
  it.each([
    ['SM_House_LOD1', false],
    ['Wall_10m', false],
    ['T_Wood_4k', false],
    ['SM_NaniteRock', false],
    ['3米高的路灯', true],
    ['面数低于一万的椅子', true],
    ['LOD数量3的房子', true],
    ['分辨率4k的贴图', true]
  ])('%s 是否写明字段：%s', (query, expected) => {
    expect(parseAssetQuery(query).constraints.some(namesField)).toBe(expected)
  })
  it('keeps exact hits and suggestions separate, respecting hard constraints and pagination', () => {
    init()
    const search = (q: string, offset = 0): DiscoveryPage =>
      rankDiscovery(db, { offset }, parseAssetQuery(q))
    const result = search('找出3米高的路灯')
    expect(result.total).toBe(1)
    expect(result.nearby).toBe(1)
    expect(result.rows.map((r) => [r.assetKey, r.nearby])).toEqual([
      ['exact', false],
      ['old', true]
    ])
    expect(search('3米高的路灯', 1).rows[0].assetKey).toBe('old')
    expect(search('正好3米高的路灯').nearby).toBe(0)
    expect(search('3米左右的路灯').total).toBe(2)
    expect(search('高度不超过3米的路灯，三角形低于一万').rows.map((r) => r.assetKey)).toEqual([
      'exact'
    ])
    expect(search('高度2.9到3.2米的路灯').total).toBe(2)
    expect(search('小于300cm的路灯').total).toBe(0)
    expect(search('三角形<396').total).toBe(0)
  })
  it('handles replacement, soft-delete, restore, permanent delete and stale reads', () => {
    init()
    db.exec("UPDATE assetData SET filePath='a' WHERE assetKey='exact'")
    const old = nextFiles(db, 1)
    db.exec("UPDATE assetData SET filePath='b' WHERE assetKey='exact'")
    storeEvidence(db, old, [{ facts: { zCm: 300 } }], new Map(), false)
    expect(nextFiles(db, 1)).toHaveLength(1)
    db.exec("UPDATE assetData SET isDelete=1 WHERE assetKey='exact'")
    expect(nextFiles(db, 1)).toHaveLength(0)
    db.exec("UPDATE assetData SET isDelete=0 WHERE assetKey='exact'")
    expect(nextFiles(db, 1)).toHaveLength(1)
    db.exec("DELETE FROM assetData WHERE assetKey='exact'")
    expect(nextFiles(db, 1)).toHaveLength(0)
  })
  it('keeps the folder, favorite, exclusion and measurement filters during bilingual lookup', () => {
    init()
    db.exec(`UPDATE assetData SET assetName='SM_Street_Light_01' WHERE assetKey='exact';
      UPDATE assetData SET assetName='SM_StreetLamp_LampHead' WHERE assetKey='wrong';
      INSERT INTO asset_favorites(assetKey, userId, vaultId) VALUES('exact',1,'test')`)
    initAssetSearchIndexModel(db)
    syncAssetSearchIndex(db)
    const input = parseAssetQuery('3米高的路灯，不要单独的灯头')
    const scope = { folderKey: 'root', includeSubfolders: true, vaultId: 'test' }
    const page = rankDiscovery(db, scope, input)
    expect(page.rows.map((r) => r.assetKey)).toEqual(['exact', 'old'])
    expect(
      rankDiscovery(db, { ...scope, favoriteStatus: 'favorite' }, input).rows.map((r) => r.assetKey)
    ).toEqual(['exact'])
  })
  it('combines real sqlite-vec text and image distances within the allowed set', () => {
    init()
    loadVectors(db)
    db.exec(`CREATE VIRTUAL TABLE asset_vectors USING vec0(embedding float[2]);
      CREATE TABLE assetVectorDirty(assetId INTEGER PRIMARY KEY);
      INSERT INTO asset_vectors(rowid, embedding) SELECT id, '[1,0]' FROM assetData;
      INSERT INTO assetVectorDirty SELECT id FROM assetData WHERE assetKey='wrong';`)
    const q = parseAssetQuery('正好3米高的测试模型')
    const result = rankDiscovery(db, {}, { ...q, textVector: [1, 0] })
    expect(result.warning).toBeUndefined()
    expect(result.rows.map((r) => r.assetKey)).toEqual(['exact'])
    db.exec('UPDATE assetFacts SET hash=assetKey')
    const insert = db.prepare('INSERT INTO assetPictures(hash,vector) VALUES(?,?)')
    const vec = (value: number[]): Buffer => Buffer.from(new Float32Array(value).buffer)
    insert.run('exact', vec([1, 0]))
    insert.run('wrong', vec([0.6, 0.8]))
    insert.run('large', vec([1, 0]))
    const visual = rankDiscovery(db, {}, { ...q, picture: vec([1, 0]), reference: true })
    expect(visual.rows.map((r) => r.assetKey)).toEqual(['exact'])
    expect(
      rankDiscovery(db, {}, { ...q, picture: vec([1, 0]), reference: true, omit: 'exact' }).rows
    ).toEqual([])
  })
  it('按米和 Y 轴朝上读 glTF，高度记到 zCm', () => {
    const gltf = {
      scenes: [{ nodes: [0] }],
      nodes: [{ mesh: 0, scale: [2, 2, 2] }],
      meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] }],
      accessors: [{ count: 24, min: [-0.09, 0, -0.1], max: [0.09, 2.11, 0.1] }, { count: 36 }],
      materials: [{}, {}]
    }
    expect(measureModel(gltf)).toEqual({
      xCm: 36,
      yCm: 40,
      zCm: 422,
      triangles: 12,
      vertices: 24,
      materials: 2
    })
  })
})
