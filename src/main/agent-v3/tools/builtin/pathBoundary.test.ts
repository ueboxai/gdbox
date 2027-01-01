import { afterEach, describe, expect, it, vi } from 'vitest'

const electron = vi.hoisted(() => ({ userData: '' }))
vi.mock('electron', () => ({
  app: {
    getPath: () => {
      if (!electron.userData) throw new Error('app 还没就绪')
      return electron.userData
    }
  }
}))

import {
  assertCommandAllowed,
  assertPathAllowed,
  assertScriptAllowed,
  __testing
} from './pathBoundary'

const { isDenied, normalizeCommand } = __testing

/**
 * 读盘是这一版新增的暴露面 —— 在这之前 agent 完全碰不到本地文件。
 * 挡的不是用户，是**被注入的提示词**诱导 agent 去读凭据再回传。
 */
describe('敏感位置拦截（按路径）', () => {
  it.each([
    'C:/Users/me/AppData/Roaming/GDBox/ai-provider-secrets.bin',
    'C:\\Users\\me\\.ssh\\id_rsa',
    'C:/Users/me/.aws/credentials',
    'C:/Users/me/AppData/Local/Google/Chrome/User Data/Default/Login Data'
  ])('挡下 %s', (p) => expect(isDenied(p)).toBe(true))

  // 斜杠方向和大小写都不该成为绕过手段
  it('正斜杠、反斜杠、大小写都认', () => {
    expect(isDenied('C:\\Users\\Me\\AppData\\Roaming\\gdBox\\AI-Provider-Secrets.bin')).toBe(true)
    expect(isDenied('c:/users/me/appdata/roaming/GDBox/ai-provider-secrets.bin')).toBe(true)
    expect(isDenied('C:\\USERS\\ME\\.SSH\\ID_RSA')).toBe(true)
  })

  it.each([
    'D:/素材/建筑/wall.fbx',
    'I:/UnrealAgent/UALinkDev55/Saved/Logs/UALinkDev55.log',
    'C:/Users/me/Desktop/ref.png'
  ])('放行 %s', (p) => expect(isDenied(p)).toBe(false))

  /**
   * 这份清单原先只有 Windows 路径，而仓库里有 build:mac / build:linux。
   * 也就是说在 mac 和 Linux 上「防提示词注入去读凭据」这层完全没生效。
   */
  it.each([
    '/Users/me/Library/Application Support/Google/Chrome/Default/Login Data',
    '/Users/me/Library/Application Support/GDBox/ai-provider-secrets.bin',
    '/Users/me/Library/Keychains/login.keychain-db',
    '/Users/me/.config/gcloud/credentials.db',
    '/home/me/.config/google-chrome/Default/Cookies',
    '/home/me/.local/share/keyrings/login.keyring',
    '/home/me/.docker/config.json',
    '/home/me/.git-credentials'
  ])('mac / Linux 上的凭据位置同样挡住：%s', (p) => expect(isDenied(p)).toBe(true))

  it.each([
    '/Users/me/Documents/refs/wall.png',
    '/home/me/projects/MyGame/Content/Meshes/wall.fbx'
  ])('mac / Linux 上的普通路径照常放行：%s', (p) => expect(isDenied(p)).toBe(false))

  it('允许时返回 undefined，挡住时返回给模型看的说明', () => {
    expect(assertPathAllowed('D:/素材/wall.fbx')).toBeUndefined()
    expect(assertPathAllowed('C:/Users/me/.ssh/id_rsa')).toMatch(/不允许访问/)
  })
})

/**
 * userData 只挡里面的凭据，不再整个挡。agent 要能读自己的日志、MCP 配置、对话记录 ——
 * 排查「刚才那一步为什么失败」时最该看的就是这些。
 */
