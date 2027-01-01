/** @vitest-environment node */
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { SkyFrame } from '../../shared/sky'
import { SkyRoutines, added } from './routines'
import { SkyStore } from './store'

let folder = ''
let store: SkyStore
beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'sky-store-'))
  store = new SkyStore(folder)
})
afterEach(() => rm(folder, { recursive: true, force: true }))

it('挨着记的几条都在；工程专属的只给那个工程；改空就是删', async () => {
  await Promise.all([store.remember('材质放在 /Game/Mats'), store.remember('单位用米', 'H:/A')])
  await store.remember('材质放在 /Game/Mats')
  expect(await store.memoryFor('H:/B')).toBe('- 材质放在 /Game/Mats')
  expect(await store.memoryFor('H:/A')).toContain('单位用米')
  const [first] = await store.listMemory()
  await store.editMemory(first.id, '')
  expect(await store.listMemory()).toHaveLength(1)
})

it('文件读坏了就报错，不拿空的盖掉用户攒的东西', async () => {
  await writeFile(join(folder, 'memory.json'), '{坏的')
  await expect(store.remember('新的')).rejects.toThrow('保持原样')
  expect(await readFile(join(folder, 'memory.json'), 'utf8')).toBe('{坏的')
})

it('撤销记录从头上掉出去之后，仍只认录制期间新增的', () => {
  expect(added(['a', 'b', 'c'], ['b', 'c', 'd'])).toEqual(['d'])
  expect(added(['a'], ['a'])).toEqual([])
  expect(added([], ['a'])).toEqual(['a'])
})

it('旧改动的数值在演示时变了，仍算旧的；演示时撤掉几条再做也对得上', () => {
  expect(
    added(['1|移动：X=0', '2|缩放：1'], ['1|移动：X=50', '2|缩放：1', '3|移动：X=50'])
  ).toEqual(['3|移动：X=50'])
  expect(added(['1|a', '2|b'], ['0|更早的', '1|a', '3|c'])).toEqual(['3|c'])
})

it('撤销后再改、全局和场景的改动交错，都算新增；别的场景以前的改动不算', () => {
  expect(added(['1|a', '2|b'], ['1|a', '3|c', '4|d'])).toEqual(['3|c', '4|d'])
  // 录之前撤掉的那一步又重做回来，也是用户做的
  expect(added(['1|a', '4|另一个场景'], ['1|a', '2|b', '4|另一个场景', '5|e'])).toEqual([
    '2|b',
    '5|e'
  ])
})

it('看用户做一遍，归纳成步骤存下来，换个说法也能照着做', async () => {
  let edits = ['1|旧改动']
  const summarize = vi.fn(async () => '1. 给【选中的物体】加盒体碰撞')
  const routines = new SkyRoutines({
    store,
    project: () => 'H:/A',
    edits: async () => edits,
    latest: () => ({ id: 1 }) as SkyFrame,
    summarize
  })
  const { signal } = new AbortController()
  expect((await routines.stop('加碰撞', signal)).ok).toBe(false)
  await routines.record('加碰撞', signal)
  edits = ['1|旧改动', '2|添加组件']
  expect(await routines.stop('加碰撞', signal)).toMatchObject({ ok: true })
  expect(summarize).toHaveBeenCalledWith(expect.objectContaining({ edits: ['2|添加组件'] }), signal)
  const run = await routines.run('碰撞', '换成球体')
  expect(run.detail).toContain('加盒体碰撞')
  expect(run.detail).toContain('换成球体')
  expect((await routines.run('贴花', undefined)).detail).toContain('加碰撞')
  expect((await routines.forget('加碰撞')).ok).toBe(true)
  expect((await routines.run('加碰撞', undefined)).ok).toBe(false)
})

it('跨工程同名操作互不覆盖，模糊匹配和删除只在当前工程生效', async () => {
  let project = 'H:/A'
  const routines = new SkyRoutines({
    store,
    project: () => project,
    edits: async () => [],
    latest: () => undefined,
    summarize: async () => ''
  })
  await store.saveRoutine('建灯光', '步骤 A', project)
  project = 'H:/B'
  expect((await routines.run('灯光', undefined)).ok).toBe(false)
  expect((await routines.forget('建灯光')).ok).toBe(false)
  await store.saveRoutine('建灯光', '步骤 B', project)
  expect(await store.listRoutines()).toHaveLength(2)
  expect((await routines.run('灯光', undefined)).detail).toContain('步骤 B')
  expect((await routines.forget('建灯光')).ok).toBe(true)
  project = 'h:/a/Game.uproject'
  expect((await routines.run('建灯光', undefined)).detail).toContain('步骤 A')
})

it('读取演示起点时取消，迟到的记录不能重开采集', async () => {
  const edits = Promise.withResolvers<string[]>()
  const routines = new SkyRoutines({
    store,
    project: () => 'H:/A',
    edits: () => edits.promise,
    latest: () => undefined,
    summarize: async () => ''
  })
  const opening = routines.record('布光', new AbortController().signal)
  routines.cancel()
  edits.resolve([])
  expect((await opening).ok).toBe(false)
  expect(routines.recordingName).toBeUndefined()
})

it('超时后不再读取撤销记录和画面，也不发给模型', async () => {
  let now = 0
  const edits = vi.fn(async () => ['before'])
  const latest = vi.fn()
  const summarize = vi.fn()
  const routines = new SkyRoutines({
    store,
    project: () => 'H:/A',
    edits,
    latest,
    summarize,
    now: () => now
  })
  const { signal } = new AbortController()
  await routines.record('灯光', signal)
  now = 600_000
  expect((await routines.stop('灯光', signal)).ok).toBe(false)
  expect(routines.recordingName).toBeUndefined()
  expect(edits).toHaveBeenCalledOnce()
  expect(latest).not.toHaveBeenCalled()
  expect(summarize).not.toHaveBeenCalled()
})
