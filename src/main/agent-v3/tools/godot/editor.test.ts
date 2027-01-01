/** @vitest-environment node */
import { expect, it, vi } from 'vitest'

const callEditor = vi.fn()
vi.mock('../editorRpc', () => ({ callEditor }))

const { createEditorSelectTool } = await import('./editor')

const select = async (paths: string[], selected: string[]): Promise<string> => {
  callEditor.mockResolvedValueOnce({ selected })
  const result = await createEditorSelectTool().execute('1', { paths } as never)
  return JSON.stringify(result)
}

it('选中节点：有没找到的，第一句就说部分完成；全没找到按失败报', async () => {
  expect(await select(['Player', 'Foo'], ['Player'])).toMatch(
    /⚠️ 部分完成：1 个节点成功 \/ 1 个节点失败.*Foo/
  )
  expect(await select(['Player'], ['Player'])).not.toContain('⚠️')
  await expect(select(['Foo'], [])).rejects.toThrow('not found in the open scene: Foo')
})