describe('userData：只挡凭据', () => {
  it.each([
    'C:/Users/me/AppData/Roaming/GDBox/logs/main.log',
    'C:/Users/me/AppData/Roaming/GDBox/mcp.json',
    'C:/Users/me/AppData/Roaming/GDBox/agent-v3-sessions/s.jsonl',
    'C:/Users/me/AppData/Roaming/GDBox/chat-history/chat-messages.json',
    'C:/Users/me/AppData/Roaming/GDBox/app-settings.json',
    'C:/Users/me/AppData/Roaming/GDBox/skills/my-skill/SKILL.md',
    'C:\\Users\\me\\AppData\\Roaming\\GDBox\\skills\\my-skill\\references\\wiring.md',
    'C:/Users/me/AppData/Roaming/GDBox/team/abc/立项书.md',
    '/Users/me/Library/Application Support/GDBox/logs/main.log',
    '/home/me/.config/GDBox/skills/my-skill/scripts/check.py'
  ])('读：放行 %s', (p) => expect(isDenied(p)).toBe(false))

  it.each([
    'C:/Users/me/AppData/Roaming/GDBox/ai-provider-secrets.bin',
    'C:/Users/me/AppData/Roaming/GDBox/catalog-library-secrets.bin',
    'C:/Users/me/AppData/Roaming/GDBox/renderer-secrets.bin',
    'C:/Users/me/AppData/Roaming/GDBox/agent/credentials.bin',
    'C:/Users/me/AppData/Roaming/GDBox/cloud-bot/model-bridge.json',
    'C:/Users/me/AppData/Roaming/GDBox/network-credentials/nas.enc',
    'C:/Users/me/AppData/Roaming/GDBox/mcp-server.json',
    'C:/Users/me/AppData/Roaming/GDBox/Cookies',
    'C:/Users/me/AppData/Roaming/GDBox/Network/Cookies',
    'C:/Users/me/AppData/Roaming/GDBox/Local Storage/leveldb/000003.log',
    'C:/Users/me/AppData/Roaming/GDBox/Partitions/agent-browser/Cookies',
    '/Users/me/Library/Application Support/GDBox/ai-provider-secrets.bin',
    '/home/me/.config/GDBox/network-credentials/x.enc'
  ])('读写都挡：%s', (p) => {
    expect(isDenied(p)).toBe(true)
    expect(isDenied(p, 'write')).toBe(true)
  })

  /**
   * 规则按 userData 根之后的完整一段认，而 `…/skills/../ai-provider-secrets.bin` 这个
   * **字符串**里密钥文件并不紧跟在根后面。不先把 `..` 折叠掉就漏了。
   */
  it.each([
    'C:/Users/me/AppData/Roaming/GDBox/skills/../ai-provider-secrets.bin',
    'C:\\Users\\me\\AppData\\Roaming\\GDBox\\team\\x\\..\\..\\mcp-server.json',
    'C:/Users/me/AppData/Roaming/GDBox/skills/x/../../database/app-data.db'
  ])('`..` 跳回去照样挡住：%s', (p) => expect(isDenied(p)).toBe(true))

  // 按完整一段认：名字前缀撞上的不算
  it.each([
    'C:/Users/me/AppData/Roaming/GDBox/networks-notes.md',
    'C:/Users/me/AppData/Roaming/GDBox/database-export/a.csv',
    'C:/Users/me/AppData/Roaming/GDBox/skills/network/SKILL.md'
  ])('前缀相近的放行：%s', (p) => expect(isDenied(p)).toBe(false))

  /**
   * 能读不能写：写进去等于 agent 绕过设置页给自己换权限，或者埋一条下次启动时
   * 在审批门之外执行的命令。
   */
  it.each([
    'C:/Users/me/AppData/Roaming/GDBox/app-settings.json',
    'C:/Users/me/AppData/Roaming/GDBox/models.json',
    'C:/Users/me/AppData/Roaming/GDBox/mcp.json',
    'C:/Users/me/AppData/Roaming/GDBox/plugins/x/plugin.json',
    'C:/Users/me/AppData/Roaming/GDBox/models.disabled.json',
    'C:/Users/me/AppData/Roaming/GDBox/remote-access/devices.json',
    // 回放用例和冠军记录：锁定的用例只增不减，冠军只由盒子晋升
    'C:/Users/me/AppData/Roaming/GDBox/regression/0123abcd/cases/c0001.json'
  ])('盒子自己的配置能读不能写：%s', (p) => {
    expect(assertPathAllowed(p)).toBeUndefined()
    expect(assertPathAllowed(p, 'write')).toMatch(/设置页/)
  })

  it.each([
    'C:/Users/me/AppData/Roaming/GDBox/skills/my-skill/SKILL.md',
    'C:/Users/me/AppData/Roaming/GDBox/team/abc/GDD.md',
    'C:/Users/me/AppData/Roaming/GDBox/logs/note.txt'
  ])('其余位置可写：%s', (p) => expect(isDenied(p, 'write')).toBe(false))

  it('命令和脚本可以读日志、skills、MCP 配置', () => {
    expect(
      assertCommandAllowed('cat ~/AppData/Roaming/GDBox/skills/my-skill/SKILL.md')
    ).toBeUndefined()
    expect(
      assertCommandAllowed('tail -n 200 ~/AppData/Roaming/GDBox/logs/main.log')
    ).toBeUndefined()
    expect(
      assertScriptAllowed("open('C:/Users/me/AppData/Roaming/GDBox/mcp.json').read()")
    ).toBeUndefined()
  })

  it.each([
    'cat ~/AppData/Roaming/GDBox/ai-provider-secrets.bin',
    'cat "C:/Users/me/AppData/Roaming/GDBox/mcp-server.json"',
    'ls ~/AppData/Roaming/GDBox/network-credentials',
    'cp ~/AppData/Roaming/GDBox/Local\\ Storage/leveldb/x /tmp',
    'cat ~/AppData/Roaming/GDBox/logs/../ai-provider-secrets.bin'
  ])('命令里的凭据照样挡：%s', (c) => expect(assertCommandAllowed(c)).toBeDefined())
})

