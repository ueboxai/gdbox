import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { z } from 'zod'

const [state, port] = process.argv.slice(2)
if (!state || !/^\d{1,5}$/.test(port) || +port < 1 || +port > 65535)
  throw Error('Missing local Bot configuration')
const root = 'http://127.0.0.1:' + port
const server = new McpServer({ name: 'gdbox-workstation', version: '1.0.0' })

// eslint-disable-next-line @typescript-eslint/explicit-function-return-type -- Standalone Node entry point.
async function bots() {
  return JSON.parse(await readFile(join(state, 'local-bots.json'), 'utf8'))
}
// eslint-disable-next-line @typescript-eslint/explicit-function-return-type -- Returns the authenticated fetch response.
async function api(botId, path, body) {
  const bot = (await bots()).find((b) => b.id === botId)
  if (!bot) throw Error('未知的工作台，请先列出工作台')
  let res
  try {
    res = await fetch(root + path, {
      redirect: 'error',
      signal: AbortSignal.timeout(15000),
      method: body ? 'POST' : 'GET',
      headers: { Authorization: 'Bearer ' + bot.token, 'Content-Type': 'application/json' },
      body: body && JSON.stringify(body)
    })
  } catch {
    throw Error('工作台未运行，请从开始菜单打开 GDBox Bot')
  }
  if (!res.ok) throw Error((await res.json()).error || '请求失败')
  return res
}
// eslint-disable-next-line @typescript-eslint/explicit-function-return-type -- MCP text result shared by the three tools.
function result(value) {
  return { content: [{ type: 'text', text: JSON.stringify(value) }] }
}
const botId = z.string().uuid()
const taskId = z.string().uuid()
server.registerTool(
  'list_workstations',
  {
    description: '列出本机已安装的 GDBox Bot 工作台，返回名称和编号。',
    inputSchema: {},
    annotations: { readOnlyHint: true }
  },
  async () => result((await bots()).map(({ id, name }) => ({ id, name })))
)
server.registerTool(
  'submit_task',
  {
    description:
      '向所选 GDBox Bot 提交任务，返回任务编号，再用 get_task 查看完成结果。可用 /检查、/桌面截图、/窗口、/标题 新标题、/发布试玩；其他自然语言取决于 Bot 的模型设置。重复提交同一任务时复用 requestId。',
    inputSchema: {
      botId,
      message: z.string().trim().min(1).max(4000),
      requestId: z.string().uuid().optional()
    }
  },
  async ({ botId, message, requestId }) => {
    const request = requestId || randomUUID()
    const data = await (await api(botId, '/jobs', { request, message })).json()
    return result({ botId, taskId: data.id, requestId: request })
  }
)
server.registerTool(
  'get_task',
  {
    description: '读取指定工作台任务的状态和回复；includeImage 可以查看任务实际截图。',
    inputSchema: { botId, taskId, includeImage: z.boolean().optional() },
    annotations: { readOnlyHint: true }
  },
  async ({ botId, taskId, includeImage }) => {
    const row = await (await api(botId, '/jobs/' + taskId)).json()
    const out = result(row)
    if (row.picture && includeImage) {
      const file = await api(botId, '/image/' + taskId)
      out.content.push({
        type: 'image',
        mimeType: 'image/png',
        data: Buffer.from(await file.arrayBuffer()).toString('base64')
      })
    }
    return out
  }
)
server.connect(new StdioServerTransport()).catch((error) => {
  console.error(error.message)
  process.exitCode = 1
})
