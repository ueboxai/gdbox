#!/usr/bin/env node
/**
 * 文档站截图采集。
 *
 * 手册里的每一张图都必须是**真的**：同一个版本、同一套主题、同一个尺寸，
 * 从真正跑起来的 GDBox 里拍出来，而不是画的、拼的或者从别处翻出来的旧图。
 *
 * 做法：
 *   - 起应用（打包产物 `--exe`，或 electron-vite 构建出的目录 `--app`），
 *     数据目录用 `GDBOX_USER_DATA_DIR` 指到一个新建的空目录。
 *     **只传 `--user-data-dir` 隔离不了**：GDBox 在 src/main/userDataPath.ts 里
 *     自己定 userData，不认这个开关，会直接写进用户真实的 %APPDATA%\GDBox。
 *   - UA_DISABLE_SINGLE_INSTANCE_LOCK=1，用户自己开着 GDBox 也能跑。
 *   - Godot 连接端口（WS_PORT / WEBSOCKET_PORT）挪开 17870，免得抢用户那个实例的插件连接；
 *     对外 MCP 服务预置为关闭，免得去绑 17871。
 *   - CDP 裸 WebSocket 驱动，Emulation.setDeviceMetricsOverride 钉死尺寸。
 *   - 跑完删掉临时数据目录（借来的模型凭据也在里面）。
 *
 * 用法：
 *   node scripts/capture-docs-shots.mjs --app <构建目录> --fixtures <素材目录>
 *   node scripts/capture-docs-shots.mjs --only settings     # 只拍 id 含 settings 的
 *   node scripts/capture-docs-shots.mjs --with-gen ...      # AI 创作那三张，真生一张图（收费）
 *   node scripts/capture-docs-shots.mjs --list              # 只列清单不启动
 *
 * `--fixtures` 目录的结构：
 *   vault/<文件夹>/<素材>   建成一个引用模式的资产库，每个子目录一个文件夹
 *                          （目录名 EmberKnight 显示为 Ember Knight）
 * 3D 查看器用的模型由脚本自己生成，知识库和笔记的内容写在下面的 SEED_* 里。
 *
 * 产物：
 *   website/public/shots/*.png     手册直接引用
 *   website/public/shots/manifest.json
 */
import { spawn } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
  readFileSync,
  copyFileSync
} from 'node:fs'
import { dirname, join, parse, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import WebSocket from 'ws'
import { describeLaunchFailure, findFreePort, stderrTail } from './cdp-launch.mjs'
import { packagedAppPaths } from './packaged-app-paths.mjs'
import { assertNoUsername } from './docs-mock-data.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')

/**
 * 所有截图的统一画布。
 *
 * 1600×1000 是定下来的唯一尺寸，改它等于整套图全部作废重拍。
 * 16:10 和应用窗口的自然比例一致；VitePress 正文列宽约 688px，1600px 宽的图在 2x 屏上仍然清晰。
 * deviceScaleFactor 保持 1 —— 2 会让每张图涨到 1MB 以上。
 */
const VIEWPORT = Object.freeze({ width: 1600, height: 1000, deviceScaleFactor: 1 })

/** 拍照前的固定环境：中文、深色。不锁死的话拍出来的图跟着系统主题走，一半浅一半深 */
const SEED_SCRIPT = `
  localStorage.setItem('locale', 'zh-CN')
  localStorage.setItem('app-theme', 'dark')
  'seeded'
`

/** 资产库里默认选中的文件夹和资产。手册的网格图、详情图都拍它 */
const GRID_FOLDER = 'ember_knight'
const DETAIL_ASSET = 'ts_forest_platformer'

/**
 * 截图清单。只收手册（website/guide）真在引用的图 —— 不引用的图不拍，拍了也是死文件。
 *
 * 每一条：
 *   id       文件名（不含扩展名），也是手册里引用的路径 /shots/<id>.png
 *   page     这张图归哪一页手册用。只在清单里做索引，不影响拍摄
 *   route    vue-router 的目标路径；null 表示就拍当前屏
 *   caption  这张图里有什么 —— 会写进 manifest
 *   prepare  可选，导航后、截图前跑的 JS（点开某个弹窗、选中某项）
 *   settle   可选，导航后等待毫秒数，默认 2200
 */
