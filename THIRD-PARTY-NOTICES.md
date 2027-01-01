# 第三方组件声明 / Third-Party Notices

虚幻盒子本体使用 Apache-2.0；第三方组件与 UnrealAgentLink 插件保留各自许可证。
本声明、`licenses/` 全文、依赖自带的 LICENSE / COPYING / NOTICE 文件均随安装包保留。
`scripts/check-packaged-deps.mjs` 会检查实际安装包的文件边界和许可证，缺失时阻止出包。

## Task video browser runtimes / 任务成片浏览器运行库

`src/renderer/public/task-video-runtime/` contains unmodified HyperFrames 0.8.36 browser runtime
(Apache-2.0, [source](https://github.com/heygen-com/hyperframes)) and GSAP 3.14.2
([GSAP standard license](https://gsap.com/standard-license/)). Versions and SHA-256
checksums are recorded in its README. The adjacent `HYPERFRAMES-LICENSE` and
`GSAP-LICENSE.html` are distributed with these files. The application uses local
browser rendering; neither a HyperFrames cloud account nor a runtime CDN is required.

以上运行库以原样文件随包提供，保留原始版权声明及各自许可证；本体的 Apache-2.0
不改变 GSAP 的授权条款。

## UnrealAgentLink — MIT

源码位于 [`plugin/UnrealAgentLink`](plugin/UnrealAgentLink)，完整授权见
[`LICENSE`](plugin/UnrealAgentLink/LICENSE)。每份插件 ZIP 也包含这份许可证。
插件通过 Unreal Engine 的接口工作；引擎本身不属于本仓库的开源授权范围。

## elkjs — EPL-2.0

用于蓝图自动布局，既有主进程调用，也会被打包进渲染层 JavaScript。
本项目使用未修改的 elkjs 0.11.0。完整许可证见 [`licenses/EPL-2.0.txt`](licenses/EPL-2.0.txt)，
同时保留依赖原有的 `node_modules/elkjs/LICENSE.md`。

对应源码及构建说明：[elkjs v0.11.0](https://github.com/kieler/elkjs/tree/0.11.0)。
elkjs 及其 EPL 覆盖的内容继续按 EPL-2.0 提供，本体的 Apache-2.0 不替代它。

## sharp / libvips — Apache-2.0 / LGPL-3.0-or-later

sharp 用于图片缩放与格式转换，自身使用 Apache-2.0；其预编译 libvips 使用
LGPL-3.0-or-later。完整条款见 [`LGPL-3.0.txt`](licenses/LGPL-3.0.txt) 及其引用的
[`GPL-3.0.txt`](licenses/GPL-3.0.txt)。

当前 Windows x64 构建使用 `@img/sharp-win32-x64` 0.35.4、libvips 8.18.6。
库文件放在 `resources/app.asar.unpacked/node_modules/@img/sharp-win32-x64/`，
该目录的 `versions.json` 列出各组成库的实际版本，`LICENSE` 保留包自身的声明。
对应 Windows 发行版的[组成库清单与来源](licenses/libvips-Windows-NOTICES.md)也随包保留；
其中 cairo 使用 [MPL-2.0](licenses/MPL-2.0.txt)，LGPL 组件按上游声明采用第 3 版。
同时保留原始 Windows 库所附的 [LGPL-2.1](licenses/LGPL-2.1.txt) 全文。
库以独立动态库形式分发；用户可使用兼容的修改版替换它，并为调试这些修改而逆向工程。
本项目未修改这些库的源码。

源码与构建入口：

- [libvips 源码](https://github.com/libvips/libvips)（按 `versions.json` 选择对应版本）
- [sharp-libvips 构建脚本及组成库声明](https://github.com/lovell/sharp-libvips)
- [Windows libvips 构建与依赖来源](https://github.com/libvips/build-win64-mxe)
- [sharp 源码](https://github.com/lovell/sharp)

正式发布时，应在同一下载位置同时提供这些 LGPL 组件的对应源码与构建材料，
并保留上游版权声明；不能仅凭本文件就认定源码交付已完成。
如需取得本发行版对应的源码材料，请联系 [admin@uebox.ai](mailto:admin@uebox.ai)。

## Lore CLI (lore.exe) — MIT

服务端资产库的导入（提交、推送）和下载（稀疏取文件）由 Epic Games 的官方 Lore 命令行完成，
字节只走 Lore 自己的 QUIC/TLS 通道。随包提供未修改的官方 Windows 二进制 `lore 0.16.0+3224`
（release [v0.16.0](https://github.com/EpicGames/lore/releases/tag/v0.16.0)，
commit `5a7cf46c69694332c54149c14b733dbbb571ddc9`），安装后位于 `resources/lore/win32-x64/lore.exe`。
版本与 SHA-256 记录在 [`resources/lore/lore-cli.json`](resources/lore/lore-cli.json)，
二进制不进本仓库，由 `scripts/fetch-lore-cli.mjs` 核对哈希后放入。完整许可证见
[`licenses/Lore-MIT.txt`](licenses/Lore-MIT.txt)（Copyright (c) 2026 Epic Games, Inc.）。
该版本所含依赖的声明见 [`licenses/Lore-THIRD-PARTY-NOTICES.txt`](licenses/Lore-THIRD-PARTY-NOTICES.txt)。
本体的 Apache-2.0 不替代它。

## Cua Driver (cua-driver.exe) — MIT

「操作电脑」（看见并操作桌面程序的窗口）由 Cua AI 的官方 Cua Driver 完成。随包提供未修改的官方
Windows 二进制 `cua-driver 0.71.1`（release
[cua-driver-rs-v0.71.1](https://github.com/trycua/cua/releases/tag/cua-driver-rs-v0.71.1)，
commit `253215ed09f46baa91eb81ac35eeee7c9fe0ade9`），安装后位于
`resources/cua-driver/win32-x64/cua-driver.exe`，旁边附上游的 `LICENSE` 和 `THIRD_PARTY_NOTICES.md`。
版本与 SHA-256 记录在 [`resources/cua-driver/cua-driver.json`](resources/cua-driver/cua-driver.json)，
二进制不进本仓库，由 `scripts/fetch-cua-driver.mjs` 核对哈希后放入。工具说明随版本导出在
`src/main/agent-v3/capabilities/computerUse/driverTools.json`，原文取自上游。完整许可证见
[`licenses/Cua-Driver-MIT.txt`](licenses/Cua-Driver-MIT.txt)（Copyright (c) 2025 Cua AI, Inc.）。
本体的 Apache-2.0 不替代它。

## Sculta — GPL-3.0-or-later

内置参数化建模（`sculta_model`）由 [Sculta](https://github.com/wrong-nebula/sculta) 完成
（Copyright Sculta contributors）。随包提供未修改的官方独立程序 `sculta-mcp` v0.4.7，安装后位于
`resources/sculta/<平台>/`，GDBox 以独立进程启动它，通过标准输入输出和 GLB 文件交互，不与本体链接。
代码以 GPL-3.0-or-later 授权，完整许可证见 [`licenses/GPL-3.0.txt`](licenses/GPL-3.0.txt)；该版本的完整对应源码
（含构建脚本）可免费下载：[v0.4.7 源码](https://github.com/wrong-nebula/sculta/archive/refs/tags/v0.4.7.tar.gz)，
[官方发布页](https://github.com/wrong-nebula/sculta/releases/tag/v0.4.7)。
版本与 SHA-256 记录在 [`resources/sculta/manifest.json`](resources/sculta/manifest.json)，二进制不进本仓库，
由 `scripts/fetch-sculta.mjs` 核对归档和程序的哈希后放入。本体的 Apache-2.0 不替代它。

## Blender Lab MCP — GPL-3.0-or-later / CC-BY-SA-4.0

「一键接入 Blender」用的官方 MCP 服务与 Blender 插件来自 Blender Foundation 的
[Blender Lab MCP](https://projects.blender.org/lab/blender_mcp)。随包提供未修改的完整源码
（commit `4309a39646e644261624bfcd2bca669b343b7621`），安装后位于
`resources/blender-mcp/blender-mcp-4309a396.zip`，用户点击安装时解压到本机并在独立的 Python
环境中运行，与 GDBox 本体以进程间通信交互，不与本体链接。
代码以 GPL-3.0-or-later 授权（Copyright Blender Authors），完整许可证见
[`licenses/GPL-3.0.txt`](licenses/GPL-3.0.txt)；其中的 Blender 手册摘录以 CC-BY-SA-4.0 授权，
署名 Blender Documentation Team，说明见 zip 内 `mcp/blmcp/data/manual/copyright.rst`。
zip 本身即对应源码；来源与版本记录在
[`resources/blender-mcp/blender-mcp-source.json`](resources/blender-mcp/blender-mcp-source.json)，
由 `scripts/fetch-blender-mcp.mjs` 取得并按 commit 核对。本体的 Apache-2.0 不替代它。

## Godot 版本差异条目 — MIT / CC BY 3.0

`src/main/godot/versionNotes.ts` 里的条目是改写过的摘要，不是原文。4.7 条目参考了
[GodotPrompter](https://github.com/jame581/GodotPrompter)（MIT，Copyright (c) 2026 GodotPrompter Contributors）
中的「Changed in Godot 4.7」标注，4.8 条目参考了它的 4.8 改动清单；4.4–4.7 条目参考了 Godot 官方迁移指南
（Copyright Juan Linietsky, Ariel Manzur and the Godot community，CC BY 3.0）。

## sherpa-onnx / ONNX Runtime — Apache-2.0 / MIT

内置语音识别使用未修改的 [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx) 2.0.4
（`sherpa-onnx-node` 与当前平台的预编译包，Apache-2.0，全文见 [`LICENSE`](LICENSE)）。
预编译包内含 Microsoft [ONNX Runtime](https://github.com/microsoft/onnxruntime)（MIT，全文见
[`licenses/ONNXRuntime-MIT.txt`](licenses/ONNXRuntime-MIT.txt)）。

识别模型不随包提供，由用户在盒子里点击下载：

- `sherpa-onnx-streaming-zipformer-small-ctc-zh-int8-2025-04-01`：k2-fsa，Apache-2.0
- `SenseVoiceSmall`（`sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17`）：FunAudioLLM / 阿里巴巴通义
  实验室，由 k2-fsa 转换为 ONNX，适用
  [FunASR Model License](https://github.com/modelscope/FunASR/blob/main/MODEL_LICENSE)

## 其他双许可组件

| 组件 | 上游许可选项 | 本项目采用 |
| --- | --- | --- |
| jszip | MIT 或 GPL-3.0-or-later | MIT |
| dompurify | MPL-2.0 或 Apache-2.0 | Apache-2.0 |

其余依赖的授权以随包保留的各组件许可证为准。依赖版本以 `pnpm-lock.yaml`
及实际安装包内的 `package.json` 为准，不以手工统计的依赖数量作为证明。

## 不随包提供的工具

- **FFmpeg**：由用户自行安装，应用只检测并调用。具体许可取决于用户选择的构建。
- **Poppler / pdf-poppler**：已从当前依赖和分发中移除；PDF 解析由本地 anydoc 完成。
- **FBX2glTF**：当前工作树和安装包均不提供该程序。FBX 预览使用渲染层加载器。
  工具源码与特定预编译包可能有不同的授权条件，不把源码许可证当成二进制再分发许可。
  开源发布应使用不含该旧二进制的导出；保留旧 Git 历史时必须先清理历史中的副本。

升级依赖、修改第三方源码或改变动态链接方式时，请同步更新本声明与对应源码材料。
