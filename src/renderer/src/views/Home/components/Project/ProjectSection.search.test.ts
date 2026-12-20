import { readFileSync } from 'node:fs'
import { parse } from '@vue/compiler-sfc'
import ts from 'typescript'
import { computed, ref, type Ref } from 'vue'
import { describe, expect, it } from 'vitest'
import { rankProjectSearch } from '@renderer/utils/projectSearch'

type Project = {
  projectKey: string
  projectName?: string
  originPath?: string
  projectPath?: string
  isPinned?: number
}

const source = parse(
  readFileSync('src/renderer/src/views/Home/components/Project/ProjectSection.vue', 'utf8')
).descriptor.scriptSetup!.content
const ast = ts.createSourceFile('project.ts', source, ts.ScriptTarget.Latest, true)

/** 从 <script setup> 里摘出这几个顶层 const，原样跑 */
const extract = (names: string[]): string =>
  names
    .map((name) => {
      const statement = ast.statements.find(
        (node) =>
          ts.isVariableStatement(node) &&
          node.declarationList.declarations.some((item) => item.name.getText(ast) === name)
      )!
      return ts.transpileModule(statement.getText(ast), {
        compilerOptions: { target: ts.ScriptTarget.ES2022 }
      }).outputText
    })
    .join('\n')

const build = (
  projects: Project[],
  opts: { mode: 'recent' | 'name'; recent?: [string, string][] }
): {
  keyword: Ref<string>
  sortMode: Ref<'recent' | 'name'>
  keys: () => string[]
} => {
  const code = extract([
    'normalizeProjectDir',
    'compareByName',
    'compareProjects',
    'visibleProjects'
  ])
  const baseProjects = ref(projects)
  const keyword = ref('')
  const sortMode = ref(opts.mode)
  const lastOpenedAt = ref(
    new Map((opts.recent ?? []).map(([path, time]) => [path, new Date(time).getTime()]))
  )
  const visible = new Function(
    'computed',
    'baseProjects',
    'keyword',
    'sortMode',
    'lastOpenedAt',
    'rankProjectSearch',
    code + '; return visibleProjects;'
  )(computed, baseProjects, keyword, sortMode, lastOpenedAt, rankProjectSearch)
  return { keyword, sortMode, keys: () => visible.value.map((p: Project) => p.projectKey) }
}

describe('project section final display order', () => {
  it('does not overwrite relevance with sort order or pinning', () => {
    const { keyword, keys } = build(
      [
        { projectKey: 'name', projectName: 'RealBiomesDesert' },
        {
          projectKey: 'path',
          projectName: 'UALHost55',
          projectPath: 'H:/UnrealAgent/UALHost55',
          isPinned: 1
        }
      ],
      { mode: 'name' }
    )
    keyword.value = 'real'
    expect(keys()).toEqual(['name', 'path'])
    keyword.value = ''
    expect(keys()).toEqual(['path', 'name'])
  })

  it('sorts by last opened time from the Godot recent list, unknown ones last by name', () => {
    const { sortMode, keys } = build(
      [
        { projectKey: 'a', projectName: 'Alpha', originPath: 'D:\\P\\Alpha\\project.godot' },
        { projectKey: 'b', projectName: 'Beta', originPath: 'D:/P/Beta/project.godot' },
        { projectKey: 'c', projectName: 'Charlie', projectPath: 'D:/P/Charlie/' },
        { projectKey: 'z', projectName: 'Zed', originPath: 'D:/P/Zed/project.godot', isPinned: 1 }
      ],
      {
        mode: 'recent',
        recent: [
          ['d:/p/alpha', '2026-11-01T10:00:00'],
          ['d:/p/charlie', '2026-11-20T10:00:00']
        ]
      }
    )
    expect(keys()).toEqual(['z', 'c', 'a', 'b'])
    sortMode.value = 'name'
    expect(keys()).toEqual(['z', 'a', 'b', 'c'])
  })
})
