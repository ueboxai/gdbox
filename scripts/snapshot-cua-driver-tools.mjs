#!/usr/bin/env node
/**
 * 从固定版本的 cua-driver.exe 导出盒子用到的那几个工具定义，写进
 * src/main/agent-v3/capabilities/computerUse/driverTools.json。
 *
 * 盒子建 agent 时要同步拿到工具清单，而驱动是第一次用到才拉起的，所以工具定义
 * 随版本固定成一份 JSON，和 resources/cua-driver/cua-driver.json 里的版本一起升级。
 * 说明文字原样保留：驱动的工具之间互相引用名字，改写会对不上。
 *
 * 用法：node scripts/snapshot-cua-driver-tools.mjs <cua-driver.exe>
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'

/**
 * 给模型的子集。驱动有 60 多个工具，其余的不给：浏览器（盒子有 browser_*）、
 * 录制、配置、遥测与更新、全屏截图（会把盒子和别的程序一起截进去）、
 * 屏幕绝对坐标的光标工具、已废弃的。
 */
const TOOLS = [
  'list_windows',
  'list_apps',
  'get_window_state',
  'zoom',
  'verify_state',
  'launch_app',
  'run_steps',
  'click',
  'double_click',
  'right_click',
  'type_text',
  'press_key',
  'hotkey',
  'scroll',
  'set_value',
  'drag',
  'invoke_menu',
  'bring_to_front',
  'kill_app'
]

const binary = process.argv[2]
if (!binary) {
  console.error('usage: node scripts/snapshot-cua-driver-tools.mjs <cua-driver.exe>')
  process.exit(2)
}

const home = mkdtempSync(join(tmpdir(), 'cua-driver-snapshot-'))
const client = new Client({ name: 'gdbox-snapshot', version: '1.0.0' }, { capabilities: {} })
const transport = new StdioClientTransport({
  command: binary,
  args: ['mcp'],
  env: {
    ...process.env,
    DO_NOT_TRACK: '1',
    CUA_TELEMETRY: '0',
    CUA_DRIVER_RS_TELEMETRY_ENABLED: '0',
    CUA_DRIVER_RS_UPDATE_CHECK: '0',
    CUA_DRIVER_RS_HOME: home,
    CUA_DRIVER_HOME: home,
    CUA_DRIVER_TELEMETRY_HOME: join(home, 'telemetry'),
    CUA_DRIVER_DISABLE_RUN_SCRIPT: '1'
  }
})

try {
  await client.connect(transport)
  const version = client.getServerVersion()?.version
  const { tools } = await client.listTools()
  const picked = TOOLS.map((name) => {
    const tool = tools.find((t) => t.name === name)
    if (!tool) throw new Error(`cua-driver ${version} has no tool ${name}`)
    return {
      name: tool.name,
      description: tool.description ?? '',
      inputSchema: tool.inputSchema
    }
  })
  const out = join(
    import.meta.dirname,
    '..',
    'src/main/agent-v3/capabilities/computerUse/driverTools.json'
  )
  writeFileSync(
    out,
    JSON.stringify(
      { version, instructions: client.getInstructions() ?? '', tools: picked },
      null,
      2
    ) + '\n'
  )
  console.log(`cua-driver ${version}: wrote ${picked.length} tools to ${out}`)
} finally {
  await client.close().catch(() => undefined)
  rmSync(home, { recursive: true, force: true })
}