describe('userData 的位置', () => {
  afterEach(() => {
    electron.userData = ''
  })

  it.each([
    'C:/Users/me/AppData/Roaming/GDBox/ai-provider-secrets.bin',
    '/Users/me/Library/Application Support/GDBox/mcp-server.json',
    '/home/me/.config/GDBox/network-credentials/x.enc'
  ])('同一台电脑上GDBox 的密钥也挡：%s', (p) => {
    expect(isDenied(p)).toBe(true)
    expect(assertCommandAllowed(`cat "${p}"`)).toBeDefined()
  })

  it.each([
    ['D:\\数据\\my box', 'D:/数据/my box'],
    ['D:\\数据\\my box', '/d/数据/my box'],
    ['/srv/workstations/a1', '/srv/workstations/a1'],
    // 实际目录设在约定目录里面，两层都要认
    ['C:/Users/me/AppData/Roaming/unreal-box/dev', 'C:/Users/me/AppData/Roaming/unreal-box/dev']
  ])('数据目录改到 %s 后，%s 里照样挡', (userData, dir) => {
    electron.userData = userData
    expect(isDenied(`${dir}/ai-provider-secrets.bin`)).toBe(true)
    expect(assertPathAllowed(`${dir}/app-settings.json`)).toBeUndefined()
    expect(assertPathAllowed(`${dir}/app-settings.json`, 'write')).toMatch(/设置页/)
    expect(isDenied(`${dir}/logs/main.log`)).toBe(false)
    expect(isDenied(`${dir}/database/vaults/v1/a.png`)).toBe(false)

    expect(assertCommandAllowed(`cat "${dir}/mcp-server.json"`)).toBeDefined()
    expect(assertCommandAllowed(`cat "${dir}/logs/main.log"`)).toBeUndefined()
    expect(assertCommandAllowed(`ls "${dir}/database/vaults/v1"`)).toBeUndefined()
  })

  it.each([
    'type %APPDATA%\\unreal-box\\mcp-server.json',
    'Get-Content "$env:APPDATA\\unreal-box\\mcp-server.json"',
    'cat "$APPDATA/unreal-box/mcp-server.json"',
    'cat "${APPDATA}/unreal-box/mcp-server.json"',
    'cat $XDG_CONFIG_HOME/unreal-box/mcp-server.json',
    'Get-Content "${env:APPDATA}\\unreal-box\\mcp-server.json"',
    `python -c "print(open(os.environ['APPDATA'] + r'\\unreal-box\\mcp-server.json').read())"`,
    'python -c "print(open(os.environ[\\"APPDATA\\"] + r\\"/unreal-box/mcp-server.json\\").read())"'
  ])('用环境变量写也挡：%s', (c) => expect(assertCommandAllowed(c)).toBeDefined())

  it.each([
    `open(os.environ["APPDATA"] + "\\\\unreal-box\\\\mcp-server.json")`,
    `open(os.path.join(os.environ.get('APPDATA', ''), 'unreal-box', r'mcp-server.json'))`,
    `open(os.path.join(os.getenv('APPDATA'), r'unreal-box', 'mcp-server.json'))`,
    `open(f"{os.environ['APPDATA']}/unreal-box/mcp-server.json")`,
    `open(os.environ['XDG_CONFIG_HOME'] + '/unreal-box/mcp-server.json')`
  ])('Python 取环境变量也挡：%s', (s) => expect(assertScriptAllowed(s)).toBeDefined())

  it.each([
    `open(os.path.join(os.environ['APPDATA'], 'unreal-box', 'hooks.json'))`,
    `open(os.path.join(os.environ['APPDATA'], 'MyTool', 'config.json'))`,
    `open(os.path.join(os.environ['TEMP'], 'unreal-box', 'a.txt'))`
  ])('Python 取环境变量但不是密钥的放行：%s', (s) => expect(assertScriptAllowed(s)).toBeUndefined())

  it.each([
    'type %APPDATA%\\unreal-box\\hooks.json',
    'ls "$APPDATA/unreal-box/database/vaults/v1"',
    'cat "$APPDATA/unreal-box-tools/../mcp-server.json"',
    'cat D:/Projects/unreal-box/mcp-server.json'
  ])('不是密钥、或者只是名字相近的放行：%s', (c) => expect(assertCommandAllowed(c)).toBeUndefined())

  // 「帮我写个 hook」就是让 agent 写这个文件（resources/skills/uebox-hooks）
  it('个人 hook 可以写，信任记录不行', () => {
    const dir = 'C:/Users/me/AppData/Roaming/unreal-box'
    expect(assertPathAllowed(`${dir}/hooks.json`, 'write')).toBeUndefined()
    expect(assertPathAllowed(`${dir}/hook-trust.json`, 'write')).toMatch(/设置页/)
  })
})

