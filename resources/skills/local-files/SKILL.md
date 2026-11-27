---
name: local-files
description: Work with files and programs on the user's own computer — list a directory, find files by glob, search contents, read text or images, write and edit files (GDScript, .tscn, .tres, project.godot included), run shell commands where a shell exists, and connect a third-party MCP server the user has installed. Use when the user names a path on disk, wants scripts, scenes or config files in their Godot project changed, asks to bring files from disk into the project ("把这个文件夹里的图放进工程"), or says they installed an MCP server and wants it connected. Do not use for searching the box's own asset library, for generating art or audio, or for verifying game behaviour (that is godot-verify-changes).
---

# 用户电脑上的文件

Godot 工程就是一个装着文本文件和媒体文件的文件夹。脚本（`.gd`）、场景（`.tscn`）、
资源（`.tres`）和 `project.godot` 都是纯文本，所以读写 Godot 工程靠的就是这些工具——
没有另外一层"引擎 API"要经过。

读：`list_local_dir`、`find_local_files`、`grep_local_files`、`read_local_file`。
写：`write_local_file`、`edit_local_file`。运行：`run_shell_command`（仅在存在 shell 的机器上）。

## `list_local_dir` —— 对文件夹动手之前，先看里面有什么

```
list_local_dir(path: "D:/素材/角色")
list_local_dir(path: "D:/素材/角色", pattern: ".png")
```

目录排在前面并标记为 `[目录]`；文件显示大小。

用户说"把这个文件夹里的图放进工程"时，先列出它的内容。不要从
文件夹名称推断内容，也不要猜文件路径——猜出来的路径只会失败。

上限 200 条。超过时表头会说明——要告诉用户，不要
悄悄只处理前 200 个。先用 `pattern` 缩小范围，再考虑做汇总。

## `read_local_file` —— 文本和图片

```
read_local_file(path: "D:/Games/MyGame/project.godot")
read_local_file(path: "D:/Games/MyGame/scenes/player.tscn", offset: 40, limit: 30)
read_local_file(path: "C:/Users/me/Desktop/reference.png")
```

**图片会以你真正能看到的图像形式返回。** 用户说"参考这张图"并给出
路径时，先读它并描述你看到的内容，再提方案——不要让他们描述
自己的参考图。

长文件会被截断，并附一条说明告诉你从哪个 offset 继续。读你需要的部分，
不要把一整个大日志拉进对话里。

Godot 的二进制格式（`.scn`、`.res`、`.glb`）不能当文本读。要改的场景是 `.scn` 时，
告诉用户；不要试图去改二进制字节。

## 禁区

凭据和浏览器数据所在位置会被拒绝：盒子自己的密钥存储、`.ssh`、`.aws`、
`.gnupg`、Chrome 和 Firefox 的配置目录。如果任务似乎需要这些地方的东西，请用户
自己去看再告诉你——不要换一种路径写法去绕过。

磁盘上其余的东西都可以读。用户说出路径就是授权；但文件在他们的
Godot 工程之外时，打开前仍要说明是哪个文件。

## `find_local_files` —— 跨目录定位文件

```
find_local_files(path: "D:/素材", pattern: "**/*.png")
find_local_files(path: "D:/Games/MyGame", pattern: "**/*.tscn")
```

文件可能在任意深度时，用它，不要用 `list_local_dir` 一层层往下走。
pattern 是 glob，相对于 `path`；跨目录的 pattern 需要以 `**/` 开头。

默认跳过 `.godot`、`.import`、`build`、`export`、`exports`、`.git` 和 `node_modules`。
`.godot/` 是编辑器的导入缓存——每张贴图、每个模型都在里面又存了一份，没有一样是用户会去编辑的。
如果用户确实要从导出目录里拿东西，直接按路径读取。

## `grep_local_files` —— 在文件内部搜索

```
grep_local_files(path: "D:/Games/MyGame", pattern: "move_and_slide", glob: "**/*.gd")
grep_local_files(path: "D:/Games/MyGame", pattern: "res://art/hero.png", glob: "**/*.{tscn,tres}")
```

第二种写法用来回答"谁在用这个文件"：场景和资源之间靠 `res://` 路径（以及 `uid://`）
互相引用，所以文本搜索能找出每一个使用方。在工程里重命名、移动或删除任何东西之前，先这样查一遍。

先用 `glob` 缩小范围，再扩大搜索。二进制文件会被跳过。无效的正则会连同解析器的原始错误一起报告——
修正 pattern，不要换种写法重复同一个错误。

两个工具都限制了结果数量，达到上限时会在表头说明。要转告用户："找到前
200 个"和"找到 200 个"是不同的答案。

## 写入与编辑

`write_local_file` 创建文件或**整体替换**一个文件。`edit_local_file` 替换精确的
片段，一次调用可以做多处互不重叠的修改。

文件已存在、只需要改其中一部分时，一律用 `edit_local_file`。
`write_local_file` 会丢弃你没有包含的所有内容——包括你从没读过的部分。

关于编辑：

