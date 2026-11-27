---
name: asset-library
description: Search and curate the box's own asset library — find assets the user has collected, read and write their notes and tags, move assets between library folders, create rename and delete those folders, and delete or restore library entries such as duplicate registrations. Use when the user asks what is in their library, wants to find a model or texture they own, wants assets organised, or says things like "帮我把重复的清理了"、"把这几个素材归到一个文件夹"、"删错了恢复一下". Do not use for files already inside a Godot project or loose files on disk, and not for generating new art or audio.
---

# 盒子的资产库

已在真实资产库上验证。这是用户的**精选收藏**：他们自己收集、打标签、写备注的资产。
它和另外两个存放资产的地方不是一回事：

| 位置 | 工具 |
|---|---|
| 盒子的资产库（有标签、有备注） | `search_assets` —— 本技能 |
| Godot 工程内部（`res://...`） | 在工程文件夹上用 `find_local_files` / `grep_local_files` |
| 磁盘上的散文件 | `find_local_files` |

用错工具是这里最常见的失败。"我素材库里有没有…"指的是资产库。
"这个工程里有没有…"指的是工程。

## 资产名是英文

资产文件的命名是 `chair_wood.glb`、`wood_floor.png`、`hero_idle.png`，而用户用中文提问。
搜"椅子"找不到用 `chair` 能找到的东西。

不用事先翻译，也不要瞎猜。中文关键词返回 0 条时，`search_assets` 会去掉关键词重新搜索，
返回 `library_sample`——资产库里的真实资产，`dropped_query` 说明去掉了什么。
从这份样本里挑英文词，比猜靠谱；单看一次没命中，几乎得不到什么信息。

标签是例外。用户（或你）打的中文标签**可以**直接用中文搜，
所以打完标签后，搜 `家具` 能找到 `椅子` 找不到的那把椅子。

## 浏览

不带参数调用 `search_assets` 会列出整个资产库。对"我素材库里有什么"，
以及整理之前先摸清情况，这是正确的第一步。

## 过滤

在源头过滤，不要把整个库翻页拉下来再自己筛：

| 需求 | 参数 |
|---|---|
| "Trees 文件夹里有什么" | `folder: "Trees"` —— 名称、`/full/path` 或 `folderKey`；默认包含子文件夹，除非 `includeSubfolders: false` |
| "带'角色'标签的" | `tags: ["角色"]`，必须每个标签都有时再加 `tagsMatch: "all"` |
| "除了废弃的" | `excludeTags: ["废弃"]` |
| "我收藏的" | `favorite: true` |
| "最近改过的" | `changedAfter: "2026-08-01"` / `changedBefore` |
| "回收站里有什么" | `deleted: true`（只能翻页，不能搭配其他过滤条件） |

两种值得注意的失败情形：

- **文件夹名匹配到多个文件夹会报错**，不会替你猜。错误里列出候选及其完整路径；
  问用户是哪一个，不要自己选。
- **不存在的标签名同样会报错**。否则空过滤条件会返回整个库，
  你就会把全部资产当成"带这个标签的资产"汇报出去。

`changedAfter` / `changedBefore` 读的是**最后修改**时间，给资产加备注也会刷新它。
它不是"导入日期"，不要当成导入日期来讲。

## 挑选要放进 Godot 工程的资产

把库里的资产放进 Godot 工程，就是**把它的文件复制到工程文件夹里**；
落进去的文件 Godot 会自己导入。没有专门的导入工具可调。

```
search_assets(query: "chair", fileFormat: "模型")   → 每条结果的 real_path
run_shell_command: cp "<real_path>" "D:/Games/MyGame/models/"
```

挑选时就查清下面三件事，别等一批复制到一半才发现：

- **Godot 能不能用。** Godot 接受 `png` / `jpg` / `webp` / `svg`、`wav` / `ogg` /
  `mp3`、`glb` / `gltf`（3D 首选）、`obj` 和 `fbx`。为其他引擎收集的资产库里还会有
  `.uasset` 之类引擎私有的文件——这些用不了，用 `fileFormat` 过滤掉，不要拿给用户选。