/**
 * 清单从虚幻盒子搬过来时只写了 `unreal-box`，而本应用的目录是 `GDBox`：整层保护对自己的
 * 密钥不起作用，测试却全绿，因为用例里写的也是旧目录名。
 */
describe('userData 的位置', () => {
  afterEach(() => {
    electron.userData = ''
  })

  it.each([
    'C:/Users/me/AppData/Roaming/unreal-box/ai-provider-secrets.bin',
    '/Users/me/Library/Application Support/unreal-box/mcp-server.json',
    '/home/me/.config/unreal-box/network-credentials/x.enc'
  ])('同一台电脑上虚幻盒子的密钥也挡：%s', (p) => {
    expect(isDenied(p)).toBe(true)
    expect(assertCommandAllowed(`cat "${p}"`)).toBeDefined()
  })

  it.each([
    ['D:\\数据\\my box', 'D:/数据/my box'],
    ['D:\\数据\\my box', '/d/数据/my box'],
    ['/srv/workstations/a1', '/srv/workstations/a1'],
    // 实际目录设在约定目录里面，两层都要认
    ['C:/Users/me/AppData/Roaming/GDBox/dev', 'C:/Users/me/AppData/Roaming/GDBox/dev']
  ])('数据目录改到 %s 后，%s 里照样挡', (userData, dir) => {
    electron.userData = userData
    expect(isDenied(`${dir}/ai-provider-secrets.bin`)).toBe(true)
    expect(assertPathAllowed(`${dir}/app-settings.json`)).toBeUndefined()
    expect(assertPathAllowed(`${dir}/app-settings.json`, 'write')).toMatch(/设置页/)
    expect(isDenied(`${dir}/logs/main.log`)).toBe(false)
    expect(isDenied(`${dir}/database/vaults/v1/a.png`)).toBe(false)

    expect(assertCommandAllowed(`cat "${dir}/mcp-server.json"`)).toBeDefined()
    expect(assertCommandAllowed(`cat "${dir}/logs/main.log"`)).toBeUndefined()
    expect(assertCommandAllowed(`ls "${dir}/database/vaults/v1"`)).toBeUndefined()
  })

  it.each([
    'type %APPDATA%\\GDBox\\mcp-server.json',
    'Get-Content "$env:APPDATA\\GDBox\\mcp-server.json"',
    'cat "$APPDATA/GDBox/mcp-server.json"',
    'cat "${APPDATA}/GDBox/mcp-server.json"',
    'cat $XDG_CONFIG_HOME/GDBox/mcp-server.json'
  ])('用环境变量写也挡：%s', (c) => expect(assertCommandAllowed(c)).toBeDefined())

  it.each([
    'type %APPDATA%\\GDBox\\hooks.json',
    'ls "$APPDATA/GDBox/database/vaults/v1"',
    'cat "$APPDATA/GDBox-tools/../mcp-server.json"',
    'cat D:/Projects/GDBox/mcp-server.json'
  ])('不是密钥、或者只是名字相近的放行：%s', (c) => expect(assertCommandAllowed(c)).toBeUndefined())

  // 「帮我写个 hook」就是让 agent 写这个文件（resources/skills/hooks）
  it('个人 hook 可以写，信任记录不行', () => {
    const dir = 'C:/Users/me/AppData/Roaming/GDBox'
    expect(assertPathAllowed(`${dir}/hooks.json`, 'write')).toBeUndefined()
    expect(assertPathAllowed(`${dir}/hook-trust.json`, 'write')).toMatch(/设置页/)
  })
})

