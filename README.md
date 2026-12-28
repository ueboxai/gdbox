<p align="center">
  <img src="build/icon.png" width="96" alt="GODOT BOX">
</p>

<h1 align="center">GODOT BOX</h1>

<p align="center">
  <b>做 Godot 游戏，从代码、美术、音频到测试，都在 GDBox </b>
</p>

<p align="center">
  <a href="LICENSE"><img alt="License" src="https://img.shields.io/badge/license-Apache--2.0-blue"></a>
  <img alt="Godot" src="https://img.shields.io/badge/Godot-4.x-478cbf">
  <img alt="Platform" src="https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%2F%20Linux%20from%20source-6b7280">
  <img alt="Built with" src="https://img.shields.io/badge/Electron%20%2B%20Vue%203%20%2B%20TypeScript-42b883">
</p>

<p align="center">
  <a href="https://github.com/ueboxai/gdbox/releases">下载</a> ·
  <a href="CHANGELOG.md">更新日志</a> ·
  <a href="README.en.md">English</a>
</p>

---

## 功能

- 生成精灵动画、瓦片集（带碰撞）、音效、循环背景音乐、配音、图片和 3D 模型，直接写进工程的 `res://assets/gen/`
- 每个工程一套风格包（画风、像素尺寸、调色板、参考图），生成精灵和瓦片时自动套用，角色和场景不会一张一个画风
- `godot_check` 无头导入并运行工程，报脚本和引擎错误；`godot_run` 模拟输入并记录数值；`godot_screenshot` 截一帧给 AI 看。不开编辑器也能用
- 装上 GDBox Link 编辑器插件后，AI 能读到你选中的节点和打开的场景，能在编辑器里运行游戏；AI 改了你开着的场景，编辑器会重新加载
- `/goal <目标>`：做完后另一个模型复核，没达成就接着改
- 工具报错后 AI 又改对了，这个做法会记成本工程的经验，再出现相似报错时提示给 AI
- 支持 80 多家模型服务商，包括 Claude、GPT、DeepSeek，对话也可以用 Ollama、LM Studio 本地模型
- 提供 MCP 服务和命令行，Codex、Claude Code、Cursor 和脚本也能调用 GDBox 的工具
- 项目库、资产库、3D 查看器、知识库

## 快速开始

1. 从 [Releases](https://github.com/ueboxai/gdbox/releases) 下载 `gdbox-<版本号>-setup.exe` 安装（Windows；Source code 是源码，不是安装包）
2. **设置 → 模型 → 添加服务商**，填 API 密钥；**默认模型 → 主模型** 选它（模型需支持工具调用）
3. **设置 → 项目** 确认找到了 Godot 4（没找到就点「指定…」选 Godot 可执行文件）
4. **项目库 → 导入项目**，选含 `project.godot` 的文件夹，双击打开（自动装上 GDBox Link 插件）
5. **侧边栏 → AI 对话**，试试「给主角生成一套 8 帧跑步动画，接到 Player 上」

## 隐私

- 无账号，无官方服务器；密钥加密存本机，请求直连你配的服务商
- 默认只检查更新；未配置更新源的自行构建不发任何请求
- 用本机模型时 AI 请求不出本机

## 平台

Windows 为主力平台；macOS / Linux 可从源码构建。Godot 4.x。
编辑器插件源码：[`resources/godot/addons/gdbox_link`](resources/godot/addons/gdbox_link)。

## 开发

```bash
pnpm install
pnpm dev
pnpm verify:changed   # 提交前，只查改动（约 30 秒）
pnpm verify           # 完整门禁，push / PR 后由 CI 跑
```

- 用 AI 编码助手开发：先读 [AGENTS.md](AGENTS.md)
- 贡献：[CONTRIBUTING.zh-CN.md](CONTRIBUTING.zh-CN.md) · [测试](docs/contributing/testing.md)
- 打包与发版：[packaging.zh-CN.md](docs/contributing/packaging.zh-CN.md)
- 其他文档：[`docs/`](docs/) · [UI 设计标准](docs/UI-Design-Standards.md) · [SECURITY](SECURITY.md) · [第三方声明](THIRD-PARTY-NOTICES.md)

## 许可

[Apache-2.0](LICENSE)

Godot 是 Godot Foundation 的商标，本项目与 Godot Foundation 无隶属关系。
