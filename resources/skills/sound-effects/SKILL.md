---
name: sound-effects
description: Produces game sound effects as Godot-ready WAV files, either with the bound ElevenLabs sound-effect model or by synthesizing them locally with FFmpeg. Use when the user asks for 音效、做个脚步声、按钮点击声、爆炸声、枪声、拾取金币的声音、风声循环、UI 提示音 or sound variants for randomized playback. Do not use for background music (generate_task_music), dialogue or narration (generate_speech), or for wiring AudioStreamPlayer nodes. For retro effects directly in a Godot project, use godot-game-audio and gen_sfx.
---

# 音效

## 快速开始

始终先调用 `generate_sound_effect`，由它决定走哪条路线：

- `mode: "cloud"`：用户绑定了 ElevenLabs。WAV 文件已经生成，并保存到资产库的 AIGC/音效 下。
  直接进入**检查结果**。
- `mode: "local"`：没有绑定任何模型。返回结果里有 `ffmpeg`（可执行文件路径）和
  `outputDir`。按 [references/ffmpeg-recipes.md](references/ffmpeg-recipes.md)，用 `run_shell_command` 合成。
- `ffmpeg` 为 null：用一句话告诉用户两个选择：安装 FFmpeg，或在 偏好设置 → 模型来源 → 音效生成
  里绑定 ElevenLabs。不要尝试其他工具。

## 工作流程

1. **明确需求。** 每次调用只做一个音效。提示词按「声源 + 材质 + 动作 +
   空间」来写：`"footstep, leather boot on wet stone, single step, close, dry"`。需要多个不同的音效时，
   分开调用；`variants` 只用于同一个音效的多个版本。
2. **确定时长。** 一次性音效（点击、撞击、脚步）：云端路线不填 `seconds`；
   本地合成 0.05–0.4 秒。冲击和爆炸：1–3 秒。循环音：`loop: true`，5–15 秒。
3. **如实选择路线。** 本地合成擅长 UI 点击、提示音、复古风拾取音、
   激光、嗖嗖声、基于噪声的冲击声，以及风声或嗡鸣循环。它做不出听起来像
   真实录音的素材（碎石脚步、玻璃、人声、生物）。用户需要这类声音、
   而又只有本地路线可用时，合成之前先说明，并建议绑定 ElevenLabs。
4. **重复播放的音效要做多个变体。** 脚步、枪声和撞击会连续播放很多次；
   交付 3–4 个变体（云端路线用 `variants: 4`，本地用不同的 `seed`），
   方便用户用 AudioStreamRandomizer 随机播放。
5. **检查结果**（见下），然后把每个文件都以本地音频链接的形式给出。
6. **按需导入。** 用户要求时，把 WAV 文件复制到 Godot 工程的 `res://assets/` 下，
   不动已有文件和资源引用。循环在 Godot 的导入设置或 AudioStreamWAV 里配置；
   定位音效用 AudioStreamPlayer3D，并保持单声道。
   绝不改 `.godot/`，也不编造 `uid://` 标识。

## 检查结果

工具调用成功只能证明文件存在。交付前用 FFmpeg 测量每个文件
（命令见 recipes 参考文档）：

- 时长与预期一致。
- 峰值约 -1 dBFS：既不削波（0 dBFS），也不会轻到听不见（低于 -20 dBFS）。
- 不是静音：RMS 高于 -40 dBFS。

这些数值不能说明听起来对不对。你听不到这个文件：如实告诉用户，并请他们自己试听。循环音请他们
开启循环预览，听接缝处有没有爆音。

## 约束

- 成本：云端路线中每个变体单独计费。默认用 1 个，除非该音效在游戏里会重复播放。
  参数完全相同时会复用已有文件，不收费。
- 云端失败后，在查明原因之前，不要改提示词重试；引用报错原文。
  如果报错说上一次提交未确认，告诉用户；不要自己删除回执。
- 不要覆盖用户已有的文件；用新文件名写入 `outputDir`。
- 输出格式固定：WAV，16-bit PCM，单声道，本地合成为 48 kHz。Godot 直接导入这个 WAV。

## 失败处理

- FFmpeg 滤镜报错：读 stderr 中指出滤镜名的那一行，只修那个滤镜。
- 缺少 shell 工具（机器上没有 Git Bash）：本地路线不可用；改为建议使用
  ElevenLabs。
- 云端请求失败：照原样转述工具返回的结果。超时、限流和结果未知的情况会保留回执；
  绝不要说没扣费，也不要自动重试。

## 升级处理

遇到以下情况要询问用户：请求同时涉及音乐和音效（"给这段加点音效和配乐"），用户想要
指定的授权音效库，或者需要逼真的声音但只有本地合成可用。

触发与不触发的示例：[references/trigger-examples.md](references/trigger-examples.md)。