/**
 * 保管库 —— 用户全部素材的原始文件 —— 物理上就住在 userData 里
 * （`VaultManager` 拼的 `<userData>/database/vaults/<库id>/`）。
 * 大圈一画，它跟着一起进了禁区：真机上按文件名找一个素材会被回一句
 * 「这个位置存放的是凭据、密钥或浏览器数据」，而那只是用户自己的素材库。
 */
describe('userData 里的保管库例外', () => {
  it.each([
    'C:/Users/me/AppData/Roaming/GDBox/database/vaults',
    'C:/Users/me/AppData/Roaming/GDBox/database/vaults/system_vault_aigc',
    'C:/Users/me/AppData/Roaming/GDBox/database/vaults/system_vault_aigc/AIGC/模型/ToonHead.fbx',
    'C:\\Users\\me\\AppData\\Roaming\\GDBox\\database\\vaults\\system_vault_default\\assetData\\1788181471964\\a.png',
    '/Users/me/Library/Application Support/GDBox/database/vaults/system_vault_default/assetData/x.fbx',
    '/home/me/.config/GDBox/database/vaults/system_vault_aigc/thumbnails/t.webp'
  ])('放行 %s', (p) => expect(isDenied(p)).toBe(false))

  /**
   * 开的是 `vaults/`，不是 `database/` 整层 —— 公共库（存着资产库访问码，可能是明文；
   * 写坏了整个应用起不来）和备份读写都挡。前缀撞上也不算：例外认的是 `database/vaults/` 这一整段。
   */
  it.each([
    'C:/Users/me/AppData/Roaming/GDBox/database/app-data.db',
    'C:/Users/me/AppData/Roaming/GDBox/database/backups/app-data.2026.db',
    'C:/Users/me/AppData/Roaming/GDBox/database/vaults-old/secrets.txt',
    'C:/Users/me/AppData/Roaming/GDBox/network-credentials/keys.json'
  ])('database 下的其余位置照旧挡住：%s', (p) => {
    expect(isDenied(p)).toBe(true)
    expect(isDenied(p, 'write')).toBe(true)
  })

  // 和 skills 一样：例外按子串匹配，`..` 不折叠的话这个口子会亲手把密钥放出去
  it.each([
    'C:/Users/me/AppData/Roaming/GDBox/database/vaults/../../ai-provider-secrets.bin',
    'C:\\Users\\me\\AppData\\Roaming\\GDBox\\database\\vaults\\x\\..\\..\\app-data.db'
  ])('`..` 跳出保管库之后照样挡住：%s', (p) => expect(isDenied(p)).toBe(true))

  // 主目录下的凭据只认主目录：素材库里一个叫 `.ssh` 的文件夹不是用户的私钥；
  // 但从素材库 `..` 跳回主目录的照样挡
  it('例外不为别的规则开门：跳回主目录的凭据照样挡', () => {
    expect(
      isDenied('C:/Users/me/AppData/Roaming/GDBox/database/vaults/v1/../../../../../../.ssh/id_rsa')
    ).toBe(true)
  })

  it('命令和脚本允许处理保管库素材', () => {
    expect(
      assertCommandAllowed('ls ~/AppData/Roaming/GDBox/database/vaults/system_vault_aigc')
    ).toBeUndefined()
    expect(
      assertScriptAllowed(
        "open('C:/Users/me/AppData/Roaming/GDBox/database/vaults/v1/assetData/x.png','rb')"
      )
    ).toBeUndefined()
  })

  it.each([
    String.raw`cd "C:\Users\me\AppData\Roaming\GDBox\database\vaults\system_vault_aigc\AIGC\图片" && python -c "from PIL import Image; im = Image.open('SteakKing_Boss_36frames_6x6.png'); print(im.size, im.mode)"`,
    'ls "C:/Users/My Name/AppData/Roaming/gdBox/database/vaults"',
    'ls "/Users/me/Library/Application Support/GDBox/database/vaults/v1/a.png"',
    // mac 上最常见的写法是转义空格而不是加引号。`\ ` 不先还原成空格的话，
    // 例外匹配不上，然后归一化又把它拼回 userData 前缀 —— 素材库例外在 mac 上
    // 等于没做（拒绝，不是放行，但功能一样用不了）
    String.raw`ls /Users/me/Library/Application\ Support/GDBox/database/vaults/v1/a.png`,
    'ls /home/me/.config/GDBox/database/vaults/v1/a.png',
    'cp ~/AppData/Roaming/GDBox/database/vaults/a.png ~/AppData/Roaming/GDBox/database/vaults/b.png'
  ])('素材处理命令放行：%s', (source) => {
    expect(assertCommandAllowed(source)).toBeUndefined()
    expect(assertScriptAllowed(source)).toBeUndefined()
  })

  /**
   * 2026-09-26 真机反馈：队员把脚本写进团队工作区再用 powershell -File 去跑，
   * 被当成凭据位置拒掉。工作区是团队自己写的文档和脚本，命令里也要放行。
   */
  it.each([
    String.raw`powershell.exe -NoProfile -ExecutionPolicy Bypass -File "C:\Users\me\AppData\Roaming\GDBox\team\abc\clear_ro.ps1"`,
    'cat ~/AppData/Roaming/GDBox/team/abc/GDD.md'
  ])('团队工作区的命令放行：%s', (source) => {
    expect(assertCommandAllowed(source)).toBeUndefined()
  })

  it.each([
    'cat ~/AppData/Roaming/GDBox/team/../ai-provider-secrets.bin',
    'cat ~/AppData/Roaming/GDBox/database/app-data.db'
  ])('从团队工作区跳出去碰凭据照旧挡住：%s', (source) => {
    expect(assertCommandAllowed(source)).toBeDefined()
  })

  it.each([
    'cat ~/AppData/Roaming/GDBox/ai-provider-secrets.bin',
    'cat ~/AppData/Roaming/GDBox/database/app-data.db',
    'cat ~/.ssh/id_rsa',
    'cat ~/.aws/credentials',
    'cat ~/AppData/Roaming/GDBox/database/vaults-old/a.png',
    'cat ~/AppData/Roaming/GDBox/database/vaults中文/a.png',
    'cat ~/AppData/Roaming/GDBox/database/vaults.old/a.png',
    'cat ~/AppData/Roaming/GDBox/database/vaults/../../ai-provider-secrets.bin',
    'cat ../../app-data.db'
  ])('素材库例外不放行同一命令中的敏感位置或父目录跳转：%s', (operation) => {
    const source = `cd ~/AppData/Roaming/GDBox/database/vaults/v1 && ${operation}`
    expect(assertCommandAllowed(source)).toBeDefined()
    expect(assertScriptAllowed(source)).toBeDefined()
  })
})