- `oldText` 必须与文件**逐字符一致**，包括缩进和换行。
  GDScript 默认用 Tab 缩进——从读到的内容里复制，不要自己重打。
- 每个 `oldText` 都是对**原始**文件匹配的，不是对同一次调用里你前面编辑之后的结果。
  不要写重叠或嵌套的编辑。
- 每个 `oldText` 只要长到足够唯一即可。
- 先读文件。凭对"通常长什么样"的印象去编辑，
  就会得到精确匹配失败，白白浪费一轮。

工程文件的 Godot 专属规则：

- **绝不往 `.godot/` 下写东西。** 它由编辑器重新生成；在那里改的东西会丢，或者弄坏导入缓存。
- **`uid://` 的值原样保留。** 给一个不知道 uid 的文件加 `[ext_resource]` 时，只写 `path=`，
  不写 `uid=`——Godot 会按路径解析。绝不编造 uid。
- 用户在编辑器里开着某个 `.tscn` 时，改它之前先调用 `editor_save_all`，让用户没保存的工作先落盘。
  写完之后，打开着的编辑器会从磁盘重新加载这个场景。

在默认审批设置下，两个写入工具都不会请求确认：每次写入都会做快照，
并逐行显示在本轮的改动里。用户要的就是这个文件时，直接写——不要先停下来问。
事后要明确说出改了哪个文件、改了什么，然后验证（见 `godot-verify-changes` 技能）。

## 把磁盘上的文件放进工程

在 Godot 里，"导入"一个文件就是把它放进工程文件夹。编辑器（或下一次
`godot_check` / `godot_run`）会发现它并自动导入，不需要别的操作。

- 用 `run_shell_command`（`cp`）复制，放进工程里这类文件已经在用的文件夹（先看一眼；`res://art/`、`res://audio/` 之类）。
  `write_local_file` 只能写文本——复制不了 PNG 或 WAV。
- **从另一个 Godot 工程复制？附属文件也要一起复制。** `hero.png` 旁边有
  `hero.png.import`（导入设置 + uid）；脚本和着色器旁边可能有 `.uid` 文件。
  把它们一起复制，否则按 uid 引用这个文件的场景会坏掉，导入设置
  （像素风过滤、循环标记）也会丢。绝不要从另一个工程的 `.godot/` 里复制任何东西。
- 移动或重命名工程里已有的文件，会弄坏所有指向它 `res://` 路径的场景。先 grep 出使用方
  （见上文），并优先请用户在 Godot 的文件系统面板里移动它，面板会替他们改好引用。

## 运行命令

`run_shell_command` 运行 bash。**只有机器上确实有 shell 时才存在**（通常是 Git
for Windows）——如果没看到这个工具，说明这台机器没有 shell，
办法是改用文件工具，或请用户自己运行命令。

有专用工具适用时优先用它们：`list_local_dir`、`find_local_files`、
`grep_local_files`、`read_local_file`。它们更快、输出更整洁，
而且在每台机器上都能用。

不要从 shell 启动 Godot 来测试游戏。`godot_check`、`godot_run` 和
`godot_screenshot` 已经知道 Godot 在哪，会在屏幕外运行它，并把多次运行排成串行，
避免两次导入同时踩同一个 `.godot/` 缓存。

## `connect_mcp_server` —— 把用户安装的东西接入盒子

MCP 服务器是这台机器上的另一个程序（或其上的一个服务），对外提供它自己的工具。
`connect_mcp_server` 先和它握手，只有成功了才会把它写进盒子的
配置。有两种形式，按用户那个服务器的文档选择：

```
connect_mcp_server(id: "filesystem", command: "npx",
                   args: ["-y", "@modelcontextprotocol/server-filesystem", "D:/assets"])
connect_mcp_server(id: "something", url: "9876")
```

大多数服务器是第一种形式——本地进程，由命令启动。`url` 用于少数
以 HTTP 服务形式运行的服务器；只给端口就够了，它会先试 `/mcp`，再试根路径。

有三点要做对：

- **向用户要启动命令，不要自己编。** "我装了 xxx MCP"不足以让你去猜。
  服务器的 README 里有确切的那一行；编出来的命令会以 `ENOENT` 失败，
  用户会理解成"这个服务器坏了"。
- **端口有响应，不代表那是 MCP 端点。** 很多工具的端口属于它们自己的
  插件通道，不是说 MCP 的服务器。
- **它的工具在下一条消息里才会出现，不是本轮。** 工具列表每条
  消息只组装一次。告诉用户已连接，让他们发下一条消息。

Blender 不在这里处理——设置 → MCP 里一键安装，
脚本和环境变量都包含在内。把用户指向那个按钮即可。

## 刻意缺失的东西

没有专用的删除工具，你也绝不能主动删除、重命名或移动用户的文件。
用户明确要求时，通过 `run_shell_command` 来做，它会请求用户审批。
先点明具体路径，并对任何不明显属于用户可以丢弃的东西（整个文件夹、
他们所指文件夹之外的文件）再做确认。在 Godot 工程里，删除一个仍被场景引用的文件会弄坏那个场景——
删除之前先 grep 出使用方。
