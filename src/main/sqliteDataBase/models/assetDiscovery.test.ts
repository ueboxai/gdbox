// @vitest-environment node
import { describe, it, expect, afterEach } from 'vitest'
import Database from 'better-sqlite3'
import { load as loadVectors } from 'sqlite-vec'
import { applyVaultSchema } from '../vaultSchema'
import { namesField, parseAssetQuery, removeAssetConstraint } from '../../../shared/assetDiscovery'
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
    '宽度大于1米，小于2米的门',
    '宽度大于１米，且小于２米的门',
    '宽度1米以上且2米以内的门',
    '大于1米宽、小于2米的门',
    '长大于1米并且小于2米的门',
    'width > 1m, under 2m door',
    '高度大于1米，宽度大于1米，小于2米的门',
    '宽度1米的窗，宽度大于2米，小于3米的门',
    '宽度1米 5000面 小于3米的门',
    '宽度大于1米，小于3米 Nanite 小于3米，低于1米的门',
    'width > 1m 4k less than 3m door',
    '三角形 宽度1米 5000',
    '3米 宽2米 长4米的门',
    '小于1米 宽 大于2米 高 大于3米 长的门',
    '1m width 2m height',
    '1米以上 宽度小于2米 长度小于3米的门',
    '2m wide 3m high 4m long door',
    '4K 5000面 LOD 3的门',
    '4K材质槽2个 LOD 3的门',
    '1个材质槽 5000面以下的门',
    '4k4K贴图 LOD3的门',
    '高3米宽2米LOD 3的门',
    '宽度大于1米，小于2米，长度大于1米，小于2米的门',
    '宽度大于1米，小于2米 5000面 4K贴图 Nanite'
  ])('从原句删掉任一条件时，保留其余条件的维度、比较关系和关键词 %s', (query) => {
    const parsed = parseAssetQuery(query)
    const values = (text: string): unknown[] =>
      parseAssetQuery(text).constraints.map(({ field, op, value, end }) => [field, op, value, end])
    expect(parsed.constraints.length).toBeGreaterThan(1)
    for (const index of parsed.constraints.keys()) {
      const next = removeAssetConstraint(query, index)
      expect(values(next)).toEqual(values(query).filter((_, i) => i !== index))
      expect(parseAssetQuery(next).text).toBe(parsed.text)
      for (const second of parseAssetQuery(next).constraints.keys()) {
        const remaining = removeAssetConstraint(next, second)
        expect(values(remaining)).toEqual(values(next).filter((_, i) => i !== second))
        expect(parseAssetQuery(remaining).text).toBe(parsed.text)
      }
    }
  })

  it('删除长度前后都按高 3 米、宽 2 米搜索', () => {
    const query = '3米 宽2米 长4米的门'
    const first = [
      { field: 'zCm', value: 300 },
      { field: 'xCm', value: 200 }
    ]
    expect(parseAssetQuery(query).constraints).toMatchObject([
      ...first,
      { field: 'yCm', value: 400 }
    ])
    expect(parseAssetQuery(removeAssetConstraint(query, 2)).constraints).toMatchObject(first)
  })

  it.each(['LOD3', 'LOD 3', 'LOD数量3', 'lods 3'])('4K 和 %s 互不干扰，LOD 留在搜索词里', (lod) => {
    const query = parseAssetQuery(`4K ${lod}的门`)
    expect(query.text).toBe(`${lod}的门`)
    expect(query.constraints).toMatchObject([{ field: 'pixels', op: '=', value: 4096 }])
  })

  // glTF 里没有这几样，当成条件就永远没有结果
  it.each(['Tree_LOD1', 'nanite rock', 'LOD数量3', '碰撞体2个', 'collisions 2', '宽3米Nanite的门'])(
    '「%s」里量不出来的词不当条件',
    (query) => {
      const fields = parseAssetQuery(query).constraints.map((c) => c.field)
      expect(fields.filter((f) => f !== 'xCm')).toEqual([])
      expect(parseAssetQuery(query).text).toMatch(/lod|nanite|碰撞体|collisions/i)
    }
  )
  it('LOD 的数字不会被后面的字段抢走', () => {
    expect(parseAssetQuery('LOD 3 材质槽2个').constraints).not.toContainEqual(
      expect.objectContaining({ value: 3 })
    )
  })

  it.each(['椅子 不要 ', '椅子，不要 ，木头', '椅子 不要单独 高度超过3米'])(
    '「%s」还没写完排除什么，不排除任何东西',
    (query) => {
      expect(parseAssetQuery(query).exclude).toEqual([])
    }
  )

  it.each([
    ['3米以上 5000面以内的树', 'zCm', '>=', 300, 'triangles', '<=', 5000],
    ['3米以上 4K贴图', 'zCm', '>=', 300, 'pixels', '=', 4096],
    ['4K材质槽2个', 'materials', '=', 2, 'pixels', '=', 4096],
    ['4K 材质槽少于3个', 'materials', '<', 3, 'pixels', '=', 4096],
    ['1个材质槽 5000面以下', 'materials', '=', 1, 'triangles', '<=', 5000],
    ['1m宽 5000面以内的门', 'xCm', 'near', 100, 'triangles', '<=', 5000],
    ['1m宽 2m高', 'xCm', 'near', 100, 'zCm', 'near', 200],
    ['小于1米宽 大于2米高的门', 'xCm', '<', 100, 'zCm', '>', 200],
    ['小于1米 宽 大于2米 高的门', 'xCm', '<', 100, 'zCm', '>', 200],
    ['1m width 2m height', 'xCm', 'near', 100, 'zCm', 'near', 200],
    ['高3米 宽2米的窗', 'zCm', 'near', 300, 'xCm', 'near', 200],
    ['3米 宽小于2米', 'zCm', 'near', 300, 'xCm', '<', 200],
    ['低于3米 宽至少2米', 'zCm', '<', 300, 'xCm', '>=', 200],
    ['宽度1米以上且2米以内的门', 'xCm', '>=', 100, 'xCm', '<=', 200],
    ['宽2米长4米', 'xCm', 'near', 200, 'yCm', 'near', 400],
    ['宽度大于1米，小于2米的门', 'xCm', '>', 100, 'xCm', '<', 200],
    ['1米以上 宽度小于2米的门', 'zCm', '>=', 100, 'xCm', '<', 200],
    ['高度大于1米 宽度小于2米的窗户', 'zCm', '>', 100, 'xCm', '<', 200],
    ['宽度大于1米 小于2米的门', 'xCm', '>', 100, 'xCm', '<', 200]
  ] as const)(
    '分清组合条件中的单位、维度和比较词 %s',
    (query, field, op, value, second, cmp, limit) => {
      expect(parseAssetQuery(query).constraints).toMatchObject([
        { field, op, value },
        { field: second, op: cmp, value: limit }
      ])
    }
  )

  it.each(['且', '，并且', '、', ', '])('连续宽度条件中的 %s 不会变成关键词', (join) => {
    expect(parseAssetQuery(`宽度大于1米${join}小于2米的门`)).toMatchObject({
      text: '门',
      constraints: [
        { raw: '宽度大于1米', field: 'xCm', op: '>', value: 100 },
        { raw: '小于2米', field: 'xCm', op: '<', value: 200 }
      ]
    })
  })

  it.each([
    ['找出3米高的路灯', '路灯', 'zCm', 'near', 300],
    ['不超过三米的路灯', '路灯', 'zCm', '<=', 300],
    ['宽度小于300毫米的门', '门', 'xCm', '<', 30],
    ['宽1米宽的门', '门', 'xCm', 'near', 100],
    ['height >= 2.5m', '', 'zCm', '>=', 250],
    ['三角面数低于一万的椅子', '椅子', 'triangles', '<', 10000],
    ['椅子，三角形少于5k', '椅子', 'triangles', '<', 5000],
    ['3个材质槽', '', 'materials', '=', 3],
    ['4K贴图', '贴图', 'pixels', '=', 4096],
    ['面数小于5千的树', '树', 'triangles', '<', 5000],
    ['分辨率不低于4K的贴图', '贴图', 'pixels', '>=', 4096]
  ])('parses %s', (query, text, field, op, value) => {
    expect(parseAssetQuery(String(query))).toMatchObject({
      text,
      constraints: [{ field, op, value }]
    })
  })
  it.each(['大于1.5m 小于2m', '大于1.5米小于2米', '大于1.5m低于2m'])(
    '连续比较互不吞掉运算符 %s',
    (query) => {
      expect(parseAssetQuery(query)).toMatchObject({
        text: '',
        constraints: [
          { field: 'zCm', op: '>', value: 150 },
          { field: 'zCm', op: '<', value: 200 }
        ]
      })
    }
  )

  it.each(['一面墙', '两面墙', '3面镜子', '地面2'])('「%s」里的「面」不当面数', (query) => {
    expect(parseAssetQuery(query)).toMatchObject({ text: query, constraints: [] })
  })
  it.each([
    ['墙面4K贴图', '墙面贴图'],
    ['地面 4K 贴图', '地面贴图'],
    ['brick materials 4k', 'brickmaterials']
  ])('「%s」的 4K 是贴图大小，不是面数、材质数', (query, text) => {
    const parsed = parseAssetQuery(query)
    expect(parsed.constraints).toMatchObject([{ field: 'pixels', op: '=', value: 4096 }])
    expect(parsed.text.replace(/\s/g, '')).toBe(text)
  })
  it('「地面2048」不当面数', () => {
    expect(parseAssetQuery('地面2048').constraints).toEqual([])
  })
  it.each([
    ['5000面的椅子', '=', 5000],
    ['1万面的椅子', '=', 10000],
    ['低于50面的椅子', '<', 50],
    ['面数5000的椅子', '=', 5000],
    ['面低于5k的椅子', '<', 5000]
  ])('「%s」仍按面数找', (query, op, value) => {
    expect(parseAssetQuery(query).constraints).toMatchObject([{ field: 'triangles', op, value }])
  })
  it.each([
    ['高度不小于3米的柱子', '柱子', 'zCm', '>=', 300],
    ['不多于5000面的椅子', '椅子', 'triangles', '<=', 5000],
    ['不能超过5米的路灯', '路灯', 'zCm', '<=', 500],
    ['路灯，高度不要超过5米', '路灯', 'zCm', '<=', 500],
    ['不要高度超过5米的路灯', '路灯', 'zCm', '<=', 500],
    ['不要3米以上的路灯', '路灯', 'zCm', '<', 300],
    ['没有超过3米的路灯', '路灯', 'zCm', '<=', 300],
    ['不到3米的路灯', '路灯', 'zCm', '<', 300],
    ['lamp not over 3m', 'lamp', 'zCm', '<=', 300],
    ['volcano over 3m', 'volcano', 'zCm', '>', 300],
    ['别高于3米的路灯', '路灯', 'zCm', '<=', 300],
    ['特别高超过5米的塔', '特别 塔', 'zCm', '>', 500]
  ])('「%s」里的否定词把条件反过来', (query, text, field, op, value) => {
    expect(parseAssetQuery(query)).toMatchObject({
      text,
      constraints: [{ field, op, value }],
      exclude: []
    })
  })
  it.each(['不等于3米的柱子', '不要4K贴图', '不要3米高的路灯'])(
    '「%s」说不成一个条件，不反着筛',
    (query) => {
      expect(parseAssetQuery(query).constraints).toEqual([])
    }
  )
  it.each([
    ['SM_House_LOD1', false],
    ['Wall_10m', false],
    ['T_Wood_4k', false],
    ['SM_NaniteRock', false],
    ['3米高的路灯', true],
    ['面数低于一万的椅子', true],
    ['LOD数量3的房子', false],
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