- **Godot 资源的版本。** 新版 Godot 保存的 `.tscn` / `.tres` 在旧版里可能打不开。
  资产库记录了引擎版本时，每条结果都带 `engineVersion`，`search_assets` 也能按它过滤
  （`engineVersion: ["4.3", "4.4"]`）。普通媒体文件没有版本限制。
- **资产在哪个资产库。** 搜索会读取多个资产库；不管在哪个库，`real_path` 都能读，
  但对资产库的写操作（标签、备注、移动）只能在**当前活跃**的库里做。
  需要写、而资产在别的库时，`switch_vault` 会请用户确认切换。

从库里复制的 Godot 资源旁边可能带着 `.import` 或 `.uid` 附属文件——一起复制过去。
复制完确认文件出现在了目标位置；如果有场景用到它，跑一次 `godot_check`。

## 按类型过滤

- `assetType` 接受 Godot 资源类型名：`PackedScene`、`Texture2D`、`GDScript`、`Shader`、
  `AudioStreamWAV`、`Model3D`。
- `fileFormat` 接受扩展名（`glb`、`png`、`wav`）或中文别名（`模型`、`贴图`、`材质`）。

别名匹配的是文件扩展名**或**资产类型任一个，
因为同一种东西可能以原始文件形式存放，也可能以保存好的 Godot 资源形式存放。

**检查结果里的 `relaxed`。** 没有任何资产符合所要求的类型时，搜索会放宽条件，改为返回其他资产。
`relaxed: true` 表示*返回的不是你要的类型*——要如实告诉用户，不要把列表当作匹配结果呈现。

## 备注和标签的读写

搜索结果在资产有备注和标签时会带上 `note` 和 `tags`。写之前先读：

`annotate_asset` 两者都能写，但两部分行为不同：

- `note` 是**覆盖**。资产已有备注时，除非你把原内容并进去，否则会毁掉用户写的东西。
- `tagNames` 是追加；重复添加已有标签没有意义，只是噪音。不存在的标签名会被创建。

一次调用可以同时做两件事——把 `note` 和 `tagNames` 一起传，不要分两次调用。

它也支持批量写：`assetKeys` 传一个列表，或用 `folder` 指定整个资产库文件夹
（默认包含子文件夹，除非 `includeSubfolders: false`）。给 300 个资产的素材包打标签是一次调用，
不是 300 次——也只需一次审批，而不是 300 次。超过 200 个资产时，会返回 `folder_selection.hasMore`
和 `nextFolderOffset`；把它作为 `folderOffset` 传入即可继续。记住 `note` 会覆盖批量中的*每一个*资产。

`hasNoTags: true` 能找出所有没有标签的资产——"帮我把素材库整理
一下"的自然起点。根据发现的情况提出一套标签方案，征得同意后再批量应用；
按别人的方案重打标签的资产库，比没打标签的更糟。

**写标签前先读 `list_tags`。** 不存在的标签名会被静默创建，并且落在用户的标签分组之外，
所以靠猜会得到 树 / 树木 / Tree 三个独立标签，悄悄毁掉他们的体系。
`list_tags` 显示现有标签、每个标签所属分组，以及带有该标签的资产数——
数量高的是真正的分类，只有一两个的通常是该合并的游离标签。
`search_assets` 的 `tags` 过滤要用的准确写法，也出自这里。

**标签是可编辑的，所以乱了可以修。** `manage_tags` 可以重命名（`newName`，关联保留——
每个资产都保留该标签）、改颜色，或标为收藏。`delete_tags` 用来删除：
带 `mergeInto` 时，会先把资产转到目标标签上，这就是把 树 / 树木 /
Tree 合并成一个标签而不让任何资产丢标签的办法；不带时标签直接消失，
相关资产就少了一个标签。

标签**没有回收站**——删掉的标签找不回来。删除或合并之前，
把 `list_tags` 里的列表和每个标签的资产数读给用户，征得同意。

