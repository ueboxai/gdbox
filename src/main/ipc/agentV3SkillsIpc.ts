/**
 * Agent V3 IPC：技能和经验。输入框的 `/` 菜单和「技能」设置页用。
 *
 * 从 `agentV3.ts` 拆出来。这一组不碰运行中的会话。
 */

import { ipcMain } from 'electron'

import {
  deleteUserSkills,
  discoverSkillsOnDisk,
  listSkillSummaries,
  readDisabledSkills,
  readSkillDocument,
  setSkillDisabled,
  writeSkillDocument
} from '../agent-v3/capabilities/skills'
import {
  deleteExperience,
  listExperiences,
  parseExperienceRef,
  setExperiencePinned,
  undoLastCuration,
  type LibraryProject
} from '../agent-v3/experience/library'
import { experienceHome } from '../agent-v3/experience/scheduler'
import { projectLibrary } from './agentV3ProjectScope'

export function registerAgentV3SkillsIPC(): void {
  /**
   * 技能清单。输入框的 `/` 菜单和「技能」设置页共用这一条。
   *
   * 只返回展示字段，不把本机技能目录暴露给渲染层。另外两个字段各有用处：
   * `source` 决定详情弹窗里保存是原地改还是另存副本，`enabled` 让设置页
   * 能把关掉的也列出来（不列就没法再打开），而 `/` 菜单据此把关掉的滤掉 ——
   * 菜单里摆着一条选了也不会加载的技能，比不摆更糟。
   *
   * **列的是盘上全部**，不是 agent 实际拿到的那份：过滤在
   * `discoverEnabledSkills()` 里，两边不能混用（见那个函数的注释）。
   */
  ipcMain.handle('agent-v3:list-skills', async () => ({
    skills: listSkillSummaries(await discoverSkillsOnDisk(), await readDisabledSkills())
  }))

  /** 详情弹窗：读 SKILL.md 全文（含 frontmatter）。名字对不上返回 null */
  ipcMain.handle('agent-v3:read-skill', async (_event, name: unknown) => {
    if (typeof name !== 'string') return { document: null }
    return { document: await readSkillDocument(name) }
  })

  /**
   * 详情弹窗：写回正文。
   *
   * 内置和插件带的会在用户目录里另存一份覆盖它，不原地改 —— 理由见
   * `writeSkillDocument`。frontmatter 的校验也在那儿：写坏了会被静默跳过，
   * 保存完技能就从清单上消失，这种失败必须在保存这一步挡住。
   */
  ipcMain.handle(
    'agent-v3:write-skill',
    async (_event, args: { name?: unknown; content?: unknown }) => {
      if (typeof args?.name !== 'string' || typeof args?.content !== 'string') {
        return { success: false, error: '技能名和正文都必须是文本' }
      }
      return writeSkillDocument(args.name, args.content)
    }
  )

  /*
   * 技能页的「经验」分组（见 agent-v3/experience/library.ts）。
   *
   * 工程名单取项目库：界面回传的工程路径要拼进写文件的路径，只认库里登记过的。
   */
  const experienceProjects = (): LibraryProject[] =>
    projectLibrary().flatMap((p) =>
      p.projectPath ? [{ name: p.projectName || p.projectPath, path: p.projectPath }] : []
    )

  ipcMain.handle('agent-v3:list-experiences', async () => {
    try {
      return { success: true, ...(await listExperiences(experienceHome(), experienceProjects())) }
    } catch (error) {
      return {
        success: false,
        entries: [],
        error: error instanceof Error ? error.message : String(error)
      }
    }
  })

  ipcMain.handle(
    'agent-v3:set-experience-pinned',
    async (_event, args: { ref?: unknown; pinned?: unknown }) => {
      const ref = parseExperienceRef(args?.ref)
      if (!ref || typeof args?.pinned !== 'boolean') {
        return { success: false, error: '参数不对：需要经验的位置和固定状态' }
      }
      const found = await setExperiencePinned(
        experienceHome(),
        experienceProjects(),
        ref,
        args.pinned
      )
      return found ? { success: true } : { success: false, error: '该经验不存在' }
    }
  )

  ipcMain.handle('agent-v3:delete-experience', async (_event, rawRef: unknown) => {
    const ref = parseExperienceRef(rawRef)
    if (!ref) return { success: false, error: '参数不对：需要经验的位置' }
    const found = await deleteExperience(experienceHome(), experienceProjects(), ref)
    return found ? { success: true } : { success: false, error: '该经验不存在' }
  })

  ipcMain.handle('agent-v3:undo-last-curation', async () => {
    try {
      const undone = await undoLastCuration(experienceHome(), experienceProjects())
      return undone ? { success: true, undone } : { success: false, error: '没有可以撤销的整理' }
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : String(error) }
    }
  })

  /** 关掉 / 打开一个技能。下一轮开始生效（清单在 agent 装配时读一次） */
  ipcMain.handle(
    'agent-v3:set-skill-disabled',
    async (_event, args: { name?: unknown; disabled?: unknown }) => {
      if (typeof args?.name !== 'string' || typeof args?.disabled !== 'boolean') {
        return { success: false, error: '参数不对：需要技能名和开关状态' }
      }
      try {
        await setSkillDisabled(args.name, args.disabled)
        return { success: true }
      } catch (error) {
        return { success: false, error: error instanceof Error ? error.message : String(error) }
      }
    }
  )

  /**
   * 删掉用户自己那几条技能。
   *
   * 和清单同处一个文件，是因为它们是同一件事的两半 —— 上一版把「列」放在
   * agent-v3、「删」放在 personalization，界面上于是也跟着裂成两页。
   *
   * 名字进来，拼路径和越界校验都在 `deleteUserSkills` 里做：渲染层给的名字
   * 不能直接拼进路径，同一层目录下放着凭据文件。内置和插件带的删不掉 ——
   * 那不是「它学会的」，是随包发的。
   */
  ipcMain.handle('agent-v3:delete-skills', async (_event, names: unknown) => {
    if (!Array.isArray(names) || names.some((n) => typeof n !== 'string')) {
      return { success: false, deleted: 0, error: '技能名必须是字符串数组' }
    }
    try {
      return { success: true, deleted: await deleteUserSkills(names as string[]) }
    } catch (error) {
      return {
        success: false,
        deleted: 0,
        error: error instanceof Error ? error.message : String(error)
      }
    }
  })
}
