/**
 * Agent V3 IPC：MCP 管理。接第三方 server、一键接入官方 MCP、对外暴露 Godot 能力。
 *
 * 从 `agentV3.ts` 拆出来。这一组不碰运行中的会话。
 */

import { ipcMain } from 'electron'

import {
  currentStatuses,
  mcpSettingsPath,
  readMcpSettings,
  reconnectMcp,
  writeMcpSettings,
  startMcpServer,
  disableMcpServer,
  mcpServerStatus,
  readHostSettings,
  rotateHostToken,
  applyMcpServerConfig,
  mcpSessionSource,
  type McpServerHostOptions,
  type McpServerHostStatus,
  type McpServerConfig,
  type McpSettings
} from '../agent-v3/capabilities/mcp'
import { clientConfigSnippet, hostUrl } from '../agent-v3/capabilities/mcp/hostStore'
import { installMcpClient, type McpClientId } from '../agent-v3/capabilities/mcp/clientInstall'

/**
 * 给运行时状态补上持久化配置和现成的客户端配置片段。
 *
 * 界面在**服务没启动时**也要能显示地址和令牌 —— 用户的典型顺序是
 * 「先把配置粘进 Claude Code，再回来开服务」。只回 `status()` 的话
 * 停止状态下 url/token 都是 undefined，那一步就做不了。
 */
async function withHostSettings(status: McpServerHostStatus): Promise<
  McpServerHostStatus & {
    settings: { enabled: boolean; port: number; token: string; includeMutating: boolean }
    url: string
    clientConfig: string
  }
> {
  const settings = await readHostSettings()
  return {
    ...status,
    settings,
    // 停止时 status.url 是 undefined，用配置里的端口算一个出来
    url: status.url ?? hostUrl(settings),
    clientConfig: clientConfigSnippet(settings)
  }
}