const SHOTS = Object.freeze([
  {
    id: 'asset-library',
    page: 'guide/asset-library',
    route: '/asset-management',
    caption: '资产库主界面'
  },
  {
    // 根目录只有文件夹。素材网格和缩略图要进到某个文件夹里才拍得到
    id: 'asset-library-grid',
    page: 'guide/asset-organize',
    route: `/asset-management?folderKey=${GRID_FOLDER}`,
    caption: '资产库：文件夹里的素材网格'
  },
  {
    id: 'asset-library-details',
    page: 'guide/asset-organize',
    route: `/asset-management?folderKey=${GRID_FOLDER}`,
    // 详情面板要选中一份资产才有内容
    prepare: `(() => {
      const items = [...document.querySelectorAll('.file-item.asset-item')]
      const item = items.find((el) => (el.innerText || '').includes(${JSON.stringify(DETAIL_ASSET)})) || items[0]
      if (!item) return 'no-asset-item'
      item.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      return 'clicked'
    })()`,
    prepareSettle: 1500,
    caption: '资产库：选中一份资产后的详情面板'
  },
  {
    // 新建资产库对话框：先展开左上角的库切换器，再点「新建资产库」
    id: 'vault-create-modal',
    page: 'guide/asset-library',
    route: '/asset-management',
    prepare: `(async () => {
      const wait = (ms) => new Promise((r) => setTimeout(r, ms))
      const trigger = document.querySelector('.vault-switcher .vault-current')
      if (!trigger) return 'no-switcher'
      trigger.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      await wait(700)
      const items = [...document.querySelectorAll('.vault-action-item')]
      const create = items.find((el) => /新建|创建/.test(el.textContent || ''))
      if (!create) return 'no-create-item:' + items.length
      create.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      await wait(900)
      return document.querySelector('.mode-card') ? 'modal-open' : 'modal-missing'
    })()`,
    prepareSettle: 1200,
    caption: '新建资产库：四种模式'
  },
  { id: 'notebooks', page: 'guide/notebook', route: '/notebooks', caption: '知识库列表' },
  {
    id: 'note-editor',
    page: 'guide/notebook',
    // {{noteId}} 是播种时建的那篇笔记
    route: '/note-editor?noteId={{noteId}}',
    caption: '笔记编辑器'
  },
  {
    id: 'model-viewer',
    page: 'guide/model3d',
    route: '/model-3d-viewer',
    caption: '3D 查看器空状态'
  },
  {
    // 查看器支持 ?filePath= 直接开一个文件。用脚本生成的那块石头
    id: 'model-viewer-loaded',
    page: 'guide/model3d',
    route: '/model-3d-viewer?filePath={{model}}',
    settle: 4000,
    caption: '3D 查看器：加载了一个模型，右侧是光照、视角和模型信息'
  },
  {
    id: 'model-viewer-wireframe',
    page: 'guide/model3d',
    route: '/model-3d-viewer?filePath={{model}}',
    settle: 4000,
    // 显示模式挂在 pinia 的 model3DViewer store 上，直接调它自己的 action
    prepare: `(() => {
      const app = document.querySelector('#app')
      const pinia = app && app.__vue_app__ && app.__vue_app__.config.globalProperties.$pinia
      const store = pinia && pinia._s && pinia._s.get('model3DViewer')
      if (!store || typeof store.setViewMode !== 'function') return 'no-store'
      store.setViewMode('wireframe')
      return 'wireframe'
    })()`,
    prepareSettle: 1500,
    caption: '3D 查看器：线框模式'
  },

  // ── 设置各页 ──
  ...[
    ['shortcuts', 'guide/settings', '快捷键清单'],
    ['models', 'guide/ai-setup', '模型：服务商与默认模型'],
    ['mcp', 'guide/mcp', 'MCP：接入第三方与对外开放'],
    ['voice', 'guide/voice', '语音设置'],
    // 这一项不是设置页，是录制文件库（全宽视图）
    ['screenRecorder', 'guide/small-tools', '录屏：录制文件库']
  ].map(([tab, page, caption]) => ({
    id: `settings-${tab.toLowerCase()}`,
    page,
    route: `/preferences?tab=${tab}`,
    caption: `设置 → ${caption}`
  }))
])

/**
 * AI 创作那三张，只在 `--with-gen` 时拍。
 *
 * 分开的原因：这一批要借本机的模型凭据，而且真生一张图按次收费。
 * 常规批天天重拍没关系，这一批要有人按下才跑。
 * 也正因为借了凭据，「设置 → 模型」留在常规批里拍 —— 不把本机配了哪几家服务商发进手册。
 *
 * phase 决定什么时候拍：before 提交之前，submitted 提交后几秒，after 出图之后。
 */
const GEN_SHOTS = Object.freeze([
  {
    id: 'aigc-studio',
    page: 'guide/aigc',
    phase: 'before',
    caption: 'AI 创作（生图）：左侧参数，右侧历史'
  },
  {
    id: 'aigc-generating',
    page: 'guide/aigc',
    phase: 'submitted',
    caption: 'AI 创作：任务提交后，右侧历史里的生成中状态'
  },
  {
    id: 'aigc-result',
    page: 'guide/aigc',
    phase: 'after',
    caption: 'AI 创作：生成完成，左侧参数、中间大图、右侧历史'
  }
])

/** 生图用的提示词。挑一个像素游戏题材，和手册里的素材库是一套东西 */
const DEFAULT_GEN_PROMPT =
  '像素风横版游戏的森林关卡背景，黄昏，远山和发光的萤火虫，16-bit 调色板，无文字'

