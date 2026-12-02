/**
 * Agent V3 IPC：工具清单、「本轮改动」的资产审查、自检。
 *
 * 从 `agentV3.ts` 拆出来。这一组不碰运行中的会话。
 */

import { ipcMain } from 'electron'

import { runAgentV3Smoke } from '../agent-v3/smoke'
import { collectToolDiagnostics } from '../agent-v3/toolDiagnostics'
import { ensureConnected } from '../agent-v3/capabilities/mcp'
import { listToolCatalog, listToolRisks } from '../agent-v3/tools/registry'
import { projectManager } from '../services/project/projectManager'
import { openAssetInEditor } from '../agent-v3/core/openAsset'
import { reviewChanges } from '../agent-v3/core/reviewChanges'
import type { AgentReviewTarget } from '../../shared/agentReview'

export function registerAgentV3ToolsIPC(): void {
  /**
   * 「本轮改动」按风险筛工具，风险声明来这里取。
   *
   * **必须把 MCP 工具也算进来。** 原来只回注册表那一份静态声明，于是
   * `mcp_*` 开头的工具在表里查不到 —— 渲染层 `summarizeChanges()` 的规则是
   * 「查不到风险就跳过」，结果 agent 明明用引擎工具集改了东西，
   * 「本轮改动」里一条都不显示。**改动清单漏报比没有清单更糟**：
   * 用户会以为那一步什么也没干。
   *
   * 每次现算而不是缓存：MCP 连接是会变的（用户加 server、开引擎工具集）。
   */
  ipcMain.handle('agent-v3:tool-risks', async () => {
    const table = listToolRisks()
    try {
      for (const tool of (await ensureConnected()).getTools()) {
        table[tool.name] = tool.unrealBox.risk
      }
    } catch (error) {
      // 拿不到 MCP 工具时退回静态表：少几行总比整个清单不显示强
      console.warn('[AgentV3] 合并 MCP 工具风险失败:', (error as Error).message)
    }
    return table
  })

  /**
   * 「设置 → 工具」那一页的清单。
   *
   * **只有盒子自带的工具，不含第三方 MCP。** 那些归「MCP」设置页管（接哪台
   * 服务器、开不开放写操作）—— 同一批工具两个页面各有一个开关，用户关了一个
   * 发现还在，只会以为开关坏了。
   *
   * 传 `event.sender` 是为了把需要通知渲染层的那几个工具也造出来
   * （见 `Registration.needsSender`）：设置页比后端窄，用户就会在清单里找不到
   * 一个正在跑的工具。
   */
  ipcMain.handle('agent-v3:list-tools', async (event) => ({
    tools: listToolCatalog({ sender: event.sender })
  }))

  /**
   * 在 Godot 编辑器里打开「本轮改动」里的某个资源。见 openAsset.ts 的文件头。
   */
  ipcMain.handle('agent-v3:open-asset', async (_event, args: { contentPath: string }) =>
    openAssetInEditor(args.contentPath)
  )

  /**
   * 审查这一轮改过的资源 —— 「它说做完了，到底做成了没有」。
   *
   * 查的是磁盘上工程的当前状态，见 `core/reviewChanges.ts` 的文件头。
   * 工程取渲染层带来的那个；没带就用唯一连着的编辑器的工程。
   */
  ipcMain.handle(
    'agent-v3:review-changes',
    async (_event, args: { targets: AgentReviewTarget[]; projectPath?: string }) => {
      const connected = projectManager.getInteractiveProjects()
      const projectRoot =
        args?.projectPath || (connected.length === 1 ? connected[0].projectPath : undefined)
      return reviewChanges(args?.targets ?? [], projectRoot)
    }
  )

  /** P0 构建验证诊断通道。V3 稳定后移除。 */
  ipcMain.handle('agent-v3:smoke', async () => {
    // 内核自检与工具诊断分开采集（smoke 不能碰工具树，见 smoke.ts 文件头），
    // 在这里合并成界面要的一份报告。
    const kernel = await runAgentV3Smoke()
    const tools = await collectToolDiagnostics()
    const report = {
      ...kernel,
      ...tools,
      ok: kernel.ok && tools.ok,
      errors: tools.error ? [...kernel.errors, `tool registry: ${tools.error}`] : kernel.errors
    }
    console.log('[AgentV3] 自检:', JSON.stringify(report))
    return report
  })
}
