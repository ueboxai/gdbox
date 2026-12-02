---
name: image-generation
description: Generates and edits raster assets with generate_image while preserving the user's exact requirements. Use when the user asks for 生图、改图、换背景、角色概念图、贴图、海报、UI 草图 or multiple image variants. Do not use for in-game sprites with animation frames or for tilesets in a Godot project (gen_sprite / gen_tileset / gen_sprite_video make those, see godot-2d-character, video-sprite-animation and godot-tilemap-level), for screenshots of the actual game, video, 3D mesh generation or edits to existing SVG/vector source.
---

# 图片生成与编辑

## 快速开始

用 `generate_image` 调用用户已配置的模型。它接受 `prompt`，以及可选的 `reference_images`、`count`、
`aspect_ratio`、`size`、`seed`、`model` 和 `name`。
它会返回图片供检查，并把输出保存到资产库的 AIGC/图片 下。
不要自造额外的工具参数，未经授权不要换用其他供应商，也不要用生成的图片冒充引擎的实际输出。

## 选对工具

`generate_image` 生成一张图并存进资产库。直接进 Godot 游戏的素材，用 Godot 生成器更省事、更容易一次做对：

| 用户要的是 | 用 | 原因 |
| --- | --- | --- |
| 游戏里带动画的角色或物体 | `gen_sprite` | 往工程里写入透明背景、逐帧对齐的精灵图和 SpriteFrames |
| 帧数多、要流畅的角色动画或特效序列 | `gen_sprite_video`（技能 `video-sprite-animation`） | 用视频模型让认可的绿幕静帧动起来，再抠像、拼帧 |
| 关卡用的图块 | `gen_tileset` | 写入无缝图集和带碰撞的 TileSet |
| 概念图、主视觉、海报、UI 草图、背景画、给 3D 用的参考图 | `generate_image` | 本技能 |

两个 Godot 生成器会自动套用工程的美术风格；`generate_image` 不会，所以图要和游戏风格一致时，
把工程的风格参考图传进 `reference_images`，并重复写明风格词。

## 判断意图

- 新图：描述想要的结果。参考图可以指导风格、构图或主体。
- 编辑：确定目标图，明确说出改什么、哪些保持不变。
- 本地输入图如果还没看过，生成前先用可用的看图工具检查。
  使用附件或工具返回的绝对路径；不要根据文件名猜图片内容。
  `read_local_file` 能让你看到磁盘上的图片。
- 每张参考图都要在提示词里按输入顺序明确标注用途：
  “图 1：编辑目标；图 2：仅参考风格；图 3：要插入的物体。”
- 一个带 `count` 的提示词生成的是变体。不同的资产要用不同的提示词/调用。
  按要求的数量交付，不要擅自批量生成。

## 编写提示词

用户说得具体时，只做规范化整理，不添加创意要求。
用户说得笼统时，只补有用的取景、光照或场景细节。不要凭空添加角色、
物体、品牌、标语、配色或剧情。除非布局要求，不要随意指定左右位置。中文和英文都可以。

只取下面模板里用得上的行；它是提示词文本，不是额外的工具参数：

```text
Asset use: where this image will be used
Primary request: the user's objective
Input images: numbered roles, if present
Scene and subject: environment, identity, exact subject counts and actions
Style/medium: photo, illustration, pixel art, etc.
Composition: viewpoint, framing, placement and useful empty space
Lighting/materials: relevant light, mood and surface detail
Text (verbatim): "exact requested text", typography and placement
Change only: the requested edit
Keep unchanged: relevant identity, pose, layout, palette or object details
Avoid: unwanted elements and explicit prohibitions
```

提示词保持简洁。用户给的文字要原样保留，包括语言和拼写；
翻译提示词其余部分时，不要翻译画面上可见的文字。数量要明确写出。编辑时每一轮都重复写明不变项，
并且每次只描述一处针对性的改动。
需要透明素材时，要求真正的透明；画出来的棋盘格不是透明。
不要因为提示词里写了要求，就承诺 alpha 通道或精确尺寸。

## 示例

**新资产：**“Game character concept. Exactly one adventurer cook and exactly three friendly
monsters at a fantasy campsite. Chibi illustration, wide composition. No text, logos or UI.”
只有用户提出了这些主体、数量和风格时才这样用；示例不是默认值。

**换背景：**“Image 1 is the edit target. Replace only the background with a warm
sunset sky. Keep the person's face, hair, clothing, pose and framing unchanged. Add no objects.”

**风格参考：**“Image 1 is the character to preserve. Image 2 provides brushwork only.
Apply that brushwork to Image 1; retain its identity, outfit, pose, palette and composition.
Do not copy subjects or lettering from Image 2.”

## 检查与交付

1. 对照主体/身份、数量、构图、指定文字、风格、不变项和禁止项检查返回的图片。
   工具调用成功不代表结果正确。
2. 区分客观不符与个人口味。如实说明实际的不符之处。
   只评判真正看过的图片；预览之外的图，要检查保存的文件。
3. 每次生成都会消耗用户的 API 额度。除非要求更多，默认只出一张。
   未经批准的付费重试之前先用 `ask_user`；用户明确要求重做，或之前已授权迭代次数的，不必重复确认。
4. 已授权的编辑，把认可的输出作为编辑目标，并重复写明不变项。
   固定 seed 不能保证身份或构图一致。当前的 OpenAI/GPT 和 Gemini
   集成不发送 seed；只有 SiliconFlow 和 Ark 集成会转发。
5. 展示结果和保存路径、实际使用的模型和最终提示词。要放进 Godot 工程的图片，
   把保存的文件复制到工程文件夹里（`run_shell_command`，`cp`）——Godot 会自己导入。
   除非要求替换，否则不要覆盖原文件。像素风图片要用工程的最近邻纹理过滤，
   否则会糊。
6. 如实报告保存失败和未验证的要求。需要 alpha 和尺寸时，
   用可用的检查工具从文件里核实。

## 失败处理

缺少模型配置：转述工具给出的设置指引，不要猜模型。
参考图路径无效：从附件或之前的工具输出里找回真实路径。
不支持多张参考图：不要悄悄丢弃或合并图片；说明限制，
让用户选择支持的集成，或明确选定一张图。
参考图/编辑请求失败：不要自动去掉参考图、再花钱换一个任务来诊断。
如实报告实际错误；纯文字生成成功，并不能证明编辑失败的原因。
只有缺失的细节会阻塞执行时才提问，否则在用户的请求范围内直接进行。