`assetKey` 是每次写操作定位目标的方式，只能从搜索结果里取得。
没有办法猜出来。

## 整理：文件夹与移动

`create_folders` 创建文件夹，`move_assets` 把东西放进去。两者都不动磁盘——
资产库文件夹只是分类，不是目录，文件留在原处。

`move_assets` 接受 `targetFolder`（名称、完整路径或 `folderKey`），
再加 `assetKeys` 或 `sourceFolder` 之一。已在目标里的资产返回 `already_there`，这不算失败。
一次整理通常是每组一次 `search_assets`，再每组一次 `move_assets`——不是每个资产一次调用。

`sourceFolder` 能把一个文件夹清空到另一个里，不用你先列出其内容。它**只移动该文件夹自己的资产**；
`includeSubfolders: true` 会扫走整棵子树，把它压平到目标里——动手前要明说。
超过 200 个资产时，它先移动第一批并设置 `source_folder.hasMore`；用*相同*参数再调一次即可继续
（已移动的不再在源里，所以没有 offset 可传）。

动手整理之前，先说明你要怎么整理。"把素材库整理一下"不等于同意某个具体方案；
按别人的方案重排的资产库，比乱的更糟。

## 删除

`delete_assets` 接受 `assetKeys`，把这些条目移入资产库的回收站。这是软删除：
用户可以在界面里恢复，**磁盘上的东西一律不动**。每次调用都会请用户审批，
所以要把 key 批量合并，不要每个资产调一次。

要读结果，不要默认成功了。每个 key 都带各自的 `status`：
`deleted`、`not_found`、`denied`、`failed` 或 `unconfirmed`——最后一个表示删除执行了，
但回读时记录仍在，这不算成功，必须明说。

资产库里名字会重复。删除多个条目之前，列出要删的内容
（名称、路径、`assetKey`）并征得同意——区分两个都叫 `tree.glb` 的资产，
只能靠 `assetKey`。

### 撤销删除

`restore_assets` 用同样的 `assetKeys` 把资产从回收站取回。`delete_assets` 会返回
它删掉的每个 key，所以发现删错了——名字撞了、用户改主意了——自己恢复，
不要让用户去界面里翻。

不再持有 key 时，用 `search_assets` 加 `deleted: true` 列出回收站里有什么。

### 重复登记

同一个文件夹导入两次，一个文件会留下两行：路径相同、大小相同、`assetKey` 不同。
列出整个库（不带关键词的 `search_assets`，用 `nextOffset` 翻页），按 `path` + `size` 分组，
就能发现它们。每组保留一个 key，其余删除。

重复项共用它们指向的文件，所以 `delete_assets` 可能返回 `shared_file_warnings`。
意思是留下的那行和你刚删掉的那行用的是同一个文件：删掉的条目留在回收站里没问题，
但**清空回收站会删掉那个文件**，让留下的那行指向空。把这点告诉用户。

## 文件夹

`create_folders` 在**资产库内部**创建文件夹——是数据库记录，不是磁盘上的目录。
`parentFolderKey: "ALL"` 放在根下，子级可以一次调用嵌套创建。
用户的文件系统上什么都不会动；用 `move_assets` 把资产放进去。

`rename_folder` 改名，`delete_folders` 删除。删除文件夹不只是删文件夹本身：
**它的子文件夹和里面所有资产都会一起进回收站**。结果会说明涉及多少个资产——
把这个数字告诉用户，不要只说"文件夹已删除"。

`restore_folders` 是它的撤销，会恢复整棵树——文件夹、子文件夹，以及随之一起删掉的资产。
不带参数调用会列出文件夹回收站里的内容（只读），然后用 `folders` 传名称、完整路径或 `folderKey`。
删文件夹之后用它，不要用 `restore_assets`：只恢复资产，
会让它们回来却没有原来所在的层级结构。

在**网络资产库**上两者都会拒绝并说明原因：那里的重命名和删除还要移动共享上的真实目录，
这些工具做不到。只做一半会让资产库和磁盘各说各话，所以请用户在界面里操作。