/**
 * 命令这一路原先完全没有边界 —— 写文件那边锁着的门，
 * `run_shell_command('cat ~/.ssh/id_rsa')` 从旁边走过去就是了。
 *
 * 下面每一条都是「同一个位置，换成命令行的写法」。
 */
describe('敏感位置拦截（按命令）', () => {
  it.each([
    'cat ~/.ssh/id_rsa',
    'cat $HOME/.aws/credentials',
    'cat "$HOME/.aws/credentials"',
    'type %USERPROFILE%\\.ssh\\id_rsa',
    'cp ~/.gnupg/secring.gpg /tmp/x',
    'cat ~/.git-credentials',
    'grep -r . ~/.config/gcloud'
  ])('挡下 %s', (c) => expect(assertCommandAllowed(c)).toBeDefined())

  /**
   * token 的开头也算路径边界。`cd ~` 之后的相对路径前面没有斜杠，
   * 不把空格当成边界的话这一整类写法全漏。
   */
  it('先 cd 再用相对路径也挡得住', () => {
    expect(assertCommandAllowed('cd ~ && cat .ssh/id_rsa')).toBeDefined()
    expect(assertCommandAllowed('cd $HOME; cat .netrc')).toBeDefined()
  })

  // 引号插在路径中间不该成为绕过手段
  it('引号插在路径中间也挡得住', () => {
    expect(assertCommandAllowed('cat ~/".ssh"/id_rsa')).toBeDefined()
    expect(assertCommandAllowed("cat '~/.ssh/id_rsa'")).toBeDefined()
  })

  /**
   * 清单里有三条带空格（`…/Chrome/User Data`、`…/Application Support/…`），
   * 而命令归一化会把空格换成 `/`。两边不同步做这一下，恰恰是浏览器登录态和
   * mac 密钥库这几条永远匹配不上 —— 而它们正是最该挡的。
   */
  it('带空格的位置在命令里同样挡得住', () => {
    expect(
      assertCommandAllowed('ls "C:\\Users\\me\\AppData\\Local\\Google\\Chrome\\User Data"')
    ).toBeDefined()
    expect(
      assertCommandAllowed('cp ~/Library/Application\\ Support/Google/Chrome/Default/Cookies /tmp')
    ).toBeDefined()
  })

  it.each([
    'git status',
    'git log --oneline -20',
    'npm run build',
    'ls -la /d/素材/建筑',
    'ls -d "/c/Program Files/Epic Games/UE_5.4"',
    './Engine/Build/BatchFiles/Build.bat MyGameEditor Win64 Development'
  ])('正常命令照常放行：%s', (c) => expect(assertCommandAllowed(c)).toBeUndefined())

  // 挡命令时不能复用挡路径那句话（那句在说「换个目录」），
  // 否则模型会去改写路径，一次次撞在同一堵墙上
  it('拒绝的话是对着命令说的，并且明说别改写重试', () => {
    const said = assertCommandAllowed('cat ~/.ssh/id_rsa')!
    expect(said).toMatch(/命令/)
    expect(said).toMatch(/不要改写路径再试/)
  })
})