/** 知识库示例。内容就是一个 Godot 小团队会存的东西 */
const SEED_NOTEBOOKS = [
  {
    title: 'Ember Knight 设计文档',
    description: '核心玩法、关卡节奏和数值表',
    sources: [
      [
        '核心玩法.md',
        '# 核心玩法\n\n- 移动：左右移动，跳跃支持土狼时间 0.1 秒\n- 战斗：余烬剑三段连击，第三段击退\n- 收集：每关 30 枚金币，集满解锁隐藏房间\n- 失败：掉落深渊或生命归零，回到最近的篝火存档点'
      ],
      [
        '关卡节奏.md',
        '# 关卡节奏\n\n1-1 教学：只有移动和单跳\n1-2 引入移动平台\n1-3 引入二段跳与高台金币\n1-4 第一个 Boss：熔岩史莱姆'
      ],
      [
        '数值表.md',
        '| 参数 | 值 |\n|---|---|\n| 移动速度 | 180 px/s |\n| 跳跃初速度 | -420 px/s |\n| 二段跳初速度 | -360 px/s |\n| 重力 | 980 px/s² |'
      ]
    ]
  },
  {
    title: 'Godot 4 踩坑笔记',
    description: 'GDScript、导入和导出的经验',
    sources: [
      [
        'GDScript 静态类型约定.md',
        '# 静态类型\n\n所有成员变量写类型；`:=` 只用在右侧类型明确的地方。信号参数也要写类型。'
      ],
      [
        '导出 Android 清单.md',
        '# 导出 Android\n\n1. 安装 Android 构建模板\n2. 配置 keystore\n3. 勾选 Vulkan 或切到 Compatibility 渲染器'
      ],
      [
        '像素游戏导入设置.md',
        '# 像素图导入\n\n项目设置里 default_texture_filter 设为 Nearest，否则精灵会糊。'
      ]
    ]
  },
  {
    title: '美术规范',
    description: '像素尺寸、调色板与动画帧数',
    sources: [
      ['像素尺寸.md', '# 尺寸\n\n角色 32×32，瓦片 16×16，道具图标 16×16。'],
      ['调色板.md', '# 调色板\n\n主色：余烬橙 #E8642C；暗部：#1B1426；高光：#FFD27A']
    ]
  }
]

/** 笔记编辑器那张图里的笔记。编辑器存的是 HTML（tiptap） */
const SEED_NOTE = {
  title: '二段跳手感调参',
  content: [
    '<p>Ember Knight 的二段跳在 1-3 关第一次出现，下面是调过三轮之后定下来的数。</p>',
    '<h2>参数</h2>',
    '<table><tbody>',
    '<tr><th><p>参数</p></th><th><p>值</p></th><th><p>说明</p></th></tr>',
    '<tr><td><p>jump_velocity</p></td><td><p>-420</p></td><td><p>第一跳初速度</p></td></tr>',
    '<tr><td><p>double_jump_velocity</p></td><td><p>-360</p></td><td><p>第二跳略低，避免跳过高台金币</p></td></tr>',
    '<tr><td><p>coyote_time</p></td><td><p>0.1 s</p></td><td><p>离开平台后仍可起跳的时间</p></td></tr>',
    '</tbody></table>',
    '<h2>代码</h2>',
    '<pre><code class="language-gdscript">func _physics_process(delta: float) -&gt; void:\n',
    '    if Input.is_action_just_pressed("jump"):\n',
    '        if is_on_floor() or coyote_timer &gt; 0.0:\n',
    '            velocity.y = jump_velocity\n',
    '        elif can_double_jump:\n',
    '            velocity.y = double_jump_velocity\n',
    '            can_double_jump = false\n',
    '            $SfxDoubleJump.play()</code></pre>',
    '<h2>待办</h2>',
    '<ul data-type="taskList">',
    '<li data-type="taskItem" data-checked="true"><p>二段跳音效接入 sfx_double_jump.wav</p></li>',
    '<li data-type="taskItem" data-checked="false"><p>落地时加一帧尘土粒子</p></li>',
    '<li data-type="taskItem" data-checked="false"><p>手柄上测一遍土狼时间</p></li>',
    '</ul>'
  ].join('')
}

function parseArgs(argv) {
  const read = (flag, fallback) => {
    const i = argv.indexOf(flag)
    return i !== -1 && argv[i + 1] ? argv[i + 1] : fallback
  }
  const app = read('--app', '')
  // 截图里会出现数据目录下的路径（MCP 配置文件位置），所以默认放在盘符根下，不放系统临时目录 ——
  // 后者在 Windows 上是 C:\Users\<用户名>\...，用户名会进图
  const { root } = parse(ROOT)
  return {
    exe: resolve(read('--exe', packagedAppPaths(ROOT).exe)),
    app: app ? resolve(app) : '',
    // 9211–9610 在部分 Windows 上是系统保留端口段，起点放在它外面
    port: read('--port', '19223'),
    out: resolve(read('--out', join(ROOT, 'website', 'public', 'shots'))),
    only: read('--only', ''),
    list: argv.includes('--list'),
    bootMs: Number(read('--boot', '12000')),
    fixtures: read('--fixtures', '') ? resolve(read('--fixtures', '')) : '',
    userData: resolve(read('--user-data', join(root, 'GDBoxDocs', 'userData'))),
    keepUserData: argv.includes('--keep-user-data'),
    withGen: argv.includes('--with-gen'),
    genPrompt: read('--gen-prompt', DEFAULT_GEN_PROMPT)
  }
}