export function registerAgentV3McpIPC(): void {
  // ── MCP 管理 ──────────────────────────────────────────────────────────
  ipcMain.handle('agent-v3:manage-idle', async (_event, kind, action) => {
    try {
      const { manageIdle } = await import('../agent-v3/capabilities/idleManagement')
      return { success: true, data: await manageIdle(kind, action) }
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : String(error) }
    }
  })

  ipcMain.handle('agent-v3:mcp:get-settings', async () => ({
    settings: await readMcpSettings(),
    path: mcpSettingsPath(),
    statuses: currentStatuses()
  }))

  ipcMain.handle('agent-v3:mcp:save-settings', async (_event, args: { settings: McpSettings }) => {
    try {
      await writeMcpSettings(args.settings)
      // 立刻重连，用户在设置界面就能看到每个 server 通没通，
      // 而不是等下一次对话才发现配错了
      const statuses = await reconnectMcp()
      return { success: true, statuses }
    } catch (error) {
      return { success: false, error: (error as Error).message }
    }
  })

  /**
   * 删一条 server，当场落盘。
   *
   * 不走 `save-settings`：那个是「把表单整张写下去」，会把用户在别的行里
   * 还没保存的编辑一起提交。删一条就只删一条，别的原样留在盘上。
   */
  ipcMain.handle('agent-v3:mcp:remove-server', async (_event, args: { id: string }) => {
    try {
      const { removeMcpServer } = await import('../agent-v3/capabilities/mcp/store')
      await removeMcpServer(args.id)
      const { resetIdle } = await import('../agent-v3/capabilities/idleStore')
      await resetIdle('mcp', args.id)
      // 删完立刻重连：那条 server 的工具要当场从会话里消失，
      // 而不是留一个已经不存在的「已连接」胶囊挂在界面上
      return { success: true, settings: await readMcpSettings(), statuses: await reconnectMcp() }
    } catch (error) {
      return { success: false, error: (error as Error).message }
    }
  })

  /**
   * 存一条 server，当场落盘并重连。
   *
   * 同 `remove-server`，不走 `save-settings`：那个是「把表单整张写下去」，
   * 会把用户在别的行里还没保存的编辑一起提交。
   *
   * `renamedFrom` 是改过名的那一条在盘上的旧名字。不删的话盘上会多出一条
   * 旧的，下次打开面板它又冒出来。
   */
  ipcMain.handle(
    'agent-v3:mcp:save-server',
    async (_event, args: { id: string; config: McpServerConfig; renamedFrom?: string }) => {
      try {
        const { removeMcpServer, upsertMcpServer } = await import(
          '../agent-v3/capabilities/mcp/store'
        )
        // 先删旧名字再写新的：反过来的话，id 没变时会把刚写的又删掉
        if (args.renamedFrom && args.renamedFrom !== args.id) {
          await removeMcpServer(args.renamedFrom)
          const { resetIdle } = await import('../agent-v3/capabilities/idleStore')
          await resetIdle('mcp', args.renamedFrom)
        }
        await upsertMcpServer(args.id, args.config)
        return { success: true, settings: await readMcpSettings(), statuses: await reconnectMcp() }
      } catch (error) {
        return { success: false, error: (error as Error).message }
      }
    }
  )

  ipcMain.handle('agent-v3:mcp:reconnect', async () => {
    try {
      return { success: true, statuses: await reconnectMcp() }
    } catch (error) {
      return { success: false, error: (error as Error).message }
    }
  })

  // ── 一键接入官方 Blender Lab MCP ──────────────────────────────────────
  // 手工流程有四道关（装 git/Python、跑安装脚本、手填命令行、手填三行环境
  // 变量），走完的用户几乎没有。后三道盒子代劳，见 blenderSetup.ts
  //
  // 探之前先从注册表刷新 PATH：用户照着提示装好 Git / Python 回来，
  // 不用重启盒子就能被认出来（见 services/systemPath.ts）
  ipcMain.handle('agent-v3:mcp:blender-status', async () => {
    try {
      const { inspectBlenderSetup } = await import(
        '../agent-v3/capabilities/mcp/blenderSetupRuntime'
      )
      const { refreshProcessPath } = await import('../services/systemPath')
      await refreshProcessPath()
      return { success: true, status: await inspectBlenderSetup() }
    } catch (error) {
      return { success: false, error: (error as Error).message }
    }
  })

  ipcMain.handle(
    'agent-v3:mcp:blender-setup',
    async (_event, args: { blenderPath?: string } = {}) => {
      try {
        const { runBlenderSetup } = await import('../agent-v3/capabilities/mcp/blenderSetupRuntime')
        const { refreshProcessPath } = await import('../services/systemPath')
        await refreshProcessPath()
        const result = await runBlenderSetup(args)
        // 装完立刻重连，用户在设置页当场看到「已连接」和工具数，
        // 而不是被告知「去点一下重新连接」
        const statuses = result.success ? await reconnectMcp() : currentStatuses()
        return { ...result, statuses }
      } catch (error) {
        return {
          success: false,
          message: '安装过程本身出错了。',
          error: (error as Error).message,
          statuses: currentStatuses()
        }
      }
    }
  )

  // 缺 Git / Python 时用 winget 替用户装。失败的原话交还界面，由用户决定要不要交给 AI
  ipcMain.handle(
    'agent-v3:mcp:blender-install-prereqs',
    async (_event, args: { ids?: Array<'git' | 'python'> } = {}) => {
      try {
        const { installBlenderPrerequisites } = await import(
          '../agent-v3/capabilities/mcp/blenderSetupRuntime'
        )
        const ids = (args.ids ?? []).filter((id) => id === 'git' || id === 'python')
        const result = await installBlenderPrerequisites(ids)
        // 装 Git 就带来了 bash。成没成都重探一次：Python 失败时 Git 可能已经装上，
        // 不重探的话 Agent 的 shell 工具要等重启盒子才出现
        if (ids.includes('git')) {
          const { forgetShellProbe } = await import('../agent-v3/tools/builtin/localShell')
          forgetShellProbe()
        }
        return result
      } catch (error) {
        return {
          success: false,
          message: '安装过程本身出错了。',
          error: (error as Error).message
        }
      }
    }
  )

  // ── 对外暴露 GDBox 能力（MCP Server）──────────────────────────────────────
  // 按持久化配置运行。开启后 Claude Code / Cursor 等外部客户端能检查、试玩 Godot 工程，操作连着的 Godot 编辑器。
  ipcMain.handle('agent-v3:mcp-server:start', async (_event, args: McpServerHostOptions = {}) => {
    try {
      // 每条外部会话按盒子助手的装配路现造工具，再按用户保存的权限档位收窄
      const status = await startMcpServer(mcpSessionSource, args)
      return { success: true, status: await withHostSettings(status) }
    } catch (error) {
      return { success: false, error: (error as Error).message }
    }
  })

  ipcMain.handle('agent-v3:mcp-server:stop', async () => ({
    success: true,
    status: await withHostSettings(await disableMcpServer())
  }))

  ipcMain.handle('agent-v3:mcp-server:status', async () => withHostSettings(mcpServerStatus()))

  /**
   * 把对外 MCP 写进 Claude Code / Codex 的用户级配置。服务没开就顺手开起来 ——
   * 写好了配置、服务却没跑，用户在客户端里看到的只是一条「连接失败」。
   */
  ipcMain.handle('agent-v3:mcp-server:install-client', async (_event, client: McpClientId) => {
    try {
      const { path } = await installMcpClient(client)
      let status = mcpServerStatus()
      if (!status.running) status = await startMcpServer(mcpSessionSource, {})
      return { success: true, path, status: await withHostSettings(status) }
    } catch (error) {
      return { success: false, error: (error as Error).message }
    }
  })

  /**
   * 保存端口 / 暴露范围。运行中有变化时自动重启服务，让新权限立即生效。
   *
   * 界面上改完就调这里。原来这两项只有 start 会写盘，用户改完不点开启
   * 就切走，下次回来全变回默认值。
   */
  ipcMain.handle(
    'agent-v3:mcp-server:save-config',
    async (_event, args: { port?: number; includeMutating?: boolean } = {}) => {
      const wasRunning = mcpServerStatus().running
      const status = await applyMcpServerConfig(args, () => mcpSessionSource)
      const success = !wasRunning || status.running
      return {
        success,
        ...(!success ? { error: status.error ?? 'MCP 服务重启失败' } : {}),
        status: await withHostSettings(status)
      }
    }
  )

  /**
   * 换一把新令牌。
   *
   * 旧的客户端配置随即失效 —— 这正是它的用途（令牌抄给别人了、
   * 提交进 git 了）。服务在跑就顺手用新令牌重启，否则用户还得手动停再开。
   */
  ipcMain.handle('agent-v3:mcp-server:rotate-token', async () => {
    const wasRunning = mcpServerStatus().running
    const settings = await rotateHostToken()
    if (!wasRunning) return { success: true, status: await withHostSettings(mcpServerStatus()) }

    const status = await startMcpServer(mcpSessionSource, {
      port: settings.port,
      includeMutating: settings.includeMutating
    })
    return { success: true, status: await withHostSettings(status) }
  })
}