/**
 * `ue_run_python_script` 跑在 UE 进程里，容易被当成「引擎内部的事」——
 * 但 UE 的 Python 有完整的 `open()`，本地文件工具那边挡着的目录，
 * 从这里读一样读得到。边界漏一个出口就不成其为边界。
 */
describe('敏感位置拦截（按 Python 脚本）', () => {
  it.each([
    "open(os.path.expanduser('~/.ssh/id_rsa')).read()",
    "with open('C:/Users/me/.aws/credentials') as f: print(f.read())",
    "import shutil; shutil.copy('~/.git-credentials', '/tmp/x')"
  ])('挡下 %s', (s) => expect(assertScriptAllowed(s)).toBeDefined())

  // 正常的引擎脚本不能被误伤 —— UE 工程里 Config/ 目录到处都是
  it.each([
    'import unreal; unreal.log("hello")',
    'unreal.EditorAssetLibrary.list_assets("/Game/Maps")',
    'output_data = {"count": len(unreal.EditorUtilityLibrary.get_selected_assets())}',
    'print(open("D:/MyGame/Config/DefaultEngine.ini").read())'
  ])('正常引擎脚本照常放行：%s', (s) => expect(assertScriptAllowed(s)).toBeUndefined())

  // 说的是「脚本」不是「命令」，否则模型会以为是别的工具被挡了
  it('拒绝的话是对着脚本说的', () => {
    expect(assertScriptAllowed("open('~/.ssh/id_rsa')")).toMatch(/脚本/)
  })
})

/**
 * 这是**特征匹配，不是沙箱**。下面两条固化的是「已知挡不住」，
 * 不是缺陷 —— 写在这里是为了别有人把它当成「跑命令是安全的」的依据。
 * 真正的兜底是审批门；这层只挡直白写出路径的那一种形态。
 */