/**
 * 从本机已有的配置里借一份模型凭据给临时实例。
 *
 * 密钥用 Electron 的 safeStorage 加密，这里搬的是密文。**`Local State` 必须一起搬**：
 * 真正的对称密钥 DPAPI 包好之后存在 `Local State` 里，只搬密文不搬钥匙，新实例解不开。
 *
 * 来源是虚幻盒子的数据目录（%APPDATA%\unreal-box）。
 */
function copyAiCredentials(targetDir, sourceDir) {
  const files = ['Local State', 'models.json', 'ai-provider-secrets.bin']
  const copied = []
  for (const file of files) {
    const from = join(sourceDir, file)
    if (!existsSync(from)) continue
    copyFileSync(from, join(targetDir, file))
    copied.push(file)
  }
  return copied
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/**
 * 3D 查看器用的模型：细分二十面体加确定性噪声，一块灰褐色的石头。
 * 顶点色走 OBJ 的 `v x y z r g b` 扩展，查看器的 OBJLoader 认它。
 */
function boulderObj(subdiv = 3) {
  const t = (1 + Math.sqrt(5)) / 2
  const norm = (p) => {
    const l = Math.hypot(...p)
    return p.map((c) => c / l)
  }
  let v = [
    [-1, t, 0],
    [1, t, 0],
    [-1, -t, 0],
    [1, -t, 0],
    [0, -1, t],
    [0, 1, t],
    [0, -1, -t],
    [0, 1, -t],
    [t, 0, -1],
    [t, 0, 1],
    [-t, 0, -1],
    [-t, 0, 1]
  ].map(norm)
  let f = [
    [0, 11, 5],
    [0, 5, 1],
    [0, 1, 7],
    [0, 7, 10],
    [0, 10, 11],
    [1, 5, 9],
    [5, 11, 4],
    [11, 10, 2],
    [10, 7, 6],
    [7, 1, 8],
    [3, 9, 4],
    [3, 4, 2],
    [3, 2, 6],
    [3, 6, 8],
    [3, 8, 9],
    [4, 9, 5],
    [2, 4, 11],
    [6, 2, 10],
    [8, 6, 7],
    [9, 8, 1]
  ]
  for (let s = 0; s < subdiv; s++) {
    const cache = new Map()
    const mid = (a, b) => {
      const key = a < b ? `${a}_${b}` : `${b}_${a}`
      if (!cache.has(key)) {
        v.push(norm(v[a].map((c, i) => (c + v[b][i]) / 2)))
        cache.set(key, v.length - 1)
      }
      return cache.get(key)
    }
    f = f.flatMap(([a, b, c]) => {
      const ab = mid(a, b)
      const bc = mid(b, c)
      const ca = mid(c, a)
      return [
        [a, ab, ca],
        [b, bc, ab],
        [c, ca, bc],
        [ab, bc, ca]
      ]
    })
  }
  const noise = (p) =>
    Math.sin(p[0] * 3.1 + 1.3) * Math.cos(p[1] * 2.7 - 0.4) * Math.sin(p[2] * 3.7 + 2.1) * 0.18 +
    Math.sin(p[0] * 7.3 + p[2] * 5.1) * 0.05
  const lines = ['# boulder', 'o Boulder']
  for (const p of v) {
    const n = noise(p)
    const r = 1 + n
    const shade = 0.42 + n * 0.9 + p[1] * 0.06
    const rgb = [shade * 1.08, shade * 0.98, shade * 0.86].map((c) => Math.min(1, Math.max(0, c)))
    const xyz = [p[0] * r * 1.25, p[1] * r * 0.8, p[2] * r]
    lines.push(`v ${[...xyz, ...rgb].map((c) => c.toFixed(5)).join(' ')}`)
  }
  for (const [a, b, c] of f) lines.push(`f ${a + 1} ${b + 1} ${c + 1}`)
  return lines.join('\n') + '\n'
}

/** EmberKnight → Ember Knight；UISounds → UI Sounds */
function displayName(dir) {
  return dir.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
}

/** EmberKnight → ember_knight。文件夹 key 也是 ?folderKey= 用的那个 */
function folderKey(dir) {
  return displayName(dir).toLowerCase().replace(/\s+/g, '_')
}

/** 读 fixtures/vault 下的目录结构，生成播种数据 */
function readVaultFixture(fixtures) {
  const base = join(fixtures, 'vault')
  if (!existsSync(base)) throw new Error(`素材目录里没有 vault/：${base}`)
  const folders = []
  const assets = []
  for (const dir of readdirSync(base).sort()) {
    const full = join(base, dir)
    if (!statSync(full).isDirectory()) continue
    const key = folderKey(dir)
    folders.push({ key, name: displayName(dir) })
    for (const file of readdirSync(full).sort()) {
      const path = join(full, file)
      const st = statSync(path)
      if (!st.isFile()) continue
      assets.push({ folder: key, name: file, path: path.split('\\').join('/'), size: st.size })
    }
  }
  return { folders, assets }
}

/**
 * 播种步骤。全部走 window.api / IPC，也就是应用自己的那条路，不直接改数据库。
 * 每一步返回 { ok, ... }，失败要看得见 —— 播种失败还接着拍，拍出来的是一堆空界面。
 */
function seedSteps({ vault, vaultDir }) {
  return [
    {
      name: '资产库',
      script: `(async () => {
        const data = ${JSON.stringify(vault)}
        const created = await window.api.invoke('vault:create', {
          name: '游戏素材库', description: '', vaultType: 'reference',
          customPath: ${JSON.stringify(vaultDir.split('\\').join('/'))}
        })
        if (!created?.success) return JSON.stringify({ ok: false, step: 'create', error: created?.error })
        const switched = await window.api.invoke('vault:switch', created.data.id)
        if (!switched?.success) return JSON.stringify({ ok: false, step: 'switch', error: switched?.error })
        for (const f of data.folders) {
          await window.api.database.assetFolder.create({
            folderKey: f.key, fatherKey: 'ALL', folderName: f.name, type: 'normal', img: ''
          })
        }
        const byFolder = {}
        for (const a of data.assets) (byFolder[a.folder] ||= []).push(a)
        const now = new Date().toISOString()
        for (const [key, items] of Object.entries(byFolder)) {
          await window.api.database.assetData.importFolderStructureWithMetadata(
            items.map((i) => ({ name: i.name, path: i.path, type: 'file', size: i.size,
              modifiedTime: now, depth: 0, relativePath: i.name })),
            'ALL', key
          )
        }
        await new Promise((r) => setTimeout(r, 3000))
        const counts = {}
        for (const key of Object.keys(byFolder)) {
          const r = await window.api.database.assetData.getCountByFolderKey(key, true)
          counts[key] = r?.data ?? r
        }
        const ok = Object.keys(byFolder).every((k) => counts[k] === byFolder[k].length)
        return JSON.stringify({ ok, counts })
      })()`
    },
    {
      name: '知识库',
      script: `(async () => {
        const nb = window.api.notebook
        const ids = []
        for (const book of ${JSON.stringify(SEED_NOTEBOOKS)}) {
          const id = await nb.create({ title: book.title, description: book.description })
          for (const [title, content] of book.sources) {
            await nb.createSource({ notebookId: id, title, type: 'text', content })
          }
          ids.push(id)
        }
        return JSON.stringify({ ok: ids.length === ${SEED_NOTEBOOKS.length}, ids })
      })()`
    },
    {
      // 笔记跟着当前保管库走，所以排在资产库后面
      name: '笔记',
      script: `(async () => {
        const r = await window.electron.ipcRenderer.invoke('assetNote:create', ${JSON.stringify(SEED_NOTE)})
        return JSON.stringify({ ok: !!r?.success, noteId: r?.data?.id, error: r?.error })
      })()`
    }
  ]
}

async function waitForTarget(port, timeoutMs = 90000, hasExited = () => false) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/list`)
      const targets = await res.json()
      const page = targets.find(
        (t) => t.type === 'page' && !t.url.includes('spotlight') && !t.url.includes('mini-chat')
      )
      if (page) return page
    } catch {
      // devtools 还没起来
    }
    if (hasExited()) return null
    await sleep(1000)
  }
  return null
}

function attach(page) {
  const ws = new WebSocket(page.webSocketDebuggerUrl)
  let id = 0
  const pending = new Map()
  ws.on('message', (raw) => {
    const msg = JSON.parse(raw.toString())
    if (msg.id && pending.has(msg.id)) {
      pending.get(msg.id)(msg)
      pending.delete(msg.id)
    }
  })
  const call = (method, params = {}) =>
    new Promise((res) => {
      const myId = ++id
      pending.set(myId, res)
      ws.send(JSON.stringify({ id: myId, method, params }))
    })
  return { ws, call, ready: new Promise((r) => ws.on('open', r)) }
}

/** 在页面里跑一段 JS，取回 JSON 值。失败返回 { __error } 而不是抛 */
async function evaluate(session, expression, { awaitPromise = false } = {}) {
  const res = await session.call('Runtime.evaluate', {
    expression,
    awaitPromise,
    returnByValue: true,
    // 手册要拍的弹窗大多由按钮触发，没有用户手势浏览器会拦下一部分行为
    userGesture: true
  })
  if (res?.result?.exceptionDetails || res?.error) {
    return { __error: JSON.stringify(res.result?.exceptionDetails || res.error) }
  }
  return res?.result?.result?.value
}

/**
 * 每拍一张之前把多余的标签关掉。不关的话标签栏越积越长，同一个页面还会出现两次。
 * 走 tabs store 自己的 `closeOtherTabs`，不手改状态。
 */
async function closeOtherTabs(session) {
  return evaluate(
    session,
    `(() => {
      const app = document.querySelector('#app')
      const pinia = app && app.__vue_app__ && app.__vue_app__.config.globalProperties.$pinia
      const tabs = pinia && pinia._s && pinia._s.get('tabs')
      if (!tabs || typeof tabs.closeOtherTabs !== 'function') return 'no-store'
      tabs.closeOtherTabs(tabs.activeTab)
      return 'ok'
    })()`
  )
}

/** 通过应用自己的 router 导航。直接改 location.hash 会绕过路由守卫 */
async function navigate(session, route) {
  return evaluate(
    session,
    `(() => {
      const app = document.querySelector('#app')
      const router = app && app.__vue_app__ && app.__vue_app__.config.globalProperties.$router
      if (!router) return 'no-router'
      return router.push(${JSON.stringify(route)}).then(() => 'ok', (e) => 'nav-failed: ' + e)
    })()`,
    { awaitPromise: true }
  )
}

async function pinViewport(session) {
  await session.call('Emulation.setDeviceMetricsOverride', {
    ...VIEWPORT,
    mobile: false,
    screenWidth: VIEWPORT.width,
    screenHeight: VIEWPORT.height
  })
}

/**
 * 真生一张图，等它出来。
 *
 * 走界面上那条路：填 `.prompt-input`、点 `.generate-btn`。判完成看界面上历史面板的
 * 「进行中 N」「已完成 N」—— 那是用户自己也在看的两个数。
 * 提交后回调一次 `onSubmitted`，好让「生成中」那一张趁热拍下来。
 */
async function runImageGeneration(session, prompt, { timeoutMs = 300000, onSubmitted } = {}) {
  const typed = await evaluate(
    session,
    `(() => {
      const box = document.querySelector('.prompt-input')
      if (!box) return 'no-prompt-input'
      const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set
      setter.call(box, ${JSON.stringify(prompt)})
      box.dispatchEvent(new Event('input', { bubbles: true }))
      return 'typed'
    })()`
  )
  if (typed !== 'typed') return { ok: false, reason: `填提示词失败：${typed}` }
  await sleep(900)

  const clicked = await evaluate(
    session,
    `(() => {
      const btn = document.querySelector('.generate-btn')
      if (!btn) return 'no-generate-btn'
      if (btn.disabled) return 'generate-disabled'
      btn.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      return 'clicked'
    })()`
  )
  if (clicked !== 'clicked') return { ok: false, reason: `点生成失败：${clicked}` }

  await sleep(3500)
  if (onSubmitted) await onSubmitted()

  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    await sleep(4000)
    const raw = await evaluate(
      session,
      `(() => {
        const text = document.body.innerText || ''
        const running = /进行中\\s*(\\d+)/.exec(text)
        const done = /已完成\\s*(\\d+)/.exec(text)
        const failed = /失败\\s*(\\d+)/.exec(text)
        return JSON.stringify({
          running: running ? Number(running[1]) : null,
          done: done ? Number(done[1]) : null,
          failed: failed ? Number(failed[1]) : null
        })
      })()`
    )
    let state = null
    try {
      state = JSON.parse(raw || 'null')
    } catch {
      state = null
    }
    if (!state || state.running === null) continue
    if (state.running === 0 && (state.done ?? 0) > 0) {
      await sleep(2500)
      return { ok: true, done: state.done }
    }
    if (state.running === 0 && (state.failed ?? 0) > 0) {
      return { ok: false, reason: `厂商那边失败了 ${state.failed} 个` }
    }
  }
  return { ok: false, reason: `等了 ${timeoutMs / 1000}s 没等到出图` }
}

/** 截当前屏，写文件，回读实际像素 */
async function capture(session, shot, outDir, note = '') {
  const res = await session.call('Page.captureScreenshot', {
    format: 'png',
    captureBeyondViewport: false
  })
  const data = res?.result?.data
  if (!data) {
    console.log(`  ✗ ${shot.id} —— 没拿到图像数据`)
    return { ...shot, ok: false, reason: 'capture-failed' }
  }
  const buf = Buffer.from(data, 'base64')
  writeFileSync(join(outDir, `${shot.id}.png`), buf)
  const w = buf.readUInt32BE(16)
  const h = buf.readUInt32BE(20)
  const sizeOk = w === VIEWPORT.width && h === VIEWPORT.height
  console.log(
    `  ${sizeOk ? '✓' : '!'} ${shot.id.padEnd(28)} ${w}×${h}  ${String((buf.length / 1024) | 0).padStart(4)}KB${note ? '  ' + note : ''}`
  )
  // prepare 脚本不进台账，只留描述性字段
  const entry = { ...shot }
  delete entry.prepare
  delete entry.prepareSettle
  return { ...entry, ok: true, width: w, height: h, bytes: buf.length }
}

function launchCommand(args) {
  if (args.app) {
    const electron = join(args.app, 'node_modules', 'electron', 'dist', 'electron.exe')
    return { file: electron, pre: [args.app], missing: !existsSync(join(args.app, 'out', 'main')) }
  }
  return { file: args.exe, pre: [], missing: !existsSync(args.exe) }
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  const pool = args.withGen ? GEN_SHOTS : SHOTS
  const shots = args.only ? pool.filter((s) => s.id.includes(args.only)) : pool

  if (args.list) {
    for (const s of shots) {
      console.log(`${s.id.padEnd(28)} ${(s.route ?? s.phase ?? '').padEnd(40)} ${s.caption}`)
    }
    console.log(`\n共 ${shots.length} 张`)
    return
  }

  const cmd = launchCommand(args)
  if (cmd.missing) {
    console.error(`ERROR 找不到应用：${args.app ? args.app + '\\out' : args.exe}`)
    console.error(
      '      先 pnpm build:unpack，或用 --app 指向一个跑过 electron-vite build 的目录。'
    )
    process.exitCode = 1
    return
  }
  if (!args.withGen && !args.fixtures) {
    console.error('ERROR 常规批要 --fixtures <素材目录>（结构见文件头注释）')
    process.exitCode = 1
    return
  }
  if (existsSync(args.userData)) {
    console.error(`ERROR 数据目录已存在：${args.userData}。必须是新目录，换一个或先删掉`)
    process.exitCode = 1
    return
  }
  try {
    assertNoUsername(args.userData)
    if (args.fixtures) assertNoUsername(args.fixtures)
  } catch (error) {
    console.error(`ERROR ${error.message}`)
    process.exitCode = 1
    return
  }

  mkdirSync(args.out, { recursive: true })
  mkdirSync(args.userData, { recursive: true })
  console.log(`临时数据目录：${args.userData}`)
  // 对外 MCP 服务默认开、固定绑 17871。用户自己的 GDBox 多半正占着它，预置为关
  writeFileSync(
    join(args.userData, 'mcp-server.json'),
    JSON.stringify({ enabled: false, port: 17871, includeMutating: false, defaultOnApplied: true })
  )

  let seed = null
  if (!args.withGen) {
    const vaultDir = join(args.userData, 'vaults')
    mkdirSync(vaultDir, { recursive: true })
    const model = join(args.userData, 'models', 'boulder.obj')
    mkdirSync(dirname(model), { recursive: true })
    writeFileSync(model, boulderObj())
    seed = { vault: readVaultFixture(args.fixtures), vaultDir, model }
    console.log(
      `示例素材：${args.fixtures}（${seed.vault.folders.length} 个文件夹，${seed.vault.assets.length} 个素材）`
    )
  } else {
    const source = join(process.env.APPDATA || '', 'unreal-box')
    const copied = copyAiCredentials(args.userData, source)
    if (!copied.includes('models.json')) {
      console.error(`ERROR 这一批需要本机已经配好模型，但 ${source} 下没找到 models.json`)
      rmSync(args.userData, { recursive: true, force: true })
      process.exitCode = 1
      return
    }
    console.log(`模型凭据：从 ${source} 借用 ${copied.join('、')}（这一轮会真的生图，产生费用）`)
  }
  console.log(`画布：${VIEWPORT.width}×${VIEWPORT.height} @${VIEWPORT.deviceScaleFactor}x\n`)

  // --port 是起点：绑不上（被占用或落在 Windows 保留端口段）就顺延，见 scripts/cdp-launch.mjs
  const port = String(await findFreePort(args.port))
  const wsPort = String(await findFreePort(17990))

  const child = spawn(cmd.file, [...cmd.pre, `--remote-debugging-port=${port}`], {
    detached: true,
    windowsHide: true,
    env: {
      ...process.env,
      GDBOX_USER_DATA_DIR: args.userData,
      UA_DISABLE_SINGLE_INSTANCE_LOCK: '1',
      UA_REMOTE_DEBUGGING_PORT: port,
      WS_PORT: wsPort,
      WEBSOCKET_PORT: wsPort
    },
    // 只接 stderr：bind 失败、主进程崩溃这类致命错误都在这儿
    stdio: ['ignore', 'ignore', 'pipe']
  })
  const tail = stderrTail()
  let exit = null
  child.stderr.on('data', (chunk) => tail.push(chunk))
  child.on('exit', (code, signal) => {
    exit = { code, signal }
  })
  child.on('error', (error) => tail.push(`spawn 失败：${error.message}\n`))
  child.stderr.unref()
  child.unref()

  const manifest = []
  let session
  try {
    const page = await waitForTarget(port, undefined, () => exit !== null)
    if (!page) {
      console.error(`ERROR 应用起来了但没出现可调试页面（端口 ${port}）`)
      console.error(describeLaunchFailure({ exit, tail }))
      process.exitCode = 1
      return
    }
    session = attach(page)
    await session.ready
    await session.call('Page.enable')
    await session.call('Runtime.enable')

    // 先把语言和主题写进去再重载 —— 不然第一屏是「选择语言」那道门
    await evaluate(session, SEED_SCRIPT)
    await session.call('Page.reload')
    await sleep(args.bootMs)
    await pinViewport(session)
    await sleep(1200)

    const vars = { model: seed ? seed.model.split('\\').join('/') : '', noteId: '' }
    if (seed) {
      console.log('播种示例数据：')
      let failed = 0
      for (const step of seedSteps(seed)) {
        const raw = await evaluate(session, step.script, { awaitPromise: true })
        let result
        try {
          result = typeof raw === 'string' ? JSON.parse(raw) : raw
        } catch {
          result = { ok: false, raw }
        }
        const ok = result && result.ok === true
        if (!ok) failed += 1
        if (result?.noteId) vars.noteId = String(result.noteId)
        const detail = JSON.stringify(result ?? null)
        console.log(`  ${ok ? '✓' : '✗'} ${step.name.padEnd(8)} ${detail.slice(0, 160)}`)
      }
      if (failed > 0) {
        console.log(`\n  ${failed} 步没通过。下面拍出来的图可能是空的 —— 先修播种再拍。\n`)
      }
      // 播种改的是主进程那边的库，渲染层要重载一次才看得到
      await session.call('Page.reload')
      await sleep(args.bootMs)
      await pinViewport(session)
      await sleep(1500)
      console.log('')
    }

    if (args.withGen) {
      console.log(`真生一张图：「${args.genPrompt}」（按次收费）`)
      await navigate(session, '/aigc-studio')
      await sleep(3500)
      await closeOtherTabs(session)
      await sleep(800)
      const byPhase = (phase) => shots.filter((s) => s.phase === phase)
      for (const shot of byPhase('before')) manifest.push(await capture(session, shot, args.out))
      const gen = await runImageGeneration(session, args.genPrompt, {
        onSubmitted: async () => {
          for (const shot of byPhase('submitted')) {
            manifest.push(await capture(session, shot, args.out, '生成中'))
          }
        }
      })
      console.log(`  ${gen.ok ? '✓' : '✗'} 出图${gen.ok ? '完成' : '失败：' + gen.reason}`)
      if (gen.ok) {
        for (const shot of byPhase('after')) manifest.push(await capture(session, shot, args.out))
      }
    } else {
      for (const shot of shots) {
        const route = shot.route.replace(/\{\{(\w+)\}\}/g, (_, key) => vars[key] ?? '')
        const nav = await navigate(session, route)
        await sleep(shot.settle ?? 2200)
        await closeOtherTabs(session)
        await sleep(400)
        let prepared = nav === 'ok' ? '' : `nav=${nav}`
        if (shot.prepare) {
          prepared = String(await evaluate(session, shot.prepare, { awaitPromise: true }))
          await sleep(shot.prepareSettle ?? 900)
        }
        manifest.push(await capture(session, shot, args.out, prepared))
        // 弹窗类的图拍完要关掉，不然盖在下一张上
        await session.call('Input.dispatchKeyEvent', {
          type: 'keyDown',
          key: 'Escape',
          code: 'Escape',
          windowsVirtualKeyCode: 27
        })
        await session.call('Input.dispatchKeyEvent', {
          type: 'keyUp',
          key: 'Escape',
          code: 'Escape',
          windowsVirtualKeyCode: 27
        })
        await sleep(400)
      }
    }

    // 按 id 合并，不是覆盖：`--only` 和 `--with-gen` 都是部分重拍。
    // 只保留这份清单里还有的 id，手册不再用的图不留在台账上
    const known = new Set([...SHOTS, ...GEN_SHOTS].map((s) => s.id))
    const manifestPath = join(args.out, 'manifest.json')
    const previous = existsSync(manifestPath)
      ? (JSON.parse(readFileSync(manifestPath, 'utf8')).shots ?? [])
      : []
    const merged = new Map(previous.filter((e) => known.has(e.id)).map((e) => [e.id, e]))
    for (const entry of manifest) merged.set(entry.id, entry)
    writeFileSync(
      manifestPath,
      JSON.stringify(
        {
          viewport: VIEWPORT,
          capturedAt: new Date().toISOString(),
          shots: [...merged.values()].sort((a, b) => a.id.localeCompare(b.id))
        },
        null,
        2
      ) + '\n',
      'utf8'
    )
    const ok = manifest.filter((m) => m.ok).length
    console.log(`\n完成：${ok}/${manifest.length} 张，输出目录 ${args.out}`)
    const sizes = new Set(manifest.filter((m) => m.ok).map((m) => `${m.width}×${m.height}`))
    console.log(`实际尺寸：${[...sizes].join(', ')}${sizes.size > 1 ? '  ← 不一致，要查' : ''}`)
  } finally {
    session?.ws.terminate()
    try {
      process.kill(child.pid)
    } catch {
      // 已退出
    }
    if (!args.keepUserData) {
      // 进程退干净之前目录里的文件还被占着，多试几次
      for (let i = 0; i < 10; i++) {
        await sleep(1500)
        try {
          rmSync(args.userData, { recursive: true, force: true })
          break
        } catch {
          // 还被占着
        }
      }
      console.log(
        existsSync(args.userData)
          ? `临时数据目录没删掉，手动删：${args.userData}`
          : '已删除临时数据目录'
      )
    }
  }
}

/** 全部清单。给台账工具按 id 查 page 和 caption 用 */
export const ALL_SHOTS = Object.freeze([...SHOTS, ...GEN_SHOTS])

// 只有被直接执行时才启动应用。被 import 时不能有副作用
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main()
}
