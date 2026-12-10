---
name: knowledge-base-and-projects
description: Read and add sources to the user's knowledge base, list the Godot projects registered in 我的项目, tidy that project list into collections and pins, publish a project as a web playtest link, bring assets from the box's library into a Godot project, and check or manage the box itself (its assistant's past conversations, stuck imports, skills, third-party MCP servers, backups). Use when the user wants researched material saved to a knowledge base, wants to recall material from the bound knowledge base, wants their projects grouped, sorted or pinned on the home screen ("按 Godot 版本把工程分个组"), wants a link friends can open to play the game or to manage the ones already published ("发布试玩", "发个链接给朋友玩", "我还能发几个试玩", "把那个试玩停了"), wants assets from their library put into a Godot project, or asks about the box itself ("盒子里刚才那个对话", "导入卡住了", "关掉这个技能"). Do not use for a standalone note: notes are an internal knowledge-base source type and have no separate user-facing entrance.
---

# 知识库与项目

这里没有任何操作需要 Godot 编辑器在运行。项目就是磁盘上的文件夹；盒子维护一份项目列表
（我的项目），旁边还有一个资产库。

## 知识库

文本来源是知识库内部的实现细节。保存调研内容应该放进知识库，不是放进笔记——
`create_note` 写的是资产或文件夹的"详细备注"，那是另一回事，入口也不同（资产库的详情面板）。

笔记是另一半，和知识库是分开的：

- `search_notes` —— 搜索或列出用户的笔记。
- `get_note` —— 完整读取一条。

用户提到自己写下的东西（"我之前记过"）时，用这两个，而不是用于他们收集的调研内容。
去知识库里搜会搜不到，读起来就像"你从没写过这个"，这比去对的地方找要糟。

存在已绑定对话的知识库时，知识库工具使用当前绑定的那个：

- `search_notebook_sources` 搜索其已有的来源。
- `add_notebook_source` 添加网页或文本来源。没有绑定知识库时，它会
  新建一个，让结果仍然有一个用户看得到的归宿。

在盒子之外（通过 MCP 连接的客户端）没有绑定的知识库。此时
`search_notebook_sources` 会搜索所有知识库，除非用 `notebook` 传入标题；
`add_notebook_source` 保存到标题与 `notebookTitle` 匹配的知识库，
没有匹配时才新建——用户说过资料放哪里，就一定要传它。

在盒子内部，如果用户指定了一个已有的知识库，但对话没有绑定它，
告诉他们先输入 `/wiki` 并选择该目标再保存。不要新建同名的重复项。
绝不要退而求其次改存成笔记、本地文件或聊天记录。

对网页来源，把 URL 交给 `add_notebook_source`，让工具自己抓取页面。对你写的
报告，给它清晰的标题和 Markdown 内容。工具成功之后才能说资料已保存，
并说出工具返回的知识库名称，让用户确切知道去哪里核对。

## 项目

两个工具，按动的东西分开：

**`project_list`**（只读，从不询问）—— 我的项目里登记的每个 Godot 项目：
`projectKey`、名称、Godot 版本、文件夹、文件夹是否还在磁盘上、此刻是否有编辑器连着，
以及所有集合。传 `keyword` 可以按名称或路径缩小范围。

**`project_organize`**（整理列表，不动任何工程文件）—— `group_projects`、
`ungroup_projects`、`pin_projects`、`update_collection`、`delete_collection`。

没有创建项目或在编辑器里打开项目的工具。用户要新项目时，一个文件夹加一个 `project.godot`
就是一个项目——但写之前先问，并告诉用户从 Godot 里打开它（或在盒子里把它加进我的项目），
这样它才会出现在首页。

### 整理项目列表

"按 Godot 版本帮我把项目分个组"用 `project_organize`，每组一次调用：

```
project_list()                      → 每个项目的 godotVersion，以及所有集合
project_organize(action: "group_projects", collection: "Godot 4.3", projects: [...])
```

先读 `project_list`。它会报告有哪些集合（空的也算）以及每个集合里有哪些项目，
这样不会重新整理已经分好组的项目，也不会新建一个与现有名称重复的集合。

`group_projects` 在集合还不存在时会创建它，并在同一次调用里填入项目。

**一个项目可以同时在多个集合里。** 把它加进 B 不会把它从 A 里移出——用户可以
按版本和按用途并排分组。要把它从某个集合里拿出来，用 `ungroup_projects` 并指定那个集合；
不指定集合时，它会离开所有集合。

`delete_collection` 只解散分组。所有项目仍留在列表里。删除项目不是这个工具能做的。

集合的颜色、图标和描述没有开放，因为没有任何界面渲染它们。用户要求带颜色的集合时，
如实说做不到，不要假装做了。

文件夹已不在磁盘上的项目，`project_list` 会如实标出；照实告诉用户，不要当成正常项目汇报。

### 发布试玩

"发个链接给朋友玩""把 Jumper 发布试玩"用 `publish_playtest`：导出单线程网页版，在浏览器里确认游戏能启动，
再上传，回一条谁都能打开的链接。同一个项目再发一次是换掉链接背后的游戏，链接不变。

- 链接是公开的，只在用户要发布或分享时调用；每次发布都要用户当场批准。
- 不知道是哪个项目时先 `project_list`，把项目文件夹传给 `project_path`。
- 改过脚本或场景先跑 `godot_check`，别把报错的版本发出去。
- 失败时照工具的原话告诉用户原因（没连 Box Plan、超过大小上限、C# 项目等），不要换别的办法硬发。
- 「我发了哪些」「还能发几个」「链接是什么」用 `playtest_status`（只读）：每个试玩的链接、状态、版本、
  对应的本机项目，以及额度和套餐到期日。被停的试玩会写明哪天删除。
- 下架、删除、换链接、回滚用 `manage_playtest`，`game_id`、`version_id` 先从 `playtest_status` 拿：
  - `unpublish` 下架：链接打不开，版本留着，仍占名额；`republish` 原链接重新上架；
  - `delete` 删掉全部版本、链接失效、腾出名额；
  - `new_link` 换一条新链接，旧链接马上失效，用来收回发得太广的链接；
  - `rollback` 把旧版本设成线上版本，链接不变。
  只在用户要求时调用，每次都要用户当场批准。额度满了想发新的，先问用户删哪个，别自己挑；
  下架不腾名额，要腾名额只能删除。
- 更新版本：同一个项目再 `publish_playtest` 就是发新版本，链接不变，玩家下次打开就是新版。
  用户说了这次改了什么就填进 `note`；版本号取项目设置里的 `application/config/version`，
  用户要「标成 1.2 版」时先改这个设置再发布。
- 手机：发布的网页版自带手机适配（手机纹理格式、按游戏的键盘绑定生成的触屏按键、横屏提示）。
  用户不要触屏按键时 `touch_controls: false`。

### 把资产库的资产放进项目

"把我素材库里那两把椅子放进工程"是复制，不是调用导入：

```
search_assets(query: "chair")       → 每条结果的 real_path
project_list(keyword: "MyGame")     → 项目的文件夹
run_shell_command: cp "<real_path>" "<project folder>/models/"
```

落进项目文件夹的文件 Godot 会自己导入——编辑器获得焦点时会导入，下一次
`godot_check` / `godot_run` 也会导入。按项目现有的目录结构选文件夹
（先用 `list_local_dir` 看一眼），不要自己另起一套目录。

- Godot 项目里只放 Godot 能用的格式（图片、`wav` / `ogg` / `mp3`、`glb` /
  `gltf` / `obj` / `fbx`、`.tscn` / `.tres`）。其他引擎的私有文件不要放，并说明跳过了哪些。
- 资产本身是 Godot 资源、旁边带着 `.import` 或 `.uid` 文件时，把它们一起复制。
- 没有 shell（缺少 `run_shell_command`）就没法复制二进制文件——把 `real_path` 列表给用户，
  让他们把文件拖进 Godot 的文件系统面板。
- 事后确认：列出目标文件夹；如果有场景用到了这个资产，跑一次 `godot_check`。
  复制"成功"了却进错了文件夹，不算完成。

## 盒子本身

`box_status` 一次调用读取盒子的状态：已连接的编辑器、导入任务（包括卡住的、
等待决定的）、第三方 MCP 服务器及其是否连通、技能及各自是否
启用、知识库、备份。只需要其中一部分时传 `sections`。

`box_sessions` 读取盒子助手自己的对话——先 `list`，再 `read` 其中一个。用户提到
在盒子里做过的工作（"盒子里刚才让它做的那个"），或你要接着它停下的地方继续时用它。
它显示说过什么、跑过哪些工具，不显示磁盘上的结果：
告诉用户改了什么之前，先重新读项目文件或资产库。

`box_manage` 修改盒子：`enable_skill` / `disable_skill`、`reconnect_mcp`、`remove_mcp_server`、
`resume_import` / `abandon_import`、`reimport_asset` / `reimport_folder`、`backup_database`。
目标取自 `box_status`，不要猜。`abandon_import` 会清空服务器的暂存区，
导入之后就无法恢复；动手前要说明。恢复或删除备份、修改
盒子的设置都做不了——告诉用户在盒子里哪里操作。

## 把用户指向某个界面

没有导航工具。如果下一步属于盒子的另一个部分——资产库、知识库、AI 创作——
用文字说明并写出界面名称。用户自己去点；你没有办法把他们带过去。