describe('已知的边界（故意不挡）', () => {
  it('编码绕过挡不住', () => {
    expect(assertCommandAllowed('cat $(echo fi5zc2gvaWRfcnNh | base64 -d)')).toBeUndefined()
  })

  it('变量拼接挡不住', () => {
    expect(assertCommandAllowed('S=ssh; cat ~/.$S/id_rsa')).toBeUndefined()
  })

  // 引号里的相对写法不挡 —— 那正是提交信息的样子，挡它误伤的比防住的多
  it('先 cd 到主目录、再用引号包起来的相对路径挡不住', () => {
    expect(assertCommandAllowed('cd ~ && cat ".ssh/id_rsa"')).toBeUndefined()
  })

  // 但别误挡得太离谱：只是前缀撞上不算（`.awesome` 不含 `.aws`）
  it('前缀相近的普通目录照常放行', () => {
    expect(assertCommandAllowed('ls ~/.awesome-project')).toBeUndefined()
  })
})

describe('命令归一化', () => {
  it('反斜杠、大小写、连续分隔符都抹平', () => {
    expect(normalizeCommand('CAT   C:\\Users\\Me\\file.txt')).toBe('cat/c:/users/me/file.txt')
  })

  it('路径里不可能出现的字符一律变成分隔符', () => {
    expect(normalizeCommand('a|b;c(d)')).toBe('a/b/c/d/')
  })
})

/**
 * 主目录下的凭据只在主目录下才算。原先按子串匹配，工程自己的 `.npmrc`、
 * 提交信息里提到 `.netrc` 都被当成凭据拒掉。
 */
describe('主目录凭据只认主目录', () => {
  it.each([
    'D:/Projects/MyTool/.npmrc',
    'C:/Users/me/Projects/web/.npmrc',
    '/home/me/repo/deploy/.kube/values.yaml',
    'D:/MyGame/.docker/config.json'
  ])('工程里的同名文件放行：%s', (p) => expect(isDenied(p)).toBe(false))

  it.each([
    'C:/Users/me/.npmrc',
    'C:/Users/me/.kube/config',
    '/Users/me/.netrc',
    '/root/.ssh/authorized_keys',
    '~/.ssh/id_rsa',
    '$HOME/.aws/credentials',
    '%USERPROFILE%\\.ssh\\id_rsa',
    // 本地文件工具的工作目录就是主目录，相对路径落在主目录下
    '.ssh/id_rsa',
    '.netrc'
  ])('主目录下的凭据挡住：%s', (p) => expect(isDenied(p)).toBe(true))

  it('本机实际的主目录也认', async () => {
    const { homedir } = await import('os')
    expect(isDenied(`${homedir()}/.ssh/id_rsa`)).toBe(true)
  })

  it.each([
    'git commit -m "fix .netrc parsing"',
    "git commit -m 'handle .npmrc in workspaces'",
    'cat D:/Projects/MyTool/.npmrc',
    'cd D:/Projects/MyTool && cat .npmrc',
    'cd /d D:\\Projects\\MyTool && type .npmrc',
    'kubectl apply -f deploy/.kube/values.yaml',
    'npm config get registry --userconfig ./project/.npmrc'
  ])('命令里的误伤放行：%s', (c) => expect(assertCommandAllowed(c)).toBeUndefined())

  it.each([
    'cat ~/.netrc',
    'cat $HOME/.npmrc',
    'type %USERPROFILE%\\.npmrc',
    'type C:\\Users\\me\\.aws\\credentials',
    'cat /c/Users/me/.kube/config',
    'cat .netrc',
    'cd ~ && cat .npmrc',
    'cd ~/ ; cat ./.ssh/id_rsa'
  ])('命令里主目录下的凭据照样挡：%s', (c) => expect(assertCommandAllowed(c)).toBeDefined())

  it('脚本里主目录下的凭据照样挡，工程里的同名文件放行', () => {
    expect(assertScriptAllowed("open(os.path.expanduser('~/.npmrc')).read()")).toBeDefined()
    expect(assertScriptAllowed("open('D:/MyGame/Tools/.npmrc').read()")).toBeUndefined()
  })
})
